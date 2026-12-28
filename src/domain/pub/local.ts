// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-PUB-API · SDK:RULE-PUB-DUPLEX-SWITCH · SDK:RULE-PUB-DENIED · SDK:RULE-PUB-FMTP · SDK:RULE-SRC-PROFILE · SDK:IMPL-SRC-BLOCKS Source · Encoder · SDK:RULE-FLR-MIC-POWER · SDK:IMPL-DIAG-PROBE · SDK:RULE-SRC-CAMERA-MUTE · SDK:RULE-SRC-MIC-REGRAB · SDK:RULE-API-SUSPEND · SDK:RULE-SRC-SEIZED · 연:RULE-PUB-HELD · 연:RULE-AFF-NO-ROOM · SDK:RULE-MOD-TEARDOWN · SDK:RULE-MOD-AREA-MIRROR domain/pub · model: claude-opus-5-5
import * as PUB from '../gen/publish_client.js'
import * as PBn from '../gen/pub_binding.js'
import type { PublishTrack, TrackSetRes } from '../../internal/wire/ws.js'
import type { SendSlot, Encoding } from '../../internal/link/transport.js'
import * as Probe from '../../internal/probe.js'
import { expired, REQ_EXPIRED } from '../../internal/ses/signaling.js'
import { Emitter } from '../../platform/emitter.js'
import { Fault, fromFailure, stateFault, closedFault, negotiationFault } from '../../platform/fault.js'
import { capture } from '../../platform/env.js'
import { Timer, sleep, wall } from '../../platform/clock.js'
import type { Layer } from '../defaults.js'
import { DEFAULTS } from '../gen/sdk_defaults.js'
import { LADDER } from '../gen/session_client.js'
import type { LinkCore } from '../link/core.js'
import type { MediaRegistry, PubRoom } from './registry.js'
import { choiceIn, choose, mergeOptions, openWith, type Choice } from './choice.js'
import { outBlock, type Hold, type OutBlock } from '../room/hold.js'

export type Owner = 'app' | 'sdk' | 'external'
export type LocalState = 'idle' | 'acquired' | 'staged' | 'registered' | 'sending'
export type Source = 'microphone' | 'camera' | 'screen' | 'external'
export type Profile = 'ptt' | 'conference'
export type EndReason = 'stopped' | 'revoked' | 'device_lost' | 'link_lost' | 'no_speaking_room'
/** 뺏긴 장치 — 뺏기지 않았다 · 뺏겨 지금 못 쓴다 · 돌아왔지만 앱이 되돌리기 전이다(SDK:RULE-SRC-SEIZED) */
export type CaptureState = 'active' | 'taken' | 'returned'
/** 장치 전원 — 장치 트랙이 산다 · 반이중 마이크 전원을 놓았다(SDK:RULE-FLR-MIC-POWER) · 내보내지 않는 카메라를 놓았다(SDK:RULE-SRC-CAMERA-MUTE — wire `muted` 와 다른 말이다: 이 값은 장치를 놓았다는 로컬 사실) */
export type Power = 'live' | 'cold' | 'released'

/** 장치 전환을 지금 잡나 — 캡처를 멈춘 동안은 저장만(다음 데우기 · 풀기가 잡는다 · SDK:RULE-SRC-DEVICES switchDevice) */
export function switchNow(p: Power): boolean { return p === 'live' }

export interface AudioCapture {
  readonly deviceId?: string
  readonly autoGainControl?: boolean
  readonly echoCancellation?: boolean
  readonly noiseSuppression?: boolean
  readonly voiceIsolation?: boolean
  readonly channelCount?: number
  readonly sampleRate?: number
  readonly latency?: number
}

export interface AudioEncoding {
  readonly preset?: 'telephone' | 'speech' | 'music'
  readonly dtx?: boolean
  readonly fec?: boolean
  readonly stereo?: boolean
  readonly maxBitrate?: number
}

export interface VideoEncoding {
  readonly maxBitrate?: number
  readonly maxFramerate?: number
  readonly scaleResolutionDownBy?: number
  readonly degradationPreference?: RTCDegradationPreference
  readonly contentHint?: string
  readonly layers?: readonly Layer[]
  /** 전이중 영상의 코덱 — 안 주면 방 코덱 · 반이중 영상은 늘 방 코덱이라 보지 않는다(SDK:RULE-SRC-PROFILE · 연:RULE-ROOM-MEDIA-CODECS · context 202612/20261214b) */
  readonly codec?: 'VP8' | 'H264'
}

/** 카메라 방향 선호 — getUserMedia facingMode(SDK:RULE-SRC-PROFILE 영상 캡처) */
export type FacingMode = 'user' | 'environment' | 'left' | 'right'

export interface TrackOptions {
  readonly deviceId?: string
  readonly profile?: Profile
  readonly capture?: AudioCapture & { readonly width?: number; readonly height?: number; readonly frameRate?: number; readonly facingMode?: FacingMode }
  readonly encoding?: AudioEncoding & VideoEncoding
  readonly simulcast?: boolean
  readonly timeoutMs?: number
  readonly width?: number
  readonly height?: number
  readonly frameRate?: number
  readonly facingMode?: FacingMode
}

/** LocalTrack 이벤트 — state · owner 는 이벤트 없이 속성으로 읽는다(SDK:IMPL-API-EVENT-MAP LocalTrack.state) */
export interface LocalEvents extends Record<string, unknown[]> {
  ended: [{ reason: EndReason }]
  silence: []
  published: []
  publishFailed: [Fault]
  capture: [CaptureState]
}

/** 입구 표의 입구 — 위 결합(pub_binding)의 ENTRY 열쇠 그대로 */
export type Entry = keyof typeof PBn.ENTRY
type Args<K extends Entry> = (typeof PBn.ENTRY)[K] extends (s: PUB.St, ...a: infer A) => unknown ? A : never
interface Waiter { resolve: () => void; reject: (f: Fault) => void }

/** 서버에 선 발행 하나의 지목 — 그 발행의 서버 · 방 · 반이중 · joinId = 그때의 입장(없으면 지금 것 · 연:RULE-PUB-REMOVE-FORM) */
export interface Standing { readonly trackId: string; readonly sfuId: string | null; readonly roomId: string; readonly joinId?: string; readonly half: boolean }

/** 보내고 응답을 기다리는 add — 늦은 응답은 이것으로 지목해 지운다(그 사이 트랙의 송신 자리 · 방이 바뀌어도) */
export interface SentAdd { readonly mid: string; readonly sfuId: string | null; readonly roomId: string; readonly joinId?: string; readonly half: boolean }

/** 진 요청을 다시 보내는 칸 — 재접속 사다리의 둘째 ~ 넷째(연:RULE-ERR-CLIENT-FAIL-DEFAULT 4) */
const WAITS = LADDER.waits.slice(1, 4)
/** i 번 다시 보낸 요청이 e 로 졌다 — 다시 보낼 때까지 ms · null = 다시 보내지 않는다 */
function retryWait(e: unknown, i: number): number | null {
  return e instanceof Fault && e.code >= 2000 && !e.permanent ? WAITS[i] ?? null : null
}
const PRESET: Record<'telephone' | 'speech' | 'music', number> = { telephone: 12000, speech: 24000, music: 48000 }
const H264_FMTP = 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'
/** setTimeout 지연 상한(2³¹−1 ms) — 넘으면 곧바로 쏜다 */
const TIMER_MAX_MS = 2_147_483_647

/** 캡처 긴 변으로 시뮬캐스트 층을 고른다(정책:sdk.simulcastLayers — 선례 LiveKit publishUtils · libwebrtc 해상도별 층 수 표): 긴 변 ≥ 960 셋 이상 그대로 · ≥ 480 맨 아래와 맨 위 · 그 밖은 맨 위 하나.
 *  축소 값은 기준 폭(ref)에서의 값이라 아래 층은 목표 크기(ref ÷ 축소)를 지키도록 다시 셈한다 · 맨 위(원본)는 늘 남는다 · 크기를 모르면 그대로 */
export function fitLayers(ls: readonly Layer[], long: number, ref: number): Layer[] {
  if (!(long > 0) || !(ref > 0) || ls.length < 2) return [...ls]
  const top = ls[ls.length - 1]!
  const below = ls.slice(0, -1)
  const keep = long >= 960 ? below : long >= 480 ? below.slice(0, 1) : []
  return [...keep.map((l) => ({ ...l, scaleResolutionDownBy: Math.max(1, long / (ref / (l.scaleResolutionDownBy ?? 1))) })), top]
}

/** 권한 비트 사상(연:RULE-ROOM-PERMISSION-MAP) — kind 가 아니라 source 로 가른다(카메라 · 화면은 둘 다 video) */
export function bitOf(kind: 'audio' | 'video', source: Source): 'publish_audio' | 'publish_video' | 'publish_screen' {
  return kind === 'audio' ? 'publish_audio' : source === 'screen' ? 'publish_screen' : 'publish_video'
}
function bitIn(r: PubRoom, kind: 'audio' | 'video', source: Source): boolean {
  const b = bitOf(kind, source)
  return b === 'publish_audio' ? r.bits.publishAudio : b === 'publish_screen' ? r.bits.publishScreen : r.bits.publishVideo
}

/**
 * 로컬 트랙 하나 — 위가 지은 발행 클라 상태기 하나(트랙마다) · Source(장치 트랙 · owner · 전원) · Encoder(sender · 게이트 · 인코딩) · 변경 락.
 * 절차는 위가 정한다 — 여기는 입구 표(어느 SDK 사건 · 어느 이음매가 어느 입구를) · 효과 표(위 효과를 무엇으로) · 이음매 집행 · wire 에 안 보이는 것(획득 · 소유권 · 처리기 · 장치)만.
 * 발행은 세션 · 트랙 영역을 부르지 않는다(may_use = AFF · FLR · LINK · ROOM) — 요청 · 트랜시버는 그 서버의 연결(LINK)이, 방 사실 · 발언권은 방 목록(registry 가 읽는다)이, 발언 방은 소속(AFF)이, 기록은 원장(DIAG)이 내준다.
 */
