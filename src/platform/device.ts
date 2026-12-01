// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-DIAG-PROBE hardware · page_events · SDK:RULE-PLAT-WEB · model: claude-opus-5-5
// 기기 · 하드웨어 정보(세션에서 한 번) · 문서 사건(지난 probe 뒤) — 표준 API 만 · 없으면 칸을 뺀다.
// ★GPU 문자열(WEBGL_debug_renderer_info)은 싣지 않는다 — 진단에 쓰는 데가 없고 지문성이 크다(202612/20261201b 판단 행).

type Obj = Record<string, unknown>

const has = (v: unknown): boolean => v !== undefined && v !== null && v !== ''

function nav(): (Navigator & Obj) | null {
  return typeof navigator === 'undefined' ? null : (navigator as Navigator & Obj)
}

/** 지원 코덱 — mimeType 목록(같은 것은 한 번) */
function codecs(kind: 'audio' | 'video', of: 'sender' | 'receiver'): string[] | null {
  try {
    const C = of === 'sender' ? RTCRtpSender : RTCRtpReceiver
    const caps = typeof C?.getCapabilities === 'function' ? C.getCapabilities(kind) : null
    return caps ? [...new Set(caps.codecs.map((c) => c.mimeType))] : null
  } catch { return null }
}

/** 하드웨어 디코딩 · 인코딩 — mediaCapabilities(webrtc) · 코덱마다 supported · smooth · powerEfficient */
async function mediaCaps(dir: 'decodingInfo' | 'encodingInfo'): Promise<Obj | null> {
  const mc = nav()?.mediaCapabilities as (MediaCapabilities & Obj) | undefined
  const fn = mc?.[dir] as ((c: unknown) => Promise<{ supported: boolean; smooth: boolean; powerEfficient: boolean }>) | undefined
  if (typeof fn !== 'function') return null
  const out: Obj = {}
  for (const ct of ['video/VP8', 'video/VP9', 'video/H264', 'video/AV1']) {
    try {
      const r = await fn.call(mc, { type: 'webrtc', video: { contentType: ct, width: 1280, height: 720, bitrate: 1_500_000, framerate: 30 } })
      out[ct] = { supported: r.supported, smooth: r.smooth, power_efficient: r.powerEfficient }
    } catch { /* 그 코덱은 모른다 */ }
  }
  return Object.keys(out).length ? out : null
}

/** 하드웨어 정보 — 한 번 모아 둔다(세션 단위) · 못 모은 칸은 뺀다 */
export async function hardwareInfo(): Promise<Obj | null> {
  const n = nav()
  if (!n) return null
  const out: Obj = {}
  const uad = n['userAgentData'] as { getHighEntropyValues?: (h: string[]) => Promise<Obj>; mobile?: boolean; platform?: string } | undefined
  if (uad && typeof uad.getHighEntropyValues === 'function') {
    try {
      const v = await uad.getHighEntropyValues(['model', 'platformVersion', 'architecture', 'bitness', 'fullVersionList'])
      const d: Obj = {}
      for (const k of ['platform', 'mobile', 'model', 'platformVersion', 'architecture', 'bitness']) if (has(v[k])) d[k] = v[k]
      if (Array.isArray(v['fullVersionList'])) d['fullVersionList'] = v['fullVersionList']
      if (Object.keys(d).length) out['device'] = d
    } catch { /* 허락되지 않았다 */ }
  }
  if (typeof n.hardwareConcurrency === 'number') out['cores'] = n.hardwareConcurrency
  if (typeof n['deviceMemory'] === 'number') out['memory_gb'] = n['deviceMemory']
  if (typeof screen !== 'undefined') out['screen'] = typeof devicePixelRatio === 'number' ? { width: screen.width, height: screen.height, dpr: devicePixelRatio } : { width: screen.width, height: screen.height }
  const c: Obj = {}
  for (const [k, kind, of] of [['send_audio', 'audio', 'sender'], ['send_video', 'video', 'sender'], ['recv_audio', 'audio', 'receiver'], ['recv_video', 'video', 'receiver']] as const) {
    const l = codecs(kind, of)
    if (l) c[k] = l
  }
  if (Object.keys(c).length) out['codecs'] = c
  const dec = await mediaCaps('decodingInfo')
  if (dec) out['decoding'] = dec
  const enc = await mediaCaps('encodingInfo')
  if (enc) out['encoding'] = enc
  const con = n['connection'] as Obj | undefined
  if (con) {
    const k: Obj = {}
    for (const f of ['type', 'effectiveType', 'downlink', 'rtt', 'saveData']) if (has(con[f])) k[f] = con[f]
    if (Object.keys(k).length) out['connection'] = k
  }
  return Object.keys(out).length ? out : null
}

/** 문서 사건 하나 */
export interface PageEvent { readonly seq: number; readonly at: number; readonly type: string; readonly detail?: Obj }

/** 문서 사건 — visibility · pagehide/pageshow · freeze/resume · error · unhandledrejection(지난 probe 뒤 · 상한 200) */
export class PageWatch {
  private seq = 0
  private list: PageEvent[] = []
  private readonly offs: (() => void)[] = []

  start(): void {
    if (this.offs.length || typeof window === 'undefined' || typeof document === 'undefined') return
    const on = <K extends string>(target: EventTarget, type: K, fn: (e: Event) => void): void => {
      target.addEventListener(type, fn)
      this.offs.push(() => target.removeEventListener(type, fn))
    }
    on(document, 'freeze', () => this.push('freeze'))
    on(document, 'resume', () => this.push('resume'))
    on(window, 'pageshow', (e) => this.push('pageshow', { persisted: (e as PageTransitionEvent).persisted }))
    on(window, 'error', (e) => {
      const x = e as ErrorEvent
      this.push('error', { message: String(x.message ?? '').slice(0, 200), source: String(x.filename ?? '').slice(-120), line: x.lineno ?? null })
    })
    on(window, 'unhandledrejection', (e) => this.push('unhandledrejection', { reason: String((e as PromiseRejectionEvent).reason ?? '').slice(0, 200) }))
  }

  /** 다른 리스너가 넘긴 사건(visibilitychange · pagehide — 세션 리스너 하나를 함께 쓴다) */
  note(type: string, detail?: Obj): void { this.push(type, detail) }

  private push(type: string, detail?: Obj): void {
    this.seq += 1
    this.list.push(detail ? { seq: this.seq, at: Date.now(), type, detail } : { seq: this.seq, at: Date.now(), type })
    if (this.list.length > 200) this.list.shift()
  }

  /** 지난 probe 뒤 것 — 꺼내면 비운다 */
  take(): PageEvent[] {
    const out = this.list
    this.list = []
    return out
  }

  stop(): void {
    for (const f of this.offs.splice(0)) f()
  }
}
