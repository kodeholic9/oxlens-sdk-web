// author: kodeholic (powered by Claude)
// spec: SDK:RULE-SRC-DEVICE-OWNER · SDK:RULE-FLR-MIC-POWER · SDK:RULE-SRC-CAMERA-MUTE · SDK:RULE-SRC-MIC-REGRAB · SDK:RULE-SRC-SEIZED · SDK:RULE-SRC-DEVICES · SDK:IMPL-DIAG-PROBE warm · SDK:RULE-MOD-AREA-MIRROR domain/pub · model: claude-opus-5-6
import { capture } from '../../platform/env.js'
import { Fault } from '../../platform/fault.js'
import { Timer, wall } from '../../platform/clock.js'
import type { LocalCore } from './local.js'
import { openWith, type Choice } from './choice.js'

/** 장치 전원 — 장치 트랙이 산다 · 반이중 마이크 전원을 놓았다(SDK:RULE-FLR-MIC-POWER) · 쓸 데가 없는 카메라를 놓았다(SDK:RULE-SRC-CAMERA-MUTE — wire `muted` 와 다른 말이다: 이 값은 장치를 놓았다는 로컬 사실) */
export type Power = 'live' | 'cold' | 'released'

/** 쥔다 = 없으면 연다 · 놓는다 · 쥔 채 = 쥐고 있으면 쥔다(맞지 않으면 갈아 끼운다) · 없으면 열지 않는다 · 그대로 = 손대지 않는다 */
export type Verdict = 'hold' | 'free' | 'held' | 'leave'

/** 판정이 읽는 사실 — 무전 마이크(ptt)의 말 · 쉼은 그 서버의 것이다 */
export interface DeviceFacts {
  readonly kind: 'camera' | 'mic' | 'ptt' | 'screen'
  readonly ended: boolean
  /** SDK 가 쥔 장치다 — 앱이 쥔 트랙 · 앱 소스를 얹은 트랙이면 거짓 */
  readonly mine: boolean
  readonly taken: boolean
  /** 처음 켜는 중이다 */
  readonly starting: boolean
  /** 음소거 · 멈춤이 막는다 */
  readonly blocked: boolean
  /** 음소거 풀기의 답을 기다린다 */
  readonly unmuting: boolean
  /** 서버를 옮기거나 다시 올리는 중이다 */
  readonly moving: boolean
  /** 말하는 쪽 — 나(누름 · 말함 · 줄 섬 · 앱의 부름을 기다리는 동안) · 남 */
  readonly talk: 'me' | 'other' | null
  /** 남이 말하면 데운다 — 누름을 받을 방이 있고 앱이 막지 않았다 */
  readonly warms: boolean
  /** 조용한 채 정한 시간이 지났다 */
  readonly rested: boolean
}

/** 이 트랙의 장치를 지금 쥘까(순수 함수 · 위에서부터 먼저 맞는 줄 — SDK:RULE-SRC-DEVICE-OWNER 판정표) */
export function deviceVerdict(f: DeviceFacts): Verdict {
  const { kind } = f
  if (f.ended) return 'free'
  if (!f.mine) return 'leave'
  if (kind === 'screen') return 'hold'
  if (f.taken) return kind === 'camera' || f.rested ? 'free' : 'leave'
  if (f.starting) return kind === 'camera' && f.blocked ? 'leave' : 'hold'
  if (kind === 'camera') return f.blocked && !f.unmuting ? 'free' : 'hold'
  if (kind === 'mic') return 'hold'
  if (f.talk === 'me') return 'hold'
  if (f.moving) return 'held'
  if (f.talk === 'other') return f.warms ? 'hold' : 'held'
  return f.rested ? 'free' : 'held'
}

/** 쉬는 시계를 세나 — 조용한 무전 마이크만 */
export function resting(f: DeviceFacts): boolean {
  return f.kind === 'ptt' && !f.ended && f.mine && !f.starting && !f.moving && f.talk === null
}

