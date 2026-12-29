// author: kodeholic (powered by Claude)
// SDK:IMPL-PUB-API · SDK:RULE-PUB-DUPLEX-SWITCH · SDK:IMPL-SRC-BLOCKS · SDK:RULE-SRC-DEVICES — 발행(PUB) 영역 1층. 위가 지은 발행 클라 상태기 둘레의 손 결합(입구 표 · 효과 표 · 이음매 · 소유권 · 손잡이)을 잰다.
// ★입구는 위 결합(pub_binding)의 ENTRY 를 지나는지 · 효과는 결합 plan() 이 낸 대로 SDK 가 하는지를 PUB 단위(SD-ENTRY-PUB-* · SD-EFFECT-PUB-* · SD-API-* · SD-OWNER-*)마다 · SRC 손잡이(SD-KNOB-*)는 발행이 쥔 것만 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · 진짜 클라이언트 · 진짜 연결 상태기(LinkCore) 위에 가짜 발행 PeerLink(이 파일) · 가짜 navigator.mediaDevices(이 파일 — platform/env 가 부르는 전역).
import { test, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { FakeWS, tick, when } from './_ws.js'
import { decodeFrame } from '../src/internal/ses/signaling.js'
import { SA, SB, enter, drain, leaveFrame, note, vers, mem, BIND_OK, FAIL } from './_rig.js'
import * as PUB from '../src/domain/gen/publish_client.js'
import * as PBn from '../src/domain/gen/pub_binding.js'
import * as PB from '../src/domain/gen/ptt_binding.js'
import { Op, type TrackEntry } from '../src/internal/wire/ws.js'
import { createClient, OxLensError, type LocalTrack, type Room } from '../src/index.js'
import type { LocalCore } from '../src/domain/pub/local.js'
import { ft, nav, dev, pubUp, answerAdd, answerAff, answerLast, pubReqs, settlePublish, mic, halfMic, grant, ungrant, wire, type FT, type Gum, type FakeSender, type X, type PubPeer } from './_pub.js'
import * as Mbcp from '../src/internal/flr/mbcp.js'
import { injectFloor } from './_inject.js'

// ══ 위 결합 ENTRY 를 지나는가 — 입구마다 부른 횟수 · 인자 · 걸음 ═══════════════════════════════════

function spyOn(): { calls: Record<string, unknown[][]>; steps: Record<string, (PUB.Step | null)[]>; n(k: string): number; reset(): void; restore(): void } {
  const E = PBn.ENTRY as unknown as Record<string, (...a: unknown[]) => PUB.Step | null>
  const saved = { ...E }
  const calls: Record<string, unknown[][]> = {}
  const steps: Record<string, (PUB.Step | null)[]> = {}
  const reset = (): void => { for (const k of Object.keys(saved)) { calls[k] = []; steps[k] = [] } }
  reset()
  for (const k of Object.keys(saved)) {
    E[k] = (...a: unknown[]) => { calls[k]!.push(a.slice(1)); const s = saved[k]!(...a); steps[k]!.push(s); return s }
  }
  return { calls, steps, n: (k) => calls[k]?.length ?? 0, reset, restore: () => { Object.assign(E, saved) } }
}
type Spy = ReturnType<typeof spyOn>
const planOf = (spy: Spy, k: string, i = -1): PBn.Plan => PBn.plan(spy.steps[k]!.at(i)!)

test('SD-ENTRY-PUB-ON — enable* · publish · ptt.enable 하나마다 ENTRY.on 하나(결합 코드를 지난다)', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    await mic(x)
    assert.equal(spy.n('on'), 1, 'SD-ENTRY-PUB-ON — enableMicrophone 이 ENTRY.on 하나')
    assert.equal(planOf(spy, 'on', 0).label, 'PUB.C.IDLE.on')
    const [lobby] = await x.r.c.media.acquire({ camera: true })
    assert.equal(spy.n('on'), 1, 'SD-ENTRY-PUB-ON — 획득만으로는 0')
    const p = x.r.c.media.publish(lobby!)
    await settlePublish(x, 't-cam')
    await p
    assert.equal(spy.n('on'), 2, 'SD-ENTRY-PUB-ON — media.publish(LocalTrack) 이 ENTRY.on 하나')
    await halfMic(x)
    assert.equal(spy.n('on'), 3, 'SD-ENTRY-PUB-ON — ptt.enable 이 ENTRY.on 하나')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-NEGO — 연결의 협상 결과(위 이음매 pub.nego_ok · pub.nego_fail)가 ENTRY.nego 하나 · ok 인자 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.nego, ['LINK:pub.nego_ok', 'LINK:pub.nego_fail'], 'SD-ENTRY-PUB-NEGO — 위가 정한 부르는 곳(연결)')
    const x = await pubUp()
    const p = x.r.c.media.enableMicrophone()
    await tick()
    assert.equal(spy.n('on'), 1)
    assert.equal(spy.n('nego'), 0, 'SD-ENTRY-PUB-NEGO — 앱 조작(켬)이 넣지 않는다 · 협상이 끝나기 전 0')
    await drain(x.r)
    assert.deepEqual(spy.calls['nego'], [[true]], 'SD-ENTRY-PUB-NEGO — 협상 성공 이음매가 ENTRY.nego(true) 하나')
    assert.equal(planOf(spy, 'nego').label, 'PUB.C.STAGED.nego_ok')
    answerAdd(x, 't-mic'); await tick(); await tick()
    const t = await p
    const m = t.setMuted(true); await tick()
    answerLast(x, Op.TRACK_SET); await m
    assert.equal(spy.n('nego'), 1, 'SD-ENTRY-PUB-NEGO — 트랙 설정 · 발행 응답이 넣는 곳 0')
    // 실패 갈래 — 다음 트랙의 협상이 깨졌다
    const q = x.r.c.media.enableCamera().catch((e: unknown) => e)
    await tick()
    await drain(x.r, SA, false)
    assert.deepEqual(spy.calls['nego']!.at(-1), [false], 'SD-ENTRY-PUB-NEGO — 협상 실패 이음매가 ENTRY.nego(false) 하나')
    assert.equal(planOf(spy, 'nego').label, 'PUB.C.STAGED.nego_fail')
    assert.ok((await q) instanceof OxLensError)
  } finally { spy.restore() }
})

test('연:RULE-PUB-NEGO-OK — 협상 끝은 협상을 기다리는 트랙만 받는다: 발행 요청이 날아가는 중에 남의 협상이 끝나도(성공 · 실패) add 재송신 0 · 실패 0 · 응답으로 발행이 선다', async () => {
  const x = await pubUp()
  const midOf = (f: { body: unknown }): string => (f.body as { tracks: { mid: string }[] }).tracks[0]!.mid
  const adds = (): { body: unknown }[] => x.r.ws.requests(Op.PUBLISH_TRACKS).filter((f) => (f.body as { action: string }).action === 'add')
  const p = x.r.c.media.enableMicrophone().catch((e: unknown) => e)
  await tick(); await drain(x.r)
  assert.equal(adds().length, 1, '마이크 협상 끝 — add 하나가 날아간다(응답 전)')
  // 남의 협상 성공 — 카메라를 켠다(그 서버 발행 전부에 pub.nego_ok)
  const c = x.r.c.media.enableCamera().catch((e: unknown) => e)
  for (let i = 0; i < 6; i++) await tick()
  await drain(x.r)
  // 남의 협상 실패 — 획득한 트랙을 발행한다(그 협상만 깨진다 · 그 서버 발행 전부에 pub.nego_fail)
  const [lobby] = await x.r.c.media.acquire({ camera: true })
  const q = x.r.c.media.publish(lobby!).catch((e: unknown) => e)
  for (let i = 0; i < 6; i++) await tick()
  await drain(x.r, SA, false)
  assert.ok((await q) instanceof OxLensError, '깨진 협상의 트랙만 실패한다')
  // 날아가던 add 에 차례로 응답한다(신호 통로는 한 번에 하나씩 보낸다) — 응답이 더 부르는 add 까지 끝까지
  const done = new Set<unknown>()
  for (let round = 0; round < 6; round++) {
    for (const f of adds().filter((f) => !done.has(f))) { done.add(f); x.r.ws.answer(f as never, { tracks: [{ mid: midOf(f), track_id: `t-${midOf(f)}` }] }) }
    await tick(); await tick()
  }
  const mids = adds().map(midOf)
  assert.equal(new Set(mids).size, mids.length, `C-proc-PUB.C.STAGED.nego_ok① — 트랙마다 add 하나 — 남의 협상 끝에 다시 보내지 않는다(mid ${mids.join(' · ')})`)
  const [m, k] = [await p, await c]
  assert.ok(!(m instanceof Error) && !(k instanceof Error), `날아가던 발행은 남의 협상 실패에 무너지지 않는다(마이크 ${String(m)} · 카메라 ${String(k)})`)
  assert.deepEqual([(m as { state: string }).state, (k as { state: string }).state], ['sending', 'sending'], '응답으로 발행이 선다 — 앱이 아는 것과 서버가 같다')
  assert.equal(pubReqs(x, 'remove').length, 0, '되돌리기 0')
})

test('연:PUB.C.any.room_gone — 전환 응답을 기다리는 사이 떠나면 그 자리에서 끝난다: 늦게 온 적용 응답은 되살리지 않고 · 서버가 함께 지웠으니 remove 도 보내지 않는다', async () => {
  const x = await pubUp()
  await enter(x.r, 'r2', { pub: 'r1' })
  const t = await mic(x)
  const d = t.setDuplex('half').then(() => 'ok', (e: OxLensError) => `${e.category}:${e.name}`); await tick()
  const l = x.room.leave(); await tick()
  assert.deepEqual([await d, t.state], ['closed:CLOSED', 'idle'])
  answerLast(x, Op.TRACK_SET, { duplex: 'half' }); await tick()
  x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await tick()
  assert.deepEqual([t.duplex, t.state], ['full', 'idle'])
  void t.stop(); await tick(); await tick()
  assert.equal(pubReqs(x, 'remove').length, 0)
})

test('SD-ENTRY-PUB-PUB-RES — 받은 발행 응답 하나가 ENTRY.pubRes 하나(action · code · part · pid — 그 응답이 답한 요청의 번호)', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    assert.deepEqual(spy.calls['pubRes'], [[{ action: 'add', code: 0, part: 'res', pid: 1 }, false, true]], 'SD-ENTRY-PUB-PUB-RES① — add 응답이 ENTRY.pubRes 하나 · 그 시도의 번호 · 갈 방이 있다 · 기다리는 호출이 있다')
    assert.equal(planOf(spy, 'pubRes').label, 'PUB.C.STAGED.pub_ok')
    const s = t.stop(); await tick()
    answerLast(x, Op.PUBLISH_TRACKS, {}); await s; await tick()
    assert.deepEqual(spy.calls['pubRes']!.at(-1), [{ action: 'remove', code: 0, part: 'res', pid: 0 }, false, false], 'SD-ENTRY-PUB-PUB-RES — remove 응답도 ENTRY.pubRes 하나(번호 없음)')
    const q = x.r.c.media.enableCamera().catch((e: unknown) => e)
    await tick(); await drain(x.r)
    answerLast(x, Op.PUBLISH_TRACKS, { code: 4002, name: 'TRACK_LIMIT', permanent: false }, false); await tick()
    assert.deepEqual(spy.calls['pubRes']!.at(-1), [{ action: 'add', code: 4002, part: 'fail', pid: 1 }, false, true], 'SD-ENTRY-PUB-PUB-RES — 실패 응답은 code · fail')
    const e = await q
    assert.ok(e instanceof OxLensError && e.code === 4002 && e.category === 'limit')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-ATTACH — Encoder 가 sender 에 트랙을 얹은 결과가 ENTRY.attach 하나 · ok(얹은 뒤에 넣는다)', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const E = PBn.ENTRY as unknown as Record<string, (...a: unknown[]) => unknown>
    const inner = E['attach']!
    E['attach'] = (...a: unknown[]) => { x.log.push(`attach(${String(a[1])})`); return inner(...a) }
    const t = await mic(x)
    assert.deepEqual(spy.calls['attach'], [[true]], 'SD-ENTRY-PUB-ATTACH — 입구 attach 하나 · ok')
    assert.deepEqual(x.log.filter((l) => l.startsWith('replaceTrack') || l.startsWith('attach')), ['replaceTrack(track)', 'attach(true)'], 'SD-ENTRY-PUB-ATTACH — sender 에 얹은 뒤에 넣는다')
    assert.equal(t.state, 'sending')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-OFF — LocalTrack.stop() 이 ENTRY.off 하나', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    assert.equal(spy.n('off'), 0)
    const s = t.stop(); await tick()
    answerLast(x, Op.PUBLISH_TRACKS); await s
    assert.equal(spy.n('off'), 1, 'SD-ENTRY-PUB-OFF — stop() 이 ENTRY.off 하나')
    assert.equal(planOf(spy, 'off').label, 'PUB.C.SENDING.off')
    await t.stop()
    assert.equal(spy.n('off'), 1, 'SD-ENTRY-PUB-OFF — 끝난 트랙의 stop() 은 0')
  } finally { spy.restore() }
})

const mine = (id: string, kind: 'audio' | 'video' = 'audio'): TrackEntry => ({ type: 'individual', room_id: 'r1', track_id: id, kind, user_id: 'u1' })

test('SD-ENTRY-PUB-REVOKED — 트랙 목록에서 내 트랙이 빠지면(위 이음매 TRK pub.revoked) ENTRY.revoked 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.revoked, ['TRK:pub.revoked'], 'SD-ENTRY-PUB-REVOKED — 위가 정한 부르는 곳 하나(트랙)')
    const x = await pubUp()
    await mic(x)
    await note(x.r, Op.TRACK_EVENT, { action: 'add', room_id: 'r1', tracks: [mine('t-mic')], version: vers(2) })
    assert.equal(spy.n('revoked'), 0, 'SD-ENTRY-PUB-REVOKED — 내 트랙의 add 는 0')
    await note(x.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [mine('t-other')], version: vers(3) })
    assert.equal(spy.n('revoked'), 0, 'SD-ENTRY-PUB-REVOKED — 남의(내 것 아닌) remove 는 0')
    await note(x.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [mine('t-mic')], version: vers(4) })
    assert.equal(spy.n('revoked'), 1, 'SD-ENTRY-PUB-REVOKED — 내 track_id 의 remove 가 ENTRY.revoked 하나')
    assert.equal(planOf(spy, 'revoked').label, 'PUB.C.SENDING.revoked')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-REREGISTER · SD-ENTRY-PUB-DROP-SERVER — 세션 재구축이 그 서버 연결을 닫고(위 이음매 pub.drop_server) 다시 발행을 건다(위 이음매 pub.reregister_all) · 입구 하나씩 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.reregister, ['LINK:pub.reregister_server', 'SES:pub.reregister_all'], 'SD-ENTRY-PUB-REREGISTER — 위가 정한 부르는 곳(연결 · 세션)')
    assert.deepEqual(PUB.REACTS.dropServer, ['LINK:pub.drop_server'], 'SD-ENTRY-PUB-DROP-SERVER — 위가 정한 부르는 곳 하나(연결)')
    const x = await pubUp()
    const t = await mic(x)
    const m = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await m
    assert.deepEqual([spy.n('reregister'), spy.n('dropServer')], [0, 0], 'SD-ENTRY-PUB-REREGISTER · SD-ENTRY-PUB-DROP-SERVER — 앱 조작이 넣는 곳 0')
    x.r.ws.close(); await tick(5)
    const ws = FakeWS.made.at(-1)!
    ws.open(); await tick()
    ws.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(5)
    assert.equal(spy.n('dropServer'), 1, 'SD-ENTRY-PUB-DROP-SERVER① — 연결이 닫히면 그 서버 발행이 ENTRY.dropServer 하나')
    assert.equal(planOf(spy, 'dropServer').label, 'PUB.C.any.drop_server')
    assert.equal(spy.n('reregister'), 1, 'SD-ENTRY-PUB-REREGISTER — 세션 재구축이 ENTRY.reregister 하나')
    assert.equal(planOf(spy, 'reregister').label, 'PUB.C.any.reregister')
    assert.equal(t.state, 'staged', '다시 발행이 섰다(협상 대기)')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-FLOOR-OPEN · SD-ENTRY-PUB-FLOOR-CLOSE — 발언권 허가 · 끝(위 이음매 FLR mic.open · mic.close)이 ENTRY.floorOpen · floorClose 하나 · 발언권 효과 표에 게이트 행 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual([PUB.REACTS.floorOpen, PUB.REACTS.floorClose], [['FLR:mic.open'], ['FLR:mic.close']], 'SD-ENTRY-PUB-FLOOR-OPEN · SD-ENTRY-PUB-FLOOR-CLOSE — 위가 정한 부르는 곳(발언권)')
    assert.deepEqual([PB.effect('mic.open'), PB.effect('mic.close')], [{ seam: 'PUB' }, { seam: 'PUB' }], 'SD-ENTRY-PUB-FLOOR-OPEN — 발언권 결합은 mic.* 를 발행 이음매로만 넘긴다(동작 행 아님)')
    const FLR_FX = ['mic.close', 'mic.open', 'media.render', 'app.speaker_none', 'app.floor_unreliable', 'app.floor_reliable', 'app.speaker', 'app.granted', 'app.denied', 'app.queued', 'app.revoked', 'app.granted_queued', 'app.request_timeout', 'app.queue_timeout', 'app.grant_expired'] as const
    assert.deepEqual(FLR_FX.map((f) => (PB.effect(f) as { action?: string }).action).filter((a) => a && a.startsWith('gate')), [], 'SD-ENTRY-PUB-FLOOR-OPEN — 발언권 효과 표에 게이트 행 0(게이트는 발행 효과 track.attach · track.detach 의 몫)')
    const x = await pubUp({ pttTailMs: 0 })
    const h = await halfMic(x)
    assert.deepEqual([spy.n('floorOpen'), spy.n('floorClose')], [0, 0], '발행 · 등록만으로는 0')
    grant(x)
    assert.equal(spy.n('floorOpen'), 1, 'SD-ENTRY-PUB-FLOOR-OPEN — 허가가 ENTRY.floorOpen 하나')
    assert.equal(planOf(spy, 'floorOpen').label, 'PUB.C.REGISTERED.floor_open')
    assert.equal(h.state, 'sending')
    void ungrant(x)
    assert.equal(spy.n('floorClose'), 1, 'SD-ENTRY-PUB-FLOOR-CLOSE — 놓기가 ENTRY.floorClose 하나')
    assert.equal(planOf(spy, 'floorClose').label, 'PUB.C.SENDING.floor_close')
    assert.equal(h.state, 'registered')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-RESUME-CHECK — 이어받기 응답 대조(위 이음매 SES pub.resume_check)가 ENTRY.resumeCheck 하나 · listed = 응답의 발행 목록에 내 트랙이 있다', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.resumeCheck, ['SES:pub.resume_check'], 'SD-ENTRY-PUB-RESUME-CHECK — 위가 정한 부르는 곳 하나(세션)')
    const x = await pubUp()
    await mic(x)
    const resume = async (pubs: unknown[]): Promise<void> => {
      const n = FakeWS.made.length
      FakeWS.made.at(-1)!.close()
      for (let i = 0; i < 400 && FakeWS.made.length === n; i++) await tick(5)
      const ws = FakeWS.made.at(-1)!
      ws.open(); await tick()
      ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
      ws.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: vers(1) } }, publications: pubs, mline_tables: [] })
      await tick(); await tick()
    }
    assert.equal(spy.n('resumeCheck'), 0)
    await resume([{ track_id: 't-mic', room_id: 'r1', kind: 'audio', duplex: 'full', codec: 'opus' }])
    assert.deepEqual(spy.calls['resumeCheck'], [[true, false]], 'SD-ENTRY-PUB-RESUME-CHECK — 내 트랙이 실린 응답 → ENTRY.resumeCheck(listed 참) 하나')
    assert.equal(planOf(spy, 'resumeCheck').label, 'PUB.C.any.resume_listed')
    await resume([])
    assert.deepEqual(spy.calls['resumeCheck']!.at(-1), [false, false], 'SD-ENTRY-PUB-RESUME-CHECK — 빠진 응답 → listed 거짓')
    assert.deepEqual(planOf(spy, 'resumeCheck').seams.map((s) => s.fx), ['link.pub_lost'], '발행이 사라졌으면 위가 그 서버 재구축을 건다')
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-ROOM-GONE — 발행한 방을 잃으면(위 이음매 ROOM pub.room_gone) ENTRY.roomGone 하나 · SDK 사건으로 넣는 곳 0 · 같은 서버에 방이 남으면 연결은 그대로(drop_server 0)', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.roomGone, ['ROOM:pub.room_gone', 'ROOM:pub.room_left', 'ROOM:pub.room_down'], 'SD-ENTRY-PUB-ROOM-GONE — 위가 정한 부르는 곳(방 — 서버가 정리 · 앱이 떠남 · SDK 가 다시 들어감)')
    const x = await pubUp()
    await enter(x.r, 'r2', { pub: 'r1' })
    const t = await mic(x)
    const m = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await m
    assert.equal(spy.n('roomGone'), 0, 'SD-ENTRY-PUB-ROOM-GONE — 앱 조작이 넣는 곳 0')
    const l = x.room.leave(); await tick()
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await tick()
    assert.equal(spy.n('roomGone'), 1, 'SD-ENTRY-PUB-ROOM-GONE — 발행한 방의 퇴장이 ENTRY.roomGone 하나')
    assert.equal(planOf(spy, 'roomGone').label, 'PUB.C.any.room_gone')
    assert.equal(spy.n('dropServer'), 0, '같은 서버 방(r2)이 남았다 — 연결은 닫히지 않는다')
    assert.deepEqual([t.state, nav.gum[0]!.track.stops], ['idle', 1], '갈 방이 없다 — 전이중은 끝나고 SDK 가 연 장치를 놓는다(연:RULE-AFF-NO-ROOM)')
  } finally { spy.restore() }
})

