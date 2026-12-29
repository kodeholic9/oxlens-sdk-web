// author: kodeholic (powered by Claude)
// SDK:RULE-API-SET-FAIL · 연:RULE-SES-RESUME-APP-VALUE · 연:DEV-ROOM-LEAVE-AT-ONCE · 연:RULE-TRN-REQ-ABANDON — 앱이 부른 설정이 실패하면 이전 값 · 다시 붙을 때 단말 값으로 서버를 맞춘다 1층(context 202612/20261229a).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { SB, BIND_OK, FAIL, up, enter, getRoom, joinBody, leaveFrame, note, type Rig } from './_rig.js'
import { pubUp, mic, halfMic, answerAff, answerLast, live, type X } from './_pub.js'
import { Op } from '../src/internal/wire/ws.js'
import * as AFF from '../src/domain/gen/aff_client.js'
import * as AB from '../src/domain/gen/aff_binding.js'
import { undoCell, writeCell } from '../src/domain/trk/layer.js'

const DOWN = FAIL(5002, 'SFU_ERROR')

/** 같은 세션으로 다시 붙는다 — 답은 시험이 정한다 */
async function resume(r: Rig, body: Record<string, unknown>): Promise<FakeWS> {
  const old = r.ws
  if (old.readyState === 1) old.close()
  for (let i = 0; i < 400 && (FakeWS.made.at(-1) === old || FakeWS.made.at(-1)!.readyState !== 0); i++) await tick(10)
  const ws = FakeWS.made.at(-1)!
  assert.notEqual(ws, old, 'stand check — 다시 붙는 소켓이 섰다')
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
  ws.reply(Op.RESUME, { snapshot: {}, publications: [], mline_tables: [], ...body }); await tick(); await tick()
  r.ws = ws
  return ws
}
const rooms = (...ids: string[]): Record<string, unknown> => Object.fromEntries(ids.map((id) => [id, getRoom(id, 1)]))
const affs = (ws: FakeWS): Record<string, unknown>[] => ws.requests(Op.AFFILIATION).map((f) => f.body as Record<string, unknown>)
const picks = (ws: FakeWS): unknown[] => affs(ws).map(({ pub_select: s, pub_deselect: d }) => [s ?? null, d ?? null])
const res = (sub_rooms: string[], pub_room: string | null): unknown => ({ sub_rooms, pub_room, cause: 'user' })
const answer = async (ws: FakeWS, op: number, body: unknown, ok = true, i = -1): Promise<void> => { ws.answer(ws.requests(op).at(i)!, body, ok); await tick(5) }
const duplexes = (ws: FakeWS): unknown[] => ws.requests(Op.TRACK_SET).map((f) => f.body as { duplex?: string }).filter((b) => b.duplex !== undefined).map((b) => b.duplex)

// ══ 발언 방 ═════════════════════════════════════════════════════════════════

/** 두 서버에 방 셋(r1 · r2 = 가 · r3 = 나) · 발언 방 r1 */
async function three(): Promise<Rig> {
  const r = await up(); live.push(r)
  await enter(r, 'r1', { mode: 'talk', pub: 'r1' })
  await enter(r, 'r2', { pub: 'r1' })
  await enter(r, 'r3', { sc: SB })
  return r
}

test('연:AFF.C.PUB.resume_again — 답을 잃은 발언 방 전환은 실패로 끝나고, 다시 붙으면 서버를 앱이 아는 방으로 되돌린다', async () => {
  const r = await three()
  const out = r.c.setSpeakingRoom('r2').then(() => 'ok', (e: { code: number }) => e.code)
  await tick()
  await answer(r.ws, Op.AFFILIATION, DOWN, false)   // 서버는 이미 r2 로 옮겼다
  assert.deepEqual([await out, r.c.speakingRoom?.id], [5002, 'r1'], '앱에 실패 · 이전 방 그대로')
  const sent = affs(r.ws).length
  await tick(50)
  assert.equal(affs(r.ws).length, sent, '짧은 재전송 없음')
  const seen: unknown[] = []
  r.c.on('speakingRoom', (x) => seen.push(x?.id ?? null))
  const ws = await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: ['r2'] })
  assert.deepEqual(picks(ws), [['r1', null]], 'K-sym-RULE-API-SET-FAIL-2 — 단말 값(r1)을 서버에 다시 보낸다')
  await answer(ws, Op.AFFILIATION, res(['r1', 'r2'], 'r1'))
  assert.deepEqual([r.c.speakingRoom?.id, seen.filter((x) => x !== 'r1'), r.core.rooms.aff.st.wait], ['r1', [], 'NONE'], '앱이 보는 발언 방은 한 번도 바뀌지 않는다')
})

