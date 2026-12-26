// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-TRK-RECEIVE RemoteTrack · attach · adaptiveStream · room.audio · SDK:RULE-TRK-RECV-PAUSE · SDK:RULE-API-SUSPEND 재생 · 연:RULE-SUB-LAYER-PROC · SDK:IMPL-SRC-BLOCKS Playback · SDK:IMPL-DIAG-PROBE · SDK:RULE-MOD-TEST-SEAM · SDK:RULE-MOD-AREA-MIRROR domain/trk · model: claude-opus-5-5
import type { TrackEntry, MlineEntry } from '../../internal/wire/ws.js'
import { Emitter } from '../../platform/emitter.js'
import { documentTarget, pixelRatio, intersectionObserver, resizeObserver } from '../../platform/env.js'
import { setPlayoutDelay, streamOf } from '../../platform/webrtc.js'
import { Timer, nextTick, wall } from '../../platform/clock.js'
import { bugFault } from '../../platform/fault.js'
import type { RoomCore } from '../room/core.js'
import type { RoomTracks } from './tracks.js'
import type { LayerTarget } from './sub.js'
import { DEFAULTS } from '../gen/sdk_defaults.js'
import { renderSummary, type Paint } from '../../internal/probe.js'

/** 받는 트랙의 정체만 — trackUnreachable 의 페이로드(핸들이 아니다) */
export interface RemoteInfo {
  readonly id: string
  readonly type: 'individual' | 'slot'
  readonly kind: 'audio' | 'video'
  readonly userId?: string
  readonly scalability?: string
  /** 받을 수 없는 까닭 — 배정표에 줄이 없다 · 이 연결이 그 코덱을 받지 못한다(SDK:IMPL-TRK-RECEIVE trackUnreachable) */
  readonly reason: UnreachableReason
}

export type UnreachableReason = 'unassigned' | 'codec'

/**
 * 이 연결이 받지 못하는 영상 코덱인가 — 순수 함수(SDK:IMPL-TRK-RECEIVE reason codec · 202612/20261214b D9).
 * listed = 배정표 codecs.video 이름(1pc 는 번호표 ∩ 지원 코덱 표 — 없는 코덱의 트랙엔 줄이 없다) · refused = 구독 answer 가 뺀 것(2pc).
 * 판정할 재료가 아직 없으면(표 전 — listed null · answer 전 — refused null) 거르지 않는다 · 표의 영상 목록이 비었으면 영상 코덱을 하나도 받지 못한다.
 */
export function codecBlocked(codec: string | undefined, listed: readonly string[] | null, refused: ReadonlySet<string> | null): boolean {
  if (!codec) return false
  const n = codec.toLowerCase()
  if (listed !== null && !listed.some((c) => c.toLowerCase() === n)) return true
  return refused?.has(n) ?? false
}

export interface RemoteEvents extends Record<string, unknown[]> {
  ended: []
  active: [{ active: boolean; mediaStreamTrack: MediaStreamTrack | null }]
  muted: [boolean]
  receiving: []
}

export interface LayerAsk { spatial?: number; temporal?: number; paused?: boolean; priority?: number }

/** 마지막 레이어 요청을 낸 주체 · 까닭 — 진단(SDK:IMPL-DIAG-PROBE sub_tracks ask) */
export type AskWhy = 'shown' | 'hidden' | 'size' | 'document' | 'no_element'
export interface LayerAskBy { readonly by: 'app' | 'adaptive'; readonly why?: AskWhy; readonly at: number }

/** adaptiveStream 의 까닭 — 붙인 요소 없음 · 문서 숨김 · 보이는 요소 없음 · 작은 타일 · 보임(순수 함수) */
export function adaptWhy(o: { elements: number; docHidden: boolean; anyVisible: boolean; spatial?: number; top?: number }): AskWhy {
  if (o.elements === 0) return 'no_element'
  if (o.docHidden) return 'document'
  if (!o.anyVisible) return 'hidden'
  if (o.spatial !== undefined && o.top !== undefined && o.spatial < o.top) return 'size'
  return 'shown'
}

