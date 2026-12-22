// author: kodeholic (powered by Claude)
// SDK:IMPL-CHAT-API · SDK:IMPL-CHAT-CATCHUP — 채팅(client.chat) 1층. 전송(msgId · 재시도 · 끝내 실패) · 꺼진 배포(3014) · 따라잡기 기준(K-sym-IMPL-CHAT-CATCHUP-*)을 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · 진짜 클라이언트(test/_rig).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { encodeFrame } from '../src/internal/ses/signaling.js'
import { up, enter, note, mem, vers, FAIL, BIND_OK, type Rig } from './_rig.js'
import { live } from './_pub.js'
import { Op, type ChatMessage } from '../src/internal/wire/ws.js'
import { OxLensError } from '../src/index.js'
import { sha256Hex } from '../src/platform/sha256.js'

/** 단언이 깨져도 클라이언트를 닫는다(test/_pub 의 afterEach) */
async function rig(): Promise<Rig> { const r = await up(); live.push(r); return r }

const msg = (space: string, id: string, t: number, user = 'u2'): ChatMessage => ({ space_id: space, msg_id: `${user}/${id}`, user_id: user, t, content: id })

/** 같은 세션으로 이어받는다 — 끊긴 뒤 새 소켓 · BIND · RESUME 성공 */
async function resume(r: Rig): Promise<void> {
  const old = r.ws
  old.close()
  for (let i = 0; i < 400 && FakeWS.made.at(-1) === old; i++) await tick(10)
  const ws = FakeWS.made.at(-1)!
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick()
  ws.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: vers(1) } }, publications: [], mline_tables: [] })
  await tick()
  r.ws = ws
}

async function until(f: () => boolean): Promise<void> { for (let i = 0; i < 50 && !f(); i++) await tick(1) }

/** msgId 꼴 — SHA-256('u1') 앞 4 byte · unix ms 6 byte · 난수 8 byte = 소문자 hex 36 자(연:RULE-CHAT-MSG-ID) */
const HEX36 = /^[0-9a-f]{36}$/

// ══ 전송 — msgId · 재시도 · 끝내 실패(SDK:IMPL-CHAT-API) ═══════════════════════════════════════════

test('SDK:IMPL-CHAT-API send — msgId 가 없으면 SDK 가 hex 36 자(사용자 해시 · 시각 · 난수)로 짓는다 · 보낼 때마다 다르다 · 방 입장 없이 · resolve 는 서버가 매긴 t 를 담은 메시지', async () => {
  const r = await rig()
  const p = r.c.chat.send('c1', '들리나')
  await tick()
  const b = r.ws.last(Op.MESSAGE).body as { space_id: string; msg_id: string; content: string }
  assert.match(b.msg_id, HEX36, 'SDK:IMPL-CHAT-API — msgId = 소문자 hex 36 자')
  assert.equal(b.msg_id.slice(0, 8), sha256Hex('u1').slice(0, 8), 'SDK:IMPL-CHAT-API — 앞 8 자 = SHA-256(userId) 앞 4 byte')
  const ms = parseInt(b.msg_id.slice(8, 20), 16)
  assert.ok(Math.abs(ms - Date.now()) < 60_000, 'SDK:IMPL-CHAT-API — 가운데 12 자 = 지은 시각(unix ms)')
  assert.deepEqual([b.space_id, b.content], ['c1', '들리나'])
  r.ws.reply(Op.MESSAGE, { t: 1700 })
  assert.deepEqual(await p, { spaceId: 'c1', msgId: b.msg_id, userId: 'u1', t: 1700, content: '들리나' }, 'SDK:IMPL-CHAT-API — resolve 값은 t 를 담은 메시지')
  const q = r.c.chat.send('c1', '또')
  await tick()
  const b2 = r.ws.last(Op.MESSAGE).body as { msg_id: string }
  assert.notEqual(b2.msg_id, b.msg_id, 'SDK:IMPL-CHAT-API — 보낼 때마다 새 msgId')
  r.ws.reply(Op.MESSAGE, { t: 1701 }); await q
  const z = r.c.chat.send('c1', '다시', { msgId: 'u1/given' })
  await tick()
  assert.equal((r.ws.last(Op.MESSAGE).body as { msg_id: string }).msg_id, 'u1/given', 'SDK:IMPL-CHAT-API — 앱이 준 msgId 그대로')
  r.ws.reply(Op.MESSAGE, { t: 1702 }); await z
  assert.equal(r.ws.requests(Op.ROOM_JOIN).length, 0, '방 입장 없이 쓴다')
})

test('SDK:IMPL-CHAT-API send — 영구 아닌 실패는 사다리 칸(300 · 1200 · 2700ms)으로 같은 msgId 를 다시 보낸다 · 다 한 뒤엔 details.msgId 를 실어 reject', async () => {
  const r = await rig()
  const flush = async (): Promise<void> => { for (let k = 0; k < 8; k++) await new Promise<void>((res) => setImmediate(res)) }
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const p = r.c.chat.send('c1', 'x').then(() => null, (e: unknown) => e)
    await flush()
    const id = (r.ws.last(Op.MESSAGE).body as { msg_id: string }).msg_id
    for (const want of [300, 1200, 2700]) {
      const n = r.ws.requests(Op.MESSAGE).length
      r.ws.reply(Op.MESSAGE, FAIL(5003, 'INTERNAL_ERROR'), false)
      await flush()
      mock.timers.tick(want - 1); await flush()
      assert.equal(r.ws.requests(Op.MESSAGE).length, n, `SDK:IMPL-CHAT-API — 재시도는 ${want}ms 전에 안 나간다`)
      mock.timers.tick(1); await flush()
      assert.equal(r.ws.requests(Op.MESSAGE).length, n + 1, `SDK:IMPL-CHAT-API — 재시도는 ${want}ms 에 나간다`)
    }
    assert.deepEqual(new Set(r.ws.requests(Op.MESSAGE).map((f) => (f.body as { msg_id: string }).msg_id)), new Set([id]), 'SDK:IMPL-CHAT-API — 다시 보낼 때 같은 msgId')
    r.ws.reply(Op.MESSAGE, FAIL(5003, 'INTERNAL_ERROR'), false)
    await flush()
    const e = await p
    assert.ok(e instanceof OxLensError && e.code === 5003 && e.details?.['msgId'] === id, 'SDK:IMPL-CHAT-API — 끝내 실패하면 details.msgId 를 실어 reject')
    assert.equal(r.ws.requests(Op.MESSAGE).length, 4, '처음 + 재시도 3')
  } finally { mock.timers.reset() }
})

