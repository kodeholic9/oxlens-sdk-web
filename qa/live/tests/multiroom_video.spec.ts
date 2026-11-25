// author: kodeholic (powered by Claude)
// ★연:SUB.op.READY — 같은 서버의 방 둘을 듣는 사람은 방마다 READY 를 보내 두 방 영상이 다 열린다(하나만 보내면 나머지 방 영상이 검다).
// 시험 항목서 `C-sym-R-SUB-READY-SYMPTOMS-2`. 판정은 결과로 한다 — 두 방의 상대 영상이 모두 디코딩되고 프레임이 계속 늘어난다.
import { test } from '@playwright/test'
import { roomPairFor } from '../fixtures/env.js'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('multiroom_video')

test.afterEach(async () => { await S.teardown() })

interface Vid { id: string; roomId: string; kind: string; framesDecoded: number | null; videoWidth?: number }
const videos = async (p: Participant): Promise<Vid[]> => (await p.call<Vid[]>('trackStats')).filter((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))

async function scenario(browser: import('@playwright/test').Browser, pcMode: '1pc' | '2pc'): Promise<void> {
  const ctx = await browser.newContext()
  const [R1, R2] = await roomPairFor(`multivid_${pcMode}`, 'same')
  await ensureRoom(R1)
  await ensureRoom(R2)
  const a = await S.open(ctx, { userId: S.user(`A_${pcMode}`), pcMode })
  const b = await S.open(ctx, { userId: S.user(`B_${pcMode}`) })
  const c = await S.open(ctx, { userId: S.user(`C_${pcMode}`) })
  await a.call('join', R1, 'talk')
  await a.call('join', R2, 'listen')
  await b.call('join', R1, 'talk')
  await c.call('join', R2, 'talk')
  await b.call('enableCamera')
  await c.call('enableCamera')

  await expect.poll(async () => (await videos(a)).filter((v) => (v.videoWidth ?? 0) > 0).map((v) => v.roomId).sort(), {
    message: '★방마다 영상이 디코딩된다 — 하나만 보이면 그 방만 READY 가 간 것이다(나머지 방 검음)', timeout: 25_000,
  }).toEqual([R1, R2].sort())
  // ★방마다 READY 가 갔다 — 그 방의 구독 상태기가 READY 응답(`READY.res`)을 받은 전이가 방마다 있다(하나만 가면 나머지 방은 없다)
  const diag = await a.call<{ transitions: { layer: string; key: string; cause: string }[] }>('diag')
  const readyRes = (room: string): number => diag.transitions.filter((t) => t.layer === 'SUB' && t.key === room && t.cause === 'READY.res').length
  expect([readyRes(R1) > 0, readyRes(R2) > 0], 'C-sym-R-SUB-READY-SYMPTOMS-2 — READY 가 방마다 갔다(응답 전이 방마다 1 이상)').toEqual([true, true])
  const f0 = new Map((await videos(a)).map((v) => [v.roomId, v.framesDecoded ?? 0]))
  await new Promise((r) => setTimeout(r, 2_500))
  const f1 = new Map((await videos(a)).map((v) => [v.roomId, v.framesDecoded ?? 0]))
  for (const room of [R1, R2]) {
    expect((f1.get(room) ?? 0) - (f0.get(room) ?? 0), `C-sym-R-SUB-READY-SYMPTOMS-2 — ${room} 의 영상이 계속 디코딩된다(검음 0)`).toBeGreaterThan(0)
  }
}

test('MULTIVID-2PC 같은 서버의 두 방을 들으면 두 방 영상이 다 보인다(검음 0)', { annotation: { type: 'spec', description: 'C-sym-R-SUB-READY-SYMPTOMS-2' } }, async ({ browser }) => { await scenario(browser, '2pc') })
test('MULTIVID-1PC 같은 서버의 두 방을 들으면 두 방 영상이 다 보인다(검음 0)', { annotation: { type: 'spec', description: 'C-sym-R-SUB-READY-SYMPTOMS-2' } }, async ({ browser }) => { await scenario(browser, '1pc') })

interface Transport { dtlsState: string | null }

async function pcCount(browser: import('@playwright/test').Browser, pcMode: '1pc' | '2pc'): Promise<[number, number, number]> {
  const ctx = await browser.newContext()
  // ★브라우저가 실제로 연 RTCPeerConnection 을 센다 — SDK 의 연결 표(`transports()`)는 버려진 연결이 표에서 빠지면 못 본다
  await ctx.addInitScript(() => {
    const W = window as unknown as { __pcs: RTCPeerConnection[]; RTCPeerConnection: typeof RTCPeerConnection }
    W.__pcs = []
    const O = W.RTCPeerConnection
    W.RTCPeerConnection = class extends O { constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) { super(...args); W.__pcs.push(this) } } as typeof RTCPeerConnection
  })
  const [R1, R2] = await roomPairFor(`pccount_${pcMode}`, 'same')
  await ensureRoom(R1)
  await ensureRoom(R2)
  const a = await S.open(ctx, { userId: S.user(`P_${pcMode}`), pcMode })
  await a.call('join', R1, 'talk')
  await expect.poll(async () => (await a.call<Transport[]>('transports')).length, { message: '전송이 선다' }).toBeGreaterThan(0)
  const livePcs = (): Promise<number> => a.page.evaluate(() => (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.filter((pc) => pc.connectionState !== 'closed' && pc.signalingState !== 'closed').length)
  const one = await livePcs()
  await a.call('join', R2, 'listen')
  await new Promise((r) => setTimeout(r, 2_000))
  const two = await livePcs()
  const diag = await a.call<{ logs: { level?: string; msg?: string; message?: string }[] }>('diag')
  const clash = diag.logs.filter((l) => /collision|충돌|duplicate ice|ufrag/i.test(String(l.msg ?? l.message ?? ''))).length
  return [one, two, clash]
}

test('PCCOUNT-2PC 같은 서버의 방을 더 들어도 연결(전송) 수는 그대로다 · 자격 충돌 로그 0', { annotation: { type: 'spec', description: 'C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-1' } }, async ({ browser }) => {
  const [one, two, clash] = await pcCount(browser, '2pc')
  expect([two, clash], `C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-1 — 같은 서버 방 둘: 전송 수 = 서버 수(방 수 아님 · 첫 방 ${one} → 둘째 방 ${two}) · ICE 자격 충돌 로그 0`).toEqual([one, 0])
})

test('PCCOUNT-1PC 같은 서버의 방을 더 들어도 연결(전송) 수는 그대로다 · 자격 충돌 로그 0', { annotation: { type: 'spec', description: 'C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-1' } }, async ({ browser }) => {
  const [one, two, clash] = await pcCount(browser, '1pc')
  expect([two, clash], `C-sym-R-LINK-SERVER-CONFIG-SYMPTOMS-1 — 같은 서버 방 둘: 전송 수 = 서버 수(방 수 아님 · 첫 방 ${one} → 둘째 방 ${two}) · ICE 자격 충돌 로그 0`).toEqual([one, 0])
})
