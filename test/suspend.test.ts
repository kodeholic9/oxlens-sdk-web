// author: kodeholic (powered by Claude)
// SDK:RULE-API-SUSPEND · SDK:RULE-SRC-SEIZED · 연:RULE-PUB-HELD · 연:RULE-AFF-NO-ROOM — 앱의 멈춤 · 되돌림 1층.
// 브라우저 없이 — 가짜 WebSocket · 가짜 장치 · 진짜 연결 상태기에 가짜 PeerLink. 단위 번호는 시험 항목서(SD-API-*-SUSPEND · K-sym-RULE-API-SUSPEND-* · K-sym-RULE-SRC-SEIZED-*).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick, when } from './_ws.js'
import { SA, SB, up, enter, drain, note, vers, getRoom, BIND_OK, FAIL, fakeTrack, TCODECS, joinBody, joinFrame, leaveFrame, type JB, type Rig } from './_rig.js'
import { nav, dev, ft, live, pubUp, wire, mic, halfMic, grant, answerAdd, answerAff, answerLast, pubReqs, settlePublish, type FT, type X } from './_pub.js'
import { injectLink } from './_inject.js'
import { Op, type MlineEntry, type ServerConfig, type TrackEntry } from '../src/internal/wire/ws.js'
import { OxLensError, type LocalTrack, type Room } from '../src/index.js'
import { holdOf, outBlock } from '../src/domain/room/hold.js'
import * as PUB from '../src/domain/gen/publish_client.js'
import * as PBn from '../src/domain/gen/pub_binding.js'

FakeWS.auto.set(Op.SUBSCRIBE_LAYER, {})

// ══ 받침 ═══════════════════════════════════════════════════════════════════

/** 그 서버 연결을 선 것으로 — 발언권 DC 로 나간 것을 센다 */
function stand(x: X, sc: ServerConfig = SA): number[] {
  const sent: number[] = []
  const link = x.r.core.links.get(sc.sfu_id)!
  Object.assign(link.peer as object, { dcOpen: true, sendDc: () => { sent.push(1); return true } })
  injectLink(link, { ls: 'OK', everUp: true, dc: true, assoc: true })
  link.stood = true
  for (const r of x.r.core.roomsOn(sc.sfu_id)) r.linkChanged()
  return sent
}

const sets = (x: X, ws = x.r.ws): Record<string, unknown>[] => ws.requests(Op.TRACK_SET).map((f) => f.body as Record<string, unknown>)
const muteds = (x: X, ws = x.r.ws): unknown[] => sets(x, ws).filter((b) => 'muted' in b).map((b) => b['muted'])
const layers = (r: Rig): Record<string, unknown>[] => r.ws.requests(Op.SUBSCRIBE_LAYER).flatMap((f) => (f.body as { targets: Record<string, unknown>[] }).targets)

/** TRACK_SET 이 걸려 있으면 응답한다(창 1 — 답이 없으면 뒤 요청이 막힌다) */
async function ackSet(x: X, ws = x.r.ws): Promise<void> { answerLast({ ...x, r: { ...x.r, ws } }, Op.TRACK_SET, {}); await tick(); await tick() }

const nameOf = async (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: unknown) => { assert.ok(e instanceof OxLensError, String(e)); return `${e.category}:${e.name}` })
const settledNow = async (p: Promise<unknown>): Promise<boolean> => { let d = false; p.then(() => { d = true }, () => { d = true }); await tick(5); return d }

const row = (mid: string, track_id: string, kind: 'audio' | 'video', room_id = 'r1'): MlineEntry => ({ mid, kind, ssrc: 2147480000 + Number(mid), stream_id: `ox-m${mid}`, track_id, room_id })
const tr = (id: string, kind: 'audio' | 'video', room = 'r1'): TrackEntry => ({ type: 'individual', room_id: room, track_id: id, kind, user_id: 'u2' })

interface El { muted: boolean; volume: number; srcObject: unknown }
/** 받는 쪽 — 재생 요소를 만드는 문서 · 줄마다 수신 트랜시버 */
async function hearing(fn: (els: El[]) => Promise<void>): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = [g['document'], g['MediaStream']]
  const els: El[] = []
  g['document'] = { visibilityState: 'visible', addEventListener() { /* 없다 */ }, removeEventListener() { /* 없다 */ }, createElement: () => { const el = { muted: false, volume: 1, srcObject: null as unknown, autoplay: false, isConnected: false, setAttribute() { /* 없다 */ }, addEventListener() { /* 없다 */ }, pause() { /* 없다 */ }, remove() { /* 없다 */ }, play: () => Promise.resolve() }; els.push(el); return el } }
  g['MediaStream'] = class { constructor(readonly ts: unknown[]) {} getAudioTracks(): unknown[] { return this.ts } getVideoTracks(): unknown[] { return this.ts } }
  try { await fn(els) } finally { g['document'] = saved[0]; g['MediaStream'] = saved[1] }
}
async function listen(r: Rig, id: string, o: JB & { mode?: 'talk' | 'listen' } = {}): Promise<Room> {
  const { linkOf } = await import('./_rig.js')
  linkOf(r, o.sc ?? SA)
  for (const m of o.mlines ?? []) r.peers.get((o.sc ?? SA).sfu_id)!.rx.set(m.mid, { track: fakeTrack(m.kind), getStats: async () => new Map() })
  return enter(r, id, o)
}

async function reconnect(r: Rig, body: unknown): Promise<FakeWS> {
  const prev = r.ws
  for (let i = 0; i < 400 && (FakeWS.made.at(-1) === prev || FakeWS.made.at(-1)!.readyState !== 0); i++) await tick(10)
  const ws = FakeWS.made.at(-1)!
  assert.notEqual(ws, prev, '판정 불가 — 다시 붙는 소켓이 섰다')
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
  ws.reply(Op.RESUME, body); await tick(); await tick()
  r.ws = ws
  return ws
}

async function camera(x: X, id = 't-cam'): Promise<LocalTrack> { const p = x.r.c.media.enableCamera(); await settlePublish(x, id); return p }
const dv = (t: LocalTrack): FT => t.mediaStreamTrack as unknown as FT

// ══ 판정 — 순수 함수 ═════════════════════════════════════════════════════════

