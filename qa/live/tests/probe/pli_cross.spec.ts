// author: kodeholic (powered by Claude)
// ★실측 탐침(게이트 밖) — 구독자의 키프레임 요청이 엇갈리면 화면이 얼마나 멈추나 · 첫 화면이 얼마나 늦나(context 202612/20261223c).
//   엇갈림 = 키프레임이 이미 그 줄로 나간 뒤에 닿은 구독자 PLI 가 스로틀 창에 막힘(올 키프레임이 없다). 크로뮴에서 나는 길 둘(libwebrtc video_receive_stream2):
//   ① 첫 키프레임을 디코딩하기 전에는 200ms 마다 PLI 를 되풀이한다(`keyframe_required_` 초기값 true · kMaxWaitForKeyFrame) — 첫 키프레임이 일부 잃어지고 왕복이 길면 엇갈린다 = MODE join
//   ② 흐르던 화면이 멎으면 3초 뒤 PLI 하나(kMaxWaitForFrame) — 같이 끊겼던 구독자가 둘 이상이면 둘째 PLI 가 첫째의 키프레임 뒤에 닿는다 = MODE stream
//   망 = 이 파일의 UDP 중계(구독자마다 하나): 두 방향 고정 지연(왕복 OX_PLIX_RTT) · 서버 → 구독자 RTP 를 시드 고정 무작위로 버림(OX_PLIX_LOSS %).
//   MODE join — OX_PLIX_TRIALS 번 새로 입장해 입장 → 첫 디코딩까지(한 번에 상한 20초).
//   MODE stream — 구독자 OX_PLIX_SUBS 명이 OX_PLIX_SECS 초 본다 · OX_PLIX_CUT ms 끊김을 5초 · 25초 · 45초에 모두에게 · OX_PLIX_HOLD ms = 마지막 구독자의 PLI 만 더 늦춤(엇갈림을 일부러 — rtcp-rsize 라 PLI 는 따로 오고 머리가 평문이다).
//   대상 서버 = OXE2E_HUB · 서버 로그(`pli decided`) = OX_PLIX_LOG · 결과(JSON 줄)를 OX_PLIX_OUT 에 덧붙인다 · OX_PLIX_TAG = 줄의 표지 · OX_PLIX_SEED.
import { Browser, BrowserContext, test } from '@playwright/test'
import dgram from 'node:dgram'
import fs from 'node:fs'
import { ROOT } from '../../fixtures/env.js'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'
import { isRtp, rng } from '../../fixtures/loss_relay.js'

const env = (k: string, d: string) => process.env[`OX_PLIX_${k}`] ?? d
const MODE = env('MODE', 'stream')
const [RTT, LOSS, HOLD, CUT] = [Number(env('RTT', '200')), Number(env('LOSS', '2')), Number(env('HOLD', '0')), Number(env('CUT', '0'))]
const [SECS, SEED, SUBS, TRIALS] = [Number(env('SECS', '65')), Number(env('SEED', '1')), Number(env('SUBS', '1')), Number(env('TRIALS', '10'))]
const S = new Scope('pli_cross')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

class Net {
  private ports = new Map<string, Promise<number>>()
  private socks: dgram.Socket[] = []
  private open = true
  private rnd: () => number
  loss = 0
  hold = 0
  cut = false
  dropped = 0
  passed = 0
  /** 이 구독자의 PLI 가 서버에 닿은 시각(중계가 내보낸 때) */
  plis: number[] = []

  constructor(seed: number) { this.rnd = rng(seed) }

  /** 서버 후보 하나 앞에 서는 이 구독자만의 포트 */
  front(ip: string, port: number): Promise<number> {
    const key = `${ip}:${port}`
    let p = this.ports.get(key)
    if (!p) { p = this.start(ip, port); this.ports.set(key, p) }
    return p
  }

