// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-DIAG-PROBE · SDK:RULE-DIAG-LOG · SDK:RULE-DIAG-FRAMES · SDK:RULE-DIAG-EVENTS · SDK:RULE-FLR-MIC-POWER · SDK:RULE-DIAG-STATS · SDK:RULE-DIAG-QUALITY · SDK:RULE-MOD-AREA-MIRROR domain(가로지름 — DIAG) · 연:RULE-AUX-PROBE-NO-INVENT · model: claude-opus-5-5
// 진단 수집(probe 조립 · getStats 주기 · session.quality) — DIAG 는 개념 영역이 아니라 가로지르는 측면이라 영역 디렉터리가 아닌 domain 층 자체에 둔다(SDK:RULE-MOD-AREA-MIRROR).
// 세션 · 방 · 연결 · 발행을 읽기만 하고 소유는 세션(Core.diag)이 한다 — 세션이 만들고 세션 active 동안만 주기를 돌린다.
import type { ProbeResult } from '../internal/wire/ws.js'
import * as Probe from '../internal/probe.js'
import { describe, documentTarget, DeviceCache } from '../platform/env.js'
import type { Transition } from '../platform/log.js'
import { RING } from '../platform/log.js'
import type { Core } from './ses/core.js'
import type { LinkCore } from './link/core.js'
import type { LocalCore } from './pub/local.js'
import type { RoomCore } from './room/core.js'
import type { RemoteCore } from './trk/remote.js'
import { Every, wall, sleep } from '../platform/clock.js'
import { FrameTap, type FrameRec } from '../platform/frametap.js'
import { hardwareInfo, PageWatch, type PageEvent } from '../platform/device.js'
import { framesSummary, loopback } from '../internal/probe.js'

/** 부르는 쪽 커서(연:RULE-AUX-PROBE-PARAMS) — 앞서 받은 결과의 last_seq · clock.start */
export interface ProbeSince { readonly seq?: number; readonly at?: number }

/** 커서 없이 부르면 사건 칸은 최근 이만큼 · 구간 칸은 최근 이만큼(SDK:IMPL-DIAG-PROBE) */
export const RECENT = 50
export const RECENT_MS = 5000
const TALK_KEEP = 50
const PAGE_KEEP = 200
const PLAYOUT_SAMPLES = 16

type Seq<T> = T & { readonly seq: number }

/** 부르는 쪽 커서로 고른다 — 커서 뒤 것 · 커서가 없으면 최근 RECENT */
export function afterCursor<T extends { readonly seq: number }>(list: readonly T[], seq: number | undefined): T[] {
  return seq === undefined ? list.slice(-RECENT) : list.filter((x) => x.seq > seq)
}

/** 커서를 지금 값에 맞춘다 — 클라 지금보다 앞선 커서(다른 세션 · 다시 지은 클라)는 없는 것으로(연:RULE-AUX-PROBE-PARAMS 맞지 않는 커서) */
export function cursor(p: ProbeSince | undefined, lastSeq: number, now: number): { seq: number | undefined; from: number; at: number | undefined } {
  const seq = typeof p?.seq === 'number' && p.seq >= 0 && p.seq <= lastSeq ? p.seq : undefined
  const at = typeof p?.at === 'number' && p.at <= now ? p.at : undefined
  return { seq, from: at ?? now - RECENT_MS, at }
}

/** 재생 요소가 나아갔나 — 구간 시작 무렵(그 시각 이전의 마지막) 표본과 견준다 · 커서가 없으면 마지막 표본 */
export function advanced(samples: readonly { at: number; t: number }[], at: number | undefined, cur: number): boolean | undefined {
  const base = at === undefined ? samples[samples.length - 1] : [...samples].reverse().find((x) => x.at <= at) ?? samples[0]
  return base === undefined ? undefined : cur > base.t
}