/** adaptiveStream — 보이는 트랙 200 · 안 보이는 트랙 1(SDK:IMPL-TRK-RECEIVE) */
const PRIO_VISIBLE = 200
/** 재생 요소의 멈칫 사건 — 그대로 전이로(SDK:IMPL-DIAG-PROBE SDK.playout) · pause · playing · error 는 따로 */
const PLAYOUT_EVENTS = ['waiting', 'stalled', 'suspend', 'emptied'] as const
const PRIO_HIDDEN = 1
/** 타일 크기 → 공간 단 — 엘리먼트(짧은 변 쪽 물리 픽셀 × 허용)를 덮는 가장 작은 단 · 문턱을 넘으면 최고 단(정책:sdk.adaptiveStream — 선례 LiveKit GetQualityForDimension) */
export function tileLayer(phys: number, top: number): number {
  const { tolerance, shortSides } = DEFAULTS.adaptiveStream
  const want = phys * tolerance
  const i = shortSides.findIndex((s) => want <= s)
  return Math.min(i < 0 ? top : i, top)
}

/** 견줄 엘리먼트 길이 — 가로 영상은 높이 · 세로 영상은 폭(층의 짧은 변과 같은 축 · 선례 LiveKit GetQualityForDimension) · 영상 크기를 아직 모르면 가로로 본다 */
export function shortSide(box: { width: number; height: number }, el?: { videoWidth?: number; videoHeight?: number }): number {
  return (el?.videoHeight ?? 0) > (el?.videoWidth ?? 0) ? box.width : box.height
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.floor(v)))

/** 받을 레이어 상한 — scalability(L{공간}T{시간}) 밖의 값은 보내지 않는다 · 없으면 레이어 칸은 싣지 않는다 · priority 1~255(연:RULE-SUB-LAYER-PROC) */
export function layerTarget(trackId: string, scalability: string | undefined, v: LayerAsk): LayerTarget {
  const m = /^L(\d+)T(\d+)/.exec(scalability ?? '')
  const o: { track_id: string; spatial?: number; temporal?: number; paused?: boolean; priority?: number } = { track_id: trackId }
  if (m && v.spatial !== undefined) o.spatial = clamp(v.spatial, 0, Number(m[1]) - 1)
  if (m && v.temporal !== undefined) o.temporal = clamp(v.temporal, 0, Number(m[2]) - 1)
  if (v.paused !== undefined) o.paused = v.paused
  if (v.priority !== undefined) o.priority = clamp(v.priority, 1, 255)
  return o
}

/** 줄이 빠진 까닭 — 쉬는 트랙(발행자) · 내가 받기를 멈춘 트랙 · 밀림(SDK:RULE-TRK-RECV-PAUSE · 연:RULE-SUB-NO-ASSIGN-NO-SDP 줄이 없는 원인) */
export type RowGone = 'resting' | 'paused' | 'pushed'

/** 줄 없음 판정 — 핸들을 끝내는 것은 밀림뿐이다 · paused = 앱이 쥔 핸들(알린 트랙)에 내가 마지막으로 낸 레이어 요청의 paused */
export function rowGone(o: { active: boolean; paused: boolean }): RowGone {
  if (!o.active) return 'resting'
  return o.paused ? 'paused' : 'pushed'
}

/** 줄 없는 표 하나에 핸들이 할 일 — 그대로 · 멈춤으로 뗀다 · 밀림으로 끝낸다(trackUnreachable 포함) · 밀림을 알리기만(쥔 핸들이 없다) */
export type RowGoneStep = 'keep' | 'detach' | 'end' | 'unreachable'

/**
 * 줄 없음 전이 — was = 지난 까닭(줄이 있었으면 null) · lost = 이 표에서 줄을 잃었다.
 * 쥔 핸들이 살아 있는 줄 없음(줄을 잃었다 · 내 멈춤으로 줄 없이 남았다)이 밀림이 되면 핸들을 끝낸다 —
 * 멈춤을 푼 뒤 줄 없는 표가 와도 밀림이다(SDK:RULE-TRK-RECV-PAUSE 「다시 받기 뒤 줄 없는 표」)
 */
