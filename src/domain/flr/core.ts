// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-FLR-BUTTON · SDK:IMPL-FLR-EXPOSE · SDK:IMPL-FLR-TRUST · SDK:RULE-FLR-MIC-POWER · SDK:RULE-FLR-TALK-TAIL · SDK:RULE-FLR-ROOM-SWITCH · SDK:RULE-FLR-RECOVERY · SDK:RULE-MOD-AREA-MIRROR domain/flr · model: claude-opus-5-5
// 옛 domain/floor.ts 를 옮겨 왔다.
import * as FLR from '../gen/floor_client.js'
import * as PB from '../gen/ptt_binding.js'
import { Timers, Revoke } from '../../internal/wire/floor_consts.js'
import * as Mbcp from '../../internal/flr/mbcp.js'
import { Emitter } from '../../platform/emitter.js'
import { Timer, sleep, wall } from '../../platform/clock.js'
import { Fault, closedFault, stateFault } from '../../platform/fault.js'
import type { Logger } from '../../platform/log.js'
import type { RoomCore } from '../room/core.js'
import type { MediaRegistry } from '../pub/registry.js'
import type { AffCore } from '../aff/core.js'
import { TalkTail, tailPlan, type TailDrop } from './tail.js'
import type { Press, Presser } from './press.js'

export type Phase = 'off' | 'no_permission' | 'pending_request' | 'has_permission' | 'pending_release' | 'queued'
export type LastEnd = 'released' | 'revoked' | 'denied' | 't132_expired' | 'no_response' | 'moved' | 'left' | 'rebuilt' | 'arm_failed'
export type ArmingStage = 'register' | 'select' | 'transport'
export type PressSource = 'user' | 'accessory' | 'app'

export interface PttState {
  readonly phase: Phase
  readonly remainingSec?: number
  readonly priority?: number
  readonly queue?: { readonly position: number }
  readonly acceptPending: boolean
  readonly talkingSince?: number
  /** 내 발언의 발언 id — 허가에 실린 것(연:RULE-FLR-TLV) = 그 발언 기록의 msgId(연:RULE-CHAT-TALK) · 이 필드 전의 서버면 없다(SDK:IMPL-FLR-EXPOSE) */
  readonly talkId?: string
  readonly lastDeny?: { readonly cause: number; readonly text?: string }
  readonly lastRevoke?: { readonly cause: number; readonly text?: string }
  readonly canRequest: boolean
  readonly source?: PressSource
  readonly lastEnd?: LastEnd
  readonly trusted: boolean
  readonly arming: boolean
  readonly armingStage?: ArmingStage
  readonly lastError?: Fault
  readonly mic: 'hot' | 'hot_standby' | 'cold'
}

/** 사건별 편의 이벤트 — state 와 같은 순간 */
export type Extra = 'granted' | 'denied' | 'revoked' | 'queued' | 'released'

export interface FloorEvents extends Record<string, unknown[]> {
  state: [PttState]
  granted: [PttState]
  denied: [PttState]
  revoked: [PttState]
  queued: [PttState]
  released: [PttState]
  speaker: [{ userId: string | null; trackIds: string[]; talkId?: string }]
}

/** 입구 표의 입구 — 위 결합(ptt_binding)의 ENTRY 열쇠 그대로 */
export type Entry = keyof typeof PB.ENTRY
type Args<K extends Entry> = (typeof PB.ENTRY)[K] extends (s: FLR.Cl, ...a: infer A) => unknown ? A : never

/** 발언권이 쓰는 SDK 기본값 — 타이머의 깨어남 문턱 · 손 뗀 뒤 말끝 길이(정책:sdk.pttTailMs) */
export interface FlrSettings { readonly wakeDetectMs: number; readonly pttTailMs: number }

const PHASE: Record<FLR.CState, Phase> = { NOPERM: 'no_permission', PREQ: 'pending_request', PERM: 'has_permission', PREL: 'pending_release', QUEUED: 'queued' }
/** arming 의 DC 열림 기다림을 다시 보는 간격 — 시한은 없다(연결 복구가 판정한다) */
const ARM_POLL_MS = 50

