// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-SES-API · SDK:IMPL-SES-EVENTS · SDK:IMPL-SES-CLOCK · SDK:IMPL-LINK-PROJECTION 출입구 하나 · SDK:RULE-MOD-AREA-MIRROR domain/ses · 연:RULE-SES-FINGERPRINT · model: claude-opus-5-5
import * as SES from '../gen/session_client.js'
import * as SB from '../gen/session_binding.js'
import type { ResumeRes, LeaveBody, MlineTable, RoomSnapshot, ChatMessage, MessagesBody } from '../../internal/wire/ws.js'
import { Code } from '../../internal/wire/ws.js'
import { Signaling, type Inbound, type Reply } from '../../internal/ses/signaling.js'
import { Emitter } from '../../platform/emitter.js'
import { Queue } from '../../platform/queue.js'
import { sessionFingerprint } from '../../platform/sha256.js'
import { LogBook, type Logger } from '../../platform/log.js'
import { Timer, sleep } from '../../platform/clock.js'
import { Fault, fromFailure, closedFault, tokenFault } from '../../platform/fault.js'
import { httpBlob, httpJson, httpPut, httpUrl } from '../../platform/net.js'
import { decide } from '../../platform/capability.js'
import { pageTarget } from '../../platform/env.js'
import { settle, opusFmtpLine, type ClientOptions, type Settings } from '../defaults.js'
import { RoomTable } from '../room/table.js'
import type { RoomCore, RoomEvents } from '../room/core.js'
import type { LinkCore, LinkInfo } from '../link/core.js'
import { MediaRegistry } from '../pub/registry.js'
import type { LocalCore } from '../pub/local.js'
import { SesClock } from './clock.js'
import { Diag } from '../diag.js'

export type SessionState = 'disconnected' | 'connecting' | 'active' | 'resuming'
export type Health = 'ok' | 'degraded' | 'recovering' | 'offline'
export type Quality = 'excellent' | 'good' | 'poor' | 'lost'

export interface SessionInfo {
  readonly state: SessionState
  readonly recovering: boolean
  readonly reason: { readonly code: number; readonly name: string } | null
  readonly userId: string | null
  readonly pcMode: '1pc' | '2pc' | null
  readonly fingerprint: string | null
  readonly health: Health
  readonly quality: Quality
}

export type { Transition } from '../../platform/log.js'

export interface CoreEvents extends Record<string, unknown[]> {
  session: [SessionInfo]
  closed: [{ code: number; name: string; retryable: boolean }]
  rebuilt: []
  link: [LinkInfo]
  /** 받는 트랙 핸들은 방 이벤트가 든 그 형(SES 는 TRK 를 부르지 않는다 · tools/sdk_deps.json may_use) */
  track: [RoomCore, RoomEvents['track'][0]]
  /** 받을 수 없는 트랙 — 방 이벤트와 같은 페이로드에 방을 붙인다(초기 트랙은 join 앞에 걸어야 놓치지 않는다 — track 과 같다 · SDK:IMPL-TRK-RECEIVE) */
  trackUnreachable: [RoomCore, RoomEvents['trackUnreachable'][0]]
  probe: [unknown]
  talk: [unknown]
  stats: [unknown]
}

/** 입구 표의 입구 — 위 결합(session_binding)의 ENTRY 열쇠 그대로 */
export type Entry = keyof typeof SB.ENTRY
type Args<K extends Entry> = (typeof SB.ENTRY)[K] extends (s: SES.St, ...a: infer A) => unknown ? A : never

/** session_id 같은 불투명 문자열을 상태기의 작은 수로 — 같은지만 본다 · 0 은 내지 않는다(SDK:RULE-MOD-BINDING-VALUES) */
export class Interner {
  private readonly to = new Map<string, number>()
  private readonly from = new Map<number, string>()
  id(s: string): number {
    let n = this.to.get(s)
    if (n === undefined) { n = this.to.size + 1; this.to.set(s, n); this.from.set(n, s) }
    return n
  }
  str(n: number): string | undefined { return this.from.get(n) }
}

interface Waiter { resolve: () => void; reject: (f: Fault) => void }

/** 토큰 함수의 답 — 토큰이거나 못 구한 까닭(TOKEN_FAILED 실패 · TOKEN_REFUSED 더는 줄 수 없다) */
type TokenGot = { readonly token: string; readonly fault: null } | { readonly token: null; readonly fault: Fault }

const TRANSPORT = { code: 0, name: 'TRANSPORT' } as const

/**
 * 클라이언트 객체 하나의 접속 — 시그널링 · 세션 상태기 · 시계 · 토큰을 소유한다.
 * 절차는 위가 지은 세션 클라 상태기가 정한다 — 여기는 입구 표(어느 SDK 사건이 어느 입구를) · 효과 표(위 효과를 어느 표면으로) · 이음매 집행만.
 * 방 · 연결 · 발행은 이 객체가 직접 소유하고 이음매(위가 정한 받는 곳)대로 직접 부른다.
 */
