// author: kodeholic (powered by Claude)
// SDK:IMPL-DIAG-PROBE · 연:RULE-AUX-PROBE-NO-INVENT — 진단(DIAG — 가로지르는 것 · domain/diag) 1층. probe result 칸마다 「없으면 뺀다 · 늘 싣는다 · 실패면 그것만」을 단위(SD-FIELD-*)마다 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · 진짜 클라이언트 · 가짜 PeerLink(test/_rig — getStats 는 시험이 고른다) · 가짜 navigator(이 파일 — 있고 없음을 시험이 고른다).
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SA, up, linkOf, enter, fakeTrack, type Rig } from './_rig.js'
import { Op, type TrackEntry, type MlineEntry } from '../src/internal/wire/ws.js'
import { tick, when } from './_ws.js'
import { DEFAULTS } from '../src/domain/gen/sdk_defaults.js'

// ══ 가짜 navigator — 시험마다 있음 · 없음 · 던짐을 고른다 ═══════════════════════════════════════════

let navNow: unknown = undefined
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => navNow })
function navWith(o: { devices?: MediaDeviceInfo[] | 'throw' | 'none'; perm?: string } = {}): void {
  const md = o.devices === 'none' ? undefined : {
    enumerateDevices: async () => { if (o.devices === 'throw') throw new Error('enumerate 실패'); return o.devices ?? [] },
    addEventListener: () => undefined, removeEventListener: () => undefined, getUserMedia: async () => { throw new Error('없다') },
  }
  navNow = { userAgent: 'TestAgent/1.0', platform: 'TestOS', language: 'ko-KR', onLine: true, ...(md ? { mediaDevices: md } : {}), permissions: { query: async () => ({ state: o.perm ?? 'granted' }) } }
}
const devInfo = (kind: MediaDeviceKind, deviceId: string): MediaDeviceInfo => ({ kind, deviceId, label: deviceId, groupId: `g-${deviceId}`, toJSON: () => ({}) }) as MediaDeviceInfo

const rigs: Rig[] = []
afterEach(async () => { navNow = undefined; for (const r of rigs.splice(0)) await r.c.close().catch(() => undefined) })
async function rig(): Promise<Rig> { const r = await up({ statsIntervalMs: 0 }); rigs.push(r); return r }

/** getStats 한 판 — RTCStatsReport 꼴(Map) */
const report = (...rows: Record<string, unknown>[]): RTCStatsReport => new Map(rows.map((x) => [String(x['id']), x])) as unknown as RTCStatsReport
const OUT = { id: 'o1', type: 'outbound-rtp', kind: 'audio', ssrc: 11, mid: '0', packetsSent: 10, bytesSent: 900 }
const IN = { id: 'i1', type: 'inbound-rtp', kind: 'video', ssrc: 21, mid: '0', packetsReceived: 50, packetsLost: 1, jitter: 0.01, framesDecoded: 30 }
const PAIR = [{ id: 'tp', type: 'transport', selectedCandidatePairId: 'cp' }, { id: 'cp', type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.02, availableOutgoingBitrate: 900000 }]

const noNull = (v: unknown): boolean => v !== null && (typeof v !== 'object' || Object.values(v as object).every(noNull))

/** 방 하나 · 그 서버 PeerLink 의 getStats 를 고른다 · 줄 0 에 받는 트랙 t2 */
async function joined(stats: () => Promise<RTCStatsReport[]>): Promise<Rig> {
  const r = await rig()
  linkOf(r, SA)
  r.peers.get('sfu-a')!.rx.set('0', { track: fakeTrack('video'), getStats: async () => new Map() })
  const tr: TrackEntry = { type: 'individual', room_id: 'r1', track_id: 't2', kind: 'video', user_id: 'u2', scalability: 'L3T3' }
  const row: MlineEntry = { mid: '0', kind: 'video', ssrc: 2147480000, stream_id: 'ox-m0', track_id: 't2', room_id: 'r1' }
  await enter(r, 'r1', { tracks: [tr], mlines: [row] })
  ;(r.peers.get('sfu-a') as unknown as { stats: () => Promise<RTCStatsReport[]> }).stats = stats
  return r
}

test('SD-FIELD-PUB-TRACKS — 보내는 트랙 통계를 못 모으면 pub_tracks 칸이 없다(null · 빈 목록 0) · 모으면 값 그대로(null 0)', async () => {
  navWith()
  const r = await joined(async () => [report(IN)])
  const a = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.equal('pub_tracks' in a, false, 'SD-FIELD-PUB-TRACKS — 못 모으면 칸 부재')
  ;(r.peers.get('sfu-a') as unknown as { stats: () => Promise<RTCStatsReport[]> }).stats = async () => [report(OUT, IN)]
  const b = await r.c.diagnostics.probe() as { pub_tracks?: Record<string, unknown>[] }
  assert.deepEqual(b.pub_tracks, [{ ssrc: 11, kind: 'audio', mid: '0', packetsSent: 10, bytesSent: 900 }], 'SD-FIELD-PUB-TRACKS — 모은 값 그대로')
  assert.ok(noNull(b.pub_tracks), 'SD-FIELD-PUB-TRACKS — null 0')
})

test('SD-FIELD-SUB-TRACKS — 받는 트랙마다 track_id · spatial/temporal/paused 는 마지막 요청값(요청한 적 없으면 칸 없음 — 지어내지 않는다)', async () => {
  navWith()
  const r = await joined(async () => [report(IN)])
  const a = await r.c.diagnostics.probe() as { sub_tracks?: Record<string, unknown>[] }
  assert.deepEqual(a.sub_tracks?.map((x) => [x['track_id'], 'spatial' in x, 'temporal' in x, 'paused' in x]), [['t2', false, false, false]], 'SD-FIELD-SUB-TRACKS — 요청 전엔 상한 칸 없음')
  const t = r.c.rooms.get('r1')!.tracks[0]!
  for (const v of [{ spatial: 2, temporal: 1 }, { paused: true }, { temporal: 0 }]) {
    const p = t.setLayer(v)
    await tick()
    r.ws.answer(r.ws.last(Op.SUBSCRIBE_LAYER), {})
    await p
  }
  const b = await r.c.diagnostics.probe() as { sub_tracks?: Record<string, unknown>[] }
  const s = b.sub_tracks![0]!
  assert.deepEqual([s['track_id'], s['spatial'], s['temporal'], s['paused'], s['packetsReceived']], ['t2', 2, 0, true, 50], 'SD-FIELD-SUB-TRACKS — 마지막 요청값(칸마다 마지막으로 요청한 값) · 수신 통계 그대로')
})