  private start(ip: string, port: number): Promise<number> {
    const front = dgram.createSocket('udp4')
    const ups = new Map<string, dgram.Socket>()
    this.socks.push(front)
    front.on('message', (msg, from) => {
      if (this.cut) return
      const id = `${from.address}:${from.port}`
      let up = ups.get(id)
      if (!up) {
        up = dgram.createSocket('udp4')
        this.socks.push(up)
        up.on('message', (m) => {
          if (this.cut) return
          if (isRtp(m) && this.loss > 0) {
            if (this.rnd() < this.loss / 100) { this.dropped += 1; return }
            this.passed += 1
          }
          setTimeout(() => { if (this.open) front.send(m, from.port, from.address) }, RTT / 2)
        })
        up.bind(0, ip)
        ups.set(id, up)
      }
      const pli = msg.length >= 12 && msg[1] === 206 && (msg[0]! & 31) === 1
      setTimeout(() => {
        if (!this.open) return
        if (pli) this.plis.push(Date.now())
        up!.send(msg, port, ip)
      }, RTT / 2 + (pli ? this.hold : 0))
    })
    return new Promise((res) => front.bind(0, ip, () => res(front.address().port)))
  }

  close(): void {
    this.open = false
    for (const s of this.socks.splice(0)) s.close()
  }
}

const nets: Net[] = []
test.afterEach(async () => { await S.teardown(); for (const n of nets.splice(0)) n.close() })

async function through(browser: Browser, net: Net): Promise<BrowserContext> {
  const ctx = await browser.newContext()
  await ctx.exposeBinding('__plixFront', (_s, ip: string, port: number) => net.front(ip, port))
  await ctx.addInitScript(() => {
    const orig = RTCPeerConnection.prototype.setRemoteDescription
    const front = (window as unknown as { __plixFront: (ip: string, port: number) => Promise<number> }).__plixFront
    RTCPeerConnection.prototype.setRemoteDescription = async function (this: RTCPeerConnection, d?: RTCSessionDescriptionInit) {
      if (d && d.sdp) {
        const lines: string[] = []
        for (const l of d.sdp.split('\r\n')) {
          const m = /^(a=candidate:\S+ \d+ )(udp|tcp)( \d+ )(\S+) (\d+)( typ host.*)$/i.exec(l)
          if (!m) { lines.push(l); continue }
          if (m[2]!.toLowerCase() === 'udp') lines.push(`${m[1]}${m[2]}${m[3]}${m[4]} ${await front(m[4]!, Number(m[5]))}${m[6]}`)
        }
        d = { type: d.type, sdp: lines.join('\r\n') }
      }
      return orig.call(this, d as RTCSessionDescriptionInit)
    } as typeof orig
  })
  return ctx
}

type Drops = { pli_throttled: number; rtx_wait_key: number }
async function drops(): Promise<Drops> {
  const b = await (await fetch(`${ROOT}/admin/drops`)).json() as { units: (Drops & { unit: string })[] }
  return b.units.find((u) => u.unit !== 'hub')!
}

/** 서버가 발행자에게 PLI 를 넘긴 시각 — 로거 파일의 `pli decided` · in.go=send */
function sent(from: number): number[] {
  const dir = env('LOG', '')
  if (!dir) return []
  const out: number[] = []
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('ox.log.'))) {
    for (const l of fs.readFileSync(`${dir}/${f}`, 'utf8').split('\n')) {
      if (!l.includes('pli decided') || !l.includes('in.go=send')) continue
      const at = Date.parse(l.slice(3, l.indexOf(' ')))
      if (at >= from) out.push(at)
    }
  }
  return out
}

/** 엇갈림 — 그 PLI 는 넘어가지 않았고(닿은 뒤 25ms 안 넘김 없음) · 앞서 넘긴 PLI 뒤 발행자가 키프레임을 이미 냈다(발행자 getStats 60ms 표본) */
function crossed(plis: number[], go: number[], keysAt: number[]): number {
  return plis.filter((p) => {
    if (go.some((g) => g >= p - 5 && g <= p + 25)) return false
    const last = go.filter((g) => g < p).at(-1)
    return last !== undefined && keysAt.some((k) => k > last && k <= p + 60)
  }).length
}

