// author: kodeholic (powered by Claude)
// SDK:RULE-API-APP-WINS — 앱이 정한 것이 먼저다(멈춤 → 앱 → 자동 → 기본값) · 바뀌면 SDK 가 다시 건다 · 걸 곳이 없어도 적는다 · 앱이 지울 수 있다(context 202612/20261228a).
// ★이름 앞의 A1 ~ F3 은 그 기록 §2 표의 줄이다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick, when } from './_ws.js'
import { SA, SB, up, enter, drain, note, linkOf, joinBody, joinFrame, httpMock, getRoom, fakeTrack, TCODECS, type Rig, type JB } from './_rig.js'
import { nav, dev, pubUp, mic, halfMic, settlePublish, answerLast, answerAdd, wire, live, type X, type FT } from './_pub.js'
import { injectLink } from './_inject.js'
import { Op, type MlineEntry, type TrackEntry } from '../src/internal/wire/ws.js'
import type { LocalTrack, Room } from '../src/index.js'
import { layerOf, layerDue, writeCell } from '../src/domain/trk/layer.js'
import { choose, openWith } from '../src/domain/pub/choice.js'

FakeWS.auto.set(Op.SUBSCRIBE_LAYER, {})

// ══ 받침 ═══════════════════════════════════════════════════════════════════

const tr = (id: string, o: Partial<TrackEntry> = {}): TrackEntry => ({ type: 'individual', room_id: 'r1', track_id: id, kind: 'video', user_id: 'u2', scalability: 'L3T3', ...o })
const row = (mid: string, track_id?: string, kind: 'audio' | 'video' = 'video'): MlineEntry => ({ mid, kind, ssrc: 2147480000 + Number(mid), stream_id: `ox-m${mid}`, ...(track_id ? { track_id, room_id: 'r1' } : {}) })
interface Knob { track: ReturnType<typeof fakeTrack>; getStats(): Promise<unknown>; jitterBufferTarget: number | null }
function seat(r: Rig, mid: string, kind: 'audio' | 'video' = 'video'): Knob {
  linkOf(r, SA)
  const k: Knob = { track: fakeTrack(kind), getStats: async () => new Map(), jitterBufferTarget: null }
  r.peers.get(SA.sfu_id)!.rx.set(mid, k as never)
  return k
}
async function listen(r: Rig, o: JB): Promise<Room> {
  for (const m of o.mlines ?? []) if (m.track_id) seat(r, m.mid, m.kind)
  return enter(r, 'r1', o)
}
const table = (r: Rig, arev: number, mlines: MlineEntry[]): Promise<void> => note(r, Op.MLINE_EVENT, { table: { sfu_id: SA.sfu_id, arev, codecs: TCODECS, mlines } })
type Target = { track_id: string; spatial?: number; temporal?: number; paused?: boolean; priority?: number }
const layers = (r: Rig): Target[] => r.ws.requests(Op.SUBSCRIBE_LAYER).flatMap((f) => (f.body as { targets: Target[] }).targets)
/** 서버가 받은 것을 차례로 겹친 값 — 생략한 칸은 안 바꾼다(연:RULE-SUB-LAYER-PROC) · from 부터 = 새로 뜬 서버가 아는 것 */
const served = (r: Rig, id: string, from = 0): Target => layers(r).slice(from).filter((t) => t.track_id === id).reduce((a, t) => ({ ...a, ...t }), { track_id: id, paused: false, priority: 128 })

/** 보임 · 크기를 시험이 넣는 관측기 */
async function watching(fn: (o: { visible(el: unknown, v: boolean): void; size(el: unknown, w: number, h: number): void }) => Promise<void>): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = ['IntersectionObserver', 'ResizeObserver', 'MediaStream'].map((k) => [k, g[k]] as const)
  const io: ((es: unknown[]) => void)[] = []
  const ro: ((es: unknown[]) => void)[] = []
  g['IntersectionObserver'] = class { constructor(cb: (es: unknown[]) => void) { io.push(cb) } observe(): void {} unobserve(): void {} disconnect(): void {} }
  g['ResizeObserver'] = class { constructor(cb: (es: unknown[]) => void) { ro.push(cb) } observe(): void {} unobserve(): void {} disconnect(): void {} }
  g['MediaStream'] = class { constructor(readonly tracks: unknown[]) {} }
  try {
    await fn({ visible: (el, v) => io.forEach((f) => f([{ target: el, isIntersecting: v }])), size: (el, w, h) => ro.forEach((f) => f([{ target: el, contentRect: { width: w, height: h } }])) })
  } finally { for (const [k, v] of saved) g[k] = v }
}
const videoEl = (w = 1280): HTMLVideoElement => ({ srcObject: null, clientWidth: w, clientHeight: Math.round(w * 9 / 16), play: async () => undefined }) as unknown as HTMLVideoElement
const SETTLE = 5
const calm = (): Promise<void> => tick(SETTLE * 6)

async function camera(x: X, id = 't-cam', o: Record<string, unknown> = {}): Promise<LocalTrack> { const p = x.r.c.media.enableCamera(o); await settlePublish(x, id); return p }
async function off(x: X, t: LocalTrack): Promise<void> { const p = t.stop(); await tick(); answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await p }
const dv = (t: LocalTrack): FT => t.mediaStreamTrack as unknown as FT
const asked = (i = -1): { exact?: string; ideal?: string } | undefined => nav.gum.at(i)!.c.deviceId as { exact?: string; ideal?: string } | undefined
const facing = (i = -1): unknown => nav.gum.at(i)!.c.facingMode
/** 전화가 장치를 가져갔다 */
async function take(t: LocalTrack): Promise<void> { dv(t).muted = true; dv(t).fire('mute'); await tick(5); assert.equal(t.capture, 'taken', '판정 불가 — 뺏긴 상태') }

// ══ 판정 함수 — 멈춤 → 앱 → 자동 → 기본값 ═══════════════════════════════════

