// author: kodeholic (powered by Claude)
// SDK:IMPL-LINK-PROJECTION — 연결(LINK) 영역 1층. 위가 지은 연결 클라 상태기 둘레의 손 결합(입구 표 · 효과 표 · 이음매 · 손잡이)을 잰다.
// ★입구는 위 결합(link_binding)의 ENTRY 를 지나는지 · 효과는 결합 plan() 이 낸 대로 SDK 가 하는지를 LINK 단위(SD-ENTRY-LINK-* · SD-EFFECT-LINK-* · K-sym-IMPL-LINK-PROJECTION-*)마다 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · ★진짜 PeerLink(internal/link/transport) 위에 가짜 RTCPeerConnection(이 파일 — platform/webrtc 가 부르는 전역).
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { SA, SB, up, joinBody, joinFrame, leaveFrame, note, mem, fakeTrack, BIND_OK, httpMock, TCODECS, type Rig } from './_rig.js'
import { DC_OFFER } from './_fixtures.js'
import * as LINK from '../src/domain/gen/link_client.js'
import * as LB from '../src/domain/gen/link_binding.js'
import { DEFAULTS } from '../src/domain/gen/sdk_defaults.js'
import * as SES from '../src/domain/gen/session_client.js'
import { settle } from '../src/domain/defaults.js'
import * as FC from '../src/internal/wire/floor_codec.js'
import * as Mbcp from '../src/internal/flr/mbcp.js'
import { codecBlocked } from '../src/domain/trk/remote.js'
import { answeredVideo, refusedVideo } from '../src/internal/link/sdp.js'
import { worstIce } from '../src/internal/link/transport.js'
import { LocalCore } from '../src/domain/pub/local.js'
import { Op, type MlineEntry, type TrackEntry, type ServerConfig, type SubCodecs } from '../src/internal/wire/ws.js'
import type { LinkCore, LinkInfo } from '../src/domain/link/core.js'
import type { Room, RemoteTrack } from '../src/index.js'

test('연:RACE-LINK-STALE-SUSPECT — ICE 가 스스로 회복한 뒤 닿은 같은 세대의 suspect 는 복구를 한 번 더 시작한다(받아들인다 — 쓸데없는 ICE 재시작 한 번)', () => {
  let s = LINK.initial()
  s = LINK.iceDisc(s, false).s
  assert.equal(s.ls, 'WAIT')
  s = LINK.iceBack(s)!.s
  assert.equal(s.ls, 'OK', 'ICE 가 스스로 풀렸다 — 재시작이 없어 세대(ufrag)는 그대로다')
  const late = LINK.linkEvent(s, { ufrag: s.gen })
  assert.equal(late.label, 'LINK.C.OK.link_event', '흔들리던 때 낸 suspect 가 세대 견주기를 지난다')
  assert.deepEqual(late.out, [{ ws: 'HEARTBEAT', part: 'req' }])
  const alive = LINK.hbRes(late.s, {})
  assert.deepEqual(alive.out, [{ ws: 'ICE_RESTART', part: 'req' }], '멀쩡한 연결에 ICE 재시작 한 번')
  assert.equal(alive.s.dc, true, 'DTLS · 발언권 채널은 그대로다')
  assert.equal(alive.s.assoc, true)
  const older = LINK.linkEvent({ ...s, gen: s.gen + 1 }, { ufrag: s.gen })
  assert.equal(older.label, 'LINK.C.any.link_event_stale', 'ICE 재시작을 거친 세대의 옛 suspect 는 버린다 — 세대가 가르는 것은 이것뿐이다')
})

// ══ 가짜 RTCPeerConnection — platform/webrtc.createPeerConnection 이 부르는 전역 ════════════════

type Desc = { type: string; sdp?: string }

class FakeDC {
  /** 만든 시각(ms) — 다시 열기 시도 시각을 잰다 */
  readonly at = performance.now()
  readyState: RTCDataChannelState = 'connecting'
  binaryType = 'blob'
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor(readonly label: string, readonly init: RTCDataChannelInit) {}
  open(): void { this.readyState = 'open'; this.onopen?.() }
  /** 브라우저가 채널을 닫았다 */
  drop(): void { this.readyState = 'closed'; this.onclose?.() }
  close(): void { this.readyState = 'closed' }
  send(): void { /* 보낸 것은 재지 않는다 */ }
}

class FakeSctp {
  state: RTCSctpTransportState = 'connected'
  onstatechange: (() => void) | null = null
  readonly transport = { state: 'connected' as RTCDtlsTransportState, onstatechange: null as (() => void) | null }
  set(s: RTCSctpTransportState): void { this.state = s; this.onstatechange?.() }
  dtls(s: RTCDtlsTransportState): void { this.transport.state = s; this.transport.onstatechange?.() }
}

interface FakeTr { mid: string | null; direction: string; receiver: { track: unknown; getStats(): Promise<unknown> }; sender: object }

class FakePC {
  static made: FakePC[] = []
  /** 다음 setRemoteDescription 몇 번을 깬다(협상 실패 주입) */
  static failNext = 0
  /** 걸어 두면 setRemoteDescription 이 이것을 기다린다(협상을 진행 중에 붙잡는다) */
  static gate: Promise<void> | null = null
  iceConnectionState: RTCIceConnectionState = 'new'
  signalingState: RTCSignalingState = 'stable'
  localDescription: Desc | null = null
  remoteDescription: Desc | null = null
  oniceconnectionstatechange: (() => void) | null = null
  ontrack: (() => void) | null = null
  sctp: FakeSctp | null = null
  closed = false
  readonly dcs: FakeDC[] = []
  readonly trs: FakeTr[] = []
  readonly offers: (RTCOfferOptions | undefined)[] = []
  readonly remotes: Desc[] = []
  constructor() { FakePC.made.push(this) }
  createDataChannel(label: string, init: RTCDataChannelInit): FakeDC { const d = new FakeDC(label, init); this.dcs.push(d); return d }
  addTransceiver(kind: string, init: { direction?: string }): FakeTr {
    const t: FakeTr = { mid: null, direction: init.direction ?? 'sendrecv', receiver: { track: fakeTrack(kind), getStats: async () => new Map() }, sender: {} }
    this.trs.push(t)
    return t
  }
  getTransceivers(): FakeTr[] { return this.trs }
  async createOffer(o?: RTCOfferOptions): Promise<Desc> { this.offers.push(o); return { type: 'offer', sdp: DC_OFFER } }
  async createAnswer(): Promise<Desc> { return { type: 'answer', sdp: this.remoteDescription?.sdp ?? '' } }
  async setLocalDescription(d: Desc): Promise<void> {
    if (d.type === 'rollback') { this.signalingState = 'stable'; return }
    this.localDescription = d
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'
  }
  async setRemoteDescription(d: Desc): Promise<void> {
    if (FakePC.gate) await FakePC.gate
    if (FakePC.failNext > 0) { FakePC.failNext--; throw new Error('주입한 협상 실패') }
    this.remoteDescription = d
    this.remotes.push(d)
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'
    this.sctp ??= new FakeSctp()
    if (d.type !== 'offer') return
    // 서버 offer 의 절마다 수신 트랜시버(브라우저가 만든다)
    let kind = ''
    for (const l of (d.sdp ?? '').split('\r\n')) {
      if (l.startsWith('m=')) kind = l.slice(2).split(' ')[0]!
      const mid = l.startsWith('a=mid:') ? l.slice(6) : null
      if (mid !== null && kind !== 'application' && !this.trs.some((t) => t.mid === mid)) this.trs.push({ mid, direction: 'recvonly', receiver: { track: fakeTrack(kind), getStats: async () => new Map() }, sender: {} })
    }
  }
  async getStats(): Promise<Map<string, unknown>> { return new Map() }
  close(): void { this.closed = true; this.signalingState = 'closed' }
  ice(s: RTCIceConnectionState): void { this.iceConnectionState = s; this.oniceconnectionstatechange?.() }
}

;(globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC

// ══ 받침 ═══════════════════════════════════════════════════════════════

/** 위 결합 ENTRY 의 입구마다 불린 인자(상태 뒤) · 돌려준 걸음 — SDK 사건이 결합 코드를 지났나 · plan() 이 무엇을 냈나를 잰다 */
function spyOn(): { calls: Record<string, unknown[][]>; steps: Record<string, (LINK.Step | null)[]>; n(k: string): number; reset(): void; restore(): void } {
  const E = LB.ENTRY as unknown as Record<string, (...a: unknown[]) => LINK.Step | null>
  const saved = { ...E }
  const calls: Record<string, unknown[][]> = {}
  const steps: Record<string, (LINK.Step | null)[]> = {}
  const reset = (): void => { for (const k of Object.keys(saved)) { calls[k] = []; steps[k] = [] } }
  reset()
  for (const k of Object.keys(saved)) {
    E[k] = (...a: unknown[]) => { calls[k]!.push(a.slice(1)); const s = saved[k]!(...a); steps[k]!.push(s); return s }
  }
  return { calls, steps, n: (k) => calls[k]?.length ?? 0, reset, restore: () => { Object.assign(E, saved) } }
}
type Spy = ReturnType<typeof spyOn>

/** 그 입구의 i 번째 걸음에 결합 plan() 이 낸 집행 목록 */
const planOf = (spy: Spy, k: string, i = -1): LB.Plan => LB.plan(spy.steps[k]!.at(i)!)

const OPTS = { wobblyGraceMs: 40, iceRestartTimeoutMs: 80, iceRestartBackoffMs: [0, 20], wsProbeTimeoutMs: 400, recoveryStableMs: 5000, dcReopen: { tries: 2, intervalMs: 30 }, unreachableAfter: 2, wakeDetectMs: 60_000 }

interface X { r: Rig; room: Room; link: LinkCore; pc: FakePC; links: LinkInfo[] }

/** 단언이 깨져도 클라이언트를 닫는다 — 남은 타이머가 시험 프로세스를 붙잡지 않게 */
const live: Rig[] = []
afterEach(async () => { for (const r of live.splice(0)) await r.c.close().catch(() => undefined) })

async function until(ok: () => boolean, ms = 1500): Promise<void> {
  for (let t = 0; t < ms && !ok(); t += 5) await tick(5)
  assert.ok(ok(), '시한 안에 조건이 서지 않았다')
}

/** SDK 가 그 타이머에 건 시간(ms)을 차례로 적는다 — 「늦어도 언제」는 이것으로 본다(실제 경과는 시험 프로세스가 멈춘 만큼 늘어나 위쪽 경계를 잴 수 없다) */
function armedMs(link: LinkCore, timer: 'grace' | 'checkTimer' | 'reopenTimer'): number[] {
  const t = (link as unknown as Record<string, { start(ms: number, fire: unknown): void }>)[timer]!
  const start = t.start.bind(t)
  const out: number[] = []
  t.start = (ms, fire) => { out.push(ms); start(ms, fire) }
  return out
}

/** 그 서버 PC 전부를 세운다 — ICE connected · DC open(SCTP · DTLS 는 협상 뒤 connected) */
async function stand(pcs: FakePC[]): Promise<void> {
  for (const p of pcs) if (!p.closed) p.ice('connected')
  for (const p of pcs) for (const d of p.dcs) if (d.readyState === 'connecting') d.open()
  await tick()
}

/** 2pc 로 방 하나에 들어가 연결을 세운다 — 진짜 LinkCore.adopt · 진짜 PeerLink · 가짜 PC */
async function upLink(o: { mlines?: MlineEntry[]; tracks?: TrackEntry[]; arev?: number; standUp?: boolean } & Record<string, unknown> = {}): Promise<X> {
  const { mlines, tracks, arev, standUp, ...opts } = o
  FakePC.made.length = 0
  FakePC.failNext = 0
  FakePC.gate = null
  const r = await up({ ...OPTS, ...opts })
  live.push(r)
  FakeWS.auto.set(Op.HEARTBEAT, {})
  FakeWS.auto.delete(Op.ICE_RESTART)
  const links: LinkInfo[] = []
  r.c.on('link', (i) => links.push(i))
  const p = r.c.join('r1')
  await tick()
  r.ws.answer(joinFrame(r.ws, 'r1'), joinBody(r, 'r1', { ...(mlines ? { mlines } : {}), ...(tracks ? { tracks } : {}), ...(arev ? { arev } : {}) }))
  const room = await p
  const link = r.core.links.get('sfu-a')!
  if (standUp !== false) await stand(FakePC.made)
  return { r, room, link, pc: FakePC.made[0]!, links }
}

const heartbeats = (x: X): number => x.r.ws.requests(Op.HEARTBEAT).length
const restarts = (x: X): number => x.r.ws.requests(Op.ICE_RESTART).length
const readies = (x: X): number => x.r.ws.requests(Op.READY).length
const lastLink = (x: X): LinkInfo => x.links.at(-1)!
const NEW_CREDS = { publish: { ufrag: 'pubUf2', pwd: 'pubPw2' }, subscribe: { ufrag: 'subUf2', pwd: 'subPw2' } }

/** 재시작 앞까지 — ICE failed → WS 점검 → 산다 → ICE_RESTART 요청 */
async function toRestart(x: X): Promise<void> {
  const n = restarts(x)
  x.pc.ice('failed')
  await until(() => restarts(x) > n)
}

/** ICE_RESTART 응답(새 자격) → APPLY · 협상 큐가 새 자격을 싣는다 */
async function answerRestart(x: X, body: unknown = NEW_CREDS, ok = true): Promise<void> {
  x.r.ws.reply(Op.ICE_RESTART, body, ok)
  await tick(); await tick()
}

const row = (mid: string, track_id: string | undefined, kind: 'audio' | 'video' = 'video'): MlineEntry => ({
  mid, kind, ssrc: 2147480000 + Number(mid), stream_id: `ox-m${mid}`,
  ...(track_id ? { track_id, room_id: 'r1' } : {}),
})
const tr = (id: string, o: Partial<TrackEntry> = {}): TrackEntry => ({ type: 'individual', room_id: 'r1', track_id: id, kind: 'video', user_id: 'u2', ...o })
const mline = (x: X, arev: number, mlines: MlineEntry[], sc: ServerConfig = SA, codecs: SubCodecs = TCODECS): Promise<void> => note(x.r, Op.MLINE_EVENT, { table: { sfu_id: sc.sfu_id, arev, codecs, mlines } })
const trackEvent = (action: 'add' | 'remove', tracks: TrackEntry[], seq: number, epoch = 'e1') => ({ action, room_id: 'r1', tracks, version: { epoch, seq } })

/** 브라우저 사실 몇 갈래(흔들림 · 회복 · 낡은 의심) — 위 이음매 입구는 이것으로 불리지 않는다 */
async function barrage(x: X): Promise<void> {
  x.pc.ice('disconnected'); await tick()
  x.pc.ice('connected'); await tick()
  await note(x.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'old-ufrag' })
}

// ══ 입구 표 — 층별 사실 ══════════════════════════════════════════════════