// ══ 효과 표 — 결합 plan() 이 낸 대로 ═══════════════════════════════════════════════════════════════

test('SD-EFFECT-PUB-APP-PUBLISHING — 위 효과 app.publishing → published · 기다리던 publish resolve · state sending(반이중 registered) · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const [a] = await x.r.c.media.acquire({ microphone: true })
    let published = 0
    a!.on('published', () => { published++ })
    const p = x.r.c.media.publish(a!)
    await settlePublish(x, 't-mic')
    assert.equal(await p, a, 'SD-EFFECT-PUB-APP-PUBLISHING — 기다리던 publish 가 같은 트랙으로 resolve')
    assert.deepEqual(planOf(spy, 'attach').events, ['published'], 'SD-EFFECT-PUB-APP-PUBLISHING — 결합 plan() 이 published 를 낸다')
    assert.equal(published, 1, 'SD-EFFECT-PUB-APP-PUBLISHING — published 하나')
    assert.equal(a!.state, 'sending', 'SD-EFFECT-PUB-APP-PUBLISHING — 전이중 state sending')
    const h = await halfMic(x)
    assert.equal(planOf(spy, 'attach').label, 'PUB.C.REGISTERED.attach_ok_half')
    assert.deepEqual(planOf(spy, 'attach').events, ['published'], 'SD-EFFECT-PUB-APP-PUBLISHING — 반이중도 결합 plan() 이 published 를 낸다')
    assert.equal(h.state, 'registered', 'SD-EFFECT-PUB-APP-PUBLISHING — 반이중 state registered(발언권 동안만 sending)')
  } finally { spy.restore() }
})

test('SD-EFFECT-PUB-APP-PUBLISH-FAILED — 위 효과 app.publish_failed → publishFailed · 기다리던 publish reject · 그 단만 되돌린다(acquired · 트랙은 앱 것 그대로) · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const [a] = await x.r.c.media.acquire({ microphone: true })
    const failed: unknown[] = []
    a!.on('publishFailed', (e) => failed.push(e))
    const p = x.r.c.media.publish(a!).catch((e: unknown) => e)
    await tick(); await drain(x.r, SA, false)
    const e = await p
    assert.deepEqual(planOf(spy, 'nego').events, ['publishFailed'], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — 결합 plan() 이 publishFailed 를 낸다')
    assert.ok(e instanceof OxLensError && e.category === 'negotiation', 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — 기다리던 publish reject(negotiation)')
    assert.equal(failed.length, 1, 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — publishFailed 하나')
    assert.deepEqual([a!.state, a!.owner, nav.gum[0]!.track.stops], ['acquired', 'app', 0], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED① — 그 단만 되돌린다: acquired · owner app · 정지 0')
  } finally { spy.restore() }
})

test('SD-EFFECT-PUB-APP-PUBLISH-FAILED — 송신 시작 실패(sender 에 얹기 · PUB.C.REGISTERED.attach_fail)도 acquired 로 되돌린다 · 서버에 선 발행은 remove 1 · 트랜시버 방향 · 재협상 그대로 · 같은 트랙을 다시 켤 수 있다', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const [a] = await x.r.c.media.acquire({ microphone: true })
    const failed: unknown[] = []
    a!.on('publishFailed', (e) => failed.push(e))
    const p = x.r.c.media.publish(a!).catch((e: unknown) => e)
    await tick(); await drain(x.r)
    const slot = x.peer.slots[0]!, put = slot.transceiver.sender.replaceTrack
    slot.transceiver.sender.replaceTrack = () => Promise.reject(new Error('InvalidModificationError'))
    const built = x.peer.assembled
    answerAdd(x, 't-mic'); await tick(); await tick()
    const e = await p
    assert.equal(planOf(spy, 'attach').label, 'PUB.C.REGISTERED.attach_fail', '전제 — 얹기 실패 갈래')
    assert.ok(e instanceof OxLensError && e.category === 'negotiation', 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — 기다리던 publish reject(negotiation)')
    assert.equal(failed.length, 1, 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — publishFailed 하나')
    assert.deepEqual([a!.state, a!.owner, nav.gum[0]!.track.stops], ['acquired', 'app', 0], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — acquired(registered 에 남지 않는다) · owner app · 정지 0')
    assert.deepEqual(pubReqs(x, 'remove').map((b) => b.track_ids), [['t-mic']], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — 서버에 선 발행을 지운다(remove 1)')
    assert.deepEqual([slot.transceiver.direction, x.peer.deactivated.length, x.peer.assembled], ['sendonly', 0, built], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED — 트랜시버 방향 그대로 · 재협상 0')
    answerLast(x, Op.PUBLISH_TRACKS); await tick()
    slot.transceiver.sender.replaceTrack = put
    const q = x.r.c.media.publish(a!)
    await settlePublish(x, 't-mic2')
    assert.equal((await q).state, 'sending', '같은 트랙을 다시 발행할 수 있다')
  } finally { spy.restore() }
})

test('C-proc-PUB.C.STAGED.pub_ok — PUBLISH_TRACKS 성공이면 REGISTERED(sending) · 실패면 잡은 트랜시버를 되돌린다(유령 발행 0 · remove 송신 0)', async () => {
  const x = await pubUp()
  const [a] = await x.r.c.media.acquire({ microphone: true })
  const p = x.r.c.media.publish(a!).catch((e: unknown) => e)
  await tick(); await drain(x.r)
  assert.equal(pubReqs(x, 'add').length, 1, '전제 — 협상 끝 add 하나')
  const slot = x.peer.slots[0]!
  assert.equal(slot.owned, true, '양성 대조 — 협상 동안 자리를 쥐고 있다')
  answerLast(x, Op.PUBLISH_TRACKS, { code: 1005, name: 'CODEC_UNSUPPORTED', permanent: true }, false)
  await tick(); await tick()
  const e = await p
  assert.ok(e instanceof OxLensError, '전제 — 발행 실패')
  assert.deepEqual([slot.owned, x.peer.released.includes(slot) || x.peer.deactivated.includes(slot)], [false, true], 'C-proc-PUB.C.STAGED.pub_ok② — 실패면 잡은 트랜시버를 되돌린다(자리를 놓는다)')
  assert.deepEqual([pubReqs(x, 'remove').length, a!.state], [0, 'acquired'], 'C-proc-PUB.C.STAGED.pub_ok② — 유령 발행 0(서버에 없는 발행을 지우러 가지 않는다 · 트랙은 획득 상태로)')
  const ok = await mic(x, 't-mic2')
  assert.equal(ok.state, 'sending', 'C-proc-PUB.C.STAGED.pub_ok① — 성공이면 REGISTERED(전이중 sending)')
})

test('연:RULE-PUB-REVOKED 4 · 연:RULE-AFF-SWITCH-TRACKS — 같은 서버의 다른 방으로 옮기거나 발언 방을 빼면 켜 둔 전이중은 산다(응답 전에 온 옛 방의 빠짐은 회수가 아니다) · 반대쪽: 전환이 없을 때 발언 방에서 온 빠짐은 회수다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  await enter(x.r, 'r2', { pub: 'r1' })
  const ended: string[] = []
  t.on('ended', (e) => ended.push(e.reason))
  const dev = t.mediaStreamTrack as unknown as { enabled: boolean; readyState: string }
  const go = async (to: string | null): Promise<unknown[]> => {
    const p = x.r.c.setSpeakingRoom(to); await tick()
    await answerAff(x, ['r1', 'r2'], to); await p; await tick(5)
    return [ended, t.state, dev.readyState, dev.enabled, x.r.c.speakingRoom?.id ?? null]
  }
  const adds = pubReqs(x, 'add').length
  assert.deepEqual(await go('r2'), [[], 'sending', 'live', true, 'r2'], '옮기기 — 방 1 에서 방 2 로')
  assert.deepEqual(await go(null), [[], 'sending', 'live', true, null], '빼기 — 앱이 고른 것이다(연:RULE-AFF-NO-ROOM 끝 행)')
  assert.deepEqual(await go('r1'), [[], 'sending', 'live', true, 'r1'], '다시 고르기')
  assert.deepEqual([pubReqs(x, 'add').length, pubReqs(x, 'remove').length], [adds, 0], '재발행 0')
  await note(x.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [mine('t-mic')], version: vers((x.r.core.rooms.get('r1')!.st.cseq as number) + 1) }); await tick()
  assert.deepEqual([ended, t.state, dev.readyState], [['revoked'], 'idle', 'ended'], '반대쪽 — 진짜 회수는 끝난다')
})

// 같은 서버에서 옮기는 답을 기다리는 사이 옛 방을 나간다 — 서버는 옮기기를 먼저 처리해 내 발행을 새 방에 두었다
async function strandUp(who: 'half' | 'full' | 'both'): Promise<X & { ends: string[]; r2: Room }> {
  const x = await pubUp()
  const ends: string[] = []
  const hear = (name: string, t: LocalTrack | undefined): void => { t?.on('ended', (e) => ends.push(`${name}:${e.reason}`)) }
  if (who !== 'full') { await halfMic(x); hear('half', x.r.c.media.tracks.find((t) => t.duplex === 'half')) }
  if (who !== 'half') hear('full', await mic(x))
  const r2 = await enter(x.r, 'r2', { pub: 'r1' })
  return { ...x, ends, r2 }
}
const removed = (x: X): string[] => pubReqs(x, 'remove').map((b) => `${b.room_id}:${b.track_ids!.join()}`).sort()

for (const [who, ids] of [['half', ['t-half']], ['full', ['t-mic']], ['both', ['t-half', 't-mic']]] as const) {
  test(`연:RULE-AFF-NO-ROOM — 같은 서버에서 옮기는 답 전에 옛 방을 나가면 트랙은 끝나고, 옮겨졌다는 답이 오면 새 방에 남은 발행을 지운다(${who})`, async () => {
    const x = await strandUp(who)
    const sw = x.r.c.setSpeakingRoom('r2'); await tick()
    const l = x.room.leave(); await tick()
    assert.deepEqual([x.ends.sort(), removed(x)], [ids.map((i) => `${i === 't-half' ? 'half' : 'full'}:no_speaking_room`).sort(), []], '나가는 순간 끝난다 · 답 전에는 지우지 않는다')
    x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: 'r2', cause: 'user' }); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await sw; await tick(5)
    for (let i = 0; i < 3; i++) { answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(5) }
    assert.deepEqual([removed(x), x.r.c.speakingRoom?.id], [ids.map((i) => `r2:${i}`), 'r2'], '새 방에서 하나씩 지운다')
  })
}

test('연:RULE-AFF-NO-ROOM — 올리는 답과 옮기는 답이 다 오기 전에 나가도 새 방에 남은 발행을 지운다', async () => {
  const x = await pubUp()
  await enter(x.r, 'r2', { pub: 'r1' })
  const on = x.r.c.media.enableMicrophone().catch(() => undefined); await tick(); await drain(x.r)
  const sw = x.r.c.setSpeakingRoom('r2'); await tick()
  const l = x.room.leave(); await tick()
  answerAdd(x, 't-late'); await tick(5)
  x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: 'r2', cause: 'user' }); await tick(5)
  x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await sw; await on; await tick(5)
  assert.deepEqual(removed(x), ['r2:t-late'])
})

test('연:RULE-AFF-NO-ROOM 이웃 — 답 뒤에 나가기 · 옮기기 거절 · 나갔다 다시 들어오기 · 서버를 건너는 옮기기 · 새 방에서 다시 켬', async () => {
  const seen: Record<string, unknown> = {}
  { // 답 뒤에 나가기 — 마이크는 새 방에서 산다
    const x = await strandUp('full')
    const sw = x.r.c.setSpeakingRoom('r2'); await tick()
    await answerAff(x, ['r1', 'r2'], 'r2'); await sw
    const l = x.room.leave(); await tick(); x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await tick(5)
    seen['답 뒤'] = [x.ends, removed(x), x.r.c.media.tracks.map((t) => t.state)]
  }
  { // 옮기기 거절 — 서버가 나가기와 함께 정리했다
    const x = await strandUp('full')
    const sw = x.r.c.setSpeakingRoom('r2').catch((e: OxLensError) => e.code); await tick()
    const l = x.room.leave(); await tick()
    answerLast(x, Op.AFFILIATION, FAIL(2006, 'NOT_AUTHORIZED', { denied: ['publish_audio'] }), false); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await tick(5)
    const again = x.r.c.setSpeakingRoom('r2'); await tick(); x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r2'], pub_room: 'r2', cause: 'user' }); await again; await tick(5)
    seen['거절'] = [x.ends, removed(x), await sw]
  }
  { // 나갔다 다시 들어오기 — 새 방의 것만 지운다
    const x = await strandUp('full')
    const sw = x.r.c.setSpeakingRoom('r2'); await tick()
    const l = x.room.leave(); await tick()
    x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: 'r2', cause: 'user' }); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await sw; await tick(5)
    answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(5)
    await enter(x.r, 'r1', { pub: 'r2', jid: 'j-again' }); await tick(5)
    seen['다시 들어옴'] = [x.ends, removed(x), x.r.c.speakingRoom?.id]
  }
  { // 서버를 건너는 옮기기 — 옛 서버의 것은 옮기며 이미 지웠다
    const x = await strandUp('full')
    await enter(x.r, 'r3', { sc: SB, pub: null }); wire(x.r, SB, x.log)
    const sw = x.r.c.setSpeakingRoom('r3').catch(() => undefined); await tick()
    const l = x.room.leave(); await tick()
    x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: null, cause: 'user' }); await tick(5)
    answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await tick(5)
    if (x.r.c.speakingRoom === null) { x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' }); await tick(5) }
    await sw
    seen['서버 건넘'] = [x.ends, removed(x), x.r.c.speakingRoom?.id]
  }
  { // 앱이 쥔 트랙 — 핸들은 남고 서버의 것은 지운다
    const x = await pubUp()
    const [t] = await x.r.c.media.acquire({ microphone: true })
    const on = x.r.c.media.publish(t!); await settlePublish(x, 't-app'); await on
    await enter(x.r, 'r2', { pub: 'r1' })
    const sw = x.r.c.setSpeakingRoom('r2'); await tick()
    const l = x.room.leave(); await tick()
    x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: 'r2', cause: 'user' }); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await sw; await tick(5)
    seen['앱이 쥔 것'] = [t!.state, removed(x)]
  }
  { // 새 방에서 다시 켠 것이 같은 송신 자리를 되썼다 — 서버가 앞의 발행으로 답하니 지우지 않는다
    const x = await strandUp('half')
    const sw = x.r.c.setSpeakingRoom('r2'); await tick()
    const l = x.room.leave(); await tick()
    const on = x.r2.ptt.enable(); await tick(); await drain(x.r)
    x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), { sub_rooms: ['r1', 'r2'], pub_room: 'r2', cause: 'user' }); await tick(5)
    x.r.ws.answer(leaveFrame(x.r.ws, 'r1'), {}); await l; await sw; await tick(5)
    answerAdd(x, 't-half'); await on; await tick(5)
    seen['다시 켬'] = [x.ends, removed(x), x.r.c.media.tracks.map((t) => t.trackId)]
  }
  assert.deepEqual(seen, {
    '답 뒤': [[], [], ['sending']],
    '거절': [['full:no_speaking_room'], [], 2006],
    '다시 들어옴': [['full:no_speaking_room'], ['r2:t-mic'], 'r2'],
    '서버 건넘': [[], ['r1:t-mic'], 'r3'],
    '앱이 쥔 것': ['idle', ['r2:t-app']],
    '다시 켬': [['half:no_speaking_room'], [], ['t-half']],
  })
})

test('연:RULE-ROOM-JOIN-START 2 — 말하던 채 같은 서버의 다른 방에 talk 로 들어가도(select:false 입장 뒤 전환) 켜 둔 전이중은 산다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const ended: string[] = []
  t.on('ended', (e) => ended.push(e.reason))
  const p = enter(x.r, 'r2', { mode: 'talk', pub: 'r1' }); await untilReq(x, Op.AFFILIATION, 1)
  await answerAff(x, ['r1', 'r2'], 'r2'); await p; await tick(5)
  assert.deepEqual([ended, t.state, x.r.c.speakingRoom?.id], [[], 'sending', 'r2'])
})

test('SD-EFFECT-PUB-APP-REVOKED · SD-EFFECT-PUB-TRANSCEIVER-INACTIVE — 서버가 내 발행을 지우면 ended{revoked} · state idle · 그 트랜시버 inactive + 재협상 · remove 송신 0 · Source 를 멈춘다(핸들이 끝나 아무도 못 놓는다) · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const ended: unknown[] = []
    t.on('ended', (e) => ended.push(e))
    const before = x.peer.assembled
    await note(x.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [mine('t-mic')], version: vers(2) })
    const plan = planOf(spy, 'revoked')
    assert.deepEqual(plan.events, ['ended'], 'SD-EFFECT-PUB-APP-REVOKED — 결합 plan() 이 ended 를 낸다')
    assert.deepEqual(ended, [{ reason: 'revoked' }], "SD-EFFECT-PUB-APP-REVOKED — LocalTrack.ended{reason:'revoked'} · C-proc-RULE-PUB-REVOKED②")
    assert.equal(t.state, 'idle', 'SD-EFFECT-PUB-APP-REVOKED — state idle · C-proc-RULE-PUB-REVOKED②')
    assert.ok(plan.actions.includes('transceiver.inactive'), 'SD-EFFECT-PUB-TRANSCEIVER-INACTIVE — 결합 plan() 이 transceiver.inactive 를 낸다')
    assert.deepEqual([x.peer.deactivated.length, x.peer.slots[0]!.transceiver.direction], [1, 'inactive'], 'SD-EFFECT-PUB-TRANSCEIVER-INACTIVE — 그 트랜시버를 inactive 로 · C-proc-RULE-PUB-REVOKED②')
    await tick()
    assert.ok(x.peer.assembled > before, 'SD-EFFECT-PUB-TRANSCEIVER-INACTIVE — 재협상')
    assert.equal(pubReqs(x, 'remove').length, 0, 'remove 송신 0 — 발행은 이미 없다(SDK:RULE-MOD-TEARDOWN 권한 회수) · C-proc-RULE-PUB-REVOKED①')
    assert.equal(nav.gum[0]!.track.stops, 1, 'SD-EFFECT-PUB-APP-REVOKED — Source 를 멈춘다(owner sdk · SDK:RULE-MOD-TEARDOWN 권한 회수 행 — 카메라 · 마이크 표시등이 꺼진다)')
    await t.stop()
    assert.equal(nav.gum[0]!.track.stops, 1, '끝난 트랙의 stop() 은 아무것도 안 한다(이미 멈췄다)')
  } finally { spy.restore() }
})

