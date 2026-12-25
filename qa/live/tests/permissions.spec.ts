// author: kodeholic (powered by Claude)
// ★장치 권한 상태는 브라우저가 답한 값 그대로 · 못 물으면 unknown — SDK:RULE-SRC-DEVICES media.permissions().
//   3층의 몫 — 실 크로뮴의 Permissions API 가 microphone · camera 이름을 받고 표준 셋을 낸다. 상태는 CDP 로 바꾼다(가짜 장치 실행 인자는 권한 창만 넘긴다).
import { test } from '@playwright/test'
import { Scope, expect } from '../fixtures/scope.js'

const S = new Scope('permissions')

test.afterEach(async () => { await S.teardown() })

test('PERM-01 권한 상태 셋(granted · denied · prompt)이 그대로 오고 Permissions API 가 없으면 unknown 이다', { annotation: { type: 'spec', description: 'SD-API-MEDIA-PERMISSIONS' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  const a = await S.open(ctx, { userId: S.user('U01') })
  // 상태는 창(브라우저 문맥)마다 따로다 — 이 창의 id 를 함께 준다
  const cdp = await ctx.newCDPSession(a.page)
  const { targetInfo } = await cdp.send('Target.getTargetInfo') as { targetInfo: { browserContextId?: string } }
  const origin = new URL(a.page.url()).origin
  const set = (name: string, setting: string) => cdp.send('Browser.setPermission' as never, { origin, permission: { name }, setting, browserContextId: targetInfo.browserContextId } as never)
  for (const [mic, cam] of [['granted', 'denied'], ['denied', 'prompt'], ['prompt', 'granted']] as const) {
    await set('microphone', mic)
    await set('camera', cam)
    expect(await a.call('permissions'), `SD-API-MEDIA-PERMISSIONS — 마이크 ${mic} · 카메라 ${cam} 그대로`).toEqual({ microphone: mic, camera: cam })
  }
  await a.page.evaluate(() => Object.defineProperty(navigator, 'permissions', { value: undefined, configurable: true }))
  expect(await a.call('permissions'), 'SD-API-MEDIA-PERMISSIONS — Permissions API 가 없는 환경은 unknown').toEqual({ microphone: 'unknown', camera: 'unknown' })
})