test('SDK:IMPL-CHAT-API send — 재시도 뒤 성공이면 처음 msgId 로 resolve · permanent(3015) · 1xxx 는 다시 안 보내고 details.msgId 를 실어 reject', async () => {
  const r = await rig()
  const p = r.c.chat.send('c1', 'x')
  await tick()
  const id = (r.ws.last(Op.MESSAGE).body as { msg_id: string }).msg_id
  r.ws.reply(Op.MESSAGE, FAIL(5003, 'INTERNAL_ERROR'), false)
  await tick(320)
  assert.equal(r.ws.requests(Op.MESSAGE).length, 2)
  r.ws.reply(Op.MESSAGE, { t: 9 })
  assert.deepEqual([(await p).msgId, (await p).t], [id, 9], 'SDK:IMPL-CHAT-API — 같은 msgId 로 다시 보내 성공')
  for (const [code, name] of [[3015, 'MSG_ID_CONFLICT'], [1002, 'INVALID_PAYLOAD']] as const) {
    const n = r.ws.requests(Op.MESSAGE).length
    const q = r.c.chat.send('c1', 'y', { msgId: 'u1/fixed' }).then(() => null, (e: unknown) => e)
    await tick()
    r.ws.reply(Op.MESSAGE, { code, name, permanent: code === 3015 }, false)
    await tick(400)
    const e = await q
    assert.ok(e instanceof OxLensError && e.code === code && e.details?.['msgId'] === 'u1/fixed', `SDK:IMPL-CHAT-API — ${code} → details.msgId 를 실어 reject`)
    assert.equal(r.ws.requests(Op.MESSAGE).length, n + 1, `SDK:IMPL-CHAT-API — ${code} 는 다시 안 보낸다`)
  }
})

// ══ 꺼진 배포(연:RULE-CHAT-DISABLED) ═══════════════════════════════════════════════════════════