/** 말 단위 결과 하나(SDK:RULE-DIAG-FRAMES — talks[] · talk 사건) */
export interface Talk { readonly dir: 'tx' | 'rx'; readonly room_id: string; readonly from: number; readonly to: number; readonly speaker?: string; readonly frames: Record<string, unknown>; readonly dtx_frames?: number; readonly loopback?: ReturnType<typeof loopback> }

const TX_AFTER_MS = 300
const RX_BEFORE_MS = 200
const RX_AFTER_MS = 1000
const SETTLE_MS = 1200

/** 진단 수집 — probe(TASK) · diagnostics.stats 주기 · 서버별 품질의 최악값 */
export class Diag {
  private readonly statsTimer = new Every()
  private prevNet = new Map<string, Probe.NetSample>()
  /** 사건 차례 하나 — 전이 · 말 · 문서 사건이 나눠 쓴다 · 하나씩 오른다(연:AUX.type.ProbeResult last_seq) · ★probe 가 비우지 않는다(부르는 쪽마다 커서가 따로다) */
  private seq = 0
  private trans: Seq<Transition>[] = []
  private talks: Seq<Talk>[] = []
  private pageEvents: PageEvent[] = []
  /** 재생 요소 current_time 표본 — probe 마다 하나 · 최근 16(advancing 은 부르는 쪽 구간 시작 무렵 표본과 견준다) */
  private readonly playoutAt = new Map<string, { at: number; t: number }[]>()
  /** 프레임 통과 변환(SDK:RULE-DIAG-FRAMES) — 세션이 쥔다 · 연결이 송수신을 건다 */
  readonly frames: FrameTap
  private readonly page = new PageWatch((type, detail) => this.pagePush(type, detail))
  /** 장치 목록 · 권한 — 모아 둔 값(장치 바뀜 · 권한 바뀜 때만 다시 묻는다) */
  private readonly devs = new DeviceCache()
  /** 보내는 장치 트랙의 적용 설정 — 앞서 본 값(바뀌면 SDK.settings 전이) */
  private readonly lastSettings = new WeakMap<MediaStreamTrack, Record<string, unknown>>()
  private hardware: Record<string, unknown> | null = null
  private hardwareAsked = false
  private readonly watched = new WeakSet<RoomCore>()
  private readonly lastTx = new Map<string, FrameRec[]>()

  constructor(private readonly core: Core) {
    this.frames = new FrameTap(core.cfg.frameTap)
    core.book.events.on('transition', (t) => this.keep(t))
    core.rooms.playback.onVisibility = (state) => this.page.note('visibilitychange', { state })
  }

  /** 문서 사건 리스너 — 세션 리스너와 같이 connect() 에 달고 close() 에 뗀다(SDK:RULE-API-HANDLES) */
  watchPage(on: boolean): void {
    if (on) this.page.start()
    else this.page.stop()
  }

  pageEvent(type: string): void { this.page.note(type) }

  private pagePush(type: string, detail?: Record<string, unknown>): void {
    this.seq += 1
    this.pageEvents.push(detail ? { seq: this.seq, at: wall(), type, detail } : { seq: this.seq, at: wall(), type })
    if (this.pageEvents.length > PAGE_KEEP) this.pageEvents.shift()
  }

  private keep(t: Transition): void {
    this.seq += 1
    this.trans.push({ ...t, seq: this.seq })
    if (this.trans.length > RING) this.trans.shift()
    if (t.layer === 'ROOM' && t.to === 'JOINED') { const r = this.core.rooms.get(t.key); if (r) this.watchRoom(r) }
  }