test('RULE-API-APP-WINS 판정 — layerOf · layerDue · writeCell: 순서 · 화질은 낮은 쪽 · 범위 밖은 자른다 · 멈춘 동안은 paused 하나 · 모르는 칸은 다시 낸다', () => {
  const top = { spatial: 2, temporal: 2 }
  const of = (hold: boolean, app: object, auto: object, t: typeof top | null = top): unknown => layerOf({ hold, app, auto }, t)
  assert.deepEqual(of(false, {}, {}), { paused: false, priority: 128, spatial: 2, temporal: 2 }, '아무도 안 정했으면 기본값')
  assert.deepEqual(of(false, {}, { paused: true, priority: 10, spatial: 1 }), { paused: true, priority: 10, spatial: 1, temporal: 2 }, '자동')
  assert.deepEqual(of(false, { paused: false, priority: 999, spatial: 0 }, { paused: true, priority: 10, spatial: 1 }), { paused: false, priority: 255, spatial: 0, temporal: 2 }, '앱이 먼저 · 화질은 낮은 쪽')
  assert.deepEqual(of(false, { spatial: 9 }, { spatial: 1 }), { paused: false, priority: 128, spatial: 1, temporal: 2 }, '앱의 상한이 높으면 자동이 정한다')
  assert.deepEqual(of(true, { paused: false, priority: 7 }, {}), { paused: true }, '멈춤이 맨 앞 · 다른 칸은 되돌릴 때')
  assert.deepEqual(of(false, { spatial: 0 }, {}, null), { paused: false, priority: 128 }, '레이어가 없는 트랙엔 화질 칸을 싣지 않는다')
  assert.deepEqual(writeCell({ paused: true, spatial: 1 }, { paused: null, priority: 3 }), { spatial: 1, priority: 3 }, 'null 은 그 칸만 지운다')
  const want = layerOf({ hold: false, app: { priority: 7 }, auto: {} }, top)
  assert.deepEqual(layerDue(want, undefined, undefined, {}, top), { priority: 7 }, '서버의 처음 값과 다른 칸만')
  assert.deepEqual(layerDue(want, { priority: 7 }, undefined, {}, top), {}, '아는 값이면 0')
  assert.deepEqual(layerDue(want, undefined, { priority: 7, paused: false }, {}, top), { paused: false, priority: 7 }, '아는지 모르는 칸은 다시')
  assert.deepEqual(layerDue(want, { priority: 7 }, undefined, { priority: 7 }, top), { priority: 7 }, '앱이 이번에 준 칸은 늘')
})

test('RULE-API-APP-WINS 판정 — openWith · choose: 앱이 고른 것 → 쥐고 있던 장치 → 기본값', () => {
  const open = (choice: object, held: string | undefined, base: object, there = true): unknown => openWith({ choice, held, base, present: () => there })
  assert.deepEqual(open({ deviceId: 'a' }, 'h', { deviceId: 'b' }), { deviceId: 'a' })
  assert.deepEqual(open({ deviceId: 'a' }, 'h', {}, false), { deviceId: 'h' }, '고른 장치가 없으면 쥐고 있던 것으로 잇는다')
  assert.deepEqual(open({ deviceId: 'a' }, undefined, {}, false), { deviceId: 'a' }, '쥔 것도 없으면 고른 것을 그대로 찾는다 — 못 찾는 사실은 여는 쪽이 알린다')
  assert.deepEqual(open({}, 'h', { deviceId: 'b', facingMode: 'user' }), { deviceId: 'h', facingMode: 'user' })
  assert.deepEqual(open({}, undefined, { deviceId: 'b', facingMode: 'user' }), { deviceId: 'b', facingMode: 'user' })
  assert.deepEqual(open({ facingMode: 'environment' }, undefined, { deviceId: 'b', facingMode: 'user' }), { facingMode: 'environment' }, '방향만 골랐으면 기본 장치를 쓰지 않는다')
  assert.deepEqual(choose({ deviceId: 'a', facingMode: 'user' }, { facingMode: 'environment' }), { facingMode: 'environment' }, '방향만 주면 앞서 고른 장치는 지운다')
  assert.deepEqual(choose({ facingMode: 'user' }, { deviceId: 'a' }), { deviceId: 'a', facingMode: 'user' }, '장치를 주면 방향은 남는다')
  assert.deepEqual(choose({ deviceId: 'a' }, null), { deviceId: 'a' }, '고르지 않았으면 그대로')
})

// ══ 받을 레이어 ══════════════════════════════════════════════════════════════

test('K-sym-RULE-API-APP-WINS-1① · A1 — 앱이 끈 영상은 타일이 숨었다 다시 보여도 꺼진 채다 · 앱이 정한 priority 도 그대로 · null 로 지우면 자동으로 돌아간다', async () => {
  await watching(async (o) => {
    const r = await up({ adaptiveStreamSettleMs: SETTLE })
    const h = await listen(r, { tracks: [tr('t2')], mlines: [row('0', 't2')] })
    const t = h.tracks[0]!
    const el = videoEl()
    t.attach(el); await calm()
    assert.deepEqual([served(r, 't2').paused, served(r, 't2').priority], [false, 200], '판정 불가 — 자동이 돈다')
    await t.setLayer({ paused: true, priority: 77 })
    o.visible(el, false); await calm()
    o.visible(el, true); await calm()
    o.size(el, 320, 180); await calm()
    assert.deepEqual([served(r, 't2').paused, served(r, 't2').priority], [true, 77], 'K-sym-RULE-API-APP-WINS-1① A1 — 앱이 정한 paused · priority 를 자동이 덮지 않는다')
    await t.setLayer({ paused: null, priority: null })
    assert.deepEqual([served(r, 't2').paused, served(r, 't2').priority], [false, 200], 'K-sym-RULE-API-APP-WINS-1① A1 — null 로 지운 칸은 지금 보기의 자동 값으로 돌아간다')
    await r.c.close()
  })
})