test('SDK:IMPL-SRC-BLOCKS enabled 판정 — 앱 음소거 · 뺏김 · 멈춤이 모두 아닐 때만 연다 · 전체와 방은 따로다', () => {
  assert.deepEqual([holdOf(false, false), holdOf(true, false), holdOf(false, true), holdOf(true, true)], [null, 'client', 'room', 'client'])
  for (const muted of [false, true]) for (const half of [false, true]) for (const taken of [false, true]) for (const hold of [null, 'client', 'room'] as const) {
    assert.equal(outBlock({ muted, half, taken, hold }) === null, !(muted && !half) && !taken && hold === null, `${muted}/${half}/${taken}/${hold} — 음소거는 전이중에만`)
  }
})

// ══ 멈춤 ═══════════════════════════════════════════════════════════════════

test('SD-API-CLIENT-SUSPEND①⑤⑦ · SD-KNOB-SUSPEND① — 요청보다 먼저 enabled=false · 전이중마다 muted:true 하나 · 응답을 기다리지 않고 resolve · 두 번째는 요청 0 · sender 유지 · SDK 카메라만 장치를 놓는다 · 퇴장 · 재협상 0', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const c = await camera(x)
  const [mt, ct] = [dv(m), dv(c)]
  const order: string[] = []
  const send = x.r.ws.send.bind(x.r.ws)
  x.r.ws.send = (b: Uint8Array) => { const n = sets(x).length; send(b); if (sets(x).length > n) order.push(`TRACK_SET mic=${mt.enabled} cam=${ct.enabled}`) }
  const [ass, nulls] = [x.peer.assembled, x.log.filter((l) => l === 'replaceTrack(null)').length]
  await x.r.c.suspend()
  assert.deepEqual([x.r.c.suspended, mt.enabled, ct.enabled, mt.stops, ct.stops], [true, false, false, 0, 1], 'SD-API-CLIENT-SUSPEND①⑦ — 응답 전에 이미 막혔다 · 카메라만 놓는다')
  await tick(); assert.deepEqual(muteds(x), [true], '창 1 — 첫 알림이 나갔다'); await ackSet(x)
  assert.deepEqual(muteds(x), [true, true], 'SD-API-CLIENT-SUSPEND① — 트랙마다 muted:true 하나'); await ackSet(x)
  assert.ok(order.every((o) => o.endsWith('mic=false cam=false')), `SD-KNOB-SUSPEND① — enabled=false 가 TRACK_SET 보다 먼저: ${order.join(' · ')}`)
  await x.r.c.suspend(); await tick(5)
  assert.deepEqual([muteds(x).length, m.muted, c.muted], [2, false, false], 'SD-API-CLIENT-SUSPEND⑦ — 두 번째는 요청 0 · 앱의 음소거 값은 그대로')
  assert.deepEqual([x.log.filter((l) => l === 'replaceTrack(null)').length, x.peer.assembled, x.r.ws.requests(Op.ROOM_LEAVE).length, x.r.ws.requests(Op.LEAVE).length, m.state, c.state], [nulls, ass, 0, 0, 'sending', 'sending'], 'SD-API-CLIENT-SUSPEND⑤ — sender 유지 · 재협상 0 · 퇴장 0 · 발행 그대로')
})

test('SD-API-CLIENT-SUSPEND⑧ · SD-API-CLIENT-SUSPENDED② — 접속 전 · close() 뒤는 closed 로 거절 · connect() 를 부른 뒤부터 받는다 · 다음 접속은 멈추지 않은 채', async () => {
  const { createClient } = await import('../src/index.js')
  FakeWS.made.length = 0
  const c = createClient({ base: 'https://hub.example', tokenProvider: async () => 'tok', pcMode: '2pc', massJitterMs: 0 })
  assert.deepEqual([await nameOf(c.suspend()), await nameOf(c.restore()), c.suspended], ['closed:CLOSED', 'closed:CLOSED', false], 'SD-API-CLIENT-SUSPEND⑧ — 접속 전')
  const p = c.connect(); await tick()
  assert.deepEqual([await nameOf(c.suspend()), c.suspended], ['ok', true], 'SD-API-CLIENT-SUSPEND⑧ — connect() 를 부른 뒤면 받는다')
  FakeWS.made[0]!.open(); await tick(); FakeWS.made[0]!.reply(Op.BIND, BIND_OK); await p
  assert.equal(c.suspended, true, '접속이 끝나도 멈춘 채다')
  await c.close()
  assert.deepEqual([c.suspended, await nameOf(c.restore())], [false, 'closed:CLOSED'], 'SD-API-CLIENT-SUSPENDED② — close() 에 멈춤이 사라진다')
  const q = c.connect(); await tick(5)
  FakeWS.made.at(-1)!.open(); await tick(); FakeWS.made.at(-1)!.reply(Op.BIND, BIND_OK); await q
  assert.equal(c.suspended, false, 'SD-API-CLIENT-SUSPENDED② — 다음 접속은 멈추지 않은 채')
  await c.close()
})

