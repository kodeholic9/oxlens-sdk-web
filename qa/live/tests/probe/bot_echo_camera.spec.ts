// author: kodeholic (powered by Claude)
// spec: 정:IMPL-OPS-BOT-UNIT 「에코 — 영상」 · SDK:RULE-SRC-CAMERA-MUTE · 연:RULE-PUB-OFF · model: claude-opus-5-5
// ★실측 탐침(게이트 밖 · 판정이 아니라 수치) — 봇 방(oxbotd 영상 되돌림)에서 사람이 카메라를 끄고 켜고 · 음소거하고 · 장치를 바꿀 때 되돌림이 이어지는가.
//   데모 기록 202611/20261129a(시뮬캐스트 카메라 stop → 다시 켜면 「리턴비디오가 안나온다」 · 에코 카메라 끄고 켜기 우회) · 20261130a K2 · K3 의 동작을 봇 방에서 다시 잰다(202612/20261201a §6 확인 줄).
//   ① 시뮬캐스트 켬 → LocalTrack.stop → 다시 enableCamera({ simulcast: true }) ② 켬 → setMuted(true) → setMuted(false)(봇 트랙 muted 옮김 · J16)
//   ③ 카메라 전환(switchDevice · 가짜 장치 둘) ④ 홑 층으로 ① 반복 — 판마다 3회.
//   잰 것: 다시 돌아오기까지 ms(그 동작이 끝난 때 → 봇 영상 디코딩 프레임이 다시 오른 때) · 봇 영상 트랙 id(새것 / 같음) · 살아 있는 봇 영상 트랙 수(클라 · 서버 oxadmin) · muted 옮김 · 전환 중 멎은 최대 ms.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../../fixtures/scope.js'
import { TrackStat } from '../../fixtures/delta.js'
import { HUB } from '../../fixtures/env.js'

// 가짜 카메라 둘 — 전환(③)에 쓴다(크로뮴 가짜 장치 손잡이 device-count)
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=device-count=2', '--autoplay-policy=no-user-gesture-required'] } })

const S = new Scope('bot_echo_cam')
const ROUNDS = Number(process.env.OX_CAM_ROUNDS ?? '3')
const OXADMIN = process.env.OXADMIN ?? fileURLToPath(new URL('../../../../../oxlens-sfu/target/debug/oxadmin', import.meta.url))
const run = promisify(execFile)

test.afterEach(async () => { await S.teardown() })

