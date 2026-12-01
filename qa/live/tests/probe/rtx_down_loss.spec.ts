// author: kodeholic (powered by Claude)
// ★실측 탐침(게이트 밖) — 다운링크 영상 패킷을 잃었을 때 서버 재전송(RTX)으로 멈춤 없이 이어지는가(202612/20261201a J105~J108).
//   부장님 폰 실기(20261201 21:42 · 21:43 · 21:58 · 20261202 06:03 · S23 FE Chrome 158 · MediaCodec H264): 에코 봇이 되돌린 영상이 와이파이 손실 뒤 3초씩 멈춤 —
//   서버는 NACK 받은 만큼 재전송했다. 이 탐침은 그 손실을 폰 없이 데스크톱 크로뮴 · 크롬에 넣는다.
//   손실 장치 = 이 파일 안의 UDP 중계(사용자 공간 · 관리자 권한 없음): 받는 쪽 문맥의 초기 스크립트가 서버 후보 `IP 포트` 를 `IP 포트+10000` 으로 고쳐
//   중계를 지나게 하고(처음 볼 때 중계가 그 포트에 선다), `drop(N)` 이 서버 → 브라우저 방향에서 지난 1초 큰 패킷이 가장 많은 SSRC(= 받는 영상 줄)의
//   다음 N 패킷을 버린다. RTP 머리(SSRC · seq)는 SRTP 에서도 평문이다. 브라우저 → 서버 방향은 그대로.
//   갈래: OX_RTXP_MODE=echo(봇 방 — 봇이 되돌린 트랙) | direct(보통 방 — 다른 사람 트랙) · OX_RTXP_TAP=1(받는 쪽 SDK 프레임 통과 변환 켬 — 기본) | 0(끔)
//   · OX_RTXP_DROP(버릴 수 · 기본 12) · OX_RTXP_ROUNDS(기본 3) · OX_RTXP_SIM=1(사람 시뮬캐스트) · OX_RTXP_CAM(가짜 카메라 y4m) · OX_RTXP_TRIALS(필드 트라이얼)
//   · OX_RTXP_CHANNEL=chrome(설치된 크롬) · OX_RTXP_HEADED=1(창 — 맥 하드웨어 디코더)
//   · OX_RTXP_EAT_RTX=1(갈래B — 버린 뒤 4초 동안 다른 큰 패킷(= 재전송)도 버림: 복구 못 하는 손실 → 멈춤 · PLI 가 보여야 탐침이 산 것).
//   잰 것: 버림마다 framesDecoded 가 멎은 가장 긴 길이(100ms 표본) · nackCount · pliCount · freezeCount Δ · 중계가 본 재전송 수 · 디코더 구현.
import { test } from '@playwright/test'
import dgram from 'node:dgram'
import { Participant, Scope, createBotRoom, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'

const S = new Scope('rtx_down_loss')
const MODE = process.env.OX_RTXP_MODE ?? 'echo'
const TAP = process.env.OX_RTXP_TAP !== '0'
const DROP = Number(process.env.OX_RTXP_DROP ?? '12')
const ROUNDS = Number(process.env.OX_RTXP_ROUNDS ?? '3')
const TRIALS = process.env.OX_RTXP_TRIALS ?? ''
const CAM = process.env.OX_RTXP_CAM ?? ''
const EXTRA = [...(TRIALS ? [`--force-fieldtrials=${TRIALS}`] : []), ...(CAM ? [`--use-file-for-fake-video-capture=${CAM}`] : [])]
const HEADED = process.env.OX_RTXP_HEADED === '1'
const CHANNEL = process.env.OX_RTXP_CHANNEL ?? ''
const EAT_RTX = process.env.OX_RTXP_EAT_RTX === '1'
if (EXTRA.length || HEADED || CHANNEL) test.use({ headless: !HEADED, ...(CHANNEL ? { channel: CHANNEL } : {}), launchOptions: { args: [...CHROMIUM_MEDIA, ...EXTRA] } })

interface Who { userId: string; participantType: string }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SHIFT = 10_000

/** RTP 머리 — RTCP(PT 192~223) · STUN · DTLS 는 null */
function rtpHead(b: Buffer): { ssrc: number; seq: number } | null {
  if (b.length < 12 || b[0]! < 128 || b[0]! > 191 || (b[1]! >= 192 && b[1]! <= 223)) return null
  return { ssrc: b.readUInt32BE(8), seq: b.readUInt16BE(2) }
}

class Relay {
  private fronts = new Map<string, dgram.Socket>()
  private recent: { at: number; ssrc: number }[] = []
  private target: number | null = null
  private left = 0
  private watchUntil = 0
  dropped: number[] = []
  others = 0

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
        up.on('message', (m) => { if (this.pass(m)) front.send(m, from.port, from.address) })
        up.bind(0, ip)
        ups.set(id, up)
      }
      up.send(msg, port, ip)
    })
    await new Promise<void>((res) => front.bind(port + SHIFT, ip, () => res()))
    this.fronts.set(key, front)
  }

  private pass(m: Buffer): boolean {
    const h = rtpHead(m)
    if (!h) return true
    const now = Date.now()
    if (m.length > 200) this.recent.push({ at: now, ssrc: h.ssrc })
    while (this.recent.length && now - this.recent[0]!.at > 1_000) this.recent.shift()
    if (this.left > 0 && h.ssrc === this.target) {
      this.left -= 1
      this.dropped.push(h.seq)
      if (this.left === 0) this.watchUntil = now + (EAT_RTX ? 4_000 : 1_000)
      return false
    }
    if (now < this.watchUntil && h.ssrc !== this.target && m.length > 200) {
      this.others += 1
      if (EAT_RTX) return false
    }
    return true
  }

  /** 받는 영상 줄(지난 1초 큰 패킷이 가장 많은 SSRC)의 다음 n 패킷을 버린다 */
  arm(n: number): number | null {
    const count = new Map<number, number>()
    for (const r of this.recent) count.set(r.ssrc, (count.get(r.ssrc) ?? 0) + 1)
    const top = [...count].sort((a, b) => b[1] - a[1])[0]
    this.target = top ? top[0] : null
    this.left = top ? n : 0
    this.dropped = []
    this.others = 0
    return this.target
  }

  close(): void {
    for (const s of this.fronts.values()) s.close()
  }
}