test('SD-API-CLIENT-SUSPEND②④ · SD-API-ROOM-SUSPEND① — 멈춘 방만 소리 0 · 영상 트랙마다 paused:true · room.audio 값 그대로 · 새로 온 영상도 멈춘 채 · 이벤트는 계속 · 멈춘 동안의 setLayer 는 바란 값만, 되돌릴 때 한 번', () => hearing(async (els) => {
  const r = await up(); live.push(r)
  const a = await listen(r, 'r1', { mode: 'talk', pub: 'r1', tracks: [tr('a1', 'audio'), tr('v1', 'video')], mlines: [row('0', 'a1', 'audio'), row('1', 'v1', 'video')] })
  const b = await listen(r, 'r2', { pub: 'r1', tracks: [tr('a2', 'audio', 'r2'), tr('v2', 'video', 'r2')], mlines: [row('0', 'a1', 'audio'), row('1', 'v1', 'video'), row('2', 'a2', 'audio', 'r2'), row('3', 'v2', 'video', 'r2')], arev: 2 })
  assert.deepEqual([a.tracks.length, b.tracks.length, els.length], [2, 2, 2], '판정 불가 — 두 방의 소리 · 영상이 섰다')
  b.audio.setVolume(0.5)
  const view = { srcObject: null as unknown, play: () => Promise.resolve() } as unknown as HTMLVideoElement
  a.tracks.find((t) => t.id === 'v1')!.attach(view)
  assert.ok(view.srcObject, '판정 불가 — 보기에 얹혔다')
  const n0 = layers(r).length
  await a.suspend(); await tick(5)
  assert.deepEqual([els.map((e) => e.muted), layers(r).slice(n0), view.srcObject], [[true, false], [{ track_id: 'v1', paused: true }], null], 'SD-API-ROOM-SUSPEND① — 그 방만 멈춘다 · 다른 방의 소리 · 요청 변화 0')
  assert.deepEqual([a.audio.muted, a.audio.volume, b.audio.volume], [false, 1, 0.5], 'SD-API-CLIENT-SUSPEND② — room.audio 의 값은 앱의 것 그대로')
  const seen: string[] = []
  a.on('participants', () => seen.push('participants'))
  await note(r, Op.PARTICIPANT_EVENT, { type: 'joined', room_id: 'r1', user_id: 'u7', select: false, participant_type: 0, version: vers(2) })
  await note(r, Op.TRACK_EVENT, { action: 'add', room_id: 'r1', tracks: [tr('v9', 'video')], version: vers(3) }); await tick(5)
  assert.deepEqual([seen.length > 0, layers(r).slice(n0 + 1)], [true, [{ track_id: 'v9', paused: true }]], 'SD-API-CLIENT-SUSPEND④ — 통지는 그대로 온다 · 새 영상도 멈춘 채')
  const n1 = layers(r).length
  await a.tracks.find((t) => t.id === 'v1')!.setLayer({ priority: 7 })
  await note(r, Op.TRACK_EVENT, { action: 'add', room_id: 'r1', tracks: [tr('v1', 'video')], version: vers(4) })
  assert.equal(layers(r).length, n1, '멈춘 동안의 setLayer 는 요청 0')
  injectLink(r.core.links.get('sfu-a')!, { ls: 'OK', everUp: true })
  await a.restore(); await tick(5)
  assert.deepEqual([els.map((e) => e.muted), layers(r).slice(n1).sort((p, q) => String(p['track_id']).localeCompare(String(q['track_id'])))], [[false, false], [{ track_id: 'v1', paused: false, priority: 7 }, { track_id: 'v9', paused: false }]], '되돌리면 그 값으로 한 번')
  assert.ok(view.srcObject, '보기에 다시 얹힌다')
  await r.c.suspend(); await tick(5)
  assert.deepEqual([els.map((e) => e.muted), a.suspended, b.suspended], [[true, true], false, false], 'SD-API-CLIENT-SUSPEND② — 모든 방 · SD-API-ROOM-SUSPENDED① — 방의 값은 그대로')
}))

test('SD-API-CLIENT-SUSPEND②(앱이 멈춰 둔 영상) — 앱이 paused:true 로 둔 트랙은 되돌려도 멈춘 채다', async () => {
  const r = await up(); live.push(r)
  const a = await listen(r, 'r1', { tracks: [tr('v1', 'video')], mlines: [row('1', 'v1', 'video')] })
  await a.tracks[0]!.setLayer({ paused: true })
  await a.suspend(); await tick(5)
  injectLink(r.core.links.get('sfu-a')!, { ls: 'OK', everUp: true })
  await a.restore(); await tick(5)
  assert.deepEqual(layers(r).at(-1), { track_id: 'v1', paused: true })
})

test('SD-API-CLIENT-SUSPEND⑥ · K-sym-RULE-API-SUSPEND-2 · SD-API-CLIENT-RESTORE④ — WS 가 끊긴 채 멈추면 막기는 곧바로 · 붙은 뒤 muted:true 하나 · 끊긴 채 되돌리면 소리는 곧바로, 답은 붙은 뒤', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x)
  x.r.ws.close(); await tick(5)
  assert.equal(dv(m).enabled, true, '대조군 — 멈추지 않으면 끊긴 동안에도 계속 나간다')
  await x.r.c.suspend()
  assert.equal(dv(m).enabled, false, 'K-sym-RULE-API-SUSPEND-2 — 다시 붙기 전에 이미 막혔다')
  const body = { snapshot: { r1: getRoom('r1', 3) }, publications: [{ track_id: 't-mic', kind: 'audio', source: 'microphone', duplex: 'full' }], mline_tables: [] }
  const ws = await reconnect(x.r, body); await tick(5)
  assert.deepEqual(muteds(x, ws), [true], 'SD-API-CLIENT-SUSPEND⑥ — 붙은 뒤 muted:true 하나')
  await ackSet(x, ws)
  assert.equal(x.r.c.suspended, true, 'SD-API-CLIENT-SUSPENDED① — 이어받기 뒤에도 멈춘 채')
  ws.close(); await tick(5)
  const p = x.r.c.restore()
  assert.equal(await settledNow(p), false, 'SD-API-CLIENT-RESTORE④ — 접속이 복구 중이면 결과를 기다린다')
  assert.equal(dv(m).enabled, true, 'SD-API-CLIENT-RESTORE④ — 접속만 끊겼으면 소리는 곧바로')
  const ws2 = await reconnect(x.r, body); await tick(5)
  assert.deepEqual([await nameOf(p), muteds(x, ws2)], ['ok', [false]], '붙은 뒤 됨 · muted:false 하나')
  await ackSet(x, ws2)
})

test('SD-API-CLIENT-SUSPEND③ · SD-API-CLIENT-RESTORE③ — 말하던 방은 말끝 없이 곧바로 놓는다(RELEASE 하나) · 되돌려도 REQUEST 0', async () => {
  const x = await pubUp({ pttTailMs: 500 })
  const h = await halfMic(x)
  const sent = stand(x)
  grant(x); await tick(5)
  assert.equal(x.room.ptt.state.phase, 'has_permission', '판정 불가 — 말하는 중')
  const n = sent.length
  await x.r.c.suspend(); await tick(20)
  assert.deepEqual([h.track.enabled, x.room.core.floor.st.cs, x.r.trace.filter((t) => t.key === 'r1' && t.cause === 'suspend').length], [false, 'PREL', 1], 'SD-API-CLIENT-SUSPEND③ — 말끝(500ms)을 기다리지 않고 입구 release 하나')
  assert.ok(sent.length > n, 'RELEASE 가 나갔다')
  // 회수를 기다리는 동안의 누름도 그 자리에서 거절한다 — 회수 뒤에 REQUEST 로 나가지 않는다
  const n0 = sent.length
  await x.room.ptt.press()
  assert.deepEqual([x.room.ptt.state.lastEnd, x.room.ptt.state.lastError?.name, x.room.core.floor.st.cs], ['arm_failed', 'STATE_SUSPENDED', 'PREL'])
  x.room.core.floor.receive({ t: 'ACK', of: 4 } as never); await tick(5)
  assert.deepEqual([x.room.core.floor.st.cs, sent.length], ['NOPERM', n0])
  const n1 = sent.length
  assert.deepEqual([await nameOf(x.r.c.restore()), sent.length, h.track.enabled, muteds(x)], ['ok', n1, true, []], 'SD-API-CLIENT-RESTORE③ — 발언권을 다시 잡지 않는다 · 반이중은 음소거 알림 0')
})

