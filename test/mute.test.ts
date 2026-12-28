// author: kodeholic (powered by Claude)
// 연:RULE-PUB-HELD · SDK:RULE-SRC-CAMERA-MUTE — 음소거는 누르는 즉시 끊고 그다음 서버에 알린다 · 풀기는 응답 뒤(context 202612/20261227b). 단위 번호는 지침의 「시험으로 볼 것」.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { BIND_OK, FAIL, drain, joinBody, joinFrame, linkOf, mem, vers, SA } from './_rig.js'
import { nav, pubUp, mic, wire, answerAdd, answerLast, settlePublish, pubReqs, type FT, type X } from './_pub.js'
import { Op } from '../src/internal/wire/ws.js'
import { OxLensError, type LocalTrack } from '../src/index.js'

type Body = Record<string, unknown>
const sets = (x: X, ws = x.r.ws): Body[] => ws.requests(Op.TRACK_SET).map((f) => f.body as Body)
const muteds = (x: X, ws = x.r.ws): unknown[] => sets(x, ws).filter((b) => 'muted' in b).map((b) => b['muted'])
const dv = (t: LocalTrack): FT => t.mediaStreamTrack as unknown as FT
/** 부른 일의 지금 꼴 — 아직이면 null · 됨 `ok` · 실패 `분류:이름` */
function watch(p: Promise<unknown>): { readonly out: string | null } {
  const w = { out: null as string | null }
  p.then(() => { w.out = 'ok' }, (e: unknown) => { w.out = e instanceof OxLensError ? `${e.category}:${e.name}` : String(e) })
  return w
}
const shortReq = (x: X, ms = 30): void => { (x.r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs = ms }
async function waitFor(f: () => boolean, ms = 4000): Promise<void> { for (let i = 0; i < ms / 10 && !f(); i++) await tick(10) }
async function camera(x: X, id = 't-cam'): Promise<LocalTrack> { const p = x.r.c.media.enableCamera(); await settlePublish(x, id); return p }
async function ack(x: X, body: unknown = {}, ok = true): Promise<void> { answerLast(x, Op.TRACK_SET, body, ok); await tick(); await tick() }

/** 다음 소켓에서 다시 붙는다 — resume=false 면 새 세션(방 · 발행을 다시 세운다) */
async function back(x: X, o: { resume: boolean; id: string; kind?: string }): Promise<void> {
  const old = x.r.ws
  await waitFor(() => FakeWS.made.at(-1) !== old)
  const ws = FakeWS.made.at(-1)!
  assert.notEqual(ws, old, '판정 불가 — 새 소켓이 섰다')
  ws.open(); await tick()
  if (o.resume) {
    ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
    ws.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: vers(1) } }, publications: [{ track_id: o.id, kind: o.kind ?? 'audio', source: 'microphone', duplex: 'full' }], mline_tables: [] })
    await tick(); await tick()
    x.r.ws = ws
    return
  }
  ws.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(); await tick()
  x.r.ws = ws
  assert.equal(ws.requests(Op.ROOM_JOIN).length, 1, '판정 불가 — 새 세션이 방에 다시 든다')
  linkOf(x.r, SA)
  x.peer = wire(x.r, SA, x.log)
  // 가짜 연결은 새 연결이 하는 일(LinkCore.adoptPeer — 송신 자리 확보)을 건너뛴다
  for (const t of x.r.core.media.on('sfu-a')) if (t.wantsSlot()) t.acquireSlot()
  ws.answer(joinFrame(ws, 'r1'), joinBody(x.r, 'r1', { pub: 'r1', epoch: 'e2', jid: 'j-2' })); await tick()
  if (ws.requests(Op.AFFILIATION).length) { ws.reply(Op.AFFILIATION, { sub_rooms: ['r1'], pub_room: 'r1', cause: 'user' }); await tick() }
  await drain(x.r); await tick()
  assert.equal(pubReqs(x, 'add').length, 1, '판정 불가 — 새 세션이 발행을 다시 올린다')
  answerAdd(x, o.id); await tick(); await tick()
}

test('M1 — 답을 주지 않는 서버에서 음소거: 그 자리에서 멎고 호출이 끝난다 · 뒤 조작이 막히지 않는다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const w = watch(m.setMuted(true)); await tick(5)
  assert.deepEqual([dv(m).enabled, m.muted, w.out, muteds(x)], [false, true, 'ok', [true]], 'SD-API-LOCAL-TRACK-SET-MUTED⑤ — 멎음 · 읽히는 값 · 호출 끝 · 알림 하나')
  const s = watch(m.stop()); await tick(5)
  assert.equal(s.out, 'ok', 'SD-API-LOCAL-TRACK-SET-MUTED⑤ — stop 이 음소거의 답을 기다리지 않는다')
})

