// author: kodeholic (powered by Claude)
// ★멈춤 · 되돌림 — SDK:RULE-API-SUSPEND(앱이 부르는 것 · 접속과 방은 그대로 두고 내보내고 듣고 보는 것만 멈춘다).
//   3층의 몫 — 진짜 상대가 정말 못 듣고 못 보나 · 진짜 서버가 받는 영상을 정말 안 보내나 · 되돌리면 재협상 없이 돌아오나 · 진짜 WS 가 끊긴 채로도 막히나.
import { test, type Browser, type BrowserContext } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { ROOT, roomPairFor } from '../fixtures/env.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('suspend')
/** 연:SES.op.LEAVE · 연:ROOM.op.ROOM_LEAVE · 연:AFF.op.AFFILIATION · 연:PUB.op.TRACK_SET · 연:SES.op.BIND */
const LEAVE = 0x0104
const ROOM_LEAVE = 0x0202
const AFFILIATION = 0x0401
const TRACK_SET = 0x0304
const BIND = 0x0101
const GAP = 2_500

test.afterEach(async () => { await S.teardown() })

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
interface Out { id: string; packetsSent: number | null }
interface Enc { id: string; framesSent: number | null }
interface Heard { id: string; roomId: string; muted: boolean; paused: boolean }
interface Stat extends TrackStat { userId: string | null }

/** 그 사람 것으로 지금 받는 양 — 음성은 소리 에너지, 영상은 디코딩한 프레임(끝난 옛 트랙도 목록에 남으므로 트랙마다 견줘 가장 큰 것) */
async function gets(p: Participant, from: string): Promise<{ sound: number; frames: number }> {
  const read = async (): Promise<Map<string, Stat>> => new Map((await p.call<Stat[]>('trackStats')).filter((t) => t.userId === from).map((t) => [t.id, t]))
  const was = await read()
  await wait(GAP)
  let sound = 0
  let frames = 0
  for (const [id, t] of await read()) {
    if (t.kind === 'audio') sound = Math.max(sound, (t.energy ?? 0) - (was.get(id)?.energy ?? 0))
    else frames = Math.max(frames, (t.framesDecoded ?? 0) - (was.get(id)?.framesDecoded ?? 0))
  }
  return { sound, frames }
}
/** 가짜 마이크의 삑 소리는 이 값을 크게 넘고, 막은 트랙의 무음은 0 이다 */
const LOUD = 1e-4
const hears = async (p: Participant, from: string): Promise<boolean> => (await gets(p, from)).sound > LOUD
const sees = async (p: Participant, from: string): Promise<number> => (await gets(p, from)).frames
const sent = async (p: Participant, op: number): Promise<number> => (await p.call<unknown[]>('sent', op)).length
const muteds = async (p: Participant): Promise<{ room: string; muted: boolean }[]> => (await p.call<{ body: { room_id: string; muted?: boolean } }[]>('sent', TRACK_SET)).filter((r) => r.body.muted !== undefined).map((r) => ({ room: r.body.room_id, muted: r.body.muted! }))
/** 그 방의 소리가 스피커로 나가나 — 재생 요소가 끄지 않았고 돌고 있나 */
const outs = async (p: Participant, room: string): Promise<boolean[]> => (await p.call<Heard[]>('heardOut')).filter((h) => h.roomId === room).map((h) => !h.muted && !h.paused)