test('SD-API-ROOM-SUSPEND②③④ — 발언 방 그대로 · 누름은 그 자리에서 arm_failed + STATE_SUSPENDED · 되돌린 뒤 저절로 나가지 않는다 · arming 중에 멈추면 거기서 끝', async () => {
  const x = await pubUp({ pttTailMs: 0 })
  await halfMic(x)
  const sent = stand(x)
  const events: unknown[] = []
  x.r.c.on('speakingRoom', (v) => events.push(v))
  await x.room.suspend()
  const n = sent.length
  await x.room.ptt.press(); await tick(20)
  const s = x.room.ptt.state
  assert.deepEqual([s.arming, s.lastEnd, s.lastError?.category, s.lastError?.name, s.canRequest, sent.length], [false, 'arm_failed', 'state', 'STATE_SUSPENDED', false, n], 'SD-API-ROOM-SUSPEND③')
  assert.deepEqual([x.r.c.speakingRoom?.id, events], ['r1', []], 'SD-API-ROOM-SUSPEND② · K-sym-RULE-API-SUSPEND-3 — 발언 방 그대로 · 이벤트 0')
  assert.equal(await nameOf(x.room.restore()), 'ok'); await tick(20)
  assert.deepEqual([sent.length, x.room.ptt.state.canRequest, events], [n, true, []], 'SD-API-ROOM-SUSPEND③ — 되돌린 뒤에도 그 누름은 나가지 않는다')

  // arming 중 — 데우는 동안 멈춘다
  const y = await pubUp({ pttTailMs: 0 })
  y.r.core.media.coldAfter = 10
  const h = await halfMic(y); const out = stand(y); await when(() => h.cold)
  assert.equal(h.cold, true, '판정 불가 — cold')
  let open!: () => void
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async (c) => { await new Promise<void>((r) => { open = r }); return real(c) }
  await y.room.ptt.press(); await tick(5)
  assert.equal(y.room.ptt.state.arming, true, '판정 불가 — arming 중')
  await y.room.suspend(); await tick(5)
  assert.deepEqual([y.room.ptt.state.arming, y.room.ptt.state.lastError?.name], [false, 'STATE_SUSPENDED'], 'SD-API-ROOM-SUSPEND④')
  md.getUserMedia = real; open(); await tick(20)
  assert.equal(out.length, 0, 'SD-API-ROOM-SUSPEND④ — 데우기가 끝나도 REQUEST 0')
})

test('SD-API-ROOM-SUSPEND⑤ · 연:RULE-PUB-HELD — 멈춘 방에서 옮기면: 응답 전에는 어디로도 안 나가고 응답 뒤 새 방 지목 muted:false · 멈춘 방으로 옮기면: 전환 요청보다 옛 방 지목 muted:true 가 먼저', async () => {
  const x = await pubUp()
  const m = await mic(x)
  await enter(x.r, 'r2', { pub: 'r1' })
  // 멈춘 r1 → r2
  await x.room.suspend(); await tick(); await ackSet(x)
  const p = x.r.c.setSpeakingRoom('r2'); await tick()
  assert.equal(dv(m).enabled, false, 'SD-API-ROOM-SUSPEND⑤ — 떠나는 방이 멈췄으면 응답 전에는 안 나간다')
  await answerAff(x, ['r1', 'r2'], 'r2'); await tick(); await p
  assert.deepEqual([dv(m).enabled, sets(x).filter((b) => 'muted' in b).map((b) => [b['room_id'], b['muted']])], [true, [['r1', true], ['r2', false]]], 'SD-API-ROOM-SUSPEND⑤ — 응답 뒤 고른 방이 멈추지 않았으면 다시 나간다 · 그 방 지목')
  await ackSet(x)
  // r2 → 멈춘 r1
  const at = x.r.ws.frames().length
  const q = x.r.c.setSpeakingRoom('r1')
  await tick(); assert.equal(dv(m).enabled, false, 'SD-API-ROOM-SUSPEND⑤ — 갈 방이 멈췄으면 떠나기 전에 막는다')
  await ackSet(x)
  await answerAff(x, ['r1', 'r2'], 'r1'); await tick(); await q; await tick(5)
  const reqs = x.r.ws.frames().slice(at).filter((f) => f.kind === 'request' && (f.op === Op.TRACK_SET || f.op === Op.AFFILIATION)).map((f) => [f.op, (f.body as { room_id?: string }).room_id])
  assert.deepEqual([reqs, dv(m).enabled, x.r.c.speakingRoom?.id], [[[Op.TRACK_SET, 'r2'], [Op.AFFILIATION, undefined]], false, 'r1'], '연:RULE-PUB-HELD — 옛 방 지목 muted:true 가 AFFILIATION 보다 먼저 · 멈춘 방도 고를 수 있다')
  stand(x)
  assert.deepEqual([await nameOf(x.room.restore()), dv(m).enabled], ['ok', true], 'K-sym-RULE-API-SUSPEND-3 — 발언 방을 다시 고르지 않고 송출 재개')
  await tick(); assert.deepEqual([sets(x).at(-1)!['room_id'], sets(x).at(-1)!['muted']], ['r1', false]); await ackSet(x)
})

