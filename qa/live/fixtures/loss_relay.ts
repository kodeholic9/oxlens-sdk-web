// author: kodeholic (powered by Claude)
// ★손실 장치 — 사용자 공간 UDP 중계. 받는 문맥의 초기 스크립트가 서버 후보 포트를 +SHIFT 로 고쳐 이 중계를 지나게 한다.
//   RTP 머리(SSRC · seq)는 SRTP 에서도 평문이다. 중계는 시드 고정 무작위로 그 방향의 RTP 를 버린다(RTCP · STUN · DTLS 는 그대로).
//   방향: down = 서버 → 그 문맥 · up = 그 문맥 → 서버. 쓰는 곳 — tests/red_loss.spec.ts(정규) · tests/probe/red_down_loss.spec.ts(탐침) · context 202612/20261215a.
import dgram from 'node:dgram'
import type { Browser, BrowserContext } from '@playwright/test'

export const SHIFT = 10_000
export function isRtp(b: Buffer): boolean {
  return b.length >= 12 && b[0]! >= 128 && b[0]! <= 191 && !(b[1]! >= 192 && b[1]! <= 223)
}

/** 결정적 난수(mulberry32) — 판마다 같은 버림 차례 */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class Relay {
  constructor(private seed: number) {}

  private fronts = new Map<string, dgram.Socket>()
  rate = 0
  dir: 'down' | 'up' = 'down'
  /** 켜면 종류 · 방향을 가리지 않고 다 버린다 — UDP 길만 막힌 망(WS 는 산다) */
  cut = false
  private rnd = rng(0)
  dropped = 0
  passed = 0
  len = { up: [0, 0], down: [0, 0] } as Record<'up' | 'down', [number, number]>
  kinds = new Map<string, number>()

  reset(rate: number, dir: 'down' | 'up'): void {
    this.rate = rate
    this.dir = dir
    this.rnd = rng(this.seed)
    this.dropped = 0
    this.passed = 0
    this.len = { up: [0, 0], down: [0, 0] }
    this.kinds = new Map()
  }

  private keep(m: Buffer, dir: 'down' | 'up'): boolean {
    if (this.cut) return false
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
    this.fronts.clear()
  }
}

/** 서버 후보를 relay 로 돌리는 문맥 */
export async function viaRelay(browser: Browser, relay: Relay): Promise<BrowserContext> {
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