export class LocalCore {
  st: PUB.St = PUB.initial()
  readonly events = new Emitter<LocalEvents>()
  readonly kind: 'audio' | 'video'
  source: Source
  owner: Owner
  track: MediaStreamTrack
  sfuId: string | null = null
  roomId: string | null = null
  slot: SendSlot | null = null
  trackId: string | null = null
  /** 앱의 음소거 — setMuted 만 적는다 · 멈춤 · 뺏김 · duplex 전환은 여기에 섞지 않는다(연:RULE-PUB-HELD · SDK:RULE-PUB-DUPLEX-SWITCH) */
  muted = false
  simulcast: boolean
  ended = false
  /** 장치 전원 하나 — cold · 놓은 카메라를 따로 들지 않는다 */
  power: Power = 'live'
  /** 뺏김 — LocalTrack.capture */
  capture: CaptureState = 'active'
  /** 서버가 아는 이 발행의 음소거 — 새로 선 발행 · duplex 전환 뒤는 false · 응답을 못 받았으면 모른다(null · 연:RULE-PUB-HELD) */
  private told: boolean | null = false
  private toldSeq = 0
  /** 진 알림을 다시 알릴 시각 · 지금까지 다시 알린 수 */
  private readonly retell: Timer
  private retells = 0
  /** 음소거를 누른 횟수 — 기다리던 풀기가 그 사이 추월당했나를 가른다 */
  private mutes = 0
  /** 풀기가 응답을 기다리는 동안 쥔 새 장치 트랙 — 음소거가 곧바로 놓는다 */
  private unmuting: MediaStreamTrack | null = null
  /** 마지막으로 적은 막음 — 전이 기록용 */
  private noted: OutBlock = null
  /** 판정이 닫은 트랙 — 이것만 다시 연다(앱이 스스로 끈 외부 트랙은 건드리지 않는다) */
  private readonly shut = new WeakSet<MediaStreamTrack>()
  /** 진행 중인 장치 다시 열기 — 겹치면 같이 기다린다 */
  private reopening: Promise<void> | null = null
  opts: TrackOptions
  /** 앱이 고른 장치 — 켤 때의 명시 선택에서 시작한다 · 앱 조작만 적는다(SDK:RULE-SRC-DEVICES) */
  choice: Choice
  /** 지금 쥔(또는 마지막에 쥔) 장치 트랙을 열 때의 choice — 다르면 그 뒤에 앱이 다시 골랐다 */
  private openedFor: Choice
  /** 외부 소스가 걸린 동안 보관하는 자기 장치 트랙(replaceSource — cold 미적용) */
  private deviceTrack: MediaStreamTrack | null = null
  /** 음소거로 캡처를 멈춘 카메라를 풀 때 먼저 잡을 장치(SDK:RULE-SRC-CAMERA-MUTE) */
  private resumeDevice: string | undefined
  /** Encoder 게이트 — 열렸을 때만 sender 에 source 를 얹는다(SDK:IMPL-SRC-BLOCKS 셋째 축) */
  private gate = false
  private chain: Promise<unknown> = Promise.resolve()
  private waiter: Waiter | null = null
  /** 기다리는 setDuplex() 하나 · 그 요청의 기준 방(발언 방 — SDK:IMPL-PUB-API setDuplex) */
  private duplexWaiter: Waiter | null = null
  private duplexBase: string | null = null
  private retried3008 = false
  /** 다음 트랜시버 확보는 새 트랜시버로(3008 재시도 한 번) */
  private freshSlot = false
  private silenceChecked = false
  /** 지금 넣는 사건이 실어 온 실패 — 위가 app.publish_failed 를 내면 이것으로 알린다 */
  private lastFault: Fault | null = null
  /** 지금 발행이 아니라 이것을 지운다 — 늦게 온 add 응답(그 걸음 동안만) */
  private toUndo: Standing | null = null
  private readonly coldTimer: Timer
  /** 쉬게 한 시계의 까닭 — 무발화 30초(idle) · keepWarm 이 늦춘 시계(keep_warm) — 진단 전이 기록의 까닭(SDK:IMPL-DIAG-PROBE) */
  private coldWhy: 'idle' | 'keep_warm' = 'idle'
  /** 진행 중인 데우기 — 겹쳐 온 데우기는 이것을 같이 기다린다 */
  private warming: Promise<void> | null = null
  /** 진행 중인 쥔 마이크 다시 잡기 — 누름 · 게이트 열기가 그 끝을 기다린다(SDK:RULE-SRC-MIC-REGRAB) */
  private regrabbing: Promise<void> | null = null
  /** 마지막 데우기 — 시각 · 걸린 ms · 그때 잡힌 장치(SDK:IMPL-DIAG-PROBE pub_tracks warm) */
  lastWarm: { readonly at: number; readonly ms: number; readonly label: string; readonly deviceId: string | null } | null = null

  constructor(readonly media: MediaRegistry, kind: 'audio' | 'video', source: Source, track: MediaStreamTrack, owner: Owner, opts: TrackOptions, choice: Choice = {}) {
    this.kind = kind
    this.source = source
    this.track = track
    this.owner = owner
    this.opts = opts
    this.choice = choice
    this.openedFor = choice
    this.simulcast = kind === 'video' && source === 'camera' && opts.simulcast === true
    this.coldTimer = new Timer(media.cfg.wakeDetectMs)
    this.retell = new Timer(media.cfg.wakeDetectMs)
    this.watchTrack(track)
  }

  get key(): string { return this.trackId ?? `${this.kind}:${this.source}` }

  /** 발행된 서버 — 한 시점에 한 서버 · 발행 단을 다 내렸으면 null */
  get server(): string | null { return this.st.ps === 'IDLE' && !this.slot ? null : this.sfuId }

  get state(): LocalState {
    if (this.ended) return 'idle'
    switch (this.st.ps) {
      case 'IDLE': return 'acquired'
      case 'STAGED': return 'staged'
      case 'REGISTERED': return 'registered'
      case 'SENDING': return 'sending'
    }
  }

  get mediaStreamTrack(): MediaStreamTrack { return this.track }

  /** 반이중 여부 — 위 상태 half 하나가 정한다(응답 뒤에만 바뀐다 · SDK:RULE-PUB-DUPLEX-SWITCH) */
  get duplex(): 'full' | 'half' { return this.st.half ? 'half' : 'full' }

  get profile(): Profile { return this.opts.profile ?? (this.duplex === 'half' ? 'ptt' : 'conference') }

  get gateOpen(): boolean { return this.gate }

  /** 반이중 마이크가 전원을 놓았다(SDK:RULE-FLR-MIC-POWER) */
  get cold(): boolean { return this.power === 'cold' }

  /** 그 서버의 연결 — 요청 · 트랜시버 · 협상 */
  private get link(): LinkCore | undefined { return this.sfuId === null ? undefined : this.media.links.get(this.sfuId) }

  private get sender(): RTCRtpSender | null { return this.slot?.transceiver?.sender ?? null }

  /** 변경 락 — 겹치면 줄 선다(SDK:RULE-API-ASYNC 트랙 변경 락) */
  locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  /** 지금 이 트랙의 비트가 발행을 허락하나 — 들어가 있지 않은 방이면 막지 않는다(2006 을 칠 서버가 없다) */
  allowedNow(): boolean {
    const r = this.roomId === null ? null : this.media.pubRoom(this.roomId)
    return r === null || bitIn(r, this.kind, this.source)
  }

  private watchTrack(t: MediaStreamTrack): void {
    // 장치 트랙의 mute · unmute · ended 를 그 순간 전이 기록으로(진단 — SDK:IMPL-DIAG-PROBE SDK.track · OS · 통화 모드가 강제로 끊은 순간)
    let st = t.muted ? 'muted' : 'live'
    const note = (to: string, cause: string): void => { if (t === this.track && !this.ended) this.media.book.record('PUB', this.key, st, to, 'SDK.track', cause); st = to }
    const mine = (): boolean => t === this.track && this.owner === 'sdk' && !this.ended && this.power === 'live'
    t.addEventListener('mute', () => {
      note('muted', 'mute')
      // SDK 가 카메라를 연 직후의 마이크 mute 는 뺏긴 것이 아니다(SDK:RULE-SRC-MIC-REGRAB)
      if (mine() && !(this.kind === 'audio' && (this.regrabbing || this.media.cameraJustOpened))) this.seized('mute')
    })
    t.addEventListener('unmute', () => {
      note('live', 'unmute')
      if (mine() && this.capture === 'taken') this.setCapture('returned', 'unmute')
    })
    t.addEventListener('ended', () => {
      note('ended', 'ended')
      if (mine()) void this.media.deviceLost(this)
    })
  }

  // ── 송출 판정 — enabled 를 켜고 끄는 곳은 여기 하나다(SDK:IMPL-SRC-BLOCKS) ─────

  /** 이 트랙이 흐르는 방들의 멈춤 — 발행하지 않는 트랙은 어디로도 흐르지 않는다(옮기느라 내린 것은 흐르는 중이다) */
  private get hold(): Hold { return this.st.ps === 'IDLE' && !this.st.mv ? null : this.media.holdNow() }
  private get blocked(): OutBlock { return this.blockOf(this.capture !== 'active', this.hold) }
  private blockOf(taken: boolean, hold: Hold): OutBlock { return outBlock({ muted: this.muted, half: this.st.half, taken, hold }) }
  /** 서버에 선 발행이 있다 */
  private get published(): boolean { return this.st.ps === 'REGISTERED' || this.st.ps === 'SENDING' }
  /** 내보내지 않아 놓은 카메라 */
  private get released(): boolean { return this.power === 'released' && this.owner === 'sdk' }
  /** 다시 열 장치가 있다 — 뺏긴 것 · 놓은 카메라 */
  private get needsDevice(): boolean { return this.owner === 'sdk' && !this.ended && (this.capture !== 'active' || this.released) }

  /** 판정대로 지금 소스의 enabled 를 둔다 */
  applyEnabled(): void {
    if (this.blocked !== null) {
      if (this.track.enabled) { this.track.enabled = false; this.shut.add(this.track) }
    } else if (this.shut.delete(this.track)) this.track.enabled = true
  }