/**
 * 방마다 발언권 하나 — 위가 지은 발언권 클라 상태기 하나.
 * 절차 · 보낼 것 · 타이머 · 효과는 위가 정한다 — 여기는 입구 표(어느 SDK 사건이 어느 입구를) · 효과 표(위 효과를 어느 표면으로) · 이음매 집행만.
 * 발언권은 세션 · 연결 · 트랙 영역을 부르지 않는다(may_use = AFF · PUB · ROOM) — DC 송신 · 연결 단계 · 슬롯 트랙 · 기록은 방이 내준다.
 */
export class FloorCore implements Presser {
  st: FLR.Cl = FLR.initial()
  readonly events = new Emitter<FloorEvents>()
  priority = 0
  input: 'hold' | 'toggle' = 'hold'
  private readonly timers = new Map<FLR.TimerName, Timer>()
  /** 회수 사유 2(상한) 뒤 재요청 차단(연:RULE-FLR-TIMERS T9) — 끝나면 canRequest 가 바뀐다 */
  private readonly t9: Timer
  /** 손 뗀 뒤 말끝(SDK:RULE-FLR-TALK-TAIL) — has_permission 동안만 산다 */
  private readonly tail: TalkTail
  private held = false
  private armingStage: ArmingStage | undefined
  private cancel = false
  /** 지금 arming 의 번호 — 복구 중이 되어 거절하면 올린다(떠 있던 단계가 돌아와도 이어 가지 않는다) */
  private armSeq = 0
  private source: PressSource | undefined
  private lastEnd: LastEnd | undefined
  private lastDeny: { cause: number; text?: string } | undefined
  private lastRevoke: { cause: number; text?: string } | undefined
  private lastError: Fault | undefined
  private trusted = true
  private talkingSince: number | undefined
  private remainingSec: number | undefined
  private grantedPrio: number | undefined
  private queuePos: number | undefined
  /** 내 허가의 발언 id(GRANTED) */
  private talkId: string | undefined
  /** 지금 화자의 발언 id(TAKEN · 내 허가면 GRANTED) — IDLE 이면 비운다 */
  private speakerTalk: string | undefined
  /** 지금 넣는 서버 사건 — 효과 덧붙임(lastDeny · queue · lastRevoke)이 그 내용을 읽는다 */
  private lastRx: Mbcp.FloorRx | null = null
  /** hold 승계 — 승계 허가 걸음이 끝난 뒤 입구 intent */
  private intentOwed = false
  private lastKey = ''
  private speakerKey = ''
  private lastSpeaker: string | null | undefined
  private disposed = false

  constructor(private readonly room: RoomCore, private readonly media: MediaRegistry, private readonly aff: AffCore, private readonly cfg: FlrSettings, private readonly log: Logger, private readonly pressing: Press) {
    for (const t of ['T101', 'T100', 'T104', 'T132'] as const) this.timers.set(t, new Timer(cfg.wakeDetectMs))
    this.t9 = new Timer(cfg.wakeDetectMs)
    this.tail = new TalkTail(cfg.wakeDetectMs)
  }

  get phase(): Phase {
    if (this.st.cs === 'NOPERM' && !this.media.hasHalfMic(this.room.sfuId)) return 'off'
    return PHASE[this.st.cs]
  }

  /** 이 방의 누름이 준비 중이다 — 사용자에 하나라 Press 가 쥔다 */
  private get arming(): boolean { return this.pressing.at === this }

  get acceptPending(): boolean { return this.st.cs === 'QUEUED' && this.st.sub === 'GRANTED' }

  get canRequest(): boolean {
    const p = this.phase
    return this.room.st.rs === 'JOINED' && this.trusted && this.room.permission.floorRequest && (p === 'off' || p === 'no_permission') && !this.t9.armed && this.blocked() === null && !this.arming && this.pressing.busy(this.room.id) === null
  }

  /** 발언권을 원하거나 쥔 중(no_permission 밖) — 마이크를 반납하지 않는다(SDK:RULE-FLR-MIC-POWER) */
  get wantsFloor(): boolean { return this.st.cs !== 'NOPERM' }

  /** 이 방에 지금 화자가 있다(남이든 나든) — 마이크를 데운 채 두고 cold 시계를 멈춘다(SDK:RULE-FLR-MIC-POWER 「남이 말해도 데운다」 · 상태로 판정) */
  get speaking(): boolean { return !this.disposed && this.st.shown !== null }

  get mic(): 'hot' | 'hot_standby' | 'cold' {
    if (this.st.cs === 'PERM' || this.st.cs === 'PREL') return 'hot'
    return this.media.halfMicCold(this.room.sfuId) ? 'cold' : 'hot_standby'
  }