test('SDK:IMPL-CHAT-API enabled — 처음엔 true · 채팅 op 가 3014 로 오면 false · 그 뒤 채팅 API 는 보내지 않고 같은 오류로 reject · 다시 붙어도 따라잡기 0', async () => {
  const r = await rig()
  await enter(r, 'r1')
  assert.equal(r.c.chat.enabled, true, '처음엔 true')
  FakeWS.auto.delete(Op.SPACE_LIST)
  try {
    const p = r.c.chat.spaces().then(() => null, (e: unknown) => e)
    await tick()
    r.ws.reply(Op.SPACE_LIST, { code: 3014, name: 'CHAT_DISABLED', permanent: true }, false)
    const e = await p
    assert.ok(e instanceof OxLensError && e.code === 3014, '3014 reject')
    assert.equal(r.ws.requests(Op.SPACE_LIST).length, 1, 'CP-CODE-CHAT-DISABLED② — 3014 는 재시도 0(요청 하나뿐)')
    assert.equal(r.c.chat.enabled, false, 'SDK:IMPL-CHAT-API — 3014 뒤 enabled false')
    const sent = r.ws.sent.length
    const e2 = await r.c.chat.history('c1').then(() => null, (x: unknown) => x)
    const e3 = await r.c.chat.send('c1', 'x', { msgId: 'u1/k' }).then(() => null, (x: unknown) => x)
    assert.ok(e2 === e, 'SDK:IMPL-CHAT-API — 그 뒤 채팅 API 는 같은 오류로 reject')
    assert.ok(e3 instanceof OxLensError && e3.code === 3014 && e3.details?.['msgId'] === 'u1/k', 'send 는 같은 코드에 msgId 를 싣는다')
    assert.equal(r.ws.sent.length, sent, 'SDK:IMPL-CHAT-API — 꺼진 뒤 채팅 op wire 0')
    await resume(r)
    await tick(5)
    assert.deepEqual([r.ws.requests(Op.SPACE_LIST).length, r.ws.requests(Op.SPACE_HISTORY).length], [0, 0], '꺼진 뒤엔 다시 붙어도 따라잡기 0')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

test('SDK:IMPL-CHAT-API view — 응답의 read 로 보관본을 고치고 spaces 1 · 첫 접속은 따라잡기 0(놓친 것은 다시 붙은 뒤만)', async () => {
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'c1', total: 9, read: 2 }] })
  try {
    const r = await rig()
    await tick(5)
    assert.equal(r.ws.requests(Op.SPACE_LIST).length, 0, '첫 BIND 뒤 따라잡기 0')
    await r.c.chat.spaces()
    const sp: number[] = []
    r.c.chat.on('spaces', (l) => { if (l[0]) sp.push(l[0].unread) })
    const v = r.c.chat.view('c1')
    await tick()
    assert.deepEqual(r.ws.last(Op.SPACE_VIEW).body, { space_id: 'c1' })
    r.ws.reply(Op.SPACE_VIEW, { read: 9 })
    await v
    assert.deepEqual([r.c.chat.spaceList.get('c1'), sp], [{ spaceId: 'c1', total: 9, read: 9, unread: 0 }, [0]], 'SDK:IMPL-CHAT-API — view() 가 read 를 고친다 · spaces 1')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

test('SDK:IMPL-CHAT-API 목록 뒤 따라잡기 — 목록이 센 글(t ≤ 목록 last_t)은 다시 세지 않는다 · 목록 뒤 글은 실시간이든 따라잡기든 센다 · 안 읽은 수 = 서버 total − read(20261118s)', async () => {
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'S', total: 5, read: 2, last_t: 300 }] })
  try {
    const r = await rig()
    await r.c.chat.spaces()
    // ① 다시 붙은 뒤 목록 → 따라잡기 — 묶음의 글 셋은 목록이 이미 센 것(TOUR-20 의 꼴: 5/2/3 이 8/2/6 이 되던 결함)
    r.ws.deliver(encodeFrame('request', Op.MESSAGES, 9101, { messages: [msg('S', 'a', 280), msg('S', 'b', 290), msg('S', 'c', 300)] }))
    await tick()
    assert.deepEqual(r.c.chat.spaceList.get('S'), { spaceId: 'S', total: 5, read: 2, unread: 3, lastT: 300 }, '★목록이 센 글을 따라잡기가 또 세지 않는다 — unread = 서버 total − read')
    // ② 목록 뒤 실시간 글 — 센다
    await note(r, Op.MESSAGE, msg('S', 'd', 310))
    assert.deepEqual([r.c.chat.spaceList.get('S')?.total, r.c.chat.spaceList.get('S')?.unread], [6, 4], '목록 뒤 실시간 글은 센다(연:RULE-CHAT-UNREAD)')
    // ③ 목록 뒤 저장됐지만 따라잡기로 늦게 온 글(t 305 < 실시간 310) — 기준은 목록 last_t 라 센다
    r.ws.deliver(encodeFrame('request', Op.MESSAGES, 9102, { messages: [msg('S', 'e', 305)] }))
    await tick()
    assert.deepEqual([r.c.chat.spaceList.get('S')?.total, r.c.chat.spaceList.get('S')?.unread], [7, 5], '★기준은 목록 응답의 last_t — 실시간 글이 올린 lastT(310)가 아니다')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

test('SDK:IMPL-CHAT-API 내가 보낸 것 — 보관본 한 건 늘고 읽은 것으로(unread 0) · 다시 가져오기가 내 글을 또 내지 않는다 · view 의 read 가 로컬 total 보다 커도 unread 는 음수가 아니다', async () => {
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'c1', total: 4, read: 4 }] })
  try {
    const r = await rig()
    await tick(5)
    await r.c.chat.spaces()
    const ev: string[] = []
    r.c.chat.on('messages', (_, ms, src) => { for (const m of ms) ev.push(`${src}:${m.msgId}`) })
    const s = r.c.chat.send('c1', 'mine', { msgId: 'u1/own-1' })
    await tick()
    r.ws.reply(Op.MESSAGE, { t: 105 })
    await s
    assert.deepEqual(r.c.chat.spaceList.get('c1'), { spaceId: 'c1', total: 5, read: 5, unread: 0, lastT: 105 }, '내 글은 안 읽은 수에 안 든다(서버도 보낸 사람 read 를 올린다)')
    const h = r.c.chat.history('c1', { after: 100 })
    await tick()
    r.ws.reply(Op.SPACE_HISTORY, { messages: [msg('c1', 'x', 104), { space_id: 'c1', msg_id: 'u1/own-1', user_id: 'u1', t: 105, content: 'mine' }], more: false })
    await h
    assert.deepEqual(ev, ['history:u2/x'], '내가 보낸 msg_id 는 다시 가져오기가 또 내지 않는다')
    const v = r.c.chat.view('c1')
    await tick()
    r.ws.reply(Op.SPACE_VIEW, { read: 7 })
    await v
    const e = r.c.chat.spaceList.get('c1')
    assert.deepEqual([e?.total, e?.read, e?.unread], [7, 7, 0], 'view 의 read 가 로컬 total 보다 크면 total 을 올린다 — unread 는 음수가 아니다')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

// ══ 따라잡기 받기 · msg_id 거르기(SDK:IMPL-CHAT-CATCHUP) ═══════════════════════════════════════

test('SDK:IMPL-CHAT-API catchup — 앱이 부른다 · spaceId · t 를 넣고 빼면 그대로 실린다 · 다시 붙어도 SDK 는 스스로 부르지 않는다', async () => {
  const r = await rig()
  const a = r.c.chat.catchup({ spaceId: 'S', t: 1700 })
  await tick()
  assert.deepEqual(r.ws.last(Op.CATCHUP).body, { space_id: 'S', t: 1700 }, '연:RULE-CHAT-CATCHUP — 칸 둘 그대로')
  r.ws.reply(Op.CATCHUP, {}); await a
  const b = r.c.chat.catchup()
  await tick()
  assert.deepEqual(r.ws.last(Op.CATCHUP).body, {}, '인자 없음 — 공간 경계 없이 · 미전송 기록만')
  r.ws.reply(Op.CATCHUP, {}); await b
  await enter(r, 'r1')
  await resume(r)
  await tick(5)
  assert.equal(r.ws.requests(Op.CATCHUP).length + r.ws.requests(Op.SPACE_HISTORY).length + r.ws.requests(Op.SPACE_LIST).length, 0, 'SDK:IMPL-CHAT-CATCHUP — 다시 붙은 뒤 SDK 가 스스로 따라잡지 않는다')
})

test('K-sym-IMPL-CHAT-CATCHUP-1 — 공간 둘이 섞인 MESSAGES 묶음 → ACK 먼저 · 공간마다 따로 catchup · (t, msgId) 오름차순 · 이미 낸 msg_id 0', async () => {
  const r = await rig()
  const ev: string[] = []
  r.c.chat.on('messages', (sp, ms, src) => ev.push(`${src}:${sp}:${ms.map((m) => m.msgId).join(',')}`))
  await note(r, Op.MESSAGE, msg('S', 'a', 100))
  const pid = 9001
  r.ws.deliver(encodeFrame('request', Op.MESSAGES, pid, { messages: [msg('S', 'a', 100), msg('S', 'c', 102), msg('S', 'b', 102), msg('T', 'z', 105)] }))
  await tick()
  const acks = r.ws.frames().filter((f) => f.op === Op.MESSAGES && f.pid === pid && f.kind === 'ok')
  assert.equal(acks.length, 1, 'K-sym-IMPL-CHAT-CATCHUP-1 — 묶음 ACK 하나(연:RULE-TRN-NOTIFY-ACK-STEPS)')
  assert.deepEqual(ev, ['live:S:u2/a', 'catchup:S:u2/b,u2/c', 'catchup:T:u2/z'], 'K-sym-IMPL-CHAT-CATCHUP-1 — 공간마다 따로 · (t, msgId) 차례 · 이미 낸 a 는 0')
})

test('K-sym-IMPL-CHAT-CATCHUP-2 — 오래 켠 클라: 실시간 1,200 개 → 집합은 1,000 개 · 버린 것은 가장 오래된 것부터', async () => {
  const r = await rig()
  for (let t = 1; t <= 1200; t++) r.ws.notify(Op.MESSAGE, msg('S', `m${t}`, t))
  await until(() => (r.c.chat.core.seen.get('S')?.size ?? 0) >= 1000 && r.c.chat.core.seen.get('S')!.has('u2/m1200'))
  const set = r.c.chat.core.seen.get('S')!
  assert.deepEqual([set.size, set.has('u2/m200'), set.has('u2/m201'), set.has('u2/m1200')], [1000, false, true, true], 'K-sym-IMPL-CHAT-CATCHUP-2 — 1,000 개 · 가장 오래된 200 을 버림')
})

test('K-sym-IMPL-CHAT-CATCHUP-3 — MESSAGES{live:true} 와 칸 없는 MESSAGES → 앞은 live · 뒤는 catchup · 둘 다 ACK 먼저 1 · 공간마다 나눠 · 묶인 실시간도 실시간처럼 센다(목록이 센 것은 빼고 · 20261118w)', async () => {
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'S', total: 5, read: 2, last_t: 300 }, { space_id: 'T', total: 0, read: 0 }] })
  try {
    const r = await rig()
    await r.c.chat.spaces()
    const ev: string[] = []
    r.c.chat.on('messages', (sp, ms, src) => ev.push(`${src}:${sp}:${ms.map((m) => m.msgId).join(',')}`))
    // ① 혼잡할 때 묶인 실시간 — 300 은 목록이 이미 센 글(목록 응답 전에 저장 · 뒤에 닿음)
    r.ws.deliver(encodeFrame('request', Op.MESSAGES, 9201, { live: true, messages: [msg('S', 'x', 300), msg('S', 'y', 310), msg('T', 'z', 315), msg('S', 'w', 320)] }))
    await tick()
    // ② 따라잡기 묶음 — live 칸 없음
    r.ws.deliver(encodeFrame('request', Op.MESSAGES, 9202, { messages: [msg('S', 'v', 330)] }))
    await tick()
    const acks = (pid: number) => r.ws.frames().filter((f) => f.op === Op.MESSAGES && f.pid === pid && f.kind === 'ok').length
    assert.deepEqual([acks(9201), acks(9202)], [1, 1], 'K-sym-IMPL-CHAT-CATCHUP-3 — 묶음마다 ACK 하나(연:RULE-TRN-NOTIFY-ACK-STEPS)')
    assert.deepEqual(ev, ['live:S:u2/x,u2/y,u2/w', 'live:T:u2/z', 'catchup:S:u2/v'], '★K-sym-IMPL-CHAT-CATCHUP-3 — live:true 묶음은 live · 칸 없는 묶음은 catchup · 공간마다 나눠(연:RULE-CHAT-CATCHUP-BUNDLE)')
    const s = r.c.chat.spaceList.get('S')
    assert.deepEqual([s?.total, s?.read, s?.unread], [8, 2, 6], 'SDK:IMPL-CHAT-API — 묶인 실시간 310 · 320 과 따라잡기 330 은 세고 · 목록이 센 300 은 빼고')
    assert.deepEqual([r.c.chat.spaceList.get('T')?.total, r.c.chat.spaceList.get('T')?.unread], [1, 1], '다른 공간의 묶인 실시간도 센다')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

// ══ 접기 — 고침 · 반응 · 지움(SDK:IMPL-CHAT-FOLD) ═══════════════════════════════════════════════════

const rel = (space: string, id: string, t: number, kind: 'edit' | 'react' | 'delete', ref: string, more: Partial<ChatMessage> = {}, user = 'u2'): ChatMessage =>
  ({ space_id: space, msg_id: `${user}/${id}`, user_id: user, t, content: '', kind, ref, ...more })

test('K-sym-IMPL-CHAT-FOLD-1 — 고침(200) · 고침(300) · 지움(400)을 400 → 200 → 300 차례로 받아도 지워진 글 · 고침 둘만 거꾸로면 t=300 본문', async () => {
  const r = await rig()
  const ups: string[] = []
  r.c.chat.on('updates', (_sp, ms) => ups.push(ms.map((m) => `${m.msgId}:${m.deleted ? 'X' : m.content}`).join(',')))
  await note(r, Op.MESSAGE, msg('S', 'p', 100))
  await note(r, Op.MESSAGE, rel('S', 'd', 400, 'delete', 'u2/p'))
  await note(r, Op.MESSAGE, rel('S', 'e1', 200, 'edit', 'u2/p', { content: 'v200' }))
  await note(r, Op.MESSAGE, rel('S', 'e2', 300, 'edit', 'u2/p', { content: 'v300' }))
  assert.deepEqual(ups, ['u2/p:X', 'u2/p:X', 'u2/p:X'], 'K-sym-IMPL-CHAT-FOLD-1①② — 지움은 끝 · 늦게 온 고침이 되살리지 않는다')
  await note(r, Op.MESSAGE, msg('S', 'q', 110))
  ups.length = 0
  await note(r, Op.MESSAGE, rel('S', 'f2', 300, 'edit', 'u2/q', { content: 'v300' }))
  await note(r, Op.MESSAGE, rel('S', 'f1', 200, 'edit', 'u2/q', { content: 'v200' }))
  assert.deepEqual(ups, ['u2/q:v300', 'u2/q:v300'], 'K-sym-IMPL-CHAT-FOLD-1③ — (t, msgId) 최대 고침')
})

test('K-sym-IMPL-CHAT-FOLD-2 — 원본보다 고침 · 반응이 먼저 와도 원본을 낼 때 붙어 있다 · 관계 메시지는 messages 로 따로 안 나온다 · total 은 글만', async () => {
  const r = await rig()
  const got: { msgId: string; content: string; edited?: boolean; reactions?: Readonly<Record<string, readonly string[]>> }[] = []
  r.c.chat.on('messages', (_sp, ms) => got.push(...ms))
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'S', total: 0, read: 0 }] })
  try { await r.c.chat.spaces() } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
  await note(r, Op.MESSAGE, rel('S', 'e', 200, 'edit', 'u2/p', { content: '고침' }))
  await note(r, Op.MESSAGE, rel('S', 'r1', 210, 'react', 'u2/p', { keys: ['+1'] }, 'u3'))
  await note(r, Op.MESSAGE, rel('S', 'r2', 220, 'react', 'u2/p', { keys: ['+1', 'ok'] }, 'u4'))
  assert.equal(got.length, 0, '관계 메시지는 messages 로 안 나온다')
  await note(r, Op.MESSAGE, msg('S', 'p', 100))
  const p = got.find((m) => m.msgId === 'u2/p')!
  assert.deepEqual([p.content, p.edited, p.reactions], ['고침', true, { '+1': ['u3', 'u4'], ok: ['u4'] }], 'K-sym-IMPL-CHAT-FOLD-2 — 먼저 온 관계가 붙는다')
  assert.equal(r.c.chat.spaceList.get('S')?.total, 1, '연:RULE-CHAT-UNREAD — 글만 센다')
})