test('SD-ENTRY-LINK-ICE-DISC — iceConnectionState disconnected(2pc 는 PC 둘을 나쁜 쪽으로 합친다)가 ENTRY.iceDisc 하나 · leaving = 그 서버 방이 전부 나가는 중', async () => {
  const spy = spyOn()
  try {
    const x = await upLink({ mlines: [row('0', undefined)] })
    const [pub, sub] = FakePC.made
    assert.ok(pub && sub && pub !== sub, '2pc — 발행 PC · 구독 PC 둘')
    assert.equal(x.link.state, 'up')
    spy.reset()
    sub!.ice('disconnected'); await tick()
    assert.equal(spy.n('iceDisc'), 1, 'SD-ENTRY-LINK-ICE-DISC — 구독 PC 만 disconnected(발행 PC connected)여도 나쁜 쪽으로 합쳐 ENTRY.iceDisc 하나')
    assert.deepEqual(spy.calls['iceDisc']![0], [false], 'SD-ENTRY-LINK-ICE-DISC — 읽는 칸 leaving(ROOM.rs) = 나가는 방 없음')
    assert.equal(x.link.state, 'wobbly')
    pub!.ice('disconnected'); await tick()
    assert.equal(spy.n('iceDisc'), 1, 'SD-ENTRY-LINK-ICE-DISC — 합친 사실이 그대로면 다시 넣지 않는다')
    assert.equal(worstIce(['connected', 'disconnected']), 'disconnected', 'SD-ENTRY-LINK-ICE-DISC — 2pc 합성은 나쁜 쪽')
    assert.equal(worstIce(['completed', 'connected']), 'connected')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-ICE-BACK — 기다림 안에 connected · completed 가 ENTRY.iceBack 하나 · 기다림 밖의 connected 는 넣지 않는다', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    x.pc.ice('connected'); x.pc.ice('checking'); await tick()
    assert.equal(spy.n('iceBack'), 0, 'SD-ENTRY-LINK-ICE-BACK — 기다림(WAIT) 밖에서는 넣지 않는다')
    x.pc.ice('connected'); await tick()
    x.pc.ice('disconnected'); await tick()
    const ready0 = readies(x)
    x.pc.ice('completed'); await tick(); await tick()
    assert.equal(spy.n('iceBack'), 1, 'SD-ENTRY-LINK-ICE-BACK — 기다림 안의 completed 가 ENTRY.iceBack 하나')
    assert.equal(x.link.state, 'up')
    assert.equal(readies(x) - ready0, 1, 'SD-ENTRY-LINK-ICE-BACK — 위가 낸 READY(발언권 다시 맞추기)')
    await tick(OPTS.wobblyGraceMs + 20)
    assert.equal(spy.n('waitOver'), 0, 'SD-ENTRY-LINK-ICE-BACK — 기다림이 풀렸으니 만료가 없다')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-WAIT-OVER — wobblyGraceMs 만료 · failed 가 각각 ENTRY.waitOver 하나(failed 인자) · WS 점검을 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    const hb0 = heartbeats(x)
    x.pc.ice('disconnected'); await tick(OPTS.wobblyGraceMs / 2)
    assert.equal(spy.n('waitOver'), 0, 'SD-ENTRY-LINK-WAIT-OVER — 기다림 손잡이(wobblyGraceMs) 전에는 넣지 않는다')
    await until(() => spy.n('waitOver') === 1)
    assert.deepEqual(spy.calls['waitOver']![0], [false, false], 'SD-ENTRY-LINK-WAIT-OVER — 만료는 failed 거짓')
    assert.equal(x.link.state, 'restarting')
    await until(() => heartbeats(x) > hb0)
    await x.r.c.close()
    const y = await upLink()
    spy.reset()
    y.pc.ice('failed'); await tick()
    assert.equal(spy.n('waitOver'), 1, 'SD-ENTRY-LINK-WAIT-OVER — failed 는 기다리지 않고 ENTRY.waitOver 하나')
    assert.deepEqual(spy.calls['waitOver']![0], [true, false], 'SD-ENTRY-LINK-WAIT-OVER — failed 참')
    assert.equal(y.link.state, 'restarting')
    await y.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-LINK-EVENT①②③ — LINK_EVENT{suspect} 가 ENTRY.linkEvent 하나 · ①지금 세대 → restarting(위 앱 효과 0) ②옛 세대 → 버림 ③복구 중 → 흡수(복구 시작 1회)', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    const hb0 = heartbeats(x)
    await note(x.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'pubUf1' })
    assert.equal(spy.n('linkEvent'), 1, 'SD-ENTRY-LINK-LINK-EVENT — 통지 하나에 ENTRY.linkEvent 하나')
    assert.equal(x.link.state, 'restarting', 'SD-ENTRY-LINK-LINK-EVENT① — 지금 세대면 restarting')
    assert.deepEqual(spy.steps['linkEvent']![0]!.fx, [], 'SD-ENTRY-LINK-LINK-EVENT① — 위 앱 효과 0')
    await until(() => heartbeats(x) > hb0)
    await x.r.c.close()

    const y = await upLink({ wobblyGraceMs: 300 })
    spy.reset()
    const hb1 = heartbeats(y)
    await note(y.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'pubUf0-old' })
    assert.equal(spy.n('linkEvent'), 1)
    assert.equal(y.link.state, 'up', 'SD-ENTRY-LINK-LINK-EVENT② · C-sym-R-LINK-EVENT-SYMPTOMS-1 · CP-OP-LINK-EVENT② — 옛 세대는 버린다')
    await tick(30)
    assert.equal(heartbeats(y), hb1, 'SD-ENTRY-LINK-LINK-EVENT② · C-sym-R-LINK-EVENT-SYMPTOMS-1 · CP-OP-LINK-EVENT② — 복구 시작 0(WS 점검 0)')

    y.pc.ice('disconnected'); await tick()
    await note(y.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'subUf1' })
    assert.equal(spy.n('linkEvent'), 2)
    assert.equal(y.link.state, 'wobbly', 'SD-ENTRY-LINK-LINK-EVENT③ · CP-OP-LINK-EVENT③ — 복구(기다림) 중이면 흡수')
    assert.equal(heartbeats(y), hb1, 'SD-ENTRY-LINK-LINK-EVENT③ — 흡수 — 새 복구 0 · C-sym-R-LINK-EVENT-SYMPTOMS-2')
    await until(() => heartbeats(y) > hb1)
    await tick(20)
    assert.equal(heartbeats(y) - hb1, 1, 'SD-ENTRY-LINK-LINK-EVENT③ — 복구 시작 1회(기다림 만료의 WS 점검 하나) · C-sym-R-LINK-EVENT-SYMPTOMS-2 · CP-OP-LINK-EVENT③')
    await y.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-ONLINE①② — 브라우저 online 이 연결마다 ENTRY.online 하나 · ①쉬는 연결 → WS 점검(HEARTBEAT) 뒤 restarting ②복구 중 → 흡수(새 복구 0) · WS 점검은 세션과 연결이 하나를 같이 쓴다', async () => {
  const g = globalThis as unknown as { window?: unknown }
  const prev = g.window
  const win = new EventTarget()
  g.window = win
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    const hb0 = heartbeats(x)
    win.dispatchEvent(new Event('online'))
    await tick()
    assert.equal(spy.n('online'), 1, 'SD-ENTRY-LINK-ONLINE — 사건 하나에 ENTRY.online 하나')
    await until(() => heartbeats(x) > hb0)
    await until(() => x.link.state === 'restarting')
    assert.equal(heartbeats(x), hb0 + 1, 'SD-ENTRY-LINK-ONLINE① — WS 점검 하나')
    assert.equal(x.link.state, 'restarting', 'SD-ENTRY-LINK-ONLINE① — 쉬던 연결은 WS 부터 확인하고 재시작으로 간다')
    await x.r.c.close()

    const y = await upLink({ wobblyGraceMs: 300 })
    spy.reset()
    const hb1 = heartbeats(y)
    y.pc.ice('disconnected'); await tick()
    win.dispatchEvent(new Event('online'))
    await tick()
    assert.equal(spy.n('online'), 1)
    assert.equal(y.link.state, 'wobbly', 'SD-ENTRY-LINK-ONLINE② — 복구(기다림) 중이면 흡수')
    await tick(20)
    assert.deepEqual([heartbeats(y), restarts(y), y.link.state], [hb1 + 1, 0, 'wobbly'], 'SD-ENTRY-LINK-ONLINE② — 흡수 — 새 복구 0(HEARTBEAT 하나는 세션의 WS 점검)')
    await y.r.c.close()
  } finally { spy.restore(); g.window = prev }
})

test('SD-ENTRY-LINK-HB-RES — 재시작 앞 WS 점검의 하트비트 응답이 ENTRY.hbRes 하나 · ICE_RESTART 를 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    x.pc.ice('failed'); await tick()
    assert.equal(spy.n('hbRes'), 0, 'SD-ENTRY-LINK-HB-RES — 응답 전 0')
    await until(() => spy.n('hbRes') === 1)
    assert.deepEqual(spy.calls['hbRes']![0], [{}], 'SD-ENTRY-LINK-HB-RES — 하트비트 응답 하나에 ENTRY.hbRes 하나')
    await until(() => restarts(x) === 1)
    assert.equal(x.link.st.ls, 'RESTART')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-RESTART-RES — ICE_RESTART 응답 하나에 ENTRY.restartRes 하나 · 성공은 part res(새 세대) · 5xxx 는 part fail(다시 점검)', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    await toRestart(x)
    spy.reset()
    await answerRestart(x)
    assert.equal(spy.n('restartRes'), 1, 'SD-ENTRY-LINK-RESTART-RES — 응답 하나에 ENTRY.restartRes 하나')
    const m = spy.calls['restartRes']![0]![0] as { code: number; part: string; pid: number; publish: { ufrag: number } }
    assert.deepEqual([m.code, m.part, m.pid], [0, 'res', 1], 'SD-ENTRY-LINK-RESTART-RES — 성공 · 그 요청의 pid')
    assert.equal(m.publish.ufrag, x.r.core.epochs.id('ufrag:pubUf2'), 'SD-ENTRY-LINK-RESTART-RES — 새 자격의 세대')
    assert.equal(x.link.st.ls, 'APPLY')
    await x.r.c.close()

    const y = await upLink()
    await toRestart(y)
    spy.reset()
    const hb0 = heartbeats(y)
    await answerRestart(y, { code: 5001, name: 'INTERNAL', permanent: false }, false)
    assert.equal(spy.n('restartRes'), 1)
    assert.deepEqual((spy.calls['restartRes']![0]![0] as { code: number; part: string }), { code: 5001, part: 'fail', pid: 1, publish: { ufrag: 0 } }, 'SD-ENTRY-LINK-RESTART-RES — 실패는 part fail · 앞자리 뜻은 위가 가른다')
    assert.equal(y.link.st.ls, 'CHECK')
    await until(() => heartbeats(y) > hb0)
    await y.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-APPLY-TIMEOUT — 새 자격 적용 뒤 iceRestartTimeoutMs 안에 안 서면 ENTRY.applyTimeout 하나 · 다시 점검', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    await toRestart(x)
    await answerRestart(x)
    spy.reset()
    const hb0 = heartbeats(x)
    await tick(OPTS.iceRestartTimeoutMs / 2)
    assert.equal(spy.n('applyTimeout'), 0, 'SD-ENTRY-LINK-APPLY-TIMEOUT — 시한 전 0')
    await until(() => spy.n('applyTimeout') === 1)
    assert.equal(spy.steps['applyTimeout']![0] !== null, true, 'SD-ENTRY-LINK-APPLY-TIMEOUT — 시한 만료가 ENTRY.applyTimeout 하나(위가 받았다) · PL-SDK-ICE-RESTART-TIMEOUT-MS')
    assert.equal(x.link.state, 'restarting', 'C-proc-RULE-LINK-RECOVERY-UNIT③ · PL-SDK-ICE-RESTART-TIMEOUT-MS — 적용 뒤 미연결은 같은 칸 재시도 · rebuilding 0')
    await until(() => heartbeats(x) > hb0)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-APPLIED — 재시작 협상이 끝난 뒤 connected 가 ENTRY.applied 하나 · up · READY', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    await toRestart(x)
    await answerRestart(x)
    spy.reset()
    assert.equal(x.link.st.nego, false, '새 자격을 실은 협상이 끝났다')
    const ready0 = readies(x)
    x.pc.ice('checking'); await tick()
    assert.equal(spy.n('applied'), 0, 'SD-ENTRY-LINK-APPLIED — connected 전 0')
    x.pc.ice('connected'); await tick(); await tick()
    assert.equal(spy.n('applied'), 1, 'SD-ENTRY-LINK-APPLIED — connected 가 ENTRY.applied 하나')
    assert.equal(x.link.state, 'up')
    assert.equal(x.link.st.gen, x.r.core.epochs.id('ufrag:pubUf2'), 'SD-ENTRY-LINK-APPLIED — 새 세대가 선다')
    assert.equal(readies(x) - ready0, 1)
    await tick(OPTS.iceRestartTimeoutMs + 20)
    assert.equal(spy.n('applyTimeout'), 0, 'SD-ENTRY-LINK-APPLIED — 시한이 멈췄다')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-ASSOC-LOST — SCTP closed · DTLS closed/failed 가 각각 ENTRY.assocLost 하나 · 재구축', async () => {
  const spy = spyOn()
  try {
    for (const hit of ['sctp', 'dtls-failed', 'dtls-closed'] as const) {
      const x = await upLink()
      spy.reset()
      if (hit === 'sctp') x.pc.sctp!.set('closed')
      else x.pc.sctp!.dtls(hit === 'dtls-failed' ? 'failed' : 'closed')
      await tick()
      assert.equal(spy.n('assocLost'), 1, `SD-ENTRY-LINK-ASSOC-LOST — ${hit} 가 ENTRY.assocLost 하나`)
      assert.deepEqual(spy.calls['assocLost']![0], [false])
      assert.equal(x.link.state, 'rebuilding', `C-proc-RULE-LINK-RECOVERY-UNIT③ — 치료 불가 확정(${hit})은 재구축`)
      assert.equal(x.pc.dcs.length, 1, `C-proc-RULE-FLR-PROC-DC-DOWN④ — SCTP 연관 소멸(${hit})이면 다시 열기를 건너뛰고 재구축(새 DC 0)`)
      await x.r.c.close()
    }
  } finally { spy.restore() }
})

test('C-proc-RULE-LINK-RECOVERY-UNIT⑥ 의 클라 쪽 — 재구축 없이 되살아나면 그 서버의 방마다 READY 정확히 1(다른 방 몫 0 · 되풀이 0) · 새 PeerConnection 0', async () => {
  const x = await upLink()
  const p = x.r.c.join('r2'); await tick()
  x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2')); await p
  await tick(); await tick()
  assert.deepEqual([...x.r.core.roomsOn('sfu-a')].map((r) => r.id).sort(), ['r1', 'r2'], '판정 불가 — 같은 서버에 방 둘이 있어야 「방마다」 를 말할 수 있다')
  const byRoom = (from: number): Record<string, number> => {
    const o: Record<string, number> = {}
    for (const f of x.r.ws.requests(Op.READY).slice(from)) { const id = (f.body as { room_id: string }).room_id; o[id] = (o[id] ?? 0) + 1 }
    return o
  }
  const pcs0 = FakePC.made.length
  await toRestart(x)
  await answerRestart(x)
  const ready0 = readies(x)
  x.pc.ice('connected'); await tick(); await tick()
  assert.equal(x.link.state, 'up', '판정 불가 — 되살아나야 한다')
  assert.deepEqual(byRoom(ready0), { r1: 1, r2: 1 }, 'C-proc-RULE-LINK-RECOVERY-UNIT⑥ — 되살아난 서버의 방마다 READY 하나(다른 방 몫 0)')
  const readyKeys = x.r.ws.requests(Op.READY).flatMap((f) => Object.keys(f.body as object))
  assert.ok(readyKeys.length >= 4, '판정 불가 — READY 요청이 방마다 있어야 한다')
  assert.deepEqual(readyKeys.filter((k) => !['room_id', 'join_id', 'arev'].includes(k)), [], 'C-cond-RULE-DOC-COND-INDEX-20③ — READY 본문은 room_id · join_id · arev 뿐: transport 칸 0')
  await tick(OPTS.iceRestartTimeoutMs + 100)
  assert.deepEqual([byRoom(ready0), FakePC.made.length - pcs0], [{ r1: 1, r2: 1 }, 0], 'C-proc-RULE-LINK-RECOVERY-UNIT⑥ — 기다려도 READY 되풀이(재전송) 0 · 재구축 0(새 PeerConnection 0)')
  await x.r.c.close()
})

