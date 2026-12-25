// author: kodeholic (powered by Claude)
// ★짧은 WS 끊김은 미디어를 건드리지 않는다 — 연:SES.op.RESUME(R-SES-RESUME-SYMPTOMS). 소켓만 닫혔다 다시 붙으면 RESUME 하나로 이어지고 재협상 · 재구축은 0 이다.
//   3층의 몫 — 실 PeerConnection 이 그대로 살아 소리가 이어지고 협상(setRemoteDescription)이 한 번도 더 돌지 않는다.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat, stalls, watch } from '../fixtures/delta.js'

const S = new Scope('resume_short')
const ROOM = S.room()
/** 연:SES.op.RESUME · 연:ROOM.op.ROOM_JOIN */
const RESUME = 0x0102
const ROOM_JOIN = 0x0201

test.afterEach(async () => { await S.teardown() })

interface Tr { layer: string; key: string; from: string; to: string; cause: string }

for (const pcMode of ['2pc', '1pc'] as const) {
  test(`RESUME-${pcMode.toUpperCase()} 소켓만 잠깐 끊겼다 이어지면 소리가 멎지 않고 재협상 0 · rebuilding 0`, { annotation: { type: 'spec', description: 'C-sym-R-SES-RESUME-SYMPTOMS-2' } }, async ({ browser }) => {
    const ctx = await browser.newContext()
    await ensureRoom(ROOM)
    const a = await S.open(ctx, { userId: S.user(`A_${pcMode}`), pcMode })
    const b = await S.open(ctx, { userId: S.user(`B_${pcMode}`) })
    await a.call('join', ROOM, 'talk')
    await b.call('join', ROOM, 'talk')
    await a.call('enableMic')
    await b.call('enableMic')
    const heard = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
    await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(heard)?.packets ?? 0, { message: '판정 불가 — 끊기 전에 소리가 흐른다' }).toBeGreaterThan(50)

    const sent = async (op: number): Promise<number> => (await a.call<unknown[]>('sent', op)).length
    const print = async (): Promise<string> => (await a.call<{ fingerprint: string }>('session')).fingerprint
    const [pcs0, resume0, join0, who0] = [await a.call<{ rounds: number; closed: boolean }[]>('rounds'), await sent(RESUME), await sent(ROOM_JOIN), await print()]
    const mark = (await a.call<{ transitions: Tr[] }>('diag')).transitions.length
    expect(pcs0.reduce((n, p) => n + p.rounds, 0), '판정 불가 — 협상 세기가 살아 있다(끊기 전 왕복 1 이상)').toBeGreaterThan(0)

    // 사건 — 소켓만 닫는다. 창 동안 듣던 소리를 훑는다
    const samples = await watch(a, heard, { samples: 24, gapMs: 250, fireAt: 3, during: () => a.call('cutSocket') })
    await expect.poll(() => sent(RESUME), { message: '판정 불가 — 끊긴 소켓이 다시 붙어 RESUME 을 보냈다' }).toBe(resume0 + 1)
    await new Promise((r) => setTimeout(r, 1_500))

    expect([await print(), await sent(ROOM_JOIN)], '판정 불가 — 같은 세션으로 이어졌다(세션 지문 그대로 · 방에 다시 들지 않았다)').toEqual([who0, join0])
    expect(await a.call('rounds'), 'C-sym-R-SES-RESUME-SYMPTOMS-2 — 재협상 0(연결마다 협상 왕복 수가 그대로 · 새 연결 0 · 닫힌 연결 0)').toEqual(pcs0)
    const after = (await a.call<{ transitions: Tr[] }>('diag')).transitions.slice(mark)
    expect(after.length, '판정 불가 — 끊김과 이어짐이 전이로 남는다').toBeGreaterThan(0)
    expect(after.filter((t) => t.to === 'rebuilding'), 'C-sym-R-SES-RESUME-SYMPTOMS-2 — rebuilding 0').toEqual([])
    expect(stalls(samples), 'C-sym-R-SES-RESUME-SYMPTOMS-2 — 끊긴 동안에도 듣던 소리가 이어진다(미디어 생존)').toEqual([])
  })
}