test('M1b — setMuted(true) 를 부른 그 줄 바로 뒤에 이미 멎었고 muted 가 참이다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true).catch(() => undefined)
  assert.deepEqual([dv(m).enabled, m.muted], [false, true])
})

for (const how of ['기한 초과', '새 세션', 'close()'] as const) test(`M2 — 답이 오지 않는 풀기 · ${how}: 오류로 끝나고 음소거로 남는다 · 다시 붙으면 음소거를 다시 알린다`, async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true).catch(() => undefined); await tick(5); await ack(x)
  assert.deepEqual([dv(m).enabled, m.muted], [false, true], '판정 불가 — 음소거됐다')
  if (how === '기한 초과') shortReq(x)
  const u = watch(m.setMuted(false)); await tick(5)
  assert.deepEqual([muteds(x).at(-1), dv(m).enabled, u.out], [false, false, null], '풀기는 답을 기다린다')
  if (how === 'close()') {
    await x.r.c.close(); await tick(5)
    assert.equal(u.out, 'closed:CLOSED', 'SD-API-LOCAL-TRACK-SET-MUTED⑦')
    assert.deepEqual([m.muted, dv(m).enabled], [true, false], 'SD-API-LOCAL-TRACK-SET-MUTED⑦ — 음소거로 남는다')
    return
  }
  if (how === '새 세션') x.r.ws.close()
  else { await waitFor(() => u.out !== null); shortReq(x, 30_000) }
  await back(x, { resume: how === '기한 초과', id: 't-mic' }); await tick(5)
  assert.deepEqual([u.out, m.muted, dv(m).enabled], [how === '기한 초과' ? 'closed:REQ_EXPIRED' : 'closed:TRANSPORT', true, false], 'SD-API-LOCAL-TRACK-SET-MUTED⑦ — 풀기는 오류 · 음소거 그대로')
  assert.deepEqual(muteds(x), [true], '다시 붙은 뒤 음소거를 다시 알린다')
})

for (const same of [true, false]) test(`M2b — 음소거 알림이 버려졌다(${same ? '기한 초과 뒤 이어받음' : '새 세션'}): 앱에 오류 없음 · 음소거 그대로 · 다시 붙은 뒤 다시 알린다`, async () => {
  const x = await pubUp()
  const m = await mic(x)
  if (same) shortReq(x)
  const w = watch(m.setMuted(true)); await tick(5)
  if (!same) x.r.ws.close()
  const old = x.r.ws
  await waitFor(() => FakeWS.made.at(-1) !== old); shortReq(x, 30_000)
  await back(x, { resume: same, id: 't-mic' }); await tick(5)
  assert.deepEqual([w.out, m.muted, dv(m).enabled, muteds(x)], ['ok', true, false, [true]], 'SD-API-LOCAL-TRACK-SET-MUTED⑥')
})

test('M3 — 풀기의 답을 기다리는 중에 음소거: 즉시 끝나고 늦은 답이 와도 열리지 않는다 · 서버에 다시 음소거', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true).catch(() => undefined); await tick(5); await ack(x)
  const u = watch(m.setMuted(false)); await tick(5)
  assert.equal(u.out, null, '판정 불가 — 풀기가 답을 기다린다')
  const opened: boolean[] = []
  const t = dv(m)
  let on = t.enabled
  Object.defineProperty(t, 'enabled', { configurable: true, get: () => on, set: (v: boolean) => { on = v; if (v) opened.push(v) } })
  const w = watch(m.setMuted(true)); await tick(5)
  assert.equal(w.out, 'ok', '음소거는 앞 조작의 답을 기다리지 않는다')
  answerLast(x, Op.TRACK_SET); await tick(5)
  assert.deepEqual([m.muted, t.enabled, opened.length, muteds(x).at(-1)], [true, false, 0, true], 'SD-API-LOCAL-TRACK-SET-MUTED⑧ — 늦은 답이 열지 않는다 · 마지막 알림은 음소거')
})