test('SD-ENTRY-LINK-DC-CLOSED — DC closed · SCTP connected 면 ENTRY.dcClosed 하나 · iceDisc 0', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    assert.equal(x.pc.sctp!.state, 'connected')
    x.pc.dcs[0]!.drop(); await tick()
    assert.equal(spy.n('dcClosed'), 1, 'SD-ENTRY-LINK-DC-CLOSED — DC 만 닫히면 ENTRY.dcClosed 하나')
    assert.equal(spy.n('iceDisc'), 0, 'SD-ENTRY-LINK-DC-CLOSED — ICE 사실과 가른다(iceDisc 0)')
    assert.equal(spy.n('assocLost'), 0)
    assert.equal(x.link.state, 'wobbly')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-REOPENED — 같은 PC 위 새 DC 의 결과가 ENTRY.reopened 하나씩 · r = ok / fail / exhausted(dcReopen 소진)', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    const ready0 = readies(x), rs0 = restarts(x)
    x.pc.dcs[0]!.drop(); await tick()
    await until(() => x.pc.dcs.length === 2)
    x.pc.dcs[1]!.open(); await tick(); await tick()
    assert.deepEqual(spy.calls['reopened'], [['ok']], 'SD-ENTRY-LINK-REOPENED — 새 DC open 이면 r = ok')
    assert.equal(x.link.state, 'up')
    assert.deepEqual([readies(x) - ready0, restarts(x) - rs0], [1, 0], 'C-proc-RULE-FLR-PROC-DC-DOWN③ — 다시 열기 성공 → READY 재동기 하나 · C-proc-RULE-FLR-PROC-DC-DOWN② — ICE 재시작 0')
    await x.r.c.close()

    const y = await upLink()
    spy.reset()
    const joins0 = y.r.ws.requests(Op.ROOM_JOIN).length
    y.pc.dcs[0]!.drop(); await tick()
    await until(() => spy.n('reopened') === 2, 2000)
    assert.deepEqual(spy.calls['reopened'], [['fail'], ['exhausted']], 'SD-ENTRY-LINK-REOPENED — 시한까지 open 이 없으면 fail · tries 번째 실패는 exhausted')
    assert.equal(y.link.state, 'rebuilding', 'C-proc-RULE-FLR-PROC-DC-DOWN④ — 다시 열기 소진 → 그 서버 재구축')
    await until(() => y.r.ws.requests(Op.ROOM_JOIN).length - joins0 >= 1, 2000)
    await tick(50)
    assert.equal(y.r.ws.requests(Op.ROOM_JOIN).length - joins0, 1, 'C-proc-RULE-FLR-PROC-DC-DOWN④ — 재구축은 다시 입장 정확히 1')
    await y.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-REBUILT — 재구축의 새 PeerLink 결과가 ENTRY.rebuilt 하나 · g = 새 자격의 세대 · stood = ICE 가 섰다', async () => {
  const spy = spyOn()
  try {
    for (const stood of [true, false]) {
      const x = await upLink()
      x.pc.sctp!.set('closed'); await tick()
      assert.equal(x.link.state, 'rebuilding')
      const trustBefore = x.r.c.rooms.get('r1')?.ptt.state.trusted
      await until(() => x.r.ws.requests(Op.ROOM_JOIN).length === 2)
      assert.equal((joinFrame(x.r.ws, 'r1').body as { join_id?: string }).join_id, 'j-r1', '재구축의 다시 입장은 갈아 끼울 입장의 join_id 를 싣는다(연:RULE-ROOM-JOIN-REPLACE)')
      spy.reset()
      const sc: ServerConfig = { ...SA, ice: { ...SA.ice, publish_ufrag: 'pubUf9' } }
      x.r.ws.answer(joinFrame(x.r.ws, 'r1'), joinBody(x.r, 'r1', { sc, arev: 2, jid: 'j-r1-new' }))
      await until(() => FakePC.made.length === 2 && FakePC.made[1]!.remoteDescription !== null)
      await tick()
      const fresh = FakePC.made[1]!
      assert.equal(x.link.peer !== null && x.pc.closed, true, '옛 PC 는 닫혔고 새 PeerLink 가 섰다')
      if (stood) await stand([fresh])
      else { fresh.ice('failed'); await tick() }
      assert.equal(spy.n('rebuilt'), 1, `SD-ENTRY-LINK-REBUILT — 새 연결의 결과(stood=${stood})가 ENTRY.rebuilt 하나`)
      assert.deepEqual(spy.calls['rebuilt']![0], [x.r.core.epochs.id('ufrag:pubUf9'), stood], 'SD-ENTRY-LINK-REBUILT — g = 새 자격의 세대 · stood')
      assert.equal(x.link.state, stood ? 'up' : 'restarting')
      assert.equal(x.r.core.rooms.get('r1')?.joinId, 'j-r1-new', '갈아 끼운 입장의 응답이 준 새 join_id 를 뒤 요청이 싣는다(연:RULE-ROOM-JOIN-ID)')
      if (stood) assert.deepEqual([trustBefore, x.r.c.rooms.get('r1')?.ptt.state.trusted], [false, true], 'K-sym-RULE-FLR-ROOM-SWITCH-2 — DC 소진 · 연관 소멸로 재구축되면 trusted 거짓 · 새 연결의 DC 가 서면 참(연:LINK.C.REBUILD.rebuilt 의 floor.dc_up — 거짓에 남으면 canRequest 가 막혀 PTT 를 못 누른다)')
      await x.r.c.close()
    }
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-SERVER-ICE — 입장 응답의 자격이 같으면 ENTRY.serverIce(fresh 거짓) · 재구축이 아닌데 다르면(옛 Peer 축출) fresh 참 → LINK.C.any.peer_replaced · 그 서버 발행 전부 다시(pub.reregister_server) · 방 다시 입장(rooms.rejoin_server) 0', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    const media = x.r.core.media as unknown as { reregisterAll(s: string | null): void }
    const orig = media.reregisterAll.bind(media)
    let rereg = 0
    media.reregisterAll = (s) => { rereg++; orig(s) }
    let p = x.r.c.join('r2'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2', { subs: ['r1', 'r2'] })); await p; await tick()
    assert.equal(spy.calls['serverIce']!.at(-1)![0], false, 'SD-ENTRY-LINK-SERVER-ICE — 같은 Peer(같은 자격)면 fresh 거짓')
    assert.equal(planOf(spy, 'serverIce').label, 'LINK.C.any.server_ice_same')
    const madeBefore = FakePC.made.length
    p = x.r.c.join('r3'); await tick()
    const sc: ServerConfig = { ...SA, ice: { ...SA.ice, publish_ufrag: 'pubUf7' } }
    x.r.ws.answer(joinFrame(x.r.ws, 'r3'), joinBody(x.r, 'r3', { sc, subs: ['r3'] })); await p; await tick()
    assert.ok(FakePC.made.length > madeBefore, '새 자격 — 새 PeerLink 로 갈아 끼웠다(LinkCore.adopt)')
    assert.deepEqual(spy.calls['serverIce']!.at(-1), [true, x.r.core.epochs.id('ufrag:pubUf7')], 'SD-ENTRY-LINK-SERVER-ICE — fresh 참 · g = 새 자격의 세대')
    assert.equal(planOf(spy, 'serverIce').label, 'LINK.C.any.peer_replaced', '연:RULE-ROOM-JOIN-PROC — 옛 Peer 축출')
    assert.equal(rereg, 1, '연:RULE-ROOM-JOIN-PROC — 그 서버 발행을 전부 다시 건다(갈아 끼우기만 하면 서버엔 발행이 없다)')
    assert.ok(!planOf(spy, 'serverIce').seams.some((s) => s.fx === 'rooms.rejoin_server'), '방은 다시 들어가지 않는다 — 그 입장이 또 옛 Peer 를 축출한다')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-NEGO-RES — 협상 큐의 결과가 ENTRY.negoRes 하나 · ok 참 / 거짓', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    await mline(x, 2, [row('0', undefined)])
    await until(() => spy.n('negoRes') === 1)
    assert.deepEqual(spy.calls['negoRes']![0], [true], 'SD-ENTRY-LINK-NEGO-RES — 협상 성공이 ENTRY.negoRes(ok 참) 하나')
    const errs: unknown[] = []
    x.room.on('error', (e) => errs.push(e))
    FakePC.failNext = 1
    await mline(x, 3, [row('0', undefined), row('1', undefined)])
    await until(() => spy.n('negoRes') === 2)
    assert.deepEqual(spy.calls['negoRes']![1], [false], 'SD-ENTRY-LINK-NEGO-RES — 협상 실패가 ENTRY.negoRes(ok 거짓) 하나')
    assert.equal(errs.length, 1, '재조립 협상 실패는 그 서버 방의 room.error')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-MLINE-EVENT①②③ — 배정표 통지 하나에 ENTRY.mlineEvent 하나 · ①줄 생김 → 협상 뒤 track ②줄 잃음: 쉬는 트랙 → 같은 핸들 active · 그 밖 → ended + trackUnreachable ③낡은 arev → 반영 0', async () => {
  const spy = spyOn()
  try {
    const x = await upLink()
    const got: RemoteTrack[] = []
    const negoAt: number[] = []
    const unreachable: string[] = []
    x.room.on('track', (t) => { got.push(t); negoAt.push(spy.n('negoRes')) })
    x.room.on('trackUnreachable', (i) => unreachable.push(i.id))
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t2')], 2))
    assert.deepEqual(unreachable, ['t2'], '줄 없이 온 트랙')
    spy.reset()
    await mline(x, 2, [row('0', 't2')])
    assert.equal(spy.n('mlineEvent'), 1, 'SD-ENTRY-LINK-MLINE-EVENT — 통지 하나에 ENTRY.mlineEvent 하나')
    await until(() => got.length === 1)
    assert.equal(got[0]!.id, 't2')
    assert.ok(negoAt[0]! >= 1, 'SD-ENTRY-LINK-MLINE-EVENT① — 줄 생김 → 협상(negoRes) 뒤 track')

    await mline(x, 3, [row('0', 't2'), row('1', 't3')])
    await tick(); await tick()
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t3')], 3))
    await until(() => got.length === 2)
    const [t2, t3] = got as [RemoteTrack, RemoteTrack]
    const act: boolean[] = []
    let ended2 = 0
    let ended3 = 0
    t2.on('active', (a) => act.push(a.active))
    t2.on('ended', () => { ended2 += 1 })
    t3.on('ended', () => { ended3 += 1 })
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t2', { active: false })], 4))
    unreachable.length = 0
    const n0 = spy.n('mlineEvent')
    await mline(x, 4, [row('0', undefined), row('1', undefined)])
    await tick(); await tick()
    assert.equal(spy.n('mlineEvent') - n0, 1)
    assert.deepEqual([act, ended2], [[false], 0], 'SD-ENTRY-LINK-MLINE-EVENT② — 쉬는 트랙이 줄을 잃으면 같은 핸들(active false) · ended 0')
    assert.deepEqual([ended3, unreachable], [1, ['t3']], 'SD-ENTRY-LINK-MLINE-EVENT② — 받던 트랙이 줄을 잃으면 ended + trackUnreachable')
    assert.equal(x.room.tracks.some((t) => t.id === 't3'), false)

    const sub = FakePC.made[1]!
    const offers = sub.remotes.length
    const arev = x.link.table.arev
    await mline(x, 2, [row('0', 't3')])
    await tick(); await tick()
    assert.equal(spy.n('mlineEvent') - n0, 2, '낡은 표도 ENTRY.mlineEvent 하나')
    assert.equal(x.link.table.arev, arev, 'SD-ENTRY-LINK-MLINE-EVENT③ — 낡은 arev 는 반영 0(표 그대로)')
    assert.equal(sub.remotes.length, offers, 'SD-ENTRY-LINK-MLINE-EVENT③ — 재협상 0')
    assert.equal(got.length, 2, 'SD-ENTRY-LINK-MLINE-EVENT③ — 새 핸들 0')
    await x.r.c.close()
  } finally { spy.restore() }
})

// ══ 입구 표 — 위 이음매(REACTS) ════════════════════════════════════════════

/** answer 에서 그 PT 들을 뺀다 — 그 코덱을 풀지 못하는 브라우저 answer(m= 형식 목록 · rtpmap · fmtp · rtcp-fb) */
function dropPt(sdp: string, pts: number[]): string {
  const hit = (l: string): boolean => pts.some((p) => l.startsWith(`a=rtpmap:${p} `) || l.startsWith(`a=fmtp:${p} `) || l.startsWith(`a=rtcp-fb:${p} `))
  return sdp.split('\r\n').filter((l) => !hit(l)).map((l) => (l.startsWith('m=video ') ? l.split(' ').filter((t, i) => i < 3 || !pts.includes(Number(t))).join(' ') : l)).join('\r\n')
}

test('SDK:IMPL-TRK-RECEIVE reason codec ① 판정 — 표 코덱 목록에 없으면(1pc) · answer 가 뺐으면(2pc) 받지 못한다 · 재료가 없으면 거르지 않는다(202612/20261214b D9)', () => {
  assert.equal(codecBlocked('H264', ['VP8'], null), true, 'K-sym-IMPL-TRK-RECEIVE-4③ 1pc — 번호표 ∩ 지원 코덱 표에 없는 코덱')
  assert.equal(codecBlocked('h264', ['VP8', 'H264'], new Set(['h264'])), true, 'K-sym-IMPL-TRK-RECEIVE-4③ 2pc — answer 가 뺀 코덱(이름은 대소문자 무관)')
  assert.equal(codecBlocked('VP8', ['VP8', 'H264'], new Set(['h264'])), false, '받는 코덱')
  assert.equal(codecBlocked('H264', null, null), false, '재료가 없으면(표 전 · answer 전) 거르지 않는다')
  assert.equal(codecBlocked('VP8', [], null), true, 'K-sym-IMPL-TRK-RECEIVE-4③ 표의 영상 목록이 비었으면 받지 못한다(1pc 영상 코덱 신고 없음 — 안드로이드와 같다)')
  assert.equal(codecBlocked(undefined, ['VP8'], new Set(['h264'])), false, '코덱 칸이 없는 항목(오디오 · 슬롯 오디오)')
  const sdp = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96 97', 'a=mid:0', 'a=rtpmap:96 VP8/90000', 'a=rtpmap:97 rtx/90000', 'm=video 9 UDP/TLS/RTP/SAVPF 96 102', 'a=mid:1', 'a=rtpmap:96 VP8/90000', 'a=rtpmap:102 H264/90000', ''].join('\r\n')
  assert.deepEqual([...answeredVideo(sdp, ['0', '1'])!], ['vp8'], 'answer 가 받은 영상 코덱 = 줄 모두가 가진 것(rtx 뺌)')
  assert.equal(answeredVideo(sdp, ['7']), null, '그 줄이 answer 에 없으면 모른다')
  assert.deepEqual([...refusedVideo(['VP8', 'H264'], new Set(['vp8']))], ['h264'], '표가 내민 것 가운데 answer 가 뺀 것')
})

test('SDK:IMPL-TRK-RECEIVE reason codec ② — 2pc 구독 answer 가 H264 를 빼면 H264 트랙은 핸들 없이 trackUnreachable{reason:codec} 한 번 · VP8 트랙은 track(202612/20261214b D9)', async () => {
  const proto = FakePC.prototype as unknown as { createAnswer: () => Promise<Desc> }
  const orig = proto.createAnswer
  proto.createAnswer = async function (this: FakePC) { const d = await orig.call(this); return { ...d, sdp: dropPt(d.sdp ?? '', [102]) } }
  try {
    const x = await upLink()
    const got: string[] = []
    const un: { id: string; reason: string }[] = []
    x.room.on('track', (t) => got.push(t.id))
    x.room.on('trackUnreachable', (i) => un.push({ id: i.id, reason: i.reason }))
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t2', { codec: 'H264' }), tr('t3', { codec: 'VP8' })], 2))
    const early = un.filter((u) => u.reason === 'codec').map((u) => u.id)
    un.length = 0
    await mline(x, 2, [row('0', 't2'), row('1', 't3')], SA, { ...TCODECS, video: [{ codec: 'VP8', pt: 96 }, { codec: 'H264', pt: 102 }] })
    await until(() => got.length === 1 && un.some((u) => u.reason === 'codec'))
    await mline(x, 3, [row('0', 't2'), row('1', 't3')], SA, { ...TCODECS, video: [{ codec: 'VP8', pt: 96 }, { codec: 'H264', pt: 102 }] })
    await tick(); await tick()
    assert.deepEqual(got, ['t3'], 'K-sym-IMPL-TRK-RECEIVE-4② 받는 코덱(VP8) 트랙만 핸들 — 풀지 못하는 H264 트랙에 track 을 내지 않는다(오류 없는 검은 타일 0)')
    assert.deepEqual(un.filter((u) => u.reason === 'codec'), [{ id: 't2', reason: 'codec' }], 'K-sym-IMPL-TRK-RECEIVE-4① H264 트랙은 reason codec 으로 한 번(표가 다시 와도 되풀이 0)')
    assert.deepEqual([early.includes('t3'), got.includes('t3')], [true, true], 'K-sym-IMPL-TRK-RECEIVE-4④ 까닭이 풀리면 거둔다 — 입장 표(H264 만)에서 codec 이던 VP8 트랙이 두 코덱을 든 표에서 핸들을 받는다')
    // 이미 낸 핸들의 코덱을 표가 더는 받지 않는다(영상 목록이 H264 만) — 그 핸들은 끝나고 까닭 codec 으로 한 번
    const t3 = x.room.tracks.find((t) => t.id === 't3')!
    let ended3 = 0
    t3.on('ended', () => { ended3 += 1 })
    un.length = 0
    await mline(x, 4, [row('0', 't2'), row('1', 't3')], SA, { ...TCODECS, video: [{ codec: 'H264', pt: 102 }] })
    await until(() => un.some((u) => u.id === 't3' && u.reason === 'codec'))
    await tick(); await tick()
    assert.deepEqual([ended3, un.filter((u) => u.id === 't3' && u.reason === 'codec').length, x.room.tracks.some((t) => t.id === 't3')], [1, 1, false], 'K-sym-IMPL-TRK-RECEIVE-4⑤ 이미 낸 핸들은 ended 한 번 · reason codec 한 번 · room.tracks 에서 빠진다')
  } finally {
    proto.createAnswer = orig
  }
})

test('SDK:IMPL-TRK-RECEIVE reason codec ③ — 입장 응답의 초기 트랙이 받지 못하는 코덱이면 join 앞에 건 client.on(trackUnreachable)이 그 알림을 받는다(track 과 같은 꼴 · 202612/20261214b M2 소견 4)', async () => {
  const proto = FakePC.prototype as unknown as { createAnswer: () => Promise<Desc> }
  const orig = proto.createAnswer
  proto.createAnswer = async function (this: FakePC) { const d = await orig.call(this); return { ...d, sdp: dropPt(d.sdp ?? '', [102]) } }
  try {
    const both = { ...TCODECS, video: [{ codec: 'VP8', pt: 96 }, { codec: 'H264', pt: 102 }] }
    const x = await upLink()
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t2', { codec: 'VP8' })], 2))
    await mline(x, 2, [row('0', 't2')], SA, both)
    await until(() => x.link.peer?.refused !== null && x.link.peer?.refused !== undefined)
    const un: { room: string; id: string; reason: string }[] = []
    x.r.c.on('trackUnreachable', (rm, i) => { if (rm.id === 'r2') un.push({ room: rm.id, id: i.id, reason: i.reason }) })
    const p = x.r.c.join('r2')
    await tick()
    const t9: TrackEntry = { type: 'individual', room_id: 'r2', track_id: 't9', kind: 'video', user_id: 'u3', codec: 'H264' }
    x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2', { tracks: [t9], arev: 3, codecs: both, mlines: [row('0', 't2'), { ...row('1', 't9'), room_id: 'r2' }] }))
    await p
    await until(() => un.length > 0)
    await tick(); await tick()
    assert.deepEqual(un, [{ room: 'r2', id: 't9', reason: 'codec' }], 'K-sym-IMPL-TRK-RECEIVE-4⑥ 입장 응답의 받지 못하는 코덱 트랙 — join 앞에 건 클라 리스너(client.on trackUnreachable)가 그 방 · reason codec 한 번을 받는다')
  } finally {
    proto.createAnswer = orig
  }
})

test('SD-ENTRY-LINK-CLOSE-ALL — 세션이 미디어를 전부 닫으면(위 이음매 media.close_all) ENTRY.closeAll 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.closeAll, ['SES:media.close_all'], 'SD-ENTRY-LINK-CLOSE-ALL — 위가 정한 부르는 곳 하나')
    const x = await upLink()
    spy.reset()
    await barrage(x)
    assert.equal(spy.n('closeAll'), 0, 'SD-ENTRY-LINK-CLOSE-ALL — 브라우저 사실 · 통지로 넣는 곳 0')
    x.r.ws.close()
    await until(() => FakeWS.made.length === 2 && FakeWS.made[1]!.readyState === 0)
    const ws = FakeWS.made[1]!
    ws.open(); await tick()
    ws.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(); await tick()
    assert.equal(spy.n('closeAll'), 1, 'SD-ENTRY-LINK-CLOSE-ALL — 세션 재구축(bind_new)의 media.close_all 이 ENTRY.closeAll 하나')
    assert.equal(x.pc.closed, true)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-ROOM-LEFT — 그 서버 방 하나를 떠나면(위 이음매 link.room_left) ENTRY.roomLeft 하나 · last = 남은 방 없음', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.roomLeft, ['ROOM:link.room_left'], 'SD-ENTRY-LINK-ROOM-LEFT — 위가 정한 부르는 곳 하나')
    const x = await upLink()
    const p2 = x.r.c.join('r2'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2'))
    const r2 = await p2
    spy.reset()
    const l1 = x.room.leave(); await tick()
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l1; await tick()
    assert.deepEqual(spy.calls['roomLeft'], [[false]], 'SD-ENTRY-LINK-ROOM-LEFT — 방이 남으면 last 거짓')
    assert.equal(x.pc.closed, false)
    const l2 = r2.leave(); await tick()
    x.r.ws.answer(leaveFrame(x.r.ws, 'r2'), {}); await l2; await tick()
    assert.deepEqual(spy.calls['roomLeft'], [[false], [true]], 'SD-ENTRY-LINK-ROOM-LEFT — 마지막 방이면 last 참')
    assert.equal(x.pc.closed, true, '마지막 방이면 PeerLink 를 닫는다')
    assert.equal(x.r.core.links.has('sfu-a'), false)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-REPAIR — 이어받기 성공 뒤(위 이음매 media.repair) ENTRY.repair 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.repair, ['SES:media.repair'], 'SD-ENTRY-LINK-REPAIR — 위가 정한 부르는 곳 하나')
    const x = await upLink()
    spy.reset()
    await barrage(x)
    assert.equal(spy.n('repair'), 0, 'SD-ENTRY-LINK-REPAIR — 브라우저 사실 · 통지로 넣는 곳 0')
    x.r.ws.close()
    x.pc.ice('failed'); await tick()
    await until(() => FakeWS.made.length === 2 && FakeWS.made[1]!.readyState === 0)
    const ws = FakeWS.made[1]!
    ws.open(); await tick()
    ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
    assert.equal(spy.n('repair'), 0, '응답 전 0')
    ws.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: { epoch: 'e1', seq: 1 } } }, publications: [], mline_tables: [] })
    await tick(); await tick()
    assert.equal(spy.n('repair'), 1, 'SD-ENTRY-LINK-REPAIR — 죽은 연결이 있는 이어받기 응답의 media.repair 가 ENTRY.repair 하나')
    assert.equal(x.link.st.ls, 'RESTART', '층별 판정 — ICE 가 죽었으면 재시작')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('C-proc-RULE-SES-RES-RESUME-OK — 이어받기 성공: 다 같으면 재협상 · READY · 재동기 0 · 남의 트랙만 바뀌면 구독 재조립 1 · 연결이 죽었으면 층별(DTLS 닫힘 = 그 서버 재구축)', async () => {
  const spy = spyOn()
  const http = httpMock(() => ({ status: 500, body: {} }))
  const resume = async (x: X, body: unknown, kill?: () => void): Promise<void> => {
    x.r.ws.close(); await tick(5)
    kill?.()
    const ws = FakeWS.made.at(-1)!
    ws.open(); await tick()
    ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
    ws.reply(Op.RESUME, body)
    for (let i = 0; i < 10; i++) await tick()
  }
  const snap = (tracks: TrackEntry[], seq: number) => ({ snapshot: { r1: { participants: [mem('u1'), mem('u2')], me: mem('u1'), tracks, version: { epoch: 'e1', seq } } }, publications: [] as unknown[], mline_tables: [] as unknown[] })
  try {
    for (const kase of ['same', 'others', 'dtls'] as const) {
      const x = await upLink({ mlines: [row('0', 't5')], tracks: [tr('t5')], arev: 1 })
      await tick(); await tick()
      spy.reset()
      const pcs = FakePC.made.length, ready0 = readies(x), joins0 = x.r.ws.requests(Op.ROOM_JOIN).length, h0 = http.calls.length
      if (kase === 'same') {
        await resume(x, snap([tr('t5')], 9))
        assert.equal(http.calls.length - h0, 0, 'C-proc-RULE-SES-RES-RESUME-OK① — 스냅샷은 견주지 않고 재설정 · 큰 점프(1 → 9)에도 재동기(GET_ROOM) 0')
        assert.deepEqual([spy.n('renego'), readies(x) - ready0, FakePC.made.length - pcs, x.link.state], [0, 0, 0, 'up'], 'C-proc-RULE-SES-RES-RESUME-OK② · C-sym-R-SES-RESUME-SYMPTOMS-2 — 연결 생존(짧은 끊김) · 방 · 발행 · 남의 트랙이 그대로면 재협상 0 · READY 0 · 재구축 0(rebuilding 0)')
      } else if (kase === 'others') {
        const body = snap([tr('t5'), tr('t7')], 9)
        body.mline_tables = [{ sfu_id: 'sfu-a', arev: 2, codecs: TCODECS, mlines: [row('0', 't5'), row('1', 't7')] }]
        await resume(x, body)
        assert.deepEqual([spy.n('renego'), FakePC.made.length - pcs, x.link.state, x.r.ws.requests(Op.ROOM_JOIN).length - joins0], [1, 0, 'up', 0], 'C-proc-RULE-SES-RES-RESUME-OK③ — 남의 트랙만 달라지면 구독 재조립 1 · 재구축 0')
      } else {
        await resume(x, snap([tr('t5')], 9), () => x.pc.sctp!.dtls('closed'))
        await tick(5)
        assert.deepEqual([x.link.state, restarts(x)], ['rebuilding', 0], 'C-proc-RULE-SES-RES-RESUME-OK⑤ — 연결이 죽었으면 층별 판정 — DTLS 닫힘은 ICE 재시작이 아니라 그 서버 재구축')
      }
      await x.r.c.close()
    }
  } finally { spy.restore(); http.restore() }
})