export class Core {
  readonly cfg: Settings
  readonly book = new LogBook()
  readonly log: Logger
  readonly events = new Emitter<CoreEvents>()
  readonly sig: Signaling
  readonly rooms: RoomTable
  readonly links = new Map<string, LinkCore>()
  readonly media: MediaRegistry
  readonly diag: Diag
  /** 채팅이 꺼낼 사실 — 실시간 통지 · 묶음(`live` = 혼잡할 때 묶인 실시간 · 없으면 따라잡기) · 앱이 닫았다(영역 관계 CHAT → SES — 세션은 채팅을 모르고 넣기만 하고, 채팅이 직접 꺼낸다) */
  readonly chatInbox = new Queue<{ readonly t: 'message'; readonly body: ChatMessage } | { readonly t: 'messages'; readonly body: readonly ChatMessage[]; readonly live: boolean } | { readonly t: 'closed' }>()
  readonly sids = new Interner()
  readonly epochs = new Interner()
  /** 방 입장 식별자 join_id(연:RULE-ROOM-JOIN-ID) — 방 상태기는 같은지만 본다 */
  readonly jids = new Interner()
  readonly clock: SesClock
  /** 앱이 맡긴 함수가 마지막으로 준 토큰 — 접속 요청(BIND)과 HTTP 가 함께 쓴다 · 아직 없으면 빈 칸(연:DEV-SES-TOKEN-PROVIDER) */
  token = ''
  ses: SES.St = SES.initial()
  userId: string | null = null
  sessionId: string | null = null
  fingerprint: string | null = null
  reason: { code: number; name: string } | null = null
  quality: Quality = 'excellent'
  /** 이번 접속 시도가 실패한 사실 — 기다리는 connect() 를 이것으로 reject 한다 */
  private failure: Fault | null = null
  private connectWaiters: Waiter[] = []
  private activeWaiters: Waiter[] = []
  /** 지금 부르고 있는 토큰 함수 — 한 번에 하나 · 더 필요한 쪽은 이 답을 함께 기다린다(연:DEV-SES-TOKEN-PROVIDER) */
  private fetching: Promise<TokenGot> | null = null
  /** 세션이 기다리는 토큰 답의 번호 — 시한을 넘기거나 끝난 접속의 늦은 답은 받지 않는다 */
  private tokenSeq = 0
  /** 떠 있는 WS 점검 — 세션과 연결들이 하나를 함께 쓴다 */
  private probing: Promise<boolean> | null = null
  /** 재구축 칸 첫 ROOM_JOIN 의 분산 대기 — 세션이 소유한다 · close() 가 멈춘다(SDK:RULE-API-HANDLES 닫히면 아래 전부 닫힌다) */
  private jitter: Timer | null = null
  private readonly jitterRooms = new Set<RoomCore>()
  private ignoreGen = -1
  private resumeBody: ResumeRes | null = null
  private lastInfo = ''
  private readonly lastLink = new Map<string, string>()
  private pumping = false

  constructor(opts: ClientOptions) {
    this.cfg = settle(opts)
    this.log = this.book.scope('session')
    this.sig = new Signaling({ base: this.cfg.base, reqTimeoutMs: SES.TIMER_MS.TReq ?? 30000 }, this.book.scope('signaling'))
    this.rooms = new RoomTable(this)
    this.media = new MediaRegistry(this.cfg, this.book, this.links, this.rooms)
    this.diag = new Diag(this)
    this.clock = new SesClock(this, this.cfg.wakeDetectMs)
  }

  /** 클라이언트를 붙잡는 전역 리스너(pagehide · 재생 visibilitychange · 핫플러그 devicechange)는 connect() 에 달고 close() 에 뗀다 — 닫힌 클라이언트가 남지 않는다(SDK:RULE-API-HANDLES) */
  private readonly onPageHide = (): void => { this.diag.pageEvent('pagehide'); if (this.ses.cs !== 'DISCONNECTED') void this.close() }
  /** 브라우저 `online` — 망이 바뀌었다 · 붙어 있으면 미디어 연결이 없어도 WS 를 바로 점검하고(연:DEV-SES-NET-CHANGE-PROBE) 그 세션의 모든 연결에도 넣는다(위 입구 `online` · SDK:IMPL-LINK-PROJECTION) · 재접속을 다시 시작하거나 대기를 줄이지 않는다 */
  private readonly onOnline = (): void => {
    if (this.ses.cs === 'ACTIVE') void this.probeWs()
    for (const l of this.links.values()) l.online()
  }
  private watchPage(on: boolean): void {
    const w = this.cfg.disconnectOnPageLeave ? pageTarget() : null
    if (on) w?.addEventListener('pagehide', this.onPageHide)
    else w?.removeEventListener('pagehide', this.onPageHide)
    const n = pageTarget()
    if (on) n?.addEventListener('online', this.onOnline)
    else n?.removeEventListener('online', this.onOnline)
    this.rooms.playback.watch(on)
    this.diag.watchPage(on)
    this.media.watchDevices(on)
  }

