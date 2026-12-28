// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-API-HANDLES · SDK:RULE-API-ASYNC · SDK:RULE-API-SUSPEND 방 멈춤 · SDK:RULE-SRC-SEIZED capture · SDK:IMPL-ROOM-API · SDK:IMPL-FLR-BUTTON · SDK:IMPL-PUB-API · SDK:IMPL-TRK-RECEIVE · model: claude-opus-5-5
import type { RoomCore, RoomState } from '../domain/room/core.js'
import type { RemoteCore, RemoteInfo } from '../domain/trk/remote.js'
import type { LocalCore, LocalState, Owner, EndReason, CaptureState, TrackOptions, VideoEncoding, AudioEncoding } from '../domain/pub/local.js'
import type { FloorCore, PttState as CorePttState, PressSource } from '../domain/flr/core.js'
import type { Participant, Permission } from '../domain/room/store.js'
import type { LinkState } from '../domain/link/core.js'
import type { Core } from '../domain/ses/core.js'
import type { BotCommandRes } from '../internal/wire/ws.js'
import { Fault, stateFault, closedFault } from '../platform/fault.js'
import { OxLensError, toError, wrap, act, logged, loggedSync } from './errors.js'
import { inHandler } from '../platform/emitter.js'
import { nextTick } from '../platform/clock.js'

type Fn<A extends unknown[]> = (...a: A) => void
type Off = () => void

const ROOMS = new WeakMap<RoomCore, Room>()
const REMOTES = new WeakMap<RemoteCore, RemoteTrack>()
const LOCALS = new WeakMap<LocalCore, LocalTrack>()

export function roomOf(c: RoomCore): Room { let h = ROOMS.get(c); if (!h) { h = new Room(c); ROOMS.set(c, h) } return h }
export function remoteOf(c: RemoteCore): RemoteTrack { let h = REMOTES.get(c); if (!h) { h = new RemoteTrack(c); REMOTES.set(c, h) } return h }
export function localOf(c: LocalCore): LocalTrack { let h = LOCALS.get(c); if (!h) { h = new LocalTrack(c); LOCALS.set(c, h) } return h }

/** 앱 핸들러를 사건 주인에게 그대로 건넨다 — 실패 사실은 표면 오류형으로, 코어는 핸들로 바꿔서 */
function mapArg(a: unknown): unknown {
  if (a instanceof Fault) return toError(a)
  return a
}

export type PttState = Omit<CorePttState, 'lastError'> & { readonly lastError?: OxLensError }

function pttOut(s: CorePttState): PttState {
  if (!s.lastError) return s as PttState
  return { ...s, lastError: toError(s.lastError) }
}

/** 방 핸들 — room_id 로만 식별 · 닫히면 client.rooms 에서 빠진다 · 다시 join 하면 새 핸들 */
/** 봇 명령 인자 가운데 동작 이력에 값을 남길 칸 — 메서드 표(연:RULE-ROOM-BOT-METHODS)의 허용 칸만(SDK:IMPL-DIAG-PROBE actions) */
const BOT_ARG_KEEP: Readonly<Record<string, readonly string[]>> = { set_layer: ['spatial'] }

/** 동작 이력용 봇 명령 인자 — 허용 칸은 값 그대로 · 나머지는 키 이름만(값 가림) · 앱이 준 값을 그대로 남기지 않는다 */
function botArgs(method: string, params: Record<string, unknown>): Record<string, unknown> {
  const keep = BOT_ARG_KEEP[method] ?? []
  return Object.fromEntries(Object.keys(params).map((k) => [k, keep.includes(k) ? params[k] : '***']))
}

export class Room {
  readonly ptt: Ptt
  readonly audio: RoomAudio
  /** @internal */
  constructor(readonly core: RoomCore) {
    this.ptt = new Ptt(core.floor, core)
    this.audio = new RoomAudio(core)
  }

  get id(): string { return this.core.id }
  get state(): RoomState { return this.core.state }
  get mode(): 'listen' | 'talk' { return this.core.mode }
  get server(): string | null { return this.core.sfuId }
  get link(): LinkState { return this.core.link?.state ?? (this.core.state === 'closed' ? 'closed' : 'connecting') }
  get rebuilding(): boolean { return this.core.rebuilding || this.link === 'rebuilding' }
  get participants(): Participant[] { return [...this.core.store.members.values()] }
  get permission(): Permission { return this.core.permission }
  get tracks(): RemoteTrack[] { return [...this.core.trk.remotes.values()].filter((r) => r.listed).map(remoteOf) }
  get mediaCodecs(): { audio?: string; video?: string } { return { ...this.core.store.mediaCodecs } }

