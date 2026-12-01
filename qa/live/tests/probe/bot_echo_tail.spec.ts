// author: kodeholic (powered by Claude)
// ★실측(probe) — 에코 봇 되울림 끝의 듣는 쪽 메움(context 202612/20261201a D-C1). 판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe).
//   말 둘을 판마다 번갈아 돌린다: `quiet`(소리를 끄는 같은 걸음에 손을 뗌 — 말끝 동안 무음 · 봇이 받은 말이 DTX 표지로 끝난다)
//   · `cut`(소리를 켠 채 손을 뗌 — 말끝 동안에도 소리 · 봇이 받은 말이 소리 한가운데서 끝난다 · 데모 실기에서 말끝 없이 놓던 폰과 같은 꼴).
//   · `pause`(1초 · 쉼 600ms · 1초 — 본문 안 DTX 쉼 뒤 다시 말할 때의 메움) · 대조군 PTT-PAUSE-CONTROL(사람 → 사람 같은 꼴 — 은닉 계수의 바닥). 고를 말은 OX_TAIL_HOW(쉼표).
//   잰 것: 되울림 동안 · 뒤 1초의 소리 있는 메움(getStats 은닉 − 조용한 은닉) · 40ms 창마다 실제 소리 크기(`totalAudioEnergy` 차)로 센 소리 길이 · 받은 마지막 여덟 프레임의 크기 · 첫 바이트(TOC).
//   봇 꼬리의 꼴은 이 탐침이 바꾸지 않는다 — 같은 탐침을 봇 꼬리가 다른 판끼리 돌려 견준다. 판 수 OX_TAIL_N · 원자료 OX_TAIL_OUT(JSON 줄).
import { appendFileSync } from 'node:fs'
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat, msOf } from '../../fixtures/delta.js'

const N = Number(process.env.OX_TAIL_N ?? '3')
const OUT = process.env.OX_TAIL_OUT ?? ''
const LABEL = process.env.OX_TAIL_LABEL ?? ''
const TALK_MS = 1_000
const HOWS = (process.env.OX_TAIL_HOW ?? 'quiet,cut').split(',') as ('quiet' | 'cut' | 'pause')[]
const PAUSE = [1_000, -600, 1_000]

const S = new Scope('bot_echo_tail')
test.afterEach(async () => { await S.teardown() })

interface Frame { dir: 'tx' | 'rx'; kind: 'audio' | 'video'; seq: number | null; bytes: number; b0: number | null; at: number }
interface Who { userId: string; participantType: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)
const slotStat = async (p: Participant): Promise<TrackStat> => {
  const s = (await p.call<TrackStat[]>('trackStats')).find((t) => t.id.startsWith('ptt-') && t.kind === 'audio')
  if (!s) throw new Error('무전 슬롯 오디오가 없다')
  return s
}
const voiced = (s: TrackStat): number => (s.concealed ?? 0) - (s.silentConcealed ?? 0)