test('SD-API-ROOM-SUSPEND⑤(서버를 건너는 옮김) — 멈춘 방이 끼면 다시 올린 트랙도 안 나가고 muted:true 를 새로 알린다 · 되돌리면 나간다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const b = await enter(x.r, 'r3', { sc: SB, pub: 'r1' })
  wire(x.r, SB, x.log)
  await b.suspend()
  const sw = x.r.c.setSpeakingRoom('r3'); await tick()
  assert.equal(dv(m).enabled, false, '갈 방이 멈췄다')
  for (let i = 0; i < 8; i++) {
    await tick()
    const f = x.r.ws.frames().filter((q) => q.kind === 'request').at(-1)!
    if (f.op === Op.TRACK_SET) answerLast(x, Op.TRACK_SET)
    else if (f.op === Op.PUBLISH_TRACKS && (f.body as { action: string }).action === 'remove') answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' })
    else if (f.op === Op.AFFILIATION) { const to = (f.body as { pub_select?: string }).pub_select; answerLast(x, Op.AFFILIATION, to ? { sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' } : { sub_rooms: ['r1'], pub_room: null, cause: 'user' }); if (to) break }
  }
  await sw; await drain(x.r, SB); answerAdd(x, 't-mic-b'); await tick(); await tick()
  assert.deepEqual([m.server, m.state, dv(m).enabled, sets(x).at(-1)], ['sfu-b', 'sending', false, { ...sets(x).at(-1), room_id: 'r3', track_id: 't-mic-b', muted: true }], '새 서버에 섰지만 안 나간다 · 새 발행의 서버 값은 false 라 다시 알린다')
  await ackSet(x); stand(x, SB)
  assert.deepEqual([await nameOf(b.restore()), dv(m).enabled], ['ok', true])
})

// ══ 되돌림 ═════════════════════════════════════════════════════════════════

test('SD-API-CLIENT-RESTORE①② · K-sym-RULE-API-SUSPEND-1 · SD-KNOB-SUSPEND②③ — 앱의 음소거 · 끔은 멈춘 동안에도 받는다 · 멈춘 채의 조작은 enabled 를 켜지 않는다 · 되돌리면 앱의 값대로 · 따로 멈춘 방은 멈춘 채 됨', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x); const c = await camera(x)
  await x.r.c.suspend(); await tick(); await ackSet(x); await ackSet(x)
  await m.setMuted(true)
  const s = c.stop(); await tick(); answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await s
  assert.deepEqual([m.muted, muteds(x).length], [true, 2], '멈춘 동안의 음소거 — 뜻만 바뀌고 요청 0(이미 음소거다)')
  await m.setMuted(false); assert.equal(dv(m).enabled, false, 'SD-KNOB-SUSPEND② — 멈춘 채 setMuted(false) 는 송출을 열지 않는다')
  await x.r.c.media.switchDevice('audioinput', 'mic-2'); assert.equal(dv(m).enabled, false, 'SD-KNOB-SUSPEND② — 장치 전환도 같다')
  await m.setMuted(true)
  assert.equal(await nameOf(x.r.c.restore()), 'ok'); await tick(5)
  assert.deepEqual([dv(m).enabled, m.muted, muteds(x).length, x.r.c.media.tracks.length], [false, true, 2, 1], 'K-sym-RULE-API-SUSPEND-1 · SD-API-CLIENT-RESTORE① · SD-KNOB-SUSPEND③ — 음소거한 마이크는 요청 0 · 끈 카메라는 되살아나지 않는다')
  const u = m.setMuted(false); await tick(); await ackSet(x); await u
  assert.equal(dv(m).enabled, true)
  await x.room.suspend(); await tick(); await ackSet(x)
  await x.r.c.suspend(); await tick(5)
  assert.equal(await nameOf(x.r.c.restore()), 'ok', 'SD-API-CLIENT-RESTORE② — 따로 멈춘 방이 남아도 됨')
  assert.deepEqual([x.room.suspended, dv(m).enabled, muteds(x).at(-1)], [true, false, true], 'SD-API-CLIENT-RESTORE② — 그 방은 멈춘 채')
})

test('SD-KNOB-SUSPEND②(duplex) — 멈춘 채 반이중을 전이중으로 바꾸면 송출은 닫힌 채 · 전환이 서버 값을 풀었으므로 muted:true 를 다시 알린다', async () => {
  const x = await pubUp()
  const h = await halfMic(x)
  const [t] = x.r.c.media.tracks
  await x.r.c.suspend(); await tick(5)
  assert.deepEqual(muteds(x), [], '반이중은 음소거 알림이 없다')
  const p = t!.setDuplex('full'); await tick(); answerLast(x, Op.TRACK_SET, { duplex: 'full' }); await tick(); await p; await tick(5)
  assert.deepEqual([h.duplex, h.track.enabled, muteds(x)], ['full', false, [true]], 'SD-KNOB-SUSPEND②')
  await ackSet(x); stand(x)
  assert.deepEqual([await nameOf(x.r.c.restore()), h.track.enabled], ['ok', true], 'SD-KNOB-SUSPEND③ — 음소거하지 않은 트랙은 다시 나간다'); await tick(); await ackSet(x)
})

test('SD-API-CLIENT-RESTORE⑤⑦ — 연결이 복구 중이면 기다린다 · 포기했으면 closed LINK_LOST(멈춤은 풀린 채) · 기다리는 중 다시 멈추면 STATE_SUSPENDED · 되돌리기 전에 포기했어도 같다', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x)
  const link = x.r.core.links.get('sfu-a')!
  await x.r.c.suspend(); await tick(); await ackSet(x)
  injectLink(link, { ls: 'CHECK' })
  const p = x.r.c.restore()
  assert.equal(await settledNow(p), false, '연결이 복구 중이면 기다린다'); await ackSet(x)
  await x.r.c.suspend()
  assert.deepEqual([await nameOf(p), dv(m).enabled], ['state:STATE_SUSPENDED', false], 'SD-API-CLIENT-RESTORE⑦ — 기다리는 중 다시 멈추면 그 자리에서 거절 · 송출 0'); await tick(); await ackSet(x)
  const q = x.room.restore()
  assert.equal(await nameOf(q), 'ok', '전체가 멈춘 채의 방 되돌림 — 그 방 값만 풀린다(기다릴 것이 없다)')
  const w = x.r.c.restore(); await tick(5); await ackSet(x)
  injectLink(link, { ls: 'LOST' }); for (const r of x.r.core.rooms.values()) r.linkChanged()
  assert.deepEqual([await nameOf(w), x.r.c.suspended], ['closed:LINK_LOST', false], 'SD-API-CLIENT-RESTORE⑤ — 포기 · 멈춤은 풀린 채')
  await x.r.c.suspend(); assert.equal(await nameOf(x.r.c.restore()), 'closed:LINK_LOST', 'SD-API-CLIENT-RESTORE⑤ — 되돌리기 전에 포기했어도 같다')
})