test('K-sym-RULE-API-APP-WINS-1① · A1 — 앱이 받겠다고(paused:false) 한 영상은 안 보여도 받는다 · 앱의 spatial 은 상한이라 자동은 더 낮출 수만 있다', async () => {
  await watching(async (o) => {
    const r = await up({ adaptiveStreamSettleMs: SETTLE })
    const h = await listen(r, { tracks: [tr('t2')], mlines: [row('0', 't2')] })
    const t = h.tracks[0]!
    const el = videoEl()
    await t.setLayer({ paused: false, spatial: 1 })
    t.attach(el); await calm()
    assert.equal(served(r, 't2').spatial, 1, 'K-sym-RULE-API-APP-WINS-1① A1 — 큰 타일이어도 앱의 상한 1 을 넘지 않는다')
    o.size(el, 160, 90); await calm()
    assert.equal(served(r, 't2').spatial, 0, 'K-sym-RULE-API-APP-WINS-1① A1 — 작은 타일이면 자동이 더 낮춘다')
    o.size(el, 1280, 720); await calm()
    assert.equal(served(r, 't2').spatial, 1, 'K-sym-RULE-API-APP-WINS-1① A1 — 다시 커지면 앱의 상한까지만')
    o.visible(el, false); await calm()
    assert.deepEqual([served(r, 't2').paused, served(r, 't2').spatial], [false, 1], 'K-sym-RULE-API-APP-WINS-1① A1 — 앱이 받겠다고 했으면 안 보여도 받는다 · 화질은 보기 크기대로')
    await t.setLayer({ spatial: null })
    assert.equal(served(r, 't2').spatial, 2, 'K-sym-RULE-API-APP-WINS-1① A1 — 상한을 지우면 그 보기 크기의 단으로')
    await r.c.close()
  })
})

test('K-sym-RULE-API-APP-WINS-2① · A2 — 그 방 트랙을 새로 받으면(재동기) 앱이 정한 값과 살아 있는 보기의 자동 값을 앱이 다시 부르지 않아도 한 번 다시 낸다 · 낸 적 없는 트랙은 0', async () => {
  await watching(async () => {
    const http = httpMock(() => ({ status: 200, body: getRoom('r1', 9, [], 'e1', [tr('t2'), tr('t3'), tr('t4')]) }))
    try {
      const r = await up({ adaptiveStreamSettleMs: SETTLE })
      const h = await listen(r, { tracks: [tr('t2'), tr('t3'), tr('t4')], mlines: [row('0', 't2'), row('1', 't3'), row('2', 't4')] })
      await h.tracks.find((t) => t.id === 't2')!.setLayer({ paused: true })
      h.tracks.find((t) => t.id === 't3')!.attach(videoEl(160)); await calm()
      const n = layers(r).length
      await note(r, Op.ROOM_EVENT, { type: 'sync_required', room_id: 'r1', reason: 'x' })
      await tick(20)
      const again = layers(r).slice(n)
      assert.deepEqual(again.map((t) => t.track_id).sort(), ['t2', 't3'], 'K-sym-RULE-API-APP-WINS-2① A2 — 낸 적이 있는 트랙마다 하나 · 낸 적 없는 트랙 0')
      assert.deepEqual([served(r, 't2', n).paused, served(r, 't3', n).priority, served(r, 't3', n).spatial], [true, 200, 0], 'K-sym-RULE-API-APP-WINS-2① A2 — 새로 시작한 서버도 앱 값 · 자동 값을 안다')
      await r.c.close()
    } finally { http.restore() }
  })
})

test('K-sym-RULE-API-APP-WINS-2① · A2 — 미디어 서버가 다시 떠서 SDK 가 다시 들어가면 새 핸들이어도 앱이 정한 값을 다시 낸다', async () => {
  const r = await up()
  const o: JB = { tracks: [tr('t2')], mlines: [row('0', 't2')] }
  const h = await listen(r, { ...o, epoch: 'e1' })
  await h.tracks[0]!.setLayer({ paused: true, spatial: 0 })
  h.tracks[0]!.setReceive({ playoutDelayMs: 300 })
  const was = r.peers.get(SA.sfu_id)!
  const n = layers(r).length
  const joins = r.ws.requests(Op.ROOM_JOIN).length
  linkOf(r, SA).fact({ t: 'sctp', state: 'closed' })
  for (let i = 0; i < 50 && r.ws.requests(Op.ROOM_JOIN).length === joins; i++) await tick()
  seat(r, '0')
  r.ws.answer(joinFrame(r.ws, 'r1'), joinBody(r, 'r1', { ...o, epoch: 'e2', arev: 1 }))
  await tick(5); await drain(r); await tick(5)
  assert.deepEqual([served(r, 't2', n).paused, served(r, 't2', n).spatial], [true, 0], 'K-sym-RULE-API-APP-WINS-2① A2 — 새 서버에 앱이 정한 값을 다시 낸다')
  const now = r.peers.get(SA.sfu_id)!
  assert.notEqual(now, was, '판정 불가 — 새 연결이다')
  assert.equal((now.rx.get('0') as unknown as Knob).jitterBufferTarget, 300, 'K-sym-RULE-API-APP-WINS-2② C1 — 다시 들어가 새 연결에 선 줄에도 지연을 다시 건다')
  await r.c.close()
})

test('K-sym-RULE-API-APP-WINS-2① · A2 — 멈춘 동안 구독을 새로 받아도 되돌리면 앱이 정한 값이 새 서버에 간다 · 닿았는지 모르는 요청 뒤에는 이전 값을 다시 낸다', async () => {
  const http = httpMock(() => ({ status: 200, body: getRoom('r1', 9, [], 'e1', [tr('t2')]) }))
  try {
    const r = await up(); live.push(r)
    const h = await listen(r, { tracks: [tr('t2')], mlines: [row('0', 't2')] })
    await h.tracks[0]!.setLayer({ priority: 77, spatial: 1 })
    await h.suspend(); await tick(5)
    const n = layers(r).length
    await note(r, Op.ROOM_EVENT, { type: 'sync_required', room_id: 'r1', reason: 'x' }); await tick(20)
    assert.deepEqual(layers(r).slice(n), [{ track_id: 't2', paused: true }], 'K-sym-RULE-API-APP-WINS-2① A2 — 멈춘 동안은 멈춤만 다시 낸다')
    injectLink(linkOf(r, SA), { ls: 'OK', everUp: true })
    await h.restore(); await tick(5)
    assert.deepEqual([served(r, 't2', n).paused, served(r, 't2', n).priority, served(r, 't2', n).spatial], [false, 77, 1], 'K-sym-RULE-API-APP-WINS-2① A2 — 되돌리면 앱이 정한 값')
    const sub = r.core.rooms.get('r1')!.trk.sub
    const real = r.core.rooms.get('r1')!.request
    r.core.rooms.get('r1')!.request = () => Promise.reject(new Error('cut'))
    await assert.rejects(h.tracks[0]!.setLayer({ priority: 88 }))
    r.core.rooms.get('r1')!.request = real
    sub.follow(['t2'], 'test'); await tick(5)
    assert.equal(served(r, 't2', n).priority, 77, 'K-sym-RULE-API-APP-WINS-2① A2 — 실패한 호출은 이전 값으로 돌아가고 다음에 그 값이 나간다')
  } finally { http.restore() }
})

