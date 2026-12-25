// author: kodeholic (powered by Claude)
// 자동 재생이 막힌 페이지 — 막힘을 앱에 알리고 startAudio 로 푼다(SDK:IMPL-TRK-RECEIVE). 3층의 몫: 실 브라우저의 자동 재생 정책.
//   ★게이트의 기본 띄움은 --autoplay-policy=no-user-gesture-required 라 막힘이 없다 — 이 파일만 사용자 동작을 요구하게 띄운다.
//   ★page.evaluate 는 사용자 동작으로 쳐져 막힘을 푼다 — 막힘을 보는 참가자는 CDP 로 userGesture 없이 부르고, 그 전제를 userActivation 으로 확인한다.
import { test, type CDPSession, type Page } from '@playwright/test'
import { Scope, ensureRoom, expect, userToken } from '../fixtures/scope.js'
import { BASE, PAGE } from '../fixtures/env.js'
import { CHROMIUM_MEDIA } from '../playwright.config.js'

const S = new Scope('autoplay')
test.use({ launchOptions: { args: [...CHROMIUM_MEDIA.filter((a) => !a.startsWith('--autoplay-policy')), '--autoplay-policy=document-user-activation-required'] } })

let page: Page | null = null
test.afterEach(async () => {
  await page?.evaluate(() => (window as unknown as { qa: { teardown(): Promise<void> } }).qa.teardown()).catch(() => undefined)
  await page?.context().close().catch(() => undefined)
  page = null
  await S.teardown()
})

test('AUTOPLAY-01 막힌 재생은 playbackAllowed false 로 드러나고 사용자 동작의 startAudio 로 풀린다', { annotation: { type: 'spec', description: 'SD-API-MEDIA-AUDIO-PLAYBACK-ALLOWED' } }, async ({ browser }) => {
  const ROOM = S.room()
  await ensureRoom(ROOM)
  const quiet = await browser.newContext()
  page = await quiet.newPage()
  await page.goto(PAGE)
  const cdp: CDPSession = await quiet.newCDPSession(page)
  const still = async <T>(expr: string): Promise<T> => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: false })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value as T
  }
  await expect.poll(() => still<boolean>('window.qaReady === true')).toBe(true)
  const token = await userToken(S.user('U01'))
  await still(`qa.connect(${JSON.stringify({ base: BASE, token })}).then(() => true)`)
  await still(`qa.join(${JSON.stringify(ROOM)}, 'talk').then(() => true)`)

  const talker = await S.open(await browser.newContext(), { userId: S.user('U02') })
  await talker.call('join', ROOM, 'talk')
  await talker.call('enableMic')

  const out = () => still<{ count: number; playing: number; allowed: boolean | null }>('qa.audioOut()')
  const told = () => still<boolean[]>("qa.events('audioPlayback').map((e) => e.detail.ok)")
  await expect.poll(async () => (await out()).count, { message: '판정 불가 — 소리 트랙이 붙는다' }).toBeGreaterThan(0)
  expect(await still<boolean>('navigator.userActivation.hasBeenActive'), '판정 불가 — 사용자 동작이 아직 없어야 막힌다').toBe(false)
  await expect.poll(async () => (await out()).allowed, { message: 'SD-API-MEDIA-AUDIO-PLAYBACK-ALLOWED — 막히면 false' }).toBe(false)
  expect([(await out()).playing, await told()], 'SD-API-MEDIA-AUDIO-PLAYBACK-ALLOWED — 막힌 동안 재생 0 · 사건 하나').toEqual([0, [false]])

  await still("void document.addEventListener('click', () => { void qa.startAudio() }, { once: true })")
  expect(await still<boolean>('navigator.userActivation.hasBeenActive'), '판정 불가 — 클릭이 첫 사용자 동작이어야 한다').toBe(false)
  await page.mouse.click(5, 5)
  await expect.poll(async () => { const o = await out(); return [o.allowed, o.playing === o.count] }, { message: 'SD-API-MEDIA-AUDIO-PLAYBACK-ALLOWED — startAudio 뒤 true · 재생된다' }).toEqual([true, true])
  expect(await told(), 'SD-API-MEDIA-AUDIO-PLAYBACK-ALLOWED — 바뀔 때마다 사건 하나').toEqual([false, true])
})
