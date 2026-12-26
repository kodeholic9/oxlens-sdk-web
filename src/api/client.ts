// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-API-HANDLES OxLensClient · SDK:IMPL-SES-API · SDK:IMPL-AFF-SPEAKING-ROOM · SDK:IMPL-PUB-API media · SDK:RULE-SRC-DEVICES · SDK:RULE-DIAG-EVENTS · SDK:IMPL-CHAT-API chat · SDK:RULE-PLAT-WEB-MIC-FIRST 앞 마이크 · SDK:RULE-API-SUSPEND 전체 멈춤 · model: claude-opus-5-5
import { Core, type SessionInfo, type SessionState, type Health, type Quality, type Transition } from '../domain/ses/core.js'
import type { ClientOptions } from '../domain/defaults.js'
import type { LinkInfo } from '../domain/link/core.js'
import type { Participant } from '../domain/room/store.js'
import type { RoomCore } from '../domain/room/core.js'
import type { RemoteCore, RemoteInfo } from '../domain/trk/remote.js'
import type { TrackOptions } from '../domain/pub/local.js'
import { ChatCore, type ChatMessage, type Space, type MessageSource, type HistoryQuery, type CatchupQuery } from '../domain/chat/core.js'
import type { RoomSummary, GetRoomRes, FileCreateRes, FileDoneRes, FileRef } from '../internal/wire/ws.js'
import type { PermState } from '../platform/env.js'
import type { Level, LogEntry } from '../platform/log.js'
import type { Talk } from '../domain/diag.js'
import { stateFault, Fault } from '../platform/fault.js'
import { Code } from '../internal/wire/ws.js'
import { OxLensError, toError, wrap, act, logged } from './errors.js'
import { inHandler } from '../platform/emitter.js'
import { nextTick } from '../platform/clock.js'
import { Room, LocalTrack, RemoteTrack, roomOf, remoteOf, localOf, speakingRoomCore } from './handles.js'

type Fn<A extends unknown[]> = (...a: A) => void
type Off = () => void

/** 접속 · 세션 — 상태 넷 · 신원 · 재접속 · 파생값(SDK:IMPL-SES-API) */
export class Session {
  constructor(private readonly core: Core) {}
  get state(): SessionState { return this.core.sessionState }
  get recovering(): boolean { return this.core.recovering }
  get reason(): { code: number; name: string } | null { return this.core.reason }
  get userId(): string | null { return this.core.userId }
  get pcMode(): '1pc' | '2pc' | null { return this.core.info().pcMode }
  get fingerprint(): string | null { return this.core.fingerprint }
  get quality(): Quality { return this.core.quality }
}

export interface RoomPreview {
  readonly roomId: string
  readonly name: string
  readonly capacity: number
  readonly userCount: number
  readonly participants: Participant[]
  readonly mediaCodecs: { audio?: string; video?: string }
  readonly version: { epoch: string; seq: number }
}

export interface RoomInfo {
  readonly roomId: string
  readonly name: string
  readonly capacity: number
  readonly userCount: number
  readonly createdAt: number
  readonly rec: boolean
}

/** 장치 — 목록 · 핫플러그 · 선택 정책(SDK:RULE-SRC-DEVICES) */
export class Devices {
  constructor(private readonly core: Core) {}
  get preferred(): Readonly<Partial<Record<'audioinput' | 'audiooutput' | 'videoinput', string>>> { return this.core.media.preferred }
  list(o: { kind?: MediaDeviceKind; requestPermissions?: boolean } = {}): Promise<MediaDeviceInfo[]> { return wrap(this.core.media.devices(o.kind, o.requestPermissions ?? false)) }
  on(name: 'change', fn: Fn<[{ added: MediaDeviceInfo[]; removed: MediaDeviceInfo[]; list: MediaDeviceInfo[] }]>): Off { return this.core.media.deviceEvents.on(name, fn) }
  off(name: 'change'): void { this.core.media.deviceEvents.off(name) }
}

/** 수신 오디오 재생 허용(autoplay 정책) */
export class AudioPlayback {
  constructor(private readonly core: Core) {}
  get playbackAllowed(): boolean { return this.core.rooms.playback.allowed }
}

