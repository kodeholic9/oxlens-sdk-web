// author: kodeholic (powered by Claude)
// 연:PUB.op.TRACK_SET duplex — 산 마이크를 전이중 → 반이중 → 전이중으로 바꾼다. 웹 SDK setDuplex 를 실브라우저로 지나는 3층 칸
// (2층 conf_duplex · floor_duplex_engaged · peer_agent_duplex 는 봇 · oxpeer 라 이 SDK 를 안 지난다).
// 판정은 셋을 교차한다 — 받는 쪽 실수신 차분(trackStats) · 보내는 쪽 송신 차분(localTracks) · 서버 사실(받는 쪽 m-line 배정 · 방 스냅숏).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { flowOf, msOf, TrackStat } from '../fixtures/delta.js'
import { ROOT } from '../fixtures/env.js'

const S = new Scope('duplex_switch')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

const own = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
const slot = (t: TrackStat): boolean => t.kind === 'audio' && t.id.startsWith('ptt-')
const phase = (p: Participant): Promise<string> => p.call<{ phase: string }>('ptt', ROOM).then((s) => s.phase)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 서버 — 받는 사람의 구독 m-line 중 그 트랙을 배정받은 줄이 있나(정:IMPL-SUB-TABLE) */
async function assigned(userId: string, trackId: string): Promise<boolean> {
  const m = await (await fetch(`${ROOT}/admin/users/${userId}/media`)).json() as { code?: string; links?: { mlines: { entry: { track_id?: string } }[] }[] }
  if (m.code) throw new Error(`admin users media ${m.code}`)
  return (m.links ?? []).some((l) => l.mlines.some((r) => r.entry.track_id === trackId))
}

/** 서버 — 방 스냅숏(트랙의 active · 발언권) */
async function snap(): Promise<{ active?: boolean; speaker: string | null; slotAudio: string | null }> {
  const r = await (await fetch(`${ROOT}/admin/rooms/${ROOM}/snapshot`)).json() as {
    code?: string; room?: { tracks: { track_id: string; type: string; active?: boolean }[]; floor?: { speaker?: string | null }; slots?: { audio?: string | null } }
  }
  if (!r.room) throw new Error(`admin room snapshot ${r.code ?? '없음'}`)
  return {
    active: r.room.tracks.find((t) => t.type === 'individual')?.active,
    speaker: r.room.floor?.speaker ?? null,
    slotAudio: r.room.slots?.audio ?? null,
  }
}

/** 보내는 쪽 — 이 창 동안 그 트랙의 outbound packetsSent 차분 */
async function sent(p: Participant, trackId: string, gapMs = 2_500): Promise<number> {
  const at = async () => (await p.call<{ id: string; packets: number | null }[]>('localTracks')).find((t) => t.id === trackId)?.packets ?? 0
  const a = await at()
  await sleep(gapMs)
  return (await at()) - a
}

const received = async (p: Participant, pick: (t: TrackStat) => boolean): Promise<number> => (await flowOf(p, pick))?.packets ?? 0