/** 쥔 것이 더는 맞지 않다 — 다시 골랐다 · 장치 바뀜을 따라간다(pick) · 카메라를 연 뒤 · 앱이 불렀는데 먹통이다 */
interface Refit { readonly why: 'choice' | 'follow' | 'camera' | 'muted'; readonly pick?: Choice }

/** setTimeout 지연 상한(2³¹−1 ms) — 넘으면 곧바로 쏜다 */
const TIMER_MAX_MS = 2_147_483_647

/**
 * 장치의 주인 — 트랙마다 하나 · 장치를 열고 닫는 코드는 여기에만 있다(SDK:RULE-SRC-DEVICE-OWNER).
 * 트랙의 상태가 바뀌면 check 를 한 번 부른다 — 판정하고 지금과 맞춘다. 앱이 부른 것은 ready · renew 로 그 끝을 기다린다.
 */
export class Device {
  /** 쥔(놓았으면 마지막에 쥔) 장치 트랙 — 연 적이 없으면 null */
  track: MediaStreamTrack | null = null
  power: Power = 'live'
  /** 마지막 데우기 — 시각 · 걸린 ms · 그때 잡힌 장치(SDK:IMPL-DIAG-PROBE pub_tracks warm) */
  lastWarm: { readonly at: number; readonly ms: number; readonly label: string; readonly deviceId: string | null } | null = null
  /** 지금 쥔(또는 마지막에 쥔) 것을 열 때 앱이 고른 것 — 트랙의 choice 와 다르면 그 뒤에 다시 골랐다 */
  private openedFor: Choice | null = null
  /** 놓은 카메라가 쓰던 장치 — 다시 열 때 먼저 잡는다 */
  private was: string | undefined
  private refit: Refit | null = null
  /** 못 열었다 — 앱이 다시 부르거나 · 쓸 데가 없어졌다 생기거나 · 장치 목록이 바뀔 때까지 스스로 열지 않는다 */
  private failed = false
  /** 기다리는 앱의 부름 수 */
  private asks = 0
  /** 진행 중인 열기 하나 — 겹쳐 온 부름은 이것을 같이 기다린다 */
  private opening: Promise<void> | null = null
  private readonly clock: Timer
  private counting = false
  private rested = false

  constructor(private readonly t: LocalCore) { this.clock = new Timer(t.media.cfg.wakeDetectMs) }

  /** 장치를 쥐고 있다 */
  get live(): boolean { return this.track !== null && this.power === 'live' }
  get busy(): boolean { return this.opening !== null }
  /** 산 채 소리 · 그림을 잃었거나 끝난 트랙이다 */
  get dead(): boolean { return this.track !== null && (this.track.muted === true || this.track.readyState === 'ended') }

  private facts(): DeviceFacts {
    const { t, asks } = this
    const kind = t.source === 'screen' ? 'screen' : t.kind === 'video' ? 'camera' : t.duplex === 'half' ? 'ptt' : 'mic'
    const floors = kind === 'ptt' ? t.media.floorsOn(t.sfuId) : []
    return {
      kind, ended: t.over, mine: t.owner === 'sdk', taken: t.capture !== 'active' && asks === 0, starting: t.starting, blocked: t.barred, unmuting: t.unmuting, moving: t.moving,
      talk: asks > 0 || floors.some((f) => f.wantsFloor) ? 'me' : floors.some((f) => f.speaking) ? 'other' : null,
      warms: t.media.coldAfter > 0 && t.media.pressableOn(t.sfuId), rested: this.rested,
    }
  }

  /** 판정한 대로 열 것이 있다 — 쥔 것이 없다 · 맞지 않다 */
  private lacks(): boolean {
    const f = this.facts()
    const v = deviceVerdict(f)
    if (v !== 'hold' && !(v === 'held' && this.live)) return false
    if (this.track === null) return true
    // 화면은 다시 열 수 없다
    return f.kind !== 'screen' && (!this.live || this.refit !== null)
  }