// ══ 수신 지연 ═══════════════════════════════════════════════════════════════

test('K-sym-RULE-API-APP-WINS-2② · 3② · C1 — setReceive 는 저장된다: 줄이 바뀌어도 새 수신기에 다시 건다 · 줄이 없을 때 불러도 줄이 오면 건다 · null 이면 지운다', async () => {
  const r = await up()
  const h = await listen(r, { tracks: [tr('t2')], mlines: [row('0', 't2')] })
  const t = h.tracks[0]!
  const peer = r.peers.get(SA.sfu_id)!
  t.setReceive({ playoutDelayMs: 300 })
  assert.equal((peer.rx.get('0') as unknown as Knob).jitterBufferTarget, 300, '판정 불가 — 지금 줄에 건다')
  const k1 = seat(r, '1')
  await table(r, 2, [row('0'), row('1', 't2')]); await drain(r)
  assert.equal(k1.jitterBufferTarget, 300, 'K-sym-RULE-API-APP-WINS-2② C1 — 줄이 바뀌면 SDK 가 새 수신기에 다시 건다')
  await t.setLayer({ paused: true })
  await table(r, 3, [row('0'), row('1')]); await drain(r)
  t.setReceive({ playoutDelayMs: 500 })
  const k2 = seat(r, '2')
  await t.setLayer({ paused: false })
  await table(r, 4, [row('0'), row('1'), row('2', 't2')]); await drain(r)
  assert.equal(k2.jitterBufferTarget, 500, 'K-sym-RULE-API-APP-WINS-3② C1 — 줄이 없을 때 정한 값도 줄이 오면 건다')
  t.setReceive({ playoutDelayMs: null })
  const k3 = seat(r, '3')
  await table(r, 5, [row('0'), row('1'), row('2'), row('3', 't2')]); await drain(r)
  assert.deepEqual([k2.jitterBufferTarget, k3.jitterBufferTarget], [null, null], 'K-sym-RULE-API-APP-WINS-2② C1 — null 이면 지운다')
  await r.c.close()
})

test('K-sym-RULE-TRK-RECV-PAUSE-4 · C2 — 한 사람에게 준 지연이 그 줄의 다음 주인에게 남지 않는다', async () => {
  const r = await up()
  const h = await listen(r, { tracks: [tr('t2'), tr('t3')], mlines: [row('0', 't2')] })
  const k0 = r.peers.get(SA.sfu_id)!.rx.get('0') as unknown as Knob
  h.tracks[0]!.setReceive({ playoutDelayMs: 400 })
  const k1 = seat(r, '1')
  await table(r, 2, [row('0', 't3'), row('1', 't2')]); await drain(r)
  assert.deepEqual([k0.jitterBufferTarget, k1.jitterBufferTarget], [null, 400], 'K-sym-RULE-TRK-RECV-PAUSE-4 C2 — 줄의 지연은 지금 주인의 것이다')
  await r.c.close()
})

// ══ 장치 고르기 ═════════════════════════════════════════════════════════════

test('K-sym-RULE-API-APP-WINS-1② · B1 — enableMicrophone({ deviceId }) 는 명시 선택이다: 새 장치를 꽂아도 그 마이크 · 뽑았다 다시 꽂으면 돌아간다', async () => {
  const x = await pubUp()
  const m = await mic(x, 't-mic', { deviceId: 'mic-2' })
  await tick(5)
  assert.equal(x.r.c.media.devices.preferred.audioinput, 'mic-2', 'K-sym-RULE-API-APP-WINS-1② B1 — 켤 때 준 장치도 명시 선택에 적힌다')
  nav.devices = [...nav.devices, dev('audioinput', 'mic-3')]; nav.fire(); await tick(5)
  assert.equal(dv(m).deviceId, 'mic-2', 'K-sym-RULE-API-APP-WINS-1② B1 — 새 장치를 꽂아도 앱이 고른 마이크 그대로')
  nav.devices = nav.devices.filter((d) => d.deviceId !== 'mic-2'); nav.fire(); await tick(5)
  assert.notEqual(dv(m).deviceId, 'mic-2', '판정 불가 — 뽑히면 대체로 잇는다')
  nav.devices = [...nav.devices, dev('audioinput', 'mic-2')]; nav.fire(); await tick(5)
  assert.equal(dv(m).deviceId, 'mic-2', 'K-sym-RULE-API-APP-WINS-1② B1 — 다시 꽂으면 앱이 고른 마이크로 돌아간다')
})

