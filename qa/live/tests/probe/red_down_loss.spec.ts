// author: kodeholic (powered by Claude)
// ★실측 탐침(게이트 밖) — 음성 RED 의 효과 크기(context 202612/20261215a §7 3층 「하향 손실 주입」).
//   손실 장치 = fixtures/loss_relay.ts(정규 판 tests/red_loss.spec.ts 와 같은 중계).
//   방향: down = 서버 → 구독자(구독자 둘 모두) · up = 발행자 → 서버.
//   구성: 발행자 하나(RED 켬 · 가짜 마이크 = 말소리 파일 OX_REDP_WAV) · 구독자 둘(ON = RED 받음 · OFF = audioRed:false — 서버가 벗겨 opus 로 보낸다).
//   잰 것: 창(OX_REDP_WIN_MS · 기본 20초)마다 구독자별 말소리 은닉 표본(concealedSamples − silentConcealedSamples) · 받은 표본 · packetsLost Δ.
//   기대(설계 §4 표): down 손실 — ON 은 NetEQ 가 블록으로 메우고 OFF 는 은닉만 · up 손실 — ON 은 NetEQ 가 · OFF 는 서버 복구 패킷이 메운다.
//   OX_REDP_RATES(기본 "0,5,10") · OX_REDP_DIRS(기본 "down,up") · OX_REDP_SEED(기본 7).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'
import { Relay, viaRelay } from '../../fixtures/loss_relay.js'

const S = new Scope('red_down_loss')
const WAV = process.env.OX_REDP_WAV ?? `${process.env.HOME}/repository/testlogs/202612/red_down_loss_20261215/speech48k.wav`
const RATES = (process.env.OX_REDP_RATES ?? '0,5,10').split(',').map(Number)
const DIRS = (process.env.OX_REDP_DIRS ?? 'down,up').split(',') as ('down' | 'up')[]
const WIN = Number(process.env.OX_REDP_WIN_MS ?? '20000')
const SEED = Number(process.env.OX_REDP_SEED ?? '7')
test.use({ launchOptions: { args: [...CHROMIUM_MEDIA, `--use-file-for-fake-audio-capture=${WAV}`] } })

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const relay = new Relay(SEED)
test.afterEach(async () => { await S.teardown(); relay.close() })

type Stat = TrackStat & { userId?: string | null; concealed?: number | null; silentConcealed?: number | null; samplesReceived?: number | null; packetsLost?: number | null }

async function snap(p: Participant, from: string): Promise<Stat | undefined> {
  return (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'audio' && t.userId === from)
}

test('RED-DOWN-LOSS 음성 손실 — RED 받는 구독자 · 끈 구독자의 말소리 은닉', { annotation: { type: 'spec', description: '정:IMPL-FWD-AUDIO-RED · PL-SDK-AUDIO-RED' } }, async ({ browser }) => {
  test.setTimeout(30_000 + RATES.length * DIRS.length * (WIN + 5_000) + 60_000)
  const room = S.room()
  await ensureRoom(room)
  const on = await S.open(await viaRelay(browser, relay), { userId: S.user('ON') })
  const off = await S.open(await viaRelay(browser, relay), { userId: S.user('OFF'), audioRed: false })
  const pub = await S.open(await viaRelay(browser, relay), { userId: S.user('PUB') })
  for (const p of [on, off, pub]) await p.call('join', room, 'talk')
  await pub.call('enableMic')
  for (const p of [on, off]) await expect.poll(async () => ((await snap(p, pub.userId))?.samplesReceived ?? 0), { timeout: 20_000, message: '발행자 소리가 디코딩된다' }).toBeGreaterThan(48_000)
  await wait(3_000)
  const rows: Record<string, unknown>[] = []
  for (const dir of DIRS) {
    for (const rate of RATES) {
      relay.reset(rate, dir)
      const a = await Promise.all([snap(on, pub.userId), snap(off, pub.userId)])
      await wait(WIN)
      const b = await Promise.all([snap(on, pub.userId), snap(off, pub.userId)])
      const avg = (x: [number, number]): number | null => (x[1] ? Math.round(x[0] / x[1]) : null)
      const row: Record<string, unknown> = { dir, rate, relayDropped: relay.dropped, relayPassed: relay.passed, upLen: avg(relay.len.up), downLen: avg(relay.len.down), kinds: Object.fromEntries([...relay.kinds].sort()) }
      for (const [k, i] of [['on', 0], ['off', 1]] as const) {
        const x = a[i]!
        const y = b[i]!
        const conceal = ((y.concealed ?? 0) - (y.silentConcealed ?? 0)) - ((x.concealed ?? 0) - (x.silentConcealed ?? 0))
        const samples = (y.samplesReceived ?? 0) - (x.samplesReceived ?? 0)
        row[k] = { concealMs: Math.round(conceal / 48), concealPct: samples > 0 ? Math.round((10_000 * conceal) / samples) / 100 : null, lost: (y.packetsLost ?? 0) - (x.packetsLost ?? 0), packets: (y.packets ?? 0) - (x.packets ?? 0), bytesPerPkt: (y.packets ?? 0) - (x.packets ?? 0) > 0 ? Math.round(((y.bytes ?? 0) - (x.bytes ?? 0)) / ((y.packets ?? 0) - (x.packets ?? 0))) : null }
      }
      rows.push(row)
      process.stdout.write(`\n  [red_down_loss] ${JSON.stringify(row)}\n`)
      relay.reset(0, dir)
      await wait(3_000)
    }
  }
  process.stdout.write(`\n  [red_down_loss rows] ${JSON.stringify(rows)}\n`)
})