  get opusLine(): string { return opusFmtpLine(this.cfg.opusFmtpDefault) }

  // ── 출입구 ────────────────────────────────────────────────────────────

  record(layer: string, key: string, from: string, to: string, label: string, cause: string, extra?: { rung?: number; attempt?: number }): void {
    this.book.record(layer, key, from, to, label, cause, extra)
  }

  /** 받지 않는 사건 — 조용히 무시하지 않는다(SDK:IMPL-LINK-PROJECTION 받지 않는 사건) */
  impossible(layer: string, key: string, from: string, entry: string): void {
    this.book.impossible(layer, key, from, entry)
  }

  // ── 앱 조작 셋(SDK:IMPL-SES-API) ──────────────────────────────────────

  /**
   * 접속 — ACTIVE 에 닿으면 resolve(처음 접속이든 복구든 어느 길로든) · DISCONNECTED 로 끝나면 reject.
   * 복구 중에 부르면 위가 남은 대기를 건너뛰고 곧바로 시도한다 · 이미 시도하는 중이면 그 시도에 맡긴다(연:DEV-SES-CONNECT-NOW).
   */
  connect(): Promise<void> {
    if (this.ses.cs === 'ACTIVE') return Promise.resolve()
    const p = new Promise<void>((resolve, reject) => this.connectWaiters.push({ resolve, reject }))
    if (this.ses.cs !== 'DISCONNECTED') {
      this.enter('connect', 'app', [], true)
      return p
    }
    this.watchPage(true)
    this.media.openForApp()
    this.failure = null
    // BIND 에 싣는 연결 모드 — 위 상태의 바깥 사실 칸(브라우저 능력)
    const pcAsk = decide(this.cfg.pcMode)
    const prev = this.ses
    this.ses = { ...this.ses, pcAsk }
    if (prev.pcAsk !== pcAsk) this.record('SES', 'session', prev.cs, prev.cs, 'SDK.pc_ask', 'capability')
    this.sig.begin()
    this.startPump()
    this.enter('connect', 'app', [])
    return p
  }

  /** 끊기 — 입구 disconnect 하나(방마다 나가지 않는다) · 응답을 기다리지 않는다 · 클라 주도 종료라 사유는 없다 · 놓는 것은 한 걸음의 끝(release)이 한다 */
  close(): Promise<void> {
    this.reason = null
    this.failure = null
    this.media.closingByApp()
    // 이미 끊긴 뒤면 접속 없이 달린 것(획득한 장치 · 장치 목록 리스너)만 놓는다
    if (!this.enter('disconnect', 'app', [], true)) this.release()
    return Promise.resolve()
  }

  /**
   * 모두 놓기 — 앱이 끊었든 SDK 가 포기했든 세션이 끝나면 이 절차 하나다(연:DEV-SES-GIVE-UP-CLOSES — 놓는 목록을 따로 두지 않는다).
   * WS · 방 · 미디어 연결은 위 이음매가 앞서 닫았다.
   */
  private release(): void {
    this.tokenSeq++
    this.fetching = null
    this.diag.close()
    this.chatInbox.push({ t: 'closed' })
    this.media.closeForApp()
    this.rooms.forgetHold()
    this.watchPage(false)
    this.dropJitter()
  }

  /** 연결 전 · 복구 중 요청은 기다린다(SDK:RULE-API-ASYNC) · 끝난 세션이면 closed */
  untilActive(): Promise<void> {
    if (this.ses.cs === 'ACTIVE') return Promise.resolve()
    if (this.ses.cs === 'DISCONNECTED') return Promise.reject(closedFault('CLOSED'))
    return new Promise((resolve, reject) => this.activeWaiters.push({ resolve, reject }))
  }

  /** WS 점검 — 시한 안에 무엇이든 받으면 산 것이다 · 아니면 소켓을 LEAVE 없이 닫는다(재접속으로) · 떠 있는 점검이 있으면 그것을 같이 기다린다 */
  probeWs(): Promise<boolean> {
    this.probing ??= this.sig.probe(this.cfg.wsProbeTimeoutMs).then((alive) => {
      if (!alive && this.ses.cs === 'ACTIVE') { this.log.warn('WS 점검 실패 — 소켓을 LEAVE 없이 닫는다'); this.sig.close() }
      return alive
    }).finally(() => { this.probing = null })
    return this.probing
  }

