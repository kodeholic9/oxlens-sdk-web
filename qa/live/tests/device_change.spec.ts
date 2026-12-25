// author: kodeholic (powered by Claude)
// ★장치를 꽂고 뽑을 때마다 앱이 media.devices 의 change 를 정확히 하나 받는다 — SDK:RULE-SRC-DEVICES.
//   3층의 몫 — 실 브라우저의 장치 목록(별칭 default 항목 · groupId 포함) 위에서도 한 번에 하나이고 전량 목록이 맞는다. 시험대에 뽑을 장치가 없어 꽂기 · 뽑기는 흉내다(qa.fakeDevice).
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('device_change')
const ROOM = S.room()
const USB = { kind: 'audioinput', deviceId: 'qa-usb-mic', label: 'USB mic', groupId: 'qa-usb' }
const CAM = { kind: 'videoinput', deviceId: 'qa-usb-cam', label: 'USB cam', groupId: 'qa-cam' }

test.afterEach(async () => { await S.teardown() })

interface Change { detail: { added: string[]; removed: string[]; list: string[] } }

test('DEVCHANGE-01 마이크와 카메라를 꽂고 뽑으면 그때마다 change{added, removed, list} 가 하나씩 온다', { annotation: { type: 'spec', description: 'SD-API-MEDIA-DEVICES-ON-CHANGE' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  await a.call('enableMic')
  await new Promise((r) => setTimeout(r, 500))
  const seen = async (): Promise<Change['detail'][]> => (await a.call<Change[]>('events', 'deviceChange')).map((e) => e.detail)
  const base = (await seen()).length

  const steps: [typeof USB, boolean][] = [[USB, true], [CAM, true], [USB, false], [CAM, false]]
  for (const [i, [dev, on]] of steps.entries()) {
    await a.call('fakeDevice', dev, on)
    // 뒤늦은 둘째 통지도 잡도록 한 창을 기다린 뒤 센다
    await new Promise((r) => setTimeout(r, 1_200))
    const got = (await seen()).slice(base)
    const what = `${dev.label} ${on ? '꽂기' : '뽑기'}`
    expect(got.length, `SD-API-MEDIA-DEVICES-ON-CHANGE — ${what} 에 change 하나`).toBe(i + 1)
    const last = got.at(-1)!
    expect([last.added, last.removed], `SD-API-MEDIA-DEVICES-ON-CHANGE — ${what} 의 늘어난 것 · 줄어든 것`).toEqual(on ? [[dev.deviceId], []] : [[], [dev.deviceId]])
    expect(last.list.includes(dev.deviceId), `SD-API-MEDIA-DEVICES-ON-CHANGE — ${what} 뒤 전량 목록`).toBe(on)
    expect(last.list.length, 'SD-API-MEDIA-DEVICES-ON-CHANGE — 전량 목록은 다른 장치도 담는다').toBeGreaterThan(on ? 1 : 0)
  }
})