  leave(): Promise<void> { return logged(this.core.core?.book, 'room.leave', { room: this.core.id }, () => this.core.leave()) }

  /** 이 방의 멈춤 — 전체 멈춤은 `client.suspended`(각자 제 값) */
  get suspended(): boolean { return this.core.suspended }
  /** 이 방만 멈춘다 — resolve = 단말에서 막은 때 · 명단 · 통지는 그대로 온다(SDK:RULE-API-SUSPEND) */
  suspend(): Promise<void> { return logged(this.core.core?.book, 'room.suspend', { room: this.core.id }, async () => this.core.suspend()) }
  /** 이 방의 멈춤을 푼다 — 전체가 멈춘 동안이면 이 방 값만 풀린다 */
  restore(): Promise<void> { return logged(this.core.core?.book, 'room.restore', { room: this.core.id }, () => this.core.restore()) }

  /** 봇 방의 봇에게 메서드 하나 — 뜻은 그 방 봇 종류의 메서드 표가 정한다(SDK 는 모른다) · 판정은 서버 · 응답의 result 로 resolve(SDK:IMPL-ROOM-API · 연:ROOM.http.BOT_COMMAND) */
  async botCommand(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const body = params === undefined ? { method } : { method, params }
    const res = (await logged(this.core.core?.book, 'room.botCommand', { room: this.core.id, method, ...(params ? { params: botArgs(method, params) } : {}) }, () => this.core.core.http('POST', `/rooms/${encodeURIComponent(this.core.id)}/bot`, body))) as BotCommandRes | null
    return res?.result
  }

  on(name: 'track', fn: Fn<[RemoteTrack]>): Off
  on(name: 'trackUnreachable', fn: Fn<[RemoteInfo]>): Off
  on(name: 'participants', fn: Fn<[Participant[]]>): Off
  on(name: 'permission', fn: Fn<[{ userId: string; permission: Permission; mine: boolean }]>): Off
  on(name: 'error' | 'joinFailed', fn: Fn<[OxLensError]>): Off
  on(name: 'forced', fn: Fn<[{ cause: string }]>): Off
  on(name: 'joined' | 'left' | 'resync', fn: Fn<[]>): Off
  on(name: 'state', fn: Fn<[RoomState]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    const f = fn as unknown as Fn<unknown[]>
    return this.core.events.on(name, ((...a: unknown[]) => {
      if (name === 'track') f(remoteOf(a[0] as RemoteCore))
      else f(...a.map(mapArg))
    }) as never)
  }

  once(name: string, fn: Fn<never[]>): Off {
    const off = this.on(name as 'joined', ((...a: never[]) => { off(); (fn as Fn<never[]>)(...a) }) as Fn<[]>)
    return off
  }

  off(name: string): void { this.core.events.off(name) }
}

/** 방의 수신 오디오 — SDK 가 재생한다 */
export class RoomAudio {
  constructor(private readonly core: RoomCore) {}
  get muted(): boolean { return this.core.trk.audio.muted }
  get volume(): number { return this.core.trk.audio.volume }
  setMuted(m: boolean): void { this.core.trk.setAudioMuted(m) }
  setVolume(v: number): void { this.core.trk.setAudioVolume(v) }
}

/** 발언권 표면 — room.ptt */
export class Ptt {
  constructor(private readonly core: FloorCore, private readonly room: RoomCore) {}

  get state(): PttState { return pttOut(this.core.snapshot()) }
  get input(): 'hold' | 'toggle' { return this.core.input }
  set input(v: 'hold' | 'toggle') { this.core.input = v }
  get priority(): number { return this.core.priority }
  set priority(v: number) { this.core.priority = Math.max(0, Math.min(255, Math.floor(v))) }