test('SD-ENTRY-LINK-EPOCH-CHANGED — 그 서버 방의 epoch 가 바뀌면(위 이음매 link.epoch_changed) ENTRY.epochChanged 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.epochChanged, ['ROOM:link.epoch_changed'], 'SD-ENTRY-LINK-EPOCH-CHANGED — 위가 정한 부르는 곳 하나')
    const x = await upLink()
    spy.reset()
    await barrage(x)
    assert.equal(spy.n('epochChanged'), 0, 'SD-ENTRY-LINK-EPOCH-CHANGED — 브라우저 사실 · 통지로 넣는 곳 0')
    await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t5')], 2, 'e2'))
    assert.equal(spy.n('epochChanged'), 1, 'SD-ENTRY-LINK-EPOCH-CHANGED — 방 상태기의 delta_epoch 이음매가 ENTRY.epochChanged 하나')
    assert.equal(x.link.state, 'rebuilding')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-PUB-LOST — 이어받기 응답에 내 발행이 없으면(위 이음매 link.pub_lost) ENTRY.pubLost 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.pubLost, ['PUB:link.pub_lost'], 'SD-ENTRY-LINK-PUB-LOST — 위가 정한 부르는 곳 하나')
    const x = await upLink()
    spy.reset()
    await barrage(x)
    assert.equal(spy.n('pubLost'), 0, 'SD-ENTRY-LINK-PUB-LOST — 브라우저 사실 · 통지로 넣는 곳 0')
    const t = new LocalCore(x.r.core.media, 'audio', 'external', fakeTrack('audio') as unknown as MediaStreamTrack, 'external', {})
    t.st = { ...t.st, ps: 'REGISTERED' }
    t.sfuId = 'sfu-a'
    t.resumeCheck(false, false)
    assert.equal(spy.n('pubLost'), 1, 'SD-ENTRY-LINK-PUB-LOST — 발행 상태기의 resume_unlisted 이음매가 그 서버 ENTRY.pubLost 하나')
    assert.equal(x.link.state, 'rebuilding', 'C-proc-RULE-LINK-RECOVERY-UNIT③ — RESUME 가 내 발행을 모르면(치료 불가 확정) 재구축')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-RENEGO — SDP 다시 조립 요청(위 이음매 sdp.rebuild)이 ENTRY.renego 하나 · 협상 중이면 끝난 뒤 한 번 더', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.renego, ['ROOM:sdp.rebuild', 'PUB:sdp.rebuild', 'SUB:sdp.rebuild'], 'SD-ENTRY-LINK-RENEGO — 위가 정한 부르는 곳')
    const x = await upLink()
    spy.reset()
    let open!: () => void
    FakePC.gate = new Promise<void>((r) => { open = r })
    await mline(x, 2, [row('0', undefined)])
    assert.equal(spy.n('renego'), 1, 'SD-ENTRY-LINK-RENEGO — 구독 이음매 sdp.rebuild 가 ENTRY.renego 하나')
    assert.equal(x.link.st.nego, true, '협상 진행 중')
    await mline(x, 3, [row('0', undefined), row('1', undefined)])
    assert.equal(spy.n('renego'), 2)
    assert.equal(x.link.st.dirty, true, 'SD-ENTRY-LINK-RENEGO — 협상 중에 온 요청은 큐에 적힌다')
    FakePC.gate = null
    open()
    await until(() => spy.n('negoRes') === 2)
    await tick()
    const sub = FakePC.made[1]!
    assert.equal(sub.remotes.filter((d) => d.type === 'offer').length, 2, 'SD-ENTRY-LINK-RENEGO — 끝난 뒤 한 번 더(두 요청이 협상 둘)')
    assert.match(sub.remoteDescription!.sdp!, /a=mid:1/, '마지막 협상이 마지막 표를 실었다')
    assert.equal(x.link.st.nego, false)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('연:RULE-LINK-SDP-RENEGOTIATE 큐 — 협상 중에 온 표는 중간 끝(nego_ok_next)에 READY 0 · 큐가 빈 끝에 READY 하나(그때의 가장 새 arev) · 중간 끝의 이음매에 sub.* · pub.* 0', async () => {
  // 생성 상태기 — 중간 끝은 구독 · 발행에 알리지 않는다(실측 20261103: 입장 응답과 남의 영상 발행이 6ms 겹쳐 arev 2 acked 1 · 영구 검은 화면)
  const dirty = { ...LINK.initial(), nego: true, dirty: true }
  const mid = LINK.negoRes(dirty, true)
  assert.equal(mid.label, 'LINK.C.any.nego_ok_next')
  assert.deepEqual(mid.seams, [], '중간 끝(성공) — sub.nego_ok · pub.nego_ok 0')
  const midFail = LINK.negoRes(dirty, false)
  assert.equal(midFail.label, 'LINK.C.any.nego_fail_next')
  assert.deepEqual(midFail.seams, [], '중간 끝(실패) — sub.nego_fail · pub.nego_fail 0')
  const last = LINK.negoRes({ ...LINK.initial(), nego: true, dirty: false }, true)
  assert.equal(last.label, 'LINK.C.any.nego_ok')
  assert.deepEqual(last.seams.map((s) => s.fx).sort(), ['pub.nego_ok', 'sub.nego_ok'], '큐가 빈 끝 — 둘 다 알린다')

  const spy = spyOn()
  try {
    const x = await upLink()
    spy.reset()
    const ready0 = readies(x)
    let open1!: () => void
    FakePC.gate = new Promise<void>((r) => { open1 = r })
    await mline(x, 2, [row('0', undefined)])                       // 협상 1 시작(표 2)
    await mline(x, 3, [row('0', undefined), row('1', undefined)])  // 협상 중에 표 3 — 큐
    assert.equal(x.link.st.dirty, true)
    let open2!: () => void
    FakePC.gate = new Promise<void>((r) => { open2 = r })           // 협상 2 는 열 때까지 기다린다
    open1()
    await until(() => spy.n('negoRes') === 1)
    await tick()
    assert.equal(readies(x) - ready0, 0, '중간 끝 — READY 0(보내면 표 3 을 못 싣고 다음 끝엔 READY 가 없다)')
    assert.equal(x.room.core.trk.sub.st.ready, 'WANT', '구독은 WANT 그대로')
    open2()
    await until(() => spy.n('negoRes') === 2)
    await tick()
    assert.equal(readies(x) - ready0, 1, '큐가 빈 끝 — READY 하나')
    assert.equal((x.r.ws.last(Op.READY).body as { arev: number }).arev, 3, 'READY 는 그때의 가장 새 표(arev 3)')
    assert.equal(x.link.st.nego, false)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-TABLE-CARRIED — 입장 응답이 실어 온 배정표가 ENTRY.tableCarried 하나(arev · 줄 · 줄 수) · 어느 길이든 새 차례 번호가 이긴다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.tableCarried, ['ROOM:link.table'], 'SD-ENTRY-LINK-TABLE-CARRIED — 위가 정한 부르는 곳 하나')
    const x = await upLink({ arev: 5, mlines: [row('0', 't2')] })
    const c = spy.calls['tableCarried']!.at(-1)!
    assert.equal(c[0], 5, 'SD-ENTRY-LINK-TABLE-CARRIED — 인자: 차례 번호')
    assert.deepEqual(c[1], { t2: 0 }, 'SD-ENTRY-LINK-TABLE-CARRIED — 인자: 줄(트랙 → mid)')
    assert.equal(typeof c[2], 'number', 'SD-ENTRY-LINK-TABLE-CARRIED — 인자: SDP 재료(줄 수 · 튜플)')
    assert.equal(x.link.table.arev, 5)
    await mline(x, 4, [row('0', 't9')])
    assert.equal(x.link.table.arev, 5, '통지가 낡았으면 진다')
    await mline(x, 6, [row('0', 't2'), row('1', 't3')])
    assert.equal(x.link.table.arev, 6, '통지가 새면 이긴다')
    spy.reset()
    const p2 = x.r.c.join('r2'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2', { arev: 4, mlines: [row('0', 't8')] }))
    await p2
    assert.equal(spy.n('tableCarried'), 1, 'SD-ENTRY-LINK-TABLE-CARRIED — 같은 서버 다음 방의 입장 응답도 ENTRY.tableCarried 하나')
    assert.equal(x.link.table.arev, 6, 'SD-ENTRY-LINK-TABLE-CARRIED — 응답이 실어 온 낡은 표는 진다')
    const p3 = x.r.c.join('r3'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'r3'), joinBody(x.r, 'r3', { arev: 9, mlines: [row('0', 't2')] }))
    await p3
    assert.equal(x.link.table.arev, 9, 'SD-ENTRY-LINK-TABLE-CARRIED — 응답이 실어 온 새 표가 이긴다')
    assert.deepEqual(x.link.table.mlines.map((m) => m.track_id), ['t2'])
    await x.r.c.close()
  } finally { spy.restore() }
})