test('K-sym-RULE-API-APP-WINS-1② · B1 — ptt.enable · acquire 의 deviceId 도 명시 선택이다 · 뒤에 올린 둘째 카메라의 선택이 먼저 켠 카메라를 옮기지 않는다', async () => {
  const x = await pubUp()
  const p = x.room.ptt.enable({ deviceId: 'mic-2' })
  await settlePublish(x, 't-half'); await p; await tick(5)
  assert.equal(x.r.c.media.devices.preferred.audioinput, 'mic-2', 'K-sym-RULE-API-APP-WINS-1② B1 — ptt.enable')
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2'), dev('videoinput', 'cam-3')]
  const [c1] = await x.r.c.media.acquire({ camera: { deviceId: 'cam-2' } })
  assert.equal(x.r.c.media.devices.preferred.videoinput, 'cam-2', 'K-sym-RULE-API-APP-WINS-1② B1 — acquire')
  await c1!.stop()
  const a = await camera(x, 't-a')
  const [b] = await x.r.c.media.acquire({ camera: { deviceId: 'cam-3' } }) as [LocalTrack]
  const pb = x.r.c.media.publish(b); await settlePublish(x, 't-b'); await pb
  nav.devices = [...nav.devices, dev('videoinput', 'cam-4')]; nav.fire(); await tick(5)
  assert.deepEqual([dv(a).deviceId, dv(b).deviceId], ['cam-2', 'cam-3'], 'K-sym-RULE-API-APP-WINS-1② B1 — 트랙마다 켤 때의 선택을 따른다')
})

test('K-sym-RULE-API-APP-WINS-1③ · B2 — 앱 소스가 나가는 동안 고른 장치는 replaceSource(null) 로 돌아올 때 잡는다(마이크 · 카메라)', async () => {
  const x = await pubUp()
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  const m = await mic(x)
  const c = await camera(x)
  const old = [dv(m), dv(c)]
  await m.replaceSource((await import('./_pub.js')).ft('audio', 'app'))
  await c.replaceSource((await import('./_pub.js')).ft('video', 'app'))
  const n = nav.gum.length
  await x.r.c.media.switchDevice('audioinput', 'mic-2')
  await x.r.c.media.switchDevice('videoinput', 'cam-2')
  assert.deepEqual([nav.gum.length - n, m.owner, dv(m).deviceId], [0, 'external', 'app'], '앱 소스가 나가는 동안은 적어만 둔다')
  await m.replaceSource(null)
  await c.replaceSource(null)
  assert.deepEqual([dv(m).deviceId, dv(c).deviceId], ['mic-2', 'cam-2'], 'K-sym-RULE-API-APP-WINS-1③ B2 — 돌아올 때 그 사이 고른 장치를 잡는다')
  assert.deepEqual(old.map((t) => t.stops), [1, 1], 'K-sym-RULE-API-APP-WINS-1③ B2 — 보관하던 옛 장치는 놓는다')
  assert.equal(x.peer.slots.every((s) => s.transceiver.sender.track?.deviceId !== 'app'), true, 'K-sym-RULE-API-APP-WINS-1③ B2 — 송신기에도 새 장치가 얹힌다')
})

test('K-sym-RULE-API-APP-WINS-1② · B3 — 장치를 고른 뒤 방향만 주고 카메라를 켜면 뒤에 부른 방향이 이긴다 · 고른 장치가 없어 다시 열 때는 앱이 준 방향으로', async () => {
  const x = await pubUp()
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  await x.r.c.media.switchDevice('videoinput', 'cam-2')
  const c = await camera(x, 't-cam', { facingMode: 'environment' })
  assert.deepEqual([asked(), facing()], [undefined, { ideal: 'environment' }], 'K-sym-RULE-API-APP-WINS-1② B3 — 앞서 고른 장치 대신 방향으로 연다')
  assert.equal(x.r.c.media.devices.preferred.videoinput, undefined, 'K-sym-RULE-API-APP-WINS-1② B3 — 앞서 고른 장치는 지워졌다')
  await x.r.c.media.switchDevice('videoinput', 'cam-2')
  assert.deepEqual([asked(), facing()], [{ exact: 'cam-2' }, { ideal: 'environment' }], 'K-sym-RULE-API-APP-WINS-1② B3 — 장치를 고르면 방향은 그 장치가 없을 때 쓸 값으로 남는다')
  nav.devices = nav.devices.filter((d) => d.deviceId !== 'cam-2'); nav.fire(); await tick(5)
  assert.deepEqual([c.state, asked(), facing()], ['sending', undefined, { ideal: 'environment' }], 'K-sym-RULE-API-APP-WINS-1② B3 — 고른 카메라가 뽑히면 앱이 준 방향으로 잇는다')
  await off(x, c)
  await x.r.c.media.switchDevice('videoinput', 'cam-1')
  await camera(x, 't-cam2', { deviceId: 'cam-9' })
  assert.deepEqual([asked(), x.r.c.media.devices.preferred.videoinput], [{ exact: 'cam-9' }, 'cam-9'], 'K-sym-RULE-API-APP-WINS-1② B3 — 뒤에 준 장치가 이긴다')
})

test('K-sym-RULE-API-APP-WINS-1④ · B4 — 뺏긴 카메라 · 마이크를 옵션을 주고 다시 켜면 그 옵션으로 연다 · 주지 않은 것은 그대로', async () => {
  const x = await pubUp()
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  const c = await camera(x, 't-cam', { width: 640, height: 360 })
  await take(c); answerLast(x, Op.TRACK_SET, {}); await tick()
  const back = x.r.c.media.enableCamera({ deviceId: 'cam-2', facingMode: 'user', frameRate: 10, encoding: { maxBitrate: 123_000 } })
  await tick(5); answerLast(x, Op.TRACK_SET, {})
  assert.equal((await back).trackId, c.trackId, '판정 불가 — 같은 트랙을 다시 연다')
  const g = nav.gum.at(-1)!.c
  assert.deepEqual([asked(), g.facingMode, g.frameRate, g.width], [{ exact: 'cam-2' }, { ideal: 'user' }, { ideal: 10 }, { ideal: 640 }], 'K-sym-RULE-API-APP-WINS-1④ B4 — 새 장치 · 방향 · 프레임으로 열고 주지 않은 크기는 그대로')
  const sent = x.peer.slots.map((s) => s.transceiver.sender).find((s) => s.track === (dv(c) as never))!
  assert.equal(sent.params.at(-1)!.encodings[0]!['maxBitrate'], 123_000, 'K-sym-RULE-API-APP-WINS-1④ B4 — 인코딩 값도 그 트랙에 걸린다')
  assert.equal(x.r.c.media.devices.preferred.videoinput, 'cam-2', 'K-sym-RULE-API-APP-WINS-1④ B4 — 명시 선택에도 적힌다')
  const m = await mic(x)
  await take(m); answerLast(x, Op.TRACK_SET, {}); await tick()
  const mb = x.r.c.media.enableMicrophone({ deviceId: 'mic-2', capture: { echoCancellation: false } })
  await tick(5); answerLast(x, Op.TRACK_SET, {}); await mb
  assert.deepEqual([asked(), nav.gum.at(-1)!.c.echoCancellation], [{ exact: 'mic-2' }, false], 'K-sym-RULE-API-APP-WINS-1④ B4 — 마이크도 같다')
})

