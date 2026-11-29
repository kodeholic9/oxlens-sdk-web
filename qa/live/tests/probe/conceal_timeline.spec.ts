// author: kodeholic (powered by Claude)
// ★실측(probe) — `ONEPC-04` 재협상 창 은닉 44ms(context 202611/20261128c · 20261129)의 시각선.
//   ONEPC-04 와 같은 사건(보내기 증설 · 화면공유 증설 · 받기 증설)을 같은 꼴로 치되, 2초 창 차분 대신
//   ★20ms 마다 받는 쪽 A 의 inbound audio(도착 · 은닉 · 지터 버퍼)와 보내는 쪽 B 의 outbound audio(송신 계수)를 적고,
//   SDP 적용 · 장치 획득 시각을 같은 시계(Date.now)로 남긴다. 모드는 OX_CONCEAL_MODE(1pc | 2pc) · 판 수는 OX_CONCEAL_N.
//   판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe). 원자료는 OX_CONCEAL_OUT(JSON 줄)에 판마다 한 줄.
import { appendFileSync } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { chromium, test } from '@playwright/test'
import { roomPairFor } from '../../fixtures/env.js'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'

const MODE = (process.env.OX_CONCEAL_MODE ?? '1pc') as '1pc' | '2pc'
const N = Number(process.env.OX_CONCEAL_N ?? '10')
const OUT = process.env.OX_CONCEAL_OUT ?? ''
const SAME_CONTEXT = process.env.OX_CONCEAL_SPLIT !== '1'
// ★0 이면 20ms 표본기를 끄고 창 경계에서만 읽는다(ONEPC-04 와 같은 흔듦) · OX_CONCEAL_EVLOG 가 있으면 크로뮴 RTC 이벤트 로그(패킷마다 시각)를 그 폴더에
const SAMPLE = process.env.OX_CONCEAL_SAMPLE !== '0'
const EVLOG = process.env.OX_CONCEAL_EVLOG ?? ''
const MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
  '--auto-select-desktop-capture-source=Entire screen', '--allow-http-screen-capture']

const S = new Scope('cprobe')
test.afterEach(async () => { await S.teardown() })

const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 페이지가 뜨기 전에 — 연결 손잡이 · SDP · 장치 획득 시각. 값은 바꾸지 않는다. */
const INSTRUMENT = () => {
  const w = window as unknown as { __pcs: RTCPeerConnection[]; __ev: unknown[]; __rows: unknown[]; __stop?: boolean }
  w.__pcs = []
  w.__ev = []
  w.__rows = []
  const Native = window.RTCPeerConnection
  const Wrapped = function (this: unknown, cfg?: RTCConfiguration) {
    const pc = new Native(cfg)
    w.__pcs.push(pc)
    w.__ev.push({ t: Date.now(), ev: 'pc_new', n: w.__pcs.length })
    return pc
  } as unknown as typeof RTCPeerConnection
  Wrapped.prototype = Native.prototype
  window.RTCPeerConnection = Wrapped
  const P = Native.prototype
  const timed = (obj: Record<string, unknown>, name: string) => {
    const f = obj[name] as (...a: unknown[]) => Promise<unknown>
    obj[name] = async function (this: unknown, ...a: unknown[]) {
      const t0 = Date.now()
      const d = a[0] as { type?: string } | undefined
      try { return await f.apply(this, a) } finally {
        w.__ev.push({ t: t0, t1: Date.now(), ev: name, type: d?.type ?? null, pc: w.__pcs.indexOf(this as RTCPeerConnection) })
      }
    }
  }
  timed(P as unknown as Record<string, unknown>, 'setLocalDescription')
  timed(P as unknown as Record<string, unknown>, 'setRemoteDescription')
  timed(P as unknown as Record<string, unknown>, 'createOffer')
  timed(navigator.mediaDevices as unknown as Record<string, unknown>, 'getUserMedia')
  timed(navigator.mediaDevices as unknown as Record<string, unknown>, 'getDisplayMedia')
}

