// author: kodeholic (powered by Claude)
// spec: 정:IMPL-OPS-BOT-UNIT 진단 · SDK:RULE-DIAG-FRAMES · SDK:IMPL-DIAG-PROBE · 운영:RULE-READ-BOT-DIAG · model: claude-opus-5-5
// 탐침(게이트 밖) — 맹검 셋째 판(202612/20261201b 진단 보강): 보강한 칸(프레임 단위 · 그려진 프레임 · 말 단위 · 동작 이력 · 하드웨어)으로 파일만 보고 가를 수 있나.
//   E 영상 멈춤(adaptiveStream — 되돌린 영상 요소를 화면 밖에 둔 채 말함) · F 재생 요소 멈춤 · G 말끝 잘림(pttTailMs 0 — 손 떼는 즉시 놓음) ·
//   H 영상 RTP 시각 흔들림(사람 송신 프레임 30% 를 10~45ms 묶음 — 옛 봇(원본 시각 없이 보낸 때로 짓던 판)을 띄워 둔 채로 돌린다 · 이 판은 qa 계측이 송수신을 먼저 쥐어 SDK 프레임 칸이 없다) · N 대조군(결함 없음)
//   OX_BLIND3=E,F,G,N 처럼 고른다(H 는 봇 바이너리를 바꾼 판에서 따로).
// ★판정하지 않는다 — 방 id 를 찍고 끝낸다. 읽기는 `oxadmin bot-diag <방>` 이고 원인은 맹검 판정 뒤에 맞댄다.
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../../fixtures/scope.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'

const S = new Scope('bot_diag_blind3')
const PICK = new Set((process.env.OX_BLIND3 ?? 'E,F,G,N').split(','))
test.use({ viewport: { width: 384, height: 693 }, deviceScaleFactor: 2.8, hasTouch: true, isMobile: true, launchOptions: { args: [...CHROMIUM_MEDIA.filter((a) => !a.startsWith('--autoplay-policy')), '--autoplay-policy=document-user-activation-required'] } })
test.afterEach(async () => { await S.teardown() })

interface Who { userId: string; participantType: string }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)

async function enter(p: Participant): Promise<{ room: string; bot: string }> {
  const made = await createBotRoom(p.userId)
  expect(made.status).toBe(201)
  const room = made.body.room_id!
  await p.call('join', room, 'talk')
  await expect.poll(() => botOf(p, room), { timeout: 15_000 }).not.toBeNull()
  return { room, bot: (await botOf(p, room))! }
}

async function talk(me: Participant, room: string, bot: string, ms: number): Promise<void> {
  await me.call('press', room)
  await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('has_permission')
  await wait(ms)
  await me.call('release', room)
  await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('no_permission')
  await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [50] }).toBe(bot)
  await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 15_000, intervals: [50] }).toBeNull()
}

async function botVideo(me: Participant, bot: string): Promise<string> {
  let v: string | null = null
  await expect.poll(async () => { v = (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === bot)?.id ?? null; return v }, { timeout: 20_000 }).not.toBeNull()
  return v!
}

async function done(me: Participant, tag: string, room: string): Promise<void> {
  await wait(3_000)
  process.stdout.write(`\n  [bot_diag_blind3] ${tag} room ${room}\n`)
  await me.call('teardown')
  await wait(3_000)
}

const run = (tag: string, title: string, fn: (b: Parameters<Parameters<typeof test>[2]>[0]['browser']) => Promise<void>): void => {
  test(`PROBE-BOT-DIAG-BLIND3-${tag} ${title}`, { annotation: { type: 'spec', description: 'SD-FIELD-TALKS · SD-FIELD-SUB-TRACKS · SD-FIELD-ACTIONS · S-sym-IMPL-OPS-BOT-UNIT-17' } }, async ({ browser }) => {
    test.skip(!PICK.has(tag), `OX_BLIND3 에 ${tag} 없음`)
    test.setTimeout(120_000)
    await fn(browser)
  })
}

run('E', '영상 멈춤 — 되돌린 영상 요소를 화면 밖에', async (browser) => {
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('E01') })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await me.call('enableCamera', { simulcast: true })
  const v = await botVideo(me, bot)
  await wait(2_000)
  await me.call('tileOffscreen', v, true)
  await wait(3_000)
  await talk(me, room, bot, 2_000)
  await done(me, 'E', room)
  await ctx.close()
})

run('F', '재생 요소 멈춤', async (browser) => {
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('F01') })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await talk(me, room, bot, 1_500)
  await wait(1_500)
  const slot = (await me.call<{ id: string; kind: string }[]>('remoteTracks')).find((t) => t.kind === 'audio' && t.id.startsWith('ptt-'))?.id
  await me.call('playbackFault', slot, 'pause')
  await talk(me, room, bot, 2_500)
  await done(me, 'F', room)
  await ctx.close()
})

run('G', '말끝 잘림 — 손 떼는 즉시 놓음', async (browser) => {
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('G01'), pttTailMs: 0 })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await talk(me, room, bot, 1_500)
  await wait(1_500)
  await talk(me, room, bot, 2_500)
  await done(me, 'G', room)
  await ctx.close()
})

run('H', '영상 RTP 시각 흔들림(옛 봇)', async (browser) => {
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('H01'), adaptiveStream: false, frameTap: { txJitter: { p: 0.3, min: 10, max: 45, small: 4 } } })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await me.call('enableCamera', { simulcast: false })
  await botVideo(me, bot)
  await wait(8_000)
  await talk(me, room, bot, 2_000)
  await done(me, 'H', room)
  await ctx.close()
})

run('N', '대조군 — 결함 없음', async (browser) => {
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('N01'), adaptiveStream: false })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await me.call('enableCamera', { simulcast: false })
  await botVideo(me, bot)
  await wait(3_000)
  await talk(me, room, bot, 2_000)
  await wait(1_500)
  await talk(me, room, bot, 1_500)
  await done(me, 'N', room)
  await ctx.close()
})