  snapshot(): PttState {
    const s: { -readonly [K in keyof PttState]: PttState[K] } = { phase: this.phase, acceptPending: this.acceptPending, canRequest: this.canRequest, trusted: this.trusted, arming: this.arming, mic: this.mic }
    if (this.remainingSec !== undefined && (this.st.cs === 'PERM' || this.acceptPending)) s.remainingSec = this.remainingSec
    if (this.grantedPrio !== undefined && this.st.cs === 'PERM') s.priority = this.grantedPrio
    if (this.st.cs === 'QUEUED' && this.queuePos !== undefined) s.queue = { position: this.queuePos }
    if (this.talkingSince !== undefined && this.st.cs === 'PERM') s.talkingSince = this.talkingSince
    if (this.talkId !== undefined && this.st.cs === 'PERM') s.talkId = this.talkId
    if (this.lastDeny) s.lastDeny = this.lastDeny
    if (this.lastRevoke) s.lastRevoke = this.lastRevoke
    if (this.source) s.source = this.source
    if (this.lastEnd) s.lastEnd = this.lastEnd
    if (this.arming && this.armingStage) s.armingStage = this.armingStage
    if (this.lastError) s.lastError = this.lastError
    return s
  }

  /** 바뀔 때마다 state 하나(같은 값은 다시 내지 않는다) · 사건별 편의 이벤트는 그 뒤에 같은 값으로 */
  surface(extras: readonly Extra[] = []): void {
    const s = this.snapshot()
    const key = JSON.stringify({ ...s, lastError: s.lastError?.name })
    if (key !== this.lastKey) {
      this.lastKey = key
      this.events.emit('state', s)
    }
    for (const e of extras) this.events.emit(e, s)
    this.pressing.changed()
  }

  // ── 버튼 계약(SDK:IMPL-FLR-BUTTON) ────────────────────────────────────

  /** 발언 의지 — 접수에 resolve(arming 에 들어갔거나 입구에 닿았다) · 허가는 granted */
  async press(o: { source?: PressSource } = {}): Promise<void> {
    if (this.disposed || this.room.sessionClosed) throw closedFault('CLOSED')
    this.source = o.source ?? 'user'
    // 멈춘 동안의 누름은 그 자리에서 거절한다 — 되돌린 뒤에 넣지 않는다(SDK:RULE-API-SUSPEND)
    if (this.room.hold !== null) { this.refuse(stateFault('STATE_SUSPENDED')); return }
    // 다른 방의 발언이 진행 중이면 그 자리에서 거절한다 — 진행 중이던 방은 그대로다(SDK:RULE-FLR-ROOM-SWITCH)
    const busy = this.pressing.busy(this.room.id)
    if (busy) { this.refuse(busy); return }
    this.held = true
    if (this.acceptPending && this.input === 'toggle') { this.enter('intent', 'press', []); return }
    // 말끝 중 다시 누름 — 놓지 않고 말을 잇는다(발언권을 쥔 채다 · 위 입구에 넣지 않는다)
    if (this.tail.pending) { this.dropTail('press'); this.pressing.changed(); return }
    // arming 중 다시 누름 — 앞의 release 가 건 취소를 되살린다(버튼은 눌려 있다 · 연:RULE-FLR-PROC-PRESS)
    if (this.arming) { this.cancel = false; this.pressing.changed(); return }
    if (this.st.cs !== 'NOPERM') { this.enter('press', 'press', [this.priority]); return }
    const no = this.blocked()
    if (no) { this.refuse(no); return }
    this.cancel = false
    this.lastError = undefined
    const run = ++this.armSeq
    this.pressing.take(this)
    this.surface()
    void this.arm(run)
  }

  /** 이 방의 발언이 진행 중이다 — 준비 · 요청 · 말하는 중. 차례 대기와 놓은 뒤(말끝 · 반환 · 취소한 준비)는 아니다(SDK:RULE-FLR-ROOM-SWITCH) */
  get engaged(): boolean { return !this.disposed && ((this.arming && !this.cancel) || this.st.cs === 'PREQ' || (this.st.cs === 'PERM' && !this.tail.pending)) }

