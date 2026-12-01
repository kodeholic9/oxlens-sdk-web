// author: kodeholic (powered by Claude)
// spec: 정:IMPL-OPS-BOT-UNIT 「에코 — 영상」 · S-sym-IMPL-OPS-BOT-UNIT-20 · SDK:RULE-PLAT-SERVER 송신 시계 · K-sym-RULE-PLAT-SERVER-2 · model: claude-opus-5-5
// ★실측 탐침(게이트 밖) — 사람 → 봇 구간이 흔들릴 때 봇이 되돌린 영상이 고르게 그려지는가(202612/20261201a J99).
//   부장님 폰 실기(20261201 22시 · Chrome 158 · 와이파이): 내 카메라 mediaTime 간격 p95 33.4ms · 되돌린 영상 p95 101ms · 그려진 22.3fps.
//   폰 업링크 흔들림을 사람 송신 변환에서 만든다(qa `frameTap.txJitter` — 보내는 영상 프레임을 확률 p 로 min~max ms 묶었다 한꺼번에 · RTP 시각은 찍은 때 그대로).
//   잰 것: 되돌린 영상 요소의 requestVideoFrameCallback — mediaTime 간격 p50 · p95 · 최대 · 66ms 넘는 간격 수 · 그려진 fps / 보낸 fps(송신 변환을 지난 프레임 수) · 돌아온 프레임 RTP 시각 간격 p95.
//   판정: 흔든 판에서도 되돌린 영상 mediaTime 간격 p95 ≤ 사람 카메라가 찍은 RTP 시각 간격 p95 + 5ms · 그려진 fps ≥ 보낸 fps 의 90% — 봇이 RTP 시각을 받은 때로 지으면(옛 J30) 흔들림이 시각에 새겨져 빨강.
//   (헤드리스 크로뮴 가짜 카메라는 부하에 따라 20~30fps 로 인코딩한다 — 절대 33ms 가 아니라 보낸 간격에 견준다)
//   손잡이: OX_VCLOCK_JITTER=0 이면 흔들지 않는 대조 판 · `p,min,max,small` 로 흔듦 꼴을 바꾼다(기본 0.3,10,45,4 — 프레임 30% 를 10~45ms 늦춤 · 0.15,40,100,4 처럼 한 프레임 간격을 넘게 묶으면 봇까지 오는 길에서 프레임이 빠진다 — 202612/20261201a D-C5).
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'

const S = new Scope('bot_echo_vclock')
const JITTER = process.env.OX_VCLOCK_JITTER !== '0'
const [JP, JMIN, JMAX, JSMALL] = (process.env.OX_VCLOCK_JITTER && process.env.OX_VCLOCK_JITTER !== '0' ? process.env.OX_VCLOCK_JITTER : '0.3,10,45,4').split(',').map(Number)
const WINDOW_MS = 8_000

test.afterEach(async () => { await S.teardown() })

interface Who { userId: string; participantType: string }
interface Frame { dir: 'tx' | 'rx'; kind: 'audio' | 'video'; ssrc: number | null; ts: number | null; at: number; h: number }
interface Painted { now: number; mediaTime: number; presented: number }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pct = (xs: number[], q: number): number => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * (a.length - 1) + 0.5))]! : NaN }
const r1 = (x: number): number => Math.round(x * 10) / 10
const gaps = (xs: number[]): number[] => xs.slice(1).map((x, i) => x - xs[i]!)