test('C-cond-RULE-DOC-COND-INDEX-20④ — 이미 붙은 서버의 두 번째 입장(1pc)은 새 연결을 버린다 — 연결 수 = 서버 수(후보 연결은 닫히고 기존 연결을 돌려준다)', async () => {
  const x = await upLink()
  const { LinkCore: LC } = await import('../src/domain/link/core.js')
  const have = x.r.core.links.get('sfu-a')!
  const nLinks = x.r.core.links.size
  const open0 = FakePC.made.filter((q) => !q.closed).length
  const fresh = LC.candidate(x.r.core)
  assert.equal(FakePC.made.filter((q) => !q.closed).length, open0 + 1, '판정 불가 — 후보 연결이 안 생겼다')
  const sc = { ...(have as unknown as { sc: ServerConfig }).sc, pc_mode: '1pc' } as ServerConfig
  const got = await LC.adopt(x.r.core, sc, fresh)
  assert.deepEqual([got === have, x.r.core.links.size, FakePC.made.filter((q) => !q.closed).length], [true, nLinks, open0],
    'C-cond-RULE-DOC-COND-INDEX-20④ — 이미 붙은 서버면 새(후보) 연결을 닫고 기존 연결을 돌려준다(서버마다 연결 하나)')
  await x.r.c.close()
})

// ══ 효과 표 ═════════════════════════════════════════════════════════════

test('SD-EFFECT-LINK-APP-LINK-OK — 위 효과 app.link_ok 는 link{state:up} · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('app.link_ok'), { event: 'link' }, 'SD-EFFECT-LINK-APP-LINK-OK — 효과 표: app.link_ok → link')
    const x = await upLink()
    x.pc.ice('disconnected'); await tick()
    spy.reset()
    x.pc.ice('connected'); await tick()
    assert.deepEqual(spy.steps['iceBack']![0]!.fx, ['app.link_ok'])
    assert.deepEqual(planOf(spy, 'iceBack').events, ['link'], 'SD-EFFECT-LINK-APP-LINK-OK — plan() 이 link 를 낸다')
    assert.equal(lastLink(x).state, 'up', 'SD-EFFECT-LINK-APP-LINK-OK — link{state:up}')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-APP-LINK-SHAKY — 위 효과 app.link_shaky 는 link{state:wobbly} · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('app.link_shaky'), { event: 'link' })
    const x = await upLink()
    spy.reset()
    const n = x.links.length
    x.pc.ice('disconnected'); await tick()
    assert.deepEqual(spy.steps['iceDisc']![0]!.fx, ['app.link_shaky'])
    assert.deepEqual(planOf(spy, 'iceDisc').events, ['link'], 'SD-EFFECT-LINK-APP-LINK-SHAKY — plan() 이 link 를 낸다')
    assert.deepEqual(x.links.slice(n).map((i) => i.state), ['wobbly'], 'SD-EFFECT-LINK-APP-LINK-SHAKY — link{state:wobbly} 하나')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-APP-LINK-REVIVING — 위 효과 app.link_reviving 은 link{state:restarting} · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('app.link_reviving'), { event: 'link' })
    const x = await upLink()
    spy.reset()
    x.pc.ice('failed'); await tick()
    await until(() => spy.n('hbRes') === 1)
    assert.deepEqual(spy.steps['hbRes']![0]!.fx, ['app.link_reviving'])
    assert.deepEqual(planOf(spy, 'hbRes').events, ['link'], 'SD-EFFECT-LINK-APP-LINK-REVIVING — plan() 이 link 를 낸다')
    assert.equal(lastLink(x).state, 'restarting', 'SD-EFFECT-LINK-APP-LINK-REVIVING — link{state:restarting}')
    assert.equal(x.r.c.health, 'degraded')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-APP-LINK-REBUILDING — 위 효과 app.link_rebuilding 은 link{state:rebuilding} · 그 서버 방 rebuilding · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('app.link_rebuilding'), { event: 'link' })
    const x = await upLink()
    spy.reset()
    x.pc.sctp!.set('closed'); await tick()
    assert.ok(spy.steps['assocLost']![0]!.fx.includes('app.link_rebuilding'))
    assert.deepEqual(planOf(spy, 'assocLost').events, ['link'], 'SD-EFFECT-LINK-APP-LINK-REBUILDING — plan() 이 link 를 낸다')
    assert.equal(lastLink(x).state, 'rebuilding', 'SD-EFFECT-LINK-APP-LINK-REBUILDING — link{state:rebuilding}')
    assert.equal(lastLink(x).cause, 'assoc')
    assert.deepEqual([x.room.link, x.room.rebuilding], ['rebuilding', true], 'SD-EFFECT-LINK-APP-LINK-REBUILDING — 그 서버 방 rebuilding')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-APP-LINK-BLOCKED — 위 효과 app.link_blocked 는 unreachableAfter 회째에 link{cause:path_unreachable} · health offline · 포기 0 · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('app.link_blocked'), { event: 'link' })
    assert.equal(DEFAULTS.unreachableAfter, 3, 'PL-SDK-UNREACHABLE-AFTER — 기본 문턱 3회(정책서 값)')
    const x = await upLink({ standUp: false, massJitterMs: 0 })
    FakeWS.auto.set(Op.ICE_RESTART, NEW_CREDS)
    assert.equal(x.link.state, 'connecting', '첫 수립 — 한 번도 up 에 닿지 않았다')
    const joins0 = x.r.ws.requests(Op.ROOM_JOIN).length
    const pcs0 = FakePC.made.length
    spy.reset()
    x.pc.ice('failed'); await tick()
    await until(() => spy.n('applyTimeout') === 1)
    assert.deepEqual(spy.steps['applyTimeout']![0]!.fx, ['app.link_blocked'])
    assert.deepEqual(planOf(spy, 'applyTimeout', 0).events, ['link'], 'SD-EFFECT-LINK-APP-LINK-BLOCKED — plan() 이 link 를 낸다')
    assert.equal(x.link.info().cause, null, `SD-EFFECT-LINK-APP-LINK-BLOCKED — ${OPTS.unreachableAfter} 회째 전에는 표시만 미룬다`)
    assert.notEqual(x.r.c.health, 'offline')
    await until(() => spy.n('applyTimeout') === 2, 3000)
    assert.equal(lastLink(x).cause, 'path_unreachable', `C-proc-RULE-LINK-RECOVERY-UNIT⑧ · SD-EFFECT-LINK-APP-LINK-BLOCKED · PL-SDK-UNREACHABLE-AFTER — ${OPTS.unreachableAfter} 회째에 link{cause:path_unreachable}(앱에 드러냄)`)
    assert.equal(x.r.c.health, 'offline', 'SD-EFFECT-LINK-APP-LINK-BLOCKED · PL-SDK-UNREACHABLE-AFTER — health offline')
    await tick(20)
    assert.deepEqual([x.r.ws.requests(Op.ROOM_JOIN).length - joins0, FakePC.made.length - pcs0], [0, 0], 'C-proc-RULE-LINK-RECOVERY-UNIT⑧ · PL-SDK-UNREACHABLE-AFTER — 경로 불가를 드러낸 뒤 재입장 0 · 재구축 0')
    const r0 = restarts(x)
    await until(() => restarts(x) > r0, 3000)
    assert.equal(x.link.state, 'restarting', 'SD-EFFECT-LINK-APP-LINK-BLOCKED · PL-SDK-UNREACHABLE-AFTER — 포기 0(되살리기를 이어 간다)')
    assert.deepEqual([x.r.ws.requests(Op.ROOM_JOIN).length - joins0, FakePC.made.length - pcs0], [0, 0], 'PL-SDK-UNREACHABLE-AFTER — 재입장 0 · 재구축(새 PC) 0 — ICE 재시작만 이어 간다')
    FakeWS.auto.delete(Op.ICE_RESTART)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-CONN-CLOSE — 위 효과 conn.close 는 peer.close — 그 서버 PeerLink 를 닫는다 · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('conn.close'), { action: 'peer.close' }, 'SD-EFFECT-LINK-CONN-CLOSE — 효과 표: conn.close → peer.close')
    const x = await upLink()
    spy.reset()
    x.pc.sctp!.dtls('failed'); await tick()
    assert.ok(planOf(spy, 'assocLost').actions.includes('peer.close'), 'SD-EFFECT-LINK-CONN-CLOSE — plan() 이 peer.close 를 낸다')
    assert.equal(x.pc.closed, true, 'SD-EFFECT-LINK-CONN-CLOSE — 그 서버 PC 가 닫혔다')
    assert.equal(x.link.peer, null, 'SD-EFFECT-LINK-CONN-CLOSE — PeerLink 를 놓았다')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('C-sym-EX-LINK-SDP-LISTEN-ONLY-2 · C-sym-RULE-LINK-SDP-DC-OPENER-1 — 트랙 0 인 청취 전용 입장도 발행 연결을 세우고 DC 를 offer 전에 연다 · 화자 표시는 READY 뒤 처음 알리기 하나', async () => {
  const proto = FakePC.prototype as unknown as { createOffer: (o?: RTCOfferOptions) => Promise<Desc> }
  const orig = proto.createOffer
  const dcsAtOffer: number[] = []
  proto.createOffer = async function (this: FakePC, o?: RTCOfferOptions) { dcsAtOffer.push(this.dcs.length); return orig.call(this, o) }
  try {
    const x = await upLink()
    assert.deepEqual([x.room.mode, x.r.core.media.on('sfu-a').length], ['listen', 0], '전제 — 청취 전용 입장 · 내 트랙 0')
    const withDc = FakePC.made.filter((p) => p.dcs.length > 0)
    const pub = withDc[0]
    assert.deepEqual([withDc.length, (pub?.offers.length ?? 0) > 0, pub?.remoteDescription?.type], [1, true, 'answer'], 'C-sym-EX-LINK-SDP-LISTEN-ONLY-2 · C-sym-RULE-LINK-SDP-DC-OPENER-1 — 트랙이 없어도 발행 연결 수립 1(offer · answer 적용)')
    assert.deepEqual(pub!.dcs.map((d) => [d.label, d.init.ordered, d.init.maxRetransmits]), [['unreliable', false, 0]], 'C-sym-RULE-LINK-SDP-DC-OPENER-1 — 발행 연결 위 DC 하나(unreliable · 순서 없음 · 재전송 0)')
    assert.ok(dcsAtOffer.length > 0 && dcsAtOffer[0]! >= 1, 'C-sym-RULE-LINK-SDP-DC-OPENER-1 — DC 는 발행 연결의 첫 offer 전에 만든다(그래야 m=application 이 실린다)')
    assert.ok(readies(x) >= 1, '전제 — 협상 뒤 READY 를 보냈다')
    const seen: (string | null)[] = []
    x.room.ptt.on('speaker', (s) => seen.push(s.userId))
    pub!.dcs[0]!.onmessage?.({ data: Mbcp.wrap(FC.encode(FC.buildTaken({ speaker: 'u9', seq: 1, room: 'r1' }))).slice().buffer })
    await tick()
    assert.deepEqual(seen, ['u9'], 'C-sym-RULE-LINK-SDP-DC-OPENER-1 — READY 뒤 처음 알리기(TAKEN) 하나로 화자 표시 1회 — 발언권이 발행 연결의 DC 로 온다')
    await x.r.c.close()
  } finally { proto.createOffer = orig }
})

test('PL-SDK-DC-REOPEN — 기본 3회 · 1,000ms · DC 가 끊기면 곧바로 trusted=false · tries 번 모두 실패하면 tries × intervalMs 뒤 그 서버 rebuilding', async () => {
  assert.deepEqual(DEFAULTS.dcReopen, { tries: 3, intervalMs: 1000 }, 'PL-SDK-DC-REOPEN — 기본값 3회 · 1,000ms(정책서 값)')
  const y = await upLink()
  const { tries, intervalMs } = y.r.core.cfg.dcReopen
  assert.equal(y.room.ptt.state.trusted, true, '양성 대조 — DC 가 서 있으면 trusted')
  const t0 = performance.now()
  y.pc.dcs[0]!.drop(); await tick()
  assert.equal(y.room.ptt.state.trusted, false, 'PL-SDK-DC-REOPEN — DC 가 끊긴 순간 trusted=false')
  await until(() => y.link.state === 'rebuilding', 2000)
  const took = performance.now() - t0
  assert.deepEqual([y.pc.dcs.length - 1, took >= tries * intervalMs - 2], [tries, true], `C-proc-RULE-LINK-RECOVERY-UNIT③ · PL-SDK-DC-REOPEN — 다시 열기 tries(소진) 번 다 실패한 뒤(${took.toFixed(0)}ms ≥ ${tries} × ${intervalMs}) 그 서버 rebuilding`)
  await y.r.c.close()
})

test('SD-EFFECT-LINK-DC-REOPEN — 위 효과 dc.reopen 은 같은 PC 위 DC 를 새로 연다 · 시도 k 는 닫힌 뒤 k × dcReopen.intervalMs · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('dc.reopen'), { action: 'dc.reopen' })
    const x = await upLink()
    spy.reset()
    const pcs = FakePC.made.length
    const armed = armedMs(x.link, 'reopenTimer')
    const t0 = performance.now()
    x.pc.dcs[0]!.drop(); await tick()
    assert.deepEqual(planOf(spy, 'dcClosed').actions, ['dc.reopen'], 'SD-EFFECT-LINK-DC-REOPEN — plan() 이 dc.reopen 을 낸다')
    await until(() => x.pc.dcs.length === 2)
    const dc = x.pc.dcs[1]!
    assert.deepEqual([dc.label, dc.init.ordered, dc.init.maxRetransmits], ['unreliable', false, 0], 'SD-EFFECT-LINK-DC-REOPEN — 같은 PC 위 같은 꼴의 DC')
    assert.equal(FakePC.made.length, pcs, 'SD-EFFECT-LINK-DC-REOPEN — 새 PC 0(재협상 0)')
    await until(() => x.pc.dcs.length === 3)
    const I = OPTS.dcReopen.intervalMs
    const at = x.pc.dcs.slice(1).map((d) => d.at - t0)
    assert.ok(at[0]! >= I - 2 && armed[0]! <= I, `SD-EFFECT-LINK-DC-REOPEN — 시도 1 은 닫힌 뒤 1 × intervalMs — 그 전에 열지 않고(${at[0]!.toFixed(0)}ms) 그보다 늦게 걸지 않는다(${armed[0]}ms)`)
    assert.ok(at[1]! >= 2 * I - 2 && armed[2]! <= 2, `SD-EFFECT-LINK-DC-REOPEN — 시도 2 는 닫힌 뒤 2 × intervalMs — 그 전에 열지 않고(${at[1]!.toFixed(0)}ms) 시도 1 의 판정 뒤 더 기다리지 않는다(${armed[2]}ms)`)
    assert.deepEqual([spy.calls['reopened']![0], armed[1]], [['fail'], I], '시도 1 의 판정 시한 = 시도 2 시각')
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-EFFECT-LINK-SDP-RESTART — 위 효과 sdp.restart 는 새 ICE 자격으로 재협상한다(협상 큐) · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LB.effect('sdp.restart'), { action: 'sdp.restart' })
    const x = await upLink()
    await toRestart(x)
    spy.reset()
    const offers = x.pc.offers.length
    await answerRestart(x)
    assert.deepEqual(planOf(spy, 'restartRes').actions, ['sdp.restart'], 'SD-EFFECT-LINK-SDP-RESTART — plan() 이 sdp.restart 를 낸다')
    assert.equal(spy.n('negoRes'), 1, 'SD-EFFECT-LINK-SDP-RESTART — 협상 큐를 탄다(결과 negoRes)')
    assert.deepEqual(x.pc.offers.slice(offers), [{ iceRestart: true }], 'SD-EFFECT-LINK-SDP-RESTART — ICE 재시작 offer')
    assert.match(x.pc.remoteDescription!.sdp!, /a=ice-ufrag:pubUf2/, 'SD-EFFECT-LINK-SDP-RESTART — 새 자격으로 조립')
    assert.match(x.pc.remoteDescription!.sdp!, /a=setup:passive/, '지문 · setup 은 그대로')
    await x.r.c.close()
  } finally { spy.restore() }
})