test('M3b — 풀기가 카메라를 여는 중에 음소거: 늦게 열린 장치를 쥐지 않는다', async () => {
  const x = await pubUp()
  const c = await camera(x)
  void c.setMuted(true).catch(() => undefined); await tick(5); await ack(x)
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  let go: () => void = () => undefined
  md.getUserMedia = async (k) => { await new Promise<void>((r) => { go = r }); return real(k) }
  try {
    const n = nav.gum.length
    const u = watch(c.setMuted(false)); await tick(5)
    assert.equal(u.out, null, '판정 불가 — 카메라를 여는 중이다')
    const w = watch(c.setMuted(true)); await tick(5)
    assert.equal(w.out, 'ok', '음소거는 카메라가 열리기를 기다리지 않는다')
    go(); await tick(5)
    assert.deepEqual([u.out, c.muted, nav.gum.slice(n).map((g) => g.track.readyState), muteds(x)], ['ok', true, ['ended'], [true]], 'K-sym-RULE-SRC-CAMERA-MUTE-1⑥ — 늦게 열린 카메라를 놓고 풀기는 보내지 않는다')
  } finally { md.getUserMedia = real }
})

test('M3c — 카메라 풀기의 답을 기다리는 중에 음소거: 다시 연 장치를 곧바로 놓는다', async () => {
  const x = await pubUp()
  const c = await camera(x)
  void c.setMuted(true); await tick(5); await ack(x)
  const n = nav.gum.length
  const u = watch(c.setMuted(false)); await tick(5)
  assert.deepEqual([nav.gum.length, nav.gum.at(-1)!.track.readyState, u.out], [n + 1, 'live', null], '판정 불가 — 다시 열고 답을 기다린다')
  void c.setMuted(true)
  assert.equal(nav.gum.at(-1)!.track.readyState, 'ended', '답을 기다리지 않는다')
  x.r.ws.answer(x.r.ws.requests(Op.TRACK_SET).find((f) => (f.body as Body)['muted'] === false)!, {}); await tick(5)
  assert.deepEqual([u.out, c.muted, nav.gum.length, muteds(x)], ['ok', true, n + 1, [true, false, true]])
})

test('M4 — 서버가 음소거 알림을 거절: 앱에 오류 없음 · 단말은 음소거인 채', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const w = watch(m.setMuted(true)); await tick(5)
  await ack(x, FAIL(5003, 'INTERNAL'), false)
  assert.deepEqual([w.out, m.muted, dv(m).enabled], ['ok', true, false], 'SD-API-LOCAL-TRACK-SET-MUTED⑥ — 거절')
})

/** 일시 오류로 n 번 답한다 — 답하지 않은 음소거 요청이 새로 오기를 기다렸다가 */
async function refuse(x: X, seen: number, n: number): Promise<number> {
  for (let i = 0; i < n; i++) {
    await waitFor(() => muteds(x).length > seen, 3500)
    assert.ok(muteds(x).length > seen, `판정 불가 — ${i + 1}번째 요청이 왔다`)
    seen = muteds(x).length
    await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  }
  return seen
}

test('M4b — 서버가 음소거 알림에 일시 오류: 사건 없이 다시 알린다 · 받아들이면 멈춘다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const w = watch(m.setMuted(true)); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  assert.deepEqual(muteds(x), [true], '연:RULE-ERR-CLIENT-FAIL-DEFAULT 4 — 곧바로 다시 보내지 않는다')
  await waitFor(() => muteds(x).length > 1); await ack(x)
  await tick(1500)
  assert.deepEqual([w.out, m.muted, dv(m).enabled, muteds(x)], ['ok', true, false, [true, true]])
})

test('M4c — 일시 오류가 이어지면 최대 3회 다시 알리고 멈춘다 · 다음 사건에 다시 센다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5)
  await refuse(x, 0, 4)
  await tick(3200)
  assert.deepEqual(muteds(x), [true, true, true, true], '처음 하나와 다시 셋')
  x.r.core.media.syncOut('session'); await tick(5)
  assert.equal(muteds(x).length, 5, '사건이 오면 다시 알린다')
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  await waitFor(() => muteds(x).length > 5)
  assert.equal(muteds(x).length, 6, '그 뒤도 다시 센다')
})

test('M4d — 풀기가 일시 오류로 진다: 다시 보내 받아들이면 열린다 · 부른 쪽은 그 사이 오류를 보지 않는다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5); await ack(x)
  const u = watch(m.setMuted(false)); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  assert.deepEqual([u.out, m.muted, dv(m).enabled], [null, true, false], '받아들이기 전에는 열지 않는다')
  await waitFor(() => muteds(x).length > 2); await ack(x)
  assert.deepEqual([u.out, m.muted, dv(m).enabled, muteds(x)], ['ok', false, true, [true, false, false]])
})

test('M4f — 풀기의 일시 오류가 이어진다: 3회 뒤 오류 · 음소거로 남고 서버에 음소거를 다시 알린다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5); await ack(x)
  const u = watch(m.setMuted(false)); await tick(5)
  await refuse(x, 1, 4)
  assert.equal(u.out, 'server:SFU_ERROR')
  await waitFor(() => muteds(x).length > 5); await ack(x)
  assert.deepEqual([m.muted, dv(m).enabled, muteds(x)], [true, false, [true, false, false, false, false, true]])
})