test('SD-FIELD-ENV — env 는 부재 허용(환경을 모르면 칸이 없다 · null 로 채우지 않는다) · 알면 아는 칸만', async () => {
  const r = await rig()
  navNow = undefined
  const a = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.deepEqual(['env' in a, 'error' in a], [false, false], 'SD-FIELD-ENV · CP-OP-TASK② — 모르면 칸 부재(실패 아님)')
  navWith()
  const b = await r.c.diagnostics.probe() as { env?: Record<string, unknown> }
  assert.ok(b.env && b.env['ua'] === 'TestAgent/1.0' && noNull(b.env), 'SD-FIELD-ENV · CP-OP-TASK② — 알면 아는 칸만(null 0)')
})

test('SD-FIELD-DEVICES — devices 는 부재 허용(장치 API 가 없거나 던지면 칸이 없다 — 빈 목록으로 「장치 0」을 지어내지 않는다)', async () => {
  const r = await rig()
  navWith({ devices: 'none' })
  const a = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.deepEqual(['devices' in a, 'error' in a], [false, false], 'SD-FIELD-DEVICES — 장치 API 없음: 칸 부재')
  navWith({ devices: 'throw' })
  const b = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.deepEqual(['devices' in b, 'error' in b], [false, false], 'SD-FIELD-DEVICES — 목록이 던짐: 칸 부재')
  navWith({ devices: [devInfo('audioinput', 'mic-1'), devInfo('videoinput', 'cam-1')] })
  const c = await r.c.diagnostics.probe() as { devices?: unknown[] }
  assert.deepEqual(c.devices, [{ kind: 'audioinput', label: 'mic-1', groupId: 'g-mic-1' }, { kind: 'videoinput', label: 'cam-1', groupId: 'g-cam-1' }], '모으면 목록')
})

test('SD-FIELD-STATE — state 는 항상 존재(연결 전 · 방 없음 · 방과 연결이 있을 때 모두)', async () => {
  const r = await rig()
  const a = await r.c.diagnostics.probe() as { state?: { session: string; rooms: unknown[] } }
  assert.deepEqual([a.state?.session, a.state?.rooms], ['active', []], 'SD-FIELD-STATE — 방 없음에도 존재')
  await enter(r, 'r1')
  const b = await r.c.diagnostics.probe() as { state?: { rooms: { room_id: string }[]; links: unknown[] } }
  assert.deepEqual([b.state?.rooms.map((x) => x.room_id), b.state?.links.length], [['r1'], 1], 'SD-FIELD-STATE — 방 · 연결이 있을 때도 존재')
  await r.c.close()
  const c = await r.c.diagnostics.probe() as { state?: { session: string } }
  assert.equal(c.state?.session, 'disconnected', 'SD-FIELD-STATE — 끊긴 뒤에도 존재')
})

test('SD-FIELD-NETWORK — network 는 부재 허용(통계가 없으면 칸이 없다) · 있으면 ICE 후보 쌍의 RTT · 대역', async () => {
  const r = await rig()
  const a = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.deepEqual(['network' in a, 'error' in a], [false, false], 'SD-FIELD-NETWORK — 통계 없음: 칸 부재')
  const s = await joined(async () => [report(IN, ...PAIR)])
  const b = await s.c.diagnostics.probe() as { network?: { rttMs: number; outgoingBps: number } }
  assert.deepEqual([b.network?.rttMs, b.network?.outgoingBps], [20, 900000], '있으면 network')
})

test('SD-FIELD-ERROR — 수집 자체가 던지면 error 만(반쯤 모은 칸 · state 를 섞지 않는다)', async () => {
  navWith({ devices: [devInfo('audioinput', 'mic-1')] })
  const r = await joined(async () => { throw new Error('getStats 가 깨졌다') })
  const a = await r.c.diagnostics.probe() as Record<string, unknown>
  assert.deepEqual(Object.keys(a), ['error'], 'SD-FIELD-ERROR — error 하나만')
  assert.match(String(a['error']), /getStats 가 깨졌다/)
  const reports: unknown[] = []
  r.c.diagnostics.on('probe', (p) => reports.push(p))
  r.ws.notify(Op.TASK, { phase: 'request', req_id: 3, type: 'probe' })
  await tick(); await tick()
  const sent = r.ws.requests(Op.TASK).at(-1)!.body as { result: Record<string, unknown> }
  assert.deepEqual(Object.keys(sent.result), ['error'], 'SD-FIELD-ERROR — report 에도 error 만')
})

// ══ 누락 시험 웹 SDK 1층 묶음 4 — 진단 · 통계 손잡이 · 판정 조건 번호 ══════════════════

test('CP-OP-TASK① — TASK{probe} 를 받으면 ACK 가 먼저 · 그 뒤 report 요청 하나', async () => {
  const r = await rig()
  navWith()
  const n = r.ws.frames().length
  r.ws.notify(Op.TASK, { phase: 'request', req_id: 7, type: 'probe' })
  await tick(); await tick(); await tick()
  const fs = r.ws.frames().slice(n).filter((f) => f.op === Op.TASK)
  assert.deepEqual(fs.map((f) => [f.kind, (f.body as { phase?: string } | undefined)?.phase ?? null]), [['ok', null], ['request', 'report']], 'CP-OP-TASK① — ACK(ok) 뒤 report 순서')
})