const relay = new Relay()
test.afterEach(async () => { await S.teardown(); relay.close() })

async function stallAfterDrop(p: Participant, track: string): Promise<Record<string, number>> {
  const one = async () => (await p.call<TrackStat[]>('trackStats')).find((t) => t.id === track)!
  const a = await one()
  expect(relay.arm(DROP), '중계가 받는 영상 줄을 본다').not.toBeNull()
  let last = a.framesDecoded ?? 0
  let lastAt = Date.now()
  let longest = 0
  const t0 = Date.now()
  while (Date.now() - t0 < 5_000) {
    await wait(100)
    const f = (await one()).framesDecoded ?? 0
    if (f !== last) { longest = Math.max(longest, Date.now() - lastAt); last = f; lastAt = Date.now() }
  }
  longest = Math.max(longest, Date.now() - lastAt)
  const b = await one()
  return {
    stallMs: longest, dropped: relay.dropped.length, rtxSeen: relay.others, decoded: (b.framesDecoded ?? 0) - (a.framesDecoded ?? 0),
    nack: (b.nackCount ?? 0) - (a.nackCount ?? 0), pli: (b.pliCount ?? 0) - (a.pliCount ?? 0), freezes: (b.freezeCount ?? 0) - (a.freezeCount ?? 0),
  }
}

test(`RTX-DOWN-LOSS ${MODE} tap=${TAP ? 1 : 0}`, { annotation: { type: 'spec', description: '정:RULE-RTCP-NACK-DOWN · 정:IMPL-OPS-BOT-UNIT' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const rx = await browser.newContext()
  await rx.exposeBinding('__oxRelay', (_src, ip: string, port: number) => relay.ensure(ip, port))
  await rx.addInitScript(({ shift }) => {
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
  const me = await S.open(rx, { userId: S.user('R01'), adaptiveStream: false, sdkFrameTap: TAP })
  let track: string | null = null
  const decoding = async (from: string | null) => {
    track ??= (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === from)?.id ?? null
    return track ? ((await me.call<TrackStat[]>('trackStats')).find((t) => t.id === track)?.framesDecoded ?? 0) : 0
  }
  if (MODE === 'echo') {
    const made = await createBotRoom(me.userId)
    expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
    const room = made.body.room_id!
    await me.call('join', room, 'talk')
    let bot: string | null = null
    await expect.poll(async () => (bot = (await me.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null), { timeout: 15_000 }).not.toBeNull()
    await me.call('enableCamera', { simulcast: process.env.OX_RTXP_SIM === '1' })
    await expect.poll(() => decoding(bot), { timeout: 30_000, message: '되돌린 영상이 디코딩된다' }).toBeGreaterThan(30)
  } else {
    const room = S.room()
    await ensureRoom(room)
    const pub = await S.open(await browser.newContext(), { userId: S.user('P01') })
    await pub.call('join', room, 'talk')
    await me.call('join', room, 'talk')
    await pub.call('enableCamera', { simulcast: process.env.OX_RTXP_SIM === '1' })
    await expect.poll(() => decoding(pub.userId), { timeout: 30_000, message: '다른 사람 영상이 디코딩된다' }).toBeGreaterThan(30)
  }
  await wait(3_000)
  const rows: Record<string, number>[] = []
  for (let i = 0; i < ROUNDS; i++) {
    rows.push(await stallAfterDrop(me, track!))
    await wait(1_000)
  }
  const pr = await me.call<{ sub_tracks?: { track_id?: string; decoderImplementation?: string }[] }>('probe').catch(() => null)
  const decoder = pr?.sub_tracks?.find((x) => x.track_id === track)?.decoderImplementation ?? null
  process.stdout.write(`\n  [rtx_down_loss] ${JSON.stringify({ mode: MODE, tap: TAP, eatRtx: EAT_RTX, channel: CHANNEL || 'chromium', headed: HEADED, decoder, drop: DROP, rows })}\n`)
})