test('SDK:IMPL-CHAT-FOLD 모르는 종류 — content 가 있으면 글로 · 없으면 버린다 · 내가 보낸 고침 · 반응 · 지움은 성공 때 updates', async () => {
  const r = await rig()
  const seen: string[] = []
  const ups: string[] = []
  r.c.chat.on('messages', (_sp, ms) => seen.push(...ms.map((m) => `${m.msgId}:${m.kind ?? ''}`)))
  r.c.chat.on('updates', (_sp, ms) => ups.push(...ms.map((m) => `${m.content}|${m.edited ? 'E' : ''}${m.deleted ? 'X' : ''}|${JSON.stringify(m.reactions ?? {})}`)))
  await note(r, Op.MESSAGE, { ...msg('S', 'n1', 100), kind: 'poll' as never, content: '투표: 점심?' })
  await note(r, Op.MESSAGE, { ...msg('S', 'n2', 101), kind: 'typing' as never, content: '' })
  assert.deepEqual(seen, ['u2/n1:poll'], '연:RULE-CHAT-UNKNOWN-KIND')
  const s = r.c.chat.send('S', '원본')
  await tick(); r.ws.reply(Op.MESSAGE, { t: 500 })
  const mine = await s
  const e = r.c.chat.edit('S', mine.msgId, '고친 원본')
  await tick()
  const eb = r.ws.last(Op.MESSAGE).body as { kind: string; ref: string; content: string }
  assert.deepEqual([eb.kind, eb.ref, eb.content], ['edit', mine.msgId, '고친 원본'], 'SDK:IMPL-CHAT-API edit — 늘 원본을 가리킨다')
  r.ws.reply(Op.MESSAGE, { t: 501 }); await e
  const k = r.c.chat.react('S', mine.msgId, ['+1'])
  await tick(); r.ws.reply(Op.MESSAGE, { t: 502 }); await k
  const d = r.c.chat.delete('S', mine.msgId)
  await tick()
  assert.equal((r.ws.last(Op.MESSAGE).body as { kind: string }).kind, 'delete')
  r.ws.reply(Op.MESSAGE, { t: 503 }); await d
  assert.deepEqual(ups, ['고친 원본|E|{}', '고친 원본|E|{"+1":["u1"]}', '|X|{}'], 'SDK:IMPL-CHAT-FOLD — 내 것도 접어 updates')
})