test('PL-SDK-STATS-INTERVAL-MS — 기본 5,000ms · 값만큼마다 stats · 0 이면 끔', async () => {
  assert.equal(DEFAULTS.statsIntervalMs, 5000, 'PL-SDK-STATS-INTERVAL-MS — 기본 5s')
  const on = await up({ statsIntervalMs: 40 })
  rigs.push(on)
  const off = await up({ statsIntervalMs: 0 })
  rigs.push(off)
  const seen = { on: 0, off: 0 }
  on.c.diagnostics.on('stats', () => { seen.on += 1 })
  off.c.diagnostics.on('stats', () => { seen.off += 1 })
  const t0 = performance.now()
  await when(() => seen.on >= 3)
  const took = performance.now() - t0
  assert.ok(seen.on >= 3 && took >= 2 * 40 - 2, `PL-SDK-STATS-INTERVAL-MS — 40ms 주기로 되풀이 — 세 번이 두 주기보다 먼저 오지 않는다(${seen.on}번 · ${took.toFixed(0)}ms)`)
  assert.equal(seen.off, 0, 'PL-SDK-STATS-INTERVAL-MS — 0 이면 끔(stats 0)')
})

// ══ 에코 방 진단 칸(202612/20261201b) — 지난 probe 뒤 전이 · 송신 상태 · adaptiveStream 까닭 ══════════

test('SD-FIELD-TRANSITIONS — 부르는 쪽 커서 뒤 전이 기록만 · seq 는 하나씩 오름 · 없으면 칸 없음(null 0)', async () => {
  navWith()
  const r = await rig()
  const p0 = await r.core.diag.probe() as { last_seq: number; clock: { start: number } }
  const by = { seq: p0.last_seq, at: p0.clock.start }
  r.core.record('PUB', 'audio:mic', 'hot_standby', 'cold', 'SDK.cold', 'idle')
  r.core.record('TRK', 'r1/t2', 'shown', 'hidden', 'SDK.adaptive', 'hidden')
  const a = await r.core.diag.probe(by) as { last_seq: number; clock: { start: number }; transitions?: { seq: number; label: string; cause: string; from: string; to: string; ts: number }[] }
  const tr = a.transitions ?? []
  assert.deepEqual(tr.map((t) => [t.label, t.cause, t.from, t.to]), [['SDK.cold', 'idle', 'hot_standby', 'cold'], ['SDK.adaptive', 'hidden', 'shown', 'hidden']], 'SD-FIELD-TRANSITIONS — 지난 probe 뒤 판단 · 사건(주기 사이를 놓치지 않는다)')
  assert.equal(tr[1]!.seq, tr[0]!.seq + 1, 'SD-FIELD-TRANSITIONS — seq 는 하나씩 오른다(건너뜀이 빠진 것을 드러낸다)')
  assert.ok(tr.every((t) => typeof t.ts === 'number') && noNull(tr), 'null 0')
  const b = await r.core.diag.probe({ seq: a.last_seq, at: a.clock.start }) as Record<string, unknown>
  assert.equal('transitions' in b, false, 'SD-FIELD-TRANSITIONS — 커서 뒤 전이가 없으면 칸이 없다(빈 목록 0)')
})

test('SDK:IMPL-DIAG-PROBE adaptiveStream 까닭 — 요소 없음 · 문서 숨김 · 안 보임 · 작은 타일 · 보임(순수 함수)', async () => {
  const { adaptWhy } = await import('../src/domain/trk/remote.js')
  assert.equal(adaptWhy({ elements: 0, docHidden: false, anyVisible: false }), 'no_element')
  assert.equal(adaptWhy({ elements: 1, docHidden: true, anyVisible: true }), 'document', '문서 숨김이 보임보다 앞선다')
  assert.equal(adaptWhy({ elements: 1, docHidden: false, anyVisible: false }), 'hidden', '20261201 결함 — 요소가 화면 밖')
  assert.equal(adaptWhy({ elements: 1, docHidden: false, anyVisible: true, spatial: 0, top: 2 }), 'size')
  assert.equal(adaptWhy({ elements: 2, docHidden: false, anyVisible: true, spatial: 2, top: 2 }), 'shown')
})

test('SDK:IMPL-DIAG-PROBE 송신 상태 — 게이트 · 캡처 · 마이크 전원 · 잡힌 장치 · 마지막 데우기(모르는 칸은 뺀다)', async () => {
  const { sendState } = await import('../src/domain/diag.js')
  const track = { label: 'Mic A', readyState: 'live', muted: false, enabled: true, getSettings: () => ({ deviceId: 'mic-a' }) }
  const base = { kind: 'audio', source: 'microphone', duplex: 'half', gateOpen: false, power: 'cold', cold: true, trackId: 't1', sfuId: 'sfu-a', mediaStreamTrack: track, lastWarm: null, media: { floorsOn: () => [] } }
  const a = sendState(base as never)
  assert.deepEqual(a, { kind: 'audio', source: 'microphone', duplex: 'half', gate: 'closed', capture: 'cold', track_id: 't1', mic: 'cold', device_label: 'Mic A', device_id: 'mic-a', track_state: { ready_state: 'live', muted: false, enabled: true } }, '쉬는 마이크 — 발언권이 없어도 cold 는 안다')
  const b = sendState({ ...base, gateOpen: true, power: 'live', cold: false, lastWarm: { at: 5, ms: 412, label: 'Mic B', deviceId: 'mic-b' }, media: { floorsOn: () => [{ mic: 'hot' }] } } as never)
  assert.deepEqual([b['gate'], b['mic'], b['warm']], ['open', 'hot', { at: 5, ms: 412, device_label: 'Mic B', device_id: 'mic-b' }], 'SDK:RULE-FLR-MIC-POWER 발언권의 mic · 다시 잡은 때 · 걸린 ms · 그때 장치')
  const c = sendState({ ...base, duplex: 'full', kind: 'video', source: 'camera', trackId: null, cold: false, power: 'live', mediaStreamTrack: { label: '', readyState: 'live', muted: false, enabled: true, getSettings: () => ({}) } } as never)
  assert.equal('mic' in c || 'track_id' in c || 'device_label' in c || 'device_id' in c, false, '전이중 영상 · 모르는 칸은 뺀다(null 0)')
})

