// author: kodeholic (powered by Claude)
// ★영상 타일의 붙이기 · 떼기와 adaptiveStream 이 실제로 내는 요청 — SDK 의 RemoteTrack.attach/detach · 정책 sdk.adaptiveStream.
//   3층의 몫 — 실 브라우저의 IntersectionObserver · ResizeObserver 가 낸 값이 나간 SUBSCRIBE_LAYER 의 paused · spatial · priority 로 바뀌고,
//   멈췄다 돌아온 트랙이 같은 타일에 한 번만 다시 걸려 그림이 실제로 그려진다. 값 만들기 · 묶기는 1층(test/trk.test.ts)이 본다.
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('adaptive_stream')
const ROOM = S.room()
/** 연:SUB.op.SUBSCRIBE_LAYER */
const SUBSCRIBE_LAYER = 0x0303

test.afterEach(async () => { await S.teardown() })

interface In { id: string; kind: string; framesDecoded: number | null }
interface Target { track_id: string; spatial?: number; paused?: boolean; priority?: number }
interface Req { body: { targets?: Target[] } }

/** 그 트랙에 대해 마지막으로 나간 요청의 값(없으면 null) */
const lastAsk = async (p: Participant, id: string): Promise<Target | null> =>
  (await p.call<Req[]>('sent', SUBSCRIBE_LAYER)).flatMap((r) => r.body.targets ?? []).filter((t) => t.track_id === id).at(-1) ?? null
const decoded = async (p: Participant, id: string): Promise<number> =>
  (await p.call<In[]>('trackStats')).find((s) => s.id === id)?.framesDecoded ?? 0

test('ADSTREAM-01 보이는 타일은 priority 200 · 숨긴 타일은 정지와 priority 1 · 돌아오면 같은 타일에 한 번 다시 걸려 그려진다', { annotation: { type: 'spec', description: 'SD-API-REMOTE-TRACK-ATTACH · PL-SDK-ADAPTIVE-STREAM' } }, async ({ browser }) => {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user('P') })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user('S') })
  await sub.call('join', ROOM, 'talk')
  await pub.call('enableMic')
  await pub.call('enableCamera', { simulcast: true })

  const find = async (kind: string): Promise<In | undefined> => (await sub.call<In[]>('trackStats')).find((s) => s.kind === kind && !s.id.startsWith('ptt-'))
  await expect.poll(async () => (await find('video'))?.framesDecoded ?? 0, { timeout: 25_000, message: '판정 불가 — 구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  await expect.poll(async () => (await find('audio'))?.id ?? null, { message: '판정 불가 — 상대 오디오가 붙는다' }).not.toBeNull()
  const id = (await find('video'))!.id

  // 오디오는 앱이 붙이지 못한다 — SDK 가 재생한다
  expect(await sub.call('tryAttach', (await find('audio'))!.id), 'SD-API-REMOTE-TRACK-ATTACH — 오디오 트랙의 attach 는 bug 로 던지고 요소를 건드리지 않는다').toEqual({ thrown: 'bug', src: false })

  // 보이는 타일
  await expect.poll(async () => { const t = await lastAsk(sub, id); return t && [t.paused, t.priority, typeof t.spatial] }, { message: 'PL-SDK-ADAPTIVE-STREAM — 보이는 타일의 요청은 paused:false · priority 200 · 시뮬캐스트라 spatial 도 싣는다' }).toEqual([false, 200, 'number'])

  // 숨긴 타일
  const loads = await sub.call<number>('tileLoads', id)
  await sub.call('tileHidden', id, true)
  await expect.poll(async () => { const t = await lastAsk(sub, id); return t && [t.paused, t.priority] }, { message: 'PL-SDK-ADAPTIVE-STREAM — 숨긴 타일의 요청은 paused:true · priority 1' }).toEqual([true, 1])
  await expect.poll(async () => (await sub.call<{ track: string | null }>('tile', id)).track, { timeout: 15_000, message: '판정 불가 — 서버가 줄을 놓아 타일이 비었다' }).toBeNull()

  // 돌아온 타일
  await sub.call('tileHidden', id, false)
  await expect.poll(async () => { const t = await lastAsk(sub, id); return t && [t.paused, t.priority] }, { message: 'PL-SDK-ADAPTIVE-STREAM — 다시 보인 타일의 요청은 paused:false · priority 200' }).toEqual([false, 200])
  const f0 = await decoded(sub, id)
  await expect.poll(async () => (await decoded(sub, id)) - f0, { timeout: 20_000, message: 'SD-API-REMOTE-TRACK-ATTACH — 돌아온 영상이 다시 디코딩된다' }).toBeGreaterThan(20)
  expect(await sub.call<number>('tileLoads', id) - loads, 'SD-API-REMOTE-TRACK-ATTACH — 돌아온 트랙은 같은 타일에 한 번만 다시 걸린다').toBe(1)
  expect(await sub.call<number>('tileLuma', id), 'SD-API-REMOTE-TRACK-ATTACH — 타일이 실제로 그린다(검은 화면 0)').toBeGreaterThan(40)

  // 떼고 다시 붙인다
  expect(await sub.call('detach', id), 'SD-API-REMOTE-TRACK-ATTACH — detach 는 요소를 비운다').toBe(true)
  await expect.poll(async () => (await lastAsk(sub, id))?.paused, { message: 'SD-API-REMOTE-TRACK-ATTACH — 붙은 타일이 없으면 받기를 멈춘다' }).toBe(true)
  await sub.call('attachAgain', id)
  await expect.poll(async () => (await lastAsk(sub, id))?.paused, { message: 'SD-API-REMOTE-TRACK-ATTACH — 다시 붙이면 받기를 잇는다' }).toBe(false)
  const f1 = await decoded(sub, id)
  await expect.poll(async () => (await decoded(sub, id)) - f1, { timeout: 20_000, message: 'SD-API-REMOTE-TRACK-ATTACH — 다시 붙인 영상이 디코딩된다' }).toBeGreaterThan(20)
})
