// author: kodeholic (powered by Claude)
// ★연:RULE-LINK-SDP-1PC-PROC — 방을 나가도 m-line 은 지우지 않고 비운다 · 같은 연결의 다른 방 소리는 이어진다.
// 시험 항목서 `C-sym-RULE-LINK-SDP-1PC-PROC-1`(m-line 제거 0 · BUNDLE 유지) · `C-proc-RULE-ROOM-LEAVE-RES①②`.
// 1pc 은 SDP 가 한 벌이라 방 하나를 나간 재협상이 같은 연결의 다른 방 트랙을 건드리면 그 소리가 끊긴다.
import { test } from '@playwright/test'
import { roomPairFor } from '../fixtures/env.js'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { SAMPLE_GAP_MS, TrackStat } from '../fixtures/delta.js'

const S = new Scope('onepc_leave')

/** 남의 마이크 — 무전 슬롯(`ptt-`)이 아니라 개인 오디오다. */
const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')

test.afterEach(async () => { await S.teardown() })

const bundleOf = (sdp: string | null): string => (sdp ?? '').split('\r\n').find((l) => l.startsWith('a=group:BUNDLE')) ?? ''
const mlineCount = (sdp: string | null): number => (sdp ?? '').split('\r\n').filter((l) => l.startsWith('m=')).length

test('ONEPC-LEAVE-01 방 하나를 나가도 m-line 은 그대로(비움) · BUNDLE 유지 · 다른 방 소리는 이어진다', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-1PC-PROC-1 · C-proc-RULE-ROOM-LEAVE-RES①②' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  const [R1, R2] = await roomPairFor('onepc_leave', 'same')
  await ensureRoom(R1)
  await ensureRoom(R2)
  const a = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  const b = await S.open(ctx, { userId: S.user('U02') })
  const c = await S.open(ctx, { userId: S.user('U03') })
  expect((await a.call<{ pcMode: string | null }>('session')).pcMode, '이 시험은 1pc 것이다').toBe('1pc')
  await a.call('join', R1, 'talk')
  await a.call('join', R2, 'talk')
  await b.call('join', R1, 'talk')
  await c.call('join', R2, 'talk')
  await b.call('enableMic')
  await c.call('enableMic')

  // 사건 전에 두 방 소리가 실제로 흐른다 — 흐르지 않던 것이 「이어진다」로 읽히지 않게
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).filter(peerAudio).length, { message: '두 방의 상대 오디오가 붙는다' }).toBe(2)
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).filter(peerAudio).every((t) => (t.packets ?? 0) > 0), { message: '붙은 것과 흐르는 것은 다르다' }).toBe(true)
  const dumpBefore = await a.call<{ remote: string | null; local: string | null }>('sdpDump')
  const seatsBefore = await a.call<{ mid: string; kind: string; direction: string }[]>('mlines')
  const idsBefore = (await a.call<TrackStat[]>('trackStats')).filter(peerAudio)
  const keep = idsBefore.find((t) => t.roomId === R2)!
  expect(keep, 'R2 의 상대 오디오가 있어야 이어짐을 말할 수 있다').toBeTruthy()

  await a.call('leave', R1)
  await new Promise((r) => setTimeout(r, 1_500))

  const dumpAfter = await a.call<{ remote: string | null; local: string | null }>('sdpDump')
  const seatsAfter = await a.call<{ mid: string; kind: string; direction: string }[]>('mlines')
  // ① m-line 제거 0 — 자리 수 · mid 그대로(비움) · BUNDLE 그대로
  expect(mlineCount(dumpAfter.remote), 'C-sym-RULE-LINK-SDP-1PC-PROC-1 — 방을 나가도 m-line 수는 그대로(제거 0)').toBe(mlineCount(dumpBefore.remote))
  expect(seatsAfter.map((s) => s.mid).sort(), 'C-sym-RULE-LINK-SDP-1PC-PROC-1 — 자리(mid)가 하나도 안 사라진다').toEqual(seatsBefore.map((s) => s.mid).sort())
  expect(bundleOf(dumpAfter.remote), 'C-sym-RULE-LINK-SDP-1PC-PROC-1 — BUNDLE 그룹 유지').toBe(bundleOf(dumpBefore.remote))
  expect(bundleOf(dumpBefore.remote), '판정 불가 — BUNDLE 줄이 없다').not.toBe('')

  // ② 다른 방(R2) 소리는 이어진다 — 같은 트랙(신원 그대로)이 그 창에서 계속 받는다
  const t0 = (await a.call<TrackStat[]>('trackStats')).find((t) => t.id === keep.id)!
  await new Promise((r) => setTimeout(r, SAMPLE_GAP_MS))
  const t1 = (await a.call<TrackStat[]>('trackStats')).find((t) => t.id === keep.id)
  expect(t1, 'C-proc-RULE-ROOM-LEAVE-RES② — 다른 방 트랙의 신원이 그대로다(새로 서지 않았다)').toBeTruthy()
  expect((t1!.packets ?? 0) - (t0.packets ?? 0), 'C-proc-RULE-ROOM-LEAVE-RES② — 다른 방 소리가 계속 흐른다(Δ>0)').toBeGreaterThan(0)
})