// ══ 진단 보강(202612/20261201b §보강) — 후보 쌍 · 말 단위 · 하드웨어 · 문서 사건 · 동작 이력 · 프레임 통과 변환 손잡이 ══════════

test('SD-FIELD-NETWORK-PATHS — 서버마다 선택된 후보 쌍(내 쪽 주소 0) · 쌍이 없으면 칸 부재', async () => {
  navWith()
  const local = { id: 'lc', type: 'local-candidate', candidateType: 'srflx', protocol: 'udp', networkType: 'wifi', address: '10.0.0.2', port: 5000 }
  const remote = { id: 'rc', type: 'remote-candidate', candidateType: 'host', protocol: 'udp', address: '1.2.3.4', port: 11101 }
  const pair = { ...PAIR[1], localCandidateId: 'lc', remoteCandidateId: 'rc' }
  const r = await joined(async () => [report(IN, PAIR[0]!, pair, local, remote)])
  const a = await r.c.diagnostics.probe() as { network?: { paths?: Record<string, unknown>[] } }
  assert.deepEqual(a.network?.paths, [{ currentRoundTripTime: 0.02, availableOutgoingBitrate: 900000, local: { candidateType: 'srflx', protocol: 'udp', networkType: 'wifi' }, remote: { candidateType: 'host', protocol: 'udp', address: '1.2.3.4', port: 11101 } }], 'SD-FIELD-NETWORK-PATHS — 종류 · 프로토콜 · 망 종류 · 내 쪽 주소 · 포트는 뺀다')
  ;(r.peers.get('sfu-a') as unknown as { stats: () => Promise<RTCStatsReport[]> }).stats = async () => [report(IN)]
  const b = await r.c.diagnostics.probe() as { network?: Record<string, unknown> }
  assert.equal('paths' in (b.network ?? {}), false, 'SD-FIELD-NETWORK-PATHS — 쌍이 없으면 칸이 없다(빈 목록 0)')
})

/** 20ms 음성 프레임 — 내용 지문 h 는 i(되울림은 같은 내용이 돌아온다) */
const fr = (i: number, at: number, o: Partial<{ seq: number; h: number; bytes: number }> = {}): import('../src/platform/frametap.js').FrameRec =>
  ({ kind: 'audio', ts: 1000 + i * 960, seq: o.seq ?? i, ssrc: 7, bytes: o.bytes ?? 80, key: null, at, h: o.h ?? i })

test('SD-FIELD-TALKS — 되울림 맞대기(내용 지문) · 앞 · 끝 손실 · 가운데 빠짐 · 맞은 범위 뒤 끝맺음 · 말 단위는 talk 사건과 talks[] 로 한 번', async () => {
  const { loopback, framesSummary } = await import('../src/internal/probe.js')
  const sent = Array.from({ length: 50 }, (_, i) => fr(i, i * 20))
  const got = [...sent.slice(3, 20), ...sent.slice(21, 45)].map((f, k) => ({ ...f, seq: 500 + k, at: 2000 + k * 20 }))
  const tail = [fr(900, 3000, { seq: 541, h: 99999 }), fr(901, 3020, { seq: 542, h: 99998 })]
  assert.deepEqual(loopback(sent, [...got, ...tail]), { sent_frames: 50, got_frames: 41, sent_ms: 1000, got_ms: 840, start_loss_ms: 60, end_loss_ms: 100, mid_lost_frames: 1, extra_after: 2 }, '앞 3 · 끝 5 프레임 · 가운데 1 · 되돌린 쪽 끝맺음 2 — 봇을 모르고 내용으로만')
  assert.equal(loopback(sent, tail), null, '맞는 내용이 없으면 잴 수 없음(null — 칸을 뺀다)')
  const quiet = (i: number, at: number, o: Partial<{ seq: number }> = {}) => fr(i, at, { ...o, h: 7, bytes: 3 })
  const sentQ = Array.from({ length: 30 }, (_, i) => (i % 3 === 2 ? quiet(i, i * 20) : fr(i, i * 20)))
  const gotQ = [...sentQ.map((f, k) => ({ ...f, seq: 800 + k, at: 1000 + k * 20 })), ...[0, 1, 2, 3, 4].map((k) => quiet(990 + k, 1600 + k * 20, { seq: 830 + k }))]
  assert.deepEqual(loopback(sentQ, gotQ), { sent_frames: 30, got_frames: 30, sent_ms: 600, got_ms: 600, start_loss_ms: 0, end_loss_ms: 0, mid_lost_frames: 0, extra_after: 5 }, '같은 내용(무음)이 되풀이되고 되돌린 쪽 끝맺음도 같은 무음이어도 — 차례대로 맞대 끝 손실 0 · 끝맺음 5(20261202 3층 실측 — 모아 맞대면 끝 손실 220ms 로 잘못 나왔다)')
  const s = framesSummary([fr(0, 0), fr(1, 20), fr(2, 90), fr(4, 110, { bytes: 0 })])
  assert.deepEqual([s['n'], s['ms'], s['seq_breaks'], s['ts_gaps'], s['empty'], (s['arrival'] as Record<string, number>)['over']], [4, 100, 1, 0, 1, 1], '수 · RTP 길이 · seq 끊김 · 빈 프레임 · 40ms 넘는 도착 간격')
  navWith()
  const r = await rig()
  const talks: unknown[] = []
  r.c.diagnostics.on('talk', (t) => talks.push(t))
  const p0 = await r.core.diag.probe() as { last_seq: number; clock: { start: number } }
  const t = { dir: 'rx', room_id: 'r1', from: 1, to: 2, speaker: 'u2', frames: { n: 0 } }
  ;(r.core.diag as unknown as { pushTalk: (x: unknown) => void }).pushTalk(t)
  const a = await r.core.diag.probe({ seq: p0.last_seq, at: p0.clock.start }) as { last_seq: number; clock: { start: number }; talks?: unknown[] }
  const tq = { ...t, seq: p0.last_seq + 1 }
  assert.deepEqual([talks, a.talks], [[tq], [tq]], 'SD-FIELD-TALKS — 끝난 말 하나 = talk 사건 하나 · 커서 뒤 probe 의 talks[] 하나(사건 차례 seq)')
  const b = await r.core.diag.probe({ seq: a.last_seq, at: a.clock.start }) as Record<string, unknown>
  assert.equal('talks' in b, false, 'SD-FIELD-TALKS — 커서 뒤 끝난 말이 없으면 칸 부재')
})