/** 로컬 발행 · 장치 · 재생 — client.media */
export class Media {
  readonly devices: Devices
  readonly audio: AudioPlayback
  constructor(private readonly core: Core) {
    this.devices = new Devices(core)
    this.audio = new AudioPlayback(core)
  }

  get tracks(): LocalTrack[] { return [...this.core.media.tracks].map(localOf) }

  /** 앞 마이크 — micFirst 가 입장 때 받는 소리보다 먼저 연 입력(보내지 않는다 · 없으면 null · 웹 전용 — SDK:RULE-PLAT-WEB-MIC-FIRST) */
  get leadMic(): MediaStreamTrack | null { return this.core.media.leadMic }

  /** 획득만 — 접속 · 방 · 발언 방이 없어도 된다 · 전부 아니면 전무 · owner 'app' */
  async acquire(req: { microphone?: TrackOptions | boolean; camera?: TrackOptions | boolean; screen?: TrackOptions | boolean }): Promise<LocalTrack[]> {
    if (inHandler()) await nextTick()
    return (await wrap(this.core.media.acquire(req))).map(localOf)
  }

  /** 발행 — LocalTrack 이면 owner 가 resolve 때 sdk · MediaStreamTrack 이면 예외 경로(external · 전이중) */
  async publish(t: LocalTrack | MediaStreamTrack, opts: { source?: 'camera' | 'screen'; encoding?: TrackOptions['encoding'] } = {}): Promise<LocalTrack> {
    if (inHandler()) await nextTick()
    await wrap(this.core.untilActive())
    const room = speakingRoomCore(this.core)
    if (t instanceof LocalTrack) {
      await wrap(t.core.publish(room.id, 'full'))
      return t
    }
    const kind = t.kind === 'audio' ? 'audio' : 'video'
    const src = kind === 'video' && opts.source === 'screen' ? 'screen' : kind === 'video' ? 'camera' : 'external'
    const o: TrackOptions = opts.encoding ? { encoding: opts.encoding } : {}
    const c = this.core.media.external(kind, src, t, o)
    await wrap(c.publish(room.id, 'full'))
    return localOf(c)
  }

  private enable(kind: 'audio' | 'video', source: 'microphone' | 'camera' | 'screen', o: TrackOptions): Promise<LocalTrack> {
    return logged(this.core.book, `media.enable_${source}`, { ...(o.deviceId ? { device: o.deviceId.slice(0, 12) } : {}), ...(o.simulcast !== undefined ? { simulcast: o.simulcast } : {}) }, () => this.enableNow(kind, source, o))
  }

  private async enableNow(kind: 'audio' | 'video', source: 'microphone' | 'camera' | 'screen', o: TrackOptions): Promise<LocalTrack> {
    await wrap(this.core.untilActive())
    const room = speakingRoomCore(this.core)
    const bit = kind === 'audio' ? room.permission.publishAudio : source === 'screen' ? room.permission.publishScreen : room.permission.publishVideo
    if (!bit) throw toError(stateFault('STATE_NO_PERMISSION', { denied: [kind === 'audio' ? 'publish_audio' : source === 'screen' ? 'publish_screen' : 'publish_video'] }))
    // 뺏긴 같은 종류의 트랙이 있으면 새로 만들지 않고 그것을 다시 연다(SDK:RULE-SRC-SEIZED)
    const taken = this.core.media.takenOf(source, 'full')
    if (taken) { await wrap(taken.reopen('enable')); return localOf(taken) }
    const c = await wrap(this.core.media.acquireOne(kind, source, o, 'sdk'))
    try { await wrap(c.publish(room.id, 'full')) } catch (e) { await c.stop(); throw e }
    return localOf(c)
  }

  enableMicrophone(o: TrackOptions = {}): Promise<LocalTrack> { return this.enable('audio', 'microphone', o) }
  enableCamera(o: TrackOptions = {}): Promise<LocalTrack> { return this.enable('video', 'camera', o) }
  enableScreen(o: TrackOptions = {}): Promise<LocalTrack> { return this.enable('video', 'screen', { ...o, simulcast: false }) }

  /** 산 트랙에 즉시 적용 — owner:'sdk' 만 · id 를 주면 명시 선택 · null 이면 자동 */
  switchDevice(kind: 'audioinput' | 'videoinput' | 'audiooutput', deviceId: string | null): Promise<void> {
    return logged(this.core.book, 'media.switchDevice', { kind, device: deviceId ? deviceId.slice(0, 12) : null }, () => this.switchNow(kind, deviceId))
  }

