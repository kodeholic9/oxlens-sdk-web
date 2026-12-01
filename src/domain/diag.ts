// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-DIAG-PROBE · SDK:RULE-DIAG-LOG · SDK:RULE-FLR-MIC-POWER · SDK:RULE-DIAG-STATS · SDK:RULE-DIAG-QUALITY · SDK:RULE-MOD-AREA-MIRROR domain(가로지름 — DIAG) · 연:RULE-AUX-PROBE-NO-INVENT · model: claude-opus-5-5
// 진단 수집(probe 조립 · getStats 주기 · session.quality) — DIAG 는 개념 영역이 아니라 가로지르는 측면이라 영역 디렉터리가 아닌 domain 층 자체에 둔다(SDK:RULE-MOD-AREA-MIRROR).
// 세션 · 방 · 연결 · 발행을 읽기만 하고 소유는 세션(Core.diag)이 한다 — 세션이 만들고 세션 active 동안만 주기를 돌린다.
import type { ProbeResult } from '../internal/wire/ws.js'
import * as Probe from '../internal/probe.js'
import { describe, listDevices, permission, documentTarget } from '../platform/env.js'
import type { Transition } from '../platform/log.js'
import { RING } from '../platform/log.js'
import type { Core } from './ses/core.js'
import type { LinkCore } from './link/core.js'
import type { LocalCore } from './pub/local.js'
import type { RoomCore } from './room/core.js'
import type { RemoteCore } from './trk/remote.js'
import { Every } from '../platform/clock.js'

/** 진단 수집 — probe(TASK) · diagnostics.stats 주기 · 서버별 품질의 최악값 */
export class Diag {
  private readonly statsTimer = new Every()
  private prevNet = new Map<string, Probe.NetSample>()
  /** 지난 probe 뒤 전이 기록 — seq 는 하나씩 오른다 · 링 버퍼와 같은 상한 · 넘친 것은 seq 건너뜀으로 드러난다(SDK:IMPL-DIAG-PROBE transitions) */
  private seq = 0
  private sinceProbe: (Transition & { readonly seq: number })[] = []
  /** 지난 probe 의 재생 요소 current_time — 나아갔나(advancing) 판정 재료 */
  private lastPlayout = new Map<string, number>()

  constructor(private readonly core: Core) {
    core.book.events.on('transition', (t) => this.keep(t))
  }