test('K-sym-RULE-API-APP-WINS-1④ · B4 — 뺏긴 반이중 마이크를 ptt.enable 로, 뺏긴 반이중 영상을 ptt.enableVideo 로 다시 켤 때도 그 옵션으로 연다', async () => {
  const x = await pubUp()
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  const h = await halfMic(x)
  const t = h.track as unknown as FT
  t.muted = true; t.fire('mute'); await tick(5)
  assert.equal(h.capture, 'taken', '판정 불가')
  await x.room.ptt.enable({ deviceId: 'mic-2' })
  assert.deepEqual(asked(), { exact: 'mic-2' }, 'K-sym-RULE-API-APP-WINS-1④ B4 — ptt.enable')
  const p = x.room.ptt.enableVideo(); await settlePublish(x, 't-hv')
  const v = await p
  await take(v)
  await x.room.ptt.enableVideo({ deviceId: 'cam-2' })
  // 카메라를 연 뒤 쥔 마이크를 다시 잡는다(SDK:RULE-SRC-MIC-REGRAB) — 영상 요청만 본다
  assert.deepEqual(nav.gum.filter((g) => g.kind === 'video').at(-1)!.c.deviceId, { exact: 'cam-2' }, 'K-sym-RULE-API-APP-WINS-1④ B4 — ptt.enableVideo')
})

test('K-sym-RULE-API-APP-WINS-3③ · F3 — createClient 의 카메라 방향 · 장치 · 시뮬캐스트 층의 축소와 시간 층이 버려지지 않는다 · 앱이 고른 것이 그보다 먼저다', async () => {
  const x = await pubUp({
    captureDefaults: { camera: { facingMode: 'user', deviceId: 'cam-1' } },
    publishDefaults: { simulcastLayers: [{ rid: 'l', scaleResolutionDownBy: 3, maxBitrate: 100_000, scalabilityMode: 'L1T2' }, { rid: 'h', scaleResolutionDownBy: 1, maxBitrate: 900_000, scalabilityMode: 'L1T2' }] },
  })
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  const c = await camera(x, 't-cam', { simulcast: true })
  assert.deepEqual([asked(), facing()], [{ exact: 'cam-1' }, { ideal: 'user' }], 'K-sym-RULE-API-APP-WINS-3③ F3 — 기본 방향 · 장치로 연다')
  assert.equal(x.r.c.media.devices.preferred.videoinput, undefined, 'K-sym-RULE-API-APP-WINS-3③ F3 — 기본값은 명시 선택이 아니다')
  assert.deepEqual((x.peer.slots.at(-1)!.encodings as { rid: string; scaleResolutionDownBy: number; scalabilityMode: string }[]).map((e) => [e.rid, e.scaleResolutionDownBy, e.scalabilityMode]), [['l', 3, 'L1T2'], ['h', 1, 'L1T2']], 'K-sym-RULE-API-APP-WINS-3③ F3 — 층의 축소 · 시간 층')
  await x.r.c.media.switchDevice('videoinput', 'cam-2')
  assert.deepEqual(asked(), { exact: 'cam-2' }, 'K-sym-RULE-API-APP-WINS-3③ F3 — 앱이 고른 장치가 먼저')
  await off(x, c)
  await x.r.c.media.switchDevice('videoinput', null)
  await camera(x, 't-cam2', { facingMode: 'environment' })
  assert.deepEqual([asked(), facing()], [undefined, { ideal: 'environment' }], 'K-sym-RULE-API-APP-WINS-3③ F3 — 앱이 준 방향이 기본 장치 · 방향보다 먼저')
})

test('F2 — 앱 트랙으로 켠 반이중 마이크: replaceSource(null) 뒤 멈추고 새로 켜면 옛 앱 트랙을 다시 쓰지 않는다', async () => {
  const x = await pubUp()
  const { ft } = await import('./_pub.js')
  const mine = ft('audio', 'app')
  const p = x.room.ptt.enable({ track: mine })
  await settlePublish(x, 't-half'); await p
  const h = x.r.core.media.halfMic('sfu-a')!
  await h.replaceSource(null)
  const s = h.stop(); await tick(); answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await s
  const n = nav.gum.length
  const q = x.room.ptt.enable(); await settlePublish(x, 't-half2'); await q
  assert.deepEqual([nav.gum.length - n, (x.r.core.media.halfMic('sfu-a')!.track as unknown as FT) !== (mine as never)], [1, true], 'F2 — 새 마이크는 장치를 연다')
})

// ══ 무발화 시간 ═════════════════════════════════════════════════════════════

test('K-sym-RULE-API-APP-WINS-3① · E1 — 마이크를 켜기 전에 부른 keepWarm(Infinity) 도 저장되어 나중에 켠 마이크에 걸린다', async () => {
  const x = await pubUp({ micColdAfterMs: 15 })
  x.room.ptt.keepWarm(Infinity)
  const h = await halfMic(x)
  await tick(60)
  assert.equal(h.cold, false, 'K-sym-RULE-API-APP-WINS-3① E1 — 내리지 말라고 했으면 내리지 않는다')
  x.room.ptt.keepWarm(0)
  await when(() => h.cold)
  assert.equal(h.cold, true, 'K-sym-RULE-API-APP-WINS-3① E1 — 0 이면 클라이언트 값으로 돌아간다')
})

