// author: kodeholic (powered by Claude)
// spec: v1.14 · 정:IMPL-OPS-BOT-UNIT 진단 · SDK:IMPL-DIAG-PROBE · 운영:RULE-READ-BOT-DIAG · model: claude-opus-5-5
// 탐침(게이트 밖) — 에코 방 진단 파일만 보고 결함을 가를 수 있나(202612/20261201b 결함 주입 맹검). 결함 하나 = 봇 방 하나 = 파일 하나.
//   A 영상 멈춤 — 폰 꼴 · adaptiveStream 켬 · 봇이 되돌린 영상 요소를 화면 밖으로 밀어 둔 채 말한다(20261201 데모 85afb04 의 꼴 — 칸이 화면 아래)
//   B 소리 — SDK 재생 요소를 멈춘 채 되울림을 받는다(재생 단계 고장) · C 쉬던 마이크(cold)를 다른 장치로 다시 잡고 말한다 · D 둘 다 같은 때(갈라지는지 — 조합 채우기)
// ★판정하지 않는다 — 방 id 를 찍고 끝낸다. 읽기는 `oxadmin bot-diag <방>` 이고 원인은 맹검 판정 뒤에 맞댄다.
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../../fixtures/scope.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'

const S = new Scope('bot_diag_faults')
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

test('PROBE-BOT-DIAG-A 영상 멈춤 주입', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-17 · SD-FIELD-SUB-TRACKS · SD-FIELD-TRANSITIONS' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('A01') })
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await me.call('enableCamera', { simulcast: true })
  let v: string | null = null
  await expect.poll(async () => { v = (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === bot)?.id ?? null; return v }, { timeout: 20_000 }).not.toBeNull()
  await wait(2_000)
  await me.call('tileOffscreen', v, true)
  await wait(3_000)
  await talk(me, room, bot, 2_000)
  await wait(4_000)
  process.stdout.write(`\n  [bot_diag_faults] A room ${room}\n`)
  await me.call('teardown')
  await wait(3_000)
  await ctx.close()
})

async function voiceFault(me: Participant, tag: string, o: { device: boolean; pause: boolean }): Promise<void> {
  const { room, bot } = await enter(me)
  await me.call('pttEnable', room)
  await talk(me, room, bot, 1_500)
  await wait(1_500)
  const mics = (await me.call<{ deviceId: string; kind: string; label: string }[]>('rawDevices', 'audioinput')).filter((d) => d.deviceId !== 'default')
  await me.call('keepWarm', room, 1)
  await expect.poll(() => me.call<{ mic: string }>('ptt', room).then((s) => s.mic), { timeout: 5_000 }).toBe('cold')
  await wait(6_000)
  if (o.device && mics.length) await me.call('switchDevice', 'audioinput', mics.at(-1)!.deviceId)
  const slot = (await me.call<{ id: string; kind: string }[]>('remoteTracks')).find((t) => t.kind === 'audio' && t.id.startsWith('ptt-'))?.id
  if (o.pause) await me.call('playbackFault', slot, 'pause')
  await talk(me, room, bot, 2_500)
  await wait(4_000)
  process.stdout.write(`\n  [bot_diag_faults] ${tag} room ${room} · 마이크 후보 ${JSON.stringify(mics.map((m) => m.label))}\n`)
  await me.call('teardown')
  await wait(3_000)
}

test('PROBE-BOT-DIAG-B 소리 — 재생 요소 멈춤만', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-17 · SD-FIELD-SUB-TRACKS · SD-FIELD-TRANSITIONS' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext()
  await voiceFault(await S.open(ctx, { userId: S.user('B01') }), 'B', { device: false, pause: true })
  await ctx.close()
})

test('PROBE-BOT-DIAG-C 소리 — 쉬던 마이크를 다른 장치로 다시 잡음만', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-17 · SD-FIELD-SUB-TRACKS · SD-FIELD-TRANSITIONS' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext()
  await voiceFault(await S.open(ctx, { userId: S.user('C01') }), 'C', { device: true, pause: false })
  await ctx.close()
})

test('PROBE-BOT-DIAG-D 소리 — 둘 다(같은 때)', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-17 · SD-FIELD-SUB-TRACKS · SD-FIELD-TRANSITIONS' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext()
  await voiceFault(await S.open(ctx, { userId: S.user('D01') }), 'D', { device: true, pause: true })
  await ctx.close()
})