  /** 방 하나의 말 경계 — 내 발언권 has_permission(보낸 말) · 남이 화자(받은 말) · 끝나고 1.2초 뒤 talk 하나 */
  private watchRoom(room: RoomCore): void {
    if (this.watched.has(room) || !this.frames.on) return
    this.watched.add(room)
    let txFrom: number | null = null
    let rx: { from: number; speaker: string } | null = null
    room.floor.events.on('state', (st) => {
      const now = wall()
      if (st.phase === 'has_permission' && txFrom === null) txFrom = now
      else if (st.phase !== 'has_permission' && txFrom !== null) {
        const from = txFrom
        txFrom = null
        void sleep(TX_AFTER_MS + 200).then(() => this.endTx(room, from, now))
      }
    })
    room.floor.events.on('speaker', (e) => {
      const now = wall()
      const me = this.core.userId
      if (rx && e.userId !== rx.speaker) {
        const t = rx
        rx = null
        void sleep(SETTLE_MS).then(() => this.endRx(room, t.from, now, t.speaker))
      }
      if (e.userId && e.userId !== me && !rx) rx = { from: now, speaker: e.userId }
    })
  }

  private sendersOf(room: RoomCore): RTCRtpSender[] {
    return [...this.core.media.tracks].filter((t) => t.kind === 'audio' && t.sfuId === room.sfuId).map((t) => t.slot?.transceiver?.sender).filter((x): x is RTCRtpSender => !!x)
  }

  private slotReceivers(room: RoomCore): RTCRtpReceiver[] {
    return [...room.trk.remotes.values()].filter((r) => r.type === 'slot' && r.kind === 'audio' && r.receiver).map((r) => r.receiver as RTCRtpReceiver)
  }

  private endTx(room: RoomCore, from: number, to: number): void {
    const all = this.frames.framesBy('tx', 'audio', from, to + TX_AFTER_MS, this.sendersOf(room))
    const sent = all.filter((f) => f.bytes > 0)
    this.lastTx.set(room.id, sent)
    this.pushTalk({ dir: 'tx', room_id: room.id, from, to, frames: framesSummary(sent, 'audio'), dtx_frames: all.length - sent.length })
  }

  private endRx(room: RoomCore, from: number, to: number, speaker: string): void {
    const got = this.frames.framesBy('rx', 'audio', from - RX_BEFORE_MS, to + RX_AFTER_MS, this.slotReceivers(room))
    const mine = this.lastTx.get(room.id)
    const lb = mine ? loopback(mine, got) : null
    this.pushTalk(lb ? { dir: 'rx', room_id: room.id, from, to, speaker, frames: framesSummary(got, 'audio'), loopback: lb } : { dir: 'rx', room_id: room.id, from, to, speaker, frames: framesSummary(got, 'audio') })
  }

  private pushTalk(t: Talk): void {
    this.seq += 1
    const x = { ...t, seq: this.seq }
    this.talks.push(x)
    if (this.talks.length > TALK_KEEP) this.talks.shift()
    this.core.events.emit('talk', x)
  }

  /** getStats 주기는 세션이 active 인 동안만 돈다 */
  sessionActive(on: boolean): void {
    const ms = this.core.cfg.statsIntervalMs
    if (on && !this.statsTimer.armed && ms > 0) this.statsTimer.start(ms, () => void this.stats())
    if (!on) this.stop()
  }

  stop(): void {
    this.statsTimer.stop()
  }

  /** 세션이 닫힐 때 — 통과 변환 일꾼 · 문서 사건을 내린다 */
  close(): void {
    this.stop()
    this.frames.close()
    this.page.stop()
    this.devs.stop()
  }

  /** probe — TASK{request} 를 ACK 한 뒤 조립해 report 로 보낸다 · params 의 커서는 부르는 쪽 것(연:RULE-AUX-PROBE-PARAMS) · 모르는 값은 null 로 채우지 않는다 */
  async probeTask(reqId: number, params?: unknown): Promise<void> {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const result = await this.probe({ ...(typeof p['since_seq'] === 'number' ? { seq: p['since_seq'] } : {}), ...(typeof p['since_at'] === 'number' ? { at: p['since_at'] } : {}) })
    this.core.events.emit('probe', result)
    this.core.sig.request('TASK', { phase: 'report', req_id: reqId, type: 'probe', result }).catch(() => undefined)
  }