  /** 판정을 다시 본다 — 단말에서 먼저 막고 · 내보내지 않는 카메라는 놓고 · 다시 내보내면 다시 잡고 · 서버에 알린 음소거를 맞춘다 */
  syncOut(cause: string): void {
    if (this.ended) return
    const b = this.blocked
    if (b !== this.noted) { this.media.book.record('PUB', this.key, this.noted ?? 'open', b ?? 'open', 'SDK.out', cause); this.noted = b }
    this.applyEnabled()
    if (b !== null) { if (this.published && this.releasesOnMute && this.power === 'live') this.release(b === 'muted' ? 'mute' : b) }
    else if (this.released) void this.reopen(cause).catch((e: unknown) => this.media.log.warn('카메라 다시 잡기 실패 — 안 나가는 채로 남는다', { err: String(e) }))
    this.retells = 0
    this.tell()
  }

  /** 막을 것만 막는다 — 발언 방을 옮기기 전(여는 것은 응답 뒤 · 연:RULE-PUB-HELD ①) */
  shutOut(cause: string): void { if (this.hold !== null) this.syncOut(cause) }

  /** 서버 값이 바라는 값과 다르면 다시 알린다 — 바라는 값 = 내보내지 않는다(앱의 음소거 · 막음 · 놓은 카메라) · 못 알렸으면 다음 사건에 다시 ·
   *  일시 오류면 사건을 기다리지 않고 사다리 칸마다 최대 3회(retell) ·
   *  duplex 전환 응답을 기다리는 동안은 알리지 않는다(반이중이 되면 mute 가 없다 — 응답 뒤 settleDuplex 가 다시 본다) */
  private tell(): void {
    const want = this.blocked !== null || this.released
    if (this.ended || this.duplexWaiter || this.st.half || !this.published || want === this.told) return
    this.tellMuted(want).catch((e: unknown) => {
      this.media.log.info('음소거 알림을 못 보냈다', { track: this.key, muted: want, err: String(e) })
      this.tellAgain(e)
    })
  }

  /** TRACK_SET{muted} — 발행 전이면 로컬만 */
  private async tellMuted(m: boolean): Promise<void> {
    const link = this.link
    if (!this.trackId || !this.roomId || !link) return
    const seq = ++this.toldSeq
    this.told = m
    this.retell.stop()
    try {
      const r = await link.request('TRACK_SET', { room_id: this.roomId, ...this.media.joinIdIn(this.roomId), track_id: this.trackId, muted: m })
      if (!r.ok) throw fromFailure(r.body)
      if (seq === this.toldSeq) this.retells = 0
    } catch (e) {
      if (seq === this.toldSeq) this.told = null
      throw e
    }
  }

  /** 알림이 일시 오류로 졌다 — 서버가 처리했는지 모른다. 칸 뒤에 그때의 판정으로 다시 알린다 · 최대 3회 · 접속이 끊긴 것은 다시 붙을 때 알린다 */
  private tellAgain(e: unknown): void {
    const wait = retryWait(e, this.retells)
    if (this.ended || this.told !== null || wait === null) return
    this.retells++
    this.retell.start(wait, () => this.tell())
  }

  /** 풀기를 알린다 — 일시 오류면 칸 뒤에 다시 · 최대 3회 · 그 사이 음소거했거나 멈췄으면 그만둔다 · 끝내 지면 서버 값을 음소거로 다시 맞추고 던진다 */
  private async tellOpen(n: number): Promise<void> {
    for (let i = 0; ; i++) {
      try { return await this.tellMuted(false) } catch (e) {
        const wait = retryWait(e, i)
        if (wait === null) { if (n === this.mutes) { this.retells = 0; this.tellAgain(e) } throw e }
        await sleep(wait)
        if (this.ended) throw closedFault()
        if (n !== this.mutes || this.hold !== null) return
      }
    }
  }

  /** 서버가 이 발행의 음소거를 false 로 두고 시작했다 — 새 발행 · duplex 전환 */
  private toldFresh(): void { this.toldSeq++; this.told = false; this.retell.stop() }

  // ── 뺏김(SDK:RULE-SRC-SEIZED) — 켠 뜻은 남고 다시 나가는 것은 앱이 정한다 ─────

  private setCapture(to: CaptureState, cause: string): void {
    const from = this.capture
    if (from === to) return
    this.capture = to
    this.media.book.record('PUB', this.key, from, to, 'SDK.capture', cause)
    this.syncOut(`capture.${to}`)
    this.events.emit('capture', to)
  }

  /** 전화 · 다른 앱이 장치를 가져갔다 — 송출을 막고 앱에 알린다 · 말하던 반이중 마이크면 발언권을 놓는다 */
  seized(cause: string): void {
    if (this.ended || this.owner !== 'sdk' || (this.source !== 'microphone' && this.source !== 'camera')) return
    this.setCapture('taken', cause)
    this.yieldTalk()
  }

  /** 뺏긴 마이크로 말하고 있었으면 발언권을 놓는다. */
  private yieldTalk(): void {
    if (this.st.half && this.kind === 'audio') for (const f of this.media.floorsOn(this.sfuId)) if (f.st.cs === 'PERM') f.letGo('capture.taken')
  }

  /** 되돌림이 다시 열 트랙인가 — 앱이 음소거해 둔 것 · 아직 멈춘 것은 쓸 데가 없다 */
  get reopens(): boolean { return this.needsDevice && this.blockOf(false, this.hold) === null }

  /** 장치를 다시 연다 — 못 열면 device 로 거절하고 뺏긴 채(또는 놓은 채)로 남는다 */
  reopen(cause: string): Promise<void> {
    if (this.reopening) return this.reopening
    const run = this.locked(async () => {
      if (!this.reopens) return
      await this.adopt(await this.openDevice(), cause)
      this.syncOut(cause)
      if (this.st.half) this.armCold()
    }).finally(() => { if (this.reopening === run) this.reopening = null })
    this.reopening = run
    return run
  }

  /** 켜기로 다시 연다 — 그 켜기에 준 것을 이 트랙의 것 위에 적고 그것으로 연다(SDK:RULE-SRC-SEIZED) */
  async reenable(o: TrackOptions): Promise<void> {
    const { opts, ignored } = mergeOptions(this.opts, o)
    if (ignored.length) this.media.log.info('다시 켜기로 바꾸지 못하는 옵션은 무시한다', { track: this.key, ignored })
    this.opts = opts
    if (choiceIn(o)) { this.media.choiceFor(this.kind, o); this.choice = choose(this.choice, choiceIn(o)) }
    await this.reopen('enable')
    if (o.encoding) await this.locked(() => this.encodeNow())
  }

  /** 쥐고 있던 장치 — 그 뒤에 앱이 다시 골랐으면 없다 · cold 로 반납한 것은 없다 */
  private get heldDevice(): string | undefined {
    if (this.openedFor !== this.choice) return undefined
    return this.resumeDevice ?? (this.power === 'live' ? this.track.getSettings?.().deviceId : undefined)
  }

  /** 다시 열 때 잡을 것 — 앱이 고른 것 · 쥐고 있던 장치 · 기본값 순 */
  private get wanted(): Choice { return this.pickOf(this.choice, this.heldDevice) }
  private pickOf(choice: Choice, held: string | undefined): Choice { return openWith({ choice, held, base: this.media.baseOf(this.kind), present: (id) => this.media.present(this.kind, id) }) }

  /** 장치 열기 — wanted 로 · 열렸어도 먹통이거나 남이 쥐고 있으면 뺏긴 것이다(device `DEVICE_IN_USE`) */
  private async openDevice(): Promise<MediaStreamTrack> {
    try {
      const t = await this.acquireAgain(this.wanted)
      if (!t.muted) return t
      t.stop()
      throw new Fault({ code: 0, name: 'DEVICE_IN_USE', category: 'device', permanent: false, details: { kind: this.kind } })
    } catch (e) {
      if (e instanceof Fault && e.name === 'DEVICE_IN_USE' && !this.ended) this.setCapture('taken', 'open_failed')
      throw e
    }
  }

  // ── 입구 표 — 위 결합 ENTRY 를 지나 한 걸음 ─────────────────────────────

  /** 입구 하나 — 위가 안 받으면(null) 받지 않는 사건으로 적는다 · quiet 면 사건이 없던 것으로 둔다 · 받았는지를 돌려준다 */
  private enter<K extends Entry>(name: K, cause: string, args: Args<K>, fault: Fault | null = null, quiet = false): boolean {
    const f = PBn.ENTRY[name] as unknown as (s: PUB.St, ...a: Args<K>) => PUB.Step | null
    const step = f(this.st, ...args)
    if (!step) { if (!quiet) this.media.book.impossible('PUB', this.key, this.st.ps, name); return false }
    this.lastFault = fault
    this.step(step, cause)
    this.lastFault = null
    return true
  }

  /** 한 걸음의 집행 — plan() 의 목록대로: 트랜시버 확보 → 동작(게이트 · inactive) → 이음매 → 이벤트 → 보낼 것(해체 순서 — 게이트 닫기가 remove 앞 · 보낼 것이 부르는 다음 걸음은 이 걸음 뒤) */
  private step(step: PUB.Step, cause: string): void {
    const prev = this.st
    const plan = PBn.plan(step)
    this.st = plan.state
    this.media.book.record('PUB', this.key, prev.ps, this.st.ps, plan.label, cause)
    // 위가 발행 협상을 세웠다(켬 · 다시 발행) — 협상 전에 트랜시버를 확보해 둔다(SDK:IMPL-SRC-BLOCKS 조립 형 staged)
    if (this.st.ps === 'STAGED' && this.st.nego && !prev.nego) this.acquireSlot()
    for (const a of plan.actions) this.action(a)
    for (const sm of plan.seams) this.seam(sm.fx)
    for (const e of plan.events) this.emit(e, prev, step.fx.includes('app.stopped'))
    // 발행 등록이 섰다 — Encoder 가 sender 에 트랙을 얹는다(입구 attach 의 사실)
    if (prev.ps === 'STAGED' && plan.state.ps === 'REGISTERED' && this.st === plan.state) void this.attach()
    for (const tx of plan.send) this.send(tx)
  }

  // ── 효과 표 — 동작 · 이벤트는 결합(effect)이 정한다 · 덧붙임만 여기 ─────

  private action(a: PBn.PubAction): void {
    switch (a) {
      case 'gate.open': this.openGate(); return
      case 'gate.close': this.closeGate(); return
      case 'transceiver.inactive': {
        const link = this.link
        if (this.slot) { link?.peer?.deactivate(this.slot); this.slot = null; link?.renego() }
        return
      }
      default: {
        const missing: never = a
        throw new Error(`효과 표에 없는 동작: ${String(missing)}`)
      }
    }
  }