test('SD-EFFECT-PUB-TRACK-ATTACH · SD-EFFECT-PUB-TRACK-DETACH — 위 효과 track.attach → gate.open(허가 전 송출 0) · track.detach → gate.close(곧바로) · 결합 plan() 이 낸다', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp({ pttTailMs: 0 })
    const h = await halfMic(x)
    const s = x.peer.slots[0]!.transceiver.sender
    assert.deepEqual(s.replaced, [], 'SD-EFFECT-PUB-TRACK-ATTACH — 허가 전 sender 에 얹은 것 0(송출 0)')
    assert.equal(s.track, null)
    grant(x)
    assert.deepEqual(planOf(spy, 'floorOpen').actions, ['gate.open'], 'SD-EFFECT-PUB-TRACK-ATTACH — 결합 plan() 이 gate.open 을 낸다')
    assert.deepEqual(s.replaced, [h.track.id], 'SD-EFFECT-PUB-TRACK-ATTACH — 게이트가 열려 보관한 소스를 한 번 얹는다')
    void ungrant(x)
    assert.deepEqual(planOf(spy, 'floorClose').actions, ['gate.close'], 'SD-EFFECT-PUB-TRACK-DETACH — 결합 plan() 이 gate.close 를 낸다')
    assert.deepEqual(s.replaced, [h.track.id, null], 'SD-EFFECT-PUB-TRACK-DETACH — 곧바로(같은 걸음 안에서) replaceTrack(null)')
    assert.equal(h.state, 'registered')
  } finally { spy.restore() }
})

// ══ 표면 — enable* · acquire · publish · LocalTrack ═════════════════════════════════════════════════

const maxBitrate = (s: FakeSender): unknown => s.params.at(-1)?.encodings[0]?.['maxBitrate']

test('SD-API-MEDIA-ENABLE-MICROPHONE — 프로필은 트랙 duplex 가 고른다(전이중 conference · 반이중 ptt) · profile 이 덮어쓴다', async () => {
  const x = await pubUp()
  await mic(x, 't-1')
  assert.equal(nav.gum[0]!.c.channelCount, undefined, 'SD-API-MEDIA-ENABLE-MICROPHONE — 전이중 기본 conference: mono 제약 없음')
  assert.equal(nav.gum[0]!.c.echoCancellation, true)
  assert.equal(maxBitrate(x.peer.slots[0]!.transceiver.sender), 48000, 'SD-API-MEDIA-ENABLE-MICROPHONE — conference 인코딩 music(48k)')
  await x.r.c.media.enableMicrophone({ profile: 'ptt' })
  assert.deepEqual([nav.gum[1]!.c.channelCount, nav.gum[1]!.c.echoCancellation], [1, true], 'SD-API-MEDIA-ENABLE-MICROPHONE — profile ptt 가 덮어쓴다: mono · EC 켬')
  assert.deepEqual([x.peer.slots.length, maxBitrate(x.peer.slots[0]!.transceiver.sender)], [1, 24000], 'SD-API-MEDIA-ENABLE-MICROPHONE — ptt 인코딩 speech(24k) · 같은 발행')
  await halfMic(x, 't-3')
  assert.equal(nav.gum[2]!.c.channelCount, 1, 'SD-API-MEDIA-ENABLE-MICROPHONE — 반이중(ptt.enable) 기본 ptt')
  assert.equal(maxBitrate(x.peer.slots[1]!.transceiver.sender), 24000)
})

test('SD-API-LOCAL-TRACK-STOP — stop() 은 remove 하나 · 트랜시버 유지(방향 그대로) · state idle · ended{stopped}', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const ended: unknown[] = []
  t.on('ended', (e) => ended.push(e))
  const s = t.stop(); await tick()
  answerLast(x, Op.PUBLISH_TRACKS); await s
  assert.deepEqual(pubReqs(x, 'remove').map((b) => b.track_ids), [['t-mic']], 'SD-API-LOCAL-TRACK-STOP — remove 하나(내 track_id) · C-proc-RULE-PUB-OFF①')
  assert.deepEqual([x.peer.deactivated.length, x.peer.slots[0]!.transceiver.direction], [0, 'sendonly'], 'SD-API-LOCAL-TRACK-STOP — 트랜시버 유지 · inactive 로 돌리지 않는다 · C-proc-RULE-PUB-OFF②')
  assert.equal(t.state, 'idle', 'SD-API-LOCAL-TRACK-STOP — idle · C-proc-RULE-PUB-OFF③')
  assert.deepEqual(ended, [{ reason: 'stopped' }], 'C-proc-RULE-PUB-OFF③ — ended{stopped}')
})

test('SD-API-LOCAL-TRACK-SET-MUTED — setDuplex(half) 뒤 enabled=true · 앱의 음소거 값은 그대로 · 반이중 트랙 setMuted 는 wire 전에 STATE_HALF_DUPLEX_NO_MUTE · 3006 은 permanent · half 기준 방이 없으면 STATE_NO_SPEAKING_ROOM(wire 0)', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const m = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await m
  assert.deepEqual([t.muted, t.mediaStreamTrack.enabled], [true, false], 'setMuted 의 손잡이는 track.enabled')
  const d = t.setDuplex('half'); await tick()
  assert.deepEqual(x.r.ws.last(Op.TRACK_SET).body, { room_id: 'r1', join_id: 'j-r1', track_id: 't-mic', duplex: 'half' }, '기준 방 = speakingRoom')
  answerLast(x, Op.TRACK_SET); await d
  assert.deepEqual([t.duplex, t.muted, t.mediaStreamTrack.enabled], ['half', true, true], 'SD-API-LOCAL-TRACK-SET-MUTED④ — setDuplex(half) 응답 뒤 enabled=true · muted 는 앱이 정한 값 그대로')
  const sets = x.r.ws.requests(Op.TRACK_SET).length
  const e1 = await t.setMuted(true).catch((e: unknown) => e)
  assert.ok(e1 instanceof OxLensError && e1.category === 'state' && e1.name === 'STATE_HALF_DUPLEX_NO_MUTE' && e1.code === 0, 'SD-API-LOCAL-TRACK-SET-MUTED③ — 반이중 트랙 setMuted → STATE_HALF_DUPLEX_NO_MUTE(code 0)')
  assert.equal(x.r.ws.requests(Op.TRACK_SET).length, sets, 'SD-API-LOCAL-TRACK-SET-MUTED③ · CP-CODE-TRACK-OP-UNSUPPORTED③ — 반이중 setMuted 는 wire 전 STATE_* 거절 — wire 3006 0')
  const cam = x.r.c.media.enableCamera({ simulcast: true })
  await settlePublish(x, 't-cam')
  const c = await cam
  const gate = x.peer.slots[1]!.transceiver.sender.replaced.length
  const d2 = c.setDuplex('half').catch((e: unknown) => e); await tick()
  answerLast(x, Op.TRACK_SET, { code: 3006, name: 'TRACK_OP_UNSUPPORTED', permanent: true }, false)
  const e2 = await d2
  assert.ok(e2 instanceof OxLensError && e2.code === 3006 && e2.permanent === true, 'SD-API-LOCAL-TRACK-SET-MUTED① — 3006 은 permanent 로 reject')
  const sets3006 = x.r.ws.requests(Op.TRACK_SET).length
  await tick(400)
  assert.equal(x.r.ws.requests(Op.TRACK_SET).length, sets3006, 'CP-CODE-TRACK-OP-UNSUPPORTED② · C-sym-R-PUB-SET-SYMPTOMS-3 · C-sym-R-ERR-SYMPTOMS-2 — 3006 뒤 SDK 재시도 0(TRACK_SET 다시 보냄 0)')
  assert.deepEqual([c.duplex, x.peer.slots[1]!.transceiver.sender.replaced.length], ['full', gate], '응답 전엔 아무것도 바꾸지 않는다(게이트 그대로 — 벙어리 0)')
  const a = x.r.c.setSpeakingRoom(null); await tick()
  await answerAff(x, ['r1'], null); await a
  const sets2 = x.r.ws.requests(Op.TRACK_SET).length
  const e3 = await c.setDuplex('half').catch((e: unknown) => e)
  assert.ok(e3 instanceof OxLensError && e3.category === 'state' && e3.name === 'STATE_NO_SPEAKING_ROOM' && e3.code === 0, 'SD-API-LOCAL-TRACK-SET-MUTED② — half 기준 방 없음 → STATE_NO_SPEAKING_ROOM(code 0)')
  assert.equal(x.r.ws.requests(Op.TRACK_SET).length, sets2, 'SD-API-LOCAL-TRACK-SET-MUTED② — wire 0')
})

test('SDK:RULE-SRC-PROFILE setEncoding codec — 코덱은 트랙을 만드는 옵션으로만 · setEncoding 에 codec 이 있으면 wire 전 STATE_CODEC_FIXED(code 0) · 다른 값도 싣지 않는다(context 202612/20261214b)', async () => {
  const x = await pubUp()
  const cam = x.r.c.media.enableCamera({ encoding: { codec: 'VP8' } })
  await settlePublish(x, 't-cam')
  const c = await cam
  const sender = x.peer.slots.at(-1)!.transceiver.sender
  const params = sender.params.length
  const frames = x.r.ws.sent.length
  // @ts-expect-error codec 은 공개 형에서 빠졌다(Omit) — 형을 우회한 JS 호출자도 아래 런타임 거절에 걸린다
  const e = await c.setEncoding({ codec: 'H264', maxBitrate: 300_000 }).catch((err: unknown) => err)
  assert.ok(e instanceof OxLensError && e.category === 'state' && e.name === 'STATE_CODEC_FIXED' && e.code === 0, 'setEncoding({codec}) → STATE_CODEC_FIXED(code 0)')
  assert.deepEqual([sender.params.length, x.r.ws.sent.length], [params, frames], '거절하면 setParameters 0 · wire 0')
  await c.setEncoding({ maxBitrate: 300_000 })
  assert.equal(sender.params.length, params + 1, 'codec 이 없으면 그대로 setParameters')
})

test('SD-API-LOCAL-TRACK-STATE — 상태는 한 칸씩(acquired → staged → registered → sending) · 반이중 마이크는 registered 가 정상', async () => {
  const x = await pubUp()
  const [a] = await x.r.c.media.acquire({ microphone: true })
  // state 는 이벤트가 없는 속성이다(SD-EVENT-LOCAL-TRACK-STATE) — 발행 상태기 걸음(전이 기록)마다 속성을 읽어 한 칸씩인지 본다
  const seen: string[] = [a!.state]
  x.r.c.diagnostics.on('transition', (t) => { if (t.layer === 'PUB' && seen.at(-1) !== a!.state) seen.push(a!.state) })
  const p = x.r.c.media.publish(a!)
  await settlePublish(x, 't-mic'); await p
  assert.deepEqual(seen, ['acquired', 'staged', 'registered', 'sending'], 'SD-API-LOCAL-TRACK-STATE — 넷 앞의 acquired 부터 한 칸씩')
  const h = await halfMic(x)
  await tick(30)
  assert.equal(h.state, 'registered', 'SD-API-LOCAL-TRACK-STATE — 반이중 마이크는 발행된 채 registered(발화 중에만 sending)')
})

test('SD-API-LOCAL-TRACK-SERVER — server 는 단수(그 트랙을 발행한 서버 sfu_id 하나) · 발행 전 · 끝난 뒤 null', async () => {
  const x = await pubUp()
  const [a] = await x.r.c.media.acquire({ microphone: true })
  assert.equal(a!.server, null, 'SD-API-LOCAL-TRACK-SERVER — 획득만이면 null')
  const p = x.r.c.media.publish(a!)
  await settlePublish(x, 't-mic'); await p
  assert.equal(a!.server, 'sfu-a', 'SD-API-LOCAL-TRACK-SERVER — 발언 방 서버 하나(문자열 하나 — 목록이 아니다)')
  const s = a!.stop(); await tick(); answerLast(x, Op.PUBLISH_TRACKS); await s
  assert.equal(a!.server, null, 'SD-API-LOCAL-TRACK-SERVER — 끝나면 null')
})

test('SD-API-MEDIA-PUBLISH — 외부 트랙은 전이중 · owner external · 반이중 외부 트랙은 ptt 경유(media.publish 에 duplex 칸이 없다)', async () => {
  const x = await pubUp()
  const canvas = ft('video', 'canvas')
  const p = x.r.c.media.publish(canvas, { source: 'camera' })
  await settlePublish(x, 't-canvas')
  const t = await p
  assert.deepEqual([t.duplex, t.owner, t.mediaStreamTrack], ['full', 'external', canvas], 'SD-API-MEDIA-PUBLISH① — 전이중으로만 · external')
  assert.deepEqual([pubReqs(x, 'add')[0]!.tracks![0]!['duplex'], pubReqs(x, 'add')[0]!.tracks![0]!['source']], ['full', 'camera'], 'SD-API-MEDIA-PUBLISH① — wire 에도 전이중 · source 라벨 그대로')
  const tone = ft('video', 'tone')
  const q = x.room.ptt.enableVideo({ track: tone })
  await settlePublish(x, 't-tone')
  const v = await q
  assert.deepEqual([v.duplex, v.owner], ['half', 'external'], 'SD-API-MEDIA-PUBLISH② — 반이중 외부 트랙은 이 길이 아니다 — room.ptt.enableVideo({ track }) 로(기준 방이 필요)')
  assert.equal(pubReqs(x, 'add')[1]!.tracks![0]!['duplex'], 'half')
})

test('SD-API-LOCAL-TRACK-ON-SILENCE — 전이중 audio 는 첫 송신 뒤 · 반이중은 has_permission 첫 창 · enable 직후엔 0 · 완전 무음 = 창 동안 totalAudioEnergy 가 안 늘었다', async () => {
  const x = await pubUp({ silenceWindowMs: 200 })
  const t = await mic(x)
  let full = 0
  t.on('silence', () => { full++ })
  await when(() => full > 0)
  assert.equal(full, 1, 'SD-API-LOCAL-TRACK-ON-SILENCE — 전이중: 첫 송신 뒤 창 동안 에너지 그대로 → silence 하나')
  const h = await halfMic(x)
  let half = 0
  h.events.on('silence', () => { half++ })
  await tick(260)
  assert.equal(half, 0, 'SD-API-LOCAL-TRACK-ON-SILENCE — 반이중: enable 직후엔 판정하지 않는다(0)')
  grant(x)
  await when(() => half > 0)
  assert.equal(half, 1, 'SD-API-LOCAL-TRACK-ON-SILENCE — 반이중: 허가 첫 창이 무음이면 silence 하나')
  void ungrant(x)
  grant(x); await tick(260)
  assert.equal(half, 1, '첫 창만 — 두 번째 허가는 0')
})

test('SD-API-MEDIA-ACQUIRE — 접속 전 acquire 는 LocalTrack[](acquired · server null · owner app) · 하나가 실패하면 획득한 것은 전부 stop 하고 device(details.kind)로 reject', async () => {
  const c = createClient({ base: 'https://hub.example', tokenProvider: async () => 'tok' })
  const ts = await c.media.acquire({ microphone: true, camera: true })
  assert.deepEqual(ts.map((t) => [t.kind, t.state, t.server, t.owner]), [['audio', 'acquired', null, 'app'], ['video', 'acquired', null, 'app']], 'SD-API-MEDIA-ACQUIRE — 접속 전 · 상태 acquired · server null · owner app(SDK §8 — 항목서의 idle 은 acquired 로 읽는다)')
  nav.failKind = 'video'
  const e = await c.media.acquire({ microphone: true, camera: true }).catch((x: unknown) => x)
  assert.ok(e instanceof OxLensError && e.category === 'device' && e.details?.['kind'] === 'video', 'SD-API-MEDIA-ACQUIRE — 실패한 kind 로 device reject')
  assert.equal(nav.gum.at(-1)!.track.stops, 1, 'SD-API-MEDIA-ACQUIRE — 먼저 획득한 마이크는 SDK 가 stop(전부 아니면 전무)')
  await c.close()
})

test('SD-API-MEDIA-ENABLE — enable* 가 중간(협상)에서 실패하면 자기가 만든 트랙을 stop(표시등 0)', async () => {
  const x = await pubUp()
  const p = x.r.c.media.enableMicrophone().catch((e: unknown) => e)
  await tick(); await drain(x.r, SA, false)
  assert.ok((await p) instanceof OxLensError)
  assert.equal(nav.gum[0]!.track.stops, 1, 'SD-API-MEDIA-ENABLE — 자기가 만든 트랙 stop')
  assert.equal(x.r.c.media.tracks.length, 0)
})

// ══ 소유권 — 장치 수명 관리는 owner:'sdk' 에만 ════════════════════════════════════════════════════

test('SD-OWNER-ALL — acquire → publish → replaceSource(track) → replaceSource(null): owner app → sdk → external → sdk', async () => {
  const x = await pubUp()
  const [a] = await x.r.c.media.acquire({ microphone: true })
  const seen = [a!.owner]
  const p = x.r.c.media.publish(a!)
  await settlePublish(x, 't-mic'); await p
  seen.push(a!.owner)
  await a!.replaceSource(ft('audio', 'proc'))
  seen.push(a!.owner)
  await a!.replaceSource(null)
  seen.push(a!.owner)
  assert.deepEqual(seen, ['app', 'sdk', 'external', 'sdk'], 'SD-OWNER-ALL — app → sdk → external → sdk')
})

test('SD-OWNER-APP — 앱 소유 획득 트랙은 publish 실패 · close() · 무발화 창 뒤에도 정지 0 · cold 미적용', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const [a] = await x.r.c.media.acquire({ microphone: true })
  const dev0 = nav.gum[0]!.track
  const p = x.r.c.media.publish(a!).catch((e: unknown) => e)
  await tick(); await drain(x.r, SA, false)
  assert.ok((await p) instanceof OxLensError)
  assert.deepEqual([a!.owner, dev0.stops], ['app', 0], 'SD-OWNER-APP — publish 실패에도 트랙은 앱 것 · 정지 0')
  await tick(40)
  assert.deepEqual([(a as unknown as { core: LocalCore }).core.cold, dev0.stops], [false, 0], 'SD-OWNER-APP — 무발화 창이 지나도 cold 미적용')
  await x.r.c.close()
  assert.equal(dev0.stops, 0, 'SD-OWNER-APP — close() 에도 정지 0(앱 소유 획득 트랙은 남긴다)')
})