  /**
   * probe result 조립(SDK:IMPL-DIAG-PROBE 분담 표) — 못 모은 칸은 뺀다 · state 는 늘 싣는다 ·
   * ★수집 자체가 던지면 그것만(error 하나 — 반쯤 모은 칸을 섞지 않는다).
   */
  async probe(by?: ProbeSince): Promise<ProbeResult> {
    const core = this.core
    const now = wall()
    const cur = cursor(by, this.seq, now)
    const since = cur.from
    for (const room of core.rooms.values()) this.watchRoom(room)
    try {
      const r: { -readonly [K in keyof ProbeResult]: ProbeResult[K] } = {}
      const reports: RTCStatsReport[] = []
      const sub: Record<string, unknown>[] = []
      const pub: Record<string, unknown>[] = []
      const matched = new Set<LocalCore>()
      for (const l of core.links.values()) {
        if (!l.peer) continue
        const mine = await l.peer.stats()
        reports.push(...mine)
        sub.push(...this.subTracks(l, mine, since, now, cur.at))
        pub.push(...Probe.outbound(mine).map((row) => this.pubRow(l.server, row, matched, since, now)))
      }
      for (const t of core.media.tracks) if (!matched.has(t) && !t.ended) pub.push(this.sendRow(t))
      const seen = new Set(sub.map((x) => x['track_id']).filter((x) => typeof x === 'string'))
      for (const room of core.rooms.values()) for (const remote of room.trk.remotes.values()) if (!remote.ended && !seen.has(remote.id)) sub.push(this.recvState(room, remote, since, now, cur.at))
      if (pub.length) r.pub_tracks = pub
      if (sub.length) r.sub_tracks = sub
      const env = describe()
      if (env) r.env = env
      const { devices, perms } = await this.devs.get()
      if (devices) r.devices = devices
      if (perms.microphone !== 'unknown' || perms.camera !== 'unknown') r.permissions = perms
      const play = core.rooms.playback
      const audio: Record<string, unknown> = { playback_allowed: play.allowed }
      if (play.sink !== null) audio['sink_id'] = play.sink
      const state: Record<string, unknown> = {
        session: core.sessionState,
        rooms: [...core.rooms.values()].map((x) => ({ room_id: x.id, state: x.state, floor: x.floor.phase, mic: x.floor.mic, link: x.link?.state ?? null, audio: x.trk.audio, suspended: x.suspended })),
        links: [...core.links.values()].map((l) => l.info()),
        pub_room: core.rooms.aff.speakingRoom,
        suspended: core.rooms.suspended,
        audio,
      }
      const doc = documentTarget()
      if (doc) state['page'] = { visibility: doc.visibilityState }
      r.state = state
      if (reports.length) {
        const net: Record<string, unknown> = { ...Probe.network(reports) }
        const p = Probe.paths(reports)
        if (p.length) net['paths'] = p
        r.network = net
      }
      // ★사건 칸 · last_seq 는 같은 순간에 자른다 — 조립(await) 동안 든 사건을 싣고 last_seq 가 그 앞이면 다음 커서가 그것을 다시 싣는다(3층 BOT-DIAG-01 실측 · 20261202)
      const lastSeq = this.seq
      const tr = afterCursor(this.trans, cur.seq)
      if (tr.length) r.transitions = tr
      const tk = afterCursor(this.talks, cur.seq)
      if (tk.length) r.talks = tk
      const page = afterCursor(this.pageEvents, cur.seq)
      if (page.length) r.page_events = page
      const acts = this.core.book.actions()
      if (acts.length) r.actions = acts.map((a) => ({ ...a }))
      if (!this.hardwareAsked) { this.hardwareAsked = true; this.hardware = await hardwareInfo().catch(() => null) }
      if (this.hardware) r.hardware = this.hardware
      r.last_seq = lastSeq
      r.clock = { start: now, end: wall() }
      return r
    } catch (e) {
      return { error: String(e) }
    }
  }