for (const pcMode of ['2pc', '1pc'] as const) {
  test(`SUSPEND-ALL-${pcMode.toUpperCase()} 전체를 멈추면 상대가 나를 못 듣고 못 보고 나도 못 듣고 못 본다 · 되돌리면 재협상 없이 전부 돌아온다`, { annotation: { type: 'spec', description: 'SD-API-CLIENT-SUSPEND①②④⑤ · SD-API-CLIENT-RESTORE①' } }, async ({ browser }) => {
    const room = S.room(`all_${pcMode}`)
    await ensureRoom(room)
    const a = await S.open(await browser.newContext(), { userId: S.user(`all_${pcMode}_A`), pcMode })
    const b = await S.open(await browser.newContext(), { userId: S.user(`all_${pcMode}_B`), pcMode })
    for (const p of [a, b]) { await p.call('join', room, 'talk'); await p.call('enableMic'); await p.call('enableCamera') }
    for (const [p, q] of [[a, b], [b, a]] as const) {
      await expect.poll(() => hears(p, q.userId), { message: '판정 불가 — 멈추기 전에 들린다', timeout: 30_000 }).toBe(true)
      await expect.poll(() => sees(p, q.userId), { message: '판정 불가 — 멈추기 전에 보인다', timeout: 30_000 }).toBeGreaterThan(10)
    }
    const quiet = async (): Promise<unknown> => [await a.call('rounds'), await sent(a, LEAVE), await sent(a, ROOM_LEAVE)]
    const before = await quiet()
    const volume = await a.call('roomAudio', room, {})

    expect(await a.call('suspend')).toBe('ok')
    expect((await a.call<{ enabled: boolean }[]>('localCapture')).filter((t) => t.enabled), 'SD-API-CLIENT-SUSPEND① — 돌아온 때 단말에서 이미 막혔다').toEqual([])
    expect(await outs(a, room), 'SD-API-CLIENT-SUSPEND② — 스피커로 나가는 소리 0').not.toContain(true)
    await wait(1_000)
    const [toB, toA] = await Promise.all([gets(b, a.userId), gets(a, b.userId)])
    expect(toB, 'SD-API-CLIENT-SUSPEND① — 상대에게 소리 0 · 그림 0').toEqual({ sound: 0, frames: 0 })
    expect(toA.frames, 'SD-API-CLIENT-SUSPEND② — 서버가 받는 영상을 보내지 않는다').toBe(0)
    expect((await muteds(a)).map((m) => m.muted), 'SD-API-CLIENT-SUSPEND① — 트랙마다 음소거 알림 하나').toEqual([true, true])
    expect(await a.call('roomAudio', room, {}), 'SD-API-CLIENT-SUSPEND② — 앱이 둔 음량 · 음소거 값 그대로').toEqual(volume)
    const c = await S.open(await browser.newContext(), { userId: S.user(`all_${pcMode}_C`) })
    await c.call('join', room, 'talk')
    await expect.poll(async () => (await a.call<{ userId: string }[]>('participants', room)).map((x) => x.userId), { message: 'SD-API-CLIENT-SUSPEND④ — 멈춘 동안에도 명단이 온다' }).toContain(c.userId)

    expect(await a.call('restore')).toBe('ok')
    await expect.poll(() => hears(b, a.userId), { message: 'SD-API-CLIENT-RESTORE① — 상대가 다시 듣는다' }).toBe(true)
    await expect.poll(() => sees(b, a.userId), { message: 'SD-API-CLIENT-RESTORE① — 상대가 다시 본다' }).toBeGreaterThan(10)
    await expect.poll(() => sees(a, b.userId), { message: 'SD-API-CLIENT-RESTORE① — 나도 다시 본다' }).toBeGreaterThan(10)
    expect(await outs(a, room), 'SD-API-CLIENT-RESTORE① — 나도 다시 듣는다').toContain(true)
    expect(await quiet(), 'SD-API-CLIENT-SUSPEND⑤ — 재협상 0 · 퇴장 0').toEqual(before)
  })
}