test('M4g — 풀기를 다시 보내려고 기다리는 사이: 음소거하면 그만둔다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5); await ack(x)
  const u = watch(m.setMuted(false)); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  void m.setMuted(true); await tick(5); await ack(x)
  await tick(500)
  assert.deepEqual([u.out, m.muted, dv(m).enabled, muteds(x)], ['ok', true, false, [true, false, true]])
})

test('M4h — 풀기를 다시 보내려고 기다리는 사이 클라이언트를 닫는다: 그 호출이 끝나고 더 보내지 않는다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5); await ack(x)
  const u = watch(m.setMuted(false)); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  x.r.c.close(); await tick(500)
  assert.match(String(u.out), /^closed:/)
  assert.equal(muteds(x).length, 2)
})

test('M4e — 다시 알리기를 기다리는 사이: 영구 거절은 다시 보내지 않고 · 다시 누르면 그 뜻만 가고 · 끝난 트랙은 보내지 않는다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  void m.setMuted(true); await tick(5)
  await ack(x, { code: 3006, name: 'TRACK_OP_UNSUPPORTED', permanent: true }, false)
  await tick(500)
  assert.deepEqual(muteds(x), [true], '영구 거절 — 다시 0')
  void m.setMuted(true); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  const u = watch(m.setMuted(false)); await tick(5); await ack(x)
  await tick(500)
  assert.deepEqual([u.out, m.muted, dv(m).enabled, muteds(x)], ['ok', false, true, [true, true, false]], '기다리던 음소거가 풀기 뒤에 나가지 않는다')
  void m.setMuted(true); await tick(5)
  await ack(x, FAIL(5002, 'SFU_ERROR'), false)
  const s = watch(m.stop()); await tick(500)
  assert.deepEqual([s.out, muteds(x).length], ['ok', 4], '끝난 트랙')
})

test('M5 — setDuplex(half) 의 답을 기다리는 중에 음소거: 즉시 멎고 · 전환이 되면 막음이 남지 않는다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const d = watch(m.setDuplex('half')); await tick(5)
  assert.equal(d.out, null, '판정 불가 — 전환이 답을 기다린다')
  void m.setMuted(true).catch(() => undefined); await tick(5)
  assert.deepEqual([dv(m).enabled, m.muted], [false, true], '전환을 기다리지 않고 멎는다')
  x.r.ws.answer(x.r.ws.requests(Op.TRACK_SET).find((f) => 'duplex' in (f.body as Body))!, { duplex: 'half' }); await tick(5)
  assert.deepEqual([d.out, m.duplex, m.muted, dv(m).enabled], ['ok', 'half', true, true], 'SD-API-LOCAL-TRACK-SET-MUTED⑨ — 막음만 풀리고 앱의 음소거 값은 남는다')
  assert.deepEqual(muteds(x), [], '반이중이 된 트랙에 음소거를 보내지 않는다(서버는 3006 으로 거절한다)')
})

test('M5b — setDuplex(half) 가 거절되면 그 사이 누른 음소거가 남고 서버에도 알려진다', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const d = watch(m.setDuplex('half')); await tick(5)
  void m.setMuted(true).catch(() => undefined); await tick(5)
  assert.equal(dv(m).enabled, false, '전환을 기다리지 않고 멎는다')
  x.r.ws.answer(x.r.ws.requests(Op.TRACK_SET).find((f) => 'duplex' in (f.body as Body))!, FAIL(3006, 'TRACK_OP_UNSUPPORTED'), false); await tick(5)
  assert.deepEqual([d.out !== null && d.out !== 'ok', m.duplex, m.muted, dv(m).enabled, muteds(x)], [true, 'full', true, false, [true]], 'SD-API-LOCAL-TRACK-SET-MUTED⑨ — 거절되면 남고 알린다')
})

test('M5d — 반이중 → 전이중 전환의 답을 기다리는 중에 음소거: 줄을 서서 전환 뒤에 걸린다 · 거절되면 반이중이라 거절', async () => {
  for (const ok of [true, false]) {
    const x = await pubUp()
    const m = await mic(x)
    const h = m.setDuplex('half'); await tick(5); await ack(x, { duplex: 'half' }); await h
    const d = watch(m.setDuplex('full')); await tick(5)
    const w = watch(m.setMuted(true)); await tick(5)
    assert.deepEqual([w.out, m.muted], [null, false], '누를 때 반이중 — 줄을 선다')
    await ack(x, ok ? { duplex: 'full' } : FAIL(3009, 'FLOOR_ENGAGED'), ok); await tick(5)
    assert.deepEqual([d.out === 'ok', w.out, m.muted, dv(m).enabled, muteds(x)], ok ? [true, 'ok', true, false, [true]] : [false, 'state:STATE_HALF_DUPLEX_NO_MUTE', false, true, []])
  }
})