  // ── 토큰 — 앱이 맡긴 함수로 구한다(연:DEV-SES-TOKEN-PROVIDER) ────────────

  /** 토큰 함수를 부른다 — 부르는 중이면 그 답을 함께 기다린다 */
  private askToken(): Promise<TokenGot> {
    if (this.fetching) return this.fetching
    const run: Promise<TokenGot> = Promise.resolve().then(() => this.cfg.tokenProvider()).then((t): TokenGot => {
      if (t === null) return { token: null, fault: tokenFault('TOKEN_REFUSED') }
      if (typeof t !== 'string' || t === '') return { token: null, fault: tokenFault('TOKEN_FAILED') }
      // 버린 호출(시한 초과 · 끝난 접속)의 늦은 토큰은 쓰지 않는다
      if (this.fetching === run) this.token = t
      return { token: t, fault: null }
    }, (e: unknown): TokenGot => ({ token: null, fault: tokenFault('TOKEN_FAILED', e) })).finally(() => { if (this.fetching === run) this.fetching = null })
    this.fetching = run
    return run
  }

  /** 위 효과 token.fetch — 답은 입구 tokenRes */
  private fetchToken(): void {
    const mine = ++this.tokenSeq
    void this.askToken().then((got) => {
      if (mine !== this.tokenSeq) return
      if (got.fault) this.tokenFailed(got.fault)
      this.enter('tokenRes', got.fault ? got.fault.name : 'token', [got.fault ? 'NONE' : 'VALID', got.fault?.name === 'TOKEN_REFUSED'], true)
    })
  }

  private tokenFailed(f: Fault): void {
    this.failure = f
    this.reason = { code: 0, name: f.name }
  }

  /** HTTP 가 401 로 답했다 — 그 요청이 쓴 토큰 뒤에 새 토큰이 이미 있으면 그것 · 아니면 함수를 부른다 · 못 구하면 그 요청만 auth 로 실패(세션은 그대로) */
  private async freshToken(used: string): Promise<string> {
    if (this.token !== '' && this.token !== used) return this.token
    const run = this.askToken()
    const limit: Promise<TokenGot> = sleep(SES.TIMER_MS.TToken ?? 10000).then(() => ({ token: null, fault: tokenFault('TOKEN_FAILED') }))
    const got = await Promise.race([run, limit])
    if (got.fault) { if (this.fetching === run) this.fetching = null; throw got.fault }
    return got.token
  }

  // ── 입구 표 — 위 결합 ENTRY 를 지나 한 걸음 ─────────────────────────────

  /** 입구 하나 — 위가 안 받으면(null) 받지 않는 사건으로 적는다 · quiet 면 사건이 없던 것으로 둔다 · 받았는지를 돌려준다 */
  enter<K extends Entry>(name: K, cause: string, args: Args<K>, quiet = false): boolean {
    const f = SB.ENTRY[name] as unknown as (s: SES.St, ...a: Args<K>) => SES.Step | null
    const step = f(this.ses, ...args)
    if (!step) {
      if (!quiet) this.impossible('SES', 'session', this.ses.cs, name)
      return false
    }
    this.step(name, step, cause)
    return true
  }

  /** 시계가 넣는 만료 — T-bind · T-token 만료는 끊긴 사유 · 접속 실패 사실이다(SDK:IMPL-SES-API session.reason) */
  expired(t: SES.TimerName, cause: string): void {
    if (t === 'TBind') { this.reason = { code: 0, name: 'BIND_TIMEOUT' }; this.failure = closedFault('BIND_TIMEOUT') }
    // 답하지 않는 토큰 함수 — 그 호출을 버리고 다음 차례에 새로 부른다
    if (t === 'TToken') { this.tokenFailed(tokenFault('TOKEN_FAILED')); this.tokenSeq++; this.fetching = null }
    this.enter('expire', cause, [t])
  }