  /** 판정을 다시 보고 지금과 맞춘다 — 놓을 것은 이 자리에서 놓고 · 열 것은 하나만 열기 시작한다 */
  check(cause: string): void {
    this.count()
    const v = deviceVerdict(this.facts())
    if (v !== 'hold') this.failed = false
    if (v === 'free') this.close(cause)
    if (!this.failed && !this.opening && this.lacks()) this.start(cause).catch((e: unknown) => this.t.media.log.warn('장치를 열지 못했다 — 쥐고 있던 것은 그대로다', { track: this.t.key, cause, err: String(e) }))
  }

  /** 앱의 부름 — 맞출 때까지 기다린다 · 쓸 수 있는 장치가 없으면 그 까닭으로 거절한다 */
  async ready(cause: string): Promise<void> {
    this.asks++
    this.failed = false
    // 저절로 볼 때의 먹통은 뺏김이 가른다 — 앱이 부르면 먹통이거나 뺏겼던 것은 새로 연다
    if (this.live && (this.dead || this.t.capture !== 'active') && this.refit === null && !this.opening) this.refit = { why: 'muted' }
    try {
      for (;;) {
        const run = this.opening ?? (this.lacks() ? this.start(cause) : null)
        if (!run) break
        // 못 열어도 쥐고 있던 것이 쓸 만하면 그것으로 잇는다
        try { await run } catch (e) { if (!this.live || this.t.capture !== 'active') throw e }
      }
    } finally {
      this.asks--
      this.check(cause)
    }
  }

  /** 쥔 것을 새로 연 것으로 바꾼다 — 못 열면 쥐고 있던 것으로 남고 그 까닭으로 거절한다 · 지금 열 데가 없으면 앱이 고른 것만 적어 둔다 */
  async renew(why: Refit['why'], pick?: Choice): Promise<void> {
    if (why !== 'camera') this.was = undefined
    this.refit = { why, ...(pick ? { pick } : {}) }
    if (!this.lacks()) {
      if (why !== 'choice') this.refit = null
      this.t.note('SDK.device_store', this.t.capture !== 'active' ? this.t.capture : this.power)
    }
    await this.settle(why)
  }

  /** 판정대로 될 때까지 기다린다 — 못 열면 그 까닭으로 거절한다 */
  async settle(cause: string): Promise<void> {
    this.failed = false
    await (this.opening ?? (this.lacks() ? this.start(cause) : null))
  }

  /** 장치 목록이 바뀌었다 — 못 열던 것을 다시 열어 본다 */
  again(): void { this.failed = false; this.check('device') }

  /** 판정과 지금이 어긋난 곳 — 없으면 null(디버그 빌드의 점검기가 걸음마다 읽는다) */
  get mismatch(): string | null {
    if (this.track === null || this.opening || this.failed) return null
    const f = this.facts()
    const v = deviceVerdict(f)
    if (v === 'free' && this.live) return '쓸 데가 없는데 쥐고 있다'
    if (this.lacks()) return '쓸 데가 있는데 쥐지 않았다'
    return this.live && resting(f) && !this.counting ? '조용한데 쉬는 시계가 서 있다' : null
  }

  // ── 쉬는 시계 — 조용한 무전 마이크만 · 조용해진 때부터 센다(SDK:RULE-FLR-MIC-POWER) ─────

  private get restMs(): number { return this.t.media.keepWarmMs ?? this.t.media.coldAfter }

  private count(): void {
    const on = this.live && resting(this.facts())
    if (on === this.counting) return
    this.counting = on
    this.rested = false
    this.clock.stop()
    // 상한을 넘는 값은 걸지 않는다(내리지 않는다)
    if (on && this.restMs <= TIMER_MAX_MS) this.clock.start(this.restMs, () => { this.rested = true; this.check('idle') })
  }

  /** 시계 값이 바뀌었다(ptt.keepWarm) — 지금부터 새 값으로 센다 */
  recount(): void { this.clock.stop(); this.counting = false; this.check('keep_warm') }

  // ── 열기 · 닫기 ──────────────────────────────────────────────────────

  private start(cause: string): Promise<void> { return (this.opening = this.run(cause)) }