  /** prev = 이 걸음 앞의 상태 · nowhere = 갈 방이 없어진 끝(위 효과 app.stopped) — 권한 회수와 같은 ended 라 까닭을 가른다 */
  private emit(e: PBn.PubEvent, prev: PUB.St, nowhere: boolean): void {
    switch (e) {
      case 'published': this.events.emit('published'); this.settle(null); return
      case 'publishFailed': {
        let f = this.lastFault ?? negotiationFault('PUBLISH')
        // 1pc SSRC 충돌 — 그 트랜시버를 inactive 로 두고 새 트랜시버로 한 번 다시 켠다 · 두 번째면 negotiation 으로 앱에(SDK §8 LocalTrack.state)
        if (f.code === 3008 && !this.retried3008 && this.slot) {
          this.retried3008 = true
          this.freshSlot = true
          this.link?.peer?.deactivate(this.slot)
          this.slot = null
          this.enter('on', 'PUBLISH_TRACKS.3008', [this.linkGone])
          return
        }
        if (f.code === 3008) f = negotiationFault('SSRC_COLLISION', f)
        this.releaseSlot()
        this.events.emit('publishFailed', f)
        // 이미 켜져 있던 트랙(기다리는 발행이 없다)의 서버를 포기했다 — 끝낸다 · SDK 가 연 장치만 놓는다(SDK:IMPL-PUB-API 효과 표 app.publish_failed)
        if (f.name === 'LINK_LOST' && !this.waiter) { this.finish('link_lost', 'own'); return }
        // 갈 방이 없어졌다 — 이미 켜져 있던 트랙이면 app.stopped 와 같이 끝낸다
        if (f.name === 'STATE_NO_SPEAKING_ROOM' && !this.waiter) { this.finish('no_speaking_room', 'own'); return }
        this.settle(f)
        return
      }
      // 권한 회수 — 게이트 닫기 → inactive 는 동작이 했다 · Source 를 멈춘다(핸들이 끝나 아무도 못 놓는다 — SDK:RULE-MOD-TEARDOWN 권한 회수 행)
      // 갈 방이 없다 — SDK 가 연 장치만 놓는다(연:RULE-AFF-NO-ROOM)
      case 'ended': if (nowhere) { this.releaseSlot(); this.finish('no_speaking_room', 'own') } else this.finish('revoked', this.owner !== 'app' ? 'all' : 'none'); return
      case 'duplexApplied': this.duplexApplied(prev.half && !this.st.half); return
      case 'duplexFailed': {
        // 그 사이 발행이 끝났으면 closed · 아니면 실패 응답의 분류(SDK:IMPL-PUB-API 효과 표 app.duplex_failed)
        const live = this.st.ps === 'REGISTERED' || this.st.ps === 'SENDING'
        const f = live || this.lastFault?.category === 'closed' ? this.lastFault ?? closedFault() : closedFault()
        this.settleDuplex(f)
        return
      }
      default: {
        const missing: never = e
        throw new Error(`효과 표에 없는 이벤트: ${String(missing)}`)
      }
    }
  }

  /** 이음매 — 받는 곳은 위가 정했다(SEAMS · sameServer) */
  private seam(fx: PUB.SeamFx): void {
    switch (fx) {
      case 'sdp.rebuild': this.link?.renego(); return
      case 'link.pub_lost': this.link?.pubLost(); return
      default: {
        const missing: never = fx
        throw new Error(`이음매 표에 없는 위 이음매: ${String(missing)}`)
      }
    }
  }

  private settle(f: Fault | null): void {
    const w = this.waiter
    this.waiter = null
    if (!w) return
    if (f) w.reject(f); else w.resolve()
  }

  private settleDuplex(f: Fault | null): void {
    const w = this.duplexWaiter
    this.duplexWaiter = null
    this.duplexBase = null
    if (!w) return
    this.tell()
    if (f) w.reject(f); else w.resolve()
  }

  /** duplex 전환 응답이 적용됐다(효과 app.duplex → duplexApplied = 기다리던 setDuplex() resolve · 앱 이벤트는 없다 — 속성 state 만, SDK:IMPL-API-EVENT-MAP) — 게이트는 동작이 했다 · 나머지 손잡이(enabled · 프로필 · 전원 · 발언권 표면)는 SDK:RULE-PUB-DUPLEX-SWITCH 표대로 · halfAway = 이 걸음이 반이중을 전이중으로 바꿨다 */
  private duplexApplied(halfAway: boolean): void {
    // 서버 값은 false 로 시작한다 · 앱의 음소거는 그대로다 — 판정이 여닫고 다르면 다시 알린다 · 놓은 카메라는 다시 잡고, 돌아와 음소거면 다시 놓는다
    this.toldFresh()
    const base = this.st.half || this.duplexBase === null ? null : this.media.pubRoom(this.duplexBase)
    if (base) this.route(base)
    this.syncOut('duplex')
    if (this.st.half) this.armCold()
    else this.coldTimer.stop()
    const sender = this.sender
    if (sender) void this.applyEncoding(sender)
    for (const f of this.media.floorsOn(this.sfuId)) {
      if (halfAway) f.halfAway()
      f.surface()
    }
    this.settleDuplex(null)
  }

  // ── 보낼 것 · 받은 응답 ───────────────────────────────────────────────

  private send(tx: PUB.Tx): void {
    if (tx.ws === 'TRACK_SET') { this.sendDuplex(tx.duplex); return }
    const link = this.link
    const room = this.roomId ?? ''
    if (tx.action === 'add') {
      // 이 시도의 번호 — 그 응답만 받는다(연:RULE-PUB-OK 2 · 위 상태 req)
      const pid = this.st.req
      const rid = this.slot && link?.peer ? link.peer.ridFault(this.slot) : null
      if (rid) {
        this.enter('pubRes', 'PUBLISH_TRACKS.local', [{ action: 'add', code: 1003, part: 'fail', pid }], negotiationFault('RID', rid))
        return
      }
      const info = this.slot && link?.peer ? link.peer.sendInfo(this.slot) : null
      if (!link || !info) {
        this.enter('pubRes', 'PUBLISH_TRACKS.local', [{ action: 'add', code: 1003, part: 'fail', pid }], negotiationFault('NO_SDP'))
        return
      }
      const t: Record<string, unknown> = { ...info.track, duplex: tx.duplex ?? this.duplex, simulcast: this.simulcast }
      if (this.kind === 'video') t['source'] = this.source === 'screen' ? 'screen' : 'camera'
      const jid = this.media.joinIdIn(room)
      const body = { action: 'add', room_id: room, ...jid, tracks: [t as unknown as PublishTrack], ...info.ext }
      const sent: SentAdd = { mid: info.track.mid, sfuId: this.sfuId, roomId: room, ...(jid.join_id === undefined ? {} : { joinId: jid.join_id }), half: this.st.half }
      this.media.adding.add(sent)
      link.request('PUBLISH_TRACKS', body).then((r) => { this.media.adding.delete(sent); this.reply(r.ok, r.body, 'add', pid, sent) }, (e: unknown) => {
        this.media.adding.delete(sent)
        // 이 시도의 발행 요청이 기한을 넘겼다 — 발행 전으로 · 앱에 발행 실패(연:RULE-TRN-REQ-ABANDON · 서버에 남은 발행은 이어받기 대조가 지운다)
        if (expired(e) && pid === this.st.req) this.enter('reqExpired', 'PUBLISH_TRACKS.expired', [], closedFault(REQ_EXPIRED))
      })
    } else {
      const at = this.toUndo ?? (this.trackId && this.roomId ? { trackId: this.trackId, sfuId: this.sfuId, roomId: this.roomId, half: this.st.half } : null)
      if (at) this.media.unpublish(at, (r) => this.reply(r.ok, r.body, 'remove', 0))
    }
  }

  /** duplex 전환 요청 — 기준 방은 발언 방(TRACK_SET{duplex}) · 응답은 입구 setDuplexRes */
  private sendDuplex(d: PUB.Duplex): void {
    const link = this.link
    const base = this.duplexBase
    const fail = (cause: string, f: Fault): void => { this.enter('setDuplexRes', cause, [{ duplex: d, noop: false, part: 'fail', code: typeof f.code === 'number' ? f.code : 0 }], f) }
    if (!link || !this.trackId || base === null) { fail('TRACK_SET.local', stateFault('STATE_NOT_PUBLISHED')); return }
    link.request('TRACK_SET', { room_id: base, ...this.media.joinIdIn(base), track_id: this.trackId, duplex: d }).then((r) => {
      if (!r.ok) { const f = fromFailure(r.body); fail(`TRACK_SET.${f.code}`, f); return }
      const b = r.body as TrackSetRes
      this.enter('setDuplexRes', 'TRACK_SET.res', [{ duplex: b.duplex ?? d, noop: b.noop === true, part: 'res', code: 0 }])
    }, (e: unknown) => {
      // 기한을 넘겼다 — 확정된 값 그대로 · 서버 값은 이어지는 RESUME 의 publications[] 가 준다(연:RULE-TRN-REQ-ABANDON)
      if (expired(e)) this.enter('reqExpired', 'TRACK_SET.expired', [], closedFault(REQ_EXPIRED))
      else fail('TRACK_SET.closed', closedFault('TRANSPORT'))
    })
  }