test('SDK:IMPL-CHAT-API send — 요청 몸이 131,072 byte 를 넘으면 보내지 않고 INVALID_PAYLOAD 로 reject(연:RULE-CHAT-CONTENT)', async () => {
  const r = await rig()
  const n = r.ws.requests(Op.MESSAGE).length
  const e = await r.c.chat.send('S', 'x', { ext: { blob: 'a'.repeat(140_000) } }).then(() => null, (x: unknown) => x)
  assert.ok(e instanceof OxLensError && e.code === 1002, 'INVALID_PAYLOAD')
  assert.equal(r.ws.requests(Op.MESSAGE).length, n, '보내지 않는다')
})

test('SDK:IMPL-CHAT-FOLD 상한 — 원본을 모르는 관계 1,200 개가 몰려도 이미 낸 글의 접기 상태는 남는다(상한은 모르는 원본에만)', async () => {
  const r = await rig()
  const ups: string[] = []
  r.c.chat.on('updates', (_sp, ms) => ups.push(...ms.map((m) => `${m.content}|${m.edited ? 'E' : ''}|${JSON.stringify(m.reactions ?? {})}`)))
  await note(r, Op.MESSAGE, msg('S', 'p', 100))
  await note(r, Op.MESSAGE, rel('S', 'e', 110, 'edit', 'u2/p', { content: '고침' }))
  r.ws.deliver(encodeFrame('request', Op.MESSAGES, 9100, { messages: Array.from({ length: 1200 }, (_, i) => rel('S', `x${i}`, 120 + i, 'react', `u2/old${i}`, { keys: ['+1'] })) }))
  await tick()
  await note(r, Op.MESSAGE, rel('S', 'r', 2000, 'react', 'u2/p', { keys: ['ok'] }, 'u3'))
  assert.equal(ups.at(-1), '고침|E|{"ok":["u3"]}', 'SDK:IMPL-CHAT-FOLD — 낸 글의 고침이 밀려나지 않는다')
})

test('SDK:IMPL-CHAT-FOLD history — 쪽의 relations 를 먼저 접어 글에 붙여 낸다 · 돌려준 쪽도 접힌 글', async () => {
  const r = await rig()
  const got: { msgId: string; content: string; deleted?: boolean; edited?: boolean; reactions?: Readonly<Record<string, readonly string[]>> }[] = []
  r.c.chat.on('messages', (_sp, ms) => got.push(...ms))
  const h = r.c.chat.history('S')
  await tick()
  r.ws.reply(Op.SPACE_HISTORY, {
    messages: [msg('S', 'a', 100), msg('S', 'b', 101)],
    relations: [rel('S', 'e', 150, 'edit', 'u2/a', { content: 'a 고침' }), rel('S', 'r', 151, 'react', 'u2/a', { keys: ['+1'] }, 'u3'), rel('S', 'd', 152, 'delete', 'u2/b')],
    more: false,
  })
  const page = await h
  const view = (m: { msgId: string; content: string; deleted?: boolean; edited?: boolean; reactions?: Readonly<Record<string, readonly string[]>> }) => [m.msgId, m.content, !!m.edited, !!m.deleted, m.reactions ?? {}]
  const want = [['u2/a', 'a 고침', true, false, { '+1': ['u3'] }], ['u2/b', '', false, true, {}]]
  assert.deepEqual(got.map(view), want, '연:RULE-CHAT-HISTORY-PAGE — messages{history} 가 접힌 글')
  assert.deepEqual(page.messages.map(view), want, 'history() 가 돌려준 쪽도 접힌 글')
})

// ══ 무전 발언 기록 — 접기 · deadline · 안 읽은 수 · 녹취(SDK:IMPL-CHAT-FOLD · SDK:IMPL-CHAT-API · 연:RULE-CHAT-TALK*) ══════

type Talk = { state: string; room_id: string; start: number; deadline: number; duration_ms?: number; reason?: number; rec?: { path: string; size: number; mime: string; duration_ms: number } }
const talkMsg = (space: string, id: string, t: number, user: string, talk: Talk): ChatMessage => ({ space_id: space, msg_id: id, user_id: user, t, content: '', kind: 'talk', talk } as ChatMessage)
const talkUpd = (space: string, id: string, ref: string, t: number, user: string, talk: Talk): ChatMessage => ({ space_id: space, msg_id: id, user_id: user, t, content: '', kind: 'talk_update', ref, talk } as ChatMessage)
const later = (ms: number): Talk => ({ state: 'talking', room_id: 'S', start: Date.now(), deadline: Date.now() + ms })

