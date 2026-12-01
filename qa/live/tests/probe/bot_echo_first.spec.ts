// author: kodeholic (powered by Claude)
// ★실측(probe) — 세션 첫 되울림 본문의 소리 있는 메움(context 202612/20261201a D-C2). 판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe).
//   판마다 새 페이지(새 연결 · 새 지터 버퍼)로 받는 쪽 스트림의 「첫 말」만 잰다:
//   `bot` — 봇 방을 짓고 1초 말 → 되울림(BOT-ECHO-01 의 첫 말과 같은 꼴) · `human` — 사람 → 사람 대조군(듣는 쪽을 판마다 새로 열어 그 스트림의 첫 말).
//   잰 것: 받은 첫 프레임부터 끝까지의 소리 있는 메움(은닉 − 조용한 은닉) 시각선 · 받은 프레임의 도착 시각 대 RTP 시각(늦음 = 도착 간격 − RTP 시각 차 누적) · seq · 크기 · 첫 바이트.
//   ★A/B 손잡이 OX_FIRST_SHIFT — 받는 쪽이 받은 프레임을 지터 버퍼에 넣는 때를 옮긴다(qa frameTap rxShiftMs) · 보낸 쪽이 누구든 같은 늦음이면 같은 메움인지 가른다.
//   고를 쪽은 OX_FIRST_WHO(쉼표) · 판 수 OX_FIRST_N · 원자료 OX_FIRST_OUT(JSON 줄) · 표지 OX_FIRST_LABEL.
import { appendFileSync } from 'node:fs'
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, ensureRoom, expect } from '../../fixtures/scope.js'
import { TrackStat, msOf } from '../../fixtures/delta.js'

const N = Number(process.env.OX_FIRST_N ?? '5')
const OUT = process.env.OX_FIRST_OUT ?? ''
const LABEL = process.env.OX_FIRST_LABEL ?? ''
const WHO = (process.env.OX_FIRST_WHO ?? 'bot').split(',') as ('bot' | 'human')[]
const TALK_MS = 1_000
// 받는 쪽 손잡이 — qa frameTap rxShiftMs(양수 = 첫 프레임 뒤 나머지를 늦춤 · 음수 = 첫 프레임만 붙잡음)
const SHIFT = Number(process.env.OX_FIRST_SHIFT ?? '0')
const TAP = SHIFT ? { rxShiftMs: SHIFT } : true

const S = new Scope('bot_echo_first')
test.afterEach(async () => { await S.teardown() })

interface Frame { dir: 'tx' | 'rx'; kind: 'audio' | 'video'; seq: number | null; ts: number | null; bytes: number; b0: number | null; at: number }
interface Who { userId: string; participantType: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)
const slotStat = async (p: Participant): Promise<TrackStat | null> => (await p.call<TrackStat[]>('trackStats')).find((t) => t.id.startsWith('ptt-') && t.kind === 'audio') ?? null
const voiced = (s: TrackStat | null): number => (s?.concealed ?? 0) - (s?.silentConcealed ?? 0)

/** 받는 쪽 시각선 — 그 말이 끝나고 700ms 뒤까지 떠 둔다 */
async function timeline(p: Participant, done: () => Promise<boolean>): Promise<{ t: number; s: TrackStat | null }[]> {
  const line: { t: number; s: TrackStat | null }[] = []
  let endAt: number | null = null
  for (;;) {
    line.push({ t: await p.call<number>('now'), s: await slotStat(p) })
    if (endAt === null && (await done())) endAt = Date.now()
    if (endAt !== null && Date.now() - endAt > 700) break
    if (line.length > 600) break
    await wait(10)
  }
  return line
}