  /** 한 걸음의 집행 — plan() 이 돌려준 목록대로(보낼 것 · 소켓 · 타이머 · 이음매 · 효과) 직접 한다 */
  private step(entry: Entry, step: SES.Step, cause: string): void {
    const prev = this.ses
    const plan = SB.plan(step)
    this.ses = plan.state
    this.record('SES', 'session', prev.cs, this.ses.cs, plan.label, cause, { attempt: this.ses.tries })
    const over = this.ses.cs === 'DISCONNECTED' && prev.cs !== 'DISCONNECTED'
    if (over) for (const l of this.links.values()) l.closeForApp()
    for (const tx of plan.send) this.send(tx)
    this.sockFollow(prev)
    // 대기표 — 같은 세션이 이어졌으면(app.resumed) 들고 있던 요청이 이음매가 낼 새 요청보다 먼저 · 새 세션이면 버린다 · 끝났으면 closed(연:RULE-TRN-REQ-LIFE 3 · 4)
    if (this.ses.cs === 'ACTIVE' && prev.cs !== 'ACTIVE') this.sig.sessionUp(step.fx.includes('app.resumed'))
    if (over) this.sig.sessionEnd(closedFault('CLOSED'))
    this.clock.follow(entry, prev, plan.timers)
    for (const sm of plan.seams) this.seam(sm.fx)
    // 놓기가 알림보다 먼저다 — 앱이 closed 를 받았을 때는 다 놓여 있다
    if (over) { this.diag.sessionActive(false); this.release() }
    for (const f of step.fx) this.effect(f, entry, prev)
    if (this.ses.cs === 'ACTIVE' && prev.cs !== 'ACTIVE') {
      this.diag.sessionActive(true)
      for (const w of this.activeWaiters.splice(0)) w.resolve()
      for (const l of this.links.values()) l.sessionBack()
      // 끊긴 동안 버려진 음소거 알림을 다시 맞춘다(연:RULE-PUB-HELD)
      this.media.syncOut('session')
    }
    if (over) {
      const fault = this.failure ?? closedFault(entry === 'expire' ? 'BACKOFF_EXHAUSTED' : 'CLOSED')
      for (const w of this.connectWaiters.splice(0)) w.reject(fault)
      for (const w of this.activeWaiters.splice(0)) w.reject(closedFault('CLOSED'))
    }
    // 세션이 서고 끊긴 것은 누름의 가부를 바꾼다(SDK:IMPL-FLR-BUTTON 복구 중 거절)
    if ((this.ses.cs === 'ACTIVE') !== (prev.cs === 'ACTIVE')) for (const r of this.rooms.values()) r.linkChanged()
    this.surface()
  }

  private startPump(): void {
    if (this.pumping) return
    this.pumping = true
    void this.pump()
  }

  private async pump(): Promise<void> {
    for (;;) {
      const e = await this.sig.inbox.next()
      if (!e) break
      try { this.inbound(e) } catch (err) { this.log.error('수신 처리 실패', { err: String(err), stack: err instanceof Error ? err.stack : undefined }) }
    }
    this.pumping = false
  }

  /** 소켓 열림 · 끊김(입구 sockOpen · drop) · 통지 */
  private inbound(e: Inbound): void {
    if (e.t === 'open') {
      if (e.gen !== this.sig.generation) return
      this.enter('sockOpen', 'ws.open', [])
      return
    }
    if (e.t === 'close') {
      if (e.gen === this.ignoreGen) return
      const leave: LeaveBody | null = e.leave
      this.reason = leave ? { code: leave.code, name: leave.name } : { ...TRANSPORT }
      this.failure = leave ? new Fault({ code: leave.code, name: leave.name }) : closedFault('TRANSPORT')
      this.enter('drop', 'ws.close', [leave ? leave.code : 0])
      return
    }
    this.notify(e.op, e.body)
  }

  /** 통지 — 받는 영역으로 가른다(이 영역의 입구가 아니다) */
  private notify(op: string, body: unknown): void {
    const b = (body ?? {}) as Record<string, unknown>
    switch (op) {
      case 'PARTICIPANT_EVENT':
      case 'PARTICIPANT_STATE':
      case 'TRACK_EVENT':
      case 'TRACK_STATE': {
        const r = this.rooms.get(String(b['room_id'] ?? ''))
        if (r) r.delta(op, b)
        return
      }
      case 'ROOM_EVENT': {
        const r = this.rooms.get(String(b['room_id'] ?? ''))
        if (r) r.roomEvent(b)
        return
      }
      case 'MLINE_EVENT': {
        const t = b['table'] as MlineTable | undefined
        if (!t) return
        this.links.get(t.sfu_id)?.mlineEvent(t)
        return
      }
      case 'LINK_EVENT': {
        // 정의된 type 은 suspect 하나 — 모르는 type 은 ACK 만(값 추가는 additive · 연:RULE-LINK-EVENT-CONTRACT)
        if (b['type'] !== 'suspect') return
        this.links.get(String(b['sfu_id'] ?? ''))?.linkEvent(String(b['ufrag'] ?? ''))
        return
      }
      case 'MESSAGE': {
        this.chatInbox.push({ t: 'message', body: body as ChatMessage })
        return
      }
      case 'MESSAGES': {
        const m = body as MessagesBody
        this.chatInbox.push({ t: 'messages', body: m.messages ?? [], live: m.live === true })
        return
      }
      case 'TASK': {
        if (b['phase'] === 'request' && b['type'] === 'probe') void this.diag.probeTask(Number(b['req_id'] ?? 0), b['params'])
        return
      }
      default:
        this.log.debug(`모르는 통지 ${op} — ACK 만 했다`)
    }
  }