  press(o?: { source?: PressSource }): Promise<void> { return logged(this.room.core?.book, 'ptt.press', { room: this.room.id, ...(o?.source ? { source: o.source } : {}) }, () => this.core.press(o)) }
  /**
   * 발언 끝 · 대기 철회 · 허가 전에 뗌. resolve = 위 입구에 닿았다 또는 말끝이 거둬졌다(다시 누름 · 회수 · 퇴장 — 확인은 `state`).
   * 발언 중(`has_permission`)이면 말끝(`pttTailMs`)을 보낸 뒤 입구에 닿는다 — ★그동안 마이크는 열려 있고 소리가 나간다(SDK:RULE-FLR-TALK-TAIL).
   */
  release(): Promise<void> { return logged(this.room.core?.book, 'ptt.release', { room: this.room.id }, () => this.core.release()) }

  /** 반이중 마이크 미리 발행(미리 데우기) — 부르지 않아도 press 의 첫 단계가 한다 */
  enable(o: TrackOptions & { track?: MediaStreamTrack } = {}): Promise<void> {
    return logged(this.room.core?.book, 'ptt.enable', { room: this.room.id, ...(o.track ? { track: 'app' } : {}), ...(o.deviceId ? { device: o.deviceId.slice(0, 12) } : {}) }, async () => {
      if (this.room.closed) throw toError(closedFault('CLOSED'))
      await wrap(this.room.core.untilActive())
      await wrap(this.room.core.media.enableHalf(this.room.id, o))
    })
  }

  /** 반이중 영상 — 이 방의 미디어 코덱으로 · 송출은 발언권 게이트를 따른다 */
  async enableVideo(o: TrackOptions & { track?: MediaStreamTrack } = {}): Promise<LocalTrack> {
    if (this.room.closed) throw toError(closedFault('CLOSED'))
    if (inHandler()) await nextTick()
    await wrap(this.room.core.untilActive())
    if (!this.room.permission.publishVideo) throw toError(stateFault('STATE_NO_PERMISSION', { denied: ['publish_video'] }))
    const media = this.room.core.media
    let t: LocalCore
    const taken = o.track ? undefined : media.takenOf('camera', 'half')
    if (taken) { await wrap(taken.reenable(o)); return localOf(taken) }
    if (o.track) {
      t = media.external('video', 'external', o.track, o)
    } else t = await wrap(media.acquireOne('video', 'camera', { ...o, simulcast: false }, 'sdk'))
    try { await wrap(t.publish(this.room.id, 'half')) } catch (e) { if (!o.track) await t.stop(); throw e }
    return localOf(t)
  }

  /** cold 를 미룬다(정책:sdk.micColdAfterMs) — 다시 부를 때까지 이 값으로 센다 · 0 = createClient 의 micColdAfterMs 로 되돌린다 · Infinity = 내리지 않는다 */
  keepWarm(ms = 0): void { loggedSync(this.room.core?.book, 'ptt.keepWarm', { room: this.room.id, ms }, () => this.room.core.media.keepWarm(ms)) }

  on(name: 'state' | 'granted' | 'denied' | 'revoked' | 'queued' | 'released', fn: Fn<[PttState]>): Off
  on(name: 'speaker', fn: Fn<[{ userId: string | null; trackIds: string[]; talkId?: string }]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    const f = fn as unknown as Fn<unknown[]>
    return this.core.events.on(name, ((...a: unknown[]) => f(...a.map((x) => (name === 'speaker' ? x : pttOut(x as CorePttState))))) as never)
  }

  off(name: string): void { this.core.events.off(name) }
}

/** 로컬 트랙 — 발행 단 · 소유권 · 게이트 */
export class LocalTrack {
  /** @internal */
  constructor(readonly core: LocalCore) {}

  get kind(): 'audio' | 'video' { return this.core.kind }
  get source(): string { return this.core.source }
  get state(): LocalState { return this.core.state }
  get owner(): Owner { return this.core.owner }
  get server(): string | null { return this.core.server }
  get duplex(): 'full' | 'half' { return this.core.duplex }
  /** 앱이 정한 음소거 — 반이중 동안에는 적용하지 않고, 전이중으로 돌아오면 다시 적용한다(SDK:RULE-PUB-DUPLEX-SWITCH) */
  get muted(): boolean { return this.core.muted }
  /** 장치를 전화 · 다른 앱이 가져갔나 — `taken` · `returned` 동안은 안 나간다 · 다시 나가는 길은 restore() · enable*() · setMuted(false)(SDK:RULE-SRC-SEIZED) */
  get capture(): CaptureState { return this.core.capture }
  get trackId(): string | null { return this.core.trackId }
  get mediaStreamTrack(): MediaStreamTrack { return this.core.mediaStreamTrack }
  get simulcast(): boolean { return this.core.simulcast }