test('SD-OWNER-SDK — enable* 트랙은 SDK 가 장치 수명을 쥔다: 무발화 창 → cold 진입 · switchDevice 적용 · device_lost 재획득', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  await when(() => h.cold)
  assert.deepEqual([h.cold, dev0.stops, h.state], [true, 1, 'registered'], 'SD-OWNER-SDK — 무발화 창 → cold 진입(Source 정지 · 발행은 registered 그대로)')
  const t = await mic(x)
  const n = nav.gum.length
  await x.r.c.media.switchDevice('audioinput', 'mic-2')
  assert.equal(nav.gum.length, n + 1, 'SD-OWNER-SDK — switchDevice 가 sdk 트랙에 적용된다(재획득)')
  assert.equal((nav.gum.at(-1)!.c.deviceId as { exact: string }).exact, 'mic-2')
  assert.equal(t.mediaStreamTrack, nav.gum.at(-1)!.track)
  const ended: unknown[] = []
  t.on('ended', (e) => ended.push(e))
  const before = nav.gum.length
  // 뽑힌 것 — 장치가 목록에서 사라졌다(남아 있으면 뺏긴 것이다 — SDK:RULE-SRC-SEIZED)
  nav.devices = nav.devices.filter((d) => d.deviceId !== 'mic-2')
  ;(t.mediaStreamTrack as unknown as FT).fire('ended'); await tick(5)
  assert.equal(nav.gum.length, before + 1, 'SD-OWNER-SDK — device_lost: 대체 장치로 재획득')
  assert.deepEqual([ended.length, t.state], [0, 'sending'], 'SD-OWNER-SDK — 트랙은 계속(ended 0)')
})

test('SD-OWNER-EXTERNAL — publish(mediaStreamTrack) 트랙은 무발화 창 · switchDevice · capture 옵션 전부 대상 아님 · 소스가 죽어도 ended 0', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const ext = ft('audio', 'ext')
  const p = x.r.c.media.publish(ext)
  await settlePublish(x, 't-ext')
  const t = await p
  const n = nav.gum.length
  await x.r.c.media.switchDevice('audioinput', 'mic-2')
  assert.equal(nav.gum.length, n, 'SD-OWNER-EXTERNAL — switchDevice 대상 아님(재획득 0)')
  assert.equal(t.mediaStreamTrack, ext)
  const tone = ft('audio', 'tone')
  const q = x.room.ptt.enable({ track: tone, capture: { echoCancellation: false } })
  await settlePublish(x, 't-tone'); await q
  await tick(40)
  const half = x.r.core.media.halfMic('sfu-a')!
  assert.deepEqual([tone.applied.length, half.cold, tone.stops], [0, false, 0], 'SD-OWNER-EXTERNAL — capture 제약 미적용 · 무발화 창 뒤 cold 미적용')
  const ended: unknown[] = []
  t.on('ended', (e) => ended.push(e))
  ext.fire('ended'); await tick(5)
  assert.deepEqual([ended.length, nav.gum.length, t.state], [0, n, 'sending'], 'SD-OWNER-EXTERNAL — 소스가 죽어도 ended 0 · 재획득 0(앱이 안다)')
})

// ══ SRC — 장치 정책 · 브라우저 손잡이(발행이 쥔 블록: Source · Encoder) ═══════════════════════════════

const devOf = (g: Gum): string | undefined => (g.c.deviceId as { exact?: string } | undefined)?.exact

test('SD-API-MEDIA-SWITCH-DEVICE — id 면 명시 고정(새 장치를 따라가지 않는다 · 뽑히면 자동 임시 복귀 · 다시 꽂히면 명시로) · null 이면 자동 · cold 중이면 저장 제약만', async () => {
  const x = await pubUp()
  const t = await mic(x)
  await x.r.c.media.switchDevice('audioinput', 'mic-2')
  assert.deepEqual([x.r.c.media.devices.preferred.audioinput, devOf(nav.gum.at(-1)!)], ['mic-2', 'mic-2'], 'SD-API-MEDIA-SWITCH-DEVICE — id 는 명시 선택(preferred) · 그 장치로 재획득')
  const n = nav.gum.length
  nav.devices = [...nav.devices, dev('audioinput', 'mic-3')]; nav.fire(); await tick(5)
  assert.equal(nav.gum.length, n, 'SD-API-MEDIA-SWITCH-DEVICE — 명시는 고정: 새 장치가 꽂혀도 따라가지 않는다')
  nav.devices = nav.devices.filter((d) => d.deviceId !== 'mic-2'); nav.fire(); await tick(5)
  assert.deepEqual([nav.gum.length, devOf(nav.gum.at(-1)!), t.state], [n + 1, undefined, 'sending'], 'SD-API-MEDIA-SWITCH-DEVICE — 명시 장치가 뽑히면 자동(OS 기본)으로 임시 복귀 · 트랙은 계속')
  nav.devices = [...nav.devices, dev('audioinput', 'mic-2')]; nav.fire(); await tick(5)
  assert.equal(devOf(nav.gum.at(-1)!), 'mic-2', 'SD-API-MEDIA-SWITCH-DEVICE — 다시 꽂히면 명시로 돌아간다')
  await x.r.c.media.switchDevice('audioinput', null)
  assert.deepEqual([x.r.c.media.devices.preferred.audioinput, devOf(nav.gum.at(-1)!)], [undefined, undefined], 'SD-API-MEDIA-SWITCH-DEVICE — null 은 명시를 풀고 자동(OS 기본)')
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x)
  await when(() => h.cold)
  assert.equal(h.cold, true)
  const m = nav.gum.length
  await x.r.c.media.switchDevice('audioinput', 'mic-3')
  assert.equal(nav.gum.length, m + 1, '산 전이중 마이크만 재획득한다')
  assert.deepEqual([h.cold, h.choice.deviceId], [true, 'mic-3'], 'SD-API-MEDIA-SWITCH-DEVICE — cold 면 즉시 재획득하지 않고 저장 제약만')
  grant(x); await tick(5)
  assert.equal(devOf(nav.gum.at(-1)!), 'mic-3', '다음 데우기가 바뀐 제약으로 잡는다')
})

// ══ 장치 바뀜 견줌(SDK:RULE-SRC-DEVICE-WATCH) — 기준 목록 하나 · 기본 별칭 되돌아감 ══════════════════════════

type GumFn = (c: MediaStreamConstraints) => Promise<{ getTracks(): FT[] }>
/** 장치를 고르지 않은 마이크 획득은 OS 기본의 별칭(default)으로 잡힌다(Chrome getSettings().deviceId) */
function aliasDefault(): () => void {
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: GumFn } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async (c) => {
    const s = await real(c)
    const want = (c.audio ?? c.video) as MediaTrackConstraints
    if (c.audio && !want.deviceId) s.getTracks()[0]!.deviceId = 'default'
    return s
  }
  return () => { md.getUserMedia = real }
}

test('K-sym-RULE-SRC-DEVICE-WATCH-1①②③ — 자동 모드 마이크가 OS 기본 별칭(default)으로 잡혀 있으면 블루투스가 빠질 때 다시 잡는다(기본 되돌아감) · 캡처를 멈춘 cold 마이크는 저장만 · 대조군 명시 선택 · 구체 장치로 잡힌 카메라는 그대로', async () => {
  nav.devices = [dev('audioinput', 'default', 'Default', 'g-bt'), dev('audioinput', 'spk', 'Speakerphone', 'g-spk'), dev('audioinput', 'bt', 'Bluetooth headset', 'g-bt'), dev('videoinput', 'cam-1'), dev('videoinput', 'cam-2')]
  const undo = aliasDefault()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const first = nav.gum.at(-1)!.track
    assert.equal(first.deviceId, 'default', '판정 불가 — 장치를 고르지 않은 마이크는 기본 별칭으로 잡힌다')
    const n = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'bt'); nav.fire(); await tick(5)
    assert.deepEqual([nav.gum.length, devOf(nav.gum.at(-1)!), first.stops, t.state], [n + 1, undefined, 1, 'sending'], 'K-sym-RULE-SRC-DEVICE-WATCH-1① — 기본 별칭으로 잡힌 자동 마이크는 그 kind 장치가 빠지면 자동으로 다시 잡는다(옛 트랙 정지 · 발행 그대로)')
    // 캡처를 멈춘 동안(cold) — 저장만 · 다음 데우기가 자동으로 잡는다
    x.r.core.media.coldAfter = 10
    const h = await halfMic(x)
    await when(() => h.cold)
    assert.equal(h.cold, true, '판정 불가 — 반이중 마이크가 cold 로 갔다')
    nav.devices = [...nav.devices, dev('audioinput', 'bt', 'Bluetooth headset', 'g-bt')]; nav.fire(); await tick(5)
    const m = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'bt'); nav.fire(); await tick(5)
    assert.equal(h.cold, true, 'K-sym-RULE-SRC-DEVICE-WATCH-1② — cold 마이크는 다시 잡지 않는다(저장만 · 장치를 열지 않는다)')
    assert.equal(nav.gum.length - m, 1, 'K-sym-RULE-SRC-DEVICE-WATCH-1② — 산 전이중 마이크 하나만 다시 잡는다(cold 마이크 획득 0)')
    grant(x); await tick(5)
    assert.equal(devOf(nav.gum.at(-1)!), undefined, 'K-sym-RULE-SRC-DEVICE-WATCH-1② — 다음 데우기는 자동(OS 기본)으로 잡는다')
    await ungrant(x)
    // 대조군 — 명시 선택은 그대로
    await x.r.c.media.switchDevice('audioinput', 'spk')
    nav.devices = [...nav.devices, dev('audioinput', 'bt', 'Bluetooth headset', 'g-bt')]; nav.fire(); await tick(5)
    const k = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'bt'); nav.fire(); await tick(5)
    assert.equal(nav.gum.length, k, 'K-sym-RULE-SRC-DEVICE-WATCH-1③ — 대조군: 명시 선택(spk)은 다른 장치가 빠져도 다시 잡지 않는다')
    // 대조군 — 구체 장치로 잡힌 자동 카메라는 다른 카메라가 빠져도 그대로
    const cp = x.r.c.media.enableCamera()
    await settlePublish(x, 't-cam'); await cp
    const c = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'cam-2'); nav.fire(); await tick(5)
    assert.equal(nav.gum.length, c, 'K-sym-RULE-SRC-DEVICE-WATCH-1③ — 대조군: 구체 장치(cam-1)로 잡힌 트랙은 다른 장치가 빠져도 그대로(사라짐이 아니다)')
  } finally { undo() }
})

test('K-sym-RULE-SRC-DEVICE-WATCH-2 — 앱이 장치 바뀜 처리 전에 media.devices.list() 를 읽어도 SDK 가 그 차이를 처리한다(change 1 · 자동 다시 잡기 1 · 두 번 0)', async () => {
  const x = await pubUp()
  await mic(x)
  await tick(5)
  const seen: string[][] = []
  x.r.c.media.devices.on('change', (e) => seen.push(e.added.map((d) => d.deviceId)))
  const n = nav.gum.length
  nav.devices = [...nav.devices, dev('audioinput', 'mic-3')]
  const listed = await x.r.c.media.devices.list({ kind: 'audioinput' })
  assert.ok(listed.some((d) => d.deviceId === 'mic-3'), '판정 불가 — 앱이 읽은 목록에 새 장치가 있다')
  nav.fire(); await tick(5)
  assert.deepEqual(seen, [['mic-3']], 'K-sym-RULE-SRC-DEVICE-WATCH-2 — 목록 읽기가 기준을 덮지 않는다(change{added} 하나 · 두 번 0)')
  assert.equal(nav.gum.length, n + 1, 'K-sym-RULE-SRC-DEVICE-WATCH-2 — 자동 마이크가 새 장치를 따라 한 번 다시 잡는다')
})

test('K-sym-RULE-SRC-DEVICE-WATCH-3 — 권한 전 목록(장치 id 빈 칸)은 견주지 않고 배운다 — 권한이 풀려도 change 0 · 그 뒤 꽂기는 늘어난 것 하나', async () => {
  const real = [dev('audioinput', 'mic-1'), dev('audioinput', 'mic-2'), dev('videoinput', 'cam-1')]
  nav.devices = [dev('audioinput', '', '', ''), dev('videoinput', '', '', '')]
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: GumFn } }).mediaDevices
  const gum = md.getUserMedia
  md.getUserMedia = async (c) => { nav.devices = real; return gum(c) }
  try {
    const x = await pubUp()
    const seen: { added: string[]; removed: string[] }[] = []
    x.r.c.media.devices.on('change', (e) => seen.push({ added: e.added.map((d) => d.deviceId), removed: e.removed.map((d) => d.deviceId) }))
    await mic(x)
    await tick(5)
    nav.fire(); await tick(5)
    assert.deepEqual(seen, [], 'K-sym-RULE-SRC-DEVICE-WATCH-3 — 권한이 풀려 장치 id 가 생긴 kind 는 기준만 배운다(change 0)')
    nav.devices = [...nav.devices, dev('audioinput', 'mic-3')]; nav.fire(); await tick(5)
    assert.deepEqual(seen, [{ added: ['mic-3'], removed: [] }], 'K-sym-RULE-SRC-DEVICE-WATCH-3 — 그 뒤 꽂기는 늘어난 것 하나(권한 전 빈 칸 · 있던 장치가 섞이지 않는다)')
  } finally { md.getUserMedia = gum }
})

test('K-sym-RULE-SRC-DEVICE-WATCH-4 — 카메라가 없던 기기(기준에 videoinput 항목 0)에 첫 카메라를 꽂으면 늘어남이다(배움이 아니다) — change{added} 1', async () => {
  nav.devices = [dev('audioinput', 'mic-1'), dev('audioinput', 'mic-2')]
  const x = await pubUp()
  await tick(5)
  const seen: { added: string[]; removed: string[] }[] = []
  x.r.c.media.devices.on('change', (e) => seen.push({ added: e.added.map((d) => d.deviceId), removed: e.removed.map((d) => d.deviceId) }))
  nav.devices = [...nav.devices, dev('videoinput', 'cam-1')]; nav.fire(); await tick(5)
  assert.deepEqual(seen, [{ added: ['cam-1'], removed: [] }], 'K-sym-RULE-SRC-DEVICE-WATCH-4 — 항목이 없던 kind 의 첫 장치는 늘어남(change 1) — 권한 전 배움과 다르다')
})

test('K-sym-RULE-SRC-DEVICE-WATCH-5①②③ — 별칭(default)으로 잡힌 자동 마이크: 기본이 아닌 장치가 빠지면(별칭이 가리키는 장치 그대로) 다시 잡지 않는다 · 기본 장치가 빠져 별칭이 옮기면 다시 잡는다 · 별칭 정보가 없으면 줄어듦으로', async () => {
  // 데스크톱 Chrome 꼴 — 별칭 항목은 가리키는 실제 장치의 groupId 와 「Default - 이름」 label 을 든다
  nav.devices = [dev('audioinput', 'default', 'Default - Laptop mic', 'g-lap'), dev('audioinput', 'lap', 'Laptop mic', 'g-lap'), dev('audioinput', 'cam-mic', 'Webcam mic', 'g-cam'), dev('audioinput', 'usb', 'USB mic', 'g-usb')]
  const undo = aliasDefault()
  try {
    const x = await pubUp()
    await mic(x)
    assert.equal(nav.gum.at(-1)!.track.deviceId, 'default', '판정 불가 — 장치를 고르지 않은 마이크는 기본 별칭으로 잡힌다')
    const n = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'cam-mic'); nav.fire(); await tick(5)
    assert.equal(nav.gum.length, n, 'K-sym-RULE-SRC-DEVICE-WATCH-5① — 기본이 아닌 장치가 빠지고 별칭이 가리키는 장치(Laptop mic)가 그대로면 말하는 마이크를 다시 잡지 않는다')
    // 기본 장치가 빠진다 — OS 가 기본을 옮기고 별칭 항목의 groupId · label 이 바뀐다
    nav.devices = [dev('audioinput', 'default', 'Default - USB mic', 'g-usb'), dev('audioinput', 'usb', 'USB mic', 'g-usb')]; nav.fire(); await tick(5)
    assert.deepEqual([nav.gum.length, devOf(nav.gum.at(-1)!)], [n + 1, undefined], 'K-sym-RULE-SRC-DEVICE-WATCH-5② — 별칭이 가리키는 장치가 바뀌면(groupId · label) 자동으로 다시 잡는다')
    // 별칭 정보가 없다(빈 label · groupId) — 가를 수 없으니 줄어듦 하나로
    nav.devices = [dev('audioinput', 'default', '', ''), dev('audioinput', 'usb', '', ''), dev('audioinput', 'mic-x', '', '')]; nav.fire(); await tick(5)
    const m = nav.gum.length
    nav.devices = nav.devices.filter((d) => d.deviceId !== 'mic-x'); nav.fire(); await tick(5)
    assert.equal(nav.gum.length, m + 1, 'K-sym-RULE-SRC-DEVICE-WATCH-5③ — 별칭이 가리키는 장치를 가를 정보가 없으면 그 kind 가 줄었을 때 다시 잡는다')
  } finally { undo() }
})

/** 그 요청이 나갈 때까지 틱을 돈다(다시 잡기 · 요청이 비동기 사슬이라) */
async function untilReq(x: X, op: number, n: number): Promise<void> {
  for (let i = 0; i < 50 && x.r.ws.requests(op).length < n; i++) await tick()
}