test('DUPLEX-SWITCH-01 전이중 → 반이중이면 누를 때만 흐르고 · 다시 전이중이면 계속 흐른다', { annotation: { type: 'spec', description: 'SD-KNOB-SET-DUPLEX② · S-sym-RULE-FWD-STEPS-1 · C-proc-PUB.C.REGISTERED①②' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  const mic = await a.call<{ id: string; duplex: string }>('enableMic')
  expect(mic.duplex, '마이크는 전이중으로 시작한다').toBe('full')

  // ① 전이중 — B 가 A 의 개인 트랙으로 받는다
  await expect.poll(() => b.call<TrackStat[]>('trackStats').then((s) => s.filter(own).length), { message: 'B 에 A 의 트랙이 붙는다' }).toBe(1)
  await expect.poll(() => assigned(b.userId, mic.id), { message: '서버가 B 의 m-line 에 A 의 트랙을 배정한다' }).toBe(true)
  expect(await received(b, own), '① 전이중 — 흐른다').toBeGreaterThan(0)

  // ② 반이중 · 누르지 않음 — 아무것도 흐르지 않는다
  const half = await a.call<{ duplex: string }>('setLocalDuplex', mic.id, 'half')
  expect(half.duplex).toBe('half')
  await expect.poll(() => assigned(b.userId, mic.id), { message: '서버가 B 의 배정에서 A 의 개인 트랙을 뺀다' }).toBe(false)
  expect((await snap()).active, '서버 — A 의 개인 트랙이 쉰다').toBe(false)
  await sleep(500)
  expect(await sent(a, mic.id), '② 반이중 · 안 누름 — A 가 보내지 않는다(송신 게이트)').toBe(0)
  expect(await received(b, own) + await received(b, slot), '② 반이중 · 안 누름 — B 에 오디오가 없다').toBe(0)

  // 반이중 중 음소거는 거절한다 — SDK 가 wire 에 보내기 전에 state 로(서버 규칙은 3006 — 연:PUB.op.TRACK_SET · SDK:IMPL-PUB-API)
  const mute = await a.page.evaluate(async (id) => {
    try { await (window as unknown as { qa: { setLocalMuted(i: string, m: boolean): Promise<unknown> } }).qa.setLocalMuted(id, true); return null } catch (e) { return { code: (e as { code?: number }).code ?? null, name: (e as { name?: string }).name ?? null } }
  }, mic.id)
  expect(mute, '반이중 트랙의 setMuted 는 STATE_HALF_DUPLEX_NO_MUTE(code 0)로 거절한다').toEqual({ code: 0, name: 'STATE_HALF_DUPLEX_NO_MUTE' })

  // ③ 누름 — 슬롯으로 흐른다
  await a.call('press', ROOM)
  await expect.poll(() => phase(a), { message: '허가가 난다' }).toBe('has_permission')
  expect(await received(b, slot), '③ 누름 — 슬롯으로 흐른다').toBeGreaterThan(0)
  const held = await snap()
  expect([held.speaker, held.slotAudio], '서버 — 발언권과 오디오 슬롯이 A').toEqual([a.userId, a.userId])

  // ④ 놓음 — 멈춘다
  await a.call('release', ROOM)
  await expect.poll(() => phase(a), { message: '발언권이 끝난다' }).not.toBe('has_permission')
  await expect.poll(() => snap().then((s) => s.speaker), { message: '서버 — 발언권이 비었다' }).toBeNull()
  await sleep(500)
  expect(await received(b, slot), '④ 놓음 — 슬롯이 멈춘다').toBe(0)

  // ⑤ 다시 전이중 — 개인 트랙으로 다시 계속 흐른다
  const full = await a.call<{ duplex: string }>('setLocalDuplex', mic.id, 'full')
  expect(full.duplex).toBe('full')
  await expect.poll(() => assigned(b.userId, mic.id), { message: '서버가 B 에 A 의 트랙을 다시 배정한다' }).toBe(true)
  await expect.poll(() => received(b, own), { message: '⑤ 다시 전이중 — 흐른다', timeout: 15_000 }).toBeGreaterThan(0)
  expect((await snap()).active, '서버 — A 의 개인 트랙이 다시 산다').not.toBe(false)
})

/** setDuplex 를 부르고 거절이면 앱이 받는 값을 준다(null = 됐다) */
const refusal = (p: Participant, trackId: string, d: 'full' | 'half'): Promise<unknown> => p.page.evaluate(async ([id, to]) => {
  try { await (window as unknown as { qa: { setLocalDuplex(i: string, d: string): Promise<unknown> } }).qa.setLocalDuplex(id!, to!); return null } catch (e) {
    const f = e as { code?: number; name?: string; category?: string; permanent?: boolean }
    return { code: f.code ?? null, name: f.name ?? null, category: f.category ?? null, permanent: f.permanent ?? null }
  }
}, [trackId, d])

// 말하는 중 · 차례를 기다리는 중의 반이중 → 전이중은 서버가 거절한다(연:RULE-PUB-SET-PROC · 202612/20261224c) — SDK 는 그대로 reject 하고 아무것도 바꾸지 않는다.
test('DUPLEX-SWITCH-02 말하는 중에 반이중 트랙을 전이중으로 바꾸면 FLOOR_ENGAGED 로 거절되고 소리가 계속 들린다 · 놓은 뒤 다시 하면 된다', { annotation: { type: 'spec', description: 'CP-CODE-FLOOR-ENGAGED①②③ · C-sym-R-PUB-SET-SYMPTOMS-5 · SD-KNOB-SET-DUPLEX②' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  await a.call('pttEnable', ROOM)
  const cam = await a.call<{ id: string }>('enableCamera', { simulcast: false })
  await a.call('setLocalDuplex', cam.id, 'half')
  const micId = (await a.call<{ id: string; kind: string }[]>('localTracks')).find((t) => t.kind === 'audio')!.id
  const engaged = { code: 3023, name: 'FLOOR_ENGAGED', category: 'state', permanent: false }
  const heard = async (): Promise<{ packets: number; filledMs: number; energy: number }> => {
    const t = (await b.call<TrackStat[]>('trackStats')).find(slot)
    return { packets: t?.packets ?? 0, filledMs: msOf(t?.concealed ?? 0), energy: t?.energy ?? 0 }
  }

  // ① 말하는 중 — 버튼은 누른 채 카메라 · 마이크를 차례로
  await a.call('press', ROOM)
  await expect.poll(() => phase(a), { message: '허가가 난다' }).toBe('has_permission')
  expect(await received(b, slot), '① 말하는 중 — 슬롯으로 흐른다').toBeGreaterThan(0)
  const before = await heard()
  const t0 = Date.now()
  for (const [what, id] of [['카메라', cam.id], ['마이크', micId]] as const) {
    expect(await refusal(a, id, 'full'), `① ${what} — 앱이 받는 거절`).toEqual(engaged)
    expect(await sent(a, micId, 1_000), `① ${what} — 마이크는 계속 나간다`).toBeGreaterThan(30)
  }
  const after = await heard()
  const secs = (Date.now() - t0) / 1000
  const got = after.packets - before.packets
  console.log(`[duplex_switch] 거절 두 번을 지나는 ${secs.toFixed(1)}s 동안 받은 소리 ${got}(20ms 마다 하나면 ${Math.round(secs * 50)}) · 비어서 메운 소리 ${Math.round(after.filledMs - before.filledMs)}ms · 소리 에너지 ${(after.energy - before.energy).toExponential(1)}`)
  expect(got, '① 받는 쪽 — 거절을 지나는 동안 소리가 안 끊긴다(20ms 마다 하나의 8할)').toBeGreaterThan(secs * 50 * 0.8)
  expect(after.filledMs - before.filledMs, '① 받는 쪽 — 비어서 메운 소리가 한 마디(200ms)도 안 된다').toBeLessThan(200)
  expect(after.energy - before.energy, '① 받는 쪽 — 실제 소리가 난다').toBeGreaterThan(0)
  const held = await snap()
  expect([held.speaker, held.slotAudio, await phase(a)], '① 서버 · 화자 — 발언권 그대로').toEqual([a.userId, a.userId, 'has_permission'])
  expect((await a.call<{ id: string; duplex: string }[]>('localTracks')).map((t) => t.duplex), '① 두 트랙 다 반이중 그대로').toEqual(['half', 'half'])

  // ② 놓는다 — 같은 요청이 된다
  await a.call('release', ROOM)
  await expect.poll(() => phase(a), { message: '② 발언권이 끝난다' }).toBe('no_permission')
  await expect.poll(() => snap().then((s) => s.speaker), { message: '② 서버 — 발언권이 비었다' }).toBeNull()
  expect(await refusal(a, cam.id, 'full'), '② 놓은 뒤 카메라 — 된다').toBeNull()
  expect(await sent(a, cam.id), '② 전이중이 된 카메라가 나간다').toBeGreaterThan(0)

  // ③ 남은 반이중 마이크로 다시 말할 수 있고 · 놓은 뒤 마이크도 바꾸면 개인 트랙으로 들린다
  await a.call('press', ROOM)
  await expect.poll(() => phase(a), { message: '③ 다시 누르면 허가가 난다' }).toBe('has_permission')
  expect(await received(b, slot), '③ 슬롯으로 다시 흐른다').toBeGreaterThan(0)
  await a.call('release', ROOM)
  await expect.poll(() => phase(a), { message: '③ 발언권이 끝난다' }).toBe('no_permission')
  await expect.poll(() => snap().then((s) => s.speaker), { message: '③ 서버 — 발언권이 비었다' }).toBeNull()
  expect(await refusal(a, micId, 'full'), '③ 놓은 뒤 마이크 — 된다').toBeNull()
  await expect.poll(() => phase(a), { message: '③ 반이중 마이크가 안 남았다', timeout: 3_000 }).toBe('off')
  await expect.poll(() => received(b, own), { message: '③ 전이중 마이크로 흐른다', timeout: 15_000 }).toBeGreaterThan(0)
})

// 앱의 음소거는 전환이 지우지 않는다(SDK:RULE-PUB-DUPLEX-SWITCH mute 행 · 202612/20261228a J1) — 무전 동안은 적용하지 않고 · 회의로 돌아오면 소리 없이 다시 음소거다.
test('DUPLEX-SWITCH-03 음소거한 마이크를 무전으로 바꾸면 누를 때 들리고 · 전이중으로 돌아오면 다시 음소거라 들리지 않는다', { annotation: { type: 'spec', description: 'K-sym-RULE-API-APP-WINS-4①②' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  const mic = await a.call<{ id: string }>('enableMic')
  /** 이 창 동안 B 에 실제로 난 소리의 에너지 */
  const loud = async (pick: (t: TrackStat) => boolean, ms = 2_500): Promise<number> => {
    const at = async (): Promise<number> => (await b.call<TrackStat[]>('trackStats')).find(pick)?.energy ?? 0
    const from = await at()
    await sleep(ms)
    return (await at()) - from
  }
  const seenMuted = (): Promise<boolean | null | undefined> => b.call<{ id: string; muted: boolean | null }[]>('remoteTracks').then((s) => s.find((t) => t.id === mic.id)?.muted)

  await expect.poll(() => loud(own), { message: '① 대조군 — 음소거 전에는 소리가 난다', timeout: 15_000 }).toBeGreaterThan(1e-4)
  await a.call('setLocalMuted', mic.id, true)
  await expect.poll(seenMuted, { message: '① B 가 음소거를 안다' }).toBe(true)

  await a.call('setLocalDuplex', mic.id, 'half')
  await a.call('press', ROOM)
  await expect.poll(() => phase(a), { message: '② 허가가 난다' }).toBe('has_permission')
  const talk = await loud(slot)
  expect(talk, '② 무전 — 음소거해 두었어도 누르면 들린다').toBeGreaterThan(1e-4)
  await a.call('release', ROOM)
  await expect.poll(() => snap().then((s) => s.speaker), { message: '② 서버 — 발언권이 비었다' }).toBeNull()
  await expect.poll(() => phase(a), { message: '② 발언권이 끝난다' }).toBe('no_permission')

  await a.call('setLocalDuplex', mic.id, 'full')
  const back = await loud(own)
  expect((await a.call<{ id: string; muted: boolean }[]>('localCapture')).find((t) => t.id === mic.id)?.muted, '③ 돌아온 뒤 — 앱의 음소거가 남았다').toBe(true)
  expect(back, `③ 돌아온 순간부터 소리가 나지 않는다(무전 ${talk.toExponential(1)})`).toBeLessThan(1e-6)
  await expect.poll(seenMuted, { message: '③ B 도 음소거로 안다' }).toBe(true)

  await a.call('setLocalMuted', mic.id, false)
  await expect.poll(() => loud(own), { message: '④ 풀면 다시 들린다', timeout: 15_000 }).toBeGreaterThan(1e-4)
})