  /** 발행 응답 — 입구 pubRes · 2006 이면 막힌 비트로 방 권한을 맞춘다(재시도 없음 — SDK:RULE-PUB-DENIED) */
  private reply(ok: boolean, body: unknown, action: 'add' | 'remove', pid: number, sent?: SentAdd): void {
    if (ok) {
      if (sent) {
        const b = body as { tracks?: { mid: string; track_id: string }[] }
        const id = (b.tracks?.find((x) => x.mid === sent.mid) ?? b.tracks?.[0])?.track_id
        // 내린 뒤 늦게 온 응답의 track_id 는 지우는 데만 쓴다 — 지금 발행의 것으로 적지 않는다
        const mine = pid === this.st.req && this.st.ps === 'STAGED' && !this.st.nego && this.st.want
        if (mine) { if (id !== undefined) this.trackId = id; this.toldFresh() }
        else if (id !== undefined) this.toUndo = { trackId: id, sfuId: sent.sfuId, roomId: sent.roomId, ...(sent.joinId === undefined ? {} : { joinId: sent.joinId }), half: sent.half }
      }
      this.enter('pubRes', `PUBLISH_TRACKS.${action}`, [{ action, code: 0, part: 'res', pid }])
      this.toUndo = null
      if (action === 'add') this.syncOut('publish')
      return
    }
    const f = fromFailure(body)
    if (f.code === 2006 && this.roomId !== null) {
      const denied = (f.details ?? {})['denied']
      if (Array.isArray(denied)) this.media.denied(this.roomId, denied.map(String))
    }
    this.enter('pubRes', `PUBLISH_TRACKS.${f.code}`, [{ action, code: f.code, part: 'fail', pid }], f)
  }

  // ── Encoder — sender · 게이트 · 인코딩 값 ──────────────────────────────

  /** 트랜시버 확보 — 같은 kind 의 쉬는 자리를 먼저 되쓴다 · 3008 재시도는 새 트랜시버 */
  acquireSlot(): void {
    const peer = this.link?.peer
    if (!peer || this.slot) return
    const r = this.roomId === null ? null : this.media.pubRoom(this.roomId)
    const chosen = this.kind === 'video' && this.duplex === 'full' ? this.opts.encoding?.codec : undefined
    const codec = this.kind === 'audio' ? r?.codecs.audio ?? 'opus' : chosen ?? r?.codecs.video ?? 'H264'
    const encs: Encoding[] = this.simulcast ? this.layers().map((l) => ({ ...l })) : []
    const roomCodec = codec.toLowerCase() === 'h264' ? { name: codec, fmtp: H264_FMTP } : { name: codec }
    this.slot = peer.acquireSlot(this.kind, this.simulcast, encs, roomCodec, this.opusLine(), this.freshSlot)
    this.freshSlot = false
  }

  /** 연결이 새로 섰다 — 협상을 기다리는 발행이면 트랜시버를 확보한다 */
  wantsSlot(): boolean { return this.st.ps === 'STAGED' && this.slot === null }

  /** 시뮬캐스트 레이어 — sendEncodings 는 낮은 품질부터(축소 큰 것 → 원본 · 같으면 비트레이트 낮은 것부터 — SDK:RULE-SRC-PROFILE · 연:RULE-LINK-SDP-PUB-MLINE) · 앱이 준 순서가 달라도 맞춘다 */
  private layers(): readonly Layer[] {
    const ls = this.opts.encoding?.layers ?? this.media.cfg.simulcastLayers
    const sorted = [...ls].sort((a, b) => (b.scaleResolutionDownBy ?? 1) - (a.scaleResolutionDownBy ?? 1) || (a.maxBitrate ?? 0) - (b.maxBitrate ?? 0))
    const s = this.track.getSettings?.() ?? {}
    return fitLayers(sorted, Math.max(s.width ?? 0, s.height ?? 0), DEFAULTS.cameraCapture.width)
  }

  /** opus answer fmtp — 클라이언트 값 하나(정책:sdk.opusFmtpDefault · RED 면 조립이 useinbandfec 를 뺀다) · 트랙별 dtx · fec · stereo 는 wire 에 닿지 않는다(로그 — SDK:RULE-SRC-PROFILE 증상) */
  private opusLine(): string {
    const e = this.opts.encoding ?? {}
    if (this.kind === 'audio' && (e.dtx !== undefined || e.fec !== undefined || e.stereo !== undefined)) this.media.log.info('opus dtx/fec/stereo 는 클라이언트의 받는 선호(opusFmtpDefault)가 정한다 — 트랙 값은 무시한다', { track: this.key, opus: this.media.opusLine })
    return this.media.opusLine
  }

  private releaseSlot(): void {
    if (this.slot) this.link?.peer?.releaseSlot(this.slot)
    this.slot = null
  }

  /** 연결이 닫혔다 — 그 연결의 트랜시버 · 게이트는 없다 */
  peerClosed(): void { this.slot = null; this.gate = false }

  /** RTP 시작 — Encoder 가 sender 에 트랙을 얹은 결과가 입구 attach(연:PUB.C.REGISTERED) · 반이중은 게이트를 닫아 둔 채 준비만 */
  private async attach(): Promise<void> {
    const sender = this.sender
    if (!sender) { this.enter('attach', 'encoder', [false], negotiationFault('ATTACH')); return }
    try {
      await this.applyEncoding(sender)
      if (!this.st.half) { await sender.replaceTrack(this.track); this.gate = true }
      this.enter('attach', 'encoder', [true])
      if (!this.st.half) this.checkSilence()
    } catch (e) {
      this.enter('attach', 'encoder', [false], negotiationFault('ATTACH', e))
    }
  }

  /** 값만 — 비트레이트 상한 · 프레임 · 레이어 값(setParameters · SDP 밖) · 서버 max_bitrate_bps 가 덮는다 */
  private async applyEncoding(sender: RTCRtpSender): Promise<void> {
    const p = sender.getParameters()
    if (!p.encodings || !p.encodings.length) return
    const cap = this.link?.sc?.max_bitrate_bps
    const e = this.opts.encoding ?? {}
    if (this.kind === 'audio') {
      const preset = e.preset ?? (this.profile === 'ptt' ? 'speech' : 'music')
      p.encodings[0]!.maxBitrate = e.maxBitrate ?? PRESET[preset]
    } else if (this.simulcast) {
      const ls = this.layers()
      for (const enc of p.encodings) {
        const l = ls.find((x) => x.rid === enc.rid)
        if (!l) continue
        if (l.maxBitrate !== undefined) enc.maxBitrate = l.maxBitrate
        if (l.maxFramerate !== undefined) enc.maxFramerate = l.maxFramerate
        if (l.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = l.scaleResolutionDownBy
        if (l.scalabilityMode !== undefined) (enc as RTCRtpEncodingParameters & { scalabilityMode?: string }).scalabilityMode = l.scalabilityMode
      }
    } else if (this.source === 'screen') {
      const s = this.media.cfg.screenShare
      p.encodings[0]!.maxBitrate = e.maxBitrate ?? s.maxBitrate ?? 1500000
      const fr = e.maxFramerate ?? s.maxFramerate
      if (fr !== undefined) p.encodings[0]!.maxFramerate = fr
      const dp = e.degradationPreference ?? s.degradationPreference
      if (dp) (p as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }).degradationPreference = dp
    } else {
      if (e.maxBitrate !== undefined) p.encodings[0]!.maxBitrate = e.maxBitrate
      if (e.maxFramerate !== undefined) p.encodings[0]!.maxFramerate = e.maxFramerate
    }
    if (cap) for (const enc of p.encodings) if (enc.maxBitrate === undefined || enc.maxBitrate > cap) enc.maxBitrate = cap
    try {
      await sender.setParameters(p)
    } catch (err) {
      const sm = p.encodings.filter((x) => (x as { scalabilityMode?: string }).scalabilityMode !== undefined)
      if (!sm.length) { this.media.log.warn('setParameters 실패', { err: String(err) }); return }
      for (const x of sm) delete (x as { scalabilityMode?: string }).scalabilityMode
      this.media.log.warn('setParameters 가 scalabilityMode 를 거부 — 그 칸만 빼고 다시 싣는다(엔진이 시간 층을 지원하지 않음)', { err: String(err) })
      try { await sender.setParameters(p) } catch (e2) { this.media.log.warn('setParameters 실패', { err: String(e2) }) }
    }
  }

  /** 게이트 열기(효과 track.attach) — 보관한 source 를 sender 에 한 번 · cold 면 데우기 먼저 · 반이중이면 발언권에 RTP 송출 사실(연:FLR.C.PERM.rtp_tx) */
  private openGate(): void {
    if (this.gate) return
    // 얹기 전에 막는다 — 전이중으로 돌아온 트랙의 음소거가 여기서 걸린다
    this.applyEnabled()
    this.gate = true
    const sender = this.sender
    if (!sender) return
    this.media.book.record('PUB', this.key, 'closed', 'open', 'SDK.gate', 'mic.open')
    const on = (): void => {
      if (!this.gate) return
      void sender.replaceTrack(this.track).catch((e) => this.media.log.warn('replaceTrack 실패', { err: String(e) }))
      if (this.st.half) {
        for (const f of this.media.floorsOn(this.sfuId)) if (f.st.cs === 'PERM') f.rtpTx()
        this.checkSilence()
      }
    }
    // 못 연 뺏긴 마이크 — 보낼 소리가 없으니 발언권을 놓는다
    const failed = (): void => { if (this.capture !== 'active') this.yieldTalk() }
    if (this.cold || this.regrabbing || this.stale || (this.st.half && this.capture !== 'active')) void this.warm('gate').then(on, failed)
    else on()
  }

  /** 게이트 닫기(효과 track.detach) — 곧바로 replaceTrack(null) · source 는 보관(연:RULE-FLR-PROC-REVOKE 유예는 소리를 더 내는 창이 아니다) */
  private closeGate(): void {
    if (!this.gate) return
    this.gate = false
    this.media.book.record('PUB', this.key, 'open', 'closed', 'SDK.gate', 'mic.close')
    const sender = this.sender
    if (sender) this.gateClosed = sender.replaceTrack(null).catch((e) => this.media.log.warn('replaceTrack 실패', { err: String(e) }))
  }

  /** 게이트 닫기가 끝났다(송출이 멈췄다) — 발언권 RELEASE 는 이것 뒤에 나간다(연:RULE-FLR-MSG-RELEASE · 202611/20261113h) */
  floorClosed(): Promise<void> { return this.gateClosed }

  // ── 이음매가 부르는 입구(위 REACTS) ────────────────────────────────────