test('SUSPEND-PTT 말하던 무전은 곧바로 놓이고 · 멈춘 동안의 누름은 거절되고 · 되돌려도 저절로 말하지 않는다', { annotation: { type: 'spec', description: 'SD-API-CLIENT-SUSPEND③ · SD-API-CLIENT-RESTORE③ · SD-API-ROOM-SUSPEND③' } }, async ({ browser }) => {
  const room = S.room('ptt')
  await ensureRoom(room)
  const a = await S.open(await browser.newContext(), { userId: S.user('ptt_A') })
  const b = await S.open(await browser.newContext(), { userId: S.user('ptt_B') })
  for (const p of [a, b]) await p.call('join', room, 'talk')
  await a.call('pttEnable', room)
  await expect.poll(async () => (await a.call<{ canRequest: boolean } | null>('ptt', room))?.canRequest, { message: '판정 불가 — 누를 수 있다' }).toBe(true)
  await a.call('press', room)
  await expect.poll(() => b.call('speaker', room), { message: '판정 불가 — 상대에게 화자로 보인다' }).toBe(a.userId)

  expect(await a.call('suspend')).toBe('ok')
  await expect.poll(() => b.call('speaker', room), { message: 'SD-API-CLIENT-SUSPEND③ — 발언권을 놓는다', timeout: 3_000 }).toBe(null)
  await a.call('press', room)
  const st = await a.call<{ lastEnd: string; lastError: { name: string } | null; canRequest: boolean }>('pttFull', room)
  expect([st.lastEnd, st.lastError?.name, st.canRequest], 'SD-API-ROOM-SUSPEND③ — 그 자리에서 거절한다').toEqual(['arm_failed', 'STATE_SUSPENDED', false])
  expect(await a.call('restore')).toBe('ok')
  await wait(2_000)
  expect([await b.call('speaker', room), (await a.call<{ phase: string }>('ptt', room)).phase], 'SD-API-CLIENT-RESTORE③ — 저절로 말하지 않는다').toEqual([null, 'no_permission'])
  await a.call('press', room)
  await expect.poll(() => b.call('speaker', room), { message: '다음 누름에 말한다' }).toBe(a.userId)
  await a.call('release', room)
})

for (const topology of ['same', 'different'] as const) {
  test(`SUSPEND-ROOM-${topology.toUpperCase()} 방 하나만 멈추면 다른 방은 그대로다 · 멈춘 방을 발언 방으로 골라도 되돌려야 나간다`, { annotation: { type: 'spec', description: 'SD-API-ROOM-SUSPEND①②⑤ · SD-API-ROOM-RESTORE①②③ · SD-API-ROOM-SUSPENDED①' } }, async ({ browser }) => {
    test.setTimeout(150_000)
    const [r1, r2] = await roomPairFor(`suspend_${topology}`, topology)
    for (const r of [r1, r2]) await ensureRoom(r)
    const a = await S.open(await browser.newContext(), { userId: S.user(`${topology}_A`) })
    const x = await S.open(await browser.newContext(), { userId: S.user(`${topology}_X`) })
    const y = await S.open(await browser.newContext(), { userId: S.user(`${topology}_Y`) })
    await a.call('join', r1, 'talk'); await a.call('join', r2, 'listen')
    await x.call('join', r1, 'talk'); await y.call('join', r2, 'talk')
    for (const p of [a, x, y]) await p.call('enableMic')
    await expect.poll(() => hears(x, a.userId), { message: '판정 불가 — 방 1 이 나를 듣는다', timeout: 30_000 }).toBe(true)
    await expect.poll(async () => [await outs(a, r1), await outs(a, r2)].map((v) => v.includes(true)), { message: '판정 불가 — 두 방이 다 들린다' }).toEqual([true, true])

    expect(await a.call('suspend', r1)).toBe('ok')
    await wait(1_000)
    expect([await hears(x, a.userId), (await outs(a, r1)).includes(true)], '방 1 — 안 나가고 안 들린다').toEqual([false, false])
    expect([await hears(a, y.userId), (await outs(a, r2)).includes(true)], 'SD-API-ROOM-SUSPEND① — 방 2 는 그대로 들린다').toEqual([true, true])
    expect(await a.call('speakingRoom'), 'SD-API-ROOM-SUSPEND② — 발언 방 그대로').toBe(r1)

    await a.call('setSpeakingRoom', r2)
    await expect.poll(() => hears(y, a.userId), { message: 'SD-API-ROOM-SUSPEND⑤ — 안 멈춘 방을 고르면 그 방으로 나간다', timeout: 30_000 }).toBe(true)
    await a.call('setSpeakingRoom', r1)
    expect(await a.call('speakingRoom'), 'SD-API-ROOM-RESTORE① — 멈춘 방도 고를 수 있다').toBe(r1)
    await wait(1_000)
    expect([await hears(x, a.userId), await hears(y, a.userId)], 'SD-API-ROOM-RESTORE① — 고르기만 해서는 어디로도 안 나간다').toEqual([false, false])

    expect(await a.call('suspend')).toBe('ok')
    const aff = await sent(a, AFFILIATION)
    expect([await a.call('restore', r1), await a.call('suspended')], 'SD-API-ROOM-RESTORE② — 전체가 멈춘 동안에도 된다').toEqual(['ok', { client: true, rooms: { [r1]: false, [r2]: false } }])
    expect(await hears(x, a.userId), 'SD-API-ROOM-RESTORE② — 소리는 0').toBe(false)
    expect(await a.call('suspend', r2)).toBe('ok')
    expect([await a.call('restore'), await a.call('suspended')], 'SD-API-ROOM-SUSPENDED① — 전체를 되돌려도 따로 멈춘 방은 멈춘 채다').toEqual(['ok', { client: false, rooms: { [r1]: false, [r2]: true } }])
    await expect.poll(() => hears(x, a.userId), { message: 'SD-API-ROOM-RESTORE① — 되돌리면 그 방으로 나간다' }).toBe(true)
    expect([(await outs(a, r1)).includes(true), (await outs(a, r2)).includes(true)]).toEqual([true, false])
    expect([await sent(a, AFFILIATION), await a.call('speakingRoom')], 'SD-API-ROOM-RESTORE③ — 발언 방을 건드리지 않는다').toEqual([aff, r1])
  })
}

