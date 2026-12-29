// author: kodeholic (powered by Claude)
// SDK:RULE-SRC-DEVICE-OWNER · SDK:IMPL-PUB-API enable* · 효과 표 app.publish_failed — 장치의 주인은 하나다: 몇 번을 켜도 하나 · 쓸 데가 없으면 놓는다 1층(context 202612/20261229d · 20261229e).
// 브라우저 없이 — 요청에 실제 서버처럼 답하는 세계(test/_world) · 가짜 장치(test/_pub).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick, when, type Frame } from './_ws.js'
import { SB } from './_rig.js'
import { nav, ft, pubUp, answerAdd, type FT } from './_pub.js'
import { World } from './_world.js'
import { injectLink } from './_inject.js'
import type { LocalTrack } from '../src/index.js'
import { Op } from '../src/internal/wire/ws.js'
import { deviceVerdict, resting, type DeviceFacts, type Verdict } from '../src/domain/pub/device.js'

const lit = (): number => nav.gum.filter((g) => g.track.readyState === 'live').length
const trackOf = (w: World, source: string): LocalTrack => w.c.media.tracks.find((t) => t.source === source)!

/** 켜는 길 다섯 — 무전 마이크는 핸들을 돌려주지 않는다 */
const ON: Record<string, { source: string; on(w: World): Promise<unknown> }> = {
  enableMicrophone: { source: 'microphone', on: (w) => w.c.media.enableMicrophone() },
  enableCamera: { source: 'camera', on: (w) => w.c.media.enableCamera() },
  enableScreen: { source: 'screen', on: (w) => w.c.media.enableScreen() },
  'ptt.enable': { source: 'microphone', on: (w) => w.room.ptt.enable() },
  'ptt.enableVideo': { source: 'camera', on: (w) => w.room.ptt.enableVideo() },
}

test('K-sym-RULE-SRC-DEVICE-OWNER-2①② — 이미 켜진 것을 또 켜면 같은 트랙이다 — 장치 하나 · 발행 하나 · 끄면 남는 것이 없다', async () => {
  for (const [name, e] of Object.entries(ON)) for (const how of ['차례로', '겹쳐'] as const) {
    const w = await World.up()
    const got = how === '차례로' ? [await w.ok(e.on(w)), await w.ok(e.on(w)), await w.ok(e.on(w))] : await w.ok(Promise.all([e.on(w), e.on(w), e.on(w)]))
    assert.deepEqual([new Set(got).size, nav.gum.length, w.pubs.size, w.c.media.tracks.length], [1, 1, 1, 1], `K-sym-RULE-SRC-DEVICE-OWNER-2① — ${name} · ${how}`)
    await w.ok(trackOf(w, e.source).stop())
    assert.deepEqual([lit(), w.left(), w.pubs.size], [0, [], 0], `K-sym-RULE-SRC-DEVICE-OWNER-2② — ${name} · ${how} — 끈 뒤`)
  }
})

test('K-sym-RULE-SRC-DEVICE-OWNER-1① · SD-EFFECT-PUB-APP-PUBLISH-FAILED③ — 켜 둔 것을 다시 올리다 거절되면 publishFailed 뒤 ended{publish_failed} — SDK 가 연 장치는 꺼진다 · 다시 켜면 장치 하나', async () => {
  for (const [name, e] of Object.entries(ON)) {
    const w = await World.up()
    await w.ok(e.on(w))
    w.watchEnd(trackOf(w, e.source))
    w.refuse = true
    await w.newSession()
    w.refuse = false
    assert.deepEqual([w.events, lit(), w.left()], [[`${e.source}:failed:TRACK_LIMIT`, `${e.source}:publish_failed`], 0, []], `K-sym-RULE-SRC-DEVICE-OWNER-1① · SD-EFFECT-PUB-APP-PUBLISH-FAILED③ — ${name}`)
    await w.ok(w.c.setSpeakingRoom('r1'))
    await w.ok(e.on(w))
    assert.deepEqual([lit(), w.pubs.size], [1, 1], `${name} — 다시 켠 뒤`)
  }
})