test('SD-FIELD-HARDWARE — 세션에서 한 번 모아 probe 마다 싣는다 · 못 모은 칸은 뺀다 · GPU 문자열 0', async () => {
  let asked = 0
  navNow = {
    userAgent: 'TestAgent/1.0', hardwareConcurrency: 8, deviceMemory: 4, connection: { effectiveType: '4g', rtt: 50, type: undefined },
    userAgentData: { getHighEntropyValues: async (h: string[]) => { asked += 1; return { platform: 'Android', mobile: true, model: 'SM-S918N', platformVersion: '14.0.0', architecture: '', bitness: '64', fullVersionList: [{ brand: 'Chromium', version: '131.0.0.0' }], wanted: h } } },
  }
  const r = await rig()
  const a = await r.c.diagnostics.probe() as { hardware?: Record<string, unknown> }
  assert.deepEqual(a.hardware, { device: { platform: 'Android', mobile: true, model: 'SM-S918N', platformVersion: '14.0.0', bitness: '64', fullVersionList: [{ brand: 'Chromium', version: '131.0.0.0' }] }, cores: 8, memory_gb: 4, connection: { effectiveType: '4g', rtt: 50 } }, 'SD-FIELD-HARDWARE — 빈 architecture · 없는 type · 화면 · 코덱 · 하드웨어 디코딩은 뺀다(null 0)')
  const b = await r.c.diagnostics.probe() as { hardware?: unknown }
  assert.deepEqual([b.hardware, asked], [a.hardware, 1], 'SD-FIELD-HARDWARE — 다음 probe 에도 같은 값 · 고엔트로피 질의는 세션에서 한 번')
  assert.equal(JSON.stringify(a.hardware).includes('renderer'), false, 'GPU 문자열 0')
  navNow = undefined
  const s = await rig()
  const c = await s.c.diagnostics.probe() as Record<string, unknown>
  assert.equal('hardware' in c, false, 'SD-FIELD-HARDWARE — 못 모으면 칸 부재')
})

test('SD-FIELD-PAGE-EVENTS — 지난 probe 뒤 문서 사건 · seq 하나씩 · 세션 리스너가 넘긴 pagehide · 연결 동안만 듣는다', async () => {
  const { PageWatch } = await import('../src/platform/device.js')
  const g = globalThis as Record<string, unknown>
  const [w0, d0] = [g['window'], g['document']]
  const win = new EventTarget()
  const doc = new EventTarget()
  g['window'] = win; g['document'] = doc
  try {
    const got: [string, unknown][] = []
    const pw = new PageWatch((type, detail) => got.push([type, detail ?? null]))
    pw.start(); pw.start()
    doc.dispatchEvent(new Event('freeze'))
    win.dispatchEvent(Object.assign(new Event('error'), { message: 'x is not a function', filename: 'https://a/b/app.js', lineno: 12 }))
    pw.note('pagehide')
    assert.deepEqual(got, [['freeze', null], ['error', { message: 'x is not a function', source: 'https://a/b/app.js', line: 12 }], ['pagehide', null]], '사건 · 자리(차례는 진단이 매긴다)')
    pw.stop()
    doc.dispatchEvent(new Event('freeze'))
    assert.equal(got.length, 3, '닫은 뒤엔 듣지 않는다(리스너 0) · start 두 번에도 하나')
  } finally { g['window'] = w0; g['document'] = d0 }
  navWith()
  const r = await rig()
  const p0 = await r.core.diag.probe() as { last_seq: number; clock: { start: number } }
  r.core.diag.pageEvent('pagehide')
  const p = await r.core.diag.probe({ seq: p0.last_seq, at: p0.clock.start }) as { last_seq: number; clock: { start: number }; page_events?: { type: string; seq: number }[] }
  assert.deepEqual(p.page_events?.map((e) => [e.type, e.seq]), [['pagehide', p0.last_seq + 1]], 'SD-FIELD-PAGE-EVENTS SD-FIELD-LAST-SEQ② probe 에 실린다 · 사건 차례 하나(전이 · 말과 나눠 씀)')
  const q = await r.core.diag.probe({ seq: p.last_seq, at: p.clock.start }) as Record<string, unknown>
  assert.equal('page_events' in q, false, 'SD-FIELD-PAGE-EVENTS — 커서 뒤 없으면 칸 부재')
})

test('SD-FIELD-ACTIONS — 앱이 부른 공개 API 최근 15건 · probe 마다 통째로 · seq 하나씩 · 결과(ok · 실패 코드)', async () => {
  navWith()
  const r = await rig()
  const a = await r.c.diagnostics.probe() as { actions?: { seq: number; method: string; result?: string }[] }
  assert.deepEqual(a.actions?.map((x) => [x.method, x.result]), [['client.connect', 'ok']], '연결 하나')
  for (let i = 0; i < 20; i++) await r.c.setSpeakingRoom(`nope-${i}`).catch(() => undefined)
  const b = await r.c.diagnostics.probe() as { actions?: { seq: number; method: string; args?: Record<string, unknown>; result?: string }[] }
  const acts = b.actions ?? []
  assert.equal(acts.length, 15, 'SD-FIELD-ACTIONS — 상한 15')
  assert.deepEqual([acts[0]!.seq, acts[14]!.seq], [7, 21], 'SD-FIELD-ACTIONS — 넘친 앞쪽은 버리고 seq 는 하나씩')
  assert.deepEqual([acts[14]!.method, acts[14]!.args], ['client.setSpeakingRoom', { room: 'nope-19' }], '메서드 · 짧은 인자')
  assert.ok(acts.every((x) => typeof x.result === 'string' && x.result !== 'ok'), `실패면 코드 · 이름(${acts[0]!.result})`)
  const c = await r.c.diagnostics.probe() as { actions?: unknown[] }
  assert.deepEqual(c.actions, b.actions, 'SD-FIELD-ACTIONS — 지난 probe 와 겹쳐도 통째로(받는 쪽이 seq 로 거른다)')
})