/** 20ms 표본기 — 산 연결마다 audio inbound · outbound 한 줄씩. */
const SAMPLER = async () => {
  const w = window as unknown as { __pcs: RTCPeerConnection[]; __rows: unknown[]; __stop?: boolean }
  w.__stop = false
  w.__rows = []
  const tick = async () => {
    const t = Date.now()
    for (const [i, pc] of w.__pcs.entries()) {
      if (pc.signalingState === 'closed') continue
      for (const r of (await pc.getStats()).values()) {
        if (r.kind !== 'audio') continue
        if (r.type === 'inbound-rtp') {
          w.__rows.push({ t, pc: i, d: 'in', ssrc: r.ssrc, pr: r.packetsReceived, lp: r.lastPacketReceivedTimestamp ?? null,
            cs: r.concealedSamples, scs: r.silentConcealedSamples, ce: r.concealmentEvents, tsr: r.totalSamplesReceived,
            jbd: r.jitterBufferDelay, jbt: r.jitterBufferTargetDelay, jbe: r.jitterBufferEmittedCount,
            lost: r.packetsLost, jit: r.jitter, ins: r.insertedSamplesForDeceleration, rem: r.removedSamplesForAcceleration })
        } else if (r.type === 'outbound-rtp') {
          w.__rows.push({ t, pc: i, d: 'out', ssrc: r.ssrc, ps: r.packetsSent, bs: r.bytesSent })
        }
      }
    }
  }
  const loop = async () => {
    while (!w.__stop) {
      const t0 = performance.now()
      await tick()
      const left = 20 - (performance.now() - t0)
      await new Promise((r) => setTimeout(r, left > 0 ? left : 0))
    }
  }
  void loop()
}

const mark = (p: Participant, ev: string) => p.page.evaluate((e) => {
  (window as unknown as { __ev: unknown[] }).__ev.push({ t: Date.now(), ev: e })
}, ev)

test(`CONCEAL-TL ${MODE} × ${N} — 재협상 창의 은닉 시각선`, { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-1PC-1④' } }, async ({ browser: shared }) => {
  test.setTimeout(N * 60_000 + 30_000)
  if (EVLOG) mkdirSync(EVLOG, { recursive: true })
  const browser = EVLOG ? await chromium.launch({ channel: 'chromium', args: [...MEDIA, `--webrtc-event-logging=${EVLOG}`] }) : shared
  const stamp = Date.now()
  for (let i = 0; i < N; i++) {
    const [R1, R2] = await roomPairFor(`cprobe_${MODE}_${stamp % 100000}_${i}`, 'same')
    await ensureRoom(R1)
    await ensureRoom(R2)
    const ctxA = await browser.newContext()
    const ctxB = SAME_CONTEXT ? ctxA : await browser.newContext()
    await ctxA.addInitScript(INSTRUMENT)
    if (!SAME_CONTEXT) await ctxB.addInitScript(INSTRUMENT)
    const a = await S.open(ctxA, { userId: S.user(`A${i}`), pcMode: MODE })
    const b = await S.open(ctxB, { userId: S.user(`B${i}`), pcMode: MODE })
    await a.call('join', R1, 'talk')
    await b.call('join', R1, 'talk')
    await b.call('enableMic')
    await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0).toBeGreaterThan(50)
    await wait(1_000)
    if (SAMPLE) for (const p of [a, b]) await p.page.evaluate(SAMPLER)
    const edges: { w: string; at: number; s0: TrackStat; s1: TrackStat }[] = []
    const windows: [string, () => Promise<unknown>][] = [
      ['base', async () => undefined],
      ['camera', () => a.call('enableCamera')],
      ['screen', () => a.call('enableScreen')],
      ['listen', () => a.call('join', R2, 'listen')],
    ]
    for (const [what, fire] of windows) {
      const s0 = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!
      await mark(a, `w_${what}`)
      const at = Date.now()
      const fired = fire()
      await wait(2_000)
      await fired
      await mark(a, `w_${what}_end`)
      const s1 = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!
      edges.push({ w: what, at, s0, s1 })
    }
    if (EVLOG) await wait(6_000)
    const conceal = edges.map((e) => [e.w, Math.round((((e.s1.concealed ?? 0) - (e.s0.concealed ?? 0)) / 48) * 10) / 10] as const)
    const pull = (p: Participant) => p.page.evaluate(() => {
      const w = window as unknown as { __ev: unknown[]; __rows: unknown[]; __stop?: boolean }
      w.__stop = true
      return { ev: w.__ev, rows: w.__rows }
    })
    const A = await pull(a)
    const B = await pull(b)
    const line = { mode: MODE, same_context: SAME_CONTEXT, sample: SAMPLE, i, rooms: [R1, R2], users: [S.user(`A${i}`), S.user(`B${i}`)], conceal, edges: edges.map((e) => ({ w: e.w, at: e.at })), A, B }
    if (OUT) appendFileSync(OUT, JSON.stringify(line) + '\n')
    process.stdout.write(`  [conceal ${MODE} ${i}] ${conceal.map(([w, m]) => `${w} ${m}ms`).join(' · ')}${conceal.some(([, m]) => m > 10) ? '  ★HIT' : ''}\n`)
    await S.teardown()
    if (!SAME_CONTEXT) await ctxB.close()
    await ctxA.close()
  }
  if (EVLOG) await browser.close()
})
