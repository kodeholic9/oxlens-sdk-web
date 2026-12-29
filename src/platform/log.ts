// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-DIAG-LOG · SDK:RULE-DIAG-EVENTS · SDK:IMPL-LINK-PROJECTION 출입구 하나 · 연:DEV-TRN-SESSION-SECRET · model: claude-opus-5-5
import { Emitter } from './emitter.js'
import { wall } from './clock.js'

export type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error'
const RANK: Record<Level, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4 }

export interface LogEntry {
  readonly ts: number
  readonly level: Level
  readonly ns: string
  readonly msg: string
  readonly data?: unknown
}

/** 전이 기록 — 기록 없이 바뀌는 상태가 없다(SDK:IMPL-LINK-PROJECTION 출입구 하나 · SDK:RULE-DIAG-EVENTS transition) */
export interface Transition {
  readonly ts: number
  readonly layer: string
  readonly key: string
  readonly from: string
  readonly to: string
  readonly cause: string
  readonly label: string
  readonly rung?: number
  readonly attempt?: number
}

/** 링 버퍼 크기 — probe 에는 싣지 않는다(SDK:RULE-DIAG-LOG) */
export const RING = 500

/** 앱이 부른 공개 API 한 건(SDK:IMPL-DIAG-PROBE actions — 최근 15건 · probe 마다 통째로 · SDK:RULE-DIAG-LOG 굽힘) */
export interface Action { readonly seq: number; readonly at: number; readonly method: string; readonly args?: Record<string, unknown>; result?: string }
export const ACTIONS = 15

/** 디버그 빌드 상수 — 1층 묶음(esbuild define) · 3층 페이지 전역이 켠다 · 배포본(tsc)엔 없다(SDK:IMPL-LINK-PROJECTION 「디버그 빌드 · 시험」) */
declare const __OXLENS_DEBUG__: boolean | undefined

/** 디버그 빌드인가 — 실행 중 불변식 점검기를 켤지(Android `BuildConfig.DEBUG` 자리) */
export function debugBuild(): boolean {
  return typeof __OXLENS_DEBUG__ !== 'undefined' && __OXLENS_DEBUG__ === true
}

/**
 * 실행 중 불변식 점검(SDK:IMPL-LINK-PROJECTION 「디버그 빌드 · 시험」) — ★원장 전이만 본다(도메인에 상태를 따로 두지 않는다).
 * 규칙은 Android 와 하나 — 까닭 글자가 아니라 생성 라벨로 가른다(라벨은 두 SDK 가 같은 원천에서 생성):
 * ①전이는 출입구 경유 — 규격이 「출입구 하나」로 든 상태기(세션 SES · 서버별 연결 LINK · 발언권 FLR)마다 같은 키의 앞 to 와 이번 from 이 이어진다(SDK.* 판단 기록 · impossible 제외)
 * ②세션 층 복구 중 러너 전부 보류 — 세션이 ACTIVE 가 아닌데 시한이 넣은 연결 걸음(.wait_over* · .apply_timeout* 이고 까닭이 시계 — 웹 grace · timer · Android timer.*)이면 위반
 * ③방당 발언 의도 ≤ 1 — 누름 걸음(.press)이 NOPERM 밖에서 받아들여지면 위반
 * ④연결당 러너 ≤ 1 — 열린 러너가 있는 서버에 SDK.link_new 가 또 오면 위반
 * ⑤낡은 세대의 응답은 버려짐 — SDK.stale 바로 뒤 같은 방이 그 응답 이름의 까닭으로 전이하면 위반
 * ⑥재구축 칸 첫 방 입장은 분산을 거친다 — ROOM.C.NONE.rejoin 앞(그 방의 앞 전이 뒤)에 SDK.rebuild_jitter 가 없으면 위반
 * 시험 틀이 상태를 직접 넣으면 SDK.reset 으로 적는다 — 그 값을 앞 상태로 삼는다(주입을 가리지 않고 드러낸다)
 */