test('SDK:IMPL-CHAT-FOLD 발언 기록 — kind talk 는 본문이 비어도 낸다 · talk_update 는 (t, msgId) 가장 큰 것의 전체 상태로 접는다 · 원본보다 먼저 온 갱신도 들고 있다 붙인다', async () => {
  const r = await rig()
  const ev: string[] = []
  const up: string[] = []
  r.c.chat.on('messages', (_, ms) => { for (const m of ms) ev.push(`${m.msgId}:${m.kind}:${m.talk?.state}`) })
  r.c.chat.on('updates', (_, ms) => { for (const m of ms) up.push(`${m.msgId}:${m.talk?.state}:${m.talk?.rec?.path ?? '-'}`) })
  const base = later(60_000)
  await note(r, Op.MESSAGE, talkUpd('S', 'T1:end', 'T1', 20, 'u2', { ...base, state: 'ok', duration_ms: 900 }))
  assert.deepEqual(ev, [], '원본 모르는 갱신은 내지 않고 들고 있다')
  await note(r, Op.MESSAGE, talkMsg('S', 'T1', 10, 'u2', base))
  assert.deepEqual(ev, ['T1:talk:ok'], '★발언 기록은 본문이 비어도 글처럼 낸다 · 먼저 온 끝 갱신이 접혀 있다(연:RULE-CHAT-TALK-UPDATE)')
  await note(r, Op.MESSAGE, talkUpd('S', 'T1:rec', 'T1', 30, 'u2', { ...base, state: 'ok', duration_ms: 900, rec: { path: 'rec/S/S-T1-u2.ogg', size: 9, mime: 'audio/ogg', duration_ms: 900 } }))
  await note(r, Op.MESSAGE, talkUpd('S', 'T1:old', 'T1', 15, 'u2', { ...base }))
  assert.deepEqual(up, ['T1:ok:rec/S/S-T1-u2.ogg', 'T1:ok:rec/S/S-T1-u2.ogg'], '갱신은 늘 전체 상태 · 늦게 닿은 옛 갱신(t 15)은 마지막을 덮지 않는다')
})

test('SDK:IMPL-CHAT-FOLD deadline — 끝 갱신 없이 deadline 이 지나면 lost 로 updates · 낼 때 이미 지났으면 처음부터 lost · 재허가는 새 deadline · 뒤에 끝 갱신이 오면 그것으로', async () => {
  const r = await rig()
  const got: string[] = []
  r.c.chat.on('messages', (_, ms) => { for (const m of ms) got.push(`m:${m.msgId}:${m.talk?.state}`) })
  r.c.chat.on('updates', (_, ms) => { for (const m of ms) got.push(`u:${m.msgId}:${m.talk?.state}`) })
  await note(r, Op.MESSAGE, talkMsg('S', 'A', 10, 'u2', { state: 'talking', room_id: 'S', start: 1, deadline: Date.now() - 1 }))
  assert.deepEqual(got, ['m:A:lost'], '★낼 때 이미 deadline 이 지났으면 처음부터 lost(연:RULE-CHAT-TALK-UPDATE)')
  const b = later(80)
  await note(r, Op.MESSAGE, talkMsg('S', 'B', 20, 'u2', b))
  await note(r, Op.MESSAGE, talkUpd('S', 'B:regrant', 'B', 21, 'u2', { ...b, deadline: Date.now() + 400 }))
  await tick(200)
  assert.deepEqual(got.slice(1), ['m:B:talking', 'u:B:talking'], '재허가는 새 deadline — 옛 deadline 에 lost 가 나지 않는다')
  await tick(400)
  assert.deepEqual(got.slice(3), ['u:B:lost'], 'K-sym-IMPL-CHAT-FOLD-3 — ★새 deadline 까지 끝 갱신이 없으면 lost 로 updates — 미디어 서버가 끝을 못 알린 발언')
  await note(r, Op.MESSAGE, talkUpd('S', 'B:end', 'B', 30, 'u2', { ...b, state: 'cut', reason: 2, duration_ms: 30_000 }))
  assert.deepEqual(got.slice(4), ['u:B:cut'], 'K-sym-IMPL-CHAT-FOLD-3 — 뒤에 끝 갱신이 오면 그것으로(저장된 상태가 정본)')
})

test('SDK:IMPL-CHAT-API 안 읽은 수 — 발언 기록은 total 을 올린다 · 갱신은 안 올린다 · 내 발언 기록은 읽은 것으로(서버도 화자 read 를 올린다)', async () => {
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'S', total: 3, read: 3, last_t: 100 }] })
  try {
    const r = await rig()
    await tick(5)
    await r.c.chat.spaces()
    const b = later(60_000)
    await note(r, Op.MESSAGE, talkMsg('S', 'T2', 110, 'u2', b))
    assert.deepEqual([r.c.chat.spaceList.get('S')?.total, r.c.chat.spaceList.get('S')?.unread], [4, 1], '연:RULE-CHAT-UNREAD — 남의 발언 기록은 안 읽은 수에 든다')
    await note(r, Op.MESSAGE, talkUpd('S', 'T2:end', 'T2', 120, 'u2', { ...b, state: 'ok', duration_ms: 1 }))
    assert.equal(r.c.chat.spaceList.get('S')?.total, 4, '갱신은 total 을 올리지 않는다')
    await note(r, Op.MESSAGE, talkMsg('S', 'T3', 130, 'u1', b))
    assert.deepEqual([r.c.chat.spaceList.get('S')?.total, r.c.chat.spaceList.get('S')?.read, r.c.chat.spaceList.get('S')?.unread], [5, 5, 0], '★내 발언 기록은 읽은 것으로 — 화자 단말은 보내지 않았지만 화자의 read 는 서버가 올린다')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})

test('SDK:IMPL-CHAT-API fetchRec — talk.rec.path 를 서버 주소 뒤에 붙여 토큰은 머리로만 · rec 가 없으면 보내지 않고 FILE_NOT_FOUND · 서버 404 는 FILE_NOT_FOUND', async () => {
  const r = await rig()
  const g = globalThis as unknown as { fetch: unknown }
  const saved = g.fetch
  const calls: { url: string; headers: Record<string, string> }[] = []
  let status = 200
  g.fetch = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers })
    const body = status === 200 ? 'OggS' : JSON.stringify({ code: 3019, name: 'FILE_NOT_FOUND', permanent: true })
    return { status, blob: async () => new Blob([body]), text: async () => body }
  }
  try {
    const msg = { spaceId: 'S', msgId: 'T1', userId: 'u2', t: 1, content: '', kind: 'talk', talk: { state: 'ok', room_id: 'S', start: 1, deadline: 2, rec: { path: 'files/0123456789abcdef0123456789abcdef', size: 4, mime: 'audio/ogg', duration_ms: 1 } } } as const
    const blob = await r.c.chat.fetchRec(msg as never)
    assert.equal(await blob.text(), 'OggS')
    assert.deepEqual([calls[0]!.url, calls[0]!.headers['Authorization']], ['https://hub.example/files/0123456789abcdef0123456789abcdef', 'Bearer tok'], '연:RULE-CHAT-REC-FILE — {base}/ 뒤에 path(files/{id}) · 토큰은 Authorization 머리로 · SDK 는 경로를 해석하지 않는다')
    assert.ok(!calls[0]!.url.includes('tok'), '★토큰을 주소에 싣지 않는다')
    status = 404
    const e = await r.c.chat.fetchRec(msg as never).catch((x: unknown) => x)
    assert.ok(e instanceof OxLensError && e.code === 3019 && e.name === 'FILE_NOT_FOUND', '보관이 지났으면 FILE_NOT_FOUND 로 reject')
    const n = calls.length
    const none = await r.c.chat.fetchRec({ ...msg, talk: { ...msg.talk, rec: undefined } } as never).catch((x: unknown) => x)
    assert.ok(none instanceof OxLensError && none.code === 3019 && calls.length === n, 'rec 가 없으면 보내지 않고 reject')
  } finally { g.fetch = saved }
})