  /** 받는 트랙 — 그 서버 수신 통계에 track_id(줄 mid 로 찾는다)와 ★마지막으로 요청한 레이어 상한(spatial · temporal · paused — 요청한 적 없으면 칸 없음)을 붙인다 */
  private subTracks(l: LinkCore, reports: RTCStatsReport[], since: number, now: number, at: number | undefined): Record<string, unknown>[] {
    const rooms = this.core.roomsOn(l.server)
    return Probe.inbound(reports).map((row) => {
      const out: Record<string, unknown> = { ...row }
      const mid = row['mid']
      if (typeof mid !== 'string') return out
      for (const room of rooms) {
        const remote = [...room.trk.remotes.values()].find((x) => x.row?.mid === mid)
        if (!remote) continue
        out['track_id'] = remote.id
        Object.assign(out, this.recvState(room, remote, since, now, at))
        if (this.frames.tapped(remote.receiver)) out['frames'] = framesSummary(this.frames.framesOf(remote.receiver, since, now), remote.kind)
        else { const off = this.frames.offWhy(remote.receiver); if (off) out['frames_off'] = off }
        break
      }
      return out
    })
  }

  /** 받는 트랙 하나의 SDK 쪽 상태 — 마지막 요청값 · 요청의 주체 · 까닭 · 붙인 요소 · 재생 요소 · ★줄이 없으면(멈춤 · 쉼 · 밀림) 그 까닭(getStats 줄이 없어도 낸다 — 멈춘 동안이 진단의 자리다) */
  private recvState(room: RoomCore, remote: RemoteCore, since: number, now: number, at: number | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = { track_id: remote.id, kind: remote.kind }
    if (remote.userId !== undefined) out['user_id'] = remote.userId
    const asked = room.trk.sub.lastAsked(remote.id)
    if (asked?.spatial !== undefined) out['spatial'] = asked.spatial
    if (asked?.temporal !== undefined) out['temporal'] = asked.temporal
    if (asked?.paused !== undefined) out['paused'] = asked.paused
    if (remote.lastAsk) out['ask'] = remote.lastAsk
    const gone = remote.rowGoneWhy
    if (gone) out['row'] = gone
    const view = remote.view(since)
    if (view) out['view'] = view
    const pl = remote.playout()
    if (pl) {
      const list = this.playoutAt.get(remote.id) ?? []
      const adv = advanced(list, at, pl.current_time)
      list.push({ at: now, t: pl.current_time })
      if (list.length > PLAYOUT_SAMPLES) list.shift()
      this.playoutAt.set(remote.id, list)
      out['playout'] = adv === undefined ? pl : { ...pl, advancing: adv }
    }
    return out
  }

  /** 보내는 줄 하나에 그 발행의 송신 상태 — 줄 mid 로 그 서버의 발행을 찾는다(못 찾으면 줄 그대로) */
  private pubRow(server: string, row: Record<string, unknown>, matched: Set<LocalCore>, since: number, now: number): Record<string, unknown> {
    const mid = row['mid']
    if (typeof mid !== 'string') return row
    const t = [...this.core.media.tracks].find((x) => x.sfuId === server && x.slot?.transceiver?.mid === mid)
    if (!t) return row
    matched.add(t)
    const out = { ...row, ...this.sendRow(t) }
    const sender = t.slot?.transceiver?.sender
    if (this.frames.tapped(sender) && !('frames' in out)) {
      const fs = this.frames.framesOf(sender, since, now)
      const own = fs.filter((f) => f.ssrc !== null && f.ssrc === row['ssrc'])
      out['frames'] = framesSummary(own.length ? own : fs, t.kind)
    } else if (!('frames' in out)) { const off = this.frames.offWhy(sender); if (off) out['frames_off'] = off }
    return out
  }

