// author: kodeholic (powered by Claude)
// ★실측(probe) — 파이어폭스 구독자가 RED 발행자의 음성을 받는가(context 202612/20261215a 2-2a · 설계 §7 3층 「파이어폭스 구독자」).
//   파이어폭스는 수신 능력에 audio/red 가 없어 RED 수신 신고(audio_red)를 하지 않는다 → 서버가 벗겨 opus 로 보낸다(정:IMPL-FWD-AUDIO-RED 못 받는 줄).
//   한 축만 바꾼다 — 발행자는 크로뮴(RED 켬) · 수신자만 파이어폭스(2pc 고정). 대조로 크로뮴 RED 구독자를 같은 방에 둔다.
//   판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe · 3층 게이트는 크로뮴만).
import { firefox, test, type Browser } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'

const S = new Scope('red_ffrx')
const FIREFOX_MEDIA = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
}

let ff: Browser | null = null
test.afterEach(async () => { await S.teardown(); await ff?.close(); ff = null })

type Stat = TrackStat & { userId?: string | null; samplesReceived?: number | null; codec?: string | null }
const audioOf = async (p: Participant, from: string): Promise<Stat | undefined> => (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'audio' && t.userId === from)

test('RED-FFRX-01 파이어폭스 구독자 — RED 발행자의 음성을 서버가 벗긴 opus 로 받아 디코딩한다', { annotation: { type: 'spec', description: '정:IMPL-FWD-AUDIO-RED · PL-SDK-AUDIO-RED② · 연:ROOM.op.ROOM_JOIN' } }, async ({ browser }) => {
  const room = S.room()
  await ensureRoom(room)
  ff = await firefox.launch({ firefoxUserPrefs: FIREFOX_MEDIA })
  const fx = await S.open(await ff.newContext(), { userId: S.user('FX'), pcMode: '2pc' })
  expect((await fx.call<{ pcMode: string }>('session')).pcMode, '파이어폭스 수신자는 2pc').toBe('2pc')
  await fx.call('join', room, 'talk')
  const ctx = await browser.newContext()
  const cr = await S.open(ctx, { userId: S.user('CR') })
  await cr.call('join', room, 'talk')
  const pub = await S.open(ctx, { userId: S.user('PUB') })
  await pub.call('join', room, 'talk')
  await pub.call('enableMic')
  await expect.poll(async () => (await pub.call<{ sendCodecs: string[] }[]>('outboundAudio'))[0]?.sendCodecs[0] ?? null, { message: '발행자는 RED' }).toBe('audio/red')

  for (const p of [fx, cr]) await expect.poll(async () => (await audioOf(p, pub.userId))?.samplesReceived ?? 0, { timeout: 20_000, message: '발행자 소리가 디코딩된다' }).toBeGreaterThan(48_000)
  const remote = (await fx.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? ''
  const a = await Promise.all([audioOf(fx, pub.userId), audioOf(cr, pub.userId)])
  await new Promise((r) => setTimeout(r, 5_000))
  const b = await Promise.all([audioOf(fx, pub.userId), audioOf(cr, pub.userId)])
  const d = (i: 0 | 1) => {
    const n = (b[i]!.packets ?? 0) - (a[i]!.packets ?? 0)
    return { packets: n, samples: (b[i]!.samplesReceived ?? 0) - (a[i]!.samplesReceived ?? 0), bytesPerPkt: n > 0 ? ((b[i]!.bytes ?? 0) - (a[i]!.bytes ?? 0)) / n : 0, codec: b[i]!.codec ?? null }
  }
  const x = d(0)
  const y = d(1)
  process.stdout.write(`\n  [red_ffrx] ${JSON.stringify({ firefox: x, chromium: y, firefoxRemoteHasRed: /red\/48000/.test(remote) })}\n`)
  expect(/red\/48000/.test(remote), '파이어폭스 구독 SDP 에 red 가 없다(신고 안 함 → 서버가 red_pt 를 안 준다)').toBe(false)
  expect(x.samples, '파이어폭스가 디코딩해 내보낸 표본이 는다(5초)').toBeGreaterThan(160_000)
  expect(y.bytesPerPkt / x.bytesPerPkt, `같은 발행자 — 크로뮴 RED 줄 ${y.bytesPerPkt.toFixed(1)} · 파이어폭스 벗기는 줄 ${x.bytesPerPkt.toFixed(1)} 바이트/패킷`).toBeGreaterThan(1.6)
})
