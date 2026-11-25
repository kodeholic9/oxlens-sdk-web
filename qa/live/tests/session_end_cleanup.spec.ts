// author: kodeholic (powered by Claude)
// ★연:RULE-SES-LEAVE-PROC · 연:SES.C.any.drop_final — 서버가 세션을 끝낸 뒤(`LEAVE{2010}`) 브라우저의 PeerConnection 이 하나도 안 남는다(STUN 도 안 나간다).
// 시험 항목서 `C-sym-R-SES-LEAVE-SYMPTOMS-5`(「`2010`/`2009`/`5004` 뒤 PeerConnection 잔존 0 · STUN 송신 0」). 브라우저가 실제로 닫았는지는 PC 의 상태가 말한다 —
// SDK 연결 표는 버려진 PC 가 표에서 빠지면 못 본다.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('session_end')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')

test('SESEND-2010 같은 신원이 다른 데서 들어와 세션이 끝나면(2010) 그 페이지의 PeerConnection 은 하나도 안 남는다', { annotation: { type: 'spec', description: 'C-sym-R-SES-LEAVE-SYMPTOMS-5' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ctx.addInitScript(() => {
    const W = window as unknown as { __pcs: RTCPeerConnection[]; RTCPeerConnection: typeof RTCPeerConnection }
    W.__pcs = []
    const O = W.RTCPeerConnection
    W.RTCPeerConnection = class extends O { constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) { super(...args); W.__pcs.push(this) } } as typeof RTCPeerConnection
  })
  await ensureRoom(ROOM)
  const a1 = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  const b = await S.open(ctx, { userId: S.user('U02') })
  await a1.call('join', ROOM, 'talk')
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  await expect.poll(async () => (await a1.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0, { message: '사건 전에 소리가 실제로 흐른다' }).toBeGreaterThan(0)
  const live = (): Promise<{ total: number; open: number }> => a1.page.evaluate(() => {
    const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs
    return { total: pcs.length, open: pcs.filter((pc) => pc.connectionState !== 'closed' && pc.signalingState !== 'closed').length }
  })
  const before = await live()
  expect(before.open, '판정 불가 — 사건 전에 연결이 서 있어야 한다').toBeGreaterThan(0)

  // 사건 — 같은 신원이 새로 들어온다(옛 세션은 서버가 LEAVE{2010} 로 끝낸다)
  const a2 = await S.open(ctx, { userId: S.user('U01') })
  expect(a2, '새 세션이 붙었다').toBeTruthy()

  // ★「닫혔다」만 세면 부족하다 — SDK 가 연결을 새로 지으며 옛 것을 닫는 복구 길(다시 붙기)도 같은 모양이다. 2010 은 다시 붙지 않으니 「열린 것 0 이면서 연결이 새로 안 생긴」 상태여야 한다
  await expect.poll(async () => { const l = await live(); return l.open === 0 && l.total === before.total }, { message: 'C-sym-R-SES-LEAVE-SYMPTOMS-5 — 2010 뒤 옛 페이지의 PeerConnection 이 하나도 안 남고 새로 짓지도 않는다(닫혔다 = ICE 검사 · STUN 이 더 안 나간다)', timeout: 15_000 }).toBe(true)
  await new Promise((r) => setTimeout(r, 2_500))
  const after = await live()
  expect(after.total, '2010 은 다시 붙지 않는다 — 새 연결이 더 안 생긴다').toBe(before.total)
  expect(after.open, '잔존 0 이 유지된다').toBe(0)
})
