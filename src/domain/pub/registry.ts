// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-PUB-API acquire · enable* · publish · SDK:RULE-SRC-PROFILE · SDK:RULE-SRC-DEVICES · SDK:RULE-SRC-DEVICE-WATCH · SDK:RULE-SRC-MIC-REGRAB · SDK:RULE-SRC-DEVICE-OWNER · SDK:IMPL-SRC-BLOCKS Source · SDK:RULE-ROOM-PERMISSION-BITS 자동 발행을 멈춘다 · SDK:RULE-MOD-TEARDOWN · SDK:IMPL-MOD-TABLE media-registry · SDK:RULE-MOD-AREA-MIRROR domain/pub · SDK:RULE-PLAT-WEB-MIC-FIRST 앞 마이크 · SDK:RULE-SRC-SEIZED · 연:RULE-PUB-HELD · model: claude-opus-5-5
// 옛 domain/media-registry.ts 의 발행 몫(로컬 트랙 목록 · 획득 · 장치 정책)을 다시 지었다 — 재생(Playback)은 trk/ · 진단 수집은 domain/diag(가로지름) 로 옮겼다.
import type { Publication } from '../../internal/wire/ws.js'
import { Emitter } from '../../platform/emitter.js'
import { closedFault, stateFault, Fault } from '../../platform/fault.js'
import { expired } from '../../internal/ses/signaling.js'
import { capture, enumerate, permission, deviceChanges, type PermState } from '../../platform/env.js'
import type { LogBook, Logger } from '../../platform/log.js'
import { opusFmtpLine, type Settings } from '../defaults.js'
import type { LinkCore } from '../link/core.js'
import type { AffCore } from '../aff/core.js'
import type { RoomTable } from '../room/table.js'
import type { FloorCore } from '../flr/core.js'
import type { Hold } from '../room/hold.js'
import { LocalCore, settled, type Source, type Profile, type TrackOptions, type SentAdd, type Standing } from './local.js'
import { choiceIn, choose, type Choice } from './choice.js'

/** 발행이 읽는 createClient 설정(정책:sdk) */
export type PubSettings = Pick<Settings, 'wakeDetectMs' | 'micColdAfterMs' | 'simulcastLayers' | 'screenShare' | 'cameraCapture' | 'deviceAcquireTimeoutMs' | 'silenceWindowMs' | 'opusFmtpDefault' | 'micFirst'>

/** 불투명 문자열을 상태기의 작은 수로 — 같은지만 본다 · 0 은 내지 않는다(SDK:RULE-MOD-BINDING-VALUES) */
class Ids {
  private readonly to = new Map<string, number>()
  id(s: string): number {
    let n = this.to.get(s)
    if (n === undefined) { n = this.to.size + 1; this.to.set(s, n) }
    return n
  }
}