test('E2 — keepWarm(Infinity) 는 발언 방을 다른 서버로 옮겨도 남는다', async () => {
  const x = await pubUp({ micColdAfterMs: 40 })
  const h = await halfMic(x)
  x.room.ptt.keepWarm(Infinity)
  await enter(x.r, 'r3', { sc: SB })
  wire(x.r, SB, x.log)
  const aff = async (body: unknown): Promise<void> => { await tick(); x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), body); await tick(); await tick() }
  const sw = x.r.c.setSpeakingRoom('r3')
  await aff({ sub_rooms: ['r1'], pub_room: null, cause: 'user' })
  answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(); await tick()
  await aff({ sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' })
  await sw
  await drain(x.r, SB)
  answerAdd(x, 't-half-b'); await tick(); await tick()
  assert.equal(h.server, 'sfu-b', '판정 불가 — 새 서버에 섰다')
  h.device.recount()
  await tick(120)
  assert.equal(h.cold, false, 'E2 — 서버를 옮겨도 내리지 않는다')
})

// ══ 발언 방 ═════════════════════════════════════════════════════════════════

test('K-sym-RULE-API-APP-WINS-2③ · D1 — 서버 복구 중에 뺀 발언 방은 복구가 끝나도 다시 서지 않는다 · 대조군: 빼지 않았으면 되찾는다', async () => {
  for (const drop of [true, false]) {
    const r = await up()
    live.push(r)
    await enter(r, 'r1', { mode: 'talk', pub: 'r1' })
    const joins = r.ws.requests(Op.ROOM_JOIN).length
    linkOf(r, SA).fact({ t: 'sctp', state: 'closed' })
    await tick()
    assert.equal(r.c.speakingRoom, null, '판정 불가 — 복구 중')
    if (drop) await r.c.setSpeakingRoom(null)
    for (let i = 0; i < 50 && r.ws.requests(Op.ROOM_JOIN).length === joins; i++) await tick()
    linkOf(r, SA)
    r.ws.answer(joinFrame(r.ws, 'r1'), joinBody(r, 'r1', { pub: null }))
    await tick(5)
    assert.equal(r.ws.requests(Op.AFFILIATION).filter((f) => (f.body as { pub_select?: string }).pub_select === 'r1').length, drop ? 0 : 1, `K-sym-RULE-API-APP-WINS-2③ D1 — ${drop ? '뺐으면 되찾지 않는다' : '빼지 않았으면 되찾는다'}`)
  }
})

// ══ 음소거 ══════════════════════════════════════════════════════════════════

const duplexTo = async (x: X, t: LocalTrack, d: 'full' | 'half'): Promise<void> => {
  const p = t.setDuplex(d); await tick(5)
  x.r.ws.answer(x.r.ws.requests(Op.TRACK_SET).filter((f) => 'duplex' in (f.body as object)).at(-1)!, { duplex: d }); await p; await tick(5)
}
const mutedSets = (x: X): unknown[] => x.r.ws.requests(Op.TRACK_SET).map((f) => f.body as { muted?: boolean }).filter((b) => 'muted' in b).map((b) => b.muted)
const ackSet = async (x: X): Promise<void> => { answerLast(x, Op.TRACK_SET, {}); await tick(5) }
const senderOf = (x: X, kind: 'audio' | 'video'): X['peer']['slots'][number]['transceiver']['sender'] => x.peer.slots.find((s) => s.kind === kind)!.transceiver.sender
/** 송신기에 얹는 순간의 enabled — 열린 채 얹으면 그만큼 샌다 */
function mounts(x: X, kind: 'audio' | 'video'): boolean[] {
  const s = senderOf(x, kind), put = s.replaceTrack, seen: boolean[] = []
  s.replaceTrack = (t) => { if (t) seen.push(t.enabled); return put(t) }
  return seen
}

test('K-sym-RULE-API-APP-WINS-4① · J1 — 음소거한 마이크 · 카메라를 무전으로 바꾸면 허가 동안 나가고 · 회의로 돌아오면 다시 음소거다(열린 채 얹지 않는다)', async () => {
  for (const kind of ['audio', 'video'] as const) {
    const x = await pubUp()
    const t = kind === 'audio' ? await mic(x) : await camera(x)
    void t.setMuted(true); await tick(5); await ackSet(x)
    const gum = nav.gum.length
    await duplexTo(x, t, 'half')
    assert.deepEqual([t.duplex, t.muted, dv(t).enabled, dv(t).readyState, nav.gum.length - gum], ['half', true, true, 'live', kind === 'audio' ? 0 : 1], `K-sym-RULE-API-APP-WINS-4① J1 ${kind} — 앱의 값은 남고 무전 동안은 적용하지 않는다`)
    const seen = mounts(x, kind)
    t.core.floorOpen(); await tick(5)
    assert.deepEqual([seen, senderOf(x, kind).track === (dv(t) as unknown)], [[true], true], `K-sym-RULE-API-APP-WINS-4① J1 ${kind} — 허가 동안 정상으로 나간다`)
    t.core.floorClose(); await tick(5)
    seen.length = 0
    await duplexTo(x, t, 'full')
    assert.deepEqual([t.muted, dv(t).enabled, seen, mutedSets(x)], [true, false, [false], [true, true]], `K-sym-RULE-API-APP-WINS-4② J1 ${kind} — 막은 채 얹고 그다음 서버에 알린다`)
    if (kind === 'video') assert.equal(dv(t).readyState, 'ended', 'K-sym-RULE-API-APP-WINS-4② J1 — 음소거한 카메라는 장치를 놓는다')
    await ackSet(x)
    const u = t.setMuted(false); await tick(5); await ackSet(x); await u
    assert.deepEqual([t.muted, dv(t).enabled], [false, true], `J1 ${kind} — 풀면 다시 나간다`)
  }
})