test('BOT-ECHO-VCLOCK 사람 → 봇 구간이 흔들려도 되돌린 영상의 mediaTime 간격이 고르다', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-20 · K-sym-RULE-PLAT-SERVER-2 · 정:IMPL-OPS-BOT-UNIT · SDK:RULE-PLAT-SERVER' } }, async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext()
  const me: Participant = await S.open(ctx, { userId: S.user('U01'), frameTap: JITTER ? { txJitter: { p: JP!, min: JMIN!, max: JMAX!, small: JSMALL! } } : true })
  const made = await createBotRoom(me.userId)
  expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
  const room = made.body.room_id!
  await me.call('join', room, 'talk')
  let bot: string | null = null
  await expect.poll(async () => (bot = (await me.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null), { timeout: 15_000 }).not.toBeNull()
  await me.call('enableCamera', { simulcast: false })
  let track: string | null = null
  await expect.poll(async () => {
    track ??= (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === bot)?.id ?? null
    return track ? ((await me.call<TrackStat[]>('trackStats')).find((t) => t.id === track)?.framesDecoded ?? 0) : 0
  }, { timeout: 30_000, message: '되돌린 영상이 디코딩된다' }).toBeGreaterThan(30)
  await wait(2_000)
  await me.call('takeFrames')
  const st0 = (await me.call<TrackStat[]>('trackStats')).find((t) => t.id === track)!
  const enc0 = (await me.call<{ framesEncoded: number | null; framesSent: number | null }[]>('encodings'))[0]
  const painted = await me.call<Painted[] | null>('frameTimes', track, WINDOW_MS)
  const fs = await me.call<Frame[]>('takeFrames')
  const st1 = (await me.call<TrackStat[]>('trackStats')).find((t) => t.id === track)!
  const enc1 = (await me.call<{ framesEncoded: number | null; framesSent: number | null }[]>('encodings'))[0]
  expect(painted, 'requestVideoFrameCallback 이 돈다').not.toBeNull()
  const p = painted!
  const span = (p[p.length - 1]!.now - p[0]!.now) / 1000
  const mt = gaps(p.map((x) => x.mediaTime * 1000))
  const paintFps = (p.length - 1) / span
  const tx = fs.filter((f) => f.dir === 'tx' && f.kind === 'video')
  const rx = fs.filter((f) => f.dir === 'rx' && f.kind === 'video' && f.ts !== null).sort((a, b) => a.at - b.at)
  const sentFps = tx.length / (WINDOW_MS / 1000)
  const txH = new Set(tx.map((f) => f.h))
  const rxH = new Set(rx.map((f) => f.h))
  const rxTs = gaps(rx.map((f) => f.ts!)).map((d) => ((d + 2 ** 32) % 2 ** 32) / 90)
  const txTs = gaps(tx.map((f) => f.ts!)).map((d) => ((d + 2 ** 32) % 2 ** 32) / 90)
  const row = {
    흔듦: JITTER, 보낸fps: r1(sentFps), 그려진fps: r1(paintFps), 보낸프레임: tx.length, 돌아온프레임: rx.length, 돌아온중보낸것: rx.filter((f) => txH.has(f.h)).length, 인코딩: (enc1?.framesEncoded ?? 0) - (enc0?.framesEncoded ?? 0), 보냄outbound: (enc1?.framesSent ?? 0) - (enc0?.framesSent ?? 0), 받은패킷: (st1.packets ?? 0) - (st0.packets ?? 0), 디코딩: (st1.framesDecoded ?? 0) - (st0.framesDecoded ?? 0), nack: (st1.nackCount ?? 0) - (st0.nackCount ?? 0), 빠진보낸프레임: tx.map((f, i) => (rxH.has(f.h) ? '' : i)).filter((x) => x !== '').join(','),
    mediaTime간격: { p50: r1(pct(mt, 0.5)), p95: r1(pct(mt, 0.95)), max: r1(Math.max(...mt)), over66: mt.filter((g) => g > 66).length, n: mt.length },
    보낸RTP간격p95: r1(pct(txTs, 0.95)), 돌아온RTP간격: { p50: r1(pct(rxTs, 0.5)), p95: r1(pct(rxTs, 0.95)), max: r1(Math.max(...rxTs)) },
  }
  process.stdout.write(`\n  [bot_echo_vclock] ${JSON.stringify(row)}\n`)
  expect.soft(pct(mt, 0.95), '되돌린 영상 mediaTime 간격 p95 ≤ 보낸 RTP 시각 간격 p95 + 5ms').toBeLessThanOrEqual(pct(txTs, 0.95) + 5)
  expect.soft(paintFps, '그려진 fps ≥ 보낸 fps 의 90%').toBeGreaterThanOrEqual(0.9 * sentFps)
})