test('SD-API-CLIENT-RESTORE⑤(방끼리 기다림 0) — 서버 하나가 복구 중이어도 산 서버의 방은 곧바로 나간다', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x)
  await enter(x.r, 'r3', { sc: SB, pub: 'r1' }); wire(x.r, SB, x.log)
  await x.r.c.suspend(); await tick(); await ackSet(x)
  const p = x.r.c.restore()
  assert.deepEqual([await settledNow(p), dv(m).enabled], [false, true]); await ackSet(x)
  stand(x, SB); assert.equal(await nameOf(p), 'ok')
})

test('SD-API-CLIENT-RESTORE⑥ — 놓은 카메라를 다시 못 열면 device 로 거절 · 멈춤은 풀린 채 · 그 트랙은 안 나가는 채 · 다시 부르면 다시 연다', async () => {
  const x = await pubUp()
  stand(x)
  const c = await camera(x)
  await x.r.c.suspend(); await tick(); await ackSet(x)
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async () => { throw Object.assign(new Error('busy'), { name: 'NotReadableError' }) }
  assert.deepEqual([await nameOf(x.r.c.restore()), x.r.c.suspended, c.capture, c.state, muteds(x)], ['device:DEVICE_IN_USE', false, 'taken', 'sending', [true]], 'SD-API-CLIENT-RESTORE⑥')
  md.getUserMedia = real
  assert.deepEqual([await nameOf(x.r.c.restore()), c.capture, dv(c).enabled, dv(c).readyState], ['ok', 'active', true, 'live']); await tick(); assert.equal(muteds(x).at(-1), false); await ackSet(x)
})

test('SD-API-ROOM-SUSPENDED②③ — 앱이 나갔다 들어온 방은 멈춤이 없다 · 세션 재구축으로 SDK 가 다시 들어간 방은 멈춘 채 · 다시 올린 트랙은 안 나가고 muted:true 하나', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const ends: string[] = []
  m.on('ended', (e) => ends.push(e.reason))
  await x.room.suspend(); await tick(); await ackSet(x)
  x.r.ws.close(); await tick(5)
  const last = FakeWS.made.at(-1)!
  last.open(); await tick()
  last.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(5)
  x.r.ws = last
  for (let i = 0; i < 50 && !last.requests(Op.ROOM_JOIN).length; i++) await tick(10)
  const { linkOf } = await import('./_rig.js')
  linkOf(x.r, SA); wire(x.r, SA, x.log)
  for (const l of x.r.core.media.on(SA.sfu_id)) if (l.wantsSlot()) l.acquireSlot() // 새 연결이 설 때 제품이 하는 걸음(LinkCore.adoptPeer)
  last.answer(joinFrame(last, 'r1'), joinBody(x.r, 'r1', { pub: null, subs: ['r1'], epoch: 'e2', jid: 'j2' })); await tick(5)
  for (let i = 0, seen = 0; i < 20 && !pubReqs(x, 'add').length; i++) { await drain(x.r); if (last.requests(Op.AFFILIATION).length > seen) { seen++; await answerAff(x, ['r1'], 'r1') } }
  assert.deepEqual([last.requests(Op.AFFILIATION).length, pubReqs(x, 'add').length, x.r.c.speakingRoom?.id, m.state], [1, 1, 'r1', 'staged'], '판정 불가 — 다시 들어가 다시 올린다')
  answerAdd(x, 't-mic2'); await tick(5)
  assert.deepEqual([x.r.c.rooms.get('r1') === x.room, x.room.suspended, m.state, dv(m).enabled, muteds(x)], [true, true, 'sending', false, [true]], 'SD-API-ROOM-SUSPENDED③')
  assert.deepEqual(ends, [], 'SD-EFFECT-PUB-APP-STOPPED③ — 대조군: SDK 재입장은 갈 방을 잃은 것이 아니다')
  await ackSet(x)
  const l = x.room.leave(); await tick(); last.answer(leaveFrame(last, 'r1'), { affiliation: { sub_rooms: [], pub_room: null } }); await l
  assert.deepEqual([x.room.suspended, await nameOf(x.room.suspend()), await nameOf(x.room.restore())], [false, 'closed:CLOSED', 'closed:CLOSED'], '닫힌 방')
  const again = await enter(x.r, 'r1')
  assert.equal(again.suspended, false, 'SD-API-ROOM-SUSPENDED②')
})

// ══ 뺏김(SDK:RULE-SRC-SEIZED) ══════════════════════════════════════════════════

test('SD-EVENT-LOCAL-TRACK-CAPTURE①② · K-sym-RULE-SRC-SEIZED-1① · K-sym-RULE-SRC-SEIZED-2① — 뺏김 → 돌아옴 → 되돌림: taken · returned · active 하나씩 · ended 0 · 저절로 내보내지 않는다 · 대조군 뽑힘은 ended{device_lost}', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x)
  const [caps, ends]: [string[], unknown[]] = [[], []]
  m.on('capture', (c) => caps.push(c)); m.on('ended', (e) => ends.push(e))
  const old = dv(m)
  old.muted = true; old.fire('mute'); await tick()
  assert.deepEqual([m.capture, old.enabled, m.muted, m.state, muteds(x)], ['taken', false, false, 'sending', [true]], 'K-sym-RULE-SRC-SEIZED-1① — 막고 알린다 · 트랙은 남는다'); await ackSet(x)
  old.muted = false; old.fire('unmute'); await tick(10)
  assert.deepEqual([m.capture, old.enabled, muteds(x)], ['returned', false, [true]], 'K-sym-RULE-SRC-SEIZED-2① — 돌아와도 저절로 나가지 않는다')
  assert.equal(await nameOf(x.r.c.restore()), 'ok', 'SD-API-CLIENT-RESTORE⑧ — 멈추지 않은 채 불러도 뺏긴 마이크를 다시 연다'); await tick()
  assert.deepEqual([caps, ends, dv(m) !== old, dv(m).enabled, old.stops, m.trackId, muteds(x), pubReqs(x, 'add').length], [['taken', 'returned', 'active'], [], true, true, 1, 't-mic', [true, false], 1], 'SD-EVENT-LOCAL-TRACK-CAPTURE① · K-sym-RULE-SRC-SEIZED-2② — 같은 트랙(새 발행 0)'); await ackSet(x)
  nav.devices = [dev('videoinput', 'cam-1')]
  dv(m).fire('ended'); await tick(5); answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(5)
  assert.deepEqual([ends, caps.length], [[{ reason: 'device_lost' }], 3], 'SD-EVENT-LOCAL-TRACK-CAPTURE② — 뽑힘')
})