  private async run(cause: string): Promise<void> {
    try {
      while (this.lacks()) {
        const refit = this.refit
        this.refit = null
        const { choice } = this.t
        const t0 = wall()
        let next: MediaStreamTrack
        try { next = await this.open(refit) } catch (e) {
          // 그 사이 다시 골랐다 — 그것으로 연다 · 쓸 데가 없어졌다 — 열 까닭도 없다
          if (this.refit !== null) continue
          if (deviceVerdict(this.facts()) === 'free') return
          this.failed = true
          if (this.track !== null && !this.live && e instanceof Fault && e.name === 'DEVICE_IN_USE') this.t.seized('open_failed')
          throw e
        }
        // 여는 사이 쓸 데가 없어졌다 — 열리는 대로 닫는다
        if (deviceVerdict(this.facts()) === 'free') { next.stop(); return }
        this.openedFor = choice
        await this.put(next, refit, cause, wall() - t0)
      }
    } finally { this.opening = null }
  }

  /** 장치 하나를 연다 — 앱이 고른 것 → 쥐고 있던 장치 → 기본값 · 다시 열었는데 먹통이면 남이 쥐고 있는 것이다 */
  private async open(refit: Refit | null): Promise<MediaStreamTrack> {
    const { t } = this
    const { media, choice } = t
    const first = this.track === null
    const held = this.openedFor !== choice ? undefined : this.was ?? (this.live ? this.track?.getSettings?.().deviceId : undefined)
    const pick = t.source === 'screen' ? {} : refit?.pick ?? openWith({ choice, held, base: media.baseOf(t.kind), present: (id) => media.present(t.kind, id) })
    const take = (): Promise<MediaStreamTrack> => capture({ kind: t.kind, screen: t.source === 'screen', deviceId: pick.deviceId, constraints: media.constraintsFor(t.kind, t.source, t.profile, t.opts, pick), timeoutMs: t.opts.timeoutMs ?? media.cfg.deviceAcquireTimeoutMs })
    const next = t.source === 'camera' ? await media.openCamera(take) : await take()
    if (t.kind === 'audio') media.micOpened(first ? 'acquire' : 'regrab')
    if (!first && next.muted && (!this.live || t.capture !== 'active')) {
      next.stop()
      throw new Fault({ code: 0, name: 'DEVICE_IN_USE', category: 'device', permanent: false, details: { kind: t.kind } })
    }
    return next
  }

  /** 연 것을 쥔다 — 새것을 얹은 뒤 옛것을 닫는다 */
  private async put(next: MediaStreamTrack, refit: Refit | null, cause: string, ms: number): Promise<void> {
    const { t, track: old, power: from } = this
    this.track = next
    this.power = 'live'
    this.was = undefined
    this.failed = false
    if (old !== null) {
      if (from === 'cold') {
        this.lastWarm = { at: wall(), ms, label: next.label, deviceId: next.getSettings?.().deviceId ?? null }
        t.media.book.record('PUB', t.key, 'cold', t.gateOpen ? 'hot' : 'hot_standby', 'SDK.warm', cause)
      } else if (from === 'released') t.note('SDK.camera_on', cause)
      else if (t.capture === 'active' && (refit?.why === 'camera' || refit?.why === 'muted')) t.note('SDK.mic_regrab', refit.why)
    }
    await t.seat(next, cause)
    old?.stop()
  }

  /** 놓는다 — 반이중 마이크는 다시 열 때 OS 기본을 따르고 · 카메라는 쓰던 장치를 먼저 잡는다 */
  private close(cause: string): void {
    const held = this.track
    if (held === null || !this.live) return
    const ptt = this.facts().kind === 'ptt'
    this.was = ptt ? undefined : held.getSettings?.().deviceId
    this.power = ptt ? 'cold' : 'released'
    held.stop()
    if (this.t.over) return
    if (ptt) {
      this.t.media.book.record('PUB', this.t.key, 'hot_standby', 'cold', 'SDK.cold', this.t.media.keepWarmMs === null ? 'idle' : 'keep_warm')
      this.count()
      for (const f of this.t.media.floorsOn(this.t.sfuId)) f.surface()
    } else this.t.note('SDK.camera_off', this.t.outBlock === 'muted' ? 'mute' : this.t.outBlock ?? cause)
  }
}