test('BOT-ECHO-TAIL 되울림 끝 메움 — 조용해진 뒤 뗌 · 소리 도중 뗌 · 쉼 낀 말', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-8①' } }, async ({ browser }) => {
  test.setTimeout(60_000 + N * HOWS.length * 14_000)
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('U01'), frameTap: true })
  const made = await createBotRoom(me.userId)
  expect(made.status).toBe(201)
  const room = made.body.room_id!
  await me.call('join', room, 'talk')
  await expect.poll(() => botOf(me, room), { timeout: 15_000 }).not.toBeNull()
  const bot = (await botOf(me, room))!
  await me.call('pttEnableTone', room)
  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < N; i++) {
    for (const how of HOWS) {
      await me.call('takeFrames')
      const liftFloor = await me.call<number>('now')
      await me.call('press', room)
      await expect.poll(() => phase(me, room), { timeout: 3_000 }).toBe('has_permission')
      const parts = how === 'pause' ? PAUSE : [TALK_MS]
      for (const x of parts) { if (x > 0) { await me.call('toneOn'); await wait(x) } else { await me.call('toneOff'); await wait(-x) } }
      const talked = parts.reduce((a, x) => a + Math.abs(x), 0) + (how === 'cut' ? 300 : 0)
      if (how !== 'cut') await me.call('toneOffRelease', room)
      else { await me.call('release', room); await me.call('toneOff') }
      await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('no_permission')
      await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [50] }).toBe(bot)
      // 되울림 동안 · 뒤 1초를 40ms 마다 떠 시각선을 만든다 — 은닉 분류와 실제 소리 크기를 따로 본다
      const line: { t: number; s: TrackStat }[] = []
      let endAt: number | null = null
      for (;;) {
        line.push({ t: Date.now(), s: await slotStat(me) })
        if (endAt === null && (await me.call<string | null>('speaker', room)) === null) endAt = Date.now()
        if (endAt !== null && Date.now() - endAt > 1_000) break
        if (line.length > 400) break
        await wait(40)
      }
      const frames = await me.call<Frame[]>('takeFrames')
      const rx = frames.filter((f) => f.dir === 'rx' && f.kind === 'audio' && f.at > liftFloor).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.at - b.at)
      const first = line[0]!.s
      const mid = (line.find((x) => x.t >= line[0]!.t + talked - 300) ?? line[line.length - 1]!).s
      const last = line[line.length - 1]!.s
      const lv: { dt: number; level: number }[] = []
      for (let k = 1; k < line.length; k++) {
        const dE = (line[k]!.s.energy ?? 0) - (line[k - 1]!.s.energy ?? 0)
        const dD = (line[k]!.s.energyDur ?? 0) - (line[k - 1]!.s.energyDur ?? 0)
        if (dD > 0) lv.push({ dt: dD * 1000, level: Math.sqrt(Math.max(0, dE) / dD) })
      }
      const loud = lv.map((x) => x.level).sort((a, b) => b - a)
      const ref = loud[Math.floor(loud.length * 0.1)] ?? 0
      const soundMs = Math.round(lv.filter((x) => ref > 0 && x.level >= ref * 0.1).reduce((a, x) => a + x.dt, 0))
      const row = {
        label: LABEL, round: i, how,
        voicedMs: msOf(voiced(last) - voiced(first)),
        bodyVoicedMs: msOf(voiced(mid) - voiced(first)),
        tailVoicedMs: msOf(voiced(last) - voiced(mid)),
        // 실제 소리 길이 — 40ms 창마다 크기(√(에너지 차 / 길이 차)) · 큰 쪽 10 % 자리 크기의 −20dB 이상인 창의 길이 합
        soundMs, refLevel: Math.round(ref * 1000) / 1000,
        tailLevels: lv.slice(-30).map((x) => Math.round(x.level * 1000)),
        last8: rx.slice(-8).map((f) => `${f.bytes}${f.b0 === null ? '' : ':' + f.b0.toString(16)}`),
        rx: rx.length,
      }
      rows.push(row)
      process.stdout.write(`  [bot_echo_tail] ${JSON.stringify(row)}\n`)
      if (OUT) appendFileSync(OUT, JSON.stringify(row) + '\n')
      await wait(500)
    }
  }
  test.info().annotations.push({ type: 'measure', description: JSON.stringify(rows) })
})

// ★대조군 — 사람 → 사람(같은 기계 · 같은 말 꼴). 쉼이 낀 말(1초 · 쉼 600ms · 1초)의 본문 소리 있는 메움을 듣는 쪽에서 잰다(D-C2 가름 — 봇 되울림에만 나는가).
test('PTT-PAUSE-CONTROL 사람끼리 쉼 낀 말 본문 메움', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-6③' } }, async ({ browser }) => {
  test.setTimeout(60_000 + N * 8_000)
  const ROOM = S.room('ctl')
  await ensureRoom(ROOM)
  const ctx = await browser.newContext()
  const a = await S.open(ctx, { userId: S.user('A') })
  await a.call('join', ROOM, 'talk')
  await a.call('pttEnableTone', ROOM)
  const b = await S.open(ctx, { userId: S.user('B') })
  await b.call('join', ROOM, 'listen')
  await expect.poll(() => b.call<TrackStat[]>('trackStats').then((x) => x.some((t) => t.id.startsWith('ptt-')))).toBe(true)
  for (let i = 0; i < N; i++) {
    await a.call('press', ROOM)
    await expect.poll(() => phase(a, ROOM), { timeout: 3_000 }).toBe('has_permission')
    await wait(400)
    await a.call('toneOn')
    await wait(300)
    const s0 = await slotStat(b)
    await wait(700)
    await a.call('toneOff')
    await wait(600)
    await a.call('toneOn')
    await wait(1_000)
    const sBody = await slotStat(b)
    await a.call('toneOffRelease', ROOM)
    await expect.poll(() => phase(a, ROOM), { timeout: 5_000 }).toBe('no_permission')
    await wait(1_000)
    const s1 = await slotStat(b)
    const row = { label: LABEL, round: i, how: 'human-pause', bodyVoicedMs: msOf(voiced(sBody) - voiced(s0)), tailVoicedMs: msOf(voiced(s1) - voiced(sBody)) }
    process.stdout.write(`  [bot_echo_tail] ${JSON.stringify(row)}\n`)
    if (OUT) appendFileSync(OUT, JSON.stringify(row) + '\n')
    await wait(500)
  }
})