test('SD-EVENT-LOCAL-TRACK-CAPTURE①(ended) — 장치가 목록에 남은 채 트랙이 끝나도 뺏긴 것이다 · 화면 공유는 대상이 아니다', async () => {
  const x = await pubUp()
  stand(x)
  const c = await camera(x)
  dv(c).fire('ended'); await tick(5)
  assert.deepEqual([c.capture, c.state], ['taken', 'sending']); await ackSet(x)
  const sp = x.r.c.media.enableScreen(); await settlePublish(x, 't-scr'); const s = await sp
  dv(s).fire('mute'); await tick(5); assert.equal(s.capture, 'active', '화면 공유의 mute 는 뺏김이 아니다')
})

test('K-sym-RULE-SRC-SEIZED-1③ · K-sym-RULE-SRC-SEIZED-2② — 뺏긴 채 다시 켜면 DEVICE_IN_USE · taken 그대로 · enable* · setMuted(false) 도 같은 트랙을 다시 연다', async () => {
  const x = await pubUp()
  stand(x)
  const m = await mic(x)
  const take = async (): Promise<void> => { dv(m).muted = true; dv(m).fire('mute'); await tick(); await ackSet(x); assert.equal(m.capture, 'taken') }
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  await take()
  md.getUserMedia = async () => { throw Object.assign(new Error('busy'), { name: 'NotReadableError' }) }
  for (const f of [(): Promise<unknown> => x.r.c.restore(), (): Promise<unknown> => x.r.c.media.enableMicrophone(), (): Promise<unknown> => m.setMuted(false)]) assert.deepEqual([await nameOf(f()), m.capture, dv(m).enabled], ['device:DEVICE_IN_USE', 'taken', false], 'K-sym-RULE-SRC-SEIZED-1③')
  md.getUserMedia = real
  const same = await x.r.c.media.enableMicrophone(); await tick()
  assert.deepEqual([same === m, m.capture, dv(m).enabled, muteds(x).at(-1), pubReqs(x, 'add').length], [true, 'active', true, false, 1], 'K-sym-RULE-SRC-SEIZED-2② — enable*'); await ackSet(x)
  await take()
  const u = m.setMuted(false); await tick(5); await ackSet(x); await u; await tick()
  assert.deepEqual([m.capture, dv(m).enabled, muteds(x).at(-1), pubReqs(x, 'add').length], ['active', true, false, 1], 'K-sym-RULE-SRC-SEIZED-2② — setMuted(false)')
})

test('SDK:RULE-SRC-SEIZED — 허가를 기다리는 사이 뺏겼으면 허가가 와도 소리를 내지 않고 발언권을 놓는다', async () => {
  const x = await pubUp({ pttTailMs: 500 })
  const h = await halfMic(x)
  stand(x)
  await x.room.ptt.press(); await tick(20)
  assert.equal(x.room.core.floor.st.cs, 'PREQ', 'stand check — 허가를 기다린다')
  const old = h.track as unknown as FT
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async () => { throw Object.assign(new Error('busy'), { name: 'NotReadableError' }) }
  old.muted = true; old.fire('mute'); await tick(5)
  assert.deepEqual([h.capture, x.room.core.floor.st.cs], ['taken', 'PREQ'])
  grant(x); await tick(30)
  assert.deepEqual([h.capture, h.track.enabled, x.room.core.floor.st.cs], ['taken', false, 'PREL'])
  md.getUserMedia = real
})

test('K-sym-RULE-SRC-SEIZED-1② · K-sym-RULE-SRC-SEIZED-2③ — 반이중이 말하는 중 뺏기면 말끝 없이 RELEASE · 다음 누름이 다시 연다 · 못 열면 그 누름이 device 로 끝난다', async () => {
  const x = await pubUp({ pttTailMs: 500 })
  const h = await halfMic(x)
  const sent = stand(x)
  grant(x); await tick(5)
  const old = h.track as unknown as FT
  old.muted = true; old.fire('mute'); await tick(20)
  assert.deepEqual([h.capture, old.enabled, x.room.core.floor.st.cs, muteds(x)], ['taken', false, 'PREL', []], 'K-sym-RULE-SRC-SEIZED-1②')
  x.room.core.floor.receive({ t: 'ACK', of: 4 } as never); await tick(5)
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async () => { throw Object.assign(new Error('busy'), { name: 'NotReadableError' }) }
  const n = sent.length
  await x.room.ptt.press(); await tick(20)
  assert.deepEqual([x.room.ptt.state.lastEnd, x.room.ptt.state.lastError?.name, h.capture, sent.length], ['arm_failed', 'DEVICE_IN_USE', 'taken', n])
  md.getUserMedia = real
  await x.room.ptt.press(); await tick(20)
  assert.deepEqual([h.capture, h.track === (old as unknown as MediaStreamTrack), h.track.enabled, sent.length > n], ['active', false, true, true], 'K-sym-RULE-SRC-SEIZED-2③ — 다음 누름에 나간다')
})

test('SDK:RULE-FLR-MIC-POWER — 멈춘 동안은 남이 말해도 데우지 않는다 · 대조군: 그 서버에 누름을 받을 방이 남아 있으면 데운다', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x); await when(() => h.cold)
  assert.equal(h.cold, true, '판정 불가 — cold')
  const n = nav.gum.length
  await x.r.c.suspend()
  x.room.core.floor.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never); await tick(5)
  assert.deepEqual([h.cold, nav.gum.length], [true, n])
  x.room.core.floor.receive({ t: 'IDLE', ack: true, seq: 2 } as never); await tick(5)
  stand(x); await x.r.c.restore()
  assert.equal(nav.gum.length, n, '되돌림도 cold 마이크를 열지 않는다(누름이 연다)')
  x.room.core.floor.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 3 } as never); await tick(5)
  assert.equal(nav.gum.length, n + 1, '대조군')
})

// ══ 갈 방이 없다(연:RULE-AFF-NO-ROOM) ════════════════════════════════════════════