export function rowGoneStep(was: RowGone | null, why: RowGone, lost: boolean): RowGoneStep {
  if (why === 'paused') return lost ? 'detach' : 'keep'
  if (why !== 'pushed' || was === 'pushed') return 'keep'
  return lost || was === 'paused' ? 'end' : 'unreachable'
}

/** 받는 트랙 하나 — 트랙 층 항목 + 배정표 줄 + 수신 트랜시버 · 방(트랙 목록)이 소유한다 */
export class RemoteCore {
  readonly events = new Emitter<RemoteEvents>()
  entry: TrackEntry
  row: MlineEntry | null = null
  receiver: RTCRtpReceiver | null = null
  receiving = false
  volume = 1
  ended = false
  private announced = false
  /** 이 연결이 이 트랙의 코덱을 받지 못한다고 알렸다 — 까닭이 남은 동안 한 번만 · 받게 되면 거둔다(SDK:IMPL-TRK-RECEIVE reason codec) */
  codecOut = false
  /** 줄이 없는 까닭 — 줄이 있으면 null(SDK:RULE-TRK-RECV-PAUSE) */
  private gone: RowGone | null = null
  /** 복귀했는데 장착할 트랙이 아직 없다 — 줄이 오면(bind) active 를 낸다 */
  private owed = false
  private watched: MediaStreamTrack | null = null
  private audioEl: HTMLAudioElement | null = null
  private readonly attached = new Set<HTMLMediaElement>()
  private io: IntersectionObserver | null = null
  private ro: ResizeObserver | null = null
  private readonly seenAt = new Map<HTMLMediaElement, { visible: boolean; width: number; height: number }>()
  /** 붙인 요소마다 그려진 프레임(requestVideoFrameCallback — 최근 60초 · 진단) */
  private readonly paints = new Map<HTMLMediaElement, Paint[]>()
  private readonly settle: Timer
  private lastLayer = ''
  /** 마지막 레이어 요청의 주체 · 까닭(진단) */
  lastAsk: LayerAskBy | null = null
  private docWatched = false
  private readonly docSeen = (): void => this.adapt()

  constructor(readonly trk: RoomTracks, entry: TrackEntry) {
    this.entry = entry
    this.settle = new Timer(trk.cfg.wakeDetectMs)
  }

  get room(): RoomCore { return this.trk.room }
  get id(): string { return this.entry.track_id }
  get kind(): 'audio' | 'video' { return this.entry.kind }
  /** 트랙 층 type 그대로 — track_id 를 파싱하지 않고 userId 로 추론하지 않는다 */
  get type(): 'individual' | 'slot' { return this.entry.type }
  get userId(): string | undefined { return this.entry.type === 'individual' ? this.entry.user_id : undefined }
  get active(): boolean { return this.entry.active !== false }
  get muted(): boolean | undefined { return this.entry.type === 'individual' ? this.entry.muted ?? false : undefined }
  get scalability(): string | undefined { return this.entry.scalability }
  get mediaStreamTrack(): MediaStreamTrack | null { return this.receiver?.track ?? null }
  /** room.tracks 에 드는가 — 장착 가능하거나 내가 받기를 멈춘 트랙(핸들 · 보기 관찰이 남는다) */
  get listed(): boolean { return !this.ended && (this.mediaStreamTrack !== null || this.gone === 'paused') }

  info(reason: UnreachableReason = 'unassigned'): RemoteInfo {
    const o: { id: string; type: 'individual' | 'slot'; kind: 'audio' | 'video'; userId?: string; scalability?: string; reason: UnreachableReason } = { id: this.id, type: this.type, kind: this.kind, reason }
    if (this.userId !== undefined) o.userId = this.userId
    if (this.scalability !== undefined) o.scalability = this.scalability
    return o
  }

  /** 같은 track_id 의 항목 교체 — 같은 핸들의 active(쉼은 바로 · 복귀는 장착할 트랙이 있을 때) */
  update(t: TrackEntry): void {
    const was = this.active
    this.entry = t
    if (was === this.active || !this.announced) return
    if (this.active && !this.mediaStreamTrack) { this.owed = true; return }
    this.owed = false
    this.events.emit('active', { active: this.active, mediaStreamTrack: this.mediaStreamTrack })
  }

