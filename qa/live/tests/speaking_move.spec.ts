// author: kodeholic (powered by Claude)
// ★켜 둔 전이중 마이크는 발언 방을 따라간다 — 연:RULE-AFF-SWITCH-TRACKS 같은 서버 행 · 연:RULE-PUB-REVOKED 4.
//   3층의 몫 — 진짜 서버는 옮길 때 옛 방의 빠짐(TRACK_EVENT{remove})을 나에게도 응답보다 먼저 보낸다. 그것을 권한 회수로 읽으면 마이크가 꺼진다:
//   가짜 서버는 그 통지를 빼먹기 쉽다. 새 방의 상대가 정말 듣는 것까지 본다.
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { roomPairFor } from '../fixtures/env.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('speaking_move')
/** 연:PUB.op.PUBLISH_TRACKS */
const PUBLISH_TRACKS = 0x0301
const GAP = 2_500
/** 가짜 마이크의 삑 소리는 이 값을 크게 넘고, 안 오는 트랙은 0 이다 */
const LOUD = 1e-4

test.afterEach(async () => { await S.teardown() })

interface Stat extends TrackStat { userId: string | null }

/** 그 사람 소리가 지금 오나 — 트랙마다 소리 에너지가 는 양의 가장 큰 것 */
async function hears(p: Participant, from: string): Promise<boolean> {
  const read = async (): Promise<Map<string, number>> => new Map((await p.call<Stat[]>('trackStats')).filter((t) => t.userId === from).map((t) => [t.id, t.energy ?? 0]))
  const was = await read()
  await new Promise((r) => setTimeout(r, GAP))
  return Math.max(0, ...[...await read()].map(([id, e]) => e - (was.get(id) ?? 0))) > LOUD
}

for (const topology of ['same', 'different'] as const) {
  test(`SPEAKING-MOVE-${topology.toUpperCase()} 발언 방을 옮기거나 · 뺐다 다시 고르거나 · 말하던 채 다른 방에 말하러 들어가도 켜 둔 마이크가 새 방에서 들린다`, { annotation: { type: 'spec', description: 'SD-API-CLIENT-SET-SPEAKING-ROOM①③' } }, async ({ browser }) => {
    test.setTimeout(150_000)
    const [r1, r2] = await roomPairFor(`speaking_move_${topology}`, topology)
    for (const r of [r1, r2]) await ensureRoom(r)
    const a = await S.open(await browser.newContext(), { userId: S.user(`${topology}_A`) })
    const x = await S.open(await browser.newContext(), { userId: S.user(`${topology}_X`) })
    const y = await S.open(await browser.newContext(), { userId: S.user(`${topology}_Y`) })
    await a.call('join', r1, 'talk')
    await x.call('join', r1, 'talk'); await y.call('join', r2, 'talk')
    await a.call('enableMic')
    await expect.poll(() => hears(x, a.userId), { message: '판정 불가 — 방 1 이 나를 듣는다', timeout: 30_000 }).toBe(true)
    const adds = (await a.call<unknown[]>('sent', PUBLISH_TRACKS)).length
    const live = async (): Promise<string[]> => (await a.call<{ readyState: string }[]>('localCapture')).map((t) => t.readyState)

    await a.call('join', r2, 'talk')
    await expect.poll(() => hears(y, a.userId), { message: '말하던 채 방 2 에 말하러 들어가면 방 2 가 듣는다', timeout: 30_000 }).toBe(true)
    expect([await hears(x, a.userId), await live(), await a.call('speakingRoom')], '방 1 로는 더 안 나간다 · 마이크는 산 채').toEqual([false, ['live'], r2])

    await a.call('setSpeakingRoom', r1)
    await expect.poll(() => hears(x, a.userId), { message: '방 1 로 옮기면 방 1 이 듣는다', timeout: 30_000 }).toBe(true)
    expect([await hears(y, a.userId), await live()]).toEqual([false, ['live']])

    await a.call('setSpeakingRoom', null)
    expect([await hears(x, a.userId), await hears(y, a.userId), await live()], '빼면 어디로도 안 나간다 · 마이크는 산 채').toEqual([false, false, ['live']])
    await a.call('setSpeakingRoom', r2)
    await expect.poll(() => hears(y, a.userId), { message: '다시 고르면 그 방이 듣는다', timeout: 30_000 }).toBe(true)
    if (topology === 'same') expect((await a.call<unknown[]>('sent', PUBLISH_TRACKS)).length, '같은 서버면 재발행 0').toBe(adds)
  })
}