/** 새 WS 를 막을 수 있는 컨텍스트(닫힌 포트로 돌린다) */
async function deniable(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext()
  await ctx.addInitScript(() => {
    const W = window as unknown as { __denyWs: boolean; WebSocket: typeof WebSocket }
    W.__denyWs = false
    const Ws = W.WebSocket
    W.WebSocket = class extends Ws { constructor(u: string | URL, p?: string | string[]) { if (W.__denyWs) super('ws://127.0.0.1:9/'); else super(u, p) } } as typeof WebSocket
  })
  return ctx
}
const deny = (p: Participant, on: boolean): Promise<void> => p.page.evaluate((v) => { (window as unknown as { __denyWs: boolean }).__denyWs = v }, on)

test('SUSPEND-WS 접속만 끊긴 동안에는 소리가 계속 오간다 · 그 채로 멈추면 다시 붙기 전에 이미 안 나가고 · 다시 붙으면 음소거를 한 번 알린다', { annotation: { type: 'spec', description: 'K-sym-RULE-API-SUSPEND-2 · SD-API-CLIENT-SUSPEND⑥ · SD-API-CLIENT-RESTORE④' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const room = S.room('ws')
  await ensureRoom(room)
  const a = await S.open(await deniable(browser), { userId: S.user('ws_A') })
  const b = await S.open(await browser.newContext(), { userId: S.user('ws_B') })
  for (const p of [a, b]) { await p.call('join', room, 'talk'); await p.call('enableMic') }
  await expect.poll(() => hears(b, a.userId), { message: '판정 불가 — 끊기 전에 들린다', timeout: 30_000 }).toBe(true)

  await deny(a, true)
  await a.call('cutSocket')
  await wait(1_000)
  const cut = async (): Promise<boolean> => (await a.call<{ recovering: boolean }>('session')).recovering
  expect(await cut(), '판정 불가 — 끊겨 있다').toBe(true)
  expect(await Promise.all([hears(b, a.userId), hears(a, b.userId)]), 'K-sym-RULE-API-SUSPEND-2 대조군 — 끊긴 동안에도 양쪽이 들린다').toEqual([true, true])

  expect(await a.call('suspend'), 'SD-API-CLIENT-SUSPEND⑥ — 끊긴 채로도 곧바로 된다').toBe('ok')
  await wait(1_000)
  expect(await hears(b, a.userId), 'K-sym-RULE-API-SUSPEND-2 — 다시 붙기 전에 이미 안 나간다').toBe(false)
  expect([await cut(), (await outs(a, room)).includes(true), await muteds(a)]).toEqual([true, false, []])

  await deny(a, false)
  await expect.poll(() => muteds(a), { message: 'SD-API-CLIENT-SUSPEND⑥ — 붙은 뒤 음소거를 알린다', timeout: 40_000 }).toEqual([{ room, muted: true }])
  expect(await hears(b, a.userId), '붙은 뒤에도 멈춘 채다').toBe(false)

  await deny(a, true)
  await a.call('cutSocket')
  await wait(1_000)
  const back = a.call('restore')
  await wait(1_000)
  expect([await cut(), (await outs(a, room)).includes(true)], 'SD-API-CLIENT-RESTORE④ — 끊긴 채로 나는 이미 듣는다').toEqual([true, true])
  await deny(a, false)
  expect(await back, 'SD-API-CLIENT-RESTORE④ — 답은 다시 붙은 뒤에 온다').toBe('ok')
  await expect.poll(() => hears(b, a.userId), { message: '상대가 다시 듣는다' }).toBe(true)
})

test('SUSPEND-REJOIN 세션이 폐기돼 SDK 가 방에 다시 들어가도 멈춘 채다 · 앱이 나갔다 들어오면 풀린다', { annotation: { type: 'spec', description: 'SD-API-ROOM-SUSPENDED②③' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const room = S.room('rejoin')
  await ensureRoom(room)
  const a = await S.open(await browser.newContext(), { userId: S.user('rejoin_A') })
  const b = await S.open(await browser.newContext(), { userId: S.user('rejoin_B') })
  for (const p of [a, b]) { await p.call('join', room, 'talk'); await p.call('enableMic') }
  await expect.poll(() => hears(b, a.userId), { message: '판정 불가 — 들린다', timeout: 30_000 }).toBe(true)
  expect(await a.call('suspend', room)).toBe('ok')
  const [binds, told] = [await sent(a, BIND), (await muteds(a)).length]
  expect((await fetch(`${ROOT}/admin/users/${a.userId}/cut`, { method: 'POST' })).status, '판정 불가 — 운영자가 세션을 폐기했다').toBe(200)
  await expect.poll(() => sent(a, BIND), { timeout: 20_000 }).toBeGreaterThan(binds)
  await expect.poll(async () => (await muteds(a)).slice(told), { message: 'SD-API-ROOM-SUSPENDED③ — 다시 올린 트랙을 음소거로 알린다(하나)', timeout: 40_000 }).toEqual([{ room, muted: true }])
  await wait(2_000)
  expect([await a.call('suspended'), await hears(b, a.userId), (await outs(a, room)).includes(true)], 'SD-API-ROOM-SUSPENDED③ — 멈춘 채 · 안 나가고 안 들린다').toEqual([{ client: false, rooms: { [room]: true } }, false, false])

  await a.call('leave', room)
  await a.call('join', room, 'talk')
  expect(await a.call('suspended'), 'SD-API-ROOM-SUSPENDED② — 앱이 나갔다 들어온 방은 멈춤이 없다').toEqual({ client: false, rooms: { [room]: false } })
  await a.call('enableMic')
  await expect.poll(() => hears(b, a.userId), { message: '다시 켜면 들린다', timeout: 30_000 }).toBe(true)
})