test('K-sym-RULE-SRC-CAMERA-MUTE-1 · K-sym-RULE-SRC-CAMERA-MUTE-2 — SDK 가 연 카메라의 음소거는 장치 트랙을 멈추고 풀면 같은 장치를 다시 잡아 같은 sender 에 얹는다(재협상 · 재발행 0) · 앱이 준 트랙 · 마이크는 enabled 만', async () => {
  const x = await pubUp()
  const p = x.r.c.media.enableCamera()
  await settlePublish(x, 't-cam')
  const cam = await p
  const g0 = nav.gum.filter((g) => g.kind === 'video')
  const first = g0.at(-1)!.track
  const sender = x.peer.slots.find((s) => s.kind === 'video')!.transceiver.sender
  const rep0 = sender.replaced.length
  const [nego0, adds0] = [x.peer.assembled, pubReqs(x, 'add').length]
  const sets = x.r.ws.requests(Op.TRACK_SET).length

  const m = cam.setMuted(true); await untilReq(x, Op.TRACK_SET, sets + 1)
  assert.equal(first.stops, 1, 'K-sym-RULE-SRC-CAMERA-MUTE-1⑤ — 응답을 기다리지 않고 장치를 놓는다')
  answerLast(x, Op.TRACK_SET); await m
  assert.deepEqual([cam.muted, first.stops, first.readyState, cam.owner], [true, 1, 'ended', 'sdk'], 'K-sym-RULE-SRC-CAMERA-MUTE-1① — 음소거하면 SDK 가 연 카메라의 장치 트랙을 멈춘다 · 소유는 sdk 그대로')
  assert.equal(sender.replaced.length, rep0, 'K-sym-RULE-SRC-CAMERA-MUTE-1① — 게이트 축이 아니다(replaceTrack(null) 0)')

  // 다시 잡기 실패 — 요청 0 · 음소거 그대로
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> } }).mediaDevices
  const real = md.getUserMedia
  md.getUserMedia = async (c) => { if (c.video) throw Object.assign(new Error('busy'), { name: 'NotReadableError' }); return real(c) }
  const sets1 = x.r.ws.requests(Op.TRACK_SET).length
  const e = await cam.setMuted(false).catch((err: unknown) => err)
  md.getUserMedia = real
  assert.ok(e instanceof OxLensError && e.category === 'device', '다시 잡기 실패는 device 로 reject')
  assert.deepEqual([x.r.ws.requests(Op.TRACK_SET).length, cam.muted], [sets1, true], 'K-sym-RULE-SRC-CAMERA-MUTE-1④ — 다시 잡기가 실패하면 트랙 설정 요청 0 · 음소거 그대로')

  const u = cam.setMuted(false); await untilReq(x, Op.TRACK_SET, sets1 + 1)
  const again = nav.gum.at(-1)!
  assert.deepEqual([again.kind, devOf(again)], ['video', 'cam-1'], 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 명시 선택이 없으면 멈추기 전에 쓰던 장치를 다시 잡는다')
  answerLast(x, Op.TRACK_SET); await u
  assert.deepEqual([cam.muted, cam.mediaStreamTrack === (again.track as unknown as MediaStreamTrack), cam.mediaStreamTrack.enabled, cam.owner], [false, true, true, 'sdk'], 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 새 트랙이 source · enabled · 소유 sdk')
  assert.deepEqual([sender.replaced.length, sender.replaced.at(-1)], [rep0 + 1, again.track.id], 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 같은 송신기에 replaceTrack(new) 한 번')
  assert.deepEqual([x.peer.assembled, pubReqs(x, 'add').length], [nego0, adds0], 'K-sym-RULE-SRC-CAMERA-MUTE-2① — 풀기에 재협상 0 · 발행 요청 0')

  // 음소거 중 switchDevice — 즉시 잡지 않고 저장만 · 다음 풀기가 그 장치를 잡는다
  const m2 = cam.setMuted(true); await untilReq(x, Op.TRACK_SET, x.r.ws.requests(Op.TRACK_SET).length + 1); answerLast(x, Op.TRACK_SET); await m2
  nav.devices = [...nav.devices, dev('videoinput', 'cam-2')]
  const n1 = nav.gum.length
  await x.r.c.media.switchDevice('videoinput', 'cam-2')
  assert.equal(nav.gum.length, n1, 'K-sym-RULE-SRC-CAMERA-MUTE-1④ — 음소거 중 switchDevice 는 획득 0(저장만)')
  const u2 = cam.setMuted(false); await untilReq(x, Op.TRACK_SET, x.r.ws.requests(Op.TRACK_SET).length + 1); answerLast(x, Op.TRACK_SET); await u2
  assert.deepEqual([nav.gum.length, devOf(nav.gum.at(-1)!), cam.mediaStreamTrack.readyState], [n1 + 1, 'cam-2', 'live'], 'K-sym-RULE-SRC-CAMERA-MUTE-1④ — 풀면 저장한 장치를 잡는다')

  // 대조군 — 마이크(SDK) · 앱이 준 카메라 트랙은 enabled 만
  const t = await mic(x)
  const micTrack = nav.gum.filter((g) => g.kind === 'audio').at(-1)!.track
  const mm = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await mm
  assert.deepEqual([micTrack.stops, micTrack.enabled], [0, false], 'K-sym-RULE-SRC-CAMERA-MUTE-1③ — 마이크는 enabled 만(stop 0)')
  const own = ft('video', 'canvas')
  const ep = x.r.c.media.publish(own as unknown as MediaStreamTrack, { source: 'camera' })
  await settlePublish(x, 't-own')
  const ext = await ep
  const em = ext.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await em
  assert.deepEqual([ext.owner, own.stops, own.enabled], ['external', 0, false], 'K-sym-RULE-SRC-CAMERA-MUTE-1③ — 앱이 준 카메라 트랙은 enabled 만(stop 0)')
})

// ══ 쥔 마이크 다시 잡기(SDK:RULE-SRC-MIC-REGRAB) — 카메라를 연 뒤 · 먹통이면 누름 전 ══════════════════════════

const audioGums = (): Gum[] => nav.gum.filter((g) => g.kind === 'audio')

/** 마이크 획득을 붙잡는다 — 놓을 때까지 audio getUserMedia 가 끝나지 않는다 · fail 이면 놓을 때 깬다(정확 · 느슨 두 번 다) */
const holds: (() => void)[] = []
afterEach(() => { for (const r of holds.splice(0)) r() })
function holdAudio(fail = false): { release(): void; held(): number } {
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: GumFn } }).mediaDevices
  const real = md.getUserMedia
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  let n = 0
  md.getUserMedia = async (c) => {
    if (!c.audio) return real(c)
    n++
    await gate
    if (fail) throw Object.assign(new Error('no device'), { name: 'NotReadableError' })
    return real(c)
  }
  const release = (): void => { if (md.getUserMedia !== real) md.getUserMedia = real; open() }
  holds.push(release)
  return { release, held: () => n }
}

/** 말을 마친다 — 놓고 서버 ACK 까지(연:DEV-FLR-RELEASE-ACK) · no_permission 으로 돌아와 다음 누름이 다시 요청한다 */
async function talkEnd(x: X): Promise<void> { await ungrant(x); x.room.core.floor.receive({ t: 'ACK', of: 4 } as never); await tick(5) }

/** 누름이 발언권 메시지까지 닿게 — 그 서버 연결 · DC 를 세운다 · DC 로 나간 바이트를 센다 */
function pressPath(x: X): Uint8Array[] {
  const sent: Uint8Array[] = []
  const p = x.peer as unknown as { dcOpen: boolean; ice: string; sctpState: string | null; sendDc(b: Uint8Array): boolean }
  p.dcOpen = true
  p.ice = 'connected'
  p.sctpState = 'connected'
  p.sendDc = (b) => { sent.push(b); return true }
  x.r.core.links.get('sfu-a')!.fact({ t: 'ice', state: 'connected' })
  return sent
}

test('K-sym-RULE-SRC-MIC-REGRAB-1 · K-sym-RULE-SRC-MIC-REGRAB-2 · K-sym-RULE-SRC-MIC-REGRAB-3 — SDK 가 카메라를 잡으면 쥔 반이중 마이크를 곧바로 다시 잡는다(그 장치 · 새 트랙 뒤 옛 트랙 정지 · 발행 · 송신기 그대로) · 누름은 획득 0 · 진행 중이면 기다린다 · 대조군 cold · 앱이 준 마이크 · 화면', async () => {
  const x = await pubUp({ pttTailMs: 0 })
  await x.r.c.media.switchDevice('audioinput', 'mic-2')
  const h = await halfMic(x)
  const held = h.track as unknown as FT
  assert.equal(held.deviceId, 'mic-2', '판정 불가 — 반이중 마이크가 명시 선택 장치로 잡혔다')
  const sender = x.peer.slots.find((s) => s.kind === 'audio')!.transceiver.sender
  const [rep0, adds0, a0, st0] = [sender.replaced.length, pubReqs(x, 'add').length, audioGums().length, h.state]

  // 카메라를 잡는다 — 카메라 쪽은 다시 잡기를 기다리지 않는다 · 잡은 직후 마이크를 다시 잡는다
  const hold = holdAudio()
  const cp = x.r.c.media.enableCamera()
  await settlePublish(x, 't-cam')
  const cam = await cp
  assert.equal(hold.held(), 1, 'K-sym-RULE-SRC-MIC-REGRAB-1① — 카메라를 잡은 직후 누름 없이 마이크를 다시 잡는다')
  assert.equal(held.stops, 0, 'K-sym-RULE-SRC-MIC-REGRAB-3① — 새 트랙을 잡기 전에는 옛 트랙을 멈추지 않는다')
  hold.release(); await tick(5)
  const again = audioGums().at(-1)!
  assert.deepEqual([audioGums().length, devOf(again), held.stops, h.track === (again.track as unknown as MediaStreamTrack)], [a0 + 1, 'mic-2', 1, true], 'K-sym-RULE-SRC-MIC-REGRAB-1① — 그 장치를 다시 잡아 source 로 · 옛 트랙 정지')
  assert.deepEqual([sender.replaced.length, pubReqs(x, 'add').length, h.state, x.r.core.media.halfMic('sfu-a') === h], [rep0, adds0 + 1, st0, true], 'K-sym-RULE-SRC-MIC-REGRAB-1① — 송신기 · 발행 그대로(replaceTrack 0 — 게이트 닫힘 · 마이크 PUBLISH_TRACKS 0)')

  // 그 뒤 누름 — 획득 0 · 허가 때 새 트랙이 송신기에
  const sent = pressPath(x)
  const a1 = audioGums().length
  await x.room.ptt.press()
  for (let i = 0; i < 50 && !sent.length; i++) await tick()
  assert.equal(sent.length, 1, '판정 불가 — 누름이 발언권 요청까지 닿았다')
  assert.equal(audioGums().length, a1, 'K-sym-RULE-SRC-MIC-REGRAB-2① — 카메라 뒤 다시 잡은 마이크로 누르면 획득 0')
  grant(x); await tick(5)
  assert.equal(sender.replaced.at(-1), again.track.id, 'K-sym-RULE-SRC-MIC-REGRAB-1② — 허가 때 다시 잡은 트랙이 송신기에')
  await talkEnd(x)

  // 다시 잡기가 진행 중일 때 누른다 — 그 다시 잡기를 기다린 뒤 발언권 요청
  const hold2 = holdAudio()
  const mp = cam.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await mp
  const up = cam.setMuted(false); await tick(5); answerLast(x, Op.TRACK_SET); await up
  assert.equal(hold2.held(), 1, 'K-sym-RULE-SRC-MIC-REGRAB-1① — 음소거를 푼 카메라 다시 잡기도 마이크를 다시 잡는다')
  const s0 = sent.length
  await x.room.ptt.press()
  for (let i = 0; i < 20; i++) await tick()
  assert.equal(sent.length, s0, 'K-sym-RULE-SRC-MIC-REGRAB-2③ — 다시 잡기가 끝나기 전에는 발언권 요청을 내지 않는다(옛 트랙으로 말을 시작하지 않는다)')
  hold2.release()
  for (let i = 0; i < 50 && sent.length === s0; i++) await tick()
  assert.equal(sent.length, s0 + 1, 'K-sym-RULE-SRC-MIC-REGRAB-2③ — 다시 잡기가 끝나면 누름을 잇는다')
  assert.equal(h.track, audioGums().at(-1)!.track as unknown as MediaStreamTrack, 'K-sym-RULE-SRC-MIC-REGRAB-2③ — 새 트랙이 source')
  grant(x); await tick(5)
  await talkEnd(x)

  // 대조군 — 화면 공유 · cold 마이크 · 앱이 준 마이크는 다시 잡지 않는다
  const n0 = audioGums().length
  const sp = x.r.c.media.enableScreen()
  await settlePublish(x, 't-scr'); await sp; await tick(5)
  assert.equal(audioGums().length, n0, 'K-sym-RULE-SRC-MIC-REGRAB-1③ — 화면 공유는 때가 아니다(획득 0)')
  x.r.core.media.coldAfter = 10
  x.r.core.media.keepWarm(10)
  await when(() => h.cold)
  assert.equal(h.cold, true, '판정 불가 — 반이중 마이크가 cold 로 갔다')
  await x.r.c.media.devices.list({ kind: 'videoinput', requestPermissions: true }); await tick(5)
  assert.equal(audioGums().length, n0, 'K-sym-RULE-SRC-MIC-REGRAB-1③ — cold 마이크는 카메라 뒤에 다시 잡지 않는다(다음 데우기 몫)')
})

test('K-sym-RULE-SRC-MIC-REGRAB-1③ · 카메라 권한 묻기 — 앱이 준 반이중 마이크는 다시 잡지 않는다 · SDK 마이크는 카메라 권한 묻기에도 다시 잡는다', async () => {
  const x = await pubUp()
  const own = ft('audio', 'app-mic')
  const p = x.room.ptt.enable({ track: own as unknown as MediaStreamTrack })
  await settlePublish(x, 't-own'); await p
  const n0 = audioGums().length
  const cp = x.r.c.media.enableCamera()
  await settlePublish(x, 't-cam'); await cp; await tick(5)
  assert.deepEqual([audioGums().length, own.stops], [n0, 0], 'K-sym-RULE-SRC-MIC-REGRAB-1③ — 앱이 준 마이크는 SDK 가 다시 잡지 않는다')

  const y = await pubUp()
  const h = await halfMic(y)
  const first = h.track as unknown as FT
  const n1 = audioGums().length
  await y.r.c.media.devices.list({ kind: 'videoinput', requestPermissions: true }); await tick(5)
  assert.deepEqual([audioGums().length, first.stops, devOf(audioGums().at(-1)!)], [n1 + 1, 1, 'mic-1'], 'K-sym-RULE-SRC-MIC-REGRAB-1① — 카메라 권한 묻기(카메라를 연다)도 때다 · 지금 장치를 다시 잡는다')
})

test('K-sym-RULE-SRC-MIC-REGRAB-2 · K-sym-RULE-SRC-MIC-REGRAB-3 — 쥔 반이중 마이크가 muted 면 누름의 데우기 걸음에서 다시 잡는다(그 장치) · muted 가 아니면 획득 0 · 실패하면 옛 트랙 그대로 누름을 잇는다', async () => {
  const x = await pubUp({ pttTailMs: 0 })
  const h = await halfMic(x)
  const sender = x.peer.slots.find((s) => s.kind === 'audio')!.transceiver.sender
  const sent = pressPath(x)

  // 대조군 — muted 가 아닌 누름은 획득 0
  const a0 = audioGums().length
  await x.room.ptt.press()
  for (let i = 0; i < 50 && !sent.length; i++) await tick()
  assert.deepEqual([sent.length, audioGums().length], [1, a0], 'K-sym-RULE-SRC-MIC-REGRAB-2① — muted 가 아닌 누름은 획득 0')
  grant(x); await tick(5)
  await talkEnd(x)

  // muted 가 된 뒤 누른다 — 데우기 걸음에서 다시 잡고 누름을 잇는다
  const held = h.track as unknown as FT
  held.muted = true
  held.fire('mute'); await tick(5)
  assert.equal(audioGums().length, a0, 'K-sym-RULE-SRC-MIC-REGRAB-2② — mute 사건만으로는 잡지 않는다(누름 전에)')
  const s1 = sent.length
  await x.room.ptt.press()
  for (let i = 0; i < 50 && sent.length === s1; i++) await tick()
  const again = audioGums().at(-1)!
  assert.deepEqual([audioGums().length, devOf(again), held.stops, sent.length], [a0 + 1, 'mic-1', 1, s1 + 1], 'K-sym-RULE-SRC-MIC-REGRAB-2② — muted 면 누름 전 그 장치를 다시 잡고(옛 트랙 정지) 발언권 요청')
  grant(x); await tick(5)
  assert.equal(sender.replaced.at(-1), again.track.id, 'K-sym-RULE-SRC-MIC-REGRAB-2② — 허가 때 새 트랙이 송신기에')
  await talkEnd(x)

  // 실패 — 옛 트랙 그대로 · 누름은 이어진다
  const cur = h.track as unknown as FT
  cur.muted = true
  const hold = holdAudio(true)
  const s2 = sent.length
  await x.room.ptt.press()
  for (let i = 0; i < 10; i++) await tick()
  hold.release()
  for (let i = 0; i < 50 && sent.length === s2; i++) await tick()
  assert.deepEqual([sent.length, h.track === (cur as unknown as MediaStreamTrack), cur.stops], [s2 + 1, true, 0], 'K-sym-RULE-SRC-MIC-REGRAB-3② — 다시 잡기가 실패하면 옛 트랙 그대로 · 누름은 이어진다')
})

/** src 의 코드(주석 뺀)에서 그 무늬가 나오는 파일 */
function codeHits(re: RegExp): string[] {
  const root = join(process.cwd(), 'src')
  const out: string[] = []
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (n.endsWith('.ts')) {
        const code = readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
        if (re.test(code)) out.push(p.slice(root.length + 1))
      }
    }
  }
  walk(root)
  return out.sort()
}

test('SD-KNOB-ACQUIRE — getUserMedia · getDisplayMedia 는 Source(platform/env) 안에서만 부른다', () => {
  assert.deepEqual(codeHits(/\.(getUserMedia|getDisplayMedia)\s*\(/), ['platform/env.ts'], 'SD-KNOB-ACQUIRE — 획득 손잡이는 platform/env 한 곳')
})

test('SD-KNOB-ATTACH — srcObject · 요소 volume 은 Playback(받는 쪽 — RemoteTrack · 재생) 안에서만', () => {
  const hits = codeHits(/\.srcObject\b|\bel\.volume\s*=/)
  assert.ok(hits.length > 0)
  assert.deepEqual(hits.filter((p) => !p.startsWith('domain/trk/')), [], 'SD-KNOB-ATTACH — 장착 손잡이는 domain/trk(RemoteTrack · Playback) 밖에 0')
})

test('SD-KNOB-COLD — 무발화 창 뒤 Source.stop + sender 는 replaceTrack(null) 상태 · registered 유지', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  const s = x.peer.slots[0]!.transceiver.sender
  await when(() => h.cold)
  assert.deepEqual([dev0.stops, s.track, h.state, h.cold], [1, null, 'registered', true], 'SD-KNOB-COLD — Source.stop · sender 비움(replaceTrack(null)) · registered 유지')
  assert.equal(pubReqs(x).length, 1, 'wire 0(발행 그대로)')
})

test('SDK:RULE-FLR-MIC-POWER 줄 서기 — 누름 응답 · 줄 서기 동안은 무발화 창이 지나도 반납 0 · 허가에 재획득 0 · 거절로 no_permission 에 돌아오면 그때부터 창을 다시 세어 반납', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 200
  const h = await halfMic(x)
  const f = x.room.core.floor
  const gums = nav.gum.length
  injectFloor(f, { cs: 'PREQ' })
  f.receive({ t: 'QINFO', info: { position: 1, priority: 0 } } as never)
  assert.equal(f.st.cs, 'QUEUED')
  await tick(260)
  assert.deepEqual([h.cold, nav.gum[0]!.track.stops], [false, 0], '줄 서는 동안 창(200ms)이 지나도 반납 0 — 곧 말한다')
  f.receive({ t: 'GRANTED', priority: 0, duration: 30 } as never)
  f.enter('intent', 'hold', [])   // 줄 선 사람의 허가는 발언 의지를 거쳐 연다(연:FLR.C.QUEUED.intent · T132)
  await tick()
  assert.deepEqual([f.st.cs, nav.gum.length], ['PERM', gums], '허가 — 데우기(재획득) 없이 게이트만 연다')
  await ungrant(x)
  injectFloor(f, { cs: 'PREQ' })
  await tick(260)
  assert.equal(h.cold, false, '누름 응답 대기도 반납 0')
  f.receive({ t: 'DENY', cause: 3 } as never)
  assert.equal(f.st.cs, 'NOPERM')
  await tick(4)
  assert.equal(h.cold, false, '거절 직후 — 창을 그때부터 다시 센다')
  await when(() => h.cold)
  assert.equal(h.cold, true, '거절 뒤 창이 지나면 반납')
})

test('SDK:RULE-FLR-MIC-POWER 남이 말해도 데운다 — 남의 TAKEN 에 cold 마이크를 다시 잡고 · 남이 말하는 동안 창이 지나도 반납 0 · IDLE 부터 창을 다시 세어 반납', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x)
  const f = x.room.core.floor
  await when(() => h.cold)
  assert.equal(h.cold, true, '판정 불가 — 반이중 마이크가 cold 로 갔다')
  const gums = nav.gum.length
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  await tick()
  assert.deepEqual([h.cold, nav.gum.length - gums], [false, 1], 'SDK:RULE-FLR-MIC-POWER — 남의 TAKEN 에 데움(재획득 하나)')
  await tick(40)
  assert.equal(h.cold, false, 'SDK:RULE-FLR-MIC-POWER — 남이 말하는 동안 창(10ms)의 네 배가 지나도 반납 0')
  f.receive({ t: 'IDLE', seq: 2 } as never)
  await tick(4)
  assert.equal(h.cold, false, 'IDLE 직후 — 창을 그때부터 다시 센다')
  await when(() => h.cold)
  assert.equal(h.cold, true, 'SDK:RULE-FLR-MIC-POWER — 남의 말이 끝난 뒤 창이 지나면 반납')
})