  /** 발언 방이 이 방을 떠난다 — 준비를 그 자리에서 끝낸다(오류가 아니다 · 손을 뗀 뒤 다른 방을 눌렀으면 취소 · 앱이 발언 방을 뺐으면 옮김) */
  overtaken(): void {
    this.log.debug('발언 방이 떠나 누름의 준비를 끝낸다', { room: this.room.id, stage: this.armingStage ?? null })
    if (!this.stopIfCancelled(this.armSeq)) this.stop('moved')
  }

  /** 발언 방을 골라야 한다 — 이 방이 발언 방이 아니거나 · 전환이 떠 있어 그 답이 발언 방을 바꾼다 */
  private get away(): boolean { return this.aff.speakingRoom !== this.room.id || this.aff.moving }

  /** 복구 중이라 지금 할 수 없는 누름인가 — 발언 방이 이 방이고 마이크가 이미 발행돼 있으면 WS 없이도 된다(발언권은 DC 로 간다) */
  private blocked(): Fault | null {
    return this.room.floorBlocked(this.away || !this.media.halfMicReady(this.room.sfuId))
  }

  /** 누름을 그 자리에서 거절한다 — 기억했다가 복구 뒤에 넣지 않는다(SDK:RULE-API-ASYNC 복구 중 입력) */
  private refuse(f: Fault): void {
    this.lastError = f
    this.stop('arm_failed')
  }

  /** 누름의 준비를 끝낸다 — 떠 있던 단계가 돌아와도 이어 가지 않는다 */
  private stop(end: LastEnd, extras: readonly Extra[] = []): void {
    this.armSeq++
    this.pressing.end(this)
    this.armingStage = undefined
    this.cancel = false
    this.lastEnd = end
    this.surface(extras)
  }

  /** 멈춤이 바뀌었다 — 멈췄으면 쥔 것 · 기다리던 것 · 밟던 누름을 말끝 없이 놓는다 · 풀렸으면 누름의 가부만 다시 낸다(발언권은 다시 잡지 않는다 · SDK:RULE-API-SUSPEND) */
  holdChanged(): void {
    if (this.disposed) return
    if (this.room.hold === null) { this.surface(); return }
    if (this.arming) { this.held = false; this.refuse(stateFault('STATE_SUSPENDED')); return }
    this.letGo('suspend')
    this.surface()
  }

  /** 말끝 없이 놓는다 — 멈춤 · 말하는 중 마이크를 뺏김(보낼 소리가 없다 · SDK:IMPL-FLR-BUTTON 입구 release) */
  letGo(cause: 'suspend' | 'capture.taken'): void {
    this.held = false
    this.enter('release', cause, [], { quiet: true, end: this.holding('released') })
  }

  /** arming — 발언 방 → 반이중 발행(없을 때만) → DC 열림(처음 세우는 중) → 입구 press(시한 없음 · 단계 차례는 위가 정한다)
   *  ★먼저 고른다 — 서버를 건너면 내 반이중이 따라오므로 그래도 없을 때만 올린다(반이중은 사용자당 하나 · 연:RULE-FLR-PROC-PRESS 0 · 1) */
  private async arm(run: number): Promise<void> {
    try {
      this.stage('select')
      if (this.away) await this.aff.move(this.room.id, () => run === this.armSeq)
      if (this.stopIfCancelled(run)) return
      this.stage('register')
      await this.media.ensureHalfMic(this.room.id)
      if (this.stopIfCancelled(run)) return
      for (;;) {
        if (this.disposed || this.room.closed) throw closedFault('CLOSED')
        const path = this.room.floorPath()
        if (path === 'open') break
        this.stage(path)
        await sleep(ARM_POLL_MS)
        if (this.stopIfCancelled(run)) return
      }
      await this.media.warmHalf(this.room.sfuId)
      if (this.stopIfCancelled(run)) return
      this.pressing.end(this)
      this.armingStage = undefined
      this.enter('press', 'press', [this.priority])
    } catch (e) {
      if (run === this.armSeq) this.refuse(e instanceof Fault ? e : new Fault({ code: 0, name: 'ARM_FAILED', category: 'bug', cause: e }))
    }
  }

  private stage(s: ArmingStage): void {
    if (this.armingStage === s) return
    this.armingStage = s
    this.surface()
  }

  /** arming 중 release — 진행 중인 단계는 끝내고(절반 상태 금지) 누름을 넣지 않는다 */
  private stopIfCancelled(run: number): boolean {
    if (run !== this.armSeq) return true
    if (!this.cancel) return false
    this.stop('released', ['released'])
    return true
  }