// ══ 증상 ═══════════════════════════════════════════════════════════════

test('K-sym-IMPL-LINK-PROJECTION-1 — 위 상태기가 받지 않는 칸(OK 에 iceBack)을 넣으면 전이 기록 cause impossible 하나 · diagnostics 경고 하나 · 조용한 무시 0', async () => {
  const x = await upLink()
  const trace: { cause: string; layer: string; label: string }[] = []
  const warns: unknown[] = []
  x.r.c.diagnostics.on('transition', (t) => { if (t.layer === 'LINK') trace.push(t) })
  x.r.c.diagnostics.on('log', (e) => { if (e.level === 'warn' && e.ns === 'link') warns.push(e) })
  const took = x.link.enter('iceBack', 'inject', [])
  assert.equal(took, false, '위가 받지 않았다(null)')
  assert.deepEqual(trace.map((t) => [t.cause, t.label]), [['impossible', 'iceBack']], 'K-sym-IMPL-LINK-PROJECTION-1 — 전이 기록 cause:impossible 하나')
  assert.equal(warns.length, 1, 'K-sym-IMPL-LINK-PROJECTION-1 — diagnostics 경고 하나(조용한 무시 0)')
  assert.equal(x.link.state, 'up', '상태는 그대로')
  await x.r.c.close()
})

test('K-sym-IMPL-LINK-PROJECTION-2 — wobbly(DC 다시 열기) 중 ICE failed 면 다시 열기를 멈추고 restarting 하나 · 재구축 0(연:LINK.C.REOPEN.wait_over)', async () => {
  const x = await upLink()
  x.pc.dcs[0]!.drop(); await tick()
  await until(() => x.pc.dcs.length === 2)
  assert.equal(x.link.state, 'wobbly')
  const n = x.links.length
  x.pc.ice('failed'); await tick()
  const dcs = x.pc.dcs.length
  // 다시 열기가 남았다면 소진(→ 재구축)까지 갔을 시간 — 간격 × (시도 + 1) × 2
  const { tries, intervalMs } = x.r.core.cfg.dcReopen
  await tick(intervalMs * (tries + 1) * 2)
  assert.deepEqual(x.links.slice(n).map((i) => i.state), ['restarting'], 'K-sym-IMPL-LINK-PROJECTION-2 — restarting 하나(다시 열기 소진 → 재구축으로 가지 않는다)')
  assert.deepEqual([x.pc.dcs.length, x.link.st.ls === 'REBUILD'], [dcs, false], 'K-sym-IMPL-LINK-PROJECTION-2 — 다시 열기 중단(새 DC 0) · 재구축 0')
  await x.r.c.close()
})

test('C-proc-RULE-LINK-RECOVERY-UNIT①⑤ — 층별 판정(disconnected 는 기다림 · failed · LINK_EVENT 는 ICE_RESTART · DC 만 닫히면 다시 열기만) · 방 20개 서버 흔들림에도 복구 시작 1회', async () => {
  {
    const x = await upLink()
    const rs0 = restarts(x)
    x.pc.ice('disconnected'); await tick(OPTS.wobblyGraceMs / 2)
    assert.deepEqual([x.link.state, restarts(x) - rs0], ['wobbly', 0], 'C-proc-RULE-LINK-RECOVERY-UNIT① — ICE disconnected 는 기다림(재시작 0)')
    x.pc.ice('connected'); await tick(OPTS.wobblyGraceMs + 20)
    assert.deepEqual([x.link.state, restarts(x) - rs0], ['up', 0], 'C-proc-RULE-LINK-RECOVERY-UNIT① — 기다림 안에 돌아오면 재시작 0')
    x.pc.ice('disconnected')
    await until(() => restarts(x) - rs0 === 1)
    assert.equal(x.link.state, 'restarting', 'C-proc-RULE-LINK-RECOVERY-UNIT① — 기다림 만료 → ICE_RESTART')
    await x.r.c.close()
  }
  {
    const y = await upLink()
    const rs0 = restarts(y)
    y.pc.ice('failed')
    await until(() => restarts(y) - rs0 === 1)
    assert.equal(y.link.state, 'restarting', 'C-proc-RULE-LINK-RECOVERY-UNIT① — ICE failed → ICE_RESTART(기다리지 않음)')
    await y.r.c.close()
  }
  {
    const z = await upLink()
    const rs0 = restarts(z)
    await note(z.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'pubUf1' })
    await until(() => restarts(z) - rs0 === 1)
    assert.equal(z.link.state, 'restarting', 'C-proc-RULE-LINK-RECOVERY-UNIT① — LINK_EVENT(세대 맞음) → ICE_RESTART')
    await z.r.c.close()
  }
  {
    const w = await upLink()
    const [rs0, hb0, pcs0] = [restarts(w), heartbeats(w), FakePC.made.length]
    w.pc.dcs[0]!.drop(); await tick(OPTS.dcReopen.intervalMs + 20)
    w.pc.dcs[1]?.open(); await tick(OPTS.wobblyGraceMs + 20)
    assert.deepEqual([w.pc.dcs.length, w.link.state, restarts(w) - rs0, heartbeats(w) - hb0, FakePC.made.length - pcs0], [2, 'up', 0, 0, 0], 'C-proc-RULE-LINK-RECOVERY-UNIT① — DC 채널만 닫히면 같은 PC 위 다시 열기만(새 DC 1 · up · 재시작 0 · 점검 0 · 새 PC 0)')
    await w.r.c.close()
  }
  {
    const v = await upLink()
    for (let i = 2; i <= 20; i++) {
      const p = v.r.c.join(`r${i}`); await tick()
      v.r.ws.answer(joinFrame(v.r.ws, `r${i}`), joinBody(v.r, `r${i}`)); await p
    }
    await stand(FakePC.made)
    assert.equal([...v.r.core.rooms.values()].filter((m) => m.sfuId === 'sfu-a').length, 20, '한 서버에 방 20개')
    const [rs0, hb0, lk0] = [restarts(v), heartbeats(v), v.links.length]
    for (const p of FakePC.made) p.ice('failed')
    await note(v.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'pubUf1' })
    await until(() => restarts(v) - rs0 >= 1)
    await tick(60)
    const restarting = v.links.slice(lk0).filter((i) => i.state === 'restarting').length
    assert.deepEqual([restarts(v) - rs0, heartbeats(v) - hb0, restarting], [1, 1, 1], 'C-proc-RULE-LINK-RECOVERY-UNIT⑤ — 방 20개 서버 흔들림(PC 둘 failed · LINK_EVENT)에도 복구 시작 1회(점검 1 · ICE_RESTART 1 · restarting 알림 1)')
    await v.r.c.close()
  }
})

test('C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-2 — sfud 재기동(sfu_id 가 바뀜) 뒤 다시 입장은 새 Peer · 옛 연결 재사용 시도 0', async () => {
  const x = await upLink()
  const rs0 = restarts(x)
  await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t5')], 2, 'e2'))
  assert.equal(x.link.state, 'rebuilding')
  await until(() => x.r.ws.requests(Op.ROOM_JOIN).length === 2)
  const made0 = FakePC.made.length
  const sc: ServerConfig = { ...SA, sfu_id: 'sfu-a2', ice: { ...SA.ice, publish_ufrag: 'pubUfR', subscribe_ufrag: 'subUfR' } }
  x.r.ws.answer(joinFrame(x.r.ws, 'r1'), joinBody(x.r, 'r1', { sc, epoch: 'e2', jid: 'j-r1-new' }))
  await tick(150)
  await stand(FakePC.made.slice(made0))
  const fresh = x.r.core.links.get('sfu-a2')
  await tick(300)
  assert.ok(fresh && fresh !== x.link && fresh.peer !== null && FakePC.made.at(-1)!.remoteDescription !== null, 'C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-2 — 바뀐 sfu_id 에 새 Peer(옛 연결 객체가 아니다 · 협상됨)')
  // 옛 sfu_id 의 LinkCore 는 방 0 인 채 REBUILD 로 core.links 에 남는다(진단 links 에 rebuilding 으로 보인다) — 재사용 시도는 아니므로 이 단위 밖 · 본 세션에 결함 후보로 보고(20261125)
  assert.deepEqual([FakePC.made.slice(0, made0).every((p) => p.closed), x.link.peer, FakePC.made.length - made0, x.r.ws.requests(Op.ROOM_JOIN).length, x.r.core.rooms.get('r1')?.sfuId, restarts(x) - rs0], [true, null, 1, 2, 'sfu-a2', 0], 'C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-2 — 옛 연결 재사용 시도 0(300ms 동안 옛 PC 전부 닫힘 · 옛 연결 peer 없음 · 새 PC 는 새 sfu_id 의 하나뿐 · 다시 입장 1 · 옛 연결에 ICE_RESTART 0)')
  await x.r.c.close()
})

test('C-sym-R-LINK-ICE-RESTART-SYMPTOMS-1①② — ICE_RESTART 응답 뒤 재협상 1(정상) · 재협상을 빼면(주입) 새 자격이 SDP 에 안 실리고 되살아남 0', async () => {
  {
    const x = await upLink()
    await toRestart(x)
    const offers = x.pc.offers.length
    await answerRestart(x)
    assert.deepEqual([x.pc.offers.slice(offers), /a=ice-ufrag:pubUf2/.test(x.pc.remoteDescription!.sdp!)], [[{ iceRestart: true }], true], 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-1② — 정상 SDK: 응답 뒤 재협상 1(ICE 재시작 offer · 새 자격)')
    x.pc.ice('connected'); await tick(); await tick()
    assert.equal(x.link.state, 'up', 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-1② — 재협상 뒤 되살아난다')
    await x.r.c.close()
  }
  {
    // 주입 — 재협상을 뺀다(새 자격을 연결에 넘기지 않고 · 협상 큐도 돌리지 않는다). 가짜 PC 의 ICE 는 옛 자격이라 failed 에 머문다(1층 세계 가정 — 실제 브라우저 잔류는 3층 몫)
    const y = await upLink()
    await toRestart(y)
    const peer = y.link.peer as unknown as { restartWith(...a: unknown[]): void }
    peer.restartWith = () => undefined
    ;(y.link as unknown as { negotiate(): Promise<void> }).negotiate = async () => undefined
    const [offers, ups] = [y.pc.offers.length, y.links.filter((i) => i.state === 'up').length]
    await answerRestart(y)
    await tick(OPTS.iceRestartTimeoutMs * 2)
    assert.deepEqual([y.pc.offers.length - offers, /a=ice-ufrag:pubUf2/.test(y.pc.remoteDescription?.sdp ?? ''), y.pc.iceConnectionState, y.links.filter((i) => i.state === 'up').length - ups, y.link.state === 'up'], [0, false, 'failed', 0, false], 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-1① — 재협상 생략: 새 자격 SDP 0 · ICE failed 잔류 · 되살아남 0(up 알림 0)')
    await y.r.c.close()
  }
})

test('C-cond-RULE-DOC-COND-INDEX-23① — 두 서버에 방을 둔 채 한 서버 연결만 끊으면 그 서버만 재시작 · 재구축 — 다른 서버의 방 · 발행 · 발언권 변화 0', async () => {
  for (const cut of ['restart', 'rebuild'] as const) {
    const x = await upLink()
    const sesRebuilt: unknown[] = []
    x.r.c.on('rebuilt', () => sesRebuilt.push(1))
    const media = x.r.core.media as unknown as { reregisterAll(s: string | null): void }
    const orig = media.reregisterAll.bind(media)
    const rereg: (string | null)[] = []
    media.reregisterAll = (s) => { rereg.push(s); orig(s) }
    const madeA = FakePC.made.length
    const p = x.r.c.join('rb'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'rb'), joinBody(x.r, 'rb', { sc: SB })); await p
    await stand(FakePC.made.slice(madeA))
    const pcsB = FakePC.made.slice(madeA)
    const linkB = x.r.core.links.get('sfu-b')!
    const rb = x.r.c.rooms.get('rb')!
    const before = [linkB.state, rb.state, rb.ptt.state.trusted, x.r.ws.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === 'rb').length]
    assert.deepEqual(before, ['up', 'joined', true, 1])
    rereg.length = 0
    const rs0 = x.r.ws.requests(Op.ICE_RESTART).length
    if (cut === 'restart') { x.pc.ice('failed'); await until(() => x.r.ws.requests(Op.ICE_RESTART).length > rs0) }
    else { x.pc.sctp!.set('closed'); await until(() => x.r.ws.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === 'r1').length === 2) }
    await tick(60)
    assert.equal(x.link.state, cut === 'restart' ? 'restarting' : 'rebuilding', `끊은 서버(sfu-a)만 ${cut}`)
    const restartsB = x.r.ws.requests(Op.ICE_RESTART).slice(rs0).filter((f) => (f.body as { sfu_id: string }).sfu_id !== 'sfu-a').length
    const after = [linkB.state, rb.state, rb.ptt.state.trusted, x.r.ws.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === 'rb').length]
    assert.deepEqual([after, pcsB.some((q) => q.closed), restartsB, rereg.filter((s) => s !== 'sfu-a')], [before, false, 0, []], `C-cond-RULE-DOC-COND-INDEX-23① — sfu-a ${cut} 동안 sfu-b 의 연결(up · PC 닫힘 0 · ICE_RESTART 0) · 방(joined · 다시 입장 0) · 발언권(trusted) · 발행(다시 걸기 0) 변화 0`)
    assert.equal(sesRebuilt.length, 0, `C-cond-RULE-DOC-COND-INDEX-23② — 한 서버 연결의 ${cut} 은 세션 전체 재구축(rebuilt)이 아니다(2008 · 새 세션 · 창 초과에서만)`)
    await x.r.c.close()
  }
})

test('C-sym-R-SES-RESUME-SYMPTOMS-3 — 이어받기 뒤 죽은 서버(sfu-a)의 방은 그 서버만 재구축 1 — 살아 있는 서버(sfu-b)의 방 · 연결 변화 0 · 세션 재구축(rebuilt) 0', async () => {
  const x = await upLink()
  const sesRebuilt: unknown[] = []
  x.r.c.on('rebuilt', () => sesRebuilt.push(1))
  const madeA = FakePC.made.length
  const p = x.r.c.join('rb'); await tick()
  x.r.ws.answer(joinFrame(x.r.ws, 'rb'), joinBody(x.r, 'rb', { sc: SB })); await p
  await stand(FakePC.made.slice(madeA))
  const pcsB = FakePC.made.slice(madeA)
  const linkB = x.r.core.links.get('sfu-b')!
  const joinsOf = (room: string): number => FakeWS.made.reduce((n, w) => n + w.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === room).length, 0)
  const restartsB = (): number => FakeWS.made.reduce((n, w) => n + w.requests(Op.ICE_RESTART).filter((f) => (f.body as { sfu_id: string }).sfu_id === 'sfu-b').length, 0)
  const before = { r1: joinsOf('r1'), rb: joinsOf('rb'), restartsB: restartsB() }
  x.r.ws.close(); await tick(5)
  x.pc.sctp!.dtls('closed')
  const ws = FakeWS.made.at(-1)!
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
  const room = (seq: number): unknown => ({ participants: [mem('u1')], me: mem('u1'), tracks: [], version: { epoch: 'e1', seq } })
  ws.reply(Op.RESUME, { snapshot: { r1: room(9), rb: room(9) }, publications: [], mline_tables: [] })
  for (let i = 0; i < 15; i++) await tick()
  assert.equal(x.link.state, 'rebuilding', '판정 불가 — 죽은 sfu-a 가 재구축에 들지 않았다')
  assert.deepEqual([joinsOf('r1') - before.r1, joinsOf('rb') - before.rb, restartsB() - before.restartsB, linkB.state, pcsB.some((q) => q.closed), sesRebuilt.length], [1, 0, 0, 'up', false, 0],
    'C-sym-R-SES-RESUME-SYMPTOMS-3 — 죽은 서버의 방 r1 만 ROOM_JOIN 다시 1 · 살아 있는 서버 sfu-b 의 방 rb 입장 0 · ICE_RESTART 0 · 연결 up · PC 닫힘 0 · 세션 재구축 0')
  await x.r.c.close()
})

// ══ 누락 시험 웹 SDK 1층 묶음 7 — 신호 op 의 SDK 쪽(ICE_RESTART · LINK_EVENT · MLINE_EVENT · 3010) ══════════════════