test('M5c — 발행의 답을 기다리는 중에 음소거: 즉시 멎고 발행이 서면 음소거를 알린다', async () => {
  const x = await pubUp()
  const p = x.r.c.media.enableMicrophone(); await tick(); await drain(x.r)
  const m = x.r.c.media.tracks[0]!
  assert.equal(pubReqs(x, 'add').length, 1, '판정 불가 — 발행이 답을 기다린다')
  const w = watch(m.setMuted(true)); await tick(5)
  assert.deepEqual([w.out, m.muted, dv(m).enabled], ['ok', true, false])
  answerAdd(x, 't-mic'); await p; await tick(5)
  assert.deepEqual([dv(m).enabled, muteds(x)], [false, [true]])
})

test('M6 — SDK 가 연 카메라: 답 전에 장치가 놓인다 · 풀면 같은 송신기로 다시 나간다', async () => {
  const x = await pubUp()
  const c = await camera(x)
  const sender = x.peer.slots.find((s) => s.kind === 'video')!.transceiver.sender
  const first = dv(c)
  const w = watch(c.setMuted(true)); await tick(5)
  assert.deepEqual([first.stops, first.readyState, w.out, c.muted], [1, 'ended', 'ok', true], 'K-sym-RULE-SRC-CAMERA-MUTE-1⑤ — 답 전에 장치를 놓는다')
  await ack(x)
  const u = watch(c.setMuted(false)); await tick(5)
  assert.deepEqual([u.out, dv(c).id === first.id || dv(c).enabled === false], [null, true], '풀기는 답을 기다린다')
  await ack(x); await tick(5)
  assert.deepEqual([u.out, c.muted, dv(c).readyState, dv(c).enabled, sender.track?.id, pubReqs(x, 'add').length], ['ok', false, 'live', true, dv(c).id, 1], '같은 송신기 · 다시 발행 0')
})

test('M6b — 카메라를 바꾸는 중(switchDevice)에 음소거: 늦게 열린 새 카메라를 놓는다', async () => {
  const x = await pubUp()
  const c = await camera(x)
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  let go: () => void = () => undefined
  md.getUserMedia = async (k) => { await new Promise<void>((r) => { go = r }); return real(k) }
  try {
    const n = nav.gum.length
    const sw = watch(x.r.c.media.switchDevice('videoinput', 'cam-1')); await tick(5)
    const w = watch(c.setMuted(true)); await tick(5)
    assert.equal(w.out, 'ok', '음소거는 장치 바꾸기를 기다리지 않는다')
    go(); await tick(5)
    if (muteds(x).length) await ack(x)
    await tick(5)
    assert.deepEqual([sw.out, nav.gum.length - n, nav.gum.slice(n).every((g) => g.track.readyState === 'ended')], ['ok', 1, true], 'K-sym-RULE-SRC-CAMERA-MUTE-1⑥ — 새로 연 카메라도 놓는다')
  } finally { md.getUserMedia = real }
})

test('M6c — 카메라를 바꾸는 중(switchDevice)에 suspend(): 늦게 열린 새 카메라를 놓는다 · 되돌리면 고른 카메라를 연다', async () => {
  const x = await pubUp()
  const c = await camera(x)
  nav.devices = [...nav.devices, { deviceId: 'cam-9', kind: 'videoinput', label: 'cam-9', groupId: '' } as never]
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  let go: () => void = () => undefined
  md.getUserMedia = async (k) => { await new Promise<void>((r) => { go = r }); return real(k) }
  const n = nav.gum.length
  try {
    const sw = watch(x.r.c.media.switchDevice('videoinput', 'cam-9')); await tick(5)
    await x.r.c.suspend(); go(); await tick(5)
    assert.deepEqual([sw.out, nav.gum.slice(n).map((g) => g.track.readyState)], ['ok', ['ended']], 'K-sym-RULE-SRC-CAMERA-MUTE-1⑥ — 멈춤도 같다')
  } finally { md.getUserMedia = real }
  void x.r.c.restore().catch(() => undefined); await tick(5)
  assert.deepEqual([nav.gum.length, dv(c).readyState, JSON.stringify(nav.gum.at(-1)!.c).includes('cam-9')], [n + 2, 'live', true])
})
