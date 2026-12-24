// author: kodeholic (powered by Claude)
// ptt.keepWarm(ms) 는 다시 부를 때까지 남는다 — 발언이 끝날 때마다 그 값으로 마이크를 반납하고, 다음 누름에 다시 잡는다.
// ★한 번만 먹던 결함(context 202612/20261224e 결함 8)은 다음 발언 끝에 기본 30초로 돌아갔다 — 두 번 말해야 보인다.
import { test, type Page } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('ptt_keep_warm')
const ROOM = S.room()
const KEEP_MS = 1_500
/** 기본값 30초보다 한참 앞 */
const COLD_WAIT_MS = 6_000

test.afterEach(async () => { await S.teardown() })

type Mics = { mics?: MediaStreamTrack[] }
const phase = (p: Participant): Promise<string> => p.call<{ phase: string }>('ptt', ROOM).then((s) => s.phase)

/** 그 뒤로 잡은 마이크 트랙을 모은다 — 장치를 놓았는지는 트랙의 readyState 가 말한다 */
const watchMics = (page: Page): Promise<void> => page.evaluate(() => {
  const w = window as unknown as Mics
  const seen: MediaStreamTrack[] = (w.mics = [])
  const md = navigator.mediaDevices
  const orig = md.getUserMedia.bind(md)
  md.getUserMedia = async (c) => { const s = await orig(c); seen.push(...s.getAudioTracks()); return s }
})
const mics = (page: Page): Promise<string[]> => page.evaluate(() => ((window as unknown as Mics).mics ?? []).map((t) => t.readyState))

test('PTT-KEEP-WARM-01 keepWarm 은 발언마다 남는다 — 두 번 말해도 두 번 다 그 값으로 마이크를 반납한다', { annotation: { type: 'spec', description: 'PL-SDK-MIC-COLD-AFTER-MS' } }, async ({ browser }) => {
  test.setTimeout(60_000)
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const p = await S.open(ctx, { userId: S.user('U01') })
  const other = await S.open(ctx, { userId: S.user('U02') })   // 혼자면 서버가 거절한다(cause 3) — 듣는 사람 하나
  await other.call('join', ROOM, 'listen')
  await watchMics(p.page)
  await p.call('join', ROOM, 'talk')
  await p.call('pttEnable', ROOM)
  await p.call('keepWarm', ROOM, KEEP_MS)
  for (const round of [1, 2]) {
    await p.call('press', ROOM)
    await expect.poll(() => phase(p), { message: `${round}번째 허가` }).toBe('has_permission')
    await new Promise((r) => setTimeout(r, KEEP_MS + 500))
    expect((await mics(p.page)).at(-1), `${round}번째 발언 중에는 마이크를 쥔다`).toBe('live')
    await p.call('release', ROOM)
    await expect.poll(() => phase(p)).toBe('no_permission')
    expect((await mics(p.page)).at(-1), `${round}번째 발언 직후에는 아직 쥐고 있다`).toBe('live')
    await expect.poll(async () => (await mics(p.page)).at(-1), { timeout: COLD_WAIT_MS, message: `★${round}번째 발언 뒤 keepWarm ${KEEP_MS}ms 로 반납한다(기본 30초가 아니다)` }).toBe('ended')
  }
})