test('CP-OP-ICE-RESTART① — 2pc 는 응답의 자격 두 벌(publish · subscribe)을 두 연결에 각각 싣는다', async () => {
  const x = await upLink({ mlines: [row('0', 't2')], tracks: [tr('t2')] })
  await tick(); await tick()
  const sub = FakePC.made.find((q) => q.remoteDescription?.type === 'offer')!
  await toRestart(x)
  await answerRestart(x)
  await tick(); await tick()
  assert.deepEqual([/a=ice-ufrag:pubUf2/.test(x.pc.remoteDescription!.sdp!), /a=ice-ufrag:subUf2/.test(sub.remoteDescription!.sdp!)], [true, true], 'CP-OP-ICE-RESTART①의 2pc — 발행 연결엔 publish 자격 · 구독 연결엔 subscribe 자격(두 벌)')
  await x.r.c.close()
})

test('CP-OP-LINK-EVENT④ — 모르는 type 의 LINK_EVENT 는 ACK 만 — 지금 세대 ufrag 를 실어 와도 복구 시작 0', async () => {
  const x = await upLink()
  const [rs0, hb0] = [restarts(x), heartbeats(x)]
  await note(x.r, Op.LINK_EVENT, { type: 'probe', sfu_id: 'sfu-a', ufrag: 'pubUf1' })
  await tick(30)
  const acks = x.r.ws.frames().filter((f) => f.op === Op.LINK_EVENT && f.kind === 'ok').length
  assert.deepEqual([acks, x.link.state, restarts(x) - rs0, heartbeats(x) - hb0], [1, 'up', 0, 0], 'CP-OP-LINK-EVENT④ — ACK 1 · 연결 up 그대로 · ICE_RESTART 0 · WS 점검 0')
  await x.r.c.close()
})

test('CP-OP-MLINE-EVENT② — 새 arev 라도 표 내용이 같으면 재협상 0(차례 번호만 오른다)', async () => {
  const x = await upLink({ mlines: [row('0', 't2')], tracks: [tr('t2')] })
  await tick(); await tick()
  const sub = FakePC.made[1]!
  const offers = sub.remotes.length
  const peer = x.link.peer as unknown as { negotiate(): Promise<unknown> }
  const orig = peer.negotiate.bind(peer)
  let negos = 0
  peer.negotiate = () => { negos++; return orig() }
  await mline(x, 2, [row('0', 't2')])
  await tick(); await tick()
  assert.deepEqual([x.link.st.arev, negos, sub.remotes.length - offers], [2, 0, 0], 'CP-OP-MLINE-EVENT② — arev 2 반영 · 같은 내용이라 재협상 0(연결 협상 호출 0 · 구독 SDP 적용 0)')
  await x.r.c.close()
})

test('CP-CODE-PEER-NOT-FOUND② — ICE_RESTART 가 3010 이면 그 서버만 재구축 1(다시 입장) — 다른 서버의 연결 · 방 변화 0', async () => {
  const x = await upLink()
  const madeA = FakePC.made.length
  const p = x.r.c.join('rb'); await tick()
  x.r.ws.answer(joinFrame(x.r.ws, 'rb'), joinBody(x.r, 'rb', { sc: SB })); await p
  await stand(FakePC.made.slice(madeA))
  const pcsB = FakePC.made.slice(madeA)
  const linkB = x.r.core.links.get('sfu-b')!
  const rb = x.r.c.rooms.get('rb')!
  const joins = (id: string): number => x.r.ws.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === id).length
  const before = [linkB.state, rb.state, joins('rb')]
  await toRestart(x)
  await answerRestart(x, { code: 3010, name: 'PEER_NOT_FOUND', permanent: false }, false)
  for (let i = 0; i < 300 && joins('r1') < 2; i++) await tick(5)
  await tick(30)
  assert.deepEqual([x.link.state, joins('r1')], ['rebuilding', 2], 'C-proc-RULE-LINK-RECOVERY-UNIT③ · CP-CODE-PEER-NOT-FOUND② — 3010(3xxx 치료 불가) → 그 서버(sfu-a) 재구축 1(r1 다시 입장)')
  assert.deepEqual([[linkB.state, rb.state, joins('rb')], pcsB.some((q) => q.closed)], [before, false], 'CP-CODE-PEER-NOT-FOUND② — 다른 서버(sfu-b) 연결 up · 방 joined · 다시 입장 0 · PC 닫힘 0')
  await x.r.c.close()
})

test('CP-OP-MLINE-EVENT③ — 구독 SDP 는 배정표만으로: 빈 줄도 다른 줄과 똑같이(sendonly · 같은 port · msid · ssrc · BUNDLE) · 코덱 줄은 표의 마지막 코덱 목록', async () => {
  const x = await upLink({ mlines: [row('0', 't2'), row('1', 't3')], tracks: [tr('t2'), tr('t3')] })
  await tick(); await tick()
  const sub = FakePC.made.find((q) => q.remoteDescription?.type === 'offer')!
  await mline(x, 2, [row('0', undefined), row('1', 't3')], SA, { ...TCODECS, video: [{ codec: 'VP8', pt: 98 }, ...TCODECS.video] })
  await tick(); await tick()
  const sdp = sub.remoteDescription!.sdp!
  const sec = (mid: string): string[] => { const ss = sdp.split('\r\nm=').map((t) => t.split('\r\n')); return ss.find((l) => l.includes(`a=mid:${mid}`))! }
  const [empty, full] = [sec('0'), sec('1')]
  const shape = (l: string[]): unknown => [l[0]!.split(' ')[1], l.includes('a=sendonly'), l.includes('a=inactive'), l.some((y) => y.startsWith('a=msid:')), l.some((y) => y.startsWith('a=ssrc:'))]
  assert.deepEqual(shape(empty), shape(full), 'CP-OP-MLINE-EVENT③ — 빈 줄(mid 0)도 채운 줄(mid 1)과 같은 꼴: port · sendonly · inactive 0 · msid · ssrc')
  assert.deepEqual([/a=group:BUNDLE( \S+)* 0( |\r|$)/m.test(sdp), empty.includes('a=rtpmap:98 VP8/90000'), full.includes('a=rtpmap:98 VP8/90000'), full.includes('a=rtpmap:102 H264/90000')], [true, true, true, true], 'CP-OP-MLINE-EVENT③ — 빈 줄도 BUNDLE 그대로 · 코덱 줄은 표의 마지막 코덱 목록(98 VP8 · 102 H264 — 영상 줄 모두 같은 목록)')
  await x.r.c.close()
})

test('C-sym-RULE-SUB-RESTING-HAS-PT-1② — 쉬는 트랙으로 줄이 비어도(track_id 없음 · 튜플 · SSRC · stream_id 그대로) 구독 SDP 의 그 m-line 은 직전 확정본과 글자 단위로 같고 inactive 가 아니다', async () => {
  const x = await upLink({ mlines: [row('0', 't2'), row('1', 't3')], tracks: [tr('t2'), tr('t3')] })
  await tick(); await tick()
  const sub = FakePC.made.find((q) => q.remoteDescription?.type === 'offer')!
  await mline(x, 2, [row('0', 't2'), row('1', 't3')])
  await tick(); await tick()
  const sec = (sdp: string, mid: string): string[] => sdp.split('\r\nm=').map((t) => t.split('\r\n')).find((l) => l.includes(`a=mid:${mid}`))!
  const before = sec(sub.remoteDescription!.sdp!, '0')
  assert.ok(before.some((y) => y.startsWith('a=ssrc:')), '전제 — 채운 줄에 ssrc 가 있다')
  const applied0 = sub.remotes.length
  await mline(x, 3, [{ ...row('0', undefined) }, row('1', 't3')])
  await tick(20)
  const after = sec(sub.remoteDescription!.sdp!, '0')
  assert.equal(sub.remotes.length, applied0, 'C-sym-RULE-SUB-RESTING-HAS-PT-1② — 줄을 비운 표가 와도 구독 SDP 가 직전과 같아 새 원격 SDP 적용(재협상) 0')
  assert.deepEqual(after.slice(1), before.slice(1), 'C-sym-RULE-SUB-RESTING-HAS-PT-1② — 비운 줄(mid 0)의 m-line 은 직전 확정본과 글자 단위로 같다(m= 첫 줄 제외한 속성 전부 — 튜플 · ssrc · stream_id · 방향)')
  assert.equal(after.includes('a=inactive'), false, 'C-sym-RULE-SUB-RESTING-HAS-PT-1② — 비운 줄도 inactive 로 쓰지 않는다')
  await x.r.c.close()
})

// ══ 누락 시험 웹 SDK 1층 묶음 8 — 정책 손잡이(PL-SDK-*) · 기본값은 정책서 값 · 동작은 줄인 값으로 ══════════════════

test('PL-SDK-WOBBLY-GRACE-MS — 기본 2,000 · ICE disconnected 는 기다림 안에 돌아오면 재시작 0 · 넘기면 기다림 뒤 재시작 1 · DC 만 닫힘엔 기다림 0', async () => {
  assert.equal(DEFAULTS.wobblyGraceMs, 2000, 'PL-SDK-WOBBLY-GRACE-MS — 기본값 2,000(정책:sdk.wobblyGraceMs)')
  {
    const g = 300
    const x = await upLink({ wobblyGraceMs: g })
    const rs0 = restarts(x)
    x.pc.ice('disconnected'); await tick(20)
    x.pc.ice('connected'); await tick(g + 60)
    assert.deepEqual([restarts(x) - rs0, x.link.state], [0, 'up'], 'PL-SDK-WOBBLY-GRACE-MS — 기다림 안에 돌아옴(1s 꼴) → 재시작 0')
    await x.r.c.close()
  }
  {
    const x = await upLink()
    const g = OPTS.wobblyGraceMs
    const [rs0, hb0] = [restarts(x), heartbeats(x)]
    const armed = armedMs(x.link, 'grace')
    const t0 = performance.now()
    x.pc.ice('disconnected')
    await until(() => heartbeats(x) > hb0 || restarts(x) > rs0)
    const took = performance.now() - t0
    await until(() => restarts(x) > rs0)
    await tick(100)
    assert.deepEqual([armed, took >= g - 2, restarts(x) - rs0], [[g], true, 1], `PL-SDK-WOBBLY-GRACE-MS — 기다림 안엔 점검 · 재시작 0(첫 점검 ${took.toFixed(0)}ms) · 기다림을 넘기면(3s 꼴) 그 뒤 재시작 1`)
    await x.r.c.close()
  }
  {
    const x = await upLink({ wobblyGraceMs: 5000 })
    const dcs = x.pc.dcs.length
    const armed = armedMs(x.link, 'grace')
    x.pc.dcs[0]!.drop(); await until(() => x.pc.dcs.length > dcs)
    assert.deepEqual([x.pc.dcs.length - dcs, armed], [1, []], 'PL-SDK-WOBBLY-GRACE-MS — DC 만 닫히면 기다림(5s) 없이 다시 열기 시도(dcReopen 간격 뒤)')
    await x.r.c.close()
  }
})

/** 재시작 실패(5xxx) 뒤 다음 ICE_RESTART 까지(WS 점검의 수신 확인 주기 50ms 가 더해진다 — signaling probe) */
async function failGaps(x: X, n: number): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const k = restarts(x)
    const s = performance.now()
    await answerRestart(x, { code: 5001, name: 'INTERNAL', permanent: false }, false)
    for (let j = 0; j < 400 && restarts(x) === k; j++) await tick(5)
    out.push(Math.round(performance.now() - s))
  }
  return out
}

test('PL-SDK-ICE-RESTART-BACKOFF-MS — 기본은 세션 사다리 칸값(10 칸) · 칸을 다 쓰면 끝 칸 되풀이 · 연속 실패에도 재구축 승격 0', async () => {
  assert.deepEqual(settle({ base: 'b', tokenProvider: async () => 't' }).iceRestartBackoffMs, SES.LADDER.waits, 'PL-SDK-ICE-RESTART-BACKOFF-MS — 기본 = 연:RULE-SES-BACKOFF-LADDER 칸값')
  assert.equal(SES.LADDER.waits.length, 10, 'PL-SDK-ICE-RESTART-BACKOFF-MS — 사다리 10 칸 · 11번째부터 끝 칸')
  const x = await upLink({ iceRestartBackoffMs: [0, 60, 120] })
  const armed = armedMs(x.link, 'checkTimer')
  await toRestart(x)
  const gaps = await failGaps(x, 7)
  assert.deepEqual(armed.slice(-4), [120, 120, 120, 120], `PL-SDK-ICE-RESTART-BACKOFF-MS — 칸을 다 쓴 뒤 간격은 끝 칸(120)을 되풀이: ${JSON.stringify(armed)}`)
  assert.ok(gaps.slice(-4).every((ms) => ms >= 120 - 2), `PL-SDK-ICE-RESTART-BACKOFF-MS — 건 만큼 실제로 기다린다: ${JSON.stringify(gaps)}`)
  assert.deepEqual([x.link.state, x.r.ws.requests(Op.ROOM_JOIN).length], ['restarting', 1], 'C-proc-RULE-LINK-RECOVERY-UNIT③ · PL-SDK-ICE-RESTART-BACKOFF-MS — 재시작 8 번 실패에도 재구축 승격 0(시한 · 횟수로 올라가지 않는다 · 다시 입장 0)')
  await x.r.c.close()
})

test('PL-SDK-ICE-RESTART-BACKOFF-MS — 시도 번호 = 칸 번호: 첫 점검 칸[0] · n 번째 다시 하기 칸[n] · 0ms 재시도는 첫 점검 하나뿐', async () => {
  const L = [0, 60, 120, 180]
  const x = await upLink({ iceRestartBackoffMs: L })
  const armed = armedMs(x.link, 'checkTimer')
  await toRestart(x)
  const gaps = await failGaps(x, 4)
  const want = [L[1]!, L[2]!, L[3]!, L[3]!]
  assert.equal(armed[0], L[0], 'PL-SDK-ICE-RESTART-BACKOFF-MS — 첫 점검은 칸[0](0ms)')
  assert.deepEqual(armed.slice(1), want, 'PL-SDK-ICE-RESTART-BACKOFF-MS — n 번째 다시 하기의 간격은 칸[n](60 · 120 · 180 · 끝 칸 되풀이) · 0ms 다시 하기 0(곧바로 다시 하는 것은 첫 점검뿐)')
  assert.ok(gaps.every((ms, i) => ms >= want[i]! - 2), `PL-SDK-ICE-RESTART-BACKOFF-MS — 건 만큼 실제로 기다린다: ${JSON.stringify(gaps)}`)
  await x.r.c.close()
})

test('PL-SDK-RECOVERY-STABLE-MS — up 뒤 안정 유예 안에 다시 실패하면 시도 계수 유지(다음 칸 대기 — 0ms 재시도 0) · 유예가 지나면 계수 0(칸[0] = 곧바로 점검)', async () => {
  const L = [0, 300]
  const x = await upLink({ iceRestartBackoffMs: L, recoveryStableMs: 300, iceRestartTimeoutMs: 5000 })
  const armed = armedMs(x.link, 'checkTimer')
  await toRestart(x)
  await answerRestart(x)
  x.pc.ice('connected'); await tick(); await tick()
  assert.equal(x.link.state, 'up', '전제 — 재시작으로 되살아남')
  const k1 = restarts(x); const s1 = performance.now()
  x.pc.ice('failed')
  for (let j = 0; j < 400 && restarts(x) === k1; j++) await tick(5)
  const kept = Math.round(performance.now() - s1)
  await answerRestart(x)
  x.pc.ice('connected'); await tick(); await tick()
  await tick(300 + 60)
  const k2 = restarts(x)
  x.pc.ice('failed')
  for (let j = 0; j < 400 && restarts(x) === k2; j++) await tick(5)
  assert.deepEqual(armed, [L[0], L[1], L[0]], 'PL-SDK-RECOVERY-STABLE-MS — 유예 안 재실패는 계수 유지(칸[1] 대기) · 유예 뒤 재실패는 계수 0(칸[0] = 곧바로 점검)')
  assert.ok(kept >= L[1]! - 2, `PL-SDK-RECOVERY-STABLE-MS — 건 만큼 실제로 기다린다(${kept}ms)`)
  await x.r.c.close()
})