  /** 트랙 상태 통지의 muted(효과 app.track_state) */
  setMuted(m: boolean): void {
    this.entry = { ...this.entry, muted: m }
    this.events.emit('muted', m)
  }

  /** 줄 · 수신 트랜시버를 잇는다 — 장착 가능한 순간에 track(SDK:IMPL-TRK-RECEIVE) · 밀려 줄이 없으면 trackUnreachable 한 번 */
  bind(row: MlineEntry | null, receiver: RTCRtpReceiver | null): void {
    if (this.ended) return
    if (this.kind === 'video' && this.codecHeld(row)) return
    const prev = this.mediaStreamTrack
    const lost = this.row !== null && !row
    this.row = row
    this.receiver = row ? receiver : null
    if (!row) {
      const why = rowGone({ active: this.active, paused: this.announced && this.trk.sub.lastAsked(this.id)?.paused === true })
      const was = this.gone
      const step = rowGoneStep(was, why, lost)
      this.gone = why
      if (why !== was) this.room.record('TRK', `${this.room.id}/${this.id}`, was ?? 'row', why, 'SDK.row_gone', `${lost ? 'lost' : 'none'}:${step}`)
      if (step === 'detach') this.pausedOut(prev)
      if (step === 'end' || step === 'unreachable') {
        // 밀림 — 쥔 핸들은 수명 끝 · 서버가 줄을 다시 주면 새 핸들로 온다 · 쉬는 트랙 · 내가 멈춘 트랙은 같은 핸들(SDK:RULE-TRK-RECV-PAUSE)
        if (step === 'end' && this.announced) this.end()
        this.room.unreachable(this.info())
      }
      return
    }
    this.gone = null
    const now = this.mediaStreamTrack
    if (!now) return
    if (this.announced && (prev !== now || this.owed)) {
      this.owed = false
      for (const el of this.attached) this.show(el)
      this.events.emit('active', { active: this.active, mediaStreamTrack: now })
    }
    this.watchReceiving(now)
    this.applyPlayback()
    if (!this.announced && !this.room.joinPending) {
      this.announced = true
      this.room.announce(this)
    }
  }

  /**
   * 이 연결이 받지 못하는 코덱이면 핸들을 내지 않고 까닭 codec 으로 한 번 알린다 · 이미 낸 핸들은 끝낸다 · 영상 줄의 answer 를 아직 못 봤으면(2pc 첫 협상 중) 핸들을 미룬다 —
   * ontrack 은 answer 앞에 나므로 미루지 않으면 풀지 못할 트랙에 track 이 먼저 난다(SDK:IMPL-TRK-RECEIVE reason codec · 202612/20261214b D9)
   */
  private codecHeld(row: MlineEntry | null): boolean {
    const peer = this.room.link?.peer
    if (!this.codecBlockedNow()) {
      if (this.codecOut) {
        this.codecOut = false
        this.room.record('TRK', `${this.room.id}/${this.id}`, 'codec', 'none', 'SDK.codec_refused', 'clear')
      }
      return !!peer && peer.mode === '2pc' && peer.refused === null && row !== null
    }
    if (this.codecOut) return true
    // 입장 응답을 반영하는 중이면 앱이 아직 방 리스너를 못 걸었다 — track 과 같이 입장 뒤 다시 맞출 때(nextTick syncRemotes) 낸다
    if (this.room.joinPending) return true
    this.codecOut = true
    this.room.record('TRK', `${this.room.id}/${this.id}`, this.announced ? 'announced' : 'none', 'codec', 'SDK.codec_refused', this.entry.codec ?? '')
    if (this.announced) this.end()
    this.room.unreachable(this.info('codec'))
    return true
  }

  /** 이 연결이 지금 이 트랙의 코덱을 받지 못하는가 — 표 코덱 목록 · answer 가 뺀 코덱으로(재료가 바뀌면 다시 잰다) */
  codecBlockedNow(): boolean {
    const link = this.room.link
    return this.kind === 'video' && codecBlocked(this.entry.codec, link?.table.videoCodecs ?? null, link?.peer?.refused ?? null)
  }