  private sockFollow(prev: SES.St): void {
    if (this.ses.sock === 'OPENING' && prev.sock !== 'OPENING') this.sig.connect()
    // 닫힘 = 열린 소켓도 여는 중인 소켓도 닫는다(여는 중에 끊기면 그 소켓 · T-req 시계가 남는다)
    if (this.ses.sock === 'CLOSED' && prev.sock !== 'CLOSED') {
      this.ignoreGen = this.sig.generation
      this.sig.close()
    }
  }

  // ── 보낼 것 · 받은 응답 ───────────────────────────────────────────────

  private send(tx: SES.Tx): void {
    switch (tx.ws) {
      case 'BIND': {
        const body: Record<string, unknown> = { token: this.token, client_ver: this.cfg.clientVer, pc_mode: tx.pc_mode }
        if (tx.session_id !== undefined) { const s = this.sids.str(tx.session_id); if (s) body['session_id'] = s }
        this.sig.request('BIND', body).then((r) => this.bindReply(r), () => undefined)
        return
      }
      case 'RESUME': this.sig.request('RESUME', {}).then((r) => this.resumeReply(r), () => undefined); return
      case 'HEARTBEAT': this.sig.request('HEARTBEAT', undefined).catch(() => undefined); return
      case 'LEAVE': this.ignoreGen = this.sig.generation; this.sig.sendLeave(); return
    }
  }

  /** 접속 응답 — 입구 bindRes · 2003 은 앱에 알리지 않는다(함수를 다시 부른다) · 이번 접속에서 함수가 준 토큰마저 만료면 토큰을 못 구한 것이다 */
  private bindReply(r: Reply): void {
    const b = (r.body ?? {}) as Record<string, unknown>
    const code = r.ok ? 0 : Number(b['code'] ?? 5003)
    const sid = r.ok ? String(b['session_id'] ?? '') : ''
    const m = {
      code, part: (r.ok ? 'res' : 'fail') as SES.Part,
      heartbeat_interval: Number(b['heartbeat_interval'] ?? 0),
      pc_mode: (b['pc_mode'] === '1pc' ? '1pc' : '2pc') as SES.PcMode,
      resume_window_ms: Number(b['resume_window_ms'] ?? 0),
      session_id: r.ok ? this.sids.id(sid) : 0,
    }
    if (r.ok) { this.userId = String(b['user_id'] ?? ''); this.sessionId = sid; this.fingerprint = sid ? sessionFingerprint(sid) : null }
    else if (code === Code.TOKEN_EXPIRED.code) { if (this.ses.asked) this.tokenFailed(tokenFault('TOKEN_FAILED')) }
    else { this.failure = fromFailure(r.body); this.reason = { code: 0, name: 'BIND_FAILED' } }
    this.enter('bindRes', r.ok ? 'BIND.res' : `BIND.${code}`, [m])
  }

  /** 이어받기 응답 — 입구 resumeRes */
  private resumeReply(r: Reply): void {
    this.resumeBody = r.ok ? (r.body as ResumeRes) : null
    this.enter('resumeRes', r.ok ? 'RESUME.res' : `RESUME.${fromFailure(r.body).code}`, [{ part: r.ok ? 'res' : 'fail' }])
    this.resumeBody = null
  }

  // ── 이음매 — 받는 곳은 위가 정했다 ───────────────────────────────────

  private seam(fx: SES.SeamFx): void {
    switch (fx) {
      case 'floor.down_all': for (const r of this.rooms.values()) r.floor.down(); break
      case 'rooms.down_all': this.dropJitter(); for (const r of [...this.rooms.values()]) r.downAll(); break
      case 'rooms.close_all': for (const r of [...this.rooms.values()]) r.closeAll(); break
      case 'media.close_all': for (const l of [...this.links.values()]) l.closeAll(); break
      case 'media.repair': for (const l of this.links.values()) l.repair(); break
      case 'rooms.rejoin': this.rejoinAll([...this.rooms.values()]); break
      case 'pub.reregister_all': this.media.reregisterAll(null); break
      case 'rooms.snapshot': this.resumeSnapshots(); break
      case 'aff.resume_check': this.rooms.aff.resumeCheck(this.resumeBody?.pub_rooms); break
      case 'pub.resume_check': this.media.resumeCheck(this.resumeBody?.publications ?? []); break
    }
  }

