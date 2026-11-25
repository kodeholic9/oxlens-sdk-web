// author: kodeholic (powered by Claude)
// ★연:RULE-FLR-PROC-DC-DOWN — DC 만 끊기면 발언권 `trusted:false` 로 표시하고(믿는 채 0) · 미디어는 유지 · ICE 재시작 0 · 다시 열면 `trusted:true`.
// 시험 항목서 `C-proc-RULE-FLR-PROC-DC-DOWN①②③` · `C-sym-RULE-FLR-PROC-DC-DOWN-3`. 발언권은 DC 로만 흐르는데 DC 는 WS · 미디어와 수명이 다르다.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('flr_dc_down')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')

test('FLRDC-01 DC 만 끊기면 trusted:false 로 보이고 · 소리와 ICE 는 그대로 · 다시 열리면 trusted:true', { annotation: { type: 'spec', description: 'C-proc-RULE-FLR-PROC-DC-DOWN①②③ · C-sym-RULE-FLR-PROC-DC-DOWN-3' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  const b = await S.open(ctx, { userId: S.user('U02') })
  await a.call('join', ROOM, 'talk')
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0, { message: '사건 전에 소리가 실제로 흐른다' }).toBeGreaterThan(0)
  await expect.poll(async () => (await a.call<{ trusted: boolean } | null>('ptt', ROOM))?.trusted, { message: '판정 불가 — 사건 전에 DC 가 서 있어야 한다(trusted:true)' }).toBe(true)
  const p0 = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!

  const w = await a.call<{ sawFalse: boolean; final: boolean | null; ufragBefore: string; ufragAfter: string }>('dcCutWatch', ROOM, 4_000)
  expect(w.sawFalse, 'C-sym-RULE-FLR-PROC-DC-DOWN-3 · C-proc-RULE-FLR-PROC-DC-DOWN① — DC 가 끊긴 동안 trusted:false 로 보인다(믿는 채 0)').toBe(true)
  expect(w.ufragAfter, 'C-proc-RULE-FLR-PROC-DC-DOWN② — ICE 재시작 0(서버 자격이 안 바뀐다)').toBe(w.ufragBefore)
  expect(w.final, 'C-proc-RULE-FLR-PROC-DC-DOWN③ — 다시 열기가 성공하면 trusted:true').toBe(true)
  const p1 = (await a.call<TrackStat[]>('trackStats')).find((t) => t.id === p0.id)
  expect(p1, 'C-proc-RULE-FLR-PROC-DC-DOWN② — 미디어 유지(같은 트랙이 그대로)').toBeTruthy()
  expect((p1!.packets ?? 0) - (p0.packets ?? 0), 'C-proc-RULE-FLR-PROC-DC-DOWN② — DC 만 끊겨도 소리는 계속 흐른다(Δ>0)').toBeGreaterThan(0)
})