  private async switchNow(kind: 'audioinput' | 'videoinput' | 'audiooutput', deviceId: string | null): Promise<void> {
    const pref = this.core.media.preferred
    if (deviceId) pref[kind] = deviceId
    else delete pref[kind]
    if (kind === 'audiooutput') { await wrap(this.core.rooms.playback.output(deviceId)); return }
    const want = kind === 'audioinput' ? 'audio' : 'video'
    for (const t of [...this.core.media.tracks]) if (t.kind === want && t.owner === 'sdk' && t.source !== 'screen') await wrap(t.switchTo(deviceId))
  }

  audioOutput(deviceId: string | null): Promise<void> { return this.switchDevice('audiooutput', deviceId) }
  permissions(): Promise<{ microphone: PermState; camera: PermState }> { return this.core.media.permissions() }
  startAudio(): Promise<void> { return logged(this.core.book, 'media.startAudio', undefined, () => this.core.rooms.playback.start()) }
}

/** 진단 — log · probe · stats · transition · talk(말 단위 — SDK:RULE-DIAG-FRAMES) */
export class Diagnostics {
  constructor(private readonly core: Core) {}
  probe(): Promise<unknown> { return this.core.diag.probe() }
  setLogLevel(l: Level): void { this.core.book.setLevel(l) }
  logs(): readonly LogEntry[] { return this.core.book.entries() }
  on(name: 'log', fn: Fn<[LogEntry]>): Off
  on(name: 'probe' | 'stats', fn: Fn<[unknown]>): Off
  on(name: 'talk', fn: Fn<[Talk]>): Off
  on(name: 'transition', fn: Fn<[Transition]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    if (name === 'log' || name === 'transition') return this.core.book.events.on(name, fn as never)
    return this.core.events.on(name, fn as never)
  }
}

/** 메시지를 기다리는 첨부를 몇 개까지 기억하나 — 넘으면 오래된 것부터 버린다 */
const UPLOADED_MAX = 64

function notFound(message: string): OxLensError {
  return toError(new Fault({ code: Code.FILE_NOT_FOUND.code, name: 'FILE_NOT_FOUND', permanent: true, message }))
}

/** 채팅 — 방 입장과 무관하다(SDK:IMPL-CHAT-API) · 세션이 넣는 통에서 통지 · 세션 사실을 직접 꺼낸다 */
export class Chat {
  /** @internal */
  readonly core: ChatCore
  constructor(private readonly ses: Core) {
    this.core = new ChatCore(ses.sig, ses.chatInbox, ses)
  }

  /** 녹취 — `msg.talk.rec.path` 를 서버 주소 뒤에 붙여 토큰을 머리로 실어 받는다(주소에 싣지 않는다) · rec 가 없으면 보내지 않고 FILE_NOT_FOUND · 보관이 지났으면 서버의 FILE_NOT_FOUND(연:RULE-CHAT-REC-FILE · SDK:IMPL-CHAT-API) */
  async fetchRec(msg: ChatMessage): Promise<Blob> {
    if (inHandler()) await nextTick()
    const path = msg.talk?.rec?.path
    if (!path) throw notFound('no recording on this talk')
    return wrap(this.ses.blob(path))
  }

  /** 첨부 — 올리기 세 걸음(만들기 · 바이트 · 끝 — 포스터가 있으면 끝 앞에) 뒤 kind:"file" 메시지 · 올리기가 실패하면 메시지를 보내지 않고 그 실패로 reject · 메시지 재시도는 send 와 같다 · 메시지만 실패했으면 같은 msgId 로 다시 부르면 올리기 없이 메시지만 다시 · w · h 는 동영상 크기(서버가 그림에서 읽은 값이 이긴다)(연:RULE-CHAT-FILE-UPLOAD · 연:RULE-CHAT-FILE-MSG · SDK:IMPL-CHAT-API) */
  async sendFile(spaceId: string, blob: Blob, o: { name?: string; content?: string; msgId?: string; ref?: string; ext?: unknown; poster?: Blob; durationMs?: number; w?: number; h?: number } = {}): Promise<ChatMessage> {
    const userId = await this.me()
    const name = o.name ?? (blob as Blob & { name?: string }).name ?? 'file'
    const msgId = o.msgId ?? this.core.newMsgId(userId)
    const key = JSON.stringify([spaceId, msgId])
    const file = this.uploaded.get(key) ?? await wrap(this.upload(spaceId, blob, name, o))
    this.uploaded.delete(key)
    this.uploaded.set(key, file)
    if (this.uploaded.size > UPLOADED_MAX) this.uploaded.delete(this.uploaded.keys().next().value as string)
    try {
      const m = await wrap(this.core.send(spaceId, o.content ?? name, msgId, userId, { file, ...(o.ref !== undefined ? { ref: o.ref } : {}), ...(o.ext !== undefined ? { ext: o.ext } : {}) }))
      this.uploaded.delete(key)
      return m
    } catch (e) {
      if (e instanceof OxLensError && e.code === Code.FILE_NOT_FOUND.code) this.uploaded.delete(key)
      throw e
    }
  }

