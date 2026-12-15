// author: kodeholic (powered by Claude)
// ★3층의 몫 — 음성 RED 가 손실을 실제로 메우는가(기능 계약 · context 202612/20261215a 2-1). 손실 0% 판(red_audio.spec.ts)은 RED 로 「갔다」만 보이고
//   서버가 블록 PT · ts 오프셋 · 확장을 다시 지은 RED 를 수신 엔진이 쪼개 메우는지는 손실이 있어야 보인다.
//   손실 장치 = fixtures/loss_relay.ts(서버 → 구독자 음성 RTP 를 시드 고정 10% 버림). 같은 발행자를 RED 받는 구독자(ON) · 끈 구독자(OFF)가 같은 중계로 받는다.
//   가짜 마이크 = 판이 짓는 쉬지 않는 신호(말소리 꼴 진폭 변조 · 침묵 없음 — DTX 로 패킷이 비면 손실 분모가 흔들린다).
//   판정: ON 말소리 은닉 < 3% ∧ ON < OFF / 3 · 분모 — 중계가 버린 수 > 0 · OFF 의 은닉 > 0 · OFF 의 packetsLost > 0(실측 탐침 20261215 하향 10% — ON 1.00% · OFF 9.37%).
import { test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'
import { CHROMIUM_MEDIA } from '../playwright.config.js'
import { Relay, viaRelay } from '../fixtures/loss_relay.js'

const RATE = 10
const WIN_MS = 10_000
const SEED = 7

/** 48 kHz · 16비트 · 모노 6초 — 기본음 셋의 배음을 4 Hz 로 진폭 변조(바닥 0.25 — 침묵 없음) */
function voiceWav(): string {
  const file = path.join(os.tmpdir(), 'oxlens_red_loss_voice48k.wav')
  if (fs.existsSync(file)) return file
  const rate = 48_000
  const n = rate * 6
  const pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const f0 = [140, 190, 230][Math.floor(t * 2) % 3]!
    let v = 0
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f0 * h * t) / h
    const env = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t))
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, 0.35 * env * v)) * 32_000), i * 2)
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(pcm.length, 40)
  fs.writeFileSync(file, Buffer.concat([head, pcm]))
  return file
}

test.use({ launchOptions: { args: [...CHROMIUM_MEDIA, `--use-file-for-fake-audio-capture=${voiceWav()}`] } })

const S = new Scope('red_loss')
const relay = new Relay(SEED)
test.afterEach(async () => { await S.teardown(); relay.close() })

type Stat = TrackStat & { userId?: string | null; concealed?: number | null; silentConcealed?: number | null; samplesReceived?: number | null; packetsLost?: number | null }
const snap = async (p: Participant, from: string): Promise<Stat | undefined> => (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'audio' && t.userId === from)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('RED-AUDIO-03 하향 손실 10% — RED 받는 구독자는 수신 엔진이 블록으로 메우고 끈 구독자보다 은닉이 1/3 미만이다', { annotation: { type: 'spec', description: '정:IMPL-FWD-AUDIO-RED · PL-SDK-AUDIO-RED② · 연:RULE-LINK-EGRESS-REWRITE' } }, async ({ browser }) => {
  test.setTimeout(90_000)
  const room = S.room()
  await ensureRoom(room)
  const on = await S.open(await viaRelay(browser, relay), { userId: S.user('ON') })
  const off = await S.open(await viaRelay(browser, relay), { userId: S.user('OFF'), audioRed: false })
  const pub = await S.open(await browser.newContext(), { userId: S.user('PUB') })
  for (const p of [on, off, pub]) await p.call('join', room, 'talk')
  await pub.call('enableMic')
  await expect.poll(async () => (await pub.call<{ sendCodecs: string[] }[]>('outboundAudio'))[0]?.sendCodecs[0] ?? null, { message: '발행자는 RED' }).toBe('audio/red')
  for (const p of [on, off]) await expect.poll(async () => (await snap(p, pub.userId))?.samplesReceived ?? 0, { timeout: 20_000, message: '발행자 소리가 디코딩된다' }).toBeGreaterThan(48_000)
  await wait(2_000)

  relay.reset(RATE, 'down')
  const a = await Promise.all([snap(on, pub.userId), snap(off, pub.userId)])
  await wait(WIN_MS)
  const b = await Promise.all([snap(on, pub.userId), snap(off, pub.userId)])
  const dropped = relay.dropped
  const passed = relay.passed
  relay.reset(0, 'down')

  const row = (i: 0 | 1) => {
    const x = a[i]!
    const y = b[i]!
    const conceal = ((y.concealed ?? 0) - (y.silentConcealed ?? 0)) - ((x.concealed ?? 0) - (x.silentConcealed ?? 0))
    const samples = (y.samplesReceived ?? 0) - (x.samplesReceived ?? 0)
    const packets = (y.packets ?? 0) - (x.packets ?? 0)
    return { concealPct: samples > 0 ? (100 * conceal) / samples : NaN, conceal, samples, lost: (y.packetsLost ?? 0) - (x.packetsLost ?? 0), packets, bytesPerPkt: packets > 0 ? ((y.bytes ?? 0) - (x.bytes ?? 0)) / packets : 0 }
  }
  const r = row(0)
  const o = row(1)
  process.stdout.write(`\n  [red_loss] ${JSON.stringify({ rate: RATE, dropped, passed, on: r, off: o })}\n`)
  expect(dropped, `분모 — 중계가 버린 하향 RTP 수(통과 ${passed})`).toBeGreaterThan(passed * 0.05)
  expect(r.bytesPerPkt / o.bytesPerPkt, `RED 줄이다 — 패킷당 바이트 ON ${r.bytesPerPkt.toFixed(1)} · OFF ${o.bytesPerPkt.toFixed(1)}`).toBeGreaterThan(1.6)
  expect(o.lost, '분모 — 끈 구독자도 손실을 겪었다(packetsLost Δ)').toBeGreaterThan(0)
  expect(o.conceal, '분모 — 끈 구독자는 은닉으로 메웠다(손실이 실제로 소리에 닿았다)').toBeGreaterThan(0)
  expect(r.concealPct, `★RED 구독자 말소리 은닉 ${r.concealPct.toFixed(2)}% (끈 구독자 ${o.concealPct.toFixed(2)}%)`).toBeLessThan(3)
  expect(r.concealPct, '★RED 구독자 은닉 < 끈 구독자의 1/3').toBeLessThan(o.concealPct / 3)
})