test('K-sym-RULE-SRC-DEVICE-OWNER-1② — 발언 방을 다른 서버로 옮기는 도중 쉬는 시간이 끝나도 옮긴 뒤 조용하면 무전 마이크는 꺼진다 — 옛 서버에서 남이 말하던 중이어도', async () => {
  for (const speaking of [false, true]) for (const ms of [1, 3, 10, 40]) {
    const w = await World.up({ micColdAfterMs: ms })
    await w.enter('r3', SB)
    if (speaking) w.room.core.floor.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
    await w.ok(w.room.ptt.enable())
    await w.ok(w.c.setSpeakingRoom('r3'))
    const t = trackOf(w, 'microphone')
    assert.deepEqual([t.server, t.state], ['sfu-b', 'registered'], 'stand check — 새 서버에 섰다')
    await when(() => t.core.cold)
    assert.deepEqual([t.core.cold, lit()], [true, 0], `K-sym-RULE-SRC-DEVICE-OWNER-1② — ${ms}ms · 옛 서버의 화자=${String(speaking)}`)
  }
})

// ══ 판정표 ═════════════════════════════════════════════════════════════════

const IDLE: DeviceFacts = { kind: 'mic', ended: false, mine: true, taken: false, starting: false, blocked: false, unmuting: false, moving: false, talk: null, warms: true, rested: false }

test('SDK:RULE-SRC-DEVICE-OWNER 판정표 — 줄마다 카메라 · 회의 마이크 · 무전 마이크(위에서부터 먼저 맞는 줄)', () => {
  type Row = [string, Partial<DeviceFacts>, Verdict | null, Verdict | null, Verdict | null]
  const rows: Row[] = [
    ['1 끝났다', { ended: true, mine: false, talk: 'me' }, 'free', 'free', 'free'],
    ['2 · 3 앱이 쥔 트랙 · 앱 소스', { mine: false, blocked: true, rested: true }, 'leave', 'leave', 'leave'],
    ['4 뺏겼다', { taken: true, unmuting: true, talk: 'other' }, 'free', 'leave', 'leave'],
    ['4 뺏긴 채 정한 시간이 지났다', { taken: true, rested: true }, null, null, 'free'],
    ['5 처음 켜는 중', { starting: true }, 'hold', 'hold', 'hold'],
    ['5 처음 켜는 중 · 막혔다', { starting: true, blocked: true }, 'leave', 'hold', 'hold'],
    ['7 막혔다', { blocked: true, moving: true }, 'free', 'hold', 'held'],
    ['6 풀기의 답을 기다린다', { blocked: true, unmuting: true }, 'hold', 'hold', null],
    ['8 내가 말하거나 앱이 불렀다', { talk: 'me', blocked: true }, null, null, 'hold'],
    ['8 옮기는 중에 내가 말하거나 앱이 불렀다', { talk: 'me', moving: true }, 'hold', 'hold', 'hold'],
    ['9 옮기거나 다시 올리는 중', { moving: true, talk: 'other' }, 'hold', 'hold', 'held'],
    ['10 남이 말한다', { talk: 'other' }, null, null, 'hold'],
    ['10 남이 말하지만 데우지 않는다', { talk: 'other', warms: false }, null, null, 'held'],
    ['11 조용하다', {}, null, null, 'held'],
    ['12 정한 시간이 지났다', { rested: true }, null, null, 'free'],
    ['13 그 밖', {}, 'hold', 'hold', null],
  ]
  for (const [name, f, ...want] of rows) (['camera', 'mic', 'ptt'] as const).forEach((kind, i) => {
    if (want[i] !== null) assert.equal(deviceVerdict({ ...IDLE, ...f, kind }), want[i], `${name} — ${kind}`)
  })
  assert.deepEqual([deviceVerdict({ ...IDLE, kind: 'screen', taken: true, blocked: true }), deviceVerdict({ ...IDLE, kind: 'screen', ended: true })], ['hold', 'free'], '화면 공유는 끝날 때만 놓는다')
  assert.deepEqual(([{}, { talk: 'me' }, { talk: 'other' }, { moving: true }, { starting: true }, { mine: false }, { ended: true }, { taken: true }] as Partial<DeviceFacts>[]).map((f) => resting({ ...IDLE, kind: 'ptt', ...f })), [true, false, false, false, false, false, false, true], '쉬는 시계는 조용한 무전 마이크만 센다')
  assert.equal(resting(IDLE), false)
})