test('연:AFF.C.any.resume_stray — 다른 서버에 남은 발언 방은 따로 빼고, 그 응답은 떠 있는 전환에 섞이지 않는다', async () => {
  const r = await three()
  const ws = await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: ['r1', 'r3'] })
  assert.deepEqual(picks(ws), [[null, 'r3']], '앱이 고르지 않은 r3 만 뺀다')
  const move = r.c.setSpeakingRoom('r2').then(() => 'ok', () => 'fail')
  await tick(5)
  assert.equal(r.core.rooms.aff.st.wait, 'SELECT', 'stand check — 전환이 떴다(소속 요청은 한 번에 하나라 빼기의 답 뒤에 나간다)')
  await answer(ws, Op.AFFILIATION, DOWN, false, 0)
  assert.deepEqual([r.core.rooms.aff.st.wait, r.c.speakingRoom?.id, picks(ws)[1]], ['SELECT', 'r1', ['r2', 'r1']], '빼기가 실패해도 전환을 끝내지 않는다')
  await answer(ws, Op.AFFILIATION, res(['r1', 'r2'], 'r2'), true, 1)
  assert.deepEqual([await move, r.c.speakingRoom?.id], ['ok', 'r2'])
})

test('연:RULE-SES-RESUME-APP-VALUE — 같으면 아무것도 보내지 않는다 · 칸이 없는 응답이면 견주지 않는다 · 앱이 비운 발언 방은 되살아나지 않는다', async () => {
  const r = await three()
  let ws = await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: ['r1'] })
  assert.deepEqual(picks(ws), [], '같은 방')
  ws = await resume(r, { snapshot: rooms('r1', 'r2', 'r3') })
  assert.deepEqual(picks(ws), [], '칸이 없는 응답')
  const p = r.c.setSpeakingRoom(null); await tick()
  await answer(ws, Op.AFFILIATION, res(['r1', 'r2'], null)); await p
  ws = await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: ['r1'] })
  assert.deepEqual([picks(ws), r.c.speakingRoom], [[[null, 'r1']], null], '앱이 비웠으니 서버 것을 뺀다')
})

test('SD-ENTRY-AFF-RESUME-CHECK — 이어받기 응답(위 이음매 aff.resume_check)이 들어가 있는 방의 서버마다 ENTRY.resumeCheck 하나 · p = 그 서버의 pub_rooms · onPub · 칸이 없으면 넣지 않는다', async () => {
  const r = await three()
  assert.deepEqual(AFF.REACTS.resumeCheck, ['SES:aff.resume_check'], 'SD-ENTRY-AFF-RESUME-CHECK — 위가 정한 부르는 곳 하나(세션)')
  const entry = AB.ENTRY as unknown as Record<string, (...a: unknown[]) => unknown>, real = entry['resumeCheck']!
  const calls: unknown[][] = []
  entry['resumeCheck'] = (st, ...a) => { calls.push(a); return real(st, ...a) }
  try {
    await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: ['r1', 'r3'] })
    assert.deepEqual(calls, [['r1', true], ['r3', false]], 'SD-ENTRY-AFF-RESUME-CHECK — 서버 둘에 하나씩 · 그 서버의 방만')
    calls.length = 0
    await resume(r, { snapshot: rooms('r1', 'r2', 'r3'), pub_rooms: [] })
    assert.deepEqual(calls, [['NONE', true], ['NONE', false]], 'SD-ENTRY-AFF-RESUME-CHECK — 서버가 든 방이 없으면 NONE')
    calls.length = 0
    await resume(r, { snapshot: rooms('r1', 'r2', 'r3') })
    assert.deepEqual(calls, [], 'SD-ENTRY-AFF-RESUME-CHECK — 칸이 없는 응답이면 0')
    assert.equal(r.c.speakingRoom?.id, 'r1', 'SD-ENTRY-AFF-RESUME-CHECK — 앱이 보는 발언 방은 그대로')
  } finally { entry['resumeCheck'] = real }
})