test('PL-SDK-WS-PROBE-TIMEOUT-MS — 기본 2,000 · 점검 시한 안 무수신이면 소켓을 닫아 세션 층으로 · 산 WS 는 곧바로 재시작으로(오판 0)', async () => {
  assert.equal(DEFAULTS.wsProbeTimeoutMs, 2000, 'PL-SDK-WS-PROBE-TIMEOUT-MS — 기본값 2,000(정책:sdk.wsProbeTimeoutMs)')
  {
    const x = await upLink({ wsProbeTimeoutMs: 200 })
    FakeWS.auto.delete(Op.HEARTBEAT)
    const rs0 = restarts(x)
    const t0 = performance.now()
    x.pc.ice('failed')
    await until(() => x.r.ws.readyState === 3)
    const took = performance.now() - t0
    await tick(20)
    assert.deepEqual([took >= 200 - 2, x.r.ws.readyState, x.r.c.session.state, restarts(x) - rs0], [true, 3, 'resuming', 0], 'PL-SDK-WS-PROBE-TIMEOUT-MS — 반쯤 열린 WS: 시한(200) 안엔 그대로 · 시한 넘겨 무수신이면 LEAVE 없이 닫고 세션 층(resuming) · ICE_RESTART 0')
    FakeWS.auto.set(Op.HEARTBEAT, {})
    await x.r.c.close()
  }
  {
    const x = await upLink({ wsProbeTimeoutMs: 5000 })
    const rs0 = restarts(x)
    x.pc.ice('failed')
    await until(() => restarts(x) > rs0)
    assert.deepEqual([restarts(x) - rs0, x.r.ws.readyState], [1, 1], 'PL-SDK-WS-PROBE-TIMEOUT-MS — 산 WS: 응답으로 곧바로 ICE_RESTART(시한까지 안 기다림 · 소켓 닫음 0)')
    await x.r.c.close()
  }
})

test('C-proc-RULE-LINK-RECOVERY-UNIT 의 WS 점검 앞 반쪽 — ICE failed 에 WS 가 무응답이면 점검 HEARTBEAT 1 · 소켓을 LEAVE 없이 닫고 세션 층으로(재시작 0 · 재구축 0) · 뒤따르는 RESUME 이 성공해 세션이 돌아온다', async () => {
  const x = await upLink({ wsProbeTimeoutMs: 200 })
  FakeWS.auto.delete(Op.HEARTBEAT)
  try {
    const ws1 = x.r.ws
    const hb0 = heartbeats(x), rs0 = restarts(x), joins0 = ws1.requests(Op.ROOM_JOIN).length, pcs0 = FakePC.made.length
    x.pc.ice('failed')
    await until(() => ws1.readyState === 3 && FakeWS.made.length === 2 && FakeWS.made[1]!.readyState === 0)
    assert.deepEqual([heartbeats(x) - hb0, ws1.requests(Op.LEAVE).length, restarts(x) - rs0], [1, 0, 0], 'C-proc-RULE-LINK-RECOVERY-UNIT WS 점검 — 점검 HEARTBEAT 정확히 1 · 닫을 때 LEAVE 0(세션을 폐기하지 않는다) · ICE_RESTART 0')
    const ws2 = FakeWS.made[1]!
    ws2.open(); await tick()
    ws2.reply(Op.BIND, BIND_OK); await tick(); await tick()
    assert.equal(ws2.requests(Op.RESUME).length, 1, 'C-proc-RULE-LINK-RECOVERY-UNIT WS 점검 — 세션 층이 새 소켓에서 RESUME 하나를 보낸다(새 세션 0)')
    ws2.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: { epoch: 'e1', seq: 1 } } }, publications: [], mline_tables: [] })
    for (let i = 0; i < 10; i++) await tick()
    assert.deepEqual([x.r.c.session.state, ws2.requests(Op.ROOM_JOIN).length + ws1.requests(Op.ROOM_JOIN).length - joins0, FakePC.made.length - pcs0], ['active', 0, 0], 'C-proc-RULE-LINK-RECOVERY-UNIT WS 점검 — RESUME 성공으로 세션이 돌아온다(active) · 다시 입장 0 · 새 PeerConnection 0(재구축 0)')
  } finally { FakeWS.auto.set(Op.HEARTBEAT, {}) }
  await x.r.c.close()
})

test('PL-SDK-PLAYOUT-DELAY-MS — 기본은 설정하지 않음(null) · 수신 트랙 jitterBufferTarget 을 건드리지 않는다 · setReceive 때만 건다', async () => {
  assert.equal(DEFAULTS.playoutDelayMs, null, 'PL-SDK-PLAYOUT-DELAY-MS — 기본값 null(정책:sdk.playoutDelayMs)')
  const sets: unknown[] = []
  const orig = FakePC.prototype.setRemoteDescription
  FakePC.prototype.setRemoteDescription = async function (this: FakePC, d: Desc) {
    await orig.call(this, d)
    for (const t of this.trs) {
      if ('jitterBufferTarget' in t.receiver) continue
      let v: unknown = null   // 표준의 처음 값 — 정하지 않음
      Object.defineProperty(t.receiver, 'jitterBufferTarget', { get: () => v, set: (y: unknown) => { sets.push(y); v = y }, enumerable: true, configurable: true })
    }
  }
  try {
    const got: RemoteTrack[] = []
    const x = await upLink({ mlines: [row('0', 't2')], tracks: [tr('t2')] })
    x.room.on('track', (t) => got.push(t))
    for (const t of x.room.tracks) got.push(t as RemoteTrack)
    await until(() => got.length >= 1)
    await tick(30)
    assert.deepEqual(sets, [], 'PL-SDK-PLAYOUT-DELAY-MS — 수신 트랙이 서도 jitterBufferTarget 설정 0')
    got[0]!.setReceive({ playoutDelayMs: 120 })
    got[0]!.setReceive({ playoutDelayMs: null })
    assert.deepEqual(sets, [120, null], 'PL-SDK-PLAYOUT-DELAY-MS — setReceive 가 부를 때만 건다(120 → null)')
    await x.r.c.close()
  } finally { FakePC.prototype.setRemoteDescription = orig }
})

// ══ 되살리기 횟수와 포기(연:DEV-LINK-GIVE-UP) ═══════════════════════════════════════════════════

/** ICE_RESTART 가 번번이 실패해 횟수를 다 쓴다 — 서버 · 방은 멀쩡하고 미디어만 안 된다. 보낸 ICE_RESTART 수를 돌려준다 */
async function exhaustLink(x: X): Promise<number> {
  const n0 = restarts(x)
  x.pc.ice('failed')
  for (let i = 0; i < 60 && x.link.state !== 'lost'; i++) {
    const n = restarts(x)
    if (n > n0 + i) await answerRestart(x, { code: 5001, name: 'INTERNAL', permanent: false }, false)
    else { i--; await tick(5) }
  }
  assert.equal(x.link.state, 'lost', 'stand check — 포기했다')
  return restarts(x) - n0
}

const snap = (id: string, epoch = 'e1', seq = 1): Record<string, unknown> => ({ [id]: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: { epoch, seq } } })

/** 끊고 다시 붙는다 — body 가 null 이면 서버가 세션을 새로 지었다 */
async function rebind(x: X, body: unknown): Promise<FakeWS> {
  const old = x.r.ws
  old.close()
  await until(() => FakeWS.made.at(-1) !== old && FakeWS.made.at(-1)!.readyState === 0)
  const ws = FakeWS.made.at(-1)!
  ws.open(); await tick()
  ws.reply(Op.BIND, body === null ? { ...BIND_OK, session_id: 's-2' } : BIND_OK); await tick(); await tick()
  if (body !== null) { ws.reply(Op.RESUME, body); await tick(); await tick() }
  x.r.ws = ws
  return ws
}

test('C-cond-COND-LINK-RECOVER-AS-SESSION-1 — 미디어 연결의 되살리기 횟수와 간격 표가 세션 재접속과 같다', () => {
  assert.equal(LINK.COUNTS.CRecover, SES.COUNTS.CBackoff, 'C-cond-COND-LINK-RECOVER-AS-SESSION-1① — 횟수')
  const cfg = settle({ base: 'https://hub.example', tokenProvider: async () => 'tok' })
  assert.deepEqual([...cfg.iceRestartBackoffMs], [...SES.LADDER.waits], 'C-cond-COND-LINK-RECOVER-AS-SESSION-1② — 간격 표')
})

test('SD-EFFECT-LINK-APP-LINK-FAILED①②③ — 되살리기를 열 번 하고도 안 되면 link{lost} 하나 · health offline · 방과 WS 는 그대로 · 그 뒤 망 신호 · 통지 · 이어받기에 재시작 · 재입장 0', async () => {
  const g = globalThis as unknown as { window?: unknown }
  const prev = g.window
  const win = new EventTarget()
  g.window = win
  try {
    const x = await upLink()
    x.links.length = 0
    assert.equal(await exhaustLink(x), LINK.COUNTS.CRecover, '재시작을 정한 횟수만큼만 한다')
    const lost = x.links.filter((l) => l.state === 'lost')
    assert.deepEqual([lost.length, lost[0]?.server, x.r.c.health], [1, 'sfu-a', 'offline'], 'SD-EFFECT-LINK-APP-LINK-FAILED①')
    assert.deepEqual([x.room.state, x.room.link, x.r.c.session.state, x.r.ws.requests(Op.ROOM_LEAVE).length, x.pc.closed], ['joined', 'lost', 'active', 0, true], 'SD-EFFECT-LINK-APP-LINK-FAILED② — 방 · WS 그대로 · 미디어 연결만 닫힘')
    const seen = (): number[] => [restarts(x), x.r.ws.requests(Op.ROOM_JOIN).length, FakePC.made.length]
    const before = seen()
    win.dispatchEvent(new Event('online')); await tick(30)
    await note(x.r, Op.LINK_EVENT, { type: 'suspect', sfu_id: 'sfu-a', ufrag: 'pubUf' })
    await note(x.r, Op.LINK_EVENT, { type: 'dead', sfu_id: 'sfu-a', ufrag: 'pubUf' }); await tick(30)
    assert.deepEqual([seen(), x.link.state], [before, 'lost'], 'SD-EFFECT-LINK-APP-LINK-FAILED③ — 망 신호 · 통지')
    const ws = await rebind(x, { snapshot: snap('r1'), publications: [], mline_tables: [] })
    await tick(30)
    assert.deepEqual([ws.requests(Op.ICE_RESTART).length, ws.requests(Op.ROOM_JOIN).length, FakePC.made.length, x.link.state, x.room.state], [0, 0, before[2], 'lost', 'joined'], 'SD-EFFECT-LINK-APP-LINK-FAILED③ — 이어받기')
    await note(x.r, Op.PARTICIPANT_EVENT, { type: 'joined', room_id: 'r1', user_id: 'u7', select: false, participant_type: 0, version: { epoch: 'e1', seq: 2 } })
    assert.ok(x.room.participants.some((q) => q.userId === 'u7'), 'SD-EFFECT-LINK-APP-LINK-FAILED② — 명단은 계속 온다')
    await x.r.c.close()
  } finally { g.window = prev }
})

test('SD-ENTRY-LINK-STABLE①② — 선 뒤 recoveryStableMs 동안 안 끊기면 ENTRY.stable 하나 · 횟수 0 · 그 전에 끊기면 0 · 횟수가 이어진다', async () => {
  const spy = spyOn()
  const S = 300
  const heal = async (x: X): Promise<void> => {
    await toRestart(x); await answerRestart(x)
    x.pc.ice('checking'); await tick(); x.pc.ice('connected'); await tick(); await tick()
    assert.equal(x.link.state, 'up', 'stand check')
  }
  try {
    const x = await upLink({ recoveryStableMs: S, iceRestartTimeoutMs: 5000 })
    spy.reset()
    await heal(x)
    assert.equal(x.link.st.tries, 1)
    x.pc.ice('failed'); await tick(S + 60)
    assert.equal(spy.n('stable'), 0, 'SD-ENTRY-LINK-STABLE② — 유예 전에 끊겼다')
    await until(() => x.link.st.tries === 2)
    await answerRestart(x)
    x.pc.ice('checking'); await tick(); x.pc.ice('connected'); await tick(); await tick()
    assert.deepEqual([x.link.state, x.link.st.tries], ['up', 2], 'SD-ENTRY-LINK-STABLE② — 횟수가 이어진다')
    await until(() => spy.n('stable') === 1)
    assert.equal(x.link.st.tries, 0, 'SD-ENTRY-LINK-STABLE①')
    await tick(S + 60)
    assert.equal(spy.n('stable'), 1)
    await x.r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-LINK-REVIVE①② — 포기한 서버의 방에 앱이 다시 들어오면 ENTRY.revive 하나 · 그 서버를 다시 세운다(남은 방도 함께) · 포기하지 않은 서버면 재구축 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(LINK.REACTS.revive, ['ROOM:link.revive'], '위가 정한 부르는 곳 하나')
    const x = await upLink()
    const second = async (): Promise<Room> => {
      const p = x.r.c.join('r2'); await tick()
      x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2')); await tick()
      return p
    }
    const pcs = FakePC.made.length
    let h2 = await second()
    assert.deepEqual([x.link.state, FakePC.made.length], ['up', pcs], 'SD-ENTRY-LINK-REVIVE② — 멀쩡한 서버면 재구축 0')
    await exhaustLink(x)
    const left = h2.leave(); await tick()
    x.r.ws.answer(leaveFrame(x.r.ws, 'r2'), {}); await left
    assert.deepEqual([x.link.state, x.room.state], ['lost', 'joined'], '방 하나가 나가도 남은 방은 그대로 · lost 그대로')
    spy.reset()
    const made = FakePC.made.length
    const joins = (id: string): number => x.r.ws.requests(Op.ROOM_JOIN).filter((f) => (f.body as { room_id: string }).room_id === id).length
    const before = [joins('r1'), joins('r2')]
    const p = x.r.c.join('r2'); await tick()
    x.r.ws.answer(joinFrame(x.r.ws, 'r2'), joinBody(x.r, 'r2')); await tick(); await tick()
    assert.equal(spy.n('revive'), 1, 'SD-ENTRY-LINK-REVIVE① — 입구 하나')
    for (let i = 0; i < 4; i++) {
      for (const id of ['r1', 'r2']) { const f = joinFrame(x.r.ws, id); if (joins(id) > before[id === 'r1' ? 0 : 1]!) x.r.ws.answer(f, joinBody(x.r, id, { subs: ['r1', 'r2'] })) }
      await tick(5)
      await stand(FakePC.made.slice(made))
    }
    h2 = await p
    await until(() => x.r.core.links.get('sfu-a')?.state === 'up')
    assert.equal(joins('r1') - before[0]!, 1, 'SD-ENTRY-LINK-REVIVE① — 남은 방도 그 서버 재구축에 한 번 다시 들어간다')
    assert.deepEqual([x.room.state, h2.state, FakePC.made.length > made], ['joined', 'joined', true])
    await x.r.c.close()
  } finally { spy.restore() }
})

for (const how of ['server restart', 'server restart with a new sfu_id', 'new session'] as const) {
  test(`SD-ENTRY-LINK-REVIVE③ — 포기한 뒤 ${how}: SDK 가 방에는 스스로 다시 들어가지만 미디어는 lost 그대로 · 앱이 나갔다 들어오면 선다`, async () => {
    const spy = spyOn()
    try {
      const x = await upLink()
      await exhaustLink(x)
      spy.reset()
      const made = FakePC.made.length
      let ws = x.r.ws
      let n0 = 0
      const sc: ServerConfig = how === 'server restart with a new sfu_id' ? { ...SA, sfu_id: 'sfu-a2', ice: { ...SA.ice, publish_ufrag: 'pubUfR', subscribe_ufrag: 'subUfR' } } : SA
      if (how !== 'new session') { n0 = ws.requests(Op.ROOM_JOIN).length; await note(x.r, Op.TRACK_EVENT, trackEvent('add', [tr('t5')], 2, 'e2')) }
      else ws = await rebind(x, null)
      await until(() => ws.requests(Op.ROOM_JOIN).length === n0 + 1)
      ws.answer(joinFrame(ws, 'r1'), joinBody(x.r, 'r1', { sc, epoch: 'e2' })); await tick(20)
      const link = x.r.core.links.get(sc.sfu_id)!
      assert.deepEqual([...x.r.core.links.keys()], [sc.sfu_id], '옛 서버의 연결은 남지 않는다')
      assert.deepEqual([ws.requests(Op.ROOM_JOIN).length - n0, x.room.state, x.room.rebuilding, link.state, FakePC.made.length - made, spy.n('revive')], [1, 'joined', false, 'lost', 0, 0], 'SD-ENTRY-LINK-REVIVE③')
      await note(x.r, Op.PARTICIPANT_EVENT, { type: 'joined', room_id: 'r1', user_id: 'u7', select: false, participant_type: 0, version: { epoch: 'e2', seq: 2 } })
      assert.ok(x.room.participants.some((q) => q.userId === 'u7'), '명단은 온다')
      const bye = x.room.leave(); await tick()
      ws.answer(leaveFrame(ws, 'r1'), {}); await bye
      const p = x.r.c.join('r1'); await tick()
      ws.answer(joinFrame(ws, 'r1'), joinBody(x.r, 'r1', { sc, epoch: 'e2', seq: 3 })); await tick()
      await stand(FakePC.made.slice(made))
      const h = await p
      await until(() => h.link === 'up')
      await x.r.c.close()
    } finally { spy.restore() }
  })
}
