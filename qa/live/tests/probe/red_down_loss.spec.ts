// author: kodeholic (powered by Claude)
// ★실측 탐침(게이트 밖) — 음성 RED 의 효과 크기(context 202612/20261215a §7 3층 「하향 손실 주입」).
//   손실 장치 = 사용자 공간 UDP 중계(probe/rtx_down_loss.spec.ts 와 같은 꼴 — 받는 쪽 문맥의 초기 스크립트가 서버 후보 포트를 +10000 으로 고쳐 중계를 지나게 한다).
//   RTP 머리(SSRC · seq)는 SRTP 에서도 평문이다. 중계는 시드 고정 무작위로 그 방향의 음성 RTP 를 버린다(RTCP · STUN · DTLS 는 그대로).
//   방향: down = 서버 → 구독자(구독자 둘 모두) · up = 발행자 → 서버.
//   구성: 발행자 하나(RED 켬 · 가짜 마이크 = 말소리 파일 OX_REDP_WAV) · 구독자 둘(ON = RED 받음 · OFF = audioRed:false — 서버가 벗겨 opus 로 보낸다).
//   잰 것: 창(OX_REDP_WIN_MS · 기본 20초)마다 구독자별 말소리 은닉 표본(concealedSamples − silentConcealedSamples) · 받은 표본 · packetsLost Δ.
//   기대(설계 §4 표): down 손실 — ON 은 NetEQ 가 블록으로 메우고 OFF 는 은닉만 · up 손실 — ON 은 NetEQ 가 · OFF 는 서버 복구 패킷이 메운다.
//   OX_REDP_RATES(기본 "0,5,10") · OX_REDP_DIRS(기본 "down,up") · OX_REDP_SEED(기본 7).
import { test } from '@playwright/test'
import dgram from 'node:dgram'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'

const S = new Scope('red_down_loss')
const WAV = process.env.OX_REDP_WAV ?? `${process.env.HOME}/repository/testlogs/202612/red_down_loss_20261215/speech48k.wav`
const RATES = (process.env.OX_REDP_RATES ?? '0,5,10').split(',').map(Number)
const DIRS = (process.env.OX_REDP_DIRS ?? 'down,up').split(',') as ('down' | 'up')[]
const WIN = Number(process.env.OX_REDP_WIN_MS ?? '20000')
const SEED = Number(process.env.OX_REDP_SEED ?? '7')
test.use({ launchOptions: { args: [...CHROMIUM_MEDIA, `--use-file-for-fake-audio-capture=${WAV}`] } })

const SHIFT = 10_000
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function isRtp(b: Buffer): boolean {
  return b.length >= 12 && b[0]! >= 128 && b[0]! <= 191 && !(b[1]! >= 192 && b[1]! <= 223)
}

/** 결정적 난수(mulberry32) — 판마다 같은 버림 차례 */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

class Relay {
  private fronts = new Map<string, dgram.Socket>()
  rate = 0
  dir: 'down' | 'up' = 'down'
  private rnd = rng(SEED)
  dropped = 0
  passed = 0
  len = { up: [0, 0], down: [0, 0] } as Record<'up' | 'down', [number, number]>
  kinds = new Map<string, number>()

  reset(rate: number, dir: 'down' | 'up'): void {
    this.rate = rate
    this.dir = dir
    this.rnd = rng(SEED)
    this.dropped = 0
    this.passed = 0
    this.len = { up: [0, 0], down: [0, 0] }
    this.kinds = new Map()
  }

  private keep(m: Buffer, dir: 'down' | 'up'): boolean {
    if (isRtp(m) && m.length > 60) { this.len[dir][0] += m.length; this.len[dir][1] += 1 }
    if (isRtp(m)) { const k = `${dir}:pt${m[1]! & 0x7f}:pad${(m[0]! & 0x20) ? 1 : 0}:${m.length < 100 ? 's' : m.length < 220 ? 'm' : 'l'}`; this.kinds.set(k, (this.kinds.get(k) ?? 0) + 1) }
    if (dir !== this.dir || !isRtp(m)) return true
    this.passed += 1
    if (this.rate > 0 && this.rnd() < this.rate / 100) {
      this.dropped += 1
      return false
    }
    return true
  }

  async ensure(ip: string, port: number): Promise<void> {
    const key = `${ip}:${port}`
    if (this.fronts.has(key)) return
    const front = dgram.createSocket('udp4')
    const ups = new Map<string, dgram.Socket>()
    front.on('message', (msg, from) => {
      const id = `${from.address}:${from.port}`
      let up = ups.get(id)
      if (!up) {
        up = dgram.createSocket('udp4')
        up.on('message', (m) => { if (this.keep(m, 'down')) front.send(m, from.port, from.address) })
        up.bind(0, ip)
        ups.set(id, up)
      }
      if (this.keep(msg, 'up')) up.send(msg, port, ip)
    })
    await new Promise<void>((res) => front.bind(port + SHIFT, ip, () => res()))
    this.fronts.set(key, front)
  }

  close(): void {
    for (const s of this.fronts.values()) s.close()
  }
}

const relay = new Relay()
test.afterEach(async () => { await S.teardown(); relay.close() })

type Stat = TrackStat & { userId?: string | null; concealed?: number | null; silentConcealed?: number | null; samplesReceived?: number | null; packetsLost?: number | null }

async function viaRelay(browser: import('@playwright/test').Browser): Promise<import('@playwright/test').BrowserContext> {
  const ctx = await browser.newContext()
  await ctx.exposeBinding('__oxRelay', (_src, ip: string, port: number) => relay.ensure(ip, port))
  await ctx.addInitScript(({ shift }) => {
    const orig = RTCPeerConnection.prototype.setRemoteDescription
    const hook = (window as unknown as { __oxRelay: (ip: string, port: number) => Promise<void> }).__oxRelay
    RTCPeerConnection.prototype.setRemoteDescription = async function (this: RTCPeerConnection, d?: RTCSessionDescriptionInit) {
      if (d && d.sdp) {
        const found = [...d.sdp.matchAll(/ (\d+\.\d+\.\d+\.\d+) (\d+) typ host/g)].filter((m) => !/ tcp /.test(m.input!.slice(Math.max(0, m.index! - 40), m.index!)))
        for (const m of found) await hook(m[1]!, Number(m[2]))
        d = { type: d.type, sdp: d.sdp.replace(/( udp \d+) (\d+\.\d+\.\d+\.\d+) (\d+) typ host/g, (_x, pre, ip, port) => `${pre} ${ip} ${Number(port) + shift} typ host`) }
      }
      return orig.call(this, d as RTCSessionDescriptionInit)
    } as typeof orig
  }, { shift: SHIFT })
  return ctx
}

async function snap(p: Participant, from: string): Promise<Stat | undefined> {
  return (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'audio' && t.userId === from)
}

test('RED-DOWN-LOSS 음성 손실 — RED 받는 구독자 · 끈 구독자의 말소리 은닉', { annotation: { type: 'spec', description: '정:IMPL-FWD-AUDIO-RED · PL-SDK-AUDIO-RED' } }, async ({ browser }) => {
  test.setTimeout(30_000 + RATES.length * DIRS.length * (WIN + 5_000) + 60_000)
  const room = S.room()
  await ensureRoom(room)
  const on = await S.open(await viaRelay(browser), { userId: S.user('ON') })
  const off = await S.open(await viaRelay(browser), { userId: S.user('OFF'), audioRed: false })
  const pub = await S.open(await viaRelay(browser), { userId: S.user('PUB') })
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