/** 'default' 는 OS 기본의 별칭이다 — 같은 kind · groupId 의 실제 장치로 정규화하고 겹친 것은 하나만 남긴다(SDK:RULE-SRC-DEVICES · 선례 LiveKit normalizeDeviceId) · groupId 가 없으면(권한 전) 가르지 못하니 그대로 둔다 */
export function normalizeDevices(list: readonly MediaDeviceInfo[]): MediaDeviceInfo[] {
  const out: MediaDeviceInfo[] = []
  const seen = new Set<string>()
  for (const d of list) {
    const real = d.deviceId === 'default' && d.groupId ? list.find((x) => x.kind === d.kind && x.groupId === d.groupId && x.deviceId !== 'default') : undefined
    const x = real ?? d
    const k = `${x.kind}:${x.deviceId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(x)
  }
  return out
}

export interface DeviceChange { added: MediaDeviceInfo[]; removed: MediaDeviceInfo[]; list: MediaDeviceInfo[] }

/** 별칭(default)이 가리키는 장치가 바뀌었나 — 바뀜 · 그대로 · 가를 정보 없음(SDK:RULE-SRC-DEVICE-WATCH 「자동 · 기본 되돌아감」) */
export type AliasMove = 'moved' | 'same' | 'unknown'

/**
 * 견줌 한 번의 별칭 판정 — 별칭 항목의 groupId · label 이 바뀌었으면 바뀜(선례 LiveKit Room.selectDefaultDevices 의 label 바뀜) ·
 * 둘이 그대로이고 같은 groupId 의 실제 장치가 앞뒤 모두 있으면 그대로 · 그 밖(별칭 항목 없음 · 빈 칸 · 가리키는 실제 장치 없음)은 모름
 */
export function aliasMove(before: readonly MediaDeviceInfo[], after: readonly MediaDeviceInfo[], kind: MediaDeviceKind): AliasMove {
  const alias = (l: readonly MediaDeviceInfo[]): MediaDeviceInfo | undefined => l.find((d) => d.kind === kind && d.deviceId === 'default')
  const points = (l: readonly MediaDeviceInfo[], a: MediaDeviceInfo): boolean => a.groupId !== '' && l.some((d) => d.kind === kind && d.deviceId !== 'default' && d.groupId === a.groupId)
  const b = alias(before)
  const a = alias(after)
  if (!b || !a) return 'unknown'
  const differs = (x: string, y: string): boolean => x !== '' && y !== '' && x !== y
  if (differs(b.groupId, a.groupId) || differs(b.label, a.label)) return 'moved'
  return points(before, b) && points(after, a) ? 'same' : 'unknown'
}

/** 기준 목록과 지금 목록의 차이 — 장치 id 가 빈 칸뿐이던 kind(권한 전)가 id 를 얻었으면 그 kind 는 배우기만 한다 · 별칭 판정은 kind 마다(SDK:RULE-SRC-DEVICE-WATCH) */
export interface DeviceDiff { added: MediaDeviceInfo[]; removed: MediaDeviceInfo[]; learned: MediaDeviceKind[]; alias: Partial<Record<MediaDeviceKind, AliasMove>> }

export function diffDevices(before: readonly MediaDeviceInfo[], after: readonly MediaDeviceInfo[]): DeviceDiff {
  const known = (l: readonly MediaDeviceInfo[], k: MediaDeviceKind): boolean => l.some((d) => d.kind === k && d.deviceId !== '')
  // 그 kind 항목이 있었는데 id 가 모두 빈 칸(권한 전) — 항목이 하나도 없던 kind 는 첫 장치 꽂기라 배움이 아니다
  const blank = (l: readonly MediaDeviceInfo[], k: MediaDeviceKind): boolean => l.some((d) => d.kind === k) && !known(l, k)
  const kinds = [...new Set([...before, ...after].map((d) => d.kind))]
  const learned = kinds.filter((k) => blank(before, k) && known(after, k))
  const key = (d: MediaDeviceInfo): string => `${d.kind}:${d.deviceId}`
  const b = new Set(before.map(key))
  const a = new Set(after.map(key))
  const counted = (d: MediaDeviceInfo): boolean => !learned.includes(d.kind)
  const alias: Partial<Record<MediaDeviceKind, AliasMove>> = {}
  for (const k of kinds) alias[k] = aliasMove(before, after, k)
  return { added: after.filter((d) => !b.has(key(d)) && counted(d)), removed: before.filter((d) => !a.has(key(d)) && counted(d)), learned, alias }
}

/** 트랙 하나의 장치 바뀜 판정 — 사유와 함께(SDK:RULE-SRC-DEVICE-WATCH 선택 정책의 판정) */
export type Follow =
  | { act: 'stay' }
  | { act: 'lost' }
  | { act: 'switch'; to: string | null; why: 'gone' | 'back' | 'added' | 'default_moved' | 'default_shrunk' }

export function followPlan(o: { kind: 'audioinput' | 'videoinput'; on: string | undefined; pref: string | undefined; list: readonly MediaDeviceInfo[]; diff: DeviceDiff }): Follow {
  const has = (id: string): boolean => o.list.some((d) => d.kind === o.kind && d.deviceId === id)
  const changed = (l: readonly MediaDeviceInfo[]): boolean => l.some((d) => d.kind === o.kind)
  const auto = o.pref === undefined
  const gone = o.on !== undefined && !has(o.on)
  const back = o.pref !== undefined && o.on !== o.pref && has(o.pref)
  const added = auto && changed(o.diff.added)
  // OS 기본의 별칭은 장치가 빠져도 목록에 남는다 — 그 kind 가 줄었고 별칭이 가리키는 장치가 바뀌었으면(가를 정보가 없으면 줄어듦 하나로) 기본이 되돌아갔다 · 장치 id 를 모르는 트랙은 별칭으로 넘겨짚지 않는다
  const alias = o.diff.alias[o.kind] ?? 'unknown'
  const moved = auto && o.on === 'default' && changed(o.diff.removed) && alias !== 'same'
  if (!gone && !back && !added && !moved) return { act: 'stay' }
  if (!o.list.some((d) => d.kind === o.kind)) return { act: 'lost' }
  const to = o.pref !== undefined && has(o.pref) ? o.pref : null
  return { act: 'switch', to, why: gone ? 'gone' : back ? 'back' : added ? 'added' : alias === 'moved' ? 'default_moved' : 'default_shrunk' }
}

const inputOf = (kind: 'audio' | 'video'): 'audioinput' | 'videoinput' => (kind === 'audio' ? 'audioinput' : 'videoinput')

/** 앞 마이크를 닫는 까닭 — 새 입력이 열림(획득 · 다시 잡기 · 외부 트랙 · 발행) · 들어가 있는 방 없음 · close() (SDK:RULE-PLAT-WEB-MIC-FIRST) */
export type LeadClose = 'acquire' | 'regrab' | 'external' | 'publish' | 'no_room' | 'close'

/** 기준 목록을 세는 때 — 브라우저 장치 바뀜 사건 · 앱의 목록 읽기 · SDK 획득 성공 */
type WatchCause = 'devicechange' | 'list' | 'capture'

/** 발행이 읽는 발행 방 사실 — 그 방의 서버 · 내 발행 비트 · 방 미디어 코덱(SDK:RULE-ROOM-PERMISSION-BITS · SDK:RULE-SRC-PROFILE codec) */
export interface PubRoom {
  readonly id: string
  readonly sfuId: string | null
  readonly bits: { readonly publishAudio: boolean; readonly publishVideo: boolean; readonly publishScreen: boolean }
  readonly codecs: { readonly audio?: string; readonly video?: string }
}

/**
 * 클라이언트 객체 하나의 발행 — 로컬 트랙 목록 · 획득(Source) · 장치 선택 정책 · 이음매가 부르는 무리 입구.
 * 발행은 세션 · 트랙 영역을 부르지 않는다(may_use = AFF · FLR · LINK · ROOM) — 세션이 설정 · 원장 · 연결 표 · 방 목록을 쥐여 만든다.
 * 방 사실(서버 · 비트 · 코덱)은 방 목록에서 직접 읽는다(영역 관계 PUB → ROOM · SDK:RULE-MOD-AREA-MIRROR — 소속 창으로 건너 읽지 않는다).
 */
export class MediaRegistry {
  readonly tracks = new Set<LocalCore>()
  /** 앱의 명시 선택 — kind 마다 한 칸 · 앱 조작(switchDevice · 켜기 · acquire)만 적는다(SDK:RULE-API-APP-WINS) */
  private readonly chosen: Record<'audioinput' | 'audiooutput' | 'videoinput', Choice> = { audioinput: {}, audiooutput: {}, videoinput: {} }
  readonly deviceEvents = new Emitter<{ change: [DeviceChange] }>()
  readonly log: Logger
  readonly ids = new Ids()
  readonly opusLine: string
  coldAfter: number
  /** ptt.keepWarm 이 준 cold 시계 값 — null = 클라이언트 값 coldAfter */
  keepWarmMs: number | null = null
  /** 장치 바뀜 견줌의 기준 목록 — 주인은 observe 하나(SDK:RULE-SRC-DEVICE-WATCH) */
  private lastDevices: MediaDeviceInfo[] = []
  /** 견줌 줄 — 만들 때 기준을 한 번 세고(안 세면 첫 devicechange 가 있던 장치까지 added 로 낸다) 그 뒤 견줌이 차례로 선다 */
  private watchChain: Promise<unknown>
  /** 핫플러그 — 만들 때(로비) · connect() 에 달고 close() 에 뗀다(클라이언트를 붙잡지 않는다 · SDK:RULE-API-HANDLES) */
  private readonly onDevices = (): void => void this.observe('devicechange').catch(() => undefined)
  private watching = false
  /** 앞 마이크 — 입장 때 받는 소리보다 먼저 연 입력(보내지 않는다 · SDK:RULE-PLAT-WEB-MIC-FIRST) */
  private lead: MediaStreamTrack | null = null
  /** 여는 중인 카메라 수 */
  private opening = 0
  /** 여는 중인 앞 마이크 — 겹친 join 이 같은 여닫음을 기다린다 */
  private leading: Promise<void> | null = null
  /** 세션이 끝난 뒤 — 여는 중이던 앞 마이크는 열리는 대로 닫는다 */
  private shut = false
  /** 앱이 close() 를 불렀다 — 다음 connect() 까지 */
  private closing = false

  constructor(readonly cfg: PubSettings, readonly book: LogBook, readonly links: ReadonlyMap<string, LinkCore>, private readonly rooms: RoomTable) {
    this.log = book.scope('pub')
    this.opusLine = opusFmtpLine(cfg.opusFmtpDefault)
    this.coldAfter = cfg.micColdAfterMs
    const md = deviceChanges()
    this.watchChain = md ? enumerate().then((l) => { this.lastDevices = l }, () => undefined) : Promise.resolve()
    this.watchDevices(true)
    if (book.checking) book.events.on('transition', () => this.audit())
  }

  // ── 실행 중 점검(디버그 빌드) — 걸음이 끝난 자리에서 판정과 장치가 같은가(SDK:RULE-SRC-DEVICE-OWNER) ─────
  private auditing = false
  private audit(): void {
    if (this.auditing) return
    this.auditing = true
    queueMicrotask(() => {
      this.auditing = false
      for (const t of this.tracks) { const why = t.device.mismatch; if (why) this.book.breach(`판정과 장치가 같다 — ${t.key} ${why}`) }
    })
  }

  // ── 앱의 장치 고르기(SDK:RULE-SRC-DEVICES 명시) ──────────────────────────

  /** 명시 선택 — devices.preferred */
  get preferred(): Partial<Record<'audioinput' | 'audiooutput' | 'videoinput', string>> {
    const o: Partial<Record<'audioinput' | 'audiooutput' | 'videoinput', string>> = {}
    for (const k of ['audioinput', 'audiooutput', 'videoinput'] as const) { const id = this.chosen[k].deviceId; if (id !== undefined) o[k] = id }
    return o
  }

  /** switchDevice — 그 kind 의 트랙 전부에 적는다 · 앱 소스를 내보내는 트랙도 적어 두고 돌아올 때 쓴다 · null = 지운다 */
  async switchDevice(kind: 'audioinput' | 'videoinput' | 'audiooutput', deviceId: string | null): Promise<void> {
    this.chosen[kind] = deviceId ? choose(this.chosen[kind], { deviceId }) : {}
    if (kind === 'audiooutput') return
    const mine = [...this.tracks].filter((t) => t.source !== 'screen' && inputOf(t.kind) === kind)
    for (const t of mine) t.choice = deviceId ? choose(t.choice, { deviceId }) : {}
    for (const t of mine) await t.reselect()
  }

  /** 켜는 옵션에 준 장치를 명시 선택에 적는다 — 그 kind 의 지금 선택을 돌려준다 */
  choiceFor(kind: 'audio' | 'video', o: TrackOptions): Choice {
    const k = inputOf(kind)
    this.chosen[k] = choose(this.chosen[k], choiceIn(o))
    return this.chosen[k]
  }

  /** 고른 것도 쥔 것도 없을 때 여는 장치 — createClient 의 captureDefaults(카메라) */
  baseOf(kind: 'audio' | 'video'): Choice {
    const { deviceId, facingMode } = this.cfg.cameraCapture
    return kind === 'audio' ? {} : { ...(deviceId ? { deviceId } : {}), ...(facingMode ? { facingMode } : {}) }
  }

  /** 그 장치가 지금 있나 — 권한 전이라 id 를 모르면 있다고 본다 */
  present(kind: 'audio' | 'video', deviceId: string): boolean {
    const ids = this.lastDevices.filter((d) => d.kind === inputOf(kind) && d.deviceId !== '')
    return ids.length === 0 || ids.some((d) => d.deviceId === deviceId)
  }

  watchDevices(on: boolean): void {
    const md = deviceChanges()
    if (!md || on === this.watching) return
    this.watching = on
    if (on) md.addEventListener('devicechange', this.onDevices)
    else md.removeEventListener('devicechange', this.onDevices)
  }

  /** 소속 — 발언 방(enable* · setDuplex 의 기준 방) */
  get aff(): AffCore { return this.rooms.aff }

  // ── 방 사실 — 방 목록에서 직접(PUB → ROOM) ───────────────────────────

  /** 발행 방 사실 — 들어가 있지 않은 방이면 null */
  pubRoom(roomId: string): PubRoom | null {
    const r = this.rooms.get(roomId)
    if (!r) return null
    const p = r.permission
    return { id: r.id, sfuId: r.sfuId, bits: { publishAudio: p.publishAudio, publishVideo: p.publishVideo, publishScreen: p.publishScreen }, codecs: { ...r.store.mediaCodecs } }
  }

  /** 그 방에 들어가 있다(JOINED) */
  joinedIn(roomId: string): boolean { return this.rooms.get(roomId)?.st.rs === 'JOINED' }

  /** 그 방 지금 입장의 join_id — 발행 · 전환 요청이 싣는다(연:RULE-ROOM-JOIN-ID) */
  joinIdIn(roomId: string): { join_id?: string } { return this.rooms.get(roomId)?.joinIdField ?? {} }

  /** 그 서버 방들의 발언권 — 게이트 · 해체가 닿는 곳 */
  floorsOn(sfuId: string | null): FloorCore[] {
    return sfuId === null ? [] : [...this.rooms.values()].filter((r) => r.sfuId === sfuId).map((r) => r.floor)
  }

  /** 발행 거절 2006 — 막힌 비트로 그 방의 내 권한을 맞춘다(SDK:RULE-PUB-DENIED) */
  denied(roomId: string, bits: readonly string[]): void { this.rooms.get(roomId)?.denied(bits) }

  // ── 멈춤이 읽는 것 — 송출 판정은 트랙 하나(LocalCore.syncOut)에 있다 ─────────────

  /** 그 트랙이 흐르는 방들의 멈춤 — 발언 방 · 옮기는 중이면 두 방 가운데 하나라도(연:RULE-PUB-HELD) · 발언 방이 없으면 전체 멈춤만 */
  holdNow(): Hold {
    if (this.rooms.suspended) return 'client'
    return this.aff.flows.some((id) => this.rooms.get(id)?.hold != null) ? 'room' : null
  }

  /** 멈춤 · 소속 · 세션이 바뀌었다 — 모든 발행이 판정을 다시 본다 */
  syncOut(cause: string): void {
    // 나가는 것을 모두 막은 뒤에 요청 · 장치를 본다
    for (const t of this.tracks) t.applyEnabled()
    for (const t of [...this.tracks]) t.syncOut(cause)
  }

  /** 발언 방을 옮기기 전 — 막을 것만 막는다 */
  shutOut(cause: string): void { for (const t of [...this.tracks]) t.shutOut(cause) }

  /** 발언 방이 섰다 — 트랙의 방을 맞추고 그 방의 멈춤을 다시 본다 */
  routed(roomId: string, cause: string): void {
    const room = this.pubRoom(roomId)
    if (room) for (const t of [...this.tracks]) t.route(room)
    this.syncOut(cause)
  }

  /** AFF pub.no_room — 갈 방이 없다(연:RULE-AFF-NO-ROOM) */
  noRoom(): void {
    this.stranded.length = 0
    for (const t of [...this.tracks]) t.noRoom()
  }

  /** 그 서버에 누름을 받을 방이 있다 — 없으면 데울 데가 없다(SDK:RULE-FLR-MIC-POWER) */
  pressableOn(sfuId: string | null): boolean { return [...this.rooms.values()].some((r) => r.sfuId === sfuId && r.hold === null) }

  private sends(roomId: string | null): LocalCore[] { return [...this.tracks].filter((t) => roomId === null || t.roomId === roomId || this.aff.flows.includes(roomId)) }

  /** 되돌림 — 뺏긴 것 · 놓은 카메라를 다시 연다(roomId = 그 방으로 나가는 것만 · null = 전부) · 못 연 첫 까닭(없으면 null) */
  async reopen(roomId: string | null): Promise<Fault | null> {
    const ran = await Promise.all(this.sends(roomId).filter((t) => t.reopens).map((t) => t.reopen('restore').then(() => null, (e: unknown) => (t.ended ? null : e))))
    const e = ran.find((x) => x !== null)
    if (e === undefined || e === null) return null
    if (e instanceof Fault) return e
    throw e
  }

  /** 되돌림 — 다시 올리는 중인 발행이 끝날 때까지 · 그 사이 끝난 트랙은 켜 둔 것이 아니고 · 연결이 또 끊겨 진 발행은 SDK 가 다시 올린다(부른 쪽이 접속 · 연결부터 다시 본다) */
  async resent(roomId: string | null): Promise<void> {
    await Promise.all(this.sends(roomId).filter((t) => t.st.ps === 'STAGED').map((t) => settled(t).catch((e: unknown) => { if (!t.ended && !(e instanceof Fault && e.category === 'closed')) throw e })))
  }

  // ── 켜기 — 종류마다 하나다(SDK:IMPL-PUB-API enable*) ─────

  /** 종류(소스 · duplex)마다 켜기의 줄 */
  private readonly turns = new Map<string, Promise<unknown>>()
  private turn<T>(source: Source, duplex: 'full' | 'half', fn: () => Promise<T>): Promise<T> {
    const key = `${source}:${duplex}`
    const run = (this.turns.get(key) ?? Promise.resolve()).then(fn, fn)
    this.turns.set(key, run.catch(() => undefined))
    return run
  }

  /** 켜져 있는 그 종류의 트랙 — 여럿이면 뺏긴 것부터(켜기가 다시 여는 길이다 · SDK:RULE-SRC-SEIZED) */
  private onOf(source: Source, duplex: 'full' | 'half'): LocalCore | undefined {
    const on = [...this.tracks].filter((t) => t.on && t.source === source && t.duplex === duplex)
    return on.find((t) => t.capture !== 'active') ?? on[0]
  }

  /** 켜기 — 이미 켜진 것이 있으면 그 트랙 · 없으면 획득해 발행한다(실패하면 만든 것을 끝낸다) · 켤 수 있는지는 allowed 가 기다려 정하고 차례가 온 때의 기준 방을 준다 */
  async enable(kind: 'audio' | 'video', source: Source, duplex: 'full' | 'half', o: TrackOptions, allowed: () => Promise<() => string>): Promise<LocalCore> {
    const had = this.onOf(source, duplex)
    const roomId = await allowed()
    return this.turn(source, duplex, async () => {
      // 부른 뒤에 앱이 그 트랙을 껐다 — 끄기가 뒤에 부른 것이라 새로 켜지 않는다
      if (had?.stopping === 'stopped') throw closedFault()
      const on = this.onOf(source, duplex)
      if (on) { await on.reenable(o); return on }
      const room = roomId()
      const t = await this.acquireOne(kind, source, o)
      try { await t.publish(room, duplex) } catch (e) { await t.stop(); throw e }
      return t
    })
  }

  register(t: LocalCore): void { this.tracks.add(t) }
  unregister(t: LocalCore): void { this.tracks.delete(t) }

  on(sfuId: string | null): LocalCore[] { return [...this.tracks].filter((t) => t.sfuId !== null && t.sfuId === sfuId) }
  inRoom(roomId: string): LocalCore[] { return [...this.tracks].filter((t) => t.roomId === roomId) }
  byTrackId(id: string): LocalCore | undefined { return [...this.tracks].find((t) => t.trackId === id) }
  ownsTrack(id: string): boolean { return this.byTrackId(id) !== undefined }

  // ── 발언권(FLR)이 부르는 것 — 반이중 마이크 · mic.open · mic.close ─────────

  hasHalfMic(sfuId: string | null): boolean { return this.on(sfuId).some((t) => t.kind === 'audio' && t.duplex === 'half' && t.st.ps !== 'IDLE') }
  halfMic(sfuId: string | null): LocalCore | undefined { return this.on(sfuId).find((t) => t.kind === 'audio' && t.duplex === 'half' && !t.ended) }
  /** 그 서버에 발행이 끝난 내 반이중 마이크가 있다 — 누름이 발행을 새로 하지 않아도 된다 */
  halfMicReady(sfuId: string | null): boolean { const t = this.halfMic(sfuId); return t !== undefined && (t.st.ps === 'REGISTERED' || t.st.ps === 'SENDING') }
  halfMicCold(sfuId: string | null): boolean { return this.halfMic(sfuId)?.cold ?? false }

  /** press 의 발행 단계(발언 방을 고른 뒤) — 그 방 서버에 반이중 마이크가 없으면 획득해 발행한다(기준 방 = 그 방) */
  ensureHalfMic(roomId: string): Promise<LocalCore> { return this.turn('microphone', 'half', () => this.halfIn(roomId, {})) }

  /** ptt.enable — ★반이중은 사용자당 하나 · 발언 방을 따라간다: 내 반이중이 어디에도 없을 때만(옮기는 중 포함) 올린다 · 있으면 이번에 준 값을 반영한다 ·
   *  발언 방이 있으면 발언 방에, 없으면 이 방에(발언 방이 다른 서버인데 이 방에 올리면 그 발언 방 누름이 RECV_ONLY — 20261124 모형 AH10) */
  enableHalf(roomId: string, o: TrackOptions & { track?: MediaStreamTrack } = {}): Promise<LocalCore> {
    return this.turn('microphone', 'half', async () => {
      const mine = [...this.tracks].find((t) => t.kind === 'audio' && t.duplex === 'half' && !t.ended && !t.stopping && (t.st.ps !== 'IDLE' || t.st.mv))
      if (!mine) return this.halfIn(this.aff.speakingRoom ?? roomId, o)
      const { track, ...opts } = o
      if (track) this.log.info('내 반이중 마이크가 이미 있다 — 준 소스는 쓰지 않는다(바꾸려면 replaceSource)', { room: roomId })
      await mine.reenable(opts)
      return mine
    })
  }

  /** 그 방 서버의 반이중 마이크 — 없으면 획득해(track 이면 그 외부 트랙으로) 발행한다 · 자기가 만든 트랙이 실패하면 끝낸다.
   *  ★서버를 건너는 고르기가 옮겨 온 마이크는 아직 새 서버 발행 중(STAGED)이다 — 그 발행이 끝나기를 기다린다(누름은 발행 응답 뒤 · 연:RULE-FLR-PROC-PRESS 2) */
  private async halfIn(roomId: string, o: TrackOptions & { track?: MediaStreamTrack }): Promise<LocalCore> {
    const room = this.pubRoom(roomId)
    if (!room) throw this.notJoined(roomId)
    const have = this.halfMic(room.sfuId)
    if (have && have.st.ps !== 'IDLE') {
      if (have.st.ps === 'STAGED') await settled(have)
      return have
    }
    if (!room.bits.publishAudio) throw stateFault('STATE_NO_PERMISSION', { denied: ['publish_audio'] })
    const { track, ...opts } = o
    const ask = { ...opts, profile: opts.profile ?? 'ptt' as const }
    const t = have ?? (track ? this.external('audio', 'external', track, ask) : await this.acquireOne('audio', 'microphone', ask))
    try { await t.publish(roomId, 'half') } catch (e) { if (!have && !track) await t.stop(); throw e }
    return t
  }

  /** ptt.keepWarm — 마이크가 없어도 적어 둔다 · 다시 부를 때까지 이 값으로 센다 · 0 = 클라이언트 값(createClient micColdAfterMs)으로 되돌린다(SDK:RULE-API-APP-WINS) */
  keepWarm(ms: number): void {
    this.keepWarmMs = ms > 0 ? ms : null
    for (const t of this.tracks) t.device.recount()
  }

  warmHalf(sfuId: string | null): Promise<void> { return this.halfMic(sfuId)?.device.ready('press') ?? Promise.resolve() }

  /** SDK 가 카메라를 잡았다 — 쥔 반이중 마이크를 곧바로 다시 잡는다 · 카메라를 잡는 쪽은 기다리지 않는다(SDK:RULE-SRC-MIC-REGRAB) */
  cameraOpened(): void {
    for (const t of [...this.tracks]) if (t.kind === 'audio' && t.duplex === 'half' && t.owner === 'sdk' && t.device.live && t.capture === 'active') t.device.renew('camera').catch((e: unknown) => this.log.warn('쥔 마이크 다시 잡기 실패 — 옛 트랙 그대로', { err: String(e) }))
  }

  /** 카메라 열기 — 여는 동안과 그 직후의 마이크 mute 는 뺏긴 것이 아니다(SDK:RULE-SRC-SEIZED 대상) */
  async openCamera(open: () => Promise<MediaStreamTrack>): Promise<MediaStreamTrack> {
    this.opening++
    try {
      const t = await open()
      this.cameraOpened()
      return t
    } finally { this.opening-- }
  }

  get cameraJustOpened(): boolean { return this.opening > 0 }

  floorOpen(sfuId: string | null): void { for (const t of this.on(sfuId)) if (t.duplex === 'half') t.floorOpen() }
  floorClose(sfuId: string | null): void { for (const t of this.on(sfuId)) if (t.duplex === 'half') t.floorClose() }
  /** 반이중 송출이 다 멈췄다 — 발언권 RELEASE 를 그 뒤에 보낸다(연:RULE-FLR-MSG-RELEASE) */
  floorClosed(sfuId: string | null): Promise<void> {
    return Promise.all(this.on(sfuId).filter((t) => t.duplex === 'half').map((t) => t.floorClosed())).then(() => undefined)
  }
  /** 그 서버 방 하나의 발언권(원하거나 쥠) · 화자 유무가 바뀌었다 — 반이중 마이크의 장치를 다시 본다(SDK:RULE-FLR-MIC-POWER) */
  floorChanged(sfuId: string | null, cause: string): void { for (const t of this.on(sfuId)) if (t.duplex === 'half') t.device.check(cause) }

  // ── 이음매가 부르는 무리 입구(LINK · SES) ──────────────────────────────

  /** 재구축의 다시 발행 — 그 서버(null = 전부) */
  reregisterAll(sfuId: string | null): void {
    for (const t of [...this.tracks]) if (sfuId === null || t.sfuId === sfuId) t.reregister()
  }

  /** AFF pub.move_out — 서버를 건너는 발언 방 전환 ① · 발언 방이 없을 때의 고르기 · 읽는 값 here = 트랙의 서버가 고른 방의 서버(target)가 아니다 */
  moveOut(target: string | null): void {
    for (const t of [...this.tracks]) t.moveOut(target !== null && t.sfuId !== null && t.sfuId !== target)
  }

  /** AFF pub.move_in — 발행 방이 섰다(② 새 방 · ③ 되돌린 옛 방) · 내린 트랙은 그 방의 서버를 다시 읽고 켠다 */
  moveIn(roomId: string | null): void {
    const room = roomId === null ? null : this.pubRoom(roomId)
    for (const t of [...this.tracks]) t.moveIn(room)
    for (const at of this.stranded.splice(0)) if (room && room.sfuId === at.sfuId && !this.asked(at) && !this.byTrackId(at.trackId)?.published) this.unpublish({ trackId: at.trackId, mid: at.mid, sfuId: at.sfuId, roomId: room.id })
  }

  /** 보내고 응답을 기다리는 add · remove(지목한 track_id) — 끝난 트랙의 것도 든다 */
  readonly adding = new Set<SentAdd>()
  private readonly removing = new Set<string>()
  /** 발언 방을 옮기는 답을 기다리다 방을 잃은 발행 — 서버가 이미 새 방으로 옮겼을 수 있어 그 답이 정한다: 옮겨졌으면(pub.move_in) 새 방에서 지우고 · 갈 방이 없으면(pub.no_room) 방과 함께 정리됐다(연:RULE-AFF-NO-ROOM) */
  private readonly stranded: Standing[] = []

  /** 방을 잃은 발행 — 옮기는 중일 때만 적어 둔다 */
  strand(at: Standing): void { if (this.aff.moving) this.stranded.push(at) }

  /** 그 발행의 응답을 기다린다 — remove 이거나 같은 송신 자리의 add(서버는 같은 자리의 add 에 이미 선 발행으로 답한다) */
  private asked(at: Standing): boolean {
    return this.removing.has(at.trackId) || [...this.adding].some((a) => a.mid === at.mid && a.sfuId === at.sfuId)
  }

  /** 서버에 선 발행을 지운다 — 그 방에서 이미 나왔으면 서버가 함께 정리했다(남은 반이중이면 그 서버에서 들어가 있는 방으로 지목한다 · 연:RULE-PUB-REMOVE-FORM) ·
   *  기한을 넘기면 다시 보낸다(멱등 · 연:RULE-TRN-REQ-ABANDON) · 본문은 보낼 때마다 그때의 지목 방 · join_id 로 새로 짓는다 */
  unpublish(at: Standing, done: (r: { ok: boolean; body: unknown }) => void = () => undefined): void {
    const own = this.joinIdIn(at.roomId).join_id
    const here = this.joinedIn(at.roomId) && (at.joinId === undefined || own === at.joinId) ? at.roomId : null
    const link = at.sfuId === null ? undefined : this.links.get(at.sfuId)
    if (here === null || !link) { this.strand(at); this.log.info('remove 를 보내지 않는다 — 그 방에서 이미 나왔다', { track: at.trackId, room: at.roomId }); return }
    this.removing.add(at.trackId)
    link.request('PUBLISH_TRACKS', { action: 'remove', room_id: here, ...this.joinIdIn(here), track_ids: [at.trackId] })
      .then((r) => { this.removing.delete(at.trackId); done(r) }, (e: unknown) => { this.removing.delete(at.trackId); if (expired(e)) this.unpublish(at, done) })
  }

  /** 연결 · 세션과 함께 사라진 호출의 실패 — 앱이 부른 close() 만 CLOSED 다(SDK:IMPL-ERR-TYPE closed) */
  dropFault(): Fault { return closedFault(this.closing ? 'CLOSED' : 'TRANSPORT') }

  /** 이어받기 응답 대조 — 읽는 값 listed = 응답의 발행 목록에 내 트랙이 있다 · shalf = 그 항목의 duplex 가 half(서버가 아는 반이중 여부) ·
   *  가진 것도 응답을 기다리는 것도 아닌 발행은 지운다(연:RULE-TRN-REQ-ABANDON) */
  resumeCheck(pubs: readonly Publication[]): void {
    for (const t of [...this.tracks]) {
      const p = t.trackId === null ? undefined : pubs.find((x) => x.track_id === t.trackId)
      t.resumeCheck(p !== undefined, p?.duplex === 'half')
    }
    for (const p of pubs) {
      const sfuId = this.rooms.get(p.room_id)?.sfuId ?? null
      const at = { trackId: p.track_id, mid: p.mid, sfuId, roomId: p.room_id }
      if (!this.ownsTrack(p.track_id) && !this.asked(at)) this.unpublish(at)
    }
  }

  // ── 앞 마이크(SDK:RULE-PLAT-WEB-MIC-FIRST) — 받는 소리보다 먼저 연 입력 · 새 입력이 열린 뒤에 닫는다 ─────

  /** 지금 쥔 앞 마이크(없으면 null) — media.leadMic */
  get leadMic(): MediaStreamTrack | null { return this.lead !== null && this.lead.readyState === 'live' ? this.lead : null }

  /** 이 클라이언트에 산 마이크 입력이 있나 — SDK 마이크 트랙(cold 로 반납한 것은 없다) · 앞 마이크 */
  private micLive(): boolean {
    return this.leadMic !== null || [...this.tracks].some((t) => t.kind === 'audio' && !t.ended && t.track.readyState === 'live')
  }

  /** join 이 입장 요청 전에 부른다 — micFirst 이고 산 입력이 없으면 연다 · 못 열면 로그만(입장은 그대로) */
  openLead(): Promise<void> {
    if (!this.cfg.micFirst || this.shut) return Promise.resolve()
    if (this.leading) return this.leading
    if (this.micLive()) return Promise.resolve()
    const run = (async () => {
      try {
        const t = await capture({ kind: 'audio', deviceId: this.chosen.audioinput.deviceId, constraints: this.constraintsFor('audio', 'microphone', 'ptt', {}, {}), timeoutMs: this.cfg.deviceAcquireTimeoutMs })
        // 여는 동안 SDK 마이크가 섰으면 앞 마이크는 쓸 데가 없다
        if (this.shut || this.micLive()) { t.stop(); return }
        this.lead = t
        this.book.record('PUB', 'mic_first', 'closed', 'opened', 'SDK.mic_first', 'join')
      } catch (e) {
        this.log.warn('앞 마이크를 열지 못했다 — 입장은 그대로', { err: e instanceof Error ? e.name : String(e) })
        this.book.record('PUB', 'mic_first', 'closed', 'closed', 'SDK.mic_first', 'open_failed')
      }
    })()
    this.leading = run.finally(() => { this.leading = null })
    return this.leading
  }

  /** 새 마이크 입력이 열렸다 — 그 뒤에 앞 마이크를 닫는다(입력이 0 이 되는 틈이 없다) */
  micOpened(cause: LeadClose): void { this.closeLead(cause) }

  closeLead(cause: LeadClose): void {
    const t = this.lead
    if (t === null) return
    this.lead = null
    t.stop()
    this.book.record('PUB', 'mic_first', 'opened', 'closed', 'SDK.mic_first', cause)
  }

  // ── Source — 획득(SDK:RULE-SRC-PROFILE 프로필 = duplex 기본) ─────────────

  /** 획득 제약 — 프로필의 캡처 축 · 앱 값이 덮는다 · 영상은 정책서 cameraCapture · screenShare */
  constraintsFor(kind: 'audio' | 'video', source: Source, profile: Profile, o: TrackOptions, pick: Choice): MediaTrackConstraints {
    if (kind === 'audio') {
      const base: MediaTrackConstraints = profile === 'ptt'
        ? { autoGainControl: true, noiseSuppression: true, echoCancellation: true, channelCount: 1 }
        : { autoGainControl: true, noiseSuppression: true, echoCancellation: true }
      const c = { ...(o.capture ?? {}) } as Record<string, unknown>
      delete c['deviceId']
      delete c['facingMode']
      return { ...base, ...(c as MediaTrackConstraints) }
    }
    if (source === 'screen') return { frameRate: o.frameRate ?? this.cfg.screenShare.maxFramerate ?? 15 }
    const cam = this.cfg.cameraCapture
    const c: MediaTrackConstraints = {}
    const w = o.width ?? o.capture?.width ?? cam.width
    const h = o.height ?? o.capture?.height ?? cam.height
    const f = o.frameRate ?? o.capture?.frameRate ?? cam.frameRate
    if (w) c.width = { ideal: w }
    if (h) c.height = { ideal: h }
    if (f) c.frameRate = { ideal: f }
    // 방향 — deviceId 가 있어도 함께 싣는다(고른 장치가 없어 ideal 로 다시 열 때 이 방향 · 선례 LiveKit constraintsForOptions)
    if (pick.facingMode) c.facingMode = { ideal: pick.facingMode }
    return c
  }

  /** 하나 획득 — 트랙을 만들고 장치의 주인이 연다 */
  async acquireOne(kind: 'audio' | 'video', source: Source, o: TrackOptions): Promise<LocalCore> {
    const { deviceId: _d, facingMode: _f, ...rest } = o
    const t = new LocalCore(this, kind, source, null, rest, source === 'screen' ? {} : this.choiceFor(kind, o))
    await t.device.ready('acquire')
    // 권한이 막 풀렸을 수 있다 — 기준 목록을 다시 센다(SDK:RULE-SRC-DEVICE-WATCH)
    if (source !== 'screen') void this.observe('capture').catch(() => undefined)
    return t
  }

  /** 예외 경로 — SDK 가 소스를 못 잡는 트랙(캔버스 · 파일) · owner external(장치 수명 관리 대상 아님) */
  external(kind: 'audio' | 'video', source: Source, track: MediaStreamTrack, o: TrackOptions): LocalCore {
    if (kind === 'audio' && track.readyState === 'live') this.micOpened('external')
    return new LocalCore(this, kind, source, track, o)
  }

  /** 전부 아니면 전무 — 하나가 실패하면 획득한 것은 정지하고 그 kind 로 reject · owner app */
  async acquire(req: { microphone?: TrackOptions | boolean; camera?: TrackOptions | boolean; screen?: TrackOptions | boolean }): Promise<LocalCore[]> {
    this.watchDevices(true)
    const out: LocalCore[] = []
    const items: ['audio' | 'video', Source, TrackOptions | boolean | undefined][] = [['audio', 'microphone', req.microphone], ['video', 'camera', req.camera], ['video', 'screen', req.screen]]
    try {
      for (const [k, s, o] of items) {
        if (!o) continue
        const t = await this.acquireOne(k, s, typeof o === 'object' ? o : {})
        t.appHolds = true
        out.push(t)
      }
    } catch (e) {
      for (const t of out) await t.stop()
      throw e
    }
    return out
  }

  // ── 장치 선택 정책(SDK:RULE-SRC-DEVICES) — sdk 소유만 · 비트가 막는 트랙은 재획득하지 않는다 ─────

  /** 장치 트랙이 끝났다 — 장치가 목록에 남아 있으면 뺏긴 것이고(SDK:RULE-SRC-SEIZED) · 사라졌으면 대체로 잇고 · 대체가 없으면(또는 비트가 재획득을 막으면) ended{device_lost} */
  async deviceLost(t: LocalCore): Promise<void> {
    if (t.source === 'screen') { await t.stop('device_lost'); return }
    // 진행 중인 견줌이 이 트랙을 이미 옮겼으면 할 일이 없다
    const gone = t.track
    await this.watchChain
    const list = await enumerate()
    if (t.ended || t.track !== gone) return
    const kind = inputOf(t.kind)
    const plan = followPlan({ kind, on: gone.getSettings?.().deviceId, pref: t.choice.deviceId, list, diff: diffDevices(this.lastDevices, list) })
    if (list.some((d) => d.kind === kind)) {
      if (plan.act !== 'switch' || plan.why === 'added' || plan.why === 'back') { t.seized('ended'); return }
      if (t.allowedNow()) {
        try { await t.follow(null); return } catch (e) { if (e instanceof Fault && e.name === 'DEVICE_IN_USE') { t.seized('ended'); return } }
      }
    }
    await t.stop('device_lost')
  }

  /** 견줌 하나 — 지금 목록을 세어 기준과 견주고 차이를 처리한 뒤 기준을 바꾼다 · 누가 세든 같은 줄에 선다(SDK:RULE-SRC-DEVICE-WATCH) */
  private observe(cause: WatchCause): Promise<MediaDeviceInfo[]> {
    const run = this.watchChain.then(async () => {
      const list = await enumerate()
      const diff = diffDevices(this.lastDevices, list)
      this.lastDevices = list
      if (diff.learned.length) this.log.info('권한 전 목록을 배웠다 — 견주지 않는다', { cause, kinds: diff.learned })
      if (diff.added.length || diff.removed.length) await this.devicesChanged(list, diff, cause)
      return list
    })
    this.watchChain = run.catch(() => undefined)
    return run
  }

  /** 장치 바뀜의 처리 — 트랙마다 판정(followPlan) · 사유는 전이 기록에 · 그 뒤 change 한 번 */
  private async devicesChanged(list: MediaDeviceInfo[], diff: DeviceDiff, cause: WatchCause): Promise<void> {
    this.rooms.playback.follow(list, diff)
    for (const t of [...this.tracks]) {
      if (t.owner !== 'sdk' || t.source === 'screen' || t.ended || !t.allowedNow()) continue
      const kind = inputOf(t.kind)
      const plan = followPlan({ kind, on: t.track.getSettings?.().deviceId, pref: t.choice.deviceId, list, diff })
      if (plan.act === 'stay') { t.device.again(); continue }
      this.book.record('PUB', t.key, t.st.ps, t.st.ps, 'SDK.device_follow', plan.act === 'lost' ? 'lost' : `${plan.why}:${cause}`)
      if (plan.act === 'lost') { await t.stop('device_lost'); continue }
      try { await t.follow(plan.to) } catch { /* 다음 사건에 다시 */ }
    }
    this.deviceEvents.emit('change', { added: diff.added, removed: diff.removed, list })
  }

  async devices(kind?: MediaDeviceKind, requestPermissions = false): Promise<MediaDeviceInfo[]> {
    this.watchDevices(true)
    if (requestPermissions) {
      try {
        const open = (): Promise<MediaStreamTrack> => capture({ kind: kind === 'videoinput' ? 'video' : 'audio', timeoutMs: this.cfg.deviceAcquireTimeoutMs })
        const t = kind === 'videoinput' ? await this.openCamera(open) : await open()
        t.stop()
      } catch { /* 권한이 없다 — 목록은 그대로 */ }
    }
    // 목록 읽기도 견줌의 한 때다 — 기준을 덮기만 하지 않고 그 차이를 처리한다(SDK:RULE-SRC-DEVICE-WATCH)
    const list = normalizeDevices(await this.observe('list'))
    return kind ? list.filter((d) => d.kind === kind) : list
  }

  async permissions(): Promise<{ microphone: PermState; camera: PermState }> {
    return { microphone: await permission('microphone'), camera: await permission('camera') }
  }

  /** 발행할 방이 없다 — 장치를 여는 동안 세션이 끝났으면 closed(SDK:RULE-API-ASYNC) */
  notJoined(roomId: string): Fault { return this.shut ? closedFault() : stateFault('STATE_NOT_JOINED', { room: roomId }) }

  /** connect() — 다시 접속한 클라이언트는 앞 마이크를 다시 열 수 있다 */
  openForApp(): void { this.shut = false; this.closing = false }

  /** 앱이 부른 close() 의 시작 — 이제 사라지는 호출은 앱이 닫은 것이다 */
  closingByApp(): void { this.closing = true }

  /** 세션이 끝났다(client.close() · SDK 의 포기) — 통보는 LEAVE 하나(이미 나갔다) · 로컬만 내린다 · SDK 가 연 장치만 놓는다: 앱 소유 획득 트랙과 앱이 넣은 external 은 그대로(SDK:RULE-MOD-TEARDOWN) */
  closeForApp(): void {
    for (const t of [...this.tracks]) t.dispose(t.owner !== 'app')
    this.stranded.length = 0
    this.shut = true
    this.closeLead('close')
    this.watchDevices(false)
  }
}