test('K-sym-RULE-API-APP-WINS-4③ · J1 — 멈춘 동안 바꿔도 음소거가 남는다 · 대조군: 음소거하지 않은 트랙은 되돌리면 나간다', async () => {
  for (const muted of [true, false]) for (const first of ['suspend', 'half'] as const) {
    const x = await pubUp()
    const t = await mic(x)
    if (muted) { void t.setMuted(true); await tick(5); await ackSet(x) }
    if (first === 'half') await duplexTo(x, t, 'half')
    await x.room.suspend(); await tick(5)
    if (first === 'suspend') { if (!muted) await ackSet(x); await duplexTo(x, t, 'half') }
    const seen = mounts(x, 'audio')
    await duplexTo(x, t, 'full')
    assert.deepEqual([t.muted, dv(t).enabled, seen, mutedSets(x).at(-1)], [muted, false, [false], true], `J1 ${first} — 멈춘 동안은 닫힌 채`)
    await ackSet(x)
    injectLink(x.r.core.links.get('sfu-a')!, { ls: 'UP', dcReady: true, est: true })
    void x.room.restore().catch(() => undefined); await tick(5)
    assert.deepEqual([t.muted, dv(t).enabled, mutedSets(x).at(-1)], [muted, !muted, muted], `K-sym-RULE-API-APP-WINS-4③ J1 ${first} · ${muted ? '음소거' : '대조군'} — 되돌린 뒤`)
  }
})

test('K-sym-RULE-API-APP-WINS-4④ · J1 — 이어받은 서버 값이 전이중이어도 앱이 바꾼 반이중이 남고 다시 알린다 · 그 뒤 전이중으로 돌아오면 음소거가 남아 열린 채 얹지 않는다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  void t.setMuted(true); await tick(5); await ackSet(x)
  await duplexTo(x, t, 'half')
  const seen = mounts(x, 'audio')
  t.core.resumeCheck(true, false); await tick(5)
  assert.deepEqual([t.duplex, seen, (x.r.ws.last(Op.TRACK_SET).body as { duplex?: string }).duplex], ['half', [], 'half'], 'K-sym-RULE-API-APP-WINS-4④ J1 — 서버 값(전이중)을 따르지 않고 반이중을 다시 보낸다')
  answerLast(x, Op.TRACK_SET, { duplex: 'half' }); await tick(5)
  await duplexTo(x, t, 'full')
  assert.deepEqual([t.duplex, t.muted, dv(t).enabled, seen, mutedSets(x)], ['full', true, false, [false], [true, true]], 'K-sym-RULE-API-APP-WINS-4④ J1 — 서버 값(false)을 앱의 음소거에 덮어쓰지 않는다')
})

test('K-sym-RULE-API-APP-WINS-4 · J1 — 대조군: 음소거하지 않은 마이크 · 카메라는 왕복해도 켜진 채다 · 서버에 음소거를 보내지 않는다', async () => {
  for (const kind of ['audio', 'video'] as const) {
    const x = await pubUp()
    const t = kind === 'audio' ? await mic(x) : await camera(x)
    await duplexTo(x, t, 'half')
    const seen = mounts(x, kind)
    await duplexTo(x, t, 'full')
    assert.deepEqual([t.muted, dv(t).enabled, dv(t).readyState, seen, mutedSets(x)], [false, true, 'live', [true], []], `K-sym-RULE-API-APP-WINS-4 J1 ${kind} — 대조군`)
  }
})

test('K-sym-RULE-API-APP-WINS-4② · J1 — 막고 · 얹고 · 그다음 알린다 · 그 알림이 실패해도 음소거로 남고 다음 사건에 다시 알린다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  void t.setMuted(true); await tick(5); await ackSet(x)
  await duplexTo(x, t, 'half')
  const s = senderOf(x, 'audio'), put = s.replaceTrack, seen: unknown[] = []
  s.replaceTrack = (d) => { if (d) seen.push([d.enabled, mutedSets(x).length]); return put(d) }
  await duplexTo(x, t, 'full')
  assert.deepEqual([seen, mutedSets(x).length], [[[false, 1]], 2], 'K-sym-RULE-API-APP-WINS-4② J1 — 얹을 때 이미 막혔고 알림은 그 뒤다')
  answerLast(x, Op.TRACK_SET, { code: 5002, name: 'SFU_ERROR', permanent: false }, false); await tick(5)
  assert.deepEqual([t.muted, dv(t).enabled], [true, false], 'K-sym-RULE-API-APP-WINS-4② J1 — 실패해도 음소거')
  await tick(500)
  assert.equal(mutedSets(x).length, 2, '연:RULE-TRN-REQ-ABANDON — 짧게 다시 보내지 않는다')
  void t.setMuted(true); await tick(5)
  assert.deepEqual([mutedSets(x), t.muted, dv(t).enabled], [[true, true, true], true, false], 'K-sym-RULE-API-APP-WINS-4② J1 — 다시 알린다')
})

test('K-sym-RULE-API-APP-WINS-4① · J1 — 무전 중 거절된 setMuted 는 앱의 음소거 값을 바꾸지 않는다', async () => {
  for (const muted of [true, false]) {
    const x = await pubUp()
    const t = await mic(x)
    if (muted) { void t.setMuted(true); await tick(5); await ackSet(x) }
    await duplexTo(x, t, 'half')
    const e = await t.setMuted(!muted).catch((r: unknown) => r)
    assert.deepEqual([(e as { name?: string }).name, t.muted, dv(t).enabled], ['STATE_HALF_DUPLEX_NO_MUTE', muted, true], 'K-sym-RULE-API-APP-WINS-4① J1 — 거절은 값을 바꾸지 않는다')
    await duplexTo(x, t, 'full')
    assert.deepEqual([t.muted, dv(t).enabled], [muted, !muted], 'K-sym-RULE-API-APP-WINS-4① J1 — 돌아온 뒤')
  }
})

test('K-sym-RULE-API-APP-WINS-4③ · J1 — 뺏긴 카메라의 음소거도 같은 판정이다: 무전으로 바꿔도 뺏긴 동안은 닫힌 채 · 음소거 값은 남는다', async () => {
  const x = await pubUp()
  const t = await camera(x)
  await take(t)
  void t.setMuted(true); await tick(5); answerLast(x, Op.TRACK_SET, {}); await tick(5)
  await duplexTo(x, t, 'half')
  assert.deepEqual([t.capture === 'active', t.muted, dv(t).enabled], [false, true, false], 'K-sym-RULE-API-APP-WINS-4③ J1 — 뺏긴 동안')
})