  /** LINK pub.nego_ok · pub.nego_fail — 연결은 그 서버의 발행 전부에 알린다 · 받는 것은 위가 정한다(협상을 기다리는 발행만 — 연:RULE-PUB-NEGO-OK) · 나머지는 사건이 없던 것 */
  nego(ok: boolean): void { this.enter('nego', ok ? 'nego.ok' : 'nego.fail', [ok], ok ? null : this.link?.negoFault ?? negotiationFault('APPLY'), true) }
  /** TRK pub.revoked — 트랙 목록에서 내 트랙이 빠졌다 */
  revoked(): void { this.enter('revoked', 'TRACK_EVENT.remove', [{}]) }
  /** FLR mic.open */
  floorOpen(): void {
    this.enter('floorOpen', 'mic.open', [])
    this.coldTimer.stop()
    // 허가를 기다리는 사이 뺏긴 마이크 — 보낼 소리가 없으니 허가 처리가 끝난 뒤 놓는다
    if (this.capture !== 'active' && !this.regrabbing) queueMicrotask(() => { if (this.capture !== 'active') this.yieldTalk() })
  }
  /** FLR mic.close */
  floorClose(): void { this.enter('floorClose', 'mic.close', []); this.armCold() }
  private gateClosed: Promise<void> = Promise.resolve()
  /** 발언권이 no_permission 으로 돌아왔다(거절 · 철회 · 놓음 끝) — 무발화 30초를 그때부터 다시 센다(SDK:RULE-FLR-MIC-POWER) */
  floorIdle(): void { this.armCold() }
  /** 그 서버의 화자 유무가 바뀌었다 — 생기면 시계를 멈추고 cold 면 데운다(까닭 speaker · micColdAfterMs 0 이면 데우지 않는다) · 없어지면 다시 센다(SDK:RULE-FLR-MIC-POWER 「남이 말해도 데운다」) */
  floorSpeaker(on: boolean): void {
    if (this.duplex !== 'half' || this.kind !== 'audio' || this.owner !== 'sdk' || this.ended) return
    if (!on) { this.armCold(); return }
    this.coldTimer.stop()
    // 뺏긴 마이크 · 누름을 받을 방이 없는 서버면 데우지 않는다
    if (this.cold && this.capture === 'active' && this.media.pressableOn(this.sfuId) && this.media.coldAfter > 0) void this.warm('speaker').catch((e: unknown) => this.media.log.warn('남의 말에 마이크 데우기 실패 — cold 그대로', { err: String(e) }))
  }
  /** LINK pub.drop_server — 그 서버 연결이 닫혔다 · 협상 · 발행을 기다리던 발행은 closed 로 reject(SDK:IMPL-PUB-API 효과 표 app.publish_failed) */
  dropServer(): void { this.enter('dropServer', 'link', [this.waiter !== null], this.media.dropFault()); this.slot = null; this.gate = false }
  /** LINK pub.link_lost — 그 서버의 미디어를 포기했다(연:DEV-LINK-GIVE-UP) */
  linkLost(): void { this.enter('linkLost', 'link', [], closedFault('LINK_LOST')) }
  /** 읽는 값 gone — 그 서버의 미디어를 포기한 상태다(위 LINK.ls LOST) */
  private get linkGone(): boolean { return this.link?.state === 'lost' }
  /** ROOM pub.room_gone · pub.room_left — 발행한 방을 잃었다 · self = 앱이 떠나기 시작했다(전환 응답을 기다리면 그 응답이 정한다 — 연:RULE-PUB-SET-PROC) */
  roomGone(self: boolean, again: boolean): void {
    const f = again ? closedFault('TRANSPORT') : stateFault('STATE_NO_SPEAKING_ROOM')
    this.enter('roomGone', again ? 'room.down' : self ? 'room.left' : 'room', [self, again], f)
  }
  /** AFF pub.no_room — 갈 방이 없다(연:RULE-AFF-NO-ROOM) */
  noRoom(): void { if (!this.ended) this.enter('noRoom', 'aff.no_room', [], stateFault('STATE_NO_SPEAKING_ROOM')) }
  /** SES pub.resume_check — 이어받기 응답의 발행 목록 대조 */
  resumeCheck(listed: boolean, shalf: boolean): void { this.enter('resumeCheck', 'RESUME', [listed, shalf]) }

  /** AFF pub.move_out — 서버를 건너는 발언 방 전환 ① · 읽는 값 here = 이 트랙의 서버가 떠나는 발행 방의 서버다 */
  moveOut(here: boolean): void { if (!this.ended) this.enter('moveOut', 'aff.move_out', [here]) }

  /** AFF pub.move_in — 발행 방이 섰다 · ★넣기 전에 내린 트랙의 서버를 그 발행 방의 서버로 바꾼다(SDK:IMPL-PUB-API LocalTrack.server) */
  moveIn(room: PubRoom | null): void {
    if (this.ended) return
    if (this.st.mv && room) this.rebind(room)
    const gone = this.linkGone
    this.enter('moveIn', 'aff.move_in', [gone], gone ? closedFault('LINK_LOST') : null)
  }

  /**
   * LINK pub.reregister_server · SES pub.reregister_all — 재구축의 다시 발행.
   * 발행 방이 지금 붙은 서버를 다시 읽는다(다른 서버에 다시 배치됐으면 새 서버로 — SDK:IMPL-PUB-API LocalTrack.server).
   * 비트가 막는 것은 다시 싣지 않고 권한 회수와 같이 끝낸다(SDK:RULE-ROOM-PERMISSION-BITS 자동 발행을 멈춘다 · SDK:RULE-MOD-TEARDOWN 권한 회수 행).
   */
  reregister(): void {
    if (this.ended) return
    this.slot = null
    this.gate = false
    if (!this.allowedNow()) {
      this.enter('off', 'permission', [])
      // 기다리던 앱 발행이 있었으면 그 비트로 거절한다(앱이 명시로 부른 것 — SDK:RULE-ROOM-PERMISSION-BITS)
      this.settle(stateFault('STATE_NO_PERMISSION', { denied: [bitOf(this.kind, this.source)] }))
      this.finish('revoked', this.owner !== 'app' ? 'all' : 'none')
      return
    }
    const room = this.roomId === null ? null : this.media.pubRoom(this.roomId)
    if (room && room.sfuId !== this.sfuId) this.rebind(room)
    this.enter('reregister', 'rebuild', [])
  }

  /** 개체 신원(서버 · 방)을 그 발행 방으로 — 옛 서버의 트랜시버는 놓는다 · 새 서버의 발행은 새 track_id(SDK:RULE-MOD-BINDING-VALUES) */
  private rebind(room: PubRoom): void {
    if (room.sfuId !== this.sfuId) { this.releaseSlot(); this.gate = false; this.trackId = null }
    this.sfuId = room.sfuId
    this.roomId = room.id
    this.st = { ...this.st, sfu: this.media.ids.id(`sfu:${room.sfuId ?? ''}`), room: this.media.ids.id(`room:${room.id}`) }
  }

  /** 발언 방이 섰다 — 같은 서버 안에서 옮긴 전이중은 서버가 새 방의 것으로 옮겼다(연:RULE-AFF-SWITCH-TRACKS) · 지목할 방을 그 방으로 맞춘다(연:RULE-PUB-REMOVE-FORM) */
  route(room: PubRoom): void {
    if (this.ended || this.st.half || this.st.mv || room.sfuId !== this.sfuId || this.roomId === room.id) return
    this.rebind(room)
  }

  // ── 앱 조작 ──────────────────────────────────────────────────────────

  /** 발행 — 입구 on · 기준 방은 부르는 쪽이 고른다(enable* · publish = 발언 방 · ptt.enable = 그 방) · resolve 때 owner 가 sdk(external 은 그대로) */
  publish(roomId: string, duplex: 'full' | 'half'): Promise<void> {
    return this.locked(async () => {
      if (this.ended) throw closedFault()
      const room = this.media.pubRoom(roomId)
      if (!room) throw this.media.notJoined(roomId)
      if (!bitIn(room, this.kind, this.source)) throw stateFault('STATE_NO_PERMISSION', { denied: [bitOf(this.kind, this.source)] })
      // 앞 발행을 거두는 중이면 켤 수 없다
      if (this.st.ps === 'STAGED' && !this.st.want) throw stateFault('STATE_NOT_PUBLISHED')
      // 다시 올리는 중이면 그 끝을 함께 기다린다
      if (this.st.ps === 'STAGED') return settled(this)
      if (this.st.ps !== 'IDLE') return
      // 개체 신원 — 이 트랙이 붙은 서버 · 방 · 반이중(위 모형의 자리 · SDK:RULE-MOD-BINDING-VALUES)
      this.sfuId = room.sfuId
      this.roomId = room.id
      this.st = { ...this.st, half: duplex === 'half', sfu: this.media.ids.id(`sfu:${room.sfuId ?? ''}`), room: this.media.ids.id(`room:${room.id}`) }
      this.media.register(this)
      if (this.kind === 'audio' && this.track.readyState === 'live') this.media.micOpened('publish')
      if (this.kind === 'audio' && this.owner !== 'external') this.applyCapture()
      const p = new Promise<void>((resolve, reject) => { this.waiter = { resolve, reject } })
      const gone = this.linkGone
      this.enter('on', 'app', [gone], gone ? closedFault('LINK_LOST') : null)
      this.applyEnabled()
      try { await p } catch (e) { this.applyEnabled(); throw e }
      if (this.owner === 'app') this.owner = 'sdk'
      this.syncOut('publish')
      if (duplex === 'half') this.armCold()
    })
  }

  private applyCapture(): void {
    const c = this.opts.capture
    if (c) void this.track.applyConstraints?.({ ...c } as MediaTrackConstraints).catch(() => undefined)
  }

  /** 끔 — 반이중이 허가 중이면 먼저 놓고 · 입구 off(게이트 닫기 → remove) → sender 에서 뗀다 → Source 정지(SDK:RULE-MOD-TEARDOWN track.stop · 트랜시버는 그대로) */
  stop(reason: EndReason = 'stopped'): Promise<void> {
    return this.locked(async () => {
      if (this.ended) return
      if (this.duplex === 'half') for (const f of this.media.floorsOn(this.sfuId)) if (f.st.cs === 'PERM') await f.release()
      if (this.st.ps !== 'IDLE') this.enter('off', 'app', [])
      const sender = this.sender
      if (sender) { try { await sender.replaceTrack(null) } catch { /* 닫혔다 */ } }
      this.gate = false
      this.releaseSlot()
      this.finish(reason, 'all')
    })
  }