/** 받은 음성 프레임 · 시각선 → 한 줄 */
function summarize(who: string, round: number, frames: Frame[], line: { t: number; s: TrackStat | null }[], extra: Record<string, unknown>): Record<string, unknown> {
  const rx = frames.filter((f) => f.dir === 'rx' && f.kind === 'audio').sort((a, b) => a.at - b.at)
  const at0 = rx[0]?.at ?? NaN
  const ts0 = rx[0]?.ts ?? 0
  // 늦음 — k 번째 프레임의 (도착 − 첫 도착) − (RTP 시각 − 첫 RTP 시각) · 양수 = 첫 프레임에 견줘 늦게 왔다
  const late = rx.slice(0, 40).map((f) => Math.round(((f.at - at0) - ((f.ts ?? 0) - ts0) / 48) * 10) / 10)
  const v0 = voiced(line[0]?.s ?? null)
  const vLine = line.map((x) => ({ dt: Math.round(x.t - at0), v: msOf(voiced(x.s) - v0), rcv: Math.round(((x.s?.samplesReceived ?? 0) / 48)), ins: msOf(x.s?.inserted ?? 0), rem: msOf(x.s?.removed ?? 0), jbT: x.s?.jbTarget ?? null, jbE: x.s?.jbEmitted ?? null }))
  const firstV = vLine.find((x) => x.v > 0)
  const row = {
    label: LABEL, who, round, shift: SHIFT,
    voicedMs: msOf(voiced(line[line.length - 1]?.s ?? null) - v0),
    firstVoicedAt: firstV?.dt ?? null,
    rx: rx.length,
    first: rx.slice(0, 12).map((f) => `${f.seq}:${f.bytes}:${f.b0 === null ? '' : f.b0.toString(16)}@${Math.round((f.at - at0) * 10) / 10}`),
    late,
    lateMax5: Math.max(...late.slice(1, 6)),
    // 시각선 중 메움이 바뀐 자리 앞뒤만(줄이 길다)
    vSteps: vLine.filter((x, i) => i === 0 || x.v !== vLine[i - 1]!.v || x.ins !== vLine[i - 1]!.ins || x.rem !== vLine[i - 1]!.rem).slice(0, 20),
    ...extra,
  }
  process.stdout.write(`  [bot_echo_first] ${JSON.stringify(row)}\n`)
  if (OUT) appendFileSync(OUT, JSON.stringify(row) + '\n')
  return row
}

test('BOT-ECHO-FIRST 세션 첫 말의 받는 쪽 메움 — 봇 되울림 · 사람끼리 대조군', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-6③' } }, async ({ browser }) => {
  test.setTimeout(60_000 + N * WHO.length * 15_000)
  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < N; i++) {
    for (const who of WHO) {
      const ctx = await browser.newContext()
      if (who === 'bot') {
        const me = await S.open(ctx, { userId: S.user('U01'), frameTap: TAP })
        const made = await createBotRoom(me.userId)
        expect(made.status).toBe(201)
        const room = made.body.room_id!
        await me.call('join', room, 'talk')
        await expect.poll(() => botOf(me, room), { timeout: 15_000 }).not.toBeNull()
        const bot = (await botOf(me, room))!
        await me.call('pttEnableTone', room)
        await me.call('takeFrames')
        await me.call('press', room)
        await expect.poll(() => phase(me, room), { timeout: 3_000 }).toBe('has_permission')
        await me.call('toneOn')
        await wait(TALK_MS)
        const liftAt = await me.call<number>('now')
        await me.call('toneOffRelease', room)
        await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('no_permission')
        await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [10] }).toBe(bot)
        const s0 = await slotStat(me)
        const line = await timeline(me, async () => (await me.call<string | null>('speaker', room)) === null)
        const sBody = line.find((x) => x.t >= line[0]!.t + TALK_MS - 300)?.s ?? null
        const frames = (await me.call<Frame[]>('takeFrames')).filter((f) => f.dir === 'tx' || f.at > liftAt)
        rows.push(summarize(who, i, frames, line, { bodyVoicedMs: msOf(voiced(sBody) - voiced(s0)) }))
      } else {
        const ROOM = S.room('ctl')
        await ensureRoom(ROOM)
        const a = await S.open(ctx, { userId: S.user('A') })
        await a.call('join', ROOM, 'talk')
        await a.call('pttEnableTone', ROOM)
        const b = await S.open(ctx, { userId: S.user('B'), frameTap: TAP })
        await b.call('join', ROOM, 'listen')
        await expect.poll(() => b.call<TrackStat[]>('trackStats').then((x) => x.some((t) => t.id.startsWith('ptt-')))).toBe(true)
        await b.call('takeFrames')
        // 듣는 쪽 시각선은 누르기 전부터 — 말하는 쪽이 놓고 화자가 빌 때까지 + 700ms
        let released = false
        const tl = timeline(b, async () => released && (await b.call<string | null>('speaker', ROOM)) === null)
        // 소리를 먼저 켜고 누른다 — 듣는 쪽 첫 패킷부터 말소리(되울림의 첫 프레임도 사람이 누른 뒤 곧 켠 소리다)
        await a.call('toneOn')
        await a.call('press', ROOM)
        await expect.poll(() => phase(a, ROOM), { timeout: 3_000 }).toBe('has_permission')
        await wait(TALK_MS)
        await a.call('toneOffRelease', ROOM)
        await expect.poll(() => phase(a, ROOM), { timeout: 5_000 }).toBe('no_permission')
        released = true
        const line = await tl
        const frames = await b.call<Frame[]>('takeFrames')
        rows.push(summarize(who, i, frames, line, {}))
      }
      await S.teardown()
      await ctx.close()
      await wait(1_000)
    }
  }
  test.info().annotations.push({ type: 'measure', description: JSON.stringify(rows) })
})