test('SDK:RULE-FLR-MIC-POWER 멱등 — TAKEN 이 거듭 오고 그 사이 누름이 겹쳐도 재획득 하나 · 거듭 온 IDLE 은 창을 늘리지 않는다', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 40
  const h = await halfMic(x)
  const f = x.room.core.floor
  await when(() => h.cold)
  assert.equal(h.cold, true, '판정 불가 — 반이중 마이크가 cold 로 갔다')
  const gums = nav.gum.length
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  const pressWarm = h.device.ready('press')
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 2 } as never)
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u8', seq: 3 } as never)
  await pressWarm
  await tick()
  assert.deepEqual([h.cold, nav.gum.length - gums], [false, 1], 'SDK:RULE-FLR-MIC-POWER 멱등 — 데우는 중 겹친 데우기(누름 · 거듭 온 TAKEN · 화자 바뀜)는 하나를 같이 기다린다')
  f.receive({ t: 'IDLE', seq: 4 } as never)
  await tick(25)
  f.receive({ t: 'IDLE', seq: 5 } as never)
  await tick(30)
  assert.equal(h.cold, true, 'SDK:RULE-FLR-MIC-POWER 멱등 — 거듭 온 IDLE 은 창을 다시 켜지 않는다(첫 IDLE 부터 40ms)')
})

test('SDK:RULE-FLR-MIC-POWER — micColdAfterMs 0 이면 남의 말에 데우지 않는다', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 0
  const h = await halfMic(x)
  const f = x.room.core.floor
  await tick(10)
  assert.equal(h.cold, true, '판정 불가 — 반이중 마이크가 cold 로 갔다')
  const gums = nav.gum.length
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  await tick(10)
  assert.deepEqual([h.cold, nav.gum.length - gums], [true, 0], 'SDK:RULE-FLR-MIC-POWER — 0 = 내 발언 밖에선 쥐지 않는다')
})

// ══ 앱이 고르는 cold 시계(createClient micColdAfterMs · 정책:sdk.micColdAfterMs) ══════════════════════════

/** 무발화 시계를 가짜 시계로 다시 건다 — 진짜 시계로 걸린 것은 먼저 진짜로 거둔다(가짜 clearTimeout 은 진짜 핸들을 못 거둔다) */
function idleOnMock(h: LocalCore): void {
  ;(h.device as unknown as { clock: { stop(): void } }).clock.stop()
  mock.timers.enable({ apis: ['setTimeout'] })
  h.device.recount()
}
const coldArmed = (h: LocalCore): boolean => (h.device as unknown as { clock: { armed: boolean } }).clock.armed

test('PL-SDK-MIC-COLD-AFTER-MS① — 안 주면 30,000: 29,999ms 에 cold 0 · 30,000ms 에 cold(트랙 정지 · sender 비움 · registered 유지)', async () => {
  const x = await pubUp()
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  const s = x.peer.slots[0]!.transceiver.sender
  assert.equal(x.r.core.media.coldAfter, 30000, '판정 불가 — 기본값')
  try {
    idleOnMock(h)
    mock.timers.tick(29_999)
    assert.deepEqual([h.cold, dev0.stops], [false, 0], 'PL-SDK-MIC-COLD-AFTER-MS① — 30,000 전 cold 0')
    mock.timers.tick(1)
    assert.deepEqual([h.cold, dev0.stops, s.track, h.state], [true, 1, null, 'registered'], 'PL-SDK-MIC-COLD-AFTER-MS① — 30,000 에 cold')
  } finally { mock.timers.reset() }
})

test('PL-SDK-MIC-COLD-AFTER-MS② — createClient({ micColdAfterMs: 5000 }): 무발화 그 값에 cold', async () => {
  const x = await pubUp({ micColdAfterMs: 5000 })
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  assert.equal(x.r.core.media.coldAfter, 5000, 'PL-SDK-MIC-COLD-AFTER-MS② — 준 값이 발행 쪽 시계 값')
  try {
    idleOnMock(h)
    mock.timers.tick(4999)
    assert.equal(h.cold, false, 'PL-SDK-MIC-COLD-AFTER-MS② — 5,000 전 cold 0')
    mock.timers.tick(1)
    assert.deepEqual([h.cold, dev0.stops], [true, 1], 'PL-SDK-MIC-COLD-AFTER-MS② — 5,000 에 cold')
  } finally { mock.timers.reset() }
})

test('PL-SDK-MIC-COLD-AFTER-MS②-keepWarm — keepWarm(0) 은 클라이언트 값(createClient micColdAfterMs) · 정책 상수 30,000 이 아니다', async () => {
  const x = await pubUp({ micColdAfterMs: 5000 })
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  try {
    ;(h.device as unknown as { clock: { stop(): void } }).clock.stop()
    mock.timers.enable({ apis: ['setTimeout'] })
    x.room.ptt.keepWarm(0)
    mock.timers.tick(4999)
    assert.equal(h.cold, false, 'PL-SDK-MIC-COLD-AFTER-MS②-keepWarm — 5,000 전 cold 0')
    mock.timers.tick(1)
    assert.deepEqual([h.cold, dev0.stops], [true, 1], 'PL-SDK-MIC-COLD-AFTER-MS②-keepWarm — keepWarm(0) = 5,000 에 cold')
  } finally { mock.timers.reset() }
})

test('PL-SDK-MIC-COLD-AFTER-MS③ — 0 = 송출 게이트가 닫히면 곧바로 cold · 다음 허가에 데워 말한다', async () => {
  const x = await pubUp({ micColdAfterMs: 0, pttTailMs: 0 })
  const h = await halfMic(x)
  await tick(5)
  assert.deepEqual([h.cold, nav.gum[0]!.track.stops], [true, 1], 'PL-SDK-MIC-COLD-AFTER-MS③ — 발행 뒤 게이트가 닫혀 있으면 곧바로 cold')
  grant(x); await tick(5)
  const s = x.peer.slots[0]!.transceiver.sender
  const dev1 = nav.gum.at(-1)!.track
  assert.deepEqual([h.cold, s.track], [false, dev1], 'PL-SDK-MIC-COLD-AFTER-MS③ — 허가에 데워 게이트를 연다')
  await ungrant(x)
  const f = x.room.core.floor
  f.receive({ t: 'IDLE', seq: 1 } as never)   // 놓기 응답이 왔다
  assert.equal(f.st.cs, 'NOPERM', '판정 불가 — 놓았다')
  await tick(5)
  assert.deepEqual([h.cold, dev1.stops, s.track], [true, 1, null], 'PL-SDK-MIC-COLD-AFTER-MS③ — 놓아 게이트가 닫히면 곧바로 cold(트랙 정지 · sender 비움)')
})

test('PL-SDK-MIC-COLD-AFTER-MS④ — Infinity = 내리지 않는다: 시계를 걸지 않는다(setTimeout 은 상한을 넘으면 곧바로 쏜다) · 트랙은 산 채 hot_standby · sender 는 비어 있다(RTP 0)', async () => {
  const x = await pubUp({ micColdAfterMs: Infinity, pttTailMs: 0 })
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  const s = x.peer.slots[0]!.transceiver.sender
  await tick(20)
  assert.deepEqual([coldArmed(h), h.cold, dev0.stops, s.track], [false, false, 0, null], 'PL-SDK-MIC-COLD-AFTER-MS④ — 발행 뒤 시계 0 · cold 0 · 트랙 산 채 · sender 비움')
  grant(x); await tick(5)
  await ungrant(x)
  const f = x.room.core.floor
  f.receive({ t: 'IDLE', seq: 1 } as never)
  assert.equal(f.st.cs, 'NOPERM', '판정 불가 — 놓았다')
  await tick(5)
  assert.deepEqual([coldArmed(h), h.cold, dev0.stops, s.track], [false, false, 0, null], 'PL-SDK-MIC-COLD-AFTER-MS④ — 말하고 놓아도 시계 0 · cold 0 · 게이트 닫힘(sender 비움)')
  try {
    idleOnMock(h)
    mock.timers.tick(2 ** 31)
    mock.timers.tick(10 * 24 * 3600 * 1000)
    assert.deepEqual([coldArmed(h), h.cold, dev0.stops], [false, false, 0], 'PL-SDK-MIC-COLD-AFTER-MS④ — 시계를 멀리 밀어도 cold 0')
  } finally { mock.timers.reset() }
})

test('PL-SDK-MIC-COLD-AFTER-MS⑤ — keepWarm(Infinity) · setTimeout 상한을 넘는 값은 시계를 거둔다(cold 0) · 대조군 keepWarm(5) 는 5 에 cold', async () => {
  const x = await pubUp()
  x.r.core.media.coldAfter = 200
  const h = await halfMic(x)
  const dev0 = nav.gum[0]!.track
  assert.equal(coldArmed(h), true, '판정 불가 — 발행 뒤 무발화 시계가 걸렸다')
  x.room.ptt.keepWarm(Infinity)
  assert.equal(coldArmed(h), false, 'PL-SDK-MIC-COLD-AFTER-MS⑤ — keepWarm(Infinity) 는 시계를 거둔다')
  await tick(260)
  assert.deepEqual([h.cold, dev0.stops], [false, 0], 'PL-SDK-MIC-COLD-AFTER-MS⑤ — 무발화 창(200)이 지나도 cold 0')
  x.room.ptt.keepWarm(3e9)
  assert.equal(coldArmed(h), false, 'PL-SDK-MIC-COLD-AFTER-MS⑤ — 상한(2³¹−1ms)을 넘는 값도 걸지 않는다(곧바로 쏘지 않는다)')
  await tick(5)
  assert.equal(h.cold, false)
  x.room.ptt.keepWarm(5)
  await when(() => h.cold)
  assert.deepEqual([h.cold, dev0.stops], [true, 1], 'PL-SDK-MIC-COLD-AFTER-MS⑤ — 대조군: keepWarm(5) 는 5 에 cold')
})

test('PL-SDK-MIC-COLD-AFTER-MS⑥ — keepWarm 값은 다시 부를 때까지 남는다: 말하고 놓아도 · 남의 말이 끝나도 그 값으로 센다 · keepWarm(0) 이면 클라이언트 값으로 돌아간다', async () => {
  const x = await pubUp({ pttTailMs: 0 })
  x.r.core.media.coldAfter = 10
  const h = await halfMic(x)
  const f = x.room.core.floor
  x.room.ptt.keepWarm(Infinity)
  grant(x); await tick(5)
  await talkEnd(x)
  await tick(40)
  assert.equal(h.cold, false, 'PL-SDK-MIC-COLD-AFTER-MS⑥ — 말하고 놓은 뒤에도 keepWarm(Infinity) 는 cold 로 내리지 않는다')
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  await tick()
  f.receive({ t: 'IDLE', seq: 2 } as never)
  await tick(40)
  assert.equal(h.cold, false, 'PL-SDK-MIC-COLD-AFTER-MS⑥ — 남의 말이 끝난 뒤에도 keepWarm(Infinity) 는 cold 로 내리지 않는다')
  x.room.ptt.keepWarm(0)
  await when(() => h.cold)
  assert.equal(h.cold, true, 'PL-SDK-MIC-COLD-AFTER-MS⑥ — keepWarm(0) 은 클라이언트 값(10)으로 돌아간다')
})

/** 무발화 시계를 건 횟수 */
function coldStarts(h: LocalCore): () => number {
  const t = (h.device as unknown as { clock: { start(ms: number, f: () => void): void } }).clock
  const start = t.start.bind(t)
  let n = 0
  t.start = (ms, f) => { n++; start(ms, f) }
  return () => n
}

test('SDK:RULE-FLR-MIC-POWER 판정은 상태로 — micColdAfterMs 0 이어도 남이 말하는 동안 시계를 되풀이해 걸지 않는다 · 남의 말이 끝나면 곧바로 cold', async () => {
  const x = await pubUp({ micColdAfterMs: 0 })
  const f = x.room.core.floor
  f.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  const h = await halfMic(x)
  const n = coldStarts(h)
  injectFloor(f, { cs: 'PREQ' })
  f.receive({ t: 'DENY', cause: 3 } as never)
  assert.deepEqual([f.st.cs, f.speaking], ['NOPERM', true], '판정 불가 — 남이 말하는 동안 거절됐다')
  await tick(60)
  assert.ok(n() <= 1, `SDK:RULE-FLR-MIC-POWER — 남이 말하는 60ms 동안 시계를 건 횟수 ${n()}(사건 하나에 하나)`)
  assert.equal(h.cold, false, 'SDK:RULE-FLR-MIC-POWER — 화자가 있는 동안 cold 0')
  f.receive({ t: 'IDLE', seq: 2 } as never)
  await tick(10)
  assert.equal(h.cold, true, 'PL-SDK-MIC-COLD-AFTER-MS — 0 = 남의 말이 끝나면 곧바로 cold')
})

test('SDK:RULE-FLR-MIC-POWER — 화자가 있던 서버를 떠나 화자 없는 서버로 옮긴 반이중 마이크도 무발화 창이 지나면 cold', async () => {
  const x = await pubUp()
  // 옮기는 도중에 시계가 끝날 만큼 짧게
  x.r.core.media.coldAfter = 1
  const h = await halfMic(x)
  await enter(x.r, 'r3', { sc: SB })
  wire(x.r, SB, x.log)
  x.room.core.floor.receive({ t: 'TAKEN', ack: true, speaker: 'u9', seq: 1 } as never)
  const sw = x.r.c.setSpeakingRoom('r3')
  await affAnswer(x, { sub_rooms: ['r1'], pub_room: null, cause: 'user' })
  answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(); await tick()
  await affAnswer(x, { sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' })
  await sw
  await drain(x.r, SB)
  answerAdd(x, 't-half-b'); await tick(); await tick()
  assert.deepEqual([h.server, h.state], ['sfu-b', 'registered'], '판정 불가 — 반이중 마이크가 새 서버에 섰다')
  await when(() => h.cold)
  assert.equal(h.cold, true, 'SDK:RULE-FLR-MIC-POWER — 새 서버에는 화자가 없다 · 옛 서버의 화자가 시계를 멈춘 채 두지 않는다')
})

test('SD-KNOB-LOCAL-TRACK-STOP — 순서: replaceTrack(null) → remove → Source.stop · 트랜시버 잔존(방향 그대로 — inactive 로 돌리지 않는다)', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const ws = x.r.ws
  const send = ws.send.bind(ws)
  ws.send = (b: Uint8Array) => {
    const f = decodeFrame(b)
    if (f.op === Op.PUBLISH_TRACKS && (f.body as { action?: string }).action === 'remove') x.log.push('remove')
    send(b)
  }
  const dev0 = nav.gum[0]!.track
  const stop = dev0.stop.bind(dev0)
  dev0.stop = () => { x.log.push('Source.stop'); stop() }
  x.log.length = 0
  const s = t.stop(); await tick()
  answerLast(x, Op.PUBLISH_TRACKS); await s
  const at = (k: string): number => x.log.indexOf(k)
  assert.ok(at('replaceTrack(null)') >= 0 && at('replaceTrack(null)') < at('remove') && at('remove') < at('Source.stop'), `SD-KNOB-LOCAL-TRACK-STOP — 게이트 닫기 → remove → Source.stop: ${x.log.join(' · ')}`)
  assert.deepEqual([x.log.includes('inactive'), x.peer.slots[0]!.transceiver.direction], [false, 'sendonly'], 'SD-KNOB-LOCAL-TRACK-STOP — 트랜시버 잔존 · 방향 그대로(SDK:RULE-MOD-TEARDOWN · 연:RULE-PUB-OFF)')
})

test('SD-KNOB-REPLACE-SOURCE — replaceSource(track) 은 replaceTrack · owner external · null 이면 자기 장치 트랙 · owner sdk · SSRC(트랜시버) · 발행 · 발언권 불변 · 게이트가 닫혀 있으면 보관만', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const s = x.peer.slots[0]!.transceiver.sender
  const pubs = pubReqs(x).length
  const nego = x.peer.assembled
  const proc = ft('audio', 'proc')
  await t.replaceSource(proc)
  assert.deepEqual([s.replaced.at(-1), t.owner, t.mediaStreamTrack], [proc.id, 'external', proc], 'SD-KNOB-REPLACE-SOURCE — replaceTrack(처리기) · owner external')
  await t.replaceSource(null)
  assert.deepEqual([s.replaced.at(-1), t.owner], [nav.gum[0]!.track.id, 'sdk'], 'SD-KNOB-REPLACE-SOURCE — null 은 보관한 자기 장치 트랙으로 · owner sdk')
  assert.deepEqual([pubReqs(x).length, x.peer.assembled, x.peer.slots.length, t.state], [pubs, nego, 1, 'sending'], 'SD-KNOB-REPLACE-SOURCE — 재발행 0 · 재협상 0 · 같은 트랜시버(SSRC)')
  const h = await halfMic(x)
  const hs = x.peer.slots[1]!.transceiver.sender
  const phase = x.room.ptt.state.phase
  const handle = x.r.c.media.tracks.find((y) => y.duplex === 'half')!
  const tone = ft('audio', 'tone')
  await handle.replaceSource(tone)
  assert.deepEqual([hs.replaced, x.room.ptt.state.phase], [[], phase], 'SD-KNOB-REPLACE-SOURCE — 반이중 게이트가 닫혀 있으면 sender 에 얹지 않고 보관만 · 발언권 그대로')
  grant(x)
  assert.deepEqual(hs.replaced, [tone.id], '허가 때 보관한 소스가 처음 얹힌다')
  assert.equal(h.owner, 'external')
})

test('SD-KNOB-SET-MUTED — setMuted 의 손잡이는 track.enabled 만 · sender 는 그대로(replaceTrack · setParameters 0)', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const s = x.peer.slots[0]!.transceiver.sender
  const before = { replaced: s.replaced.length, params: s.params.length, track: s.track }
  const m = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET); await m
  assert.deepEqual([t.mediaStreamTrack.enabled, s.replaced.length, s.params.length, s.track], [false, before.replaced, before.params, before.track], 'SD-KNOB-SET-MUTED — enabled=false 만 · sender 유지')
  assert.deepEqual(x.r.ws.last(Op.TRACK_SET).body, { room_id: 'r1', join_id: 'j-r1', track_id: 't-mic', muted: true })
})

// ══ 재발 시험 — 이번에 고친 결함 ══════════════════════════════════════════════════════════════════

test('재발 — 1pc SSRC 충돌 3008 은 그 트랜시버를 inactive 로 두고 새 트랜시버로 한 번 다시 발행한다 · 두 번째 3008 은 negotiation 으로 앱에(SDK §8 LocalTrack.state)', async () => {
  const x = await pubUp()
  const p = x.r.c.media.enableMicrophone()
  await tick(); await drain(x.r)
  answerLast(x, Op.PUBLISH_TRACKS, { code: 3008, name: 'SSRC_COLLISION', permanent: false }, false)
  await tick(); await drain(x.r)
  assert.deepEqual([x.peer.deactivated.length, x.peer.slots.length, x.peer.slots[1]?.fresh], [1, 2, true], 'CP-CODE-SSRC-COLLISION② — 충돌한 트랜시버는 inactive · 새 트랜시버(재활용 아님 — 같은 SSRC 를 다시 내지 않는다)')
  assert.equal(pubReqs(x, 'add').length, 2, 'CP-CODE-SSRC-COLLISION② — 새 트랜시버로 재발행 1(한 번 다시 발행)')
  answerAdd(x, 't-mic'); await tick(); await tick()
  assert.equal((await p).state, 'sending', 'CP-CODE-SSRC-COLLISION② — 재발행은 성공한다')
  const q = x.r.c.media.enableCamera().catch((e: unknown) => e)
  await tick(); await drain(x.r)
  answerLast(x, Op.PUBLISH_TRACKS, { code: 3008, name: 'SSRC_COLLISION', permanent: false }, false)
  await tick(); await drain(x.r)
  answerLast(x, Op.PUBLISH_TRACKS, { code: 3008, name: 'SSRC_COLLISION', permanent: false }, false)
  await tick()
  const e = await q
  assert.ok(e instanceof OxLensError && e.category === 'negotiation', '두 번째 3008 은 negotiation 으로 reject')
})