  /** 끝난 까닭 그대로의 오류(SDK:IMPL-ERR-TYPE) */
  private endFault(reason: EndReason): Fault {
    if (reason === 'no_speaking_room') return stateFault('STATE_NO_SPEAKING_ROOM')
    if (reason === 'link_lost') return closedFault('LINK_LOST')
    return closedFault()
  }

  /** 멈출 소스 — all = 지금 소스와 보관한 장치 트랙 · own = SDK 가 연 장치만(앱이 넣은 external 은 두고 그동안 보관한 장치 트랙은 놓는다) · none = 두기 */
  private finish(reason: EndReason, stop: 'all' | 'own' | 'none'): void {
    if (this.ended) return
    this.ended = true
    // 끝난 트랙에 걸린 발행 · duplex 전환을 남기지 않는다(SDK:IMPL-ERR-TYPE 끝난 핸들 = closed)
    const f = this.endFault(reason)
    this.settle(f)
    // 전환을 기다리던 호출은 끝난 핸들의 것이다 — 발행 실패의 이름(갈 방 없음)을 쓰지 않는다
    this.settleDuplex(f.category === 'closed' ? f : closedFault())
    this.coldTimer.stop()
    this.retell.stop()
    if (stop === 'all' || (stop === 'own' && this.owner !== 'external')) this.track.stop()
    if (stop !== 'none') this.deviceTrack?.stop()
    // 멈춤이 닫은 앱의 트랙은 열어서 돌려준다
    if (this.blockOf(false, null) === null && this.shut.delete(this.track)) this.track.enabled = true
    this.media.unregister(this)
    this.events.emit('ended', { reason })
    for (const f of this.media.floorsOn(this.sfuId)) f.surface()
  }

  // ── 트랙 설정(연:PUB.op.TRACK_SET) — 끝난 트랙(닫힌 핸들)의 조작은 closed · CLOSED(SDK:IMPL-ERR-TYPE) ──

  /**
   * mute — 손잡이는 track.enabled · 반이중은 mute 가 없다(wire 전에 거절) · 발행 전이면 로컬만.
   * 음소거는 단말에서 곧바로 끊고 그다음 알린다 — 변경 락도 응답도 기다리지 않는다(연:RULE-PUB-HELD). 누를 때 반이중이면 줄을 서서 그때의 duplex 로 판정한다.
   * SDK 가 연 카메라는 음소거에 캡처를 멈추고(장치를 놓는다) 풀 때 같은 장치를 다시 잡아 같은 송신기에 얹는다(SDK:RULE-SRC-CAMERA-MUTE).
   */
  setMuted(m: boolean): Promise<void> {
    if (m && !this.ended && this.duplex === 'full') { this.muteNow(); return Promise.resolve() }
    return this.locked(async () => {
      if (this.ended) throw closedFault()
      if (this.duplex === 'half') throw stateFault('STATE_HALF_DUPLEX_NO_MUTE')
      if (m) this.muteNow(); else await this.unmute()
    })
  }

  private muteNow(): void {
    this.mutes++
    this.muted = true
    this.unmuting?.stop()
    this.syncOut('app')
  }

  /** 풀기 — 응답 뒤에 연다 · 다시 잡기가 실패하면 요청 없이 음소거로 남고 · 요청이 실패하면 잡은 트랙을 멈춘다 · 뺏긴 장치도 여기서 다시 연다(SDK:RULE-SRC-SEIZED) */
  private async unmute(): Promise<void> {
    const n = this.mutes
    const wish = (): void => { this.muted = false; this.syncOut('app') }
    // 이미 내보내지 않는 동안 — 앱의 뜻만 바꾼다(서버에는 이미 음소거다 · 되돌릴 때 다시 본다)
    if (this.hold !== null) return wish()
    let fresh: MediaStreamTrack | null = null
    if (this.needsDevice) {
      try { fresh = await this.openDevice() } catch (e) { if (n !== this.mutes) return; throw e }
      // 여는 사이 다시 음소거했거나 멈췄다 — 늦게 열린 장치를 놓고 풀기를 보내지 않는다
      if (n !== this.mutes || this.hold !== null) { fresh.stop(); if (n === this.mutes) wish(); return }
    }
    this.unmuting = fresh
    try { await this.tellOpen(n) } catch (e) { fresh?.stop(); throw e } finally { this.unmuting = null }
    // 기다리는 사이 다시 음소거했다 — 늦은 응답이 열지 않는다(다시 알리기는 그 음소거가 했다)
    if (n !== this.mutes) { fresh?.stop(); return }
    this.muted = false
    if (fresh) await this.adopt(fresh, 'mute')
    this.syncOut('app')
  }

  /** 음소거가 캡처를 멈추는 트랙 — SDK 가 연 카메라만(앱이 준 트랙 · 마이크 · 화면은 enabled 만 — SDK:RULE-SRC-CAMERA-MUTE 대상 밖) */
  private get releasesOnMute(): boolean { return this.kind === 'video' && this.source === 'camera' && this.owner === 'sdk' }

  /** 카메라 놓기 — 다시 내보낼 때 명시 선택이 없으면 지금 장치를 먼저 잡는다 */
  private release(cause: string): void {
    this.resumeDevice = this.track.getSettings?.().deviceId
    this.power = 'released'
    this.track.stop()
    this.media.book.record('PUB', this.key, this.st.ps, this.st.ps, 'SDK.camera_off', cause)
  }

  /** 다시 연 장치 트랙을 source 로 — enabled 는 판정대로 · 게이트가 열려 있을 때만 sender 에 얹는다(같은 송신기 · 같은 SSRC) · 옛 트랙은 그 뒤에 멈춘다 */
  private async adopt(t: MediaStreamTrack, cause: string): Promise<void> {
    // 여는 동안 트랙이 끝났다(세션 끝 · 포기) — 장치를 남기지 않는다
    if (this.ended) { t.stop(); return }
    const old = this.track
    this.track = t
    this.power = 'live'
    this.resumeDevice = undefined
    this.watchTrack(t)
    if (this.kind === 'video') this.media.book.record('PUB', this.key, this.st.ps, this.st.ps, 'SDK.camera_on', cause)
    // 뺏김이 풀리면 판정이 열린다 — 새 트랙이 이미 source 라 옛 트랙이 나가는 틈은 없다
    this.applyEnabled()
    this.setCapture('active', cause)
    const sender = this.sender
    if (sender && this.gate) await sender.replaceTrack(t)
    old.stop()
  }

  /** duplex 전환 — 입구 setDuplex(TRACK_SET{duplex}) · 응답 뒤에만 바꾼다 · 재발행 · 재협상 없음(SDK:RULE-PUB-DUPLEX-SWITCH · 위 PUB.C.any.set_duplex) */
  setDuplex(d: 'full' | 'half'): Promise<void> {
    return this.locked(async () => {
      if (this.ended) throw closedFault()
      if (d === this.duplex) return
      const base = this.media.aff.speakingRoom
      if (!base) throw stateFault('STATE_NO_SPEAKING_ROOM')
      if (!this.trackId || !this.link) throw stateFault('STATE_NOT_PUBLISHED')
      const p = new Promise<void>((resolve, reject) => { this.duplexWaiter = { resolve, reject } })
      this.duplexBase = base
      if (!this.enter('setDuplex', 'app', [d])) { this.settleDuplex(null); throw stateFault('STATE_NOT_PUBLISHED') }
      await p
    })
  }

  setEncoding(e: VideoEncoding & AudioEncoding): Promise<void> {
    return this.locked(async () => {
      if (this.ended) throw closedFault()
      if (e.codec !== undefined) throw stateFault('STATE_CODEC_FIXED')
      this.opts = { ...this.opts, encoding: { ...(this.opts.encoding ?? {}), ...e } }
      await this.encodeNow()
    })
  }

  private async encodeNow(): Promise<void> {
    const sender = this.sender
    if (sender) await this.applyEncoding(sender)
  }

  // ── Source — 장치 트랙 · 소유권 · 교체 ───────────────────────────────

  /** 소스 교체 — Encoder.source 갱신 · 게이트가 열려 있을 때만 sender 에 얹는다(SSRC · 발행 · 발언권 보존) */
  replaceSource(t: MediaStreamTrack | null): Promise<void> {
    return this.locked(async () => {
      if (this.ended) throw closedFault()
      let failed: { e: unknown } | null = null
      if (t) {
        if (this.owner === 'sdk' && !this.deviceTrack) this.deviceTrack = this.track
        this.track = t
        this.owner = 'external'
        // 앱이 준 소스는 뺏김의 대상이 아니다(SDK:RULE-SRC-SEIZED 대상)
        this.setCapture('active', 'source')
      } else {
        if (!this.deviceTrack) return
        this.track = this.deviceTrack
        this.deviceTrack = null
        this.owner = 'sdk'
        // 맡겨 둔 사이 앱이 장치를 다시 골랐다 — 그것을 잡아 얹는다 · 못 잡으면 보관하던 장치로 돌아가고 그 까닭으로 거절한다
        if (this.openedFor !== this.choice) await this.swap(() => this.wanted).catch((e: unknown) => { failed = { e } })
        // 맡겨 둔 사이 장치를 뺏겼다
        if (this.power === 'live' && (this.track.readyState === 'ended' || this.track.muted === true)) this.seized('source')
        // 놓은 카메라인데 그 사이 막음이 풀렸다 — 같은 장치를 다시 잡는다(SDK:RULE-SRC-CAMERA-MUTE)
        this.applyEnabled()
        if (this.released && this.blocked === null) { await this.adopt(await this.openDevice(), 'source'); this.syncOut('source'); return }
      }
      this.syncOut('source')
      const sender = this.sender
      if (sender && this.gate) await sender.replaceTrack(this.track)
      if (failed) throw (failed as { e: unknown }).e
    })
  }

  /** 앱이 장치를 다시 골랐다(choice 는 부른 쪽이 적었다) — 그것으로 다시 연다 · 앱 소스를 내보내는 동안은 적어 둔 채 돌아올 때(replaceSource) 연다 */
  reselect(): Promise<void> { return this.locked(() => this.swap(() => this.wanted)) }

  /** 장치 바뀜을 따라간다(자동) — to = 그 장치 · null = 자동 · 앱이 고른 것(choice)은 건드리지 않는다 · 방향은 앱이 정한 것으로 */
  follow(to: string | null): Promise<void> {
    const { deviceId: _d, ...facing } = this.choice
    return this.locked(() => this.swap(() => this.pickOf(facing, to ?? undefined)))
  }