test('CP-CODE-SPACE-NOT-FOUND② — 3012(permanent)는 SDK 가 다시 보내지 않는다', async () => {
  const r = await rig()
  const n = r.ws.requests(Op.MESSAGE).length
  const q = r.c.chat.send('c-x', 'y', { msgId: 'u1/f3012' }).then(() => null, (e: unknown) => e)
  await tick()
  r.ws.reply(Op.MESSAGE, { code: 3012, name: 'SPACE_NOT_FOUND', permanent: true }, false)
  await tick(400)
  const e = await q
  assert.ok(e instanceof OxLensError && e.code === 3012, String(e))
  assert.equal(r.ws.requests(Op.MESSAGE).length, n + 1, 'CP-CODE-SPACE-NOT-FOUND② — 재시도 0(MESSAGE 하나)')
})

test('SDK:IMPL-CHAT-API sendFile — 만들기 · 바이트(상대 주소면 토큰 머리) · 포스터 · 끝 뒤 kind:"file" 메시지 · 실패면 메시지를 보내지 않는다', async () => {
  const r = await rig()
  const g = globalThis as unknown as { fetch: unknown }
  const saved = g.fetch
  const calls: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = []
  let fail = false
  const ID = 'aabbccddeeff00112233445566778899'
  g.fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body })
    const reply = (status: number, j: unknown) => ({ status, text: async () => (j === null ? '' : JSON.stringify(j)), blob: async () => new Blob(['x']) })
    if (url.endsWith('/files') && init.method === 'POST') return fail ? reply(413, { code: 4010, name: 'FILE_TOO_LARGE', permanent: false, details: { limit: 10 } }) : reply(201, { id: ID, upload: { url: `files/${ID}` }, expires_at: 9 })
    if (init.method === 'PUT') return reply(204, null)
    if (url.endsWith('/done')) return reply(200, { id: ID, name: 'cat.png', size: 3, mime: 'image/png', w: 4, h: 2, thumb: true })
    return reply(404, { code: 3019, name: 'FILE_NOT_FOUND', permanent: true })
  }
  try {
    const blob = new Blob(['abc'], { type: 'image/png' })
    const p = r.c.chat.sendFile('S', blob, { name: 'cat.png', poster: new Blob(['p'], { type: 'image/jpeg' }), durationMs: 900 })
    for (let k = 0; k < 20 && r.ws.requests(Op.MESSAGE).length === 0; k++) await tick()
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ['POST https://hub.example/files', `PUT https://hub.example/files/${ID}`, `PUT https://hub.example/files/${ID}/poster`, `POST https://hub.example/files/${ID}/done`], '연:RULE-CHAT-FILE-UPLOAD — 만들기 · 바이트 · 포스터 · 끝 차례')
    assert.ok(calls.every((c) => c.headers['Authorization'] === 'Bearer tok' && !c.url.includes('tok')), '★Bearer 머리로만 — 세션 머리 아님 · 주소에 토큰 없음')
    assert.deepEqual(JSON.parse(String(calls[0]!.body)), { space_id: 'S', name: 'cat.png', size: 3, mime: 'image/png' })
    const b = r.ws.last(Op.MESSAGE).body as { kind: string; content: string; file: unknown }
    assert.deepEqual([b.kind, b.content, b.file], ['file', 'cat.png', { id: ID, name: 'cat.png', size: 3, mime: 'image/png', w: 4, h: 2, duration_ms: 900, thumb: true }], '연:RULE-CHAT-FILE-MSG — kind file · content = 이름 · file = 끝 응답 + 길이')
    r.ws.reply(Op.MESSAGE, { t: 77 })
    const m = await p
    assert.deepEqual([m.kind, m.file?.id, m.t], ['file', ID, 77], 'resolve 값에 첨부')
    const n = r.ws.requests(Op.MESSAGE).length
    fail = true
    const e = await r.c.chat.sendFile('S', blob).catch((x: unknown) => x)
    assert.ok(e instanceof OxLensError && e.code === 4010 && r.ws.requests(Op.MESSAGE).length === n, '연:RULE-CHAT-FILE-MSG — 올리기가 실패하면 메시지를 보내지 않는다 · 그 실패로 reject')
  } finally { g.fetch = saved }
})

test('SDK:IMPL-CHAT-API sendFile — s3 서명 주소면 토큰 없이 그대로 PUT', async () => {
  const r = await rig()
  const g = globalThis as unknown as { fetch: unknown }
  const saved = g.fetch
  const calls: { url: string; method: string; headers: Record<string, string> }[] = []
  const ID = 'aabbccddeeff00112233445566778899'
  g.fetch = async (url: string, init: { method: string; headers: Record<string, string> }) => {
    calls.push({ url, method: init.method, headers: init.headers })
    const reply = (status: number, j: unknown) => ({ status, text: async () => (j === null ? '' : JSON.stringify(j)) })
    if (url.endsWith('/files')) return reply(201, { id: ID, upload: { url: `https://bkt.s3.example/${ID}/original?X-Amz-Signature=s`, headers: { 'If-None-Match': '*' } }, expires_at: 9 })
    if (init.method === 'PUT') return reply(200, null)
    return reply(200, { id: ID, name: 'a', size: 1, mime: 'x', thumb: false })
  }
  try {
    const p = r.c.chat.sendFile('S', new Blob(['a']), { name: 'a' })
    for (let k = 0; k < 20 && r.ws.requests(Op.MESSAGE).length === 0; k++) await tick()
    const put = calls.find((c) => c.method === 'PUT')!
    assert.ok(put.url.startsWith('https://bkt.s3.example/') && put.headers['Authorization'] === undefined && put.headers['If-None-Match'] === '*', '연:RULE-CHAT-FILE-UPLOAD — 서명 주소는 그대로 · 토큰 없이 · 받은 머리를 싣는다')
    r.ws.reply(Op.MESSAGE, { t: 1 }); await p
  } finally { g.fetch = saved }
})