  /** 발언 끝 · 대기 철회 · 허가 전에 뗌 — 입구에 닿으면 resolve(확인은 state) */
  async release(): Promise<void> {
    this.held = false
    if (this.arming) { this.cancel = true; this.pressing.changed(); return }
    // ★쥔 채 뗐으면 말끝을 보낸 뒤 놓는다 — 그동안 has_permission · 게이트 열림(SDK:RULE-FLR-TALK-TAIL)
    const plan = tailPlan(this.st.cs, this.cfg.pttTailMs)
    if (plan.why === 'on' || this.tail.pending) {
      if (!this.tail.pending) {
        this.room.record('FLR', this.room.id, this.st.cs, this.st.cs, 'SDK.tail', 'release')
        this.log.debug('손 뗌 — 말끝을 보낸 뒤 놓는다', { room: this.room.id, ms: plan.ms })
      }
      const done = this.tail.hold(plan.ms, () => this.enter('release', 'release', [], { quiet: true, end: 'released' }))
      // 놓은 뒤다 — 말끝이 나가는 동안에도 다른 방을 누를 수 있다
      this.pressing.changed()
      await done
      return
    }
    this.enter('release', 'release', [], { quiet: true, end: 'released' })
  }

  /** 말끝을 거둔다 — 다시 누름 · 발언권을 나감 · 방 닫힘(사유는 전이 기록) */
  private dropTail(why: TailDrop): void {
    if (!this.tail.drop()) return
    this.room.record('FLR', this.room.id, this.st.cs, this.st.cs, 'SDK.tail_drop', why)
    this.log.debug('말끝을 거뒀다', { room: this.room.id, why })
  }

  // ── 위 이음매 · SDK 사건이 부르는 입구(입구 표) ──────────────────────────

  /** 재동기 때 대기 중이면 한 번(앱 API 없음) */
  queuePosition(): void { this.enter('queuePosition', 'resync', [], { quiet: true }) }
  pubSelect(): void { this.enter('pubSelect', 'aff', []) }
  pubAway(): void { this.enter('pubAway', 'aff', [], { end: this.holding('moved') }) }
  /** 내 반이중 트랙이 전이중이 됐다 — 서버는 쥔 발언권을 통지 없이 거둔다(연:FLR.S.ws.half_away · 화자에게 따로 알리지 않는다) ·
   *  위는 발행 → 발언권 이음매를 두지 않는다(연:DEV-FLR-RECVONLY-TRIGGER) — SDK 가 말끝 없이 입구 release 를 넣어 스스로 내린다 · 요청 중 · 줄 선 것도 같이(그 사이 난 허가가 응답 뒤에 닿을 수 있다 · SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행) */
  halfAway(): void { this.enter('release', 'pub.half_away', [], { quiet: true, end: this.holding('released') }) }
  leave(): void {
    // 나간 방이 사용자에 하나인 누름의 준비를 쥐고 있지 않는다
    if (this.arming && !this.stopIfCancelled(this.armSeq)) this.stop('left')
    this.enter('leave', 'room', [], { end: this.holding('left') })
  }
  join(): void { this.enter('join', 'room', []) }
  down(): void { this.enter('down', 'rebuild', [], { end: this.holding('rebuilt') }) }
  dcDown(): void { this.enter('dcDown', 'link', []) }
  dcUp(): void { this.enter('dcUp', 'link', []) }
  rtpTx(): void { this.enter('rtpTx', 'gate', []) }
  rtpRx(): void { this.enter('rtpRx', 'media', []) }
  receive(rx: Mbcp.FloorRx): void {
    if (rx.t === 'TAKEN' || rx.t === 'GRANTED') this.speakerTalk = rx.talk
    else if (rx.t === 'IDLE') this.speakerTalk = undefined
    this.lastRx = rx
    this.enter('receive', `rx.${rx.t}`, [rx])
    this.lastRx = null
  }

  /** 들고 있던 발언권 · 대기를 잃으면 끝난 이유(lastEnd) — 들고 있지 않았으면 그대로 */
  private holding(e: LastEnd): LastEnd | undefined { return this.st.cs !== 'NOPERM' ? e : undefined }

  /** 그 서버 연결 · 세션 · 재구축이 바뀌었다 — canRequest · trusted 표시를 다시 잰다 · arming 중에 할 수 없게 됐으면 거기서 끝낸다 */
  linkChanged(): void {
    const no = this.arming ? this.blocked() : null
    if (!no) { this.surface(); return }
    // 그 사이 손을 뗐으면 거절이 아니라 취소다
    if (!this.stopIfCancelled(this.armSeq)) this.refuse(no)
  }