type Stat = TrackStat & { userId?: string | null; freezeMs?: number | null; keyFramesDecoded?: number | null; packetsLost?: number | null }

/** 발행자의 층마다 키프레임이 나온 때 */
class Keys {
  at: number[] = []
  private n = -1
  constructor(private pub: Participant) {}
  async poll(): Promise<void> {
    const enc = await this.pub.call<{ keyFramesEncoded: number | null }[]>('encodings')
    const k = enc.reduce((x, e) => x + (e.keyFramesEncoded ?? 0), 0)
    if (this.n >= 0 && k > this.n) this.at.push(Date.now())
    this.n = k
  }
}

function report(row: Record<string, unknown>): void {
  process.stdout.write(`\n  [pli_cross] ${JSON.stringify(row)}\n`)
  if (process.env.OX_PLIX_OUT) fs.appendFileSync(process.env.OX_PLIX_OUT, JSON.stringify(row) + '\n')
}

const head = { tag: env('TAG', '-'), mode: MODE, rtt: RTT, loss: LOSS, hold: HOLD, cut: CUT, seed: SEED }

async function publisher(browser: Browser, room: string): Promise<Participant> {
  await ensureRoom(room)
  const pub = await S.open(await browser.newContext(), { userId: S.user('P01') })
  await pub.call('join', room, 'talk')
  await pub.call('enableCamera', { simulcast: true })
  await expect.poll(async () => (await pub.call<{ framesEncoded: number | null }[]>('encodings')).reduce((x, e) => x + (e.framesEncoded ?? 0), 0), { timeout: 20_000 }).toBeGreaterThan(60)
  return pub
}

const video = async (p: Participant, from: string) => (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'video' && t.userId === from)