  /** 재구축 칸의 첫 ROOM_JOIN 은 0 ~ massJitterMs 균등 무작위로 늦춘다(연:RULE-SES-REBUILD-JITTER) */
  rejoinAll(rooms: RoomCore[]): void {
    const marked = rooms.filter((r) => r.st.want && r.st.rs === 'NONE')
    if (!marked.length) return
    for (const r of marked) this.jitterRooms.add(r)
    this.jitter ??= new Timer(this.cfg.wakeDetectMs)
    if (this.jitter.armed) return
    const delay = Math.floor(Math.random() * this.cfg.massJitterMs)
    this.record('SES', 'session', this.ses.cs, this.ses.cs, 'SDK.rebuild_jitter', `${delay}ms`)
    this.jitter.start(delay, () => {
      const due = [...this.jitterRooms]
      this.jitterRooms.clear()
      for (const r of due) if (this.rooms.get(r.id) === r) r.rejoin()
    })
  }

  /** 늦춰 둔 다시 들어가기를 버린다 — 세션이 또 내려가면 새 세션의 재구축이 새로 뽑는다(연결 전에 울리면 그 입장은 새 세션이 서며 버려진다) */
  private dropJitter(): void {
    this.jitter?.stop()
    this.jitterRooms.clear()
  }

  private resumeSnapshots(): void {
    const body = this.resumeBody
    const snap: Record<string, RoomSnapshot> = body?.snapshot ?? {}
    for (const t of body?.mline_tables ?? []) this.links.get(t.sfu_id)?.pendingTable(t)
    for (const r of [...this.rooms.values()]) r.resumeSnap(snap[r.id] ?? null)
    // 끊긴 동안 나간 방 — 서버에는 남아 있고 이쪽에는 핸들이 없다 · 위 상태기의 처음 상태에 같은 입구를 넣는다(연:DEV-ROOM-LEAVE-OFFLINE)
    for (const [id, s] of Object.entries(snap)) if (!this.rooms.has(id)) this.rooms.orphan(id, s)
  }

  // ── 효과 표 — 낼 표면은 결합(effect)이 정한다 · 덧붙임만 여기 ─────────

  /** prev = 이 걸음 앞의 상태 — est 가 거짓이면 처음 접속이다(이 접속으로 한 번도 ACTIVE 에 닿지 않았다) */
  private effect(f: SES.Fx, entry: Entry, prev: SES.St): void {
    const { event, action } = SB.effect(f)
    if (action === 'tokenProvider') this.fetchToken()
    if (f === 'app.connected' || f === 'app.resumed' || f === 'app.rebuilt') {
      this.reason = null
      this.failure = null
      for (const w of this.connectWaiters.splice(0)) w.resolve()
    }
    // 처음 접속의 실패는 이벤트 대신 기다리던 connect() 의 reject 하나로 알린다(SDK:IMPL-SES-EVENTS 효과 표)
    if (event) this.emit(event, entry)
    // 덧붙임 — 앱이 close() 로 끊은 것이 아니면 closed 도 낸다
    if (f === 'app.disconnected' && entry !== 'disconnect' && prev.est) this.emit('closed', entry)
  }

  private emit(e: SB.SessionEvent, entry: Entry): void {
    switch (e) {
      case 'session': this.surface(true); return
      case 'rebuilt': this.events.emit('rebuilt'); return
      case 'closed': {
        // retryable — 백오프 소진(입구 expire)만 다시 부를 보람이 있다 · 끊김 사유(drop) · 클라 버그(bindRes) · 더는 못 주는 토큰(tokenRes)은 아니다
        const r = entry === 'bindRes' ? (this.failure ?? { code: 1002, name: 'INVALID_PAYLOAD' }) : (this.reason ?? TRANSPORT)
        this.events.emit('closed', { code: r.code, name: r.name, retryable: entry === 'expire' })
        return
      }
      default: {
        const missing: never = e
        throw new Error(`효과 표에 없는 이벤트: ${String(missing)}`)
      }
    }
  }

  // ── 방 · 연결 찾기 · HTTP ─────────────────────────────────────────────

  linkFor(sfuId: string | null): LinkCore | undefined {
    return sfuId === null ? undefined : this.links.get(sfuId)
  }

  roomsOn(sfuId: string | null): RoomCore[] {
    return [...this.rooms.values()].filter((r) => r.sfuId !== null && r.sfuId === sfuId)
  }

  /** 방이 다른 서버로 옮겨 갔다 — 미디어를 포기한 옛 서버에 남은 방이 없으면 그 연결을 지운다 */
  dropLost(sfuId: string): void {
    const l = this.links.get(sfuId)
    if (l?.state === 'lost' && this.roomsOn(sfuId).length === 0) l.roomLeft(true)
  }

  localsOn(sfuId: string | null): LocalCore[] { return this.media.on(sfuId) }