  /** 받는 트랙 목록이 바뀌었다 — 화자의 슬롯 트랙이 늦게 오면 speaker 를 다시 낸다 */
  speakerTracks(): void {
    if (this.st.shown !== null || this.lastSpeaker !== undefined) this.emitSpeaker()
  }

  private emitSpeaker(): void {
    const ids = this.room.slotTrackIds()
    const talkId = this.st.shown !== null ? this.speakerTalk : undefined
    const key = `${this.st.shown}|${ids.join(',')}|${talkId ?? ''}`
    if (key === this.speakerKey) return
    this.speakerKey = key
    this.lastSpeaker = this.st.shown
    this.events.emit('speaker', { userId: this.st.shown, trackIds: ids, ...(talkId !== undefined ? { talkId } : {}) })
  }

  // ── 입구 표 — 위 결합 ENTRY 를 지나 한 걸음 ─────────────────────────────

  /** 입구 하나 — 위가 안 받으면(null) 받지 않는 사건으로 적는다 · quiet 면 사건이 없던 것으로 둔다 · end 는 받았을 때의 끝난 이유 · 받았는지를 돌려준다 */
  enter<K extends Entry>(name: K, cause: string, args: Args<K>, o: { quiet?: boolean; end?: LastEnd | undefined } = {}): boolean {
    if (this.disposed) return false
    const f = PB.ENTRY[name] as unknown as (s: FLR.Cl, ...a: Args<K>) => FLR.Step | null
    const step = f(this.st, ...args)
    if (!step) {
      if (!o.quiet) this.room.impossible('FLR', this.room.id, this.st.cs, name)
      return false
    }
    if (o.end) this.lastEnd = o.end
    this.step(step, cause)
    return true
  }

  /** 한 걸음의 집행 — plan() 이 돌려준 목록대로(보낼 것 · ACK · 타이머 · 효과) 직접 한다 */
  private step(step: FLR.Step, cause: string): void {
    const prev = this.st
    const plan = PB.plan(step)
    this.st = plan.state
    this.room.record('FLR', this.room.id, prev.cs, this.st.cs, plan.label, cause)
    // 말끝은 has_permission 안에서만 — 회수 · T2 · 퇴장 · 재구축 · 발언 방 옮김으로 나가면 그 걸음의 mic.close 가 곧바로 닫는다(회수는 버퍼째 버린다)
    if (this.st.cs !== 'PERM') this.dropTail('left')
    // ★놓기는 송출을 멈춘 뒤 — 같은 걸음에 mic.close 가 있으면 RELEASE 는 게이트가 닫힌 뒤에 보낸다(연:RULE-FLR-MSG-RELEASE — 놓기 뒤 꼬리 RTP 를 줄인다 · 원문도 RTP 와 발언권 메시지의 차례는 보장하지 않는다 — 남는 꼬리의 회수는 연:DEV-FLR-NOPERM-REVOKE-RELEASE 가 받는다)
    const closing = step.fx.includes('mic.close')
    const later: FLR.Tx[] = closing ? plan.send.filter((tx) => tx.t === 'RELEASE') : []
    for (const tx of plan.send) if (!later.includes(tx)) this.send(tx)
    for (const a of plan.ack) this.room.sendFloor(Mbcp.ack(this.room.id, a.of))
    this.timersFollow(plan.timers)
    const extras: Extra[] = []
    for (const f of step.fx) this.effect(f, extras)
    if (later.length) void this.media.floorClosed(this.room.sfuId).then(() => { if (!this.disposed) for (const tx of later) this.send(tx) })
    if (this.st.cs === 'NOPERM' && prev.cs !== 'NOPERM' && this.lastEnd === 'released' && extras.length === 0) extras.push('released')
    // 내 발언권 · 화자 유무가 바뀐 때만(SDK:RULE-FLR-MIC-POWER 멱등 — 같은 TAKEN · IDLE 이 거듭 와도 유무가 같으면 아무것도 안 한다)
    const spoke = (prev.shown !== null) !== (this.st.shown !== null)
    if (spoke || (prev.cs === 'NOPERM') !== (this.st.cs === 'NOPERM')) this.media.floorChanged(this.room.sfuId, spoke && this.st.shown !== null ? 'speaker' : 'floor')
    if (this.st.cs !== 'PERM' && this.st.cs !== 'QUEUED') this.remainingSec = undefined
    this.surface(extras)
    if (this.intentOwed) {
      this.intentOwed = false
      // 다른 방으로 옮기는 중이면 차례가 와도 받지 않는다 — 여기서 말을 시작하면 답이 오는 순간 끊긴다(SDK:RULE-FLR-ROOM-SWITCH)
      if (this.held && this.input === 'hold' && !this.aff.moving && this.pressing.busy(this.room.id) === null) this.enter('intent', 'hold', [])
    }
  }