test('재발 — 발행 거절 2006 은 막힌 비트(details.denied)를 auth 로 그대로 올리고 room.permission 을 맞춘다 · 재시도 0(SDK:RULE-PUB-DENIED)', async () => {
  const x = await pubUp()
  const perms: unknown[] = []
  x.room.on('permission', (c) => perms.push(c))
  const p = x.r.c.media.enableCamera().catch((e: unknown) => e)
  await tick(); await drain(x.r)
  answerLast(x, Op.PUBLISH_TRACKS, { code: 2006, name: 'NOT_AUTHORIZED', permanent: false, details: { denied: ['publish_video'] } }, false)
  await tick(); await tick(20)
  const e = await p
  assert.ok(e instanceof OxLensError && e.category === 'auth' && JSON.stringify(e.details?.['denied']) === '["publish_video"]', 'auth · details.denied 그대로')
  assert.deepEqual([x.room.permission.publishVideo, x.room.permission.publishAudio], [false, true], 'room.permission 을 막힌 비트로')
  assert.equal((perms[0] as { mine: boolean }).mine, true, 'permission{mine:true}')
  assert.equal(pubReqs(x, 'add').length, 1, '재시도 0')
})

// ══ 서버를 건너는 발언 방 전환 — 발행 트랙이 따라간다(연:RULE-AFF-SWITCH-TRACKS · 위 입구 moveOut · moveIn) ═══════════

/** 서버 A 의 r1(발언 방 · 전이중 마이크 발행) + 서버 B 의 r3(듣기 · half=true 면 반이중 마이크) */
async function xsfu(half = true): Promise<X & { peerB: PubPeer; mic: Awaited<ReturnType<typeof mic>> }> {
  const x = await pubUp()
  const m = await mic(x)
  await enter(x.r, 'r3', { sc: SB })
  const peerB = wire(x.r, SB, x.log)
  if (!half) return { ...x, peerB, mic: m }
  // 다른 서버(sfu-b)에 반이중을 세운다 — ptt.enable 은 발언 방(r1)에 올리므로(반이중은 사용자당 하나 · 20261124) 발행 단 입구로 직접.
  // ★발언 방(r1)과 다른 서버의 반이중은 새 규칙에서 통로가 빈 동안 생기지 않는 상태다(AH10) — here 가 거짓인 트랙이 필요한 입구 시험에만 쓴다
  const h = x.r.core.media.ensureHalfMic('r3')
  await tick(); await drain(x.r, SB); answerAdd(x, 't-halfB'); await tick(); await tick()
  await h
  return { ...x, peerB, mic: m }
}
async function affAnswer(x: X, body: unknown, ok = true): Promise<void> { await tick(); x.r.ws.answer(x.r.ws.last(Op.AFFILIATION), body, ok); await tick(); await tick() }

test('SD-ENTRY-PUB-MOVE-OUT — 서버를 건너는 발언 방 전환 ①(위 이음매 pub.move_out)이 트랙마다 ENTRY.moveOut 하나 · here 참인 트랙만 remove 하나 · SDK 사건으로 넣는 곳 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.moveOut, ['AFF:pub.move_out'], 'SD-ENTRY-PUB-MOVE-OUT② — 위가 정한 부르는 곳 하나(AFF) · SDK 사건으로 넣는 곳 0')
    const x = await xsfu()
    spy.reset()
    const removes = pubReqs(x, 'remove').length
    const sw = x.r.c.setSpeakingRoom('r3').catch(() => undefined)
    await tick()
    assert.deepEqual(x.r.ws.last(Op.AFFILIATION).body, { pub_deselect: 'r1', pub_deselect_join_id: 'j-r1' }, '옛 서버 해제 요청')
    assert.equal(spy.n('moveOut'), 2, 'SD-ENTRY-PUB-MOVE-OUT① — 내 트랙마다 ENTRY.moveOut 하나')
    const byHere = spy.calls['moveOut']!.map((a) => a[0]).sort()
    assert.deepEqual(byHere, [false, true], 'SD-ENTRY-PUB-MOVE-OUT① — 읽는 값 here = 트랙의 서버가 고른 방(r3)의 서버가 아니다(옛 서버 r1 의 트랙만 참)')
    // 시그널링 창 1 — remove 는 해제 응답 뒤에 나간다(본문은 이미 정해졌다)
    await affAnswer(x, { sub_rooms: ['r1'], pub_room: null, cause: 'user' })
    const sent = pubReqs(x, 'remove').slice(removes)
    assert.deepEqual(sent.map((b) => [b.room_id, b.track_ids]), [['r1', ['t-mic']]], 'SD-ENTRY-PUB-MOVE-OUT① — here 참인 트랙만 PUBLISH_TRACKS{remove} 하나(옛 서버 · 옛 방) · 거짓이면 보낼 것 0')
    assert.equal(planOf(spy, 'moveOut', spy.calls['moveOut']!.findIndex((a) => a[0] === true)).label, 'PUB.C.SENDING.move_out', '결합 코드 ENTRY 를 지난다')
    assert.equal(x.mic.state, 'acquired', '내린 트랙은 다시 켤 때까지 acquired')
    answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(); await tick()
    await affAnswer(x, { sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' })
    await sw
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-MOVE-IN — 발행 방이 섰다(위 이음매 pub.move_in)가 트랙마다 ENTRY.moveIn 하나 · 넣기 전에 server 를 그 발행 방의 서버로 · 내린 트랙만 그 서버에서 다시 켠다 · 옮기던 트랙이 아니면 보낼 것 0', async () => {
  const spy = spyOn()
  try {
    assert.deepEqual(PUB.REACTS.moveIn, ['AFF:pub.move_in'], 'SD-ENTRY-PUB-MOVE-IN — 위가 정한 부르는 곳 하나(AFF)')
    const x = await xsfu()
    const failed: unknown[] = []
    x.mic.on('publishFailed', (e) => failed.push(e))
    const sw = x.r.c.setSpeakingRoom('r3')
    await affAnswer(x, { sub_rooms: ['r1'], pub_room: null, cause: 'user' })
    answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(); await tick()
    spy.reset()
    const adds = pubReqs(x, 'add').length
    const builtB = x.peerB.assembled
    await affAnswer(x, { sub_rooms: ['r3'], pub_room: 'r3', cause: 'user' })
    await sw
    assert.equal(spy.n('moveIn'), 2, 'SD-ENTRY-PUB-MOVE-IN — 내 트랙마다 ENTRY.moveIn 하나')
    const labels = spy.steps['moveIn']!.map((st) => st!.label).sort()
    assert.deepEqual(labels, ['PUB.C.any.move_in', 'PUB.C.any.move_in_other'], 'SD-ENTRY-PUB-MOVE-IN②③ — 내린 트랙만 다시 켠다 · 옮기던 트랙이 아니면 그대로')
    assert.deepEqual([x.mic.server, x.mic.state], ['sfu-b', 'staged'], 'SD-ENTRY-PUB-MOVE-IN① — 넣기 전에 LocalTrack.server 를 새 발행 방의 서버로 · staged')
    assert.equal(x.peerB.assembled, builtB + 1, 'SD-ENTRY-PUB-MOVE-IN② — 새 서버에서 협상 하나')
    await drain(x.r, SB)
    const sent = pubReqs(x, 'add').slice(adds)
    assert.deepEqual(sent.map((b) => b.room_id), ['r3'], 'SD-ENTRY-PUB-MOVE-IN② — PUBLISH_TRACKS{add} 하나(새 방) · 옮기던 트랙이 아닌 것은 보낼 것 0')
    answerAdd(x, 't-mic-b'); await tick(); await tick()
    assert.deepEqual([x.mic.state, x.mic.server, failed.length], ['sending', 'sfu-b', 0], 'SD-ENTRY-PUB-MOVE-IN② — 새 서버에서 sending · 실패(3007 등) 0')
    assert.deepEqual([pubReqs(x, 'remove').at(-1)!.room_id, pubReqs(x, 'add').at(-1)!.room_id], ['r1', 'r3'], 'C-proc-RULE-AFF-CHANGE-PROC④ · SD-API-CLIENT-SET-SPEAKING-ROOM③ — 서버를 건너면 옛 서버 트랙 remove(moveOut) → 새 발행 방이 서면 그 서버에 add(moveIn · 3007 0)')
  } finally { spy.restore() }
})

// ══ duplex 전환 — 위 입구 setDuplex · setDuplexRes · 효과 app.duplex · app.duplex_failed ═══════════════════

test('SD-ENTRY-PUB-SET-DUPLEX — LocalTrack.setDuplex() 가 ENTRY.setDuplex 하나 · TRACK_SET{duplex} 하나 · 응답 전 브라우저 손잡이 0', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const s = x.peer.slots[0]!.transceiver.sender
    const replaced = s.replaced.length
    spy.reset()
    const d = t.setDuplex('half'); await tick()
    assert.deepEqual([spy.n('setDuplex'), spy.calls['setDuplex']![0]], [1, ['half']], 'SD-ENTRY-PUB-SET-DUPLEX① — 입구 setDuplex 하나 · 바라는 duplex')
    assert.equal(planOf(spy, 'setDuplex').label, 'PUB.C.any.set_duplex', '결합 코드 ENTRY 를 지난다')
    assert.deepEqual(x.r.ws.requests(Op.TRACK_SET).map((f) => f.body), [{ room_id: 'r1', join_id: 'j-r1', track_id: 't-mic', duplex: 'half' }], 'SD-ENTRY-PUB-SET-DUPLEX① — TRACK_SET{duplex} 하나(기준 방 = 발언 방)')
    assert.deepEqual([t.state, t.core.gateOpen, s.replaced.length, t.core.duplex], ['sending', true, replaced, 'full'], 'SD-ENTRY-PUB-SET-DUPLEX② — 응답 전 브라우저 손잡이 0(게이트 · 반이중 여부 그대로)')
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'half' }); await d
  } finally { spy.restore() }
})

test('SD-ENTRY-PUB-SET-DUPLEX-RES — TRACK_SET 응답마다 ENTRY.setDuplexRes 하나 · sending 의 반이중 응답 → 게이트 닫힘 · registered · 발언권에 반이중 발행 · 반이중 registered 의 전이중 응답 → 게이트 열림 · sending · 끝난 발행의 응답은 반이중 여부 변화 0', async () => {
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const s = x.peer.slots[0]!.transceiver.sender
    spy.reset()
    const d1 = t.setDuplex('half'); await tick()
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'half' }); await d1
    assert.deepEqual([spy.n('setDuplexRes'), spy.calls['setDuplexRes']![0]], [1, [{ duplex: 'half', noop: false, part: 'res' }]], 'SD-ENTRY-PUB-SET-DUPLEX-RES① — 응답 하나에 입구 하나')
    assert.equal(planOf(spy, 'setDuplexRes').label, 'PUB.C.SENDING.set_half', '결합 코드 ENTRY 를 지난다')
    assert.deepEqual([t.state, t.core.gateOpen, s.replaced.at(-1)], ['registered', false, null], 'SD-ENTRY-PUB-SET-DUPLEX-RES② — 게이트 닫힘 · registered')
    const d2 = t.setDuplex('full'); await tick()
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'full' }); await d2; await tick()
    assert.equal(planOf(spy, 'setDuplexRes').label, 'PUB.C.REGISTERED.set_full')
    assert.deepEqual([t.state, t.core.gateOpen, t.core.duplex], ['sending', true, 'full'], 'SD-ENTRY-PUB-SET-DUPLEX-RES③ — 게이트 열림 · sending')
    // 그 사이 발행이 끝났다(권한 회수) — 옛 발행의 응답은 반이중 여부를 바꾸지 않는다
    const d3 = t.setDuplex('half').catch((e: unknown) => e); await tick()
    await note(x.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [{ type: 'individual', room_id: 'r1', track_id: 't-mic', kind: 'audio', user_id: 'u1' }], version: vers(2) })
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'half' })
    const e = await d3
    assert.equal(planOf(spy, 'setDuplexRes').label, 'PUB.C.any.set_res_gone')
    assert.deepEqual([t.core.st.half, e instanceof OxLensError && e.category], [false, 'closed'], 'SD-ENTRY-PUB-SET-DUPLEX-RES④ — 반이중 여부 변화 0 · 기다리던 setDuplex() 는 closed')
  } finally { spy.restore() }
})

test('SD-EFFECT-PUB-APP-DUPLEX — 위 효과 app.duplex(응답 · noop 포함)는 기다리던 setDuplex() resolve · 게이트 · enabled · 발언권 · 프로필은 응답 뒤에만 · 결합 plan() 이 낸다', async () => {
  assert.equal(PBn.effect('app.duplex').event, 'duplexApplied', 'SD-EFFECT-PUB-APP-DUPLEX — 효과 표: app.duplex → duplexApplied')
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const m = t.setMuted(true); await tick(); answerLast(x, Op.TRACK_SET, { ssrc: 1000, muted: true }); await m
    const dev = t.mediaStreamTrack as unknown as FT
    let done = false
    const d = t.setDuplex('half').then(() => { done = true })
    await tick()
    assert.deepEqual([done, dev.enabled, t.core.gateOpen], [false, false, true], 'SD-EFFECT-PUB-APP-DUPLEX② — 응답 전에는 enabled · 게이트 그대로')
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'half' }); await d
    assert.deepEqual(planOf(spy, 'setDuplexRes').events, ['duplexApplied'], 'SD-EFFECT-PUB-APP-DUPLEX — 결합 plan() 이 낸다')
    assert.deepEqual([done, dev.enabled, t.muted, t.core.gateOpen, t.core.profile], [true, true, true, false, 'ptt'], 'SD-EFFECT-PUB-APP-DUPLEX①② — resolve · 반이중이라 음소거를 적용하지 않는다(값은 그대로) · 게이트 닫힘 · 프로필 ptt(응답 뒤)')
    // noop — 서버가 이미 그 상태라고 해도 그 값이 클라와 다르면 그 값으로 맞춘다(다시 보낸 전환의 응답 — 연:RULE-TRN-IDEMPOTENT) · 어느 쪽이든 app.duplex 로 resolve
    const n = t.setDuplex('full'); await tick()
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'full', noop: true }); await n
    assert.deepEqual([planOf(spy, 'setDuplexRes').label, planOf(spy, 'setDuplexRes').events], ['PUB.C.REGISTERED.set_full', ['duplexApplied']], 'SD-EFFECT-PUB-APP-DUPLEX① — 값이 다른 noop 도 app.duplex 로 resolve')
    // 전이중으로 돌아왔다 — 남아 있던 음소거를 다시 적용하고 알린다(SDK:RULE-PUB-DUPLEX-SWITCH)
    assert.deepEqual([t.muted, dev.enabled, (x.r.ws.last(Op.TRACK_SET).body as { muted?: boolean }).muted], [true, false, true], 'SD-EFFECT-PUB-APP-DUPLEX② — 전이중이면 enabled 판정이 음소거를 본다')
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, muted: true }); await tick()
    const same = t.setDuplex('half'); await tick()
    answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'full', noop: true }); await same
    assert.deepEqual([planOf(spy, 'setDuplexRes').label, planOf(spy, 'setDuplexRes').events], ['PUB.C.any.set_noop', ['duplexApplied']], 'SD-EFFECT-PUB-APP-DUPLEX① — 값이 지금과 같은 noop(서버가 이미 full)은 set_noop 으로 resolve')
  } finally { spy.restore() }
})

test('SD-EFFECT-PUB-APP-DUPLEX-FAILED — 위 효과 app.duplex_failed(거절 · 그 사이 발행이 끝남)는 기다리던 setDuplex() reject(응답 코드의 분류 · 끝났으면 closed) · 게이트 · 반이중 여부 변화 0 · 결합 plan() 이 낸다', async () => {
  assert.equal(PBn.effect('app.duplex_failed').event, 'duplexFailed', 'SD-EFFECT-PUB-APP-DUPLEX-FAILED — 효과 표: app.duplex_failed → duplexFailed')
  const spy = spyOn()
  try {
    const x = await pubUp()
    const t = await mic(x)
    const d = t.setDuplex('half').catch((e: unknown) => e); await tick()
    answerLast(x, Op.TRACK_SET, FAIL(3009, 'TRACK_OP_UNSUPPORTED'), false)
    const e = await d
    assert.deepEqual(planOf(spy, 'setDuplexRes').events, ['duplexFailed'], 'SD-EFFECT-PUB-APP-DUPLEX-FAILED — 결합 plan() 이 낸다(PUB.C.any.set_fail)')
    assert.deepEqual([e instanceof OxLensError && e.code, e instanceof OxLensError && e.category], [3009, 'state'], 'SD-EFFECT-PUB-APP-DUPLEX-FAILED① — 응답 코드의 분류로 reject')
    assert.deepEqual([t.state, t.core.gateOpen, t.core.duplex], ['sending', true, 'full'], 'SD-EFFECT-PUB-APP-DUPLEX-FAILED② — 게이트 · 반이중 여부 변화 0')
  } finally { spy.restore() }
})

test('SD-API-CLIENT-SET-SPEAKING-ROOM④ — 새 서버가 거절하면 옛 방으로 되돌린다(연:AFF.C.PUB.switch_back) · 트랙은 옛 서버에 다시 add', async () => {
  const x = await xsfu(false)   // 트랙은 발언 방(r1)의 서버에만 — 되돌린 뒤 발행 방 서버 밖의 트랙은 새 move_out 이 데려온다(AFF.C.NOPUB.res_pub · 20261124)
  const sw = x.r.c.setSpeakingRoom('r3').catch((e: unknown) => e)
  await affAnswer(x, { sub_rooms: ['r1'], pub_room: null, cause: 'user' })
  answerLast(x, Op.PUBLISH_TRACKS, { action: 'remove' }); await tick(); await tick()
  await affAnswer(x, FAIL(2006, 'NOT_AUTHORIZED', { denied: ['publish_audio'] }), false)
  const e = await sw
  assert.ok(e instanceof OxLensError && e.code === 2006, 'SD-API-CLIENT-SET-SPEAKING-ROOM④ — setSpeakingRoom() 은 그 실패로 reject')
  assert.deepEqual(x.r.ws.last(Op.AFFILIATION).body, { pub_select: 'r1', pub_select_join_id: 'j-r1' }, 'SD-API-CLIENT-SET-SPEAKING-ROOM④ — 옛 방 pub_select(되돌림)')
  const adds = pubReqs(x, 'add').length
  await affAnswer(x, { sub_rooms: ['r1'], pub_room: 'r1', cause: 'user' })
  await drain(x.r, SA)
  assert.deepEqual([x.r.c.speakingRoom?.id, x.mic.server, pubReqs(x, 'add').slice(adds).map((b) => b.room_id)], ['r1', 'sfu-a', ['r1']], 'SD-API-CLIENT-SET-SPEAKING-ROOM④ — 발언 방은 옛 방 · 트랙은 옛 서버에 다시 add')
  answerAdd(x, 't-mic-back'); await tick(); await tick()
  assert.equal(x.mic.state, 'sending')
})

// ══ 요청 수명 — 방 상태 요청의 join_id · 버림 표 행마다(연:RULE-ROOM-JOIN-ID · 연:RULE-TRN-REQ-ABANDON · 검증 세션 S2 · S3) ══