  /** 토큰을 싣는 HTTP 하나 — 실을 토큰이 없으면 보내기 전에 구한다(막 받은 토큰이 401 이면 다시 부르지 않는다) · 401 이면 새 토큰으로 한 번 다시 보낸다 · 토큰을 못 구하면 이 요청만 auth 로 실패한다(연:DEV-SES-TOKEN-PROVIDER) */
  private async withToken<R extends { readonly status: number }>(send: (auth: Record<string, string>) => Promise<R>, first?: Record<string, string>): Promise<R> {
    const used = this.token
    const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` })
    if (!first && used === '') return send(bearer(await this.freshToken(used)))
    const r = await send(first ?? bearer(used))
    if (r.status !== 401) return r
    return send(bearer(await this.freshToken(used)))
  }

  /** HTTP — 세션 헤더 갈래(연:RULE-TRN-HTTP-AUTH-TWO) */
  async http(method: string, path: string, body?: unknown, bearer = false): Promise<unknown> {
    const first = !bearer && this.sessionId ? { 'X-OxLens-Session': this.sessionId } : undefined
    const r = await this.withToken((auth) => httpJson(method, httpUrl(this.cfg.base, path), auth, body), first)
    if (r.status >= 400) throw fromFailure(r.body)
    return r.body
  }

  /** 파일 바이트 보내기 — `files/{id}` 꼴이면 `{base}/` 뒤에 붙여 토큰을 머리로 · `https://` 면 저장소의 서명 주소라 그대로 · 토큰 없이(연:RULE-CHAT-FILE-UPLOAD) */
  async put(url: string, body: Blob, headers: Readonly<Record<string, string>> = {}): Promise<void> {
    const signed = /^https?:\/\//.test(url)
    const r = signed
      ? await httpPut(url, { ...headers }, body)
      : await this.withToken((auth) => httpPut(httpUrl(this.cfg.base, '/' + url.replace(/^\/+/, '')), { ...headers, ...auth }, body))
    if (r.status >= 300) throw fromFailure(r.body)
  }

  /** 녹취 받기 — `{base}/{path}` · 토큰은 머리로만(주소에 싣지 않는다 — 연:RULE-CHAT-REC-FILE) */
  async blob(path: string): Promise<Blob> {
    const r = await this.withToken((auth) => httpBlob(httpUrl(this.cfg.base, '/' + path.replace(/^\/+/, '')), auth))
    if (!r.blob) throw fromFailure(r.body)
    return r.blob
  }

  // ── 표면 — 파생값은 여기 한 곳에서만 계산한다 ──────────────────────────

  get sessionState(): SessionState {
    return this.ses.cs.toLowerCase() as SessionState
  }

  /** resuming · 세션(또는 그 서버) 재구축 중인 방 · up 이 아닌 연결(그 서버 첫 수립 중은 뺀다) */
  get recovering(): boolean {
    if (this.ses.cs === 'RESUMING') return true
    for (const r of this.rooms.values()) if (r.rebuilding) return true
    // 포기한 서버(lost)는 세지 않는다 — SDK 가 더 하는 일이 없다
    for (const l of this.links.values()) if (l.everUp && l.state !== 'up' && l.state !== 'lost') return true
    return false
  }

  get health(): Health {
    // 세션이 끝났거나(DISCONNECTED — close() 뒤 · SDK 가 포기한 뒤) 끊겨 다시 붙는 중이면 offline(SDK:IMPL-SES-API client.health) · 미디어를 포기한 서버가 있어도 offline
    if (this.ses.cs !== 'ACTIVE') return 'offline'
    let h: Health = 'ok'
    for (const r of this.rooms.values()) if (r.rebuilding) h = 'recovering'
    for (const l of this.links.values()) {
      const s = l.state
      if (l.blocked || s === 'lost') return 'offline'
      if (s === 'rebuilding') h = 'recovering'
      else if ((s === 'wobbly' || s === 'restarting') && h === 'ok') h = 'degraded'
    }
    return h
  }

  info(): SessionInfo {
    return { state: this.sessionState, recovering: this.recovering, reason: this.reason, userId: this.userId, pcMode: this.ses.cs === 'ACTIVE' || this.sessionId ? this.ses.pcm : null, fingerprint: this.fingerprint, health: this.health, quality: this.quality }
  }

  /** 상태 · recovering · reason · health · quality 가 바뀔 때마다 session 이벤트 */
  surface(force = false): void {
    const i = this.info()
    const key = JSON.stringify(i)
    if (!force && key === this.lastInfo) return
    this.lastInfo = key
    this.events.emit('session', i)
  }

  /** 서버마다 연결 상태 — 바뀔 때마다 link 이벤트(같은 값은 다시 내지 않는다) */
  emitLink(info: LinkInfo): void {
    const key = JSON.stringify(info)
    if (this.lastLink.get(info.server) !== key) {
      this.lastLink.set(info.server, key)
      this.events.emit('link', info)
    }
    this.surface()
  }

  dispose(): void {
    this.sig.dispose()
    this.clock.stop()
  }
}
