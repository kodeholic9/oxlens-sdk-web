// author: kodeholic (powered by Claude)
// ★내가 받기를 멈춘 트랙은 핸들 · 보기 관찰이 남는다(SDK:RULE-TRK-RECV-PAUSE) — 앱이 타일을 숨기면 adaptiveStream 이 paused:true 를 내고 서버가 줄을 놓는다(연:RULE-SUB-FILL).
//   다시 보이면 같은 핸들로 영상이 돌아와야 한다. 3층의 몫 — 실 브라우저의 IntersectionObserver · 실 서버의 줄 놓기 · 다시 주기 · 실 디코더의 재개.
//   핸들 수명 · 보기 srcObject 비움 · 대조군(밀림)은 1층(test/trk.test.ts)이 본다.
import { test, type Browser } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('adaptive_pause')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface In { id: string; kind: string; framesDecoded: number | null }
interface Tile { hidden: boolean; track: string | null; readyState: string | null; videoWidth: number }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const decoded = async (p: Participant, id: string) => (await p.call<In[]>('trackStats')).find((s) => s.id === id)?.framesDecoded ?? 0
/** 2초 창의 디코딩 프레임 차분 — collectStats 캐시를 피한다(QA 가이드 §2) */
const delta = async (p: Participant, id: string) => { const a = await decoded(p, id); await wait(2_000); return (await decoded(p, id)) - a }

async function hideShow(browser: Browser, simulcast: boolean, tag: string): Promise<void> {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user(`P${tag}`) })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user(`S${tag}`) })
  await sub.call('join', ROOM, 'talk')

  await pub.call('enableCamera', { simulcast })
  await expect.poll(async () => (await sub.call<In[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))?.framesDecoded ?? 0, { timeout: 25_000, message: '판정 불가 — 구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  const id = (await sub.call<In[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))!.id
  const t0 = (await sub.call<Tile>('tile', id))!
  expect(t0.track, '판정 불가 — 타일이 받는 트랙을 비춘다').not.toBeNull()

  // ① 타일을 숨긴다 → adaptiveStream 이 받기를 멈춘다(서버가 줄을 놓아 흐름이 멎는다) · 핸들은 끝나지 않는다
  expect(await sub.call<boolean>('tileHidden', id, true)).toBe(true)
  await expect.poll(async () => delta(sub, id), { timeout: 15_000, message: '판정 불가 — 숨긴 타일의 흐름이 멎는다(받기 멈춤이 먹었다)' }).toBe(0)
  const ended = (await sub.call<{ detail: { id: string } }[]>('events', 'remoteEnded')).filter((e) => e.detail.id === id).length
  expect.soft(ended, 'K-sym-RULE-TRK-RECV-PAUSE-1① — 내가 받기를 멈춘 트랙의 핸들은 끝나지 않는다(ended 0)').toBe(0)
  expect.soft((await sub.call<Tile>('tile', id))!.track, 'K-sym-RULE-TRK-RECV-PAUSE-2 — 멈춘 동안 타일의 srcObject 를 비운다').toBeNull()

  // ② 다시 보인다 → 관찰이 살아 있어 멈춤을 푼다 → 같은 핸들로 영상이 돌아온다
  expect(await sub.call<boolean>('tileHidden', id, false)).toBe(true)
  await expect.poll(async () => delta(sub, id), { timeout: 20_000, message: 'K-sym-RULE-TRK-RECV-PAUSE-1② — 다시 보인 타일의 같은 핸들로 영상이 돌아온다(디코딩 재개)' }).toBeGreaterThan(10)
  const t1 = (await sub.call<Tile>('tile', id))!
  expect([t1.readyState, t1.videoWidth > 0], 'K-sym-RULE-TRK-RECV-PAUSE-1② — 타일이 새 줄의 산 트랙을 비춘다').toEqual(['live', true])
}

test('ADAPTPAUSE-01 받는 타일(단일 층)을 숨겼다 다시 보이면 같은 핸들로 영상이 돌아온다(adaptiveStream 받기 멈춤 · 서버가 줄을 놓고 다시 준다)', { annotation: { type: 'spec', description: 'K-sym-RULE-TRK-RECV-PAUSE-1①② · K-sym-RULE-TRK-RECV-PAUSE-2 · 연:RULE-SUB-NO-ASSIGN-NO-SDP · 연:RULE-SUB-FILL' } }, async ({ browser }) => { await hideShow(browser, false, '01') })

test('ADAPTPAUSE-02 받는 타일(시뮬캐스트)을 숨겼다 다시 보이면 같은 핸들로 영상이 돌아온다', { annotation: { type: 'spec', description: 'K-sym-RULE-TRK-RECV-PAUSE-1①② · K-sym-RULE-TRK-RECV-PAUSE-2 · 연:RULE-SUB-NO-ASSIGN-NO-SDP' } }, async ({ browser }) => { await hideShow(browser, true, '02') })