/** 기한을 짧게 — 시계 한 바퀴(1초) 안에 만료를 본다 */
function shortReq(x: X): void { (x.r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs = 30 }
async function waitFor(f: () => boolean, ms = 4000): Promise<void> { for (let i = 0; i < ms / 10 && !f(); i++) await tick(10) }
const pubLabels = (x: X): string[] => x.r.trace.filter((t) => t.layer === 'PUB').map((t) => t.label)
const jidOf = (b: unknown): string | undefined => (b as { join_id?: string }).join_id

/** 기한 초과로 끊긴 소켓을 같은 세션으로 다시 잇는다 — 다시 보낸 요청이 새 소켓으로 간다 */
async function resumeSame(x: X, pubs: unknown[] = []): Promise<FakeWS> {
  const old = x.r.ws
  await waitFor(() => FakeWS.made.at(-1) !== old)
  const ws = FakeWS.made.at(-1)!
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
  ws.reply(Op.RESUME, { snapshot: { r1: { participants: [mem('u1')], me: mem('u1'), tracks: [], version: vers(1) } }, publications: pubs, mline_tables: [] })
  await tick(); await tick()
  x.r.ws = ws
  return ws
}

test('연:RULE-ROOM-JOIN-ID — 발행 add · remove · READY · SUBSCRIBE_LAYER 도 그 방 입장의 join_id 를 싣는다', async () => {
  const x = await pubUp()
  const t = await mic(x)
  assert.equal(jidOf(pubReqs(x, 'add').at(-1)), 'j-r1', 'PUBLISH_TRACKS add')
  assert.equal(jidOf(x.r.ws.last(Op.READY).body), 'j-r1', 'READY')
  x.room.core.trk.sub.setLayer('t-x', { spatial: 0 }).catch(() => undefined); await tick()
  assert.equal(jidOf(x.r.ws.last(Op.SUBSCRIBE_LAYER).body), 'j-r1', 'SUBSCRIBE_LAYER')
  answerLast(x, Op.SUBSCRIBE_LAYER); await tick()
  void t.stop(); await tick(); await tick()
  assert.equal(jidOf(pubReqs(x, 'remove').at(-1)), 'j-r1', 'PUBLISH_TRACKS remove')
})

test('SD-ENTRY-PUB-REQ-EXPIRED · 연:RULE-TRN-REQ-ABANDON 발행 add — 기한을 넘기면 발행 전으로 · enable* 는 closed(REQ_EXPIRED) · PUB.C.STAGED.expired', async () => {
  const x = await pubUp()
  shortReq(x)
  let err: unknown = null
  x.r.c.media.enableMicrophone().catch((e: unknown) => { err = e })
  await tick(); await drain(x.r)
  assert.equal(pubReqs(x, 'add').length, 1)
  await waitFor(() => err !== null)
  assert.ok(err instanceof OxLensError && err.category === 'closed' && err.name === 'REQ_EXPIRED', String(err))
  assert.ok(pubLabels(x).includes('PUB.C.STAGED.expired'))
  assert.equal(pubLabels(x).filter((l) => l.endsWith('.expired')).length, 1, 'SD-ENTRY-PUB-REQ-EXPIRED① — 기한 넘긴 발행에 입구 reqExpired 1(결합 코드를 지난 걸음 하나)')
  assert.ok(err instanceof OxLensError && err.name === 'REQ_EXPIRED' && pubReqs(x, 'remove').length === 0, 'SD-ENTRY-PUB-REQ-EXPIRED② — 앱에 발행 실패 · 철회 요청 0')
  assert.deepEqual(x.r.trace.filter((s) => s.label === 'PUB.C.STAGED.expired').map((s) => [s.from, s.to]), [['STAGED', 'IDLE']], 'SD-ENTRY-PUB-REQ-EXPIRED② — 발행 대기(STAGED)였던 트랙은 발행 전(IDLE)으로')
  await resumeSame(x)
  const again = x.r.c.media.enableMicrophone().catch(() => undefined)
  await tick(); await drain(x.r)
  assert.equal(pubReqs(x, 'add').length, 1, 'SD-ENTRY-PUB-REQ-EXPIRED② — 발행 전으로 돌아가 다시 켜면 새 add 1(새 소켓 기준)')
  void again
})

test('연:RULE-TRN-REQ-ABANDON TRACK_SET 전환 — 기한을 넘기면 확정된 값 그대로 · setDuplex() 는 closed(REQ_EXPIRED) · PUB.C.any.expired_set', async () => {
  const x = await pubUp()
  const t = await mic(x)
  shortReq(x)
  let err: unknown = null
  t.setDuplex('half').catch((e: unknown) => { err = e })
  await waitFor(() => err !== null)
  assert.ok(err instanceof OxLensError && err.name === 'REQ_EXPIRED', String(err))
  assert.equal(t.duplex, 'full', '확정된 값 그대로')
  assert.ok(pubLabels(x).includes('PUB.C.any.expired_set'))
  assert.deepEqual([pubLabels(x).filter((l) => l.endsWith('expired_set')).length, t.duplex, err instanceof OxLensError], [1, 'full', true], 'SD-ENTRY-PUB-REQ-EXPIRED①③ — 기한 넘긴 전환에 입구 1 · 확정값(full) 그대로 · 앱에 전환 실패')
})

test('연:RULE-TRN-REQ-ABANDON remove — 기한을 넘기면 다시 보낸다(멱등) · 본문은 그때의 지목 방 · join_id', async () => {
  const x = await pubUp()
  const t = await mic(x)
  shortReq(x)
  void t.stop(); await tick(); await tick()
  const first = x.r.ws.requests(Op.PUBLISH_TRACKS).at(-1)!
  const ws = await resumeSame(x)
  await waitFor(() => pubReqs(x, 'remove').length > 0)
  const again = ws.requests(Op.PUBLISH_TRACKS).at(-1)!
  assert.deepEqual([(again.body as { action: string }).action, jidOf(again.body), again.pid > first.pid], ['remove', 'j-r1', true], '버린 뒤 새 요청(새 pid)으로 다시 보낸 remove')
})

test('연:RULE-TRN-REQ-ABANDON SUBSCRIBE_LAYER · SDK:RULE-API-SET-FAIL — 기한을 넘기면 setLayer 는 실패로 끝나고 앱이 정한 값은 부르기 전으로 · 그 값을 스스로 다시 보내지 않는다', async () => {
  const x = await pubUp()
  shortReq(x)
  const sub = x.room.core.trk.sub
  let out: string | null = null
  sub.setLayer('t-x', { priority: 11 }).then(() => { out = 'ok' }, (e: { name: string }) => { out = e.name })
  await tick()
  const ws = await resumeSame(x)
  await tick(5)
  assert.deepEqual([out, ws.requests(Op.SUBSCRIBE_LAYER).length], ['REQ_EXPIRED', 0], '앱에 실패를 알리고 다시 보내지 않는다')
  sub.follow(['t-x'], 'test'); await tick()
  assert.deepEqual((ws.last(Op.SUBSCRIBE_LAYER).body as { targets: unknown[] }).targets, [{ track_id: 't-x', priority: 128 }], '서버가 적용했을 수 있으니 다음에 이전 값을 낸다')
})

test('연:RULE-TRN-REQ-ABANDON READY — 기한을 넘기면 다시 보낸다(멱등)', async () => {
  const x = await pubUp()
  FakeWS.auto.delete(Op.READY)
  try {
    shortReq(x)
    const sends: string[] = []
    const sub = x.room.core.trk.sub as unknown as { sendReady: () => void }
    const orig = sub.sendReady.bind(sub)
    sub.sendReady = () => { sends.push('ready'); orig() }
    sub.sendReady()
    await waitFor(() => sends.length > 1)
    assert.ok(sends.length > 1, '만료가 READY 를 다시 낸다')
  } finally { FakeWS.auto.set(Op.READY, {}) }
})

test('연:RULE-TRN-REQ-ABANDON AFFILIATION — 기한을 넘기면 응답 실패와 같이 · setSpeakingRoom() 은 closed(REQ_EXPIRED)', async () => {
  const x = await pubUp()
  shortReq(x)
  let err: unknown = null
  x.r.c.setSpeakingRoom(null).catch((e: unknown) => { err = e })
  await waitFor(() => err !== null)
  assert.ok(err instanceof OxLensError && err.name === 'REQ_EXPIRED', String(err))
})


test('SD-API-LOCAL-TRACK-GET-STATS · SD-KNOB-GET-STATS(송신) — LocalTrack.getStats 는 그 트랙 sender.getStats 의 report(다른 트랙 0)', async () => {
  const x = await pubUp()
  const m = await mic(x)
  const cp = x.r.c.media.enableCamera({ simulcast: true })
  await settlePublish(x, 't-cam')
  const c = await cp
  const sa = x.peer.slots[0]!.transceiver.sender as unknown as { getStats: () => Promise<RTCStatsReport> }
  const sb = x.peer.slots[1]!.transceiver.sender as unknown as { getStats: () => Promise<RTCStatsReport> }
  sa.getStats = async () => new Map([['a', { id: 'a', mark: 'mic' }]]) as unknown as RTCStatsReport
  sb.getStats = async () => new Map([['b', { id: 'b', mark: 'cam' }]]) as unknown as RTCStatsReport
  const marks = async (t: { getStats(): Promise<RTCStatsReport> }): Promise<string[]> => [...(await t.getStats()).values()].map((v) => (v as { mark: string }).mark)
  assert.deepEqual([await marks(m), await marks(c)], [['mic'], ['cam']], 'SD-API-LOCAL-TRACK-GET-STATS · SD-KNOB-GET-STATS — 송신 = 그 트랙 sender.getStats · 트랙 단위 report(다른 트랙 줄 0)')
})

// ══ half → full 의 발언권 행(SDK:RULE-PUB-DUPLEX-SWITCH) — 서버는 통지 없이 거둔다(연:FLR.S.ws.half_away) · SDK 가 스스로 내린다(202612/20261224c) ══

/** 말할 준비 — 반이중 마이크 + 반이중 카메라 · DC 로 나간 RELEASE 수 */
async function radioVideo(): Promise<{ x: X; micCore: LocalCore; cam: LocalTrack; releases(): number; toFull(id: 't-hcam' | 't-half'): Promise<void>; rx(m: Record<string, unknown>): void }> {
  const x = await pubUp({ pttTailMs: 200 })
  const micCore = await halfMic(x)
  const q = x.room.ptt.enableVideo({ track: ft('video', 'radio-cam') })
  await settlePublish(x, 't-hcam')
  const cam = await q
  const sent = pressPath(x)
  const rel = Buffer.from(Mbcp.release('r1'))
  return {
    x, micCore, cam,
    releases: () => sent.filter((b) => rel.equals(Buffer.from(b))).length,
    toFull: async (id) => {
      const d = (id === 't-hcam' ? cam : micCore).setDuplex('full'); await tick()
      answerLast(x, Op.TRACK_SET, { ssrc: 1, duplex: 'full' }); await d
    },
    rx: (m) => x.room.core.floor.receive(m as never),
  }
}

test('SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행 — 말하는 중 반이중 카메라를 전이중으로 바꾸면 응답 뒤 발언권이 내려간다 · 마이크 게이트 닫힘 · 카메라는 계속 나간다 · lastEnd released · 다시 누르면 요청한다', async () => {
  const w = await radioVideo()
  const f = w.x.room.core.floor
  grant(w.x)
  assert.deepEqual([f.phase, w.micCore.gateOpen, w.cam.core.gateOpen], ['has_permission', true, true], '판정 불가 — 말하는 중이 아니다')
  const d = w.cam.setDuplex('full'); await tick()
  assert.deepEqual([f.phase, w.micCore.gateOpen, w.releases()], ['has_permission', true, 0], '응답 전에는 발언권을 건드리지 않는다')
  answerLast(w.x, Op.TRACK_SET, { ssrc: 1, duplex: 'full' }); await d; await tick(5)
  assert.deepEqual([f.phase, w.micCore.gateOpen, w.cam.core.gateOpen, w.releases()], ['pending_release', false, true, 1], '응답 뒤 — 말끝 없이 곧바로 놓기 · 마이크는 닫히고 전이중 카메라는 열려 있다')
  w.rx({ t: 'IDLE', prev: 'u1', seq: 3 })
  assert.deepEqual([f.phase, f.snapshot().lastEnd, f.snapshot().canRequest], ['no_permission', 'released', true], '반이중 마이크가 남았다 — off 가 아니라 no_permission')
  // 누른 채였던 버튼을 뗀다 — 아무 일도 없다 · 다시 누르면 새 요청
  await w.x.room.ptt.release()
  assert.deepEqual([f.phase, w.releases()], ['no_permission', 1], '늦은 뗌은 두 번째 RELEASE 를 내지 않는다')
  await w.x.room.ptt.press(); await tick(5)
  assert.equal(f.phase, 'pending_request', '다시 누르면 요청한다')
})

test('SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행 — 말하는 중 반이중 마이크 자체를 전이중으로 바꾸면 발언권은 내려가고 마이크는 계속 나간다 · 반이중 마이크가 안 남아 off', async () => {
  const w = await radioVideo()
  const f = w.x.room.core.floor
  grant(w.x)
  await w.toFull('t-half'); await tick(5)
  assert.deepEqual([f.phase, w.micCore.duplex, w.micCore.gateOpen, w.cam.core.gateOpen, w.releases()], ['pending_release', 'full', true, false, 1], '전이중 마이크의 게이트는 열린 채 · 남은 반이중 카메라는 닫힌다')
  w.rx({ t: 'ACK', of: 4 })
  assert.deepEqual([f.phase, f.snapshot().lastEnd, w.micCore.gateOpen], ['off', 'released', true])
})

test('SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행 — 응답과 발언권 통지의 앞뒤가 바뀌어도 has_permission 에 남지 않는다(IDLE 먼저 · 남의 TAKEN 먼저 · 허가가 응답 뒤에 닿음)', async () => {
  for (const early of [{ t: 'IDLE', prev: 'u1', seq: 3 }, { t: 'TAKEN', speaker: 'u2', seq: 3 }]) {
    const w = await radioVideo()
    grant(w.x)
    const d = w.cam.setDuplex('full'); await tick()
    w.rx(early)
    answerLast(w.x, Op.TRACK_SET, { ssrc: 1, duplex: 'full' }); await d; await tick(5)
    w.rx({ t: 'ACK', of: 4 })
    assert.deepEqual([w.x.room.core.floor.phase, w.micCore.gateOpen], ['no_permission', false], `${early.t} 가 응답보다 먼저`)
  }
  // 서버는 허가를 냈다가 전환으로 거뒀는데 클라는 응답을 먼저 받았다 — 늦은 허가가 말하는 중을 만들지 않는다
  for (const cs of ['PREQ', 'QUEUED']) {
    const w = await radioVideo()
    const f = w.x.room.core.floor
    injectFloor(f, { cs, sub: 'WAIT', want: true })
    await w.toFull('t-hcam'); await tick(5)
    w.rx({ t: 'GRANTED', priority: 0, duration: 30 })
    assert.deepEqual([f.phase, w.micCore.gateOpen], ['pending_release', false], `${cs} — 늦은 허가`)
    w.rx({ t: 'IDLE', prev: 'u1', seq: 4 })
    assert.equal(f.phase, 'no_permission', `${cs} — 끝`)
  }
})

test('SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행 — 줄 선 채 반이중 마이크를 전이중으로 바꾸면 대기를 철회한다 · 전환이 실패하면 발언권은 그대로 · full → half 는 남의 발언권을 건드리지 않는다', async () => {
  const w = await radioVideo()
  const f = w.x.room.core.floor
  injectFloor(f, { cs: 'QUEUED', sub: 'WAIT', want: true })
  await w.toFull('t-half'); await tick(5)
  assert.deepEqual([f.phase, w.releases()], ['pending_release', 1], '대기 철회 — 반이중 마이크 없는 사람이 줄에 남지 않는다')
  w.rx({ t: 'ACK', of: 4 })
  assert.equal(f.phase, 'off')

  const v = await radioVideo()
  grant(v.x)
  const d = v.cam.setDuplex('full').catch((e: unknown) => e); await tick()
  answerLast(v.x, Op.TRACK_SET, FAIL(3006, 'TRACK_OP_UNSUPPORTED'), false); await d
  assert.deepEqual([v.x.room.core.floor.phase, v.micCore.gateOpen, v.releases()], ['has_permission', true, 0], '실패 — 말하던 것을 잇는다')

  const u = await pubUp()
  await halfMic(u)
  const cp = u.r.c.media.enableCamera({})
  await settlePublish(u, 't-cam')
  const c = await cp
  grant(u)
  const h = c.setDuplex('half'); await tick()
  answerLast(u, Op.TRACK_SET, { ssrc: 1, duplex: 'half' }); await h
  assert.equal(u.room.core.floor.phase, 'has_permission', 'full → half 는 쥔 발언권을 그대로 둔다')
})

test('SDK:RULE-PUB-DUPLEX-SWITCH 발언권 행 — 손 뗀 뒤 말끝을 보내는 중에 전환되면 말끝을 거두고 한 번만 놓는다', async () => {
  const w = await radioVideo()
  grant(w.x)
  const r = w.x.room.ptt.release()
  await w.toFull('t-hcam'); await tick(5)
  assert.deepEqual([w.x.room.core.floor.phase, w.releases()], ['pending_release', 1])
  await r
  w.rx({ t: 'ACK', of: 4 })
  assert.deepEqual([w.x.room.core.floor.phase, w.releases()], ['no_permission', 1], 'RELEASE 하나')
})

test('CP-CODE-FLOOR-ENGAGED · SDK:RULE-PUB-DUPLEX-SWITCH 발언 중 행 — 말하는 중 · 줄 선 중의 setDuplex(full) 은 서버의 거절 그대로 reject 하고 게이트 · 발언 단계 · 놓기가 그대로다 · 스스로 다시 보내지 않는다 · 놓은 뒤 다시 하면 된다', async () => {
  for (const id of ['t-hcam', 't-half'] as const) for (const cs of ['PERM', 'QUEUED']) {
    const w = await radioVideo()
    const f = w.x.room.core.floor
    if (cs === 'PERM') grant(w.x); else injectFloor(f, { cs, sub: 'WAIT', want: true })
    const t = id === 't-hcam' ? w.cam.core : w.micCore
    const look = (): unknown[] => [f.phase, w.micCore.gateOpen, w.cam.core.gateOpen, w.releases(), t.duplex]
    const before = look()
    const asks = (): number => w.x.r.ws.requests(Op.TRACK_SET).length
    const d = t.setDuplex('full').catch((e: unknown) => e); await tick()
    const n = asks()
    answerLast(w.x, Op.TRACK_SET, FAIL(3023, 'FLOOR_ENGAGED'), false)
    const e = await d as OxLensError; await tick(20)
    assert.deepEqual([e.name, e.code, e.category], ['FLOOR_ENGAGED', 3023, 'state'], `${id} ${cs} — 앱이 가르는 이름`)
    assert.deepEqual(look(), before, `${id} ${cs} — 게이트 · 발언 단계 · RELEASE · duplex 그대로`)
    assert.equal(asks(), n, `${id} ${cs} — 몰래 다시 보내지 않는다`)
  }
  const w = await radioVideo()
  const f = w.x.room.core.floor
  grant(w.x)
  const d = w.cam.setDuplex('full').catch((e: unknown) => e); await tick()
  answerLast(w.x, Op.TRACK_SET, FAIL(3023, 'FLOOR_ENGAGED'), false); await d
  await w.x.room.ptt.release(); w.rx({ t: 'ACK', of: 4 })
  assert.equal(f.phase, 'no_permission')
  await w.toFull('t-hcam'); await tick(5)
  assert.deepEqual([f.phase, w.cam.core.duplex, w.cam.core.gateOpen, w.releases()], ['no_permission', 'full', true, 1], '놓은 뒤 — 바뀐다 · 놓기는 한 번뿐')
})