// ══ 회의 ↔ 무전 ════════════════════════════════════════════════════════════════

const listed = (x: X, duplex: string): unknown => ({ track_id: 't-mic', mid: x.peer.slots[0]!.mid, room_id: 'r1', kind: 'audio', duplex, codec: 'opus', simulcast: false })

test('연:PUB.C.any.resume_set_again — 답을 잃은 무전 전환은 실패로 끝나고 회의 마이크로 남는다 · 다시 붙으면 단말 값을 보낸다 · 그동안 부른 전환은 줄을 선다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const out = t.setDuplex('half').then(() => 'ok', (e: { code: number }) => e.code)
  await tick()
  answerLast(x, Op.TRACK_SET, DOWN, false); await tick(5)
  assert.deepEqual([await out, t.duplex, duplexes(x.r.ws)], [5002, 'full', ['half']], '앱에 실패 · 이전 값 · 재전송 없음')
  const ws = await resume(x.r, { snapshot: rooms('r1'), pub_rooms: ['r1'], publications: [listed(x, 'half')] })
  assert.deepEqual([t.duplex, t.state, duplexes(ws)], ['full', 'sending', ['full']], '서버의 반이중을 따르지 않고 전이중을 다시 보낸다')
  const again = t.setDuplex('half').then(() => 'ok', (e: { name: string }) => e.name)
  await tick(5)
  assert.deepEqual(duplexes(ws), ['full'], '맞추는 요청이 끝나기를 기다린다')
  await answer(ws, Op.TRACK_SET, { duplex: 'full' })
  assert.deepEqual(duplexes(ws), ['full', 'half'], '그 뒤 앱의 전환이 나간다')
  await answer(ws, Op.TRACK_SET, { duplex: 'half' })
  assert.deepEqual([await again, t.duplex], ['ok', 'half'])
})

test('연:PUB.C.any.resume_set_again — 답을 잃은 회의 전환은 무전 마이크로 남는다: 다시 붙는 순간 마이크가 저절로 열리지 않는다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const a = t.setDuplex('half'); await tick(); answerLast(x, Op.TRACK_SET, { duplex: 'half' }); await a
  const sender = x.peer.slots[0]!.transceiver.sender
  const b = t.setDuplex('full').then(() => 'ok', (e: { code: number }) => e.code)
  await tick(); answerLast(x, Op.TRACK_SET, DOWN, false)
  assert.equal(await b, 5002)
  const mounts = sender.replaced.length
  const ws = await resume(x.r, { snapshot: rooms('r1'), pub_rooms: ['r1'], publications: [listed(x, 'full')] })
  await answer(ws, Op.TRACK_SET, { duplex: 'half' })
  assert.deepEqual([t.duplex, duplexes(ws), sender.replaced.slice(mounts).filter((v) => v !== null), sender.track], ['half', ['half'], [], null], 'K-sym-RULE-API-SET-FAIL-1 — 소리는 한 번도 나가지 않는다')
})

// ══ 나가기 ═══════════════════════════════════════════════════════════════════

test('연:DEV-ROOM-LEAVE-AT-ONCE — 서버가 답하지 않아도 나가기는 그 자리에서 끝난다 · 실패를 앱에 주지 않는다 · 서버에 남았으면 다시 붙을 때 지운다', async () => {
  const r = await up(); live.push(r)
  const h = await enter(r, 'r1', { mode: 'talk', pub: 'r1' })
  await enter(r, 'r2', { pub: 'r1' })
  const errs: unknown[] = []
  h.on('error', (e) => errs.push(e))
  let left = 0
  h.on('left', () => { left++ })
  const done = await Promise.race([h.leave().then(() => 'left'), tick(20).then(() => 'pending')])
  assert.deepEqual([done, h.state, r.c.rooms.has('r1'), r.c.speakingRoom, left], ['left', 'closed', false, null, 1])
  await answer(r.ws, Op.ROOM_LEAVE, DOWN, false)
  assert.deepEqual([errs, r.ws.requests(Op.ROOM_LEAVE).length], [[], 1], '실패를 알리지 않는다 · 재전송 없음')
  const ws = await resume(r, { snapshot: rooms('r1', 'r2'), pub_rooms: ['r1'] })
  assert.deepEqual(ws.requests(Op.ROOM_LEAVE).map((f) => (f.body as { room_id: string }).room_id), ['r1'], '남은 방을 지운다')
  assert.deepEqual(picks(ws), [], '들어가 있지 않은 방은 견주지 않는다')
})