// ══ 이미 켜진 것을 또 켤 때의 값 ═══════════════════════════════════════════════════════

test('K-sym-RULE-SRC-DEVICE-OWNER-2③④ — 또 켜면 이번에 준 값만 반영한다 — 바뀐 것이 없으면 장치를 건드리지 않고 · 바뀌면 그 장치로 한 번 갈아 끼우고 · 음소거는 그대로다', async () => {
  const w = await World.up()
  const cam = await w.ok(w.c.media.enableCamera({ width: 640 }))
  const first = nav.gum.at(-1)!.track
  await w.ok(w.c.media.enableCamera({ width: 640 }))
  assert.equal(nav.gum.length, 1, 'K-sym-RULE-SRC-DEVICE-OWNER-2③ — 같은 값')
  await w.ok(cam.setMuted(true))
  assert.equal(first.readyState, 'ended')
  const again = await w.ok(w.c.media.enableCamera({ frameRate: 10 }))
  assert.deepEqual([again === cam, cam.muted, lit(), nav.gum.length], [true, true, 0, 1], 'K-sym-RULE-SRC-DEVICE-OWNER-2④ — 음소거해 둔 것은 음소거 그대로 — 장치도 열지 않는다')
  await w.ok(cam.setMuted(false))
  const c = nav.gum.at(-1)!.c
  assert.deepEqual([lit(), c.width, c.frameRate], [1, { ideal: 640 }, { ideal: 10 }], '풀면 그 사이 준 값으로 연다')
  await w.ok(w.c.media.enableCamera({ facingMode: 'environment' }))
  assert.deepEqual([lit(), nav.gum.at(-1)!.c.facingMode, w.pubs.size], [1, { ideal: 'environment' }, 1], 'K-sym-RULE-SRC-DEVICE-OWNER-2③ — 바뀌면 갈아 끼운다 — 옛 장치는 닫는다')
  const mic = await w.ok(w.c.media.enableMicrophone())
  await w.ok(mic.setMuted(true))
  await w.ok(w.c.media.enableMicrophone())
  assert.deepEqual([mic.muted, mic.mediaStreamTrack.enabled], [true, false], '음소거한 마이크도 같다')
})

test('K-sym-RULE-SRC-DEVICE-OWNER-2① — 카메라 둘째는 acquire → publish 로 올린다 · 앱이 쥔 트랙과 앱이 만든 소스는 켜진 것으로 세지 않는다 · 끄는 중인 것은 돌려주지 않는다', async () => {
  const w = await World.up()
  const [lobby] = await w.c.media.acquire({ camera: true })
  const a = await w.ok(w.c.media.enableCamera())
  assert.notEqual(a, lobby, '발행 전인 앱의 트랙은 세지 않는다')
  await w.ok(w.c.media.publish(lobby!))
  assert.deepEqual([w.pubs.size, lit()], [2, 2], '둘째 카메라')
  await w.ok(a.stop())
  assert.equal(await w.ok(w.c.media.enableCamera()), lobby, '올린 것은 켜진 것으로 센다')
  const off = lobby!.stop()
  const b = w.c.media.enableCamera()
  await w.ok(Promise.all([off, b]))
  assert.deepEqual([(await b) === lobby, w.pubs.size, lit()], [false, 1, 1], '끄는 중이면 새로 켠다')
  await w.ok((await b).stop())
  await w.ok(w.c.media.publish(ft('video', 'canvas')))
  await w.ok(w.c.media.enableCamera())
  assert.deepEqual([w.pubs.size, lit()], [2, 1], '캔버스 트랙은 카메라가 아니다')
})