/** 「출입구 하나」 문장이 든 상태기(SDK:IMPL-LINK-PROJECTION — 세션 · 서버별 연결 · 발언권 trust · arming · phase) */
const CHAIN = new Set(['SES', 'LINK', 'FLR'])
/** 시계가 넣은 걸음인가 — 까닭 글자는 SDK 마다 다르다(웹 grace · timer · Android timer.*) */
const CLOCK = (cause: string): boolean => cause === 'grace' || cause === 'timer' || cause.startsWith('timer.')

export class Invariants {
  private readonly last = new Map<string, string>()
  private readonly lastSeq = new Map<string, number>()
  private readonly openLinks = new Set<string>()
  private session = 'DISCONNECTED'
  private seq = 0
  private jitterSeq = 0
  private stale: { key: string; cause: string } | null = null

  observe(t: Transition): string | null {
    this.seq += 1
    const k = `${t.layer}|${t.key}`
    let v: string | null = null
    const stale = this.stale
    this.stale = null
    if (t.label === 'SDK.link_new') {
      if (this.openLinks.has(t.key)) v = `연결당 러너 ≤ 1 — ${t.key} 에 러너가 이미 있다`
      this.openLinks.add(t.key)
      this.last.delete(k)
    } else if (t.label === 'SDK.link_gone') this.openLinks.delete(t.key)
    else if (t.label === 'SDK.rebuild_jitter') this.jitterSeq = this.seq
    else if (t.label === 'SDK.stale') this.stale = { key: t.key, cause: t.cause }
    else if (t.label === 'SDK.reset') this.last.set(k, t.to)
    else if (t.label.startsWith('SDK.') || t.cause === 'impossible') { /* 상태 줄이 아니다 */ }
    else {
      const prev = this.last.get(k)
      if (CHAIN.has(t.layer) && prev !== undefined && prev !== t.from) v = `전이는 출입구 경유 — ${t.layer} ${t.key} 앞 ${prev} · 이번 from ${t.from}(${t.label})`
      if (t.layer === 'LINK' && (t.label.includes('.wait_over') || t.label.includes('.apply_timeout')) && CLOCK(t.cause) && this.session !== 'ACTIVE') v = `세션 층 복구 중 러너 보류 — 세션 ${this.session} 인데 ${t.key} ${t.label}(${t.cause})`
      if (t.layer === 'FLR' && t.label.endsWith('.press') && t.from !== 'NOPERM') v = `방당 발언 의도 ≤ 1 — ${t.key} ${t.from} 에서 누름`
      if (t.layer === 'ROOM' && stale && stale.key === t.key && t.cause.startsWith(stale.cause)) v = `낡은 세대의 응답은 버려짐 — ${t.key} ${t.cause}`
      if (t.layer === 'ROOM' && t.label === 'ROOM.C.NONE.rejoin' && this.jitterSeq <= (this.lastSeq.get(t.key) ?? 0)) v = `재구축 칸 첫 방 입장은 분산을 거친다 — ${t.key} 앞에 분산 뽑기가 없다`
      if (t.layer === 'ROOM' && t.from === 'NONE') { this.last.delete(`FLR|${t.key}`); this.last.delete(`SUB|${t.key}`) }
      if (t.layer === 'SES') this.session = t.to
      // 상태를 안 바꾼 줄(내려간 동안 버린 통지)은 세지 않는다 — 내림은 이미 내려가 있어도 센다(그때마다 새로 뽑아야 한다)
      if (t.layer === 'ROOM' && (t.from !== t.to || t.label.endsWith('.down'))) this.lastSeq.set(t.key, this.seq)
      this.last.set(k, t.to)
    }
    return v
  }
}

/** 로그 원장 — 네임스페이스는 모듈 이름 · wire 를 쓸 때는 wire 어휘 그대로 · 전이 기록의 출입구(진단은 층 자체가 자리 — 영역마다 원장을 받아 쓴다) */
export class LogBook {
  readonly events = new Emitter<{ log: [LogEntry]; transition: [Transition] }>()
  private readonly ring: LogEntry[] = []
  private floor: Level = 'info'
  private actSeq = 0
  private readonly acts: Action[] = []
  /** 실행 중 불변식 점검기 — 디버그 빌드에서만(null 이면 끔) */
  private readonly inv: Invariants | null
  /** 본 위반(시험이 읽는다) — 위반은 error 로그(콘솔)로도 나간다 */
  readonly violations: string[] = []