interface Who { userId: string; participantType: string }
interface Remote { id: string; kind: string; userId: string | null; muted: boolean | null; active: boolean }
interface Dev { deviceId: string; kind: string; label?: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null

async function enterBotRoom(p: Participant): Promise<{ room: string; bot: string }> {
  const made = await createBotRoom(p.userId)
  expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
  const room = made.body.room_id!
  await p.call('join', room, 'talk')
  await expect.poll(() => botOf(p, room), { timeout: 15_000 }).not.toBeNull()
  return { room, bot: (await botOf(p, room))! }
}

/** 클라가 아는 살아 있는 봇 영상 트랙 — 받은 트랙에서 끝난(ended) 것을 뺀다 */
async function botVideos(p: Participant, bot: string): Promise<Remote[]> {
  const ended = new Set((await p.call<{ detail: { id: string } }[]>('events', 'remoteEnded')).map((e) => e.detail.id))
  return (await p.call<Remote[]>('remoteTracks')).filter((t) => t.kind === 'video' && t.userId === bot && !ended.has(t.id))
}

/** 서버(oxadmin room)가 아는 그 사람의 영상 트랙 수 — 못 물으면 null(물을 수 없었다는 사실) */
async function serverVideos(room: string, user: string): Promise<number | null> {
  try {
    const { stdout } = await run(OXADMIN, ['--hub', HUB, '--json', 'room', room], { timeout: 10_000 })
    // 방 스냅샷(`/admin/rooms/<방>/snapshot`) — room.tracks[] 의 { type · track_id · kind · user_id · muted }
    const j = JSON.parse(stdout) as { code?: string; room?: { tracks?: { kind?: string; user_id?: string }[] } }
    if (j.code || !j.room) return null
    return (j.room.tracks ?? []).filter((t) => t.kind === 'video' && t.user_id === user).length
  } catch { return null }
}

const decoded = async (p: Participant, id: string): Promise<number> => (await p.call<TrackStat[]>('trackStats')).find((t) => t.id === id)?.framesDecoded ?? 0

/** 봇 영상이 다시 디코딩될 때까지 — 가장 새 봇 영상 트랙의 디코딩 프레임이 base 보다 오르는 첫 시각(ms) · 못 오면 null */
async function resumed(p: Participant, bot: string, since: number, base: Map<string, number>, ms = 20_000): Promise<{ ms: number | null; track: string | null }> {
  for (const until = Date.now() + ms; Date.now() < until;) {
    const vs = await botVideos(p, bot)
    for (const v of vs.reverse()) {
      if ((await decoded(p, v.id)) > (base.get(v.id) ?? 0)) return { ms: Math.round((await p.call<number>('now')) - since), track: v.id }
    }
    await wait(50)
  }
  return { ms: null, track: null }
}

async function snapshot(p: Participant, bot: string): Promise<Map<string, number>> {
  const m = new Map<string, number>()
  for (const v of await botVideos(p, bot)) m.set(v.id, await decoded(p, v.id))
  return m
}

/** 2초 동안 봇 영상이 흐르는가 — 「디코딩 Δ · 받은 폭」 */
async function flowing(p: Participant, id: string): Promise<string> {
  const a = await decoded(p, id)
  await wait(2_000)
  const s = (await p.call<TrackStat[]>('trackStats')).find((t) => t.id === id) as (TrackStat & { frameWidth?: number }) | undefined
  return `${(s?.framesDecoded ?? 0) - a} · ${s?.frameWidth ?? '?'}w`
}

async function firstEcho(p: Participant, bot: string, simulcast: boolean): Promise<{ cam: string; track: string }> {
  const base = await snapshot(p, bot)
  const at = await p.call<number>('now')
  const cam = await p.call<{ id: string }>('enableCamera', { simulcast })
  const r = await resumed(p, bot, at, base, 30_000)
  expect(r.track, '처음 켠 카메라가 봇을 거쳐 돌아온다').not.toBeNull()
  return { cam: cam.id, track: r.track! }
}

function report(name: string, rows: Record<string, unknown>[]): void {
  process.stdout.write(`\n  [bot_echo_cam] ${name}\n`)
  console.table(rows)
  test.info().annotations.push({ type: 'measure', description: `${name} ${JSON.stringify(rows)}` })
}

/** ①·④ — stop → 다시 enableCamera */
async function stopRestart(label: string, user: string, simulcast: boolean, browser: import('@playwright/test').Browser): Promise<void> {
  test.setTimeout(240_000)
  const me = await S.open(await browser.newContext(), { userId: S.user(user) })
  const { room, bot } = await enterBotRoom(me)
  let { cam, track } = await firstEcho(me, bot, simulcast)
  const rows: Record<string, unknown>[] = []
  for (let i = 1; i <= ROUNDS; i++) {
    await me.call('stopLocal', cam)
    await wait(3_000)
    const afterStop = { 클라봇영상: (await botVideos(me, bot)).length, 서버봇영상: await serverVideos(room, bot), 서버내영상: await serverVideos(room, me.userId) }
    const base = await snapshot(me, bot)
    const at = await me.call<number>('now')
    cam = (await me.call<{ id: string }>('enableCamera', { simulcast })).id
    const r = await resumed(me, bot, at, base)
    const live = await botVideos(me, bot)
    const flow = r.track ? await flowing(me, r.track) : '—'
    rows.push({
      판: i, 시뮬캐스트: simulcast, '끈 뒤 클라 봇영상': afterStop.클라봇영상, '끈 뒤 서버 봇영상': afterStop.서버봇영상, '끈 뒤 서버 내영상': afterStop.서버내영상,
      '돌아오기 ms': r.ms ?? '안 옴(20s)', '봇 트랙': r.track === null ? '—' : r.track === track ? '같음' : '새것',
      '켠 뒤 클라 봇영상': live.length, '켠 뒤 서버 봇영상': await serverVideos(room, bot), '2s 디코딩 Δ · 폭': flow,
      // 다시 켠 시뮬캐스트는 송신 대역 추정이 처음부터 올라와 층이 늦게 선다 — 8초 뒤 폭도 본다
      '8s 뒤 Δ · 폭': r.track ? (await wait(6_000), await flowing(me, r.track)) : '—',
    })
    if (r.track) track = r.track
  }
  report(label, rows)
}

test('BOT-ECHO-CAM ① 시뮬캐스트 카메라 stop → 다시 켬', { annotation: { type: 'spec', description: '정:IMPL-OPS-BOT-UNIT' } }, async ({ browser }) => {
  await stopRestart('① 시뮬캐스트 stop → enableCamera({simulcast:true})', 'U01', true, browser)
})

test('BOT-ECHO-CAM ② 카메라 음소거 → 풀기(봇 트랙 muted 옮김)', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-11 · 정:IMPL-OPS-BOT-UNIT' } }, async ({ browser }) => {
  test.setTimeout(240_000)
  const me = await S.open(await browser.newContext(), { userId: S.user('U02') })
  const { room, bot } = await enterBotRoom(me)
  const { cam, track } = await firstEcho(me, bot, true)
  const mutedOf = async (): Promise<boolean | null> => (await botVideos(me, bot)).find((t) => t.id === track)?.muted ?? null
  const rows: Record<string, unknown>[] = []
  for (let i = 1; i <= ROUNDS; i++) {
    let at = await me.call<number>('now')
    await me.call('setLocalMuted', cam, true)
    const mutedMs = await expect.poll(mutedOf, { timeout: 10_000, intervals: [50] }).toBe(true).then(async () => Math.round((await me.call<number>('now')) - at), () => null)
    await wait(1_000)
    const muteFlow = await flowing(me, track)
    const cap = (await me.call<{ id: string; readyState: string | null }[]>('localCapture')).find((x) => x.id === cam)?.readyState ?? null
    const base = await snapshot(me, bot)
    at = await me.call<number>('now')
    await me.call('setLocalMuted', cam, false)
    const unmutedMs = await expect.poll(mutedOf, { timeout: 10_000, intervals: [50] }).toBe(false).then(async () => Math.round((await me.call<number>('now')) - at), () => null)
    const r = await resumed(me, bot, at, base)
    rows.push({
      판: i, '봇 muted 옮김 ms': mutedMs ?? '안 옮김(10s)', '음소거 중 2s 디코딩 Δ · 폭': muteFlow, '음소거 중 캡처': cap,
      '봇 unmuted 옮김 ms': unmutedMs ?? '안 옮김(10s)', '돌아오기 ms': r.ms ?? '안 옴(20s)', '봇 트랙': r.track === null ? '—' : r.track === track ? '같음' : '새것',
      '클라 봇영상': (await botVideos(me, bot)).length, '서버 봇영상': await serverVideos(room, bot), '2s 디코딩 Δ · 폭': r.track ? await flowing(me, r.track) : '—',
    })
  }
  report('② setMuted(true) → setMuted(false)', rows)
})