  /** 올렸으나 메시지가 아직 안 간 첨부 — 같은 (spaceId · msgId)로 다시 부르면 메시지만 다시 보낸다(새 `file.id` 면 MSG_ID_CONFLICT 다) */
  private readonly uploaded = new Map<string, FileRef>()

  private async upload(spaceId: string, blob: Blob, name: string, o: { poster?: Blob; durationMs?: number; w?: number; h?: number }): Promise<FileRef> {
    const made = (await this.ses.http('POST', '/files', { space_id: spaceId, name, size: blob.size, mime: blob.type || 'application/octet-stream' }, true)) as FileCreateRes
    await this.ses.put(made.upload.url, blob, (made.upload.headers ?? {}) as Record<string, string>)
    if (o.poster) await this.ses.put(`files/${made.id}/poster`, o.poster)
    const done = (await this.ses.http('POST', `/files/${made.id}/done`, undefined, true)) as FileDoneRes
    const [w, h] = done.w !== undefined && done.h !== undefined ? [done.w, done.h] : [o.w, o.h]
    return { id: done.id, name: done.name, size: done.size, mime: done.mime, ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}), ...(o.durationMs !== undefined ? { duration_ms: o.durationMs } : {}), thumb: done.thumb }
  }

  /** 첨부 내려받기 — `files/{id}`(+ `/thumbnail` · `/preview`)를 서버 주소 뒤에 붙여 토큰을 머리로 받는다(주소에 싣지 않는다) · 307 은 따라간다 · file 이 없거나 thumb 가 없는데 variant 면 보내지 않고 FILE_NOT_FOUND(연:RULE-CHAT-FILE-DOWNLOAD · SDK:IMPL-CHAT-API) */
  async fetchFile(msg: ChatMessage, o: { variant?: 'thumbnail' | 'preview' } = {}): Promise<Blob> {
    if (inHandler()) await nextTick()
    const f = msg.file
    if (!f) throw notFound('no file on this message')
    if (o.variant && !f.thumb) throw notFound('no thumbnail for this file')
    return wrap(this.ses.blob(`files/${f.id}${o.variant ? '/' + o.variant : ''}`))
  }

  get enabled(): boolean { return this.core.enabled }
  get spaceList(): Map<string, Space> { return new Map(this.core.spaceList) }

  /** msgId 가 없으면 SDK 가 짓는다(앞이 내 user_id — 접속 전이면 BIND 를 기다린다) · 끝내 실패하면 details.msgId 를 실어 reject */
  async send(spaceId: string, content: string, o: { msgId?: string; ref?: string; ext?: unknown } = {}): Promise<ChatMessage> {
    const userId = await this.me()
    return wrap(this.core.send(spaceId, content, o.msgId ?? this.core.newMsgId(userId), userId, { ...(o.ref !== undefined ? { ref: o.ref } : {}), ...(o.ext !== undefined ? { ext: o.ext } : {}) }))
  }

  /** 고침 — msgId 는 늘 원본 · content · ext 통째 교체(연:RULE-CHAT-EDIT) */
  async edit(spaceId: string, msgId: string, content: string, o: { ext?: unknown } = {}): Promise<void> {
    const userId = await this.me()
    return wrap(this.core.relate(spaceId, 'edit', msgId, this.core.newMsgId(userId), userId, { content, ...(o.ext !== undefined ? { ext: o.ext } : {}) }))
  }

  /** 반응 — keys 는 내 반응 전체 · [] 이면 모두 지움(연:RULE-CHAT-REACT) */
  async react(spaceId: string, msgId: string, keys: readonly string[]): Promise<void> {
    const userId = await this.me()
    return wrap(this.core.relate(spaceId, 'react', msgId, this.core.newMsgId(userId), userId, { keys }))
  }

  /** 지움 — 내 글만(연:RULE-CHAT-DELETE) */
  async delete(spaceId: string, msgId: string): Promise<void> {
    const userId = await this.me()
    return wrap(this.core.relate(spaceId, 'delete', msgId, this.core.newMsgId(userId), userId))
  }

  /** 내 user_id — msgId 앞이 내 user_id 라 접속 전이면 BIND 를 기다린다 */
  private async me(): Promise<string> {
    if (inHandler()) await nextTick()
    if (this.ses.userId === null) await wrap(this.ses.untilActive())
    return this.ses.userId ?? ''
  }

  history(spaceId: string, q: HistoryQuery = {}): Promise<{ messages: ChatMessage[]; more: boolean }> { return act(() => this.core.history(spaceId, q)) }
  spaces(): Promise<Space[]> { return act(() => this.core.spaces()) }
  view(spaceId: string): Promise<void> { return act(() => this.core.view(spaceId)) }
  /** 따라잡기 — 앱이 부른다(SDK 는 스스로 부르지 않는다) · spaceId · t 를 넣고 빼는 것이 곧 고르기(연:RULE-CHAT-CATCHUP) */
  catchup(q: CatchupQuery = {}): Promise<void> { return act(() => this.core.catchup(q)) }

  on(name: 'messages', fn: Fn<[string, ChatMessage[], MessageSource]>): Off
  on(name: 'updates', fn: Fn<[string, ChatMessage[]]>): Off
  on(name: 'spaces', fn: Fn<[Space[]]>): Off
  on(name: 'messages' | 'updates' | 'spaces', fn: Fn<never[]>): Off { return this.core.events.on(name, fn as never) }

  off(name: 'messages' | 'updates' | 'spaces'): void { this.core.events.off(name) }
}