test('PL-SDK-FRAME-TAP — 기본 켬 · false 면 통과 변환을 걸지 않는다 · 엔진에 없으면 칸을 뺀다', async () => {
  assert.equal(DEFAULTS.frameTap, true, 'PL-SDK-FRAME-TAP — 기본 켬')
  const on = await up({ statsIntervalMs: 0 }); rigs.push(on)
  const off = await up({ statsIntervalMs: 0, frameTap: false }); rigs.push(off)
  assert.deepEqual([on.core.diag.frames.on, off.core.diag.frames.on], [true, false], 'createClient({ frameTap }) 가 이긴다')
  const port = {} as RTCRtpSender
  off.core.diag.frames.attach(port, 'tx')
  on.core.diag.frames.attach(port, 'tx')
  assert.deepEqual([off.core.diag.frames.tapped(port), on.core.diag.frames.tapped(port), 'transform' in port], [false, false, false], '끔 · 통과 변환이 없는 엔진(node) — 아무것도 걸지 않는다')
})

// ══ 검토 지적 수리(202612/20261201b §8) — 부르는 쪽 커서 · 프레임 칸 까닭 · 장치 모아 두기 · 봇 명령 인자 · 장치 설정 · 재생 사건 · 연결 원시 상태 · 시계 ══════════

test('연:RULE-AUX-PROBE-PARAMS — 커서는 부르는 쪽마다 · 운영의 한 번 묻기가 봇의 구간을 지우지 않는다 · 맞지 않는 커서는 없는 것으로 · last_seq · clock', async () => {
  navWith()
  const r = await rig()
  const bot0 = await r.core.diag.probe() as { last_seq: number; clock: { start: number; end: number } }
  assert.ok(typeof bot0.last_seq === 'number' && bot0.clock.start <= bot0.clock.end, 'SD-FIELD-LAST-SEQ① last_seq · clock(start ≤ end) 늘 싣는다')
  r.core.record('TRK', 'r1/t2', 'playing', 'paused', 'SDK.playout', 'element')
  const ops = await r.c.diagnostics.probe() as { transitions?: { label: string }[] }
  assert.ok(ops.transitions?.some((t) => t.label === 'SDK.playout'), 'C-sym-R-AUX-PROBE-CURSOR-SYMPTOM-1② 커서 없는 운영 probe — 최근 것을 받는다')
  const bot1 = await r.core.diag.probe({ seq: bot0.last_seq, at: bot0.clock.start }) as { transitions?: { label: string; seq: number }[] }
  assert.deepEqual(bot1.transitions?.map((t) => t.label), ['SDK.playout'], 'C-sym-R-AUX-PROBE-CURSOR-SYMPTOM-1① SD-FIELD-LAST-SEQ③ 운영 probe 뒤에도 봇 커서 뒤 사건은 그대로(probe 가 비우지 않는다)')
  const { cursor, afterCursor, advanced, RECENT, RECENT_MS } = await import('../src/domain/diag.js')
  assert.deepEqual(cursor({ seq: 9, at: 100 }, 5, 1000), { seq: undefined, from: 100, at: 100 }, 'C-sym-R-AUX-PROBE-CURSOR-SYMPTOM-1③ 맞지 않는 커서 — 지금 last_seq 보다 크면 그 칸은 없는 것으로')
  assert.deepEqual(cursor({ seq: 3, at: 2000 }, 5, 1000), { seq: 3, from: 1000 - RECENT_MS, at: undefined }, 'C-sym-R-AUX-PROBE-CURSOR-SYMPTOM-1③ 맞지 않는 커서 — 지금보다 뒤 시각이면 최근 구간')
  const list = Array.from({ length: 80 }, (_, i) => ({ seq: i + 1 }))
  assert.deepEqual([afterCursor(list, undefined).length, afterCursor(list, 75).map((x) => x.seq)], [RECENT, [76, 77, 78, 79, 80]], 'SDK:IMPL-DIAG-PROBE 커서 없으면 최근 50 · 있으면 그 뒤만')
  const samples = [{ at: 10, t: 1 }, { at: 20, t: 2 }, { at: 30, t: 2 }]
  assert.deepEqual([advanced(samples, 20, 2.5), advanced(samples, 25, 2), advanced(samples, undefined, 2), advanced([], 5, 1)], [true, false, false, undefined], 'SDK:IMPL-DIAG-PROBE advancing — 구간 시작 무렵 표본과 견준다 · 표본 없으면 칸 없음')
})