  private send(tx: FLR.Tx): void {
    const id = this.room.id
    const bytes = tx.t === 'REQUEST' ? Mbcp.request(id, tx.priority ?? 0) : tx.t === 'RELEASE' ? Mbcp.release(id) : Mbcp.queuePosRequest(id)
    if (!this.room.sendFloor(bytes)) this.log.debug(`DC 로 ${tx.t} 를 못 보냈다 — 위 타이머가 다시 보낸다`, { room: id })
  }

  // ── 효과 표 — 낼 표면 · 할 동작 · 이음매는 결합(effect)이 정한다 · 덧붙임만 여기 ──

  private effect(f: FLR.Fx, extras: Extra[]): void {
    const e = PB.effect(f)
    if (e.seam) { this.gate(f); return }
    if (e.action === 'playback.render') { this.room.renderVoice(); return }
    switch (f) {
      case 'app.granted':
      case 'app.granted_queued':
        this.remainingSec = this.st.grant
        this.grantedPrio = this.st.gprio
        this.talkId = this.lastRx?.t === 'GRANTED' ? this.lastRx.talk : this.talkId
        this.lastEnd = undefined
        if (f === 'app.granted_queued') this.intentOwed = true
        break
      case 'app.denied': {
        const rx = this.lastRx
        if (rx && rx.t === 'DENY') this.lastDeny = rx.reason !== undefined ? { cause: rx.cause, text: rx.reason } : { cause: rx.cause }
        this.lastEnd = 'denied'
        break
      }
      case 'app.queued': {
        const rx = this.lastRx
        if (rx && rx.t === 'QINFO') this.queuePos = rx.info.position
        break
      }
      case 'app.revoked': {
        const rx = this.lastRx
        if (rx && rx.t === 'REVOKE') {
          this.lastRevoke = rx.reason !== undefined ? { cause: rx.cause, text: rx.reason } : { cause: rx.cause }
          if (rx.cause === Revoke.TOO_LONG) this.t9.start(Timers.T9_MS, () => this.surface())
        }
        this.lastEnd = 'revoked'
        break
      }
      case 'app.request_timeout':
      case 'app.queue_timeout': this.lastEnd = 'no_response'; break
      case 'app.grant_expired': this.lastEnd = 't132_expired'; break
      case 'app.floor_unreliable': this.trusted = false; break
      case 'app.floor_reliable': this.trusted = true; break
      default: break
    }
    if (e.event === 'speaker') this.emitSpeaker()
    else if (e.event && e.event !== 'state') extras.push(e.event)
  }

  /** 위 이음매 FLR → PUB — 반이중 게이트(발행 입구 floorOpen · floorClose) */
  private gate(f: FLR.Fx): void {
    if (f === 'mic.open') { this.talkingSince = wall(); this.media.floorOpen(this.room.sfuId) }
    else if (f === 'mic.close') { this.talkingSince = undefined; this.media.floorClose(this.room.sfuId) }
    else throw new Error(`이음매 표에 없는 위 이음매: ${f}`)
  }

  /** 위 상태기가 걸라고 한 타이머만 돈다 — 그 밖은 멈춘다(armed) · 만료는 입구 expire */
  private timersFollow(start: readonly FLR.TimerName[]): void {
    const armed = FLR.armed(this.st)
    for (const [name, t] of this.timers) {
      if (!armed.includes(name)) { t.stop(); continue }
      if (start.includes(name) || !t.armed) t.start(FLR.TIMER_MS[name], () => this.enter('expire', 'timer', [name]))
    }
  }

  dispose(): void {
    this.disposed = true
    this.pressing.end(this)
    this.dropTail('disposed')
    for (const t of this.timers.values()) t.stop()
    this.t9.stop()
  }
}