test('BOT-ECHO-CAM ③ 카메라 전환(switchDevice)', { annotation: { type: 'spec', description: '정:IMPL-OPS-BOT-UNIT' } }, async ({ browser }) => {
  test.setTimeout(240_000)
  const me = await S.open(await browser.newContext(), { userId: S.user('U03') })
  const { room, bot } = await enterBotRoom(me)
  const { cam, track } = await firstEcho(me, bot, true)
  const devs = (await me.call<Dev[]>('rawDevices', 'videoinput')).filter((d) => d.deviceId && d.deviceId !== 'default')
  expect(devs.length, '판정 불가 — 가짜 카메라가 둘 이상 있어야 한다').toBeGreaterThan(1)
  const devOf = async (): Promise<string | null> => (await me.call<{ id: string; deviceId: string | null }[]>('localCapture')).find((x) => x.id === cam)?.deviceId ?? null
  const rows: Record<string, unknown>[] = []
  for (let i = 1; i <= ROUNDS; i++) {
    const from = await devOf()
    const to = devs.find((d) => d.deviceId !== from)!.deviceId
    // 전환 앞뒤 4초를 100ms 마다 — 디코딩이 오르지 않은 가장 긴 구간
    const samples: { at: number; n: number }[] = []
    const sample = async (): Promise<void> => { samples.push({ at: Date.now(), n: await decoded(me, track) }) }
    for (let k = 0; k < 10; k++) { await sample(); await wait(100) }
    const at = Date.now()
    await me.call('switchDevice', 'videoinput', to)
    const switchMs = Date.now() - at
    for (const until = Date.now() + 4_000; Date.now() < until;) { await sample(); await wait(100) }
    let stall = 0
    let last = samples[0]!
    for (const s of samples.slice(1)) { if (s.n > last.n) { stall = Math.max(stall, s.at - last.at); last = s } }
    stall = Math.max(stall, samples.at(-1)!.at - last.at)
    rows.push({
      판: i, '장치 바뀜': (await devOf()) === to, 'switchDevice ms': switchMs, '멎은 최대 ms(100ms 표본)': stall,
      '봇 트랙': (await botVideos(me, bot)).some((t) => t.id === track) ? '같음' : '사라짐', '클라 봇영상': (await botVideos(me, bot)).length,
      '서버 봇영상': await serverVideos(room, bot), '2s 디코딩 Δ · 폭': await flowing(me, track),
    })
  }
  report('③ switchDevice(videoinput)', rows)
})

test('BOT-ECHO-CAM ④ 홑 층 카메라 stop → 다시 켬', { annotation: { type: 'spec', description: '정:IMPL-OPS-BOT-UNIT' } }, async ({ browser }) => {
  await stopRestart('④ 홑 층 stop → enableCamera({simulcast:false})', 'U04', false, browser)
})