test('SDK:IMPL-CHAT-API sendFile — 같은 msgId 로 다시 부르면 올린 파일로 메시지만 다시 · 파일이 없다는 답이면 잊는다 · 동영상 크기 w · h 는 서버 값이 없을 때만', async () => {
  const r = await rig()
  const g = globalThis as unknown as { fetch: unknown }
  const saved = g.fetch
  let n = 0
  let shape: Record<string, number> = {}
  g.fetch = async (url: string, init: { method: string }) => {
    const reply = (status: number, j: unknown) => ({ status, text: async () => (j === null ? '' : JSON.stringify(j)) })
    if (url.endsWith('/files')) { n++; return reply(201, { id: `id${n}`, upload: { url: `files/id${n}` }, expires_at: 9 }) }
    if (init.method === 'PUT') return reply(204, null)
    return reply(200, { id: `id${n}`, name: 'v.mp4', size: 1, mime: 'video/mp4', ...shape, thumb: false })
  }
  const sent = async (k: number) => { for (let i = 0; i < 30 && r.ws.requests(Op.MESSAGE).length < k; i++) await tick(); return r.ws.last(Op.MESSAGE).body as { msg_id: string; file: { id: string; w?: number; h?: number } } }
  try {
    const blob = new Blob(['v'], { type: 'video/mp4' })
    const a = r.c.chat.sendFile('S', blob, { name: 'v.mp4', msgId: 'm1', w: 1920, h: 1080 }).catch((x: unknown) => x)
    const b1 = await sent(1)
    assert.deepEqual([b1.file.id, b1.file.w, b1.file.h], ['id1', 1920, 1080], '연:CHAT.type.FileRef — 앱이 준 동영상 크기')
    r.ws.reply(Op.MESSAGE, { code: 3012, name: 'SPACE_NOT_FOUND', permanent: true }, false)
    assert.ok(await a instanceof OxLensError)
    const c = r.c.chat.sendFile('S', blob, { name: 'v.mp4', msgId: 'm1', w: 1920, h: 1080 })
    const b2 = await sent(2)
    assert.deepEqual([b2.msg_id, b2.file, n], ['m1', b1.file, 1], '올리기를 다시 하지 않고 같은 file 로 메시지만')
    r.ws.reply(Op.MESSAGE, { t: 5 }); await c
    const d = r.c.chat.sendFile('S', blob, { msgId: 'm2' }).catch((x: unknown) => x)
    await sent(3)
    r.ws.reply(Op.MESSAGE, { code: 3019, name: 'FILE_NOT_FOUND', permanent: true }, false); await d
    shape = { w: 40, h: 20 }
    const e = r.c.chat.sendFile('S', blob, { msgId: 'm2', w: 1, h: 1 })
    const b4 = await sent(4)
    assert.deepEqual([b4.file.id, b4.file.w, b4.file.h, n], ['id3', 40, 20, 3], '파일이 없다는 답 뒤엔 새로 올린다 · 서버가 읽은 크기가 이긴다')
    r.ws.reply(Op.MESSAGE, { t: 6 }); await e
  } finally { g.fetch = saved }
})

test('SDK:IMPL-CHAT-API fetchFile — files/{id}(+ /thumbnail · /preview) · 토큰은 머리로 · file 이 없거나 thumb 없이 variant 면 보내지 않고 FILE_NOT_FOUND', async () => {
  const r = await rig()
  const g = globalThis as unknown as { fetch: unknown }
  const saved = g.fetch
  const urls: string[] = []
  g.fetch = async (url: string) => { urls.push(url); return { status: 200, blob: async () => new Blob(['img']), text: async () => 'img' } }
  try {
    const ID = 'aabbccddeeff00112233445566778899'
    const msg = { spaceId: 'S', msgId: 'M', userId: 'u2', t: 1, content: 'a', kind: 'file', file: { id: ID, name: 'a', size: 3, mime: 'image/png', thumb: true } } as const
    await r.c.chat.fetchFile(msg as never)
    await r.c.chat.fetchFile(msg as never, { variant: 'thumbnail' })
    await r.c.chat.fetchFile(msg as never, { variant: 'preview' })
    assert.deepEqual(urls, [`https://hub.example/files/${ID}`, `https://hub.example/files/${ID}/thumbnail`, `https://hub.example/files/${ID}/preview`], '연:RULE-CHAT-FILE-DOWNLOAD · 연:RULE-CHAT-FILE-THUMB')
    const n = urls.length
    const a = await r.c.chat.fetchFile({ ...msg, file: { ...msg.file, thumb: false } } as never, { variant: 'thumbnail' }).catch((x: unknown) => x)
    const b = await r.c.chat.fetchFile({ ...msg, kind: undefined, file: undefined } as never).catch((x: unknown) => x)
    assert.ok(a instanceof OxLensError && a.code === 3019 && b instanceof OxLensError && b.code === 3019 && urls.length === n, '보내지 않고 FILE_NOT_FOUND')
  } finally { g.fetch = saved }
})

test('SDK:IMPL-CHAT-API 안 읽은 수 — 받은 첨부는 total 을 올리고 앱에 file 을 싣는다 · 지운 첨부엔 file 이 없다', async () => {
  const r = await rig()
  FakeWS.auto.set(Op.SPACE_LIST, { spaces: [{ space_id: 'S', total: 0, read: 0 }] })
  try {
    await r.c.chat.spaces()
    const got: unknown[] = []
    r.c.chat.on('messages', (_s: string, ms: readonly unknown[]) => { got.push(...ms) })
    const file = { id: 'aabbccddeeff00112233445566778899', name: 'a.png', size: 3, mime: 'image/png', thumb: true }
    await note(r, Op.MESSAGE, { space_id: 'S', msg_id: 'F1', user_id: 'u2', t: 100, kind: 'file', content: 'a.png', file })
    assert.deepEqual([r.c.chat.spaceList.get('S')?.total, r.c.chat.spaceList.get('S')?.unread], [1, 1], '연:RULE-CHAT-UNREAD — 첨부는 안 읽은 수에 든다')
    assert.deepEqual((got[0] as { file?: unknown }).file, file, '앱이 받는 첨부에 file')
  } finally { FakeWS.auto.set(Op.SPACE_LIST, { spaces: [] }) }
})