  stop(): Promise<void> { return logged(this.core.media?.book, 'track.stop', { kind: this.core.kind, source: this.core.source }, () => this.core.stop()) }
  setMuted(m: boolean): Promise<void> { return logged(this.core.media?.book, 'track.setMuted', { kind: this.core.kind, source: this.core.source, muted: m }, () => this.core.setMuted(m)) }
  setDuplex(d: 'full' | 'half'): Promise<void> { return logged(this.core.media?.book, 'track.setDuplex', { kind: this.core.kind, duplex: d }, () => this.core.setDuplex(d)) }
  setEncoding(e: Omit<VideoEncoding, 'codec'> & AudioEncoding): Promise<void> { return act(() => this.core.setEncoding(e)) }
  replaceSource(t: MediaStreamTrack | null): Promise<void> { return act(() => this.core.replaceSource(t)) }
  getStats(): Promise<RTCStatsReport> { return this.core.getStats() }

  on(name: 'ended', fn: Fn<[{ reason: EndReason }]>): Off
  on(name: 'silence' | 'published', fn: Fn<[]>): Off
  on(name: 'capture', fn: Fn<[CaptureState]>): Off
  on(name: 'publishFailed', fn: Fn<[OxLensError]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    const f = fn as unknown as Fn<unknown[]>
    return this.core.events.on(name, ((...a: unknown[]) => f(...a.map(mapArg))) as never)
  }

  off(name: string): void { this.core.events.off(name) }
}

/** 받는 트랙 — 방으로 온다 */
export class RemoteTrack {
  /** @internal */
  constructor(readonly core: RemoteCore) {}

  get id(): string { return this.core.id }
  get type(): 'individual' | 'slot' { return this.core.type }
  get kind(): 'audio' | 'video' { return this.core.kind }
  get userId(): string | undefined { return this.core.userId }
  get roomId(): string { return this.core.room.id }
  get active(): boolean { return this.core.active }
  get muted(): boolean | undefined { return this.core.muted }
  get scalability(): string | undefined { return this.core.scalability }
  get receiving(): boolean { return this.core.receiving }
  get mediaStreamTrack(): MediaStreamTrack | null { return this.core.mediaStreamTrack }
  get volume(): number { return this.core.volume }
  set volume(v: number) { this.core.setVolume(v) }

  attach(el: HTMLMediaElement): void { loggedSync(this.core.room?.core?.book, 'remote.attach', { track: this.core.id }, () => { try { this.core.attach(el) } catch (e) { throw toError(e) } }) }
  detach(el?: HTMLMediaElement): void { loggedSync(this.core.room?.core?.book, 'remote.detach', { track: this.core.id }, () => this.core.detach(el)) }
  /** 받을 레이어의 상한 — 준 칸만 정한다 · 앱이 정한 칸은 adaptiveStream 이 덮지 않는다 · null = 그 칸을 지워 자동으로(SDK:RULE-API-APP-WINS) */
  setLayer(v: { spatial?: number | null; temporal?: number | null; paused?: boolean | null; priority?: number | null }): Promise<void> { return logged(this.core.room?.core?.book, 'remote.setLayer', { track: this.core.id, ...v }, () => this.core.setLayer(v)) }
  /** 수신 지연(ms) — 줄이 바뀌어도 SDK 가 다시 건다 · 줄이 없을 때 불러도 된다 · null = 지운다(SDK:RULE-API-APP-WINS) */
  setReceive(o: { playoutDelayMs: number | null }): void { this.core.setReceive(o) }
  getStats(): Promise<RTCStatsReport> { return this.core.getStats() }

  on(name: 'ended' | 'receiving', fn: Fn<[]>): Off
  on(name: 'active', fn: Fn<[{ active: boolean; mediaStreamTrack: MediaStreamTrack | null }]>): Off
  on(name: 'muted', fn: Fn<[boolean]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    return this.core.events.on(name, fn as never)
  }

  off(name: string): void { this.core.events.off(name) }
}

/** 발언 방 기준 — 발행에 쓰는 방 · 없으면 STATE_NO_SPEAKING_ROOM */
export function speakingRoomCore(core: Core): RoomCore {
  const id = core.rooms.aff.speakingRoom
  const r = id ? core.rooms.get(id) : undefined
  if (!r) throw toError(stateFault('STATE_NO_SPEAKING_ROOM'))
  return r
}
