// author: kodeholic (powered by Claude)
// 말끝 — 손을 떼기 직전까지 낸 소리가 듣는 쪽 끝까지 온다(3GPP TS 22.179 R-6.15.3.2-017 「수신 사용자에게 음성 버스트 끝의 손실 0 ms」).
// ★판정은 듣는 쪽 끝에서 — 보낸 수 · 서버 수 · 받은 수가 같아도 말끝이 잘릴 수 있다(데모 실기 Android Chrome 31 번 중 25 번 · 망 손실 0 · 202611/20261129a §9).
//   잘리면 마지막 패킷이 소리 한가운데라 듣는 쪽 NetEQ 가 그 소리를 늘여 메운다(소리 있는 메움 · 「코맹맹이」) — 다 오면 마지막 패킷이 소리가 끝난 뒤의 무음이라 메움도 무음이다.
// 신호: 앱이 만든 사인파 트랙(ptt.enable({ track })) · 허가 뒤 소리를 켜고 · ★소리를 끄는 같은 걸음에 손을 뗀다(마지막 음절 끝에서 버튼을 놓는 꼴).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { msOf, TrackStat } from '../fixtures/delta.js'

const S = new Scope('ptt_tail_listener')
const ROOM = S.room()
const ROUNDS = 6
const TALK_MS = 1_000
const AFTER_MS = 1_500

test.afterEach(async () => { await S.teardown() })

const phase = (p: Participant): Promise<string> => p.call<{ phase: string }>('ptt', ROOM).then((s) => s.phase)
const slotStat = async (p: Participant): Promise<TrackStat> => {
  const all = await p.call<TrackStat[]>('trackStats')
  const s = all.find((t) => t.id.startsWith('ptt-') && t.kind === 'audio')
  if (!s) throw new Error('듣는 쪽에 무전 슬롯 오디오가 없다')
  return s
}
const voiced = (s: TrackStat): number => (s.concealed ?? 0) - (s.silentConcealed ?? 0)

test('PTT-TAIL-01 손을 뗀 순간까지 낸 소리가 듣는 쪽 끝까지 온다 — 소리 있는 메움 0', { annotation: { type: 'spec', description: 'K-sym-RULE-FLR-TALK-TAIL-1⑤' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const speaker = await S.open(ctx, { userId: S.user('U01') })
  await speaker.call('join', ROOM, 'talk')
  await speaker.call('pttEnableTone', ROOM)
  const listener = await S.open(ctx, { userId: S.user('U02') })
  await listener.call('join', ROOM, 'listen')
  await expect.poll(() => listener.call<TrackStat[]>('trackStats').then((a) => a.some((t) => t.id.startsWith('ptt-'))), { message: '듣는 쪽에 무전 슬롯이 선다' }).toBe(true)

  const rows: { tailMs: number; bodyMs: number; toneMs: number; holdMs: number }[] = []
  for (let i = 0; i < ROUNDS; i++) {
    await speaker.call('press', ROOM)
    await expect.poll(() => phase(speaker), { timeout: 3_000 }).toBe('has_permission')
    await new Promise((r) => setTimeout(r, 400))
    const on = await speaker.call<number>('toneOn')
    await new Promise((r) => setTimeout(r, 300))
    const s0 = await slotStat(listener)
    await new Promise((r) => setTimeout(r, TALK_MS))
    const sBody = await slotStat(listener)
    const off = await speaker.call<{ at: number; resolvedAt: number }>('toneOffRelease', ROOM)
    await expect.poll(() => phase(speaker), { timeout: 5_000 }).toBe('no_permission')
    await new Promise((r) => setTimeout(r, AFTER_MS))
    const s1 = await slotStat(listener)
    rows.push({ tailMs: msOf(voiced(s1) - voiced(sBody)), bodyMs: msOf((sBody.concealed ?? 0) - (s0.concealed ?? 0)), toneMs: off.at - on, holdMs: off.resolvedAt - off.at })
    await new Promise((r) => setTimeout(r, 500))
  }
  test.info().annotations.push({ type: 'measure', description: rows.map((r) => `소리 ${r.toneMs}ms · 소리 동안 메움 ${r.bodyMs}ms · 뗀 뒤 소리 있는 메움 ${r.tailMs}ms · 놓기까지 ${r.holdMs}ms`).join(' / ') })
  expect(rows.map((r) => r.bodyMs).filter((x) => x > 0), '소리 동안의 메움(빈틈) — 이 판의 전제(같은 기계 · 손실 0)').toEqual([])
  expect(rows.map((r) => r.tailMs).filter((x) => x > 0), `★${ROUNDS} 번 중 말끝이 잘려 듣는 쪽이 마지막 소리를 늘여 메운 차례(ms) — 손을 떼는 순간 송출을 끊어 캡처 · 인코더 안의 말끝을 버린 것이다`).toEqual([])
})
