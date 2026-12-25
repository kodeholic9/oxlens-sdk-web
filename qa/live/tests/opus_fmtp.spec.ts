// author: kodeholic (powered by Claude)
// 1pc 의 opus fmtp 선호가 실제 협상에 선다 — 정책:sdk.opusFmtpDefault. 3층의 몫: 실 브라우저가 우리 answer 의 fmtp 로 송신기를 세우는가(시험 항목서 규율 4).
//   값을 바꾼 참가자를 대조로 둔다 — 브라우저 기본값이 우연히 같아 초록이 되는 것을 가른다. RED 는 끈다(RED 면 useinbandfec 를 뺀다).
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('opus_fmtp')

test.afterEach(async () => { await S.teardown() })

const has = (f: string | null, k: string): boolean => (f ?? '').split(';').some((x) => x.trim() === k)

test('OPUSFMTP-01 1pc 의 송신 opus fmtp 는 opusFmtpDefault 값이다', { annotation: { type: 'spec', description: 'PL-SDK-OPUS-FMTP-DEFAULT①②' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  const ROOM = S.room()
  await ensureRoom(ROOM)
  const fmtpOf = async (label: string, opusFmtpDefault?: { usedtx: number; useinbandfec: number; stereo: number }, encoding?: { dtx: boolean }): Promise<string | null> => {
    const p = await S.open(ctx, { userId: S.user(label), pcMode: '1pc', audioRed: false, ...(opusFmtpDefault ? { opusFmtpDefault } : {}) })
    expect((await p.call<{ pcMode: string | null }>('session')).pcMode, '판정 불가 — 1pc 로 붙어야 한다').toBe('1pc')
    await p.call('join', ROOM, 'talk')
    await p.call('enableMic', encoding ? { encoding } : {})
    await expect.poll(() => p.call<string | null>('audioFmtp'), { message: '판정 불가 — 송신 코덱 행이 선다' }).not.toBeNull()
    return p.call<string | null>('audioFmtp')
  }
  const def = await fmtpOf('U01')
  expect([has(def, 'usedtx=1'), has(def, 'useinbandfec=1'), has(def, 'stereo=1')], `PL-SDK-OPUS-FMTP-DEFAULT① — 기본값(usedtx=1 · useinbandfec=1 · mono): ${def}`).toEqual([true, true, false])
  const off = await fmtpOf('U02', { usedtx: 0, useinbandfec: 0, stereo: 0 })
  expect([has(off, 'usedtx=1'), has(off, 'useinbandfec=1')], `PL-SDK-OPUS-FMTP-DEFAULT① — 바꾼 값(둘 다 0)이 그대로 선다: ${off}`).toEqual([false, false])
  const track = await fmtpOf('U03', undefined, { dtx: false })
  expect(has(track, 'usedtx=1'), `PL-SDK-OPUS-FMTP-DEFAULT② — 트랙별 dtx:false 는 fmtp 를 안 바꾼다: ${track}`).toBe(true)
})