  /** 내가 받기를 멈춰 줄이 빠졌다 — 핸들 · 보기 관찰은 남기고 보기에서 옛 줄의 트랙을 뗀다(그 줄의 다음 주인이 비치지 않게 · SDK:RULE-TRK-RECV-PAUSE) */
  private pausedOut(prev: MediaStreamTrack | null): void {
    if (!prev) return
    for (const el of this.attached) if (el.srcObject) el.srcObject = null
    if (this.announced) this.events.emit('active', { active: this.active, mediaStreamTrack: null })
  }

  /** 보기에 지금 트랙을 얹는다 — 멈춘 동안은 비워 둔다(서버가 멈추지 않는 무전 슬롯이 그려지지 않게 · SDK:RULE-API-SUSPEND) */
  private show(el: HTMLMediaElement): void {
    const t = this.mediaStreamTrack
    if (this.room.hold !== null) { if (el.srcObject) el.srcObject = null } else if (t) el.srcObject = streamOf(t)
  }

  /** 멈춤이 바뀌었다 — 소리는 재생에서 · 영상은 보기에서 막고 연다 */
  holdChanged(): void {
    this.applyPlayback()
    for (const el of this.attached) this.show(el)
  }

  /** 첫 디코딩 프레임(로컬 관측 · wire 아님) — 수신 트랙 unmute */
  private watchReceiving(t: MediaStreamTrack): void {
    if (this.watched === t) return
    this.watched = t
    this.receiving = false
    const fire = (): void => {
      if (this.receiving || this.watched !== t || this.ended) return
      this.receiving = true
      this.events.emit('receiving')
      // 그 방 무전 슬롯 오디오가 닿았다 — 방을 지나 발언권 입구 rtpRx(SDK:IMPL-FLR-BUTTON 입구 표)
      if (this.kind === 'audio' && this.type === 'slot') this.room.voiceArrived()
    }
    if (!t.muted) void nextTick().then(fire)
    t.addEventListener('unmute', fire, { once: true })
  }

  /** 오디오는 SDK 가 재생한다 — 방 audio · 트랙 volume · 출력 장치(SDK:IMPL-TRK-RECEIVE room.audio) */
  applyPlayback(): void {
    if (this.kind !== 'audio') return
    const t = this.mediaStreamTrack
    const doc = documentTarget()
    if (!t || !doc || this.ended) return
    const playback = this.trk.playback
    if (!this.audioEl) {
      const el = doc.createElement('audio')
      el.autoplay = true
      el.setAttribute('data-oxlens-room', this.room.id)
      el.setAttribute('data-oxlens-track', this.id)
      // 재생 요소의 사건을 누가 했든 그 순간을 전이 기록으로(진단 — SDK:IMPL-DIAG-PROBE · 재생 단계 고장의 시각) · 재생 요청 거절은 사유 이름 그대로
      const key = `${this.room.id}/${this.id}`
      let st = 'new'
      const to = (next: string, cause: string): void => { if (this.ended) return; this.room.record('TRK', key, st, next, 'SDK.playout', cause); st = next }
      if (typeof el.addEventListener === 'function') {
        el.addEventListener('pause', () => to('paused', 'element'))
        el.addEventListener('playing', () => to('playing', 'element'))
        for (const ev of PLAYOUT_EVENTS) el.addEventListener(ev, () => to(ev, 'element'))
        el.addEventListener('error', () => to(`error:${el.error?.code ?? 0}`, 'element'))
      }
      this.audioEl = el
      playback.add(el, (name) => to(`rejected:${name}`, 'play'))
    }
    const el = this.audioEl
    const cur = el.srcObject as MediaStream | null
    if (!cur || cur.getAudioTracks()[0] !== t) el.srcObject = streamOf(t)
    const a = this.trk.audio
    el.muted = a.muted || this.room.hold !== null
    el.volume = Math.max(0, Math.min(1, a.volume * this.volume))
    playback.play(el)
  }

  setVolume(v: number): void { this.volume = Math.max(0, Math.min(1, v)); this.applyPlayback() }

  /** 받을 레이어 상한 — 범위는 scalability 로 자른다 · 입구 layer 는 구독이 넣는다 · 앱이 부르면 주체 app */
  setLayer(v: LayerAsk): Promise<void> {
    return this.askLayer(v, { by: 'app', at: wall() })
  }

