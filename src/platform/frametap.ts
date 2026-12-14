// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-DIAG-FRAMES · SDK:IMPL-DIAG-PROBE · SDK:RULE-PLAT-WEB · model: claude-opus-5-5
// 프레임 통과 변환 — SDK 가 만든 송신 · 수신마다 RTCRtpScriptTransform 을 걸어 프레임은 그대로 넘기고 메타만 적는다(데모 diag/probe.ts · qa frameTap 선례를 SDK 로 옮김).
// ★이미 다른 변환이 걸린 송수신은 건드리지 않는다(앱 · 시험 계측) · 통과 변환이 없는 엔진이면 아무것도 걸지 않는다.

/** 프레임 하나의 메타 — 내용은 지문만(앞 24 · 뒤 8 바이트 + 길이 · FNV-1a) · 음성 RED 는 주 블록으로(SDK:IMPL-DIAG-PROBE 자리 · context 202612/20261215a) */
export interface FrameRec {
  readonly kind: 'audio' | 'video'
  readonly ts: number
  readonly seq: number | null
  readonly ssrc: number | null
  readonly bytes: number
  readonly key: boolean | null
  readonly at: number
  readonly h: number
}

export type TapDir = 'tx' | 'rx'
type Port = RTCRtpSender | RTCRtpReceiver

interface Tap { readonly id: number; readonly dir: TapDir; readonly x: Port; readonly frames: FrameRec[] }

const KEEP_MS = 120_000

const WORKER = `onrtctransform = (e) => {
  const t = e.transformer
  t.readable.pipeThrough(new TransformStream({ transform(f, c) {
    try {
      const video = typeof RTCEncodedVideoFrame !== 'undefined' && f instanceof RTCEncodedVideoFrame
      const m = f.getMetadata()
      let d = new Uint8Array(f.data)
      if (!video && String(m.mimeType ?? '').toLowerCase() === 'audio/red') {
        let i = 0, sum = 0
        while (i < d.length && (d[i] & 0x80)) { sum += ((d[i + 2] & 0x03) << 8) | d[i + 3]; i += 4 }
        const at = i + 1 + sum
        if (i < d.length && at <= d.length) d = d.subarray(at)
      }
      let h = 2166136261 ^ d.length
      const mix = (b) => { h ^= b; h = Math.imul(h, 16777619) }
      for (let i = 0; i < Math.min(24, d.length); i++) mix(d[i])
      for (let i = Math.max(24, d.length - 8); i < d.length; i++) mix(d[i])
      postMessage({ id: t.options.id, kind: video ? 'video' : 'audio', ts: m.rtpTimestamp ?? f.timestamp ?? 0, seq: m.sequenceNumber ?? null, ssrc: m.synchronizationSource ?? null, bytes: d.length, key: video ? f.type === 'key' : null, at: performance.timeOrigin + performance.now(), h: h >>> 0 })
    } catch (err) { /* 메타를 못 읽어도 프레임은 넘긴다 */ }
    c.enqueue(f)
  } })).pipeTo(t.writable)
}`

/** 통과 변환이 되는 엔진인가 */
export function canTap(): boolean {
  return typeof RTCRtpScriptTransform !== 'undefined' && typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
}

/** 세션 하나에 하나 — 송수신마다 최근 120초 */
export class FrameTap {
  private worker: Worker | null = null
  private readonly taps: Tap[] = []
  private readonly byPort = new Map<Port, Tap>()
  /** 걸지 못한 까닭 — 다른 변환이 먼저 걸림 · 걸다 던짐(SDK:IMPL-DIAG-PROBE frames_off) */
  private readonly notTapped = new WeakMap<Port, 'occupied' | 'unsupported'>()

  constructor(readonly on: boolean) {}

  private ensureWorker(): Worker | null {
    if (this.worker || !this.on || !canTap()) return this.worker
    try {
      this.worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })))
      this.worker.onmessage = (e: MessageEvent<FrameRec & { id: number }>) => {
        const t = this.taps[e.data.id]
        if (!t) return
        const { id: _id, ...rec } = e.data
        t.frames.push(rec)
        const cut = rec.at - KEEP_MS
        while (t.frames.length && (t.frames[0]?.at ?? 0) < cut) t.frames.shift()
      }
    } catch { this.worker = null }
    return this.worker
  }

  /** 송신 · 수신 하나에 건다 — 이미 걸렸거나(다른 변환) 못 걸면 지나간다 */
  attach(x: Port, dir: TapDir): void {
    if (this.byPort.has(x)) return
    const w = this.ensureWorker()
    if (!w) return
    const holder = x as Port & { transform?: unknown }
    if (holder.transform) { this.notTapped.set(x, 'occupied'); return }
    const tap: Tap = { id: this.taps.length, dir, x, frames: [] }
    try { holder.transform = new RTCRtpScriptTransform(w, { id: tap.id }) } catch { this.notTapped.set(x, 'unsupported'); return }
    this.taps.push(tap)
    this.byPort.set(x, tap)
  }

  /** 그 연결의 송수신 전부 — 원격 offer 를 놓은 뒤 · 답 전(1pc) · 트랙 사건 */
  sweep(pc: RTCPeerConnection): void {
    if (!this.on) return
    for (const tr of pc.getTransceivers()) {
      this.attach(tr.sender, 'tx')
      this.attach(tr.receiver, 'rx')
    }
  }

  /** 걸렸나 */
  tapped(x: Port | null | undefined): boolean { return !!x && this.byPort.has(x) }

  /** 안 걸린 까닭 — 끔 · 엔진에 없음 · 다른 변환이 먼저 · 걸다 던짐 · 아직 걸 자리에 안 옴이면 null(모르는 것은 짓지 않는다) */
  offWhy(x: Port | null | undefined): 'disabled' | 'unsupported' | 'occupied' | null {
    if (x && this.byPort.has(x)) return null
    if (!this.on) return 'disabled'
    if (!canTap()) return 'unsupported'
    return x ? this.notTapped.get(x) ?? null : null
  }

  /** 그 송수신의 프레임 — at 이 [from, to] */
  framesOf(x: Port | null | undefined, from: number, to: number): FrameRec[] {
    const t = x ? this.byPort.get(x) : undefined
    return t ? t.frames.filter((f) => f.at >= from && f.at <= to) : []
  }

  /** 한 방향 · 한 종류의 프레임 전부 — 송수신을 가리지 않는다(말 단위) */
  framesBy(dir: TapDir, kind: 'audio' | 'video', from: number, to: number, ports?: readonly Port[]): FrameRec[] {
    const pick = ports ? this.taps.filter((t) => ports.includes(t.x)) : this.taps.filter((t) => t.dir === dir)
    return pick.flatMap((t) => t.frames.filter((f) => f.kind === kind && f.at >= from && f.at <= to))
  }

  /** 걸린 송수신 수 — 진단 */
  count(dir: TapDir): number { return this.taps.filter((t) => t.dir === dir).length }

  close(): void {
    try { this.worker?.terminate() } catch { /* 이미 끝났다 */ }
    this.worker = null
  }
}