test('SDK:IMPL-DIAG-PROBE frames_off — 끔 disabled · 엔진에 없음 unsupported · 다른 변환이 먼저 occupied · 모르면 칸 없음', async () => {
  const { FrameTap } = await import('../src/platform/frametap.js')
  const port = {} as RTCRtpSender
  assert.equal(new FrameTap(false).offWhy(port), 'disabled', 'frameTap 끔')
  assert.equal(new FrameTap(true).offWhy(port), 'unsupported', '통과 변환이 없는 엔진(node)')
  const g = globalThis as Record<string, unknown>
  const saved = [g['RTCRtpScriptTransform'], g['Worker'], URL.createObjectURL]
  g['RTCRtpScriptTransform'] = class { constructor() { /* 가짜 */ } }
  g['Worker'] = class { onmessage: unknown = null; terminate(): void { /* 가짜 */ } }
  URL.createObjectURL = () => 'blob:x'
  try {
    const tap = new FrameTap(true)
    const busy = { transform: {} } as unknown as RTCRtpSender
    tap.attach(busy, 'tx')
    const fresh = {} as RTCRtpSender
    assert.equal(tap.offWhy(fresh), null, '아직 걸 자리에 안 온 송수신 — 모르는 것은 짓지 않는다')
    tap.attach(fresh, 'tx')
    assert.deepEqual([tap.offWhy(busy), tap.tapped(fresh), tap.offWhy(fresh)], ['occupied', true, null], '다른 변환이 먼저 · 걸렸으면 까닭 없음')
    tap.close()
  } finally { g['RTCRtpScriptTransform'] = saved[0]; g['Worker'] = saved[1]; URL.createObjectURL = saved[2] as typeof URL.createObjectURL }
})

test('SD-FIELD-DEVICES 모아 두기 — 처음 한 번 열거 · 권한 조회 · 장치 바뀜 · 권한 바뀜 때만 다시 묻는다', async () => {
  let enumerated = 0
  let queried = 0
  const devFns: (() => void)[] = []
  const permFns: (() => void)[] = []
  navNow = {
    mediaDevices: { enumerateDevices: async () => { enumerated++; return [devInfo('audioinput', `mic-${enumerated}`)] }, addEventListener: (_: string, f: () => void) => devFns.push(f), removeEventListener: () => undefined },
    permissions: { query: async () => { queried++; return { state: 'granted', addEventListener: (_: string, f: () => void) => permFns.push(f), removeEventListener: () => undefined } } },
  }
  const r = await rig()
  const probeCount = async (): Promise<[number, number, string | undefined]> => {
    await tick()
    const e = enumerated, q = queried
    const p = await r.core.diag.probe() as { devices?: { label: string }[] }
    return [enumerated - e, queried - q, p.devices?.[0]?.label]
  }
  const first = await probeCount()
  assert.deepEqual([first[0], first[1] > 0], [1, true], 'SDK:IMPL-DIAG-PROBE devices · permissions — 처음 probe 에 묻는다')
  assert.deepEqual([...(await probeCount()).slice(0, 2), ...(await probeCount()).slice(0, 2)], [0, 0, 0, 0], 'SDK:IMPL-DIAG-PROBE devices · permissions — 바뀜이 없으면 다시 묻지 않는다(probe 마다 열거 · 조회 0)')
  for (const f of devFns) f()
  const afterDev = await probeCount()
  assert.deepEqual([afterDev[0], afterDev[1], afterDev[2]], [1, 0, `mic-${enumerated}`], '장치 바뀜(devicechange) 뒤 장치만 한 번 다시 · 새 목록')
  for (const f of permFns) f()
  const afterPerm = await probeCount()
  assert.ok(afterPerm[0] === 1 && afterPerm[1] > 0, `권한 바뀜 뒤 권한 · 장치 다시(${afterPerm})`)
})

test('SD-FIELD-ACTIONS 봇 명령 인자 — 메서드 표의 허용 칸(set_layer spatial)만 값 · 나머지는 키 이름만(값 가림)', async () => {
  const g = globalThis as Record<string, unknown>
  const saved = g['fetch']
  g['fetch'] = async () => ({ status: 200, text: async () => '{}' })
  try {
    navWith()
    const r = await rig()
    const room = await enter(r, 'echo-1')
    await room.botCommand('set_layer', { spatial: 1, note: 'secret-ish' })
    await room.botCommand('other', { spatial: 2, key: 'v' })
    const a = await r.c.diagnostics.probe() as { actions?: { method: string; args?: Record<string, unknown> }[] }
    const bot = (a.actions ?? []).filter((x) => x.method === 'room.botCommand').map((x) => x.args)
    assert.deepEqual(bot, [{ room: 'echo-1', method: 'set_layer', params: { spatial: 1, note: '***' } }, { room: 'echo-1', method: 'other', params: { spatial: '***', key: '***' } }], 'SDK:IMPL-DIAG-PROBE actions — 앱이 준 값을 그대로 남기지 않는다')
  } finally { g['fetch'] = saved }
})

test('SDK:IMPL-DIAG-PROBE settings · SDK.settings — 보내는 음성의 적용 설정 이름 그대로 · 바뀌면 전이(바뀐 칸)', async () => {
  const { sendState } = await import('../src/domain/diag.js')
  let set: Record<string, unknown> = { deviceId: 'mic-a', echoCancellation: true, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1, foo: 1 }
  const track = { label: 'Mic A', readyState: 'live', muted: false, enabled: true, getSettings: () => set }
  const base = { kind: 'audio', source: 'microphone', duplex: 'full', gateOpen: true, power: 'live', cold: false, trackId: 't1', sfuId: 'sfu-a', mediaStreamTrack: track, lastWarm: null, media: { floorsOn: () => [] } }
  assert.deepEqual(sendState(base as never)['settings'], { echoCancellation: true, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1 }, 'getSettings() 가운데 정한 이름만 · 그대로')
  const v = sendState({ ...base, kind: 'video', source: 'camera' } as never)
  assert.equal('settings' in v, false, '영상은 싣지 않는다')
  navWith()
  const r = await rig()
  const row = (r.core.diag as unknown as { sendRow: (t: unknown) => Record<string, unknown> })
  row.sendRow(base)
  set = { ...set, echoCancellation: false }
  row.sendRow(base)
  const p = await r.c.diagnostics.probe() as { transitions?: { label: string; from: string; to: string }[] }
  assert.deepEqual(p.transitions?.filter((t) => t.label === 'SDK.settings').map((t) => [t.from, t.to]), [['echoCancellation=true', 'echoCancellation=false']], 'SDK.settings — 앞서 본 값과 다를 때 바뀐 칸만')
})