  private askLayer(v: LayerAsk, by: LayerAskBy): Promise<void> {
    this.lastAsk = by
    return this.trk.sub.setLayer(layerTarget(this.id, this.scalability, v))
  }

  /** 진단 — 줄이 없는 까닭(줄이 있으면 null — SDK:RULE-TRK-RECV-PAUSE) */
  get rowGoneWhy(): RowGone | null { return this.row ? null : this.gone }

  /** 붙인 요소의 그려진 프레임을 적는다 — 요소가 붙어 있는 동안만 · `frameTap` 끔이거나 API 가 없으면 적지 않는다(SDK:IMPL-DIAG-PROBE render · SDK:RULE-DIAG-FRAMES 켬) */
  private watchPaint(el: HTMLMediaElement): void {
    const v = el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, m: { mediaTime: number; presentedFrames: number }) => void) => number }
    if (!this.trk.cfg.frameTap || typeof v.requestVideoFrameCallback !== 'function' || this.paints.has(el)) return
    const list: Paint[] = []
    this.paints.set(el, list)
    const step = (now: number, m: { mediaTime: number; presentedFrames: number }): void => {
      if (!this.attached.has(el) || this.ended) { this.paints.delete(el); return }
      const at = performance.timeOrigin + now
      list.push({ now: at, mediaTime: m.mediaTime, presented: m.presentedFrames })
      while (list.length && (list[0]?.now ?? 0) < at - 60_000) list.shift()
      v.requestVideoFrameCallback?.(step)
    }
    v.requestVideoFrameCallback(step)
  }

  /** 진단 — 붙인 요소 · 관찰된 보임 · 크기(adaptiveStream 이 관찰한 것만 · 모르면 칸을 뺀다) · 그려진 프레임(since 뒤) */
  view(since?: number): { elements: number; items: Record<string, unknown>[] } | null {
    if (this.kind !== 'video' || this.attached.size === 0) return null
    const items = [...this.attached].map((el) => {
      const o: Record<string, unknown> = { src: el.srcObject !== null, paused: el.paused }
      const seen = this.seenAt.get(el)
      if (seen) { o['visible'] = seen.visible; o['width'] = Math.round(seen.width); o['height'] = Math.round(seen.height) }
      const p = this.paints.get(el)
      if (p) o['render'] = renderSummary(since === undefined ? p : p.filter((x) => x.now >= since))
      return o
    })
    return { elements: this.attached.size, items }
  }

  /** 진단 — 그 트랙을 재생하는 SDK 재생 요소(음성만 · 없으면 null) */
  playout(): { paused: boolean; muted: boolean; volume: number; ready_state: number; current_time: number; sink_id?: string } | null {
    const el = this.audioEl
    if (!el) return null
    const o: { paused: boolean; muted: boolean; volume: number; ready_state: number; current_time: number; sink_id?: string } = { paused: el.paused, muted: el.muted, volume: el.volume, ready_state: el.readyState, current_time: el.currentTime }
    const sink = (el as HTMLAudioElement & { sinkId?: string }).sinkId
    if (typeof sink === 'string') o.sink_id = sink
    return o
  }

  setReceive(o: { playoutDelayMs: number | null }): boolean {
    if (!this.receiver) return false
    const ok = setPlayoutDelay(this.receiver, o.playoutDelayMs)
    if (!ok) this.trk.log.warn('수신 지연 손잡이가 없다 — 무시한다', { track: this.id })
    return ok
  }

  getStats(): Promise<RTCStatsReport> {
    return this.receiver ? this.receiver.getStats() : Promise.resolve(new Map() as unknown as RTCStatsReport)
  }

  /** 영상 장착 — adaptiveStream 이면 가시성 · 크기로 setLayer 를 대신 한다(audio 는 bug — SDK 가 재생한다) */
  attach(el: HTMLMediaElement): void {
    if (this.kind === 'audio') throw bugFault('ATTACH_AUDIO')
    this.show(el)
    el.autoplay = true
    ;(el as HTMLVideoElement).playsInline = true
    el.muted = true
    this.attached.add(el)
    this.watchPaint(el)
    if (this.trk.cfg.adaptiveStream) this.observe(el)
    void el.play?.().catch(() => undefined)
  }

  detach(el?: HTMLMediaElement): void {
    const list = el ? [el] : [...this.attached]
    for (const e of list) {
      this.attached.delete(e)
      this.seenAt.delete(e)
      this.paints.delete(e)
      this.io?.unobserve(e)
      this.ro?.unobserve(e)
      if (e.srcObject) e.srcObject = null
    }
    if (this.trk.cfg.adaptiveStream) this.adapt()
  }

  /** 가시성은 IntersectionObserver · 문서 visibilitychange, 크기는 ResizeObserver(SDK:IMPL-TRK-RECEIVE attach) */
  private observe(el: HTMLMediaElement): void {
    if (!this.io) this.io = intersectionObserver((es) => { for (const e of es) this.seen(e.target as HTMLMediaElement, { visible: e.isIntersecting }) })
    if (!this.ro) this.ro = resizeObserver((es) => { for (const e of es) this.seen(e.target as HTMLMediaElement, { width: e.contentRect.width, height: e.contentRect.height }) })
    this.io?.observe(el)
    this.ro?.observe(el)
    const doc = documentTarget()
    if (doc && !this.docWatched) { this.docWatched = true; doc.addEventListener('visibilitychange', this.docSeen) }
    this.seenAt.set(el, { visible: true, width: el.clientWidth || 640, height: el.clientHeight || 360 })
    this.adapt()
  }

  private seen(el: HTMLMediaElement, v: { visible?: boolean; width?: number; height?: number }): void {
    const cur = this.seenAt.get(el) ?? { visible: true, width: 640, height: 360 }
    this.seenAt.set(el, { visible: v.visible ?? cur.visible, width: v.width ?? cur.width, height: v.height ?? cur.height })
    this.adapt()
  }

  /** 바뀜은 adaptiveStreamSettleMs 동안 묶어 setLayer 를 한 번 낸다 · 같은 값은 다시 내지 않는다 */
  private adapt(): void {
    this.settle.start(this.trk.cfg.adaptiveStreamSettleMs, () => {
      if (this.ended) return
      const doc = documentTarget()
      const hiddenDoc = doc ? doc.visibilityState === 'hidden' : false
      let any = false
      let need = 0
      for (const [el, v] of this.seenAt) if (v.visible) { any = true; need = Math.max(need, shortSide(v, el as HTMLVideoElement)) }
      const shown = any && !hiddenDoc
      const L = /^L(\d+)/.exec(this.scalability ?? '')
      const v: LayerAsk = { paused: !shown, priority: shown ? PRIO_VISIBLE : PRIO_HIDDEN }
      if (L) v.spatial = tileLayer(need * pixelRatio(), Number(L[1]) - 1)
      const key = JSON.stringify(v)
      if (key === this.lastLayer) return
      const was = this.lastAsk?.by === 'adaptive' ? (this.lastAsk.why === 'shown' || this.lastAsk.why === 'size' ? 'shown' : 'hidden') : 'none'
      const why = adaptWhy({ elements: this.seenAt.size, docHidden: hiddenDoc, anyVisible: any, ...(L && v.spatial !== undefined ? { spatial: v.spatial, top: Number(L[1]) - 1 } : {}) })
      this.lastLayer = key
      this.room.record('TRK', `${this.room.id}/${this.id}`, was, shown ? 'shown' : 'hidden', 'SDK.adaptive', why)
      this.askLayer(v, { by: 'adaptive', why, at: wall() }).catch(() => undefined)
    })
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    this.receiver = null
    this.settle.stop()
    this.io?.disconnect()
    this.ro?.disconnect()
    if (this.docWatched) documentTarget()?.removeEventListener('visibilitychange', this.docSeen)
    for (const el of this.attached) if (el.srcObject) el.srcObject = null
    this.attached.clear()
    if (this.audioEl) { this.trk.playback.remove(this.audioEl); this.audioEl.srcObject = null; this.audioEl = null }
    this.events.emit('ended')
  }
}