test('SD-EFFECT-PUB-APP-STOPPED①② · SD-ENTRY-PUB-NO-ROOM — 말하던 방을 잃으면 전이중은 ended{no_speaking_room} 하나 · SDK 장치만 놓는다 · 다른 방을 골라도 저절로 안 켜진다(반이중도 같다 — setfail.test)', async () => {
  assert.deepEqual([PUB.REACTS.noRoom, PBn.effect('app.stopped').event], [['AFF:pub.no_room'], 'ended'], '결합 코드가 정한다')
  const x = await pubUp()
  const m = await mic(x)
  const own = ft('video', 'canvas'); const op = x.r.c.media.publish(own as unknown as MediaStreamTrack); await settlePublish(x, 't-own'); const o = await op
  await enter(x.r, 'r2', { pub: 'r1' })
  const ends: string[] = []
  m.on('ended', (e) => ends.push(`mic:${e.reason}`)); o.on('ended', (e) => ends.push(`own:${e.reason}`))
  const [mt, adds] = [dv(m), pubReqs(x, 'add').length]
  await note(x.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r1', affiliation: { sub_rooms: ['r2'], pub_room: null }, cause: 'room_closed' }); await tick(5)
  assert.deepEqual([ends.sort(), m.state, mt.readyState, own.stops], [['mic:no_speaking_room', 'own:no_speaking_room'], 'idle', 'ended', 0], 'SD-EFFECT-PUB-APP-STOPPED①')
  const sw = x.r.c.setSpeakingRoom('r2'); await tick(); await answerAff(x, ['r2'], 'r2'); await sw; await tick(5)
  assert.equal(pubReqs(x, 'add').length, adds, 'SD-EFFECT-PUB-APP-STOPPED②')
})

test('SD-EFFECT-PUB-APP-STOPPED③ · SD-ENTRY-PUB-NO-ROOM①② — 고르기가 거절되고 되돌아갈 방도 없으면 끝난다(입구 noRoom 하나) · 대조군: 옛 방으로 되돌아가면 · 앱이 null 을 고르면 ended 0', async () => {
  const spy: string[] = []
  const E = PBn.ENTRY as unknown as Record<string, (...a: unknown[]) => unknown>
  const saved = E['noRoom']!
  E['noRoom'] = (...a) => { spy.push('noRoom'); return saved(...a) }
  try {
    const x = await pubUp()
    const m = await mic(x)
    await enter(x.r, 'r2', { pub: 'r1' })
    const ends: string[] = []
    m.on('ended', (e) => ends.push(e.reason))
    // 같은 서버 — 거절되면 옛 방 그대로
    const a = x.r.c.setSpeakingRoom('r2'); await tick(); answerLast(x, Op.AFFILIATION, FAIL(3004, 'ROOM_NOT_FOUND'), false); await nameOf(a); await tick(5)
    assert.deepEqual([ends, m.state, x.r.c.speakingRoom?.id, spy], [[], 'sending', 'r1', []], 'SD-EFFECT-PUB-APP-STOPPED③ — 대조군: 되돌아갈 방이 있다')
    // 앱이 발언 방을 뺀다 — 끝나지 않는다
    const b = x.r.c.setSpeakingRoom(null); await tick(); await answerAff(x, ['r1', 'r2'], null); await b; await tick(5)
    assert.deepEqual([ends, spy], [[], []], 'SD-EFFECT-PUB-APP-STOPPED③ — 대조군: 앱이 null 을 골랐다')
    // 발언 방이 없는 채 고르기가 거절된다
    const c = x.r.c.setSpeakingRoom('r2'); await tick()
    for (let i = 0; i < 4; i++) { const f = x.r.ws.frames().filter((q) => q.kind === 'request').at(-1)!; if (f.op === Op.PUBLISH_TRACKS) answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); else if (f.op === Op.AFFILIATION) { answerLast(x, Op.AFFILIATION, FAIL(3004, 'ROOM_NOT_FOUND'), false); break } await tick() }
    await nameOf(c); await tick(5)
    assert.deepEqual([spy.length, ends, m.state], [1, ['no_speaking_room'], 'idle'], 'SD-ENTRY-PUB-NO-ROOM① — 이음매 하나에 트랙마다 하나')
  } finally { E['noRoom'] = saved }
})

test('SD-EFFECT-PUB-APP-STOPPED④ — 발행을 기다리던 enable* 는 갈 방이 없어지면 STATE_NO_SPEAKING_ROOM 으로 거절(그 서버의 마지막 방이어도 같다 · SDK:IMPL-PUB-API app.publish_failed) · 연 장치는 놓는다', async () => {
  for (const [others, want] of [[true, 'state:STATE_NO_SPEAKING_ROOM'], [false, 'state:STATE_NO_SPEAKING_ROOM']] as const) {
    const x = await pubUp()
    if (others) { await enter(x.r, 'r2', { pub: 'r1' }); wire(x.r, SA, x.log) }
    const p = nameOf(x.r.c.media.enableMicrophone()); await tick(5)
    await note(x.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r1', affiliation: { sub_rooms: others ? ['r2'] : [], pub_room: null }, cause: 'room_closed' })
    assert.equal(await p, want, 'SD-EFFECT-PUB-APP-STOPPED④'); await tick(5)
    assert.deepEqual([nav.gum.at(-1)!.track.readyState, x.r.c.media.tracks.length], ['ended', 0], '연 장치는 놓는다')
  }
})

test('SDK:IMPL-DIAG-PROBE state — 멈춤을 전체와 방마다 싣는다 · 판단은 전이 기록에(SDK.hold · SDK.out · SDK.capture)', async () => {
  const x = await pubUp()
  await mic(x)
  await x.room.suspend(); await tick(); await ackSet(x)
  const s = ((await x.r.c.diagnostics.probe()) as { state: { suspended: boolean; rooms: { room_id: string; suspended: boolean }[] } }).state
  assert.deepEqual([s.suspended, s.rooms.map((q) => [q.room_id, q.suspended])], [false, [['r1', true]]])
  assert.deepEqual(x.r.trace.filter((t) => t.label === 'SDK.hold' || t.label === 'SDK.out').map((t) => [t.label, t.from, t.to]), [['SDK.hold', 'open', 'suspended'], ['SDK.out', 'open', 'room']])
})

void TCODECS