/** 클라이언트 객체 — createClient() 가 유일한 생성 경로 · 세션 · 방 · 발행 · 채팅을 소유한다 */
export class OxLensClient {
  readonly session: Session
  readonly media: Media
  readonly diagnostics: Diagnostics
  readonly chat: Chat
  /** @internal */
  readonly core: Core

  /** @internal */
  constructor(opts: ClientOptions) {
    this.core = new Core(opts)
    this.session = new Session(this.core)
    this.media = new Media(this.core)
    this.diagnostics = new Diagnostics(this.core)
    this.chat = new Chat(this.core)
  }

  get rooms(): Map<string, Room> {
    const m = new Map<string, Room>()
    for (const [id, r] of this.core.rooms) if (!r.closed) m.set(id, roomOf(r))
    return m
  }

  get speakingRoom(): Room | null {
    const id = this.core.rooms.aff.speakingRoom
    const r = id ? this.core.rooms.get(id) : undefined
    return r ? roomOf(r) : null
  }

  get health(): Health { return this.core.health }

  connect(): Promise<void> { return logged(this.core.book, 'client.connect', undefined, () => this.core.connect()) }
  close(): Promise<void> { return logged(this.core.book, 'client.close', undefined, () => this.core.close()) }

  /** 전체 멈춤 — 방마다의 것은 `room.suspended` */
  get suspended(): boolean { return this.core.rooms.suspended }
  /** 이 기기에서 나가고 들리고 보이는 것을 모두 멈춘다 — resolve = 단말에서 막은 때 · 접속 · 방 · 켜 둔 것은 그대로(SDK:RULE-API-SUSPEND) */
  suspend(): Promise<void> { return logged(this.core.book, 'client.suspend', undefined, async () => this.core.rooms.suspend()) }
  /** 전체 멈춤을 푼다 — resolve = 푼 방에서 켜 둔 것이 다시 나가고 들린다 · 접속 · 연결이 복구 중이면 그 결과로 답한다 · 발언권은 다시 잡지 않는다 */
  restore(): Promise<void> { return logged(this.core.book, 'client.restore', undefined, () => this.core.rooms.restore()) }