  /** 송신 상태 + 적용 설정이 앞서 본 값과 다르면 SDK.settings 전이(바뀐 칸 이름) */
  private sendRow(t: LocalCore): Record<string, unknown> {
    const o = sendState(t)
    const st = o['settings'] as Record<string, unknown> | undefined
    const m = t.mediaStreamTrack
    if (st && m) {
      const before = this.lastSettings.get(m)
      this.lastSettings.set(m, st)
      const changed = before ? Object.keys({ ...before, ...st }).filter((k) => before[k] !== st[k]) : []
      if (changed.length) this.core.book.record('PUB', `${t.kind}:${t.source}`, changed.map((k) => `${k}=${String(before?.[k])}`).join(','), changed.map((k) => `${k}=${String(st[k])}`).join(','), 'SDK.settings', 'changed')
    }
    return o
  }

  /** getStats 주기 — diagnostics.stats · session.quality(여러 서버면 최악값) */
  async stats(): Promise<void> {
    const core = this.core
    if (core.ses.cs !== 'ACTIVE') return
    let q: Probe.Quality = 'excellent'
    const out: Record<string, unknown> = {}
    for (const l of core.links.values()) {
      if (!l.peer) continue
      const reports = await l.peer.stats()
      const cur = Probe.network(reports)
      q = Probe.worst(q, Probe.grade(this.prevNet.get(l.server) ?? null, cur, l.state === 'up' || l.state === 'connecting', core.cfg.quality))
      this.prevNet.set(l.server, cur)
      out[l.server] = { pub: Probe.outbound(reports), sub: Probe.inbound(reports), network: cur }
    }
    core.events.emit('stats', out)
    if (q !== core.quality) { core.quality = q; core.surface() }
  }
}

/** 보내는 음성 장치 트랙의 적용 설정 — getSettings() 이름 그대로(SDK:IMPL-DIAG-PROBE settings) */
const AUDIO_SETTINGS = ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'voiceIsolation', 'sampleRate', 'sampleSize', 'channelCount', 'latency'] as const

/** 발행 하나의 송신 상태(SDK:IMPL-DIAG-PROBE pub_tracks 송신 상태) — 모르는 칸은 뺀다 */
export function sendState(t: LocalCore): Record<string, unknown> {
  const o: Record<string, unknown> = { kind: t.kind, source: t.source, duplex: t.duplex, gate: t.gateOpen ? 'open' : 'closed', capture: t.power }
  if (t.trackId !== null) o['track_id'] = t.trackId
  if (t.duplex === 'half' && t.kind === 'audio') {
    const f = [...t.media.floorsOn(t.sfuId)][0]
    if (f) o['mic'] = f.mic
    else if (t.cold) o['mic'] = 'cold'
  }
  const m = t.mediaStreamTrack
  if (m) {
    if (m.label) o['device_label'] = m.label
    const set = (typeof m.getSettings === 'function' ? m.getSettings() : {}) as Record<string, unknown>
    if (set['deviceId']) o['device_id'] = set['deviceId']
    if (t.kind === 'audio') {
      const applied: Record<string, unknown> = {}
      for (const k of AUDIO_SETTINGS) if (set[k] !== undefined && set[k] !== null) applied[k] = set[k]
      if (Object.keys(applied).length) o['settings'] = applied
    }
    o['track_state'] = { ready_state: m.readyState, muted: m.muted, enabled: m.enabled }
  }
  if (t.lastWarm) {
    const w: Record<string, unknown> = { at: t.lastWarm.at, ms: t.lastWarm.ms }
    if (t.lastWarm.label) w['device_label'] = t.lastWarm.label
    if (t.lastWarm.deviceId) w['device_id'] = t.lastWarm.deviceId
    o['warm'] = w
  }
  return o
}