test('연:RULE-ROOM-ON-LEAVE-FAIL — 입장 응답을 기다리는 중에 나간 방도 퇴장 실패를 앱에 주지 않는다', async () => {
  const r = await up(); live.push(r)
  r.c.join('r1').catch(() => undefined); await tick()
  const core = r.core.rooms.get('r1')!
  const errs: unknown[] = []
  core.events.on('error', (e) => errs.push(e))
  const out = core.leave().then(() => 'left', () => 'fail')
  await answer(r.ws, Op.ROOM_JOIN, joinBody(r, 'r1'))
  await answer(r.ws, Op.ROOM_LEAVE, DOWN, false)
  assert.deepEqual([await out, core.state, errs], ['left', 'closed', []])
})

// ══ 받을 레이어 ═══════════════════════════════════════════════════════════════

test('SDK:RULE-API-SET-FAIL — setLayer 가 실패하면 준 칸만 부르기 전 값으로 · 그 뒤에 앱이 또 정한 칸은 그대로 · 다음에 낼 때 되돌린 값이 간다', async () => {
  const r = await up(); live.push(r)
  await enter(r, 'r1')
  const sub = r.core.rooms.get('r1')!.trk.sub
  const sent = (): Record<string, unknown>[] => r.ws.requests(Op.SUBSCRIBE_LAYER).map((f) => (f.body as { targets: Record<string, unknown>[] }).targets[0]!)
  const ok = sub.setLayer('t', { priority: 9 }); await tick(); await answer(r.ws, Op.SUBSCRIBE_LAYER, {}); await ok
  const a = sub.setLayer('t', { paused: true, priority: 10 }).then(() => 'ok', (e: { code: number }) => e.code); await tick()
  const b = sub.setLayer('t', { priority: 11 }).then(() => 'ok', () => 'fail'); await tick()
  await answer(r.ws, Op.SUBSCRIBE_LAYER, DOWN, false, 1)
  await answer(r.ws, Op.SUBSCRIBE_LAYER, {}, true, 2)
  assert.deepEqual([await a, await b, sent().length], [5002, 'ok', 3], '실패를 알리고 다시 보내지 않는다')
  sub.follow(['t'], 'test'); await tick()
  assert.deepEqual(sent().at(-1), { track_id: 't', paused: false, priority: 11 }, '멈춤은 되돌고 뒤에 정한 우선순위는 남는다')
})

test('SDK:RULE-API-SET-FAIL — 답을 기다리는 사이 또 정했고 둘 다 실패하면 처음 값으로 돌아간다', async () => {
  const r = await up(); live.push(r)
  await enter(r, 'r1')
  const sub = r.core.rooms.get('r1')!.trk.sub
  const ok = sub.setLayer('t', { priority: 9 }); await tick(); await answer(r.ws, Op.SUBSCRIBE_LAYER, {}); await ok
  const xs = [10, 11].map((priority) => sub.setLayer('t', { priority }).then(() => 'ok', () => 'fail')); await tick()
  for (const i of [1, 2]) await answer(r.ws, Op.SUBSCRIBE_LAYER, DOWN, false, i)   // 운반 창 1 — 뒤의 것은 앞의 답 뒤에 나간다
  assert.deepEqual([await Promise.all(xs), r.ws.requests(Op.SUBSCRIBE_LAYER).length], [['fail', 'fail'], 3], 'stand check — 둘 다 실패했다')
  sub.follow(['t'], 'test'); await tick()
  assert.deepEqual((r.ws.last(Op.SUBSCRIBE_LAYER).body as { targets: unknown[] }).targets, [{ track_id: 't', priority: 9 }])
})