  constructor(o: { checkInvariants?: boolean } = {}) {
    this.inv = (o.checkInvariants ?? debugBuild()) ? new Invariants() : null
  }

  /** 앱이 부른 공개 API 한 건을 적는다 — 결과는 돌려준 함수로(`ok` 또는 코드 · 이름) · 자격은 인자에 싣지 않는다(부르는 쪽이 짧은 값만 넘긴다) */
  act(method: string, args?: Record<string, unknown>): (result: string) => void {
    this.actSeq += 1
    const a: Action = args && Object.keys(args).length ? { seq: this.actSeq, at: wall(), method, args: redact(args) as Record<string, unknown> } : { seq: this.actSeq, at: wall(), method }
    this.acts.push(a)
    if (this.acts.length > ACTIONS) this.acts.shift()
    return (result) => { a.result = result }
  }

  actions(): readonly Action[] { return this.acts }

  setLevel(l: Level): void { this.floor = l }

  entries(): readonly LogEntry[] { return this.ring }

  write(level: Level, ns: string, msg: string, data?: unknown): void {
    const e: LogEntry = data === undefined ? { ts: wall(), level, ns, msg } : { ts: wall(), level, ns, msg, data: redact(data) }
    this.ring.push(e)
    if (this.ring.length > RING) this.ring.shift()
    if (RANK[level] < RANK[this.floor]) return
    this.events.emit('log', e)
    if (RANK[level] >= RANK.warn && typeof console !== 'undefined') console[level === 'error' ? 'error' : 'warn'](`[${ns}] ${msg}`, e.data ?? '')
  }

  scope(ns: string): Logger { return new Logger(this, ns) }

  /** 전이 하나 — transition 이벤트 · 로그(받지 않는 사건은 warn) */
  record(layer: string, key: string, from: string, to: string, label: string, cause: string, extra?: { rung?: number; attempt?: number }): void {
    const t: Transition = { ts: wall(), layer, key, from, to, cause, label, ...(extra ?? {}) }
    this.events.emit('transition', t)
    this.write(cause === 'impossible' ? 'warn' : 'debug', layer.toLowerCase(), `${key} ${from}→${to} ${label}`, cause === 'impossible' ? t : undefined)
    const why = this.inv?.observe(t) ?? null
    if (why) this.breach(why)
  }

  /** 점검기를 켰나 — 원장 전이로 볼 수 없는 불변식은 그 주인이 걸음마다 스스로 재서 breach 로 알린다 */
  get checking(): boolean { return this.inv !== null }

  breach(why: string): void {
    this.violations.push(why)
    ;(globalThis as { __OXLENS_INVARIANT_VIOLATIONS__?: string[] }).__OXLENS_INVARIANT_VIOLATIONS__?.push(why)
    this.write('error', 'domain/diag', `INVARIANT ${why}`)
  }

  /** 받지 않는 사건 — 조용히 무시하지 않는다(SDK:IMPL-LINK-PROJECTION 받지 않는 사건) */
  impossible(layer: string, key: string, from: string, entry: string): void {
    this.record(layer, key, from, from, entry, 'impossible')
  }
}

export class Logger {
  constructor(private readonly book: LogBook, readonly ns: string) {}
  trace(msg: string, data?: unknown): void { this.book.write('trace', this.ns, msg, data) }
  debug(msg: string, data?: unknown): void { this.book.write('debug', this.ns, msg, data) }
  info(msg: string, data?: unknown): void { this.book.write('info', this.ns, msg, data) }
  warn(msg: string, data?: unknown): void { this.book.write('warn', this.ns, msg, data) }
  error(msg: string, data?: unknown): void { this.book.write('error', this.ns, msg, data) }
}

const SECRET = new Set(['token', 'session_id', 'sessionId', 'Authorization', 'X-OxLens-Session', 'ice_pwd', 'publish_pwd', 'subscribe_pwd', 'pwd'])

/** 자격(토큰 · session_id · 세션 헤더 · ICE 암호)은 로그에 남기지 않는다 */
function redact(v: unknown, depth = 0): unknown {
  if (depth > 4 || v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = SECRET.has(k) ? '***' : redact(x, depth + 1)
  return out
}