  join(roomId: string, opts: { mode?: 'listen' | 'talk'; role?: number } = {}): Promise<Room> {
    return logged(this.core.book, 'client.join', { room: roomId, ...(opts.mode ? { mode: opts.mode } : {}) }, async () => roomOf(await wrap(this.core.rooms.join(roomId, opts))))
  }

  setSpeakingRoom(roomId: string | null): Promise<void> { return logged(this.core.book, 'client.setSpeakingRoom', { room: roomId }, () => this.core.rooms.aff.setSpeakingRoom(roomId)) }

  /** 입장 전 미리보기 — 401 이면 SDK 가 새 토큰으로 한 번 다시 부른다 · 못 구하면 auth reject(세션은 그대로) */
  async preview(roomId: string): Promise<RoomPreview> {
    const b = (await wrap(this.core.http('GET', `/rooms/${encodeURIComponent(roomId)}`, undefined, true))) as GetRoomRes
    return {
      roomId: b.room_id, name: b.name, capacity: b.capacity, userCount: b.user_count,
      participants: b.participants.map((m) => ({ userId: m.user_id, role: m.role ?? 255, mode: m.select ? 'talk' : 'listen', participantType: (['user', 'recorder', 'bot'] as const)[m.participant_type] ?? 'user', ...(m.metadata !== undefined ? { metadata: m.metadata } : {}) })),
      mediaCodecs: b.media_codecs, version: b.version,
    }
  }

  /** 방 목록 — 표면은 사용자 어휘(camelCase · SDK:RULE-API-LAYERS) */
  async listRooms(): Promise<RoomInfo[]> {
    const b = (await wrap(this.core.http('GET', '/rooms'))) as { rooms: RoomSummary[] }
    return b.rooms.map((r) => ({ roomId: r.room_id, name: r.name, capacity: r.capacity, userCount: r.user_count, createdAt: r.created_at, rec: r.rec }))
  }

  on(name: 'session', fn: Fn<[SessionInfo]>): Off
  on(name: 'closed', fn: Fn<[{ code: number; name: string; retryable: boolean }]>): Off
  on(name: 'rebuilt', fn: Fn<[]>): Off
  on(name: 'link', fn: Fn<[LinkInfo]>): Off
  on(name: 'speakingRoom', fn: Fn<[Room | null]>): Off
  on(name: 'speakingRoomFailed', fn: Fn<[OxLensError]>): Off
  on(name: 'track', fn: Fn<[Room, RemoteTrack]>): Off
  on(name: 'trackUnreachable', fn: Fn<[Room, RemoteInfo]>): Off
  on(name: 'audioPlayback', fn: Fn<[boolean]>): Off
  on(name: string, fn: Fn<never[]>): Off {
    const f = fn as unknown as Fn<unknown[]>
    // 발언 방 이벤트는 소속(AFF)이 직접 낸다
    const aff = this.core.rooms.aff.events
    if (name === 'speakingRoom') return aff.on('speakingRoom', (id) => { const r = id ? this.core.rooms.get(id) : undefined; f(r ? roomOf(r) : null) })
    if (name === 'speakingRoomFailed') return aff.on('speakingRoomFailed', (x) => f(toError(x)))
    // 재생 허용은 재생(방 목록이 든 Playback)이 직접 낸다
    if (name === 'audioPlayback') return this.core.rooms.playback.events.on('audioPlayback', f)
    return this.core.events.on(name, ((...a: unknown[]) => {
      if (name === 'track') f(roomOf(a[0] as RoomCore), remoteOf(a[1] as RemoteCore))
      else if (name === 'trackUnreachable') f(roomOf(a[0] as RoomCore), a[1])
      else f(...a)
    }) as never)
  }

  once(name: string, fn: Fn<never[]>): Off {
    const off = this.on(name as 'rebuilt', ((...a: never[]) => { off(); (fn as Fn<never[]>)(...a) }) as Fn<[]>)
    return off
  }

  off(name: string): void {
    if (name === 'speakingRoom' || name === 'speakingRoomFailed') this.core.rooms.aff.events.off(name)
    else if (name === 'audioPlayback') this.core.rooms.playback.events.off(name)
    else this.core.events.off(name)
  }
}

export function createClient(opts: ClientOptions): OxLensClient {
  return new OxLensClient(opts)
}