  /** 장치 전환 — sdk 소유만 · replaceTrack 이라 SSRC 보존 · 캡처를 멈춘 동안(cold · 놓은 카메라 · 뺏김)은 지금 열지 않는다(다음 데우기 · 풀기가 고른 것으로 잡는다) */
  private async swap(pick: () => Choice): Promise<void> {
    if (this.owner !== 'sdk' || this.ended) return
    if (this.power === 'released') this.resumeDevice = undefined
    if (!switchNow(this.power) || this.capture !== 'active') { this.media.book.record('PUB', this.key, this.st.ps, this.st.ps, 'SDK.device_store', this.capture !== 'active' ? this.capture : this.power); return }
    // 음소거 중에 앱 소스를 걷은 카메라 — 곧 놓는다
    if (this.releasesOnMute && this.blocked !== null) return
    const next = await this.acquireAgain(pick())
    // 여는 사이 끝났거나 음소거 · 멈춤이 카메라를 놓았다 — 늦게 열린 장치를 쥐지 않는다(고른 값은 다시 열 때 쓴다)
    if (this.ended || (this.power as Power) === 'released') { next.stop(); this.resumeDevice = undefined; return }
    const old = this.track
    this.track = next
    this.watchTrack(next)
    this.applyEnabled()
    const sender = this.sender
    if (sender && this.gate) await sender.replaceTrack(next)
    old.stop()
    this.syncOut('device')
  }

  private async acquireAgain(pick: Choice): Promise<MediaStreamTrack> {
    const { choice } = this
    const open = (): Promise<MediaStreamTrack> => capture({ kind: this.kind, screen: this.source === 'screen', deviceId: pick.deviceId, constraints: this.media.constraintsFor(this.kind, this.source, this.profile, this.opts, pick), timeoutMs: this.opts.timeoutMs ?? this.media.cfg.deviceAcquireTimeoutMs })
    const t = this.kind === 'video' && this.source === 'camera' ? await this.media.openCamera(open) : await open()
    if (this.kind === 'audio') this.media.micOpened('regrab')
    this.openedFor = choice
    return t
  }

  // ── 쥔 마이크 다시 잡기(SDK:RULE-SRC-MIC-REGRAB) — sdk 소유 반이중 마이크 · 캡처가 살아 있을 때 ─────────

  /** 대기 중 쥔 마이크 — 산 채 소리를 잃을 수 있는 트랙 */
  get holdsMic(): boolean { return this.kind === 'audio' && this.source === 'microphone' && this.owner === 'sdk' && this.duplex === 'half' && this.power === 'live' && this.capture === 'active' && !this.ended }

  /** 쥔 트랙이 먹통이다 — 산 채 muted */
  private get stale(): boolean { return this.holdsMic && this.track.muted === true && this.track.readyState === 'live' }

  /**
   * 다시 잡기 — 명시 선택 · 지금 트랙의 장치 순(사용자가 고른 마이크를 지킨다) · 새 트랙을 잡은 뒤 옛 트랙을 멈춘다 ·
   * 게이트가 열려 있을 때만 sender 에 얹는다(송신기 · SSRC · 발행 · 발언권 그대로) · 실패하면 옛 트랙 그대로(로그) · 이미 진행 중이면 그것
   */
  regrab(why: 'camera' | 'muted'): Promise<void> {
    if (this.regrabbing) return this.regrabbing
    if (!this.holdsMic) return Promise.resolve()
    const run = this.locked(async () => {
      if (!this.holdsMic) return
      const old = this.track
      const next = await this.acquireAgain(this.wanted)
      if (!this.holdsMic || this.track !== old) { next.stop(); return }
      this.track = next
      this.watchTrack(next)
      this.applyEnabled()
      this.media.book.record('PUB', this.key, this.st.ps, this.st.ps, 'SDK.mic_regrab', why)
      const sender = this.sender
      if (sender && this.gate) await sender.replaceTrack(next)
      old.stop()
    }).catch((e: unknown) => this.media.log.warn('쥔 마이크 다시 잡기 실패 — 옛 트랙 그대로', { why, err: String(e) }))
      .finally(() => { if (this.regrabbing === run) this.regrabbing = null })
    this.regrabbing = run
    return run
  }

  // ── 마이크 전원(SDK:RULE-FLR-MIC-POWER) — sdk 소유 반이중 마이크만 ─────────

  private armCold(): void {
    if (this.duplex !== 'half' || this.kind !== 'audio' || this.owner !== 'sdk' || this.ended) return
    const keep = this.media.keepWarmMs
    this.coldWhy = keep === null ? 'idle' : 'keep_warm'
    this.startCold(keep ?? this.media.coldAfter)
  }

  /** 시계 값이 바뀌었다(ptt.keepWarm) — 새 값으로 다시 건다 */
  rearm(): void { this.armCold() }

  /** Infinity(setTimeout 상한을 넘는 값)는 시계를 걸지 않는다 — 걸면 setTimeout 이 곧바로 쏜다 */
  private startCold(ms: number): void {
    if (!(ms <= TIMER_MAX_MS)) { this.coldTimer.stop(); return }
    this.coldTimer.start(ms, () => this.goCold())
  }

  private goCold(): void {
    if (this.st.ps === 'SENDING' || this.owner !== 'sdk' || this.ended || this.cold) return
    // 누름 응답 · 줄 서기 중 · 그 서버에 화자가 있으면 곧 말한다 — 반납하면 허가 순간 재획득 360~640ms 로 첫 음절이 잘린다(SDK:RULE-FLR-MIC-POWER) · 여기서 다시 걸지 않는다: 시계는 발언권이 no_permission 으로 돌아올 때 floorIdle · 화자가 모두 없어질 때 floorSpeaker(false) 가 새로 켠다
    if (this.media.floorsOn(this.sfuId).some((f) => f.wantsFloor || f.speaking)) return
    this.power = 'cold'
    this.track.stop()
    this.media.book.record('PUB', this.key, 'hot_standby', 'cold', 'SDK.cold', this.coldWhy)
    for (const f of this.media.floorsOn(this.sfuId)) f.surface()
  }

  /** 데우기 — cold 면 저장 제약으로 다시 획득 · source 만 보관(게이트가 열려 있을 때만 sender) · 걸린 시간과 잡힌 장치를 남긴다(진단) ·
   *  산 트랙이면 진행 중인 다시 잡기를 기다리고 · 먹통(muted)이면 다시 잡는다(SDK:RULE-SRC-MIC-REGRAB — 그 밖에는 획득 0) */
  warm(why: 'press' | 'gate' | 'speaker' = 'press'): Promise<void> {
    // 뺏긴 마이크 — 누를 때마다 다시 열어 본다(누름이 곧 켜기 지시다 · 못 열면 그 누름이 device 로 끝난다 · SDK:RULE-SRC-SEIZED)
    if (!this.cold && this.capture !== 'active') return this.reopen(why)
    if (!this.cold) return this.regrabbing ?? (this.stale ? this.regrab('muted') : Promise.resolve())
    // 데우는 중에 또 데우라는 걸음(누름 · 다른 방 화자 · 게이트)은 진행 중인 데우기 하나를 같이 기다린다 — 장치를 두 번 잡지 않는다(SDK:RULE-FLR-MIC-POWER 멱등)
    if (this.warming) return this.warming
    const t0 = wall()
    const run = this.openDevice().then((t) => {
      // 데우는 동안 트랙이 끝났다 — 잡은 마이크를 곧바로 놓는다
      if (this.ended) { t.stop(); return }
      this.track = t
      this.power = 'live'
      this.watchTrack(t)
      this.applyEnabled()
      this.setCapture('active', why)
      const set = typeof t.getSettings === 'function' ? t.getSettings() : {}
      this.lastWarm = { at: wall(), ms: wall() - t0, label: t.label, deviceId: set.deviceId ?? null }
      this.media.book.record('PUB', this.key, 'cold', this.gate ? 'hot' : 'hot_standby', 'SDK.warm', why)
      const sender = this.sender
      if (sender && this.gate) void sender.replaceTrack(t)
      this.armCold()
    }).finally(() => { if (this.warming === run) this.warming = null })
    this.warming = run
    return run
  }

  /** 무음 감지 — 그 창 동안 media-source totalAudioEnergy 가 늘지 않았다(SDK:IMPL-PUB-API silence) · 앱 · 외부 소유는 대상 아님 */
  private checkSilence(): void {
    if (this.kind !== 'audio' || this.silenceChecked || this.owner === 'external') return
    const sender = this.sender
    if (!sender) return
    this.silenceChecked = true
    void (async () => {
      const a = Probe.audioEnergy(await sender.getStats())
      await sleep(this.media.cfg.silenceWindowMs)
      const b = Probe.audioEnergy(await sender.getStats())
      if (a !== null && b !== null && b <= a && !this.ended) this.events.emit('silence')
    })()
  }

  /** 통보 없이 로컬만 내린다 — 세션 끝 · 백오프 소진 · 기다리던 발행 · duplex 전환은 closed 로 reject(SDK:IMPL-PUB-API 효과 표 app.publish_failed) */
  dispose(stopSource: boolean): void {
    this.gate = false
    this.slot = null
    this.settle(closedFault())
    this.settleDuplex(closedFault())
    if (stopSource) this.finish('stopped', 'own')
    else { this.st = PUB.initial(); this.coldTimer.stop(); this.retell.stop(); this.media.unregister(this); this.applyEnabled() }
  }

  getStats(): Promise<RTCStatsReport> {
    const s = this.sender
    return s ? s.getStats() : Promise.resolve(new Map() as unknown as RTCStatsReport)
  }
}

/** 발행 중(STAGED)인 트랙의 끝 — published 에 resolve · publishFailed 에 reject · 끝나 버리면 closed */
export function settled(t: LocalCore): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const offs: Array<() => void> = []
    const done = (f?: Fault): void => { for (const off of offs) off(); if (f) reject(f); else resolve() }
    offs.push(t.events.once('published', () => done()))
    offs.push(t.events.once('publishFailed', (f) => done(f)))
    offs.push(t.events.once('ended', () => done(closedFault('CLOSED'))))
  })
}