test('SD-EFFECT-PUB-APP-PUBLISH-FAILED③ — 켜 둔 앱 소스의 트랙이 다시 올리다 거절되면 끝나지만 앱의 소스는 멈추지 않는다 · 맡아 둔 장치는 놓는다', async () => {
  const w = await World.up()
  const cam = await w.ok(w.c.media.enableCamera())
  const mine = ft('video', 'blur')
  await w.ok(cam.replaceSource(mine))
  assert.equal(await w.ok(w.c.media.enableCamera()), cam, '앱 소스를 얹은 트랙도 켜진 것으로 센다')
  assert.equal(nav.gum.length, 1)
  w.watchEnd(cam)
  w.refuse = true
  await w.newSession()
  assert.deepEqual([w.events, mine.readyState, lit(), w.left()], [['camera:failed:TRACK_LIMIT', 'camera:publish_failed'], 'live', 0, []], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED③ — 앱이 넣은 소스는 그대로')
})

test('연결이 닫혀 내려온 사이 그 방을 잃은 트랙도 끝나고 장치를 놓는다 — 알리는 효과가 없는 끝이다(연:PUB.C.IDLE.room_gone)', async () => {
  const w = await World.up()
  const cam = w.watchEnd(await w.ok(w.c.media.enableCamera()))
  cam.core.dropServer()
  assert.equal(lit(), 1, 'stand check — 다시 올리기를 기다리는 동안은 쥔다')
  cam.core.roomGone(false, 'test')
  assert.deepEqual([w.events, lit(), w.c.media.tracks.length], [['camera:no_speaking_room'], 0, 0])
  w.pubs.clear()
})

// ══ 옮기거나 다시 올리는 중에 앱이 부른다 ═══════════════════════════════════════════════

test('SDK:RULE-SRC-DEVICE-OWNER — 무전 마이크를 옮기거나 다시 올리는 중에 앱이 불러도 옮기지 않을 때와 끝이 같다 — 장치 없이 됐다고 하지 않는다', async () => {
  const calls: Record<string, (w: World) => Promise<unknown>> = {
    restore: (w) => w.c.restore(),
    'ptt.enable': (w) => w.room.ptt.enable(),
  }
  const bad: string[] = []
  for (const [name, call] of Object.entries(calls)) for (const lost of ['쉼', '뺏긴 채 쉼'] as const) {
    const ends: Record<string, string> = {}
    for (const at of ['그대로', '방을 고르는 중', '새 서버에 올리는 중', '새 세션에 올리는 중'] as const) {
      const w = await World.up({ micColdAfterMs: 60 })
      await w.enter('r3', SB)
      await w.ok(w.room.ptt.enable())
      const t = trackOf(w, 'microphone')
      if (lost === '뺏긴 채 쉼') { const d = t.mediaStreamTrack as unknown as FT; d.muted = true; d.fire('mute') }
      await when(() => t.core.cold)
      assert.deepEqual([t.core.cold, lit(), t.capture], [true, 0, lost === '쉼' ? 'active' : 'taken'], `판정 불가 — 쉰다(${name} · ${lost})`)
      const up = (): void => { for (const l of w.r.core.links.values()) injectLink(l, { ls: 'OK', everUp: true }) }
      if (at === '새 세션에 올리는 중') await w.newSession(Op.PUBLISH_TRACKS)
      let move: Promise<unknown> | null = null
      if (at === '방을 고르는 중' || at === '새 서버에 올리는 중') {
        w.held.add(Op.AFFILIATION)
        move = w.c.setSpeakingRoom('r3')
        move.catch(() => undefined)
        await w.serve()
        // 빼기 → 옛 서버의 remove → 고르기 → 새 서버의 add 차례로 하나씩 넘긴다
        if (at === '새 서버에 올리는 중') for (const op of [Op.PUBLISH_TRACKS, Op.AFFILIATION, Op.PUBLISH_TRACKS]) { w.held.clear(); w.held.add(op); await w.serve() }
      }
      const ps = { 그대로: 'REGISTERED', '방을 고르는 중': 'IDLE', '새 서버에 올리는 중': 'STAGED', '새 세션에 올리는 중': 'STAGED' }[at]
      assert.deepEqual([t.core.st.ps, t.core.moving, t.core.cold], [ps, at !== '그대로', true], `판정 불가 — ${at}`)
      up()
      const n = nav.gum.length
      const p = call(w).then(() => 'ok', (e: { name: string }) => e.name)
      await w.serve()
      w.held.clear()
      await w.serve(); up()
      const got = await w.ok(p)
      ends[at] = `${got} · ${t.capture} · 연 수 ${nav.gum.length - n}`
      await move
    }
    assert.equal(ends['그대로'], lost === '쉼' ? 'ok · active · 연 수 0' : 'ok · active · 연 수 1', `${name} · ${lost}`)
    for (const [at, v] of Object.entries(ends)) if (v !== ends['그대로']) bad.push(`${name} · ${lost} · ${at}: ${v} (그대로면 ${ends['그대로']})`)
  }
  assert.deepEqual(bad, [])
})

// ══ 여는 도중에 일이 겹친다 ═════════════════════════════════════════════════════════════

/** 밀린 일이 다 돌 때까지 */
const turn = (): Promise<void> => new Promise((r) => setImmediate(r))

/** 여는 데 시간이 걸리는 장치 — 여는 중인 것을 시험이 하나씩 끝낸다 · fail 이면 남이 쥐고 있다 */
function slow(): { open(): Promise<void>; fail: boolean; waiting(): number; restore(): void } {
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  const q: (() => void)[] = []
  const s = { fail: false, waiting: () => q.length, restore: () => { md.getUserMedia = real; for (const f of q.splice(0)) f() }, async open() { q.shift()?.(); await turn(); await turn() } }
  md.getUserMedia = async (c) => {
    await new Promise<void>((r) => q.push(r))
    if (s.fail) throw Object.assign(new Error('busy'), { name: 'NotReadableError' })
    return real(c)
  }
  return s
}

test('K-sym-RULE-SRC-DEVICE-OWNER-4 — 못 연 장치를 스스로 되풀이해 열지 않는다 — 앱이 다시 부르면 한 번 연다', async () => {
  const w = await World.up()
  const cam = await w.ok(w.c.media.enableCamera())
  await w.ok(cam.setMuted(true))
  const s = slow()
  try {
    s.fail = true
    const u = w.c.media.enableCamera({ frameRate: 10 }).then(() => cam.setMuted(false)).then(() => 'ok', (e: { name: string }) => e.name)
    for (let i = 0; i < 20 && !s.waiting(); i++) await tick()

    await s.open()

    assert.equal(await u, 'DEVICE_IN_USE')
    for (const cause of ['a', 'b', 'c']) cam.core.syncOut(cause)
    await w.serve()
    assert.deepEqual([s.waiting(), lit()], [0, 0], 'K-sym-RULE-SRC-DEVICE-OWNER-4 — 스스로 두드리지 않는다')
    s.fail = false
    const again = w.c.media.enableCamera()
    for (let i = 0; i < 20 && !s.waiting(); i++) await tick()
    assert.ok(s.waiting() <= 1)
    while (s.waiting()) await s.open()
    await w.ok(again)
    for (const l of w.r.core.links.values()) injectLink(l, { ls: 'OK', everUp: true })
    await w.ok(w.c.restore())
    assert.equal(cam.capture === 'active' ? lit() : 0, cam.muted ? 0 : 1)
  } finally { s.restore() }
})

test('K-sym-RULE-SRC-DEVICE-OWNER-3①② — 여는 도중에 음소거 · 풀기 · 멈춤 · 되돌림 · 끄기 · 뺏김 · 다시 켜기 · 장치 바꾸기 · 열기 실패가 어떤 차례로 와도 — 한 번에 하나만 열고 · 끝나면 쓸 데와 장치가 맞는다', async () => {
  const had = FakeWS.auto.get(Op.TRACK_SET)
  FakeWS.auto.set(Op.TRACK_SET, {})
  const bad: string[] = []
  const quiet = (p: Promise<unknown>): void => { p.catch(() => undefined) }
  const steps = ['mute', 'unmute', 'suspend', 'restore', 'stop', 'take', 'enable', 'switch', 'fail', 'open'] as const
  type Step = typeof steps[number]
  const x = await pubUp()
  /** 그렇게 될 때까지 — 안 되면 어디서 멈췄는지 */
  const until = async (what: string, ok: () => boolean, step: () => void = () => undefined): Promise<void> => {
    for (let i = 0; !ok(); i++) { if (i > 200) throw new Error(`${n}번째 ${what} — ${x.r.c.media.tracks.map((t) => t.state).join()} · 여는 중 ${x.r.c.media.tracks.map((t) => t.core.device.busy).join()}`); step(); await tick() }
  }
  const reqs = (action: string): Frame[] => x.r.ws.requests(Op.PUBLISH_TRACKS).filter((f) => (f.body as { action: string }).action === action)
  let n = 0
  for (const a of steps) for (const b of steps) for (const c of steps) {
    const s = slow()
    const p = x.r.c.media.enableCamera()
    await until('켜기', () => s.waiting() > 0)
    await s.open()
    n++
    await until('발행', () => reqs('add').length > 0, () => x.peer.settle())
    answerAdd(x, `t-${n}`)
    const cam = await p
    let most = 0
    const act = (k: Step): void => {
      if (k === 'mute') quiet(cam.setMuted(true))
      else if (k === 'unmute') quiet(cam.setMuted(false))
      else if (k === 'suspend') quiet(x.r.c.suspend())
      else if (k === 'restore') quiet(x.r.c.restore())
      else if (k === 'stop') quiet(cam.stop())
      else if (k === 'take') { const t = cam.mediaStreamTrack as unknown as FT; t.muted = true; t.fire('mute') }
      else if (k === 'enable') { if (!cam.core.ended && !cam.core.stopping) quiet(x.r.c.media.enableCamera({ frameRate: 10 + (n % 7) })) }
      else if (k === 'switch') quiet(x.r.c.media.switchDevice('videoinput', n % 2 ? 'cam-1' : null))
      else if (k === 'fail') s.fail = !s.fail
      most = Math.max(most, s.waiting())
    }
    for (const k of [a, b, c]) {
      act(k)
      await turn()
      most = Math.max(most, s.waiting())
      if (k === 'open') await s.open()
    }
    // 남은 열기와 답을 다 끝낸다
    for (let i = 0, still = 0; i < 20 && still < 2; i++) {
      if (s.waiting()) { await s.open(); still = 0 } else { still = cam.core.unmuting ? 0 : still + 1; await tick() }
      most = Math.max(most, s.waiting())
    }
    const t = cam.core
    const lit = nav.gum.filter((g) => g.track.readyState === 'live').length
    const wants = !t.ended && !t.barred && t.capture === 'active'
    // 못 연 뒤에는 쥐지 않은 채 남을 수 있다 — 그 밖에는 쓸 데와 같다
    const failed = [a, b, c].includes('fail')
    if (most > 1 || lit > 1 || (lit === 1) !== t.device.live || (!wants && lit > 0) || (wants && lit === 0 && !failed)) bad.push(`${a} → ${b} → ${c}: 켜진 장치 ${lit} · 쥠 ${t.device.live} · 쓸 데 ${wants} · 함께 연 수 ${most}`)
    s.restore()
    if (x.r.c.suspended) quiet(x.r.c.restore())
    const off = cam.stop()
    await until(`끄기(${a} · ${b} · ${c})`, () => cam.core.ended && reqs('remove').length > 0)
    await off
    x.r.ws.answer(reqs('remove')[0]!, { action: 'remove' })
    await tick()
    nav.gum.length = 0
    x.r.ws.sent.length = 0
  }
  if (had === undefined) FakeWS.auto.delete(Op.TRACK_SET); else FakeWS.auto.set(Op.TRACK_SET, had)
  assert.deepEqual(bad, [], 'K-sym-RULE-SRC-DEVICE-OWNER-3①② — 함께 연 수 · 끝난 뒤의 장치')
})