test(`PLI-CROSS ${MODE} rtt=${RTT} loss=${LOSS} cut=${CUT} hold=${HOLD}`, { annotation: { type: 'spec', description: '정:RULE-RTCP-NACK-DOWN · 정:IMPL-RTCP-TERMINATE' } }, async ({ browser }) => {
  test.setTimeout(MODE === 'join' ? TRIALS * 30_000 + 60_000 : (SECS + 120) * 1_000)
  const room = S.room()
  const pub = await publisher(browser, room)
  const keys = new Keys(pub)

  if (MODE === 'join') {
    for (let i = 0; i < TRIALS; i++) {
      await wait(1_500)
      const net = new Net(SEED * 1_000 + i)
      nets.push(net)
      net.loss = LOSS
      const sub = await S.open(await through(browser, net), { userId: S.user(`S${i}`), adaptiveStream: false })
      const [t0, da] = [Date.now(), await drops()]
      await sub.call('join', room, 'talk')
      let first = 0
      while (Date.now() - t0 < 20_000) {
        const [v] = await Promise.all([video(sub, pub.userId), keys.poll()])
        if ((v?.framesDecoded ?? 0) > 0) { first = Date.now() - t0; break }
        await wait(30)
      }
      const [v, db] = [await video(sub, pub.userId), await drops()]
      const go = sent(t0)
      report({
        ...head, trial: i, firstMs: first || 20_000, shown: first > 0, pli: v?.pliCount ?? 0, pliSeen: net.plis.length, pliSent: go.length, crossed: crossed(net.plis, go, keys.at),
        throttled: db.pli_throttled - da.pli_throttled, waitKey: db.rtx_wait_key - da.rtx_wait_key, nack: v?.nackCount ?? 0, dropped: net.dropped,
      })
      await sub.call('teardown')
      await sub.page.context().close()
      net.close()
    }
    return
  }

  const subs: { p: Participant; net: Net; a: Stat; frames: number; at: number; longest: number; stalls: number; stalled: number }[] = []
  for (let i = 0; i < SUBS; i++) {
    const net = new Net(SEED * 1_000 + i)
    nets.push(net)
    const p = await S.open(await through(browser, net), { userId: S.user(`S${i}`), adaptiveStream: false })
    await p.call('join', room, 'talk')
    await expect.poll(async () => (await video(p, pub.userId))?.framesDecoded ?? 0, { timeout: 30_000, message: '영상이 디코딩된다' }).toBeGreaterThan(30)
    subs.push({ p, net, a: (await video(p, pub.userId))!, frames: 0, at: 0, longest: 0, stalls: 0, stalled: 0 })
  }
  await wait(8_000)
  const t0 = Date.now()
  for (const s of subs) {
    s.a = (await video(s.p, pub.userId))!
    s.frames = s.a.framesDecoded ?? 0
    s.at = t0
    s.net.loss = LOSS
    s.net.plis = []
    if (CUT) for (const at of [5_000, 25_000, 45_000]) { setTimeout(() => { s.net.cut = true }, at); setTimeout(() => { s.net.cut = false }, at + CUT) }
  }
  subs.at(-1)!.net.hold = HOLD
  const da = await drops()
  let refused = da.rtx_wait_key
  const refusedAt: number[] = []
  while (Date.now() - t0 < SECS * 1_000) {
    const [d] = await Promise.all([drops(), keys.poll(), ...subs.map(async (s) => {
      const f = (await video(s.p, pub.userId))?.framesDecoded ?? 0
      const now = Date.now()
      if (f === s.frames) return
      const gap = now - s.at
      s.longest = Math.max(s.longest, gap)
      if (gap > 400) { s.stalls += 1; s.stalled += gap }
      s.frames = f
      s.at = now
    })])
    if (d.rtx_wait_key > refused) refusedAt.push(Date.now())
    refused = d.rtx_wait_key
    await wait(60)
  }
  const db = await drops()
  const go = sent(t0 - 2_000)
  // 재전송이 막힌 토막 — 거절이 1초 안에 이어진 길이(줄을 가리지 않는다 — 방 전체 계수다)
  const spans: number[] = []
  let [from, prev] = [-1, -1]
  for (const r of refusedAt) {
    if (from < 0 || r - prev > 1_000) { if (from >= 0) spans.push(prev - from); from = r }
    prev = r
  }
  if (from >= 0) spans.push(prev - from)
  for (const [i, s] of subs.entries()) {
    const b = (await video(s.p, pub.userId))!
    const [a, plis] = [s.a, s.net.plis.filter((x) => x <= t0 + SECS * 1_000)]
    const tail = Date.now() - s.at
    if (tail > 400) { s.stalls += 1; s.stalled += tail; s.longest = Math.max(s.longest, tail) }
    report({
      ...head, subs: SUBS, sub: i, secs: SECS,
      stallMs: s.stalled, stalls: s.stalls, longest: s.longest, freezeMs: Math.round(((b.freezeMs ?? 0) - (a.freezeMs ?? 0)) * 1_000), freezes: (b.freezeCount ?? 0) - (a.freezeCount ?? 0),
      fps: +(((b.framesDecoded ?? 0) - (a.framesDecoded ?? 0)) / SECS).toFixed(1), nack: (b.nackCount ?? 0) - (a.nackCount ?? 0), pli: (b.pliCount ?? 0) - (a.pliCount ?? 0),
      pliSeen: plis.length, crossed: crossed(plis, go, keys.at), lost: (b.packetsLost ?? 0) - (a.packetsLost ?? 0), dropped: s.net.dropped,
      room: { pliSent: go.filter((g) => g >= t0).length, throttled: db.pli_throttled - da.pli_throttled, waitKey: db.rtx_wait_key - da.rtx_wait_key, blockedMs: spans.reduce((x, y) => x + y, 0), blockedMax: Math.max(0, ...spans), keys: keys.at.filter((k) => k >= t0).length },
    })
    expect(s.net.passed, '중계가 받는 영상을 본다').toBeGreaterThan(100)
  }
})