test('SDK:IMPL-DIAG-PROBE remote_inbound · playout_stats — getStats remote-inbound-rtp · media-playout 를 그 줄에 이름 그대로 · 없으면 칸 없음', async () => {
  const { outbound, inbound } = await import('../src/internal/probe.js')
  const o = outbound([report({ ...OUT }, { id: 'ri', type: 'remote-inbound-rtp', localId: 'o1', roundTripTime: 0.02, fractionLost: 0, packetsLost: 2, jitter: 0.003, junk: 1 })])
  assert.deepEqual(o[0]?.['remote_inbound'], { roundTripTime: 0.02, fractionLost: 0, packetsLost: 2, jitter: 0.003 }, '보내는 줄과 localId 로 묶음')
  const i = inbound([report({ ...IN, kind: 'audio', playoutId: 'po' }, { id: 'po', type: 'media-playout', totalPlayoutDelay: 1.5, totalSamplesCount: 4800, synthesizedSamplesDuration: 0.04, synthesizedSamplesEvents: 1 })])
  assert.deepEqual(i[0]?.['playout_stats'], { totalPlayoutDelay: 1.5, totalSamplesCount: 4800, synthesizedSamplesDuration: 0.04, synthesizedSamplesEvents: 1 }, '받는 줄과 playoutId 로 묶음')
  assert.equal('remote_inbound' in (outbound([report({ ...OUT })])[0] ?? {}) || 'playout_stats' in (inbound([report({ ...IN })])[0] ?? {}), false, '없는 브라우저면 칸을 뺀다')
})

test('SDK:IMPL-DIAG-PROBE SDK.playout play — 재생 요청 거절은 DOMException 이름 그대로 · 자동 재생 거절만 재생 허락을 내린다', async () => {
  const { Playback } = await import('../src/domain/trk/playback.js')
  const log = { warn: () => undefined, info: () => undefined, debug: () => undefined, error: () => undefined, trace: () => undefined }
  const pb = new Playback(log as never)
  const got: string[] = []
  const el = (name: string) => ({ play: () => Promise.reject(Object.assign(new Error(name), { name })) }) as unknown as HTMLAudioElement
  const a = el('AbortError')
  const b = el('NotAllowedError')
  pb.add(a, (n) => got.push(`a:${n}`))
  pb.add(b, (n) => got.push(`b:${n}`))
  pb.play(a); await tick()
  assert.deepEqual([got, pb.allowed], [['a:AbortError'], true], 'NotAllowedError 밖 사유도 남는다 · 허락은 그대로')
  pb.play(b); await tick()
  assert.deepEqual([got, pb.allowed], [['a:AbortError', 'b:NotAllowedError'], false], '자동 재생 거절 — 허락을 내린다')
})

test('SDK:IMPL-DIAG-PROBE SDK.pc — 상태기를 바꾸지 않는 연결 원시 상태 바뀜을 그대로', async () => {
  const { PeerLink } = await import('../src/internal/link/transport.js')
  const g = globalThis as Record<string, unknown>
  const saved = g['RTCPeerConnection']
  class FakePc extends EventTarget {
    iceConnectionState = 'new'; connectionState = 'new'; signalingState = 'stable'; iceGatheringState = 'new'
    oniceconnectionstatechange: (() => void) | null = null; ontrack: unknown = null; sctp = null
    createDataChannel(): unknown { return { binaryType: '', onopen: null, onclose: null, onmessage: null } }
    getTransceivers(): unknown[] { return [] }
    close(): void { /* 가짜 */ }
  }
  g['RTCPeerConnection'] = FakePc
  try {
    const log = { warn: () => undefined, info: () => undefined, debug: () => undefined, error: () => undefined, trace: () => undefined }
    const p = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log as never)
    const got: string[] = []
    p.onRaw = (pc, prop, from, to) => got.push(`${pc}:${prop}:${from}→${to}`)
    const pc = (p as unknown as { pub: FakePc }).pub
    pc.connectionState = 'connecting'; pc.dispatchEvent(new Event('connectionstatechange'))
    pc.signalingState = 'have-local-offer'; pc.iceGatheringState = 'gathering'; pc.dispatchEvent(new Event('signalingstatechange'))
    pc.dispatchEvent(new Event('icegatheringstatechange'))
    pc.iceConnectionState = 'checking'; pc.oniceconnectionstatechange?.()
    assert.deepEqual(got, ['pub:connectionState:new→connecting', 'pub:signalingState:stable→have-local-offer', 'pub:iceGatheringState:new→gathering', 'pub:iceConnectionState:new→checking'], '바뀐 값만 한 번씩 · 사건 이름이 아니라 값으로')
  } finally { g['RTCPeerConnection'] = saved }
})

test('SD-FIELD-LAST-SEQ 조립 중 든 사건 — 실린 사건 seq ≤ last_seq · 다음 커서가 같은 사건을 다시 싣지 않는다(3층 BOT-DIAG-01 실측 20261202)', async () => {
  navWith()
  let r: Rig | null = null
  r = await joined(async () => { r!.core.record('LINK', 'sfu-a/pub', 'new', 'checking', 'SDK.pc', 'iceConnectionState'); await tick(); return [report(OUT, IN, ...PAIR)] })
  const a = await r.core.diag.probe() as { last_seq: number; clock: { start: number }; transitions?: { seq: number }[] }
  assert.ok((a.transitions ?? []).every((t) => t.seq <= a.last_seq), `SD-FIELD-LAST-SEQ③ 실린 사건은 last_seq 안(${(a.transitions ?? []).map((t) => t.seq)} ≤ ${a.last_seq})`)
  const b = await r.core.diag.probe({ seq: a.last_seq, at: a.clock.start }) as { transitions?: { seq: number }[] }
  const again = (b.transitions ?? []).filter((t) => (a.transitions ?? []).some((x) => x.seq === t.seq))
  assert.deepEqual(again, [], 'SD-FIELD-LAST-SEQ③ 커서 뒤 물음에 앞 결과의 사건이 다시 실리지 않는다')
})