  private keep(t: Transition): void {
    this.seq += 1
    this.sinceProbe.push({ ...t, seq: this.seq })
    if (this.sinceProbe.length > RING) this.sinceProbe.shift()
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

  /** probe — TASK{request} 를 ACK 한 뒤 조립해 report 로 보낸다 · 모르는 값은 null 로 채우지 않는다 */
  async probeTask(reqId: number): Promise<void> {
    const result = await this.probe()
    this.core.events.emit('probe', result)
    this.core.sig.request('TASK', { phase: 'report', req_id: reqId, type: 'probe', result }).catch(() => undefined)
  }

  /**
   * probe result 조립(SDK:IMPL-DIAG-PROBE 분담 표) — 못 모은 칸은 뺀다 · state 는 늘 싣는다 ·
   * ★수집 자체가 던지면 그것만(error 하나 — 반쯤 모은 칸을 섞지 않는다).
   */
  async probe(): Promise<ProbeResult> {
    const core = this.core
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
        sub.push(...this.subTracks(l, mine))
        pub.push(...Probe.outbound(mine).map((row) => this.pubRow(l.server, row, matched)))
      }
      for (const t of core.media.tracks) if (!matched.has(t) && !t.ended) pub.push(sendState(t))
      const seen = new Set(sub.map((x) => x['track_id']).filter((x) => typeof x === 'string'))
      for (const room of core.rooms.values()) for (const remote of room.trk.remotes.values()) if (!remote.ended && !seen.has(remote.id)) sub.push(this.recvState(room, remote))
      if (pub.length) r.pub_tracks = pub
      if (sub.length) r.sub_tracks = sub
      const env = describe()
      if (env) r.env = env
      const devices = await listDevices()
      if (devices) r.devices = devices.map((d) => ({ kind: d.kind, label: d.label, groupId: d.groupId }))
      const perms = { microphone: await permission('microphone'), camera: await permission('camera') }
      if (perms.microphone !== 'unknown' || perms.camera !== 'unknown') r.permissions = perms
      const play = core.rooms.playback
      const audio: Record<string, unknown> = { playback_allowed: play.allowed }
      if (play.sink !== null) audio['sink_id'] = play.sink
      const state: Record<string, unknown> = {
        session: core.sessionState,
        rooms: [...core.rooms.values()].map((x) => ({ room_id: x.id, state: x.state, floor: x.floor.phase, mic: x.floor.mic, link: x.link?.state ?? null, audio: x.trk.audio })),
        links: [...core.links.values()].map((l) => l.info()),
        pub_room: core.rooms.aff.speakingRoom,
        audio,
      }
      const doc = documentTarget()
      if (doc) state['page'] = { visibility: doc.visibilityState }
      r.state = state
      if (reports.length) r.network = Probe.network(reports)
      if (this.sinceProbe.length) { r.transitions = this.sinceProbe; this.sinceProbe = [] }
      return r
    } catch (e) {
      return { error: String(e) }
    }
  }

  /** 받는 트랙 — 그 서버 수신 통계에 track_id(줄 mid 로 찾는다)와 ★마지막으로 요청한 레이어 상한(spatial · temporal · paused — 요청한 적 없으면 칸 없음)을 붙인다 */
  private subTracks(l: LinkCore, reports: RTCStatsReport[]): Record<string, unknown>[] {
    const rooms = this.core.roomsOn(l.server)
    return Probe.inbound(reports).map((row) => {
      const out: Record<string, unknown> = { ...row }
      const mid = row['mid']
      if (typeof mid !== 'string') return out
      for (const room of rooms) {
        const remote = [...room.trk.remotes.values()].find((x) => x.row?.mid === mid)
        if (!remote) continue
        out['track_id'] = remote.id
        Object.assign(out, this.recvState(room, remote))
        break
      }
      return out
    })
  }

  /** 받는 트랙 하나의 SDK 쪽 상태 — 마지막 요청값 · 요청의 주체 · 까닭 · 붙인 요소 · 재생 요소 · ★줄이 없으면(멈춤 · 쉼 · 밀림) 그 까닭(getStats 줄이 없어도 낸다 — 멈춘 동안이 진단의 자리다) */
  private recvState(room: RoomCore, remote: RemoteCore): Record<string, unknown> {
    const out: Record<string, unknown> = { track_id: remote.id, kind: remote.kind }
    if (remote.userId !== undefined) out['user_id'] = remote.userId
    const asked = room.trk.sub.asked.get(remote.id)
    if (asked?.spatial !== undefined) out['spatial'] = asked.spatial
    if (asked?.temporal !== undefined) out['temporal'] = asked.temporal
    if (asked?.paused !== undefined) out['paused'] = asked.paused
    if (remote.lastAsk) out['ask'] = remote.lastAsk
    const gone = remote.rowGoneWhy
    if (gone) out['row'] = gone
    const view = remote.view()
    if (view) out['view'] = view
    const pl = remote.playout()
    if (pl) {
      const before = this.lastPlayout.get(remote.id)
      this.lastPlayout.set(remote.id, pl.current_time)
      out['playout'] = before === undefined ? pl : { ...pl, advancing: pl.current_time > before }
    }
    return out
  }

  /** 보내는 줄 하나에 그 발행의 송신 상태 — 줄 mid 로 그 서버의 발행을 찾는다(못 찾으면 줄 그대로) */
  private pubRow(server: string, row: Record<string, unknown>, matched: Set<LocalCore>): Record<string, unknown> {
    const mid = row['mid']
    if (typeof mid !== 'string') return row
    const t = [...this.core.media.tracks].find((x) => x.sfuId === server && x.slot?.transceiver?.mid === mid)
    if (!t) return row
    matched.add(t)
    return { ...row, ...sendState(t) }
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

/** 발행 하나의 송신 상태(SDK:IMPL-DIAG-PROBE pub_tracks 송신 상태) — 모르는 칸은 뺀다 */
export function sendState(t: LocalCore): Record<string, unknown> {
  const o: Record<string, unknown> = { kind: t.kind, source: t.source, duplex: t.duplex, gate: t.gateOpen ? 'open' : 'closed', capture: t.capture }
  if (t.trackId !== null) o['track_id'] = t.trackId
  if (t.duplex === 'half' && t.kind === 'audio') {
    const f = [...t.media.floorsOn(t.sfuId)][0]
    if (f) o['mic'] = f.mic
    else if (t.cold) o['mic'] = 'cold'
  }
  const m = t.mediaStreamTrack
  if (m) {
    if (m.label) o['device_label'] = m.label
    const set = typeof m.getSettings === 'function' ? m.getSettings() : {}
    if (set.deviceId) o['device_id'] = set.deviceId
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