test('SDK:RULE-API-SET-FAIL — SDK 가 스스로 청한 레이어가 실패하면 서버 값을 모름으로 두고 다음 변화나 이어받기에 다시 낸다', async () => {
  const r = await up(); live.push(r)
  await enter(r, 'r1')
  const sub = r.core.rooms.get('r1')!.trk.sub
  const n = (): number => r.ws.requests(Op.SUBSCRIBE_LAYER).length
  const p = sub.adapt('t', { paused: true }).catch(() => undefined); await tick()
  await answer(r.ws, Op.SUBSCRIBE_LAYER, DOWN, false); await p
  await tick(20)
  assert.equal(n(), 1, '스스로 짧게 다시 보내지 않는다')
  sub.follow(['t'], 'test'); await tick()
  assert.deepEqual([n(), (r.ws.last(Op.SUBSCRIBE_LAYER).body as { targets: unknown[] }).targets], [2, [{ track_id: 't', paused: true }]], '바란 값을 한 번 다시 낸다')
})

test('SDK:RULE-API-SET-FAIL — 되돌리기는 칸마다: 없던 칸은 없앤다 · 지운 칸은 살린다 · 그 뒤 바뀐 칸은 두고 준 적 없는 칸은 건드리지 않는다', () => {
  const undo = (was: object, given: object, now = writeCell(was, given)): object => undoCell(now, { was, wrote: writeCell(was, given), given })
  assert.deepEqual(undo({}, { paused: true }), {})
  assert.deepEqual(undo({ spatial: 1, priority: 3 }, { spatial: null }), { spatial: 1, priority: 3 })
  assert.deepEqual(undo({ spatial: 1 }, { spatial: 0, paused: true }, { spatial: 2, paused: true, temporal: 1 }), { spatial: 2, temporal: 1 })
})


// ══ 말하던 방을 잃으면 무전도 끝난다(§9) ═════════════════════════════════════

const lose = async (x: X, how: string): Promise<void> => {
  if (how === 'leave') { void x.room.leave(); await tick(); x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await tick(5); return }
  await note(x.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r1', affiliation: { sub_rooms: ['r2'], pub_room: null }, cause: how }); await tick(5)
}

for (const how of ['kick', 'room_closed', 'leave']) test(`연:PUB.C.any.room_gone — 말하던 방을 잃으면(${how}) 같은 서버에 다른 방이 있어도 무전 마이크가 끝나고 앱이 안다 · 발언 방을 고르고 다시 발행하면 말할 수 있다`, async () => {
  const x = await pubUp()
  const r2 = await enter(x.r, 'r2', { pub: 'r1' })
  const h = await halfMic(x)
  const seen: string[] = []
  h.events.on('ended', (e) => seen.push(e.reason))
  await lose(x, how)
  assert.deepEqual([seen, h.ended, x.r.core.media.hasHalfMic('sfu-a')], [['no_speaking_room'], true, false], '연:RULE-AFF-NO-ROOM — 무전도 회의와 같이 끝난다')
  const go = x.r.c.setSpeakingRoom('r2'); await tick()
  await answerAff(x, ['r2'], 'r2'); await go
  assert.equal(x.r.core.media.hasHalfMic('sfu-a'), false, '발언 방을 골라도 스스로 다시 켜지지 않는다')
  await halfMic({ ...x, room: r2 }, 't-again')
  const add = x.r.ws.requests(Op.PUBLISH_TRACKS).map((f) => f.body as { action: string; room_id: string }).filter((b) => b.action === 'add').at(-1)!
  assert.deepEqual([add.room_id, x.r.core.media.hasHalfMic('sfu-a')], ['r2', true])
})

test('연:RULE-AFF-SWITCH-TRACKS — 같은 서버의 다른 방으로 옮긴 무전 마이크는 옛 방에서 강퇴돼도 산다 · 옮긴 방을 잃으면 끝난다', async () => {
  const x = await pubUp()
  await enter(x.r, 'r2', { pub: 'r1' })
  const h = await halfMic(x)
  const go = x.r.c.setSpeakingRoom('r2'); await tick()
  await answerAff(x, ['r1', 'r2'], 'r2'); await go
  await note(x.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r1', affiliation: { sub_rooms: ['r2'], pub_room: 'r2' }, cause: 'kick' }); await tick(5)
  assert.deepEqual([h.ended, h.roomId], [false, 'r2'], '옛 방을 잃은 것은 이 발행과 상관없다')
  await note(x.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r2', affiliation: { sub_rooms: [], pub_room: null }, cause: 'kick' }); await tick(5)
  assert.equal(h.ended, true)
})
