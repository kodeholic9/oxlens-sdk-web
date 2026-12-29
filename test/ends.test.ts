// author: kodeholic (powered by Claude)
// SDK:RULE-API-ASYNC 「부른 일은 끝난다」 · SDK:IMPL-ERR-TYPE · 연:RULE-PUB-ONE-ROLLBACK · 연:RULE-PUB-REMOVE-FORM · 연:RULE-TRN-REQ-ABANDON — 부른 일을 도중에 끊어 본다(context 202612/20261227c · Android `EndsTest` 의 거울).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tick } from './_ws.js'
import { SB } from './_rig.js'
import { nav } from './_pub.js'
import { World, watch } from './_world.js'
import { Op } from '../src/internal/wire/ws.js'
import type { LocalTrack } from '../src/index.js'

// ══ 부른 일 × 끊는 사건 ═══════════════════════════════════════════════════════════
// 칸마다 ①호출이 끝난다 ②오류 이름이 있던 일 그대로다 ③남은 것이 없다(장치 · 서버 발행 · media.tracks) ④새 세션에서 저절로 켜지지 않는다.
// 비운 칸 — 켜는 중인 enable* · ptt.enable 의 stop(핸들이 아직 앱에 없다) · 획득한 트랙의 stop(변경 락 뒤에 선다 — 켜기를 끝낸 뒤 끈다).

type Cut = 'none' | 'leave' | 'kick' | 'expire' | 'newSession' | 'linkLost' | 'close'
/** [호출의 끝, 남아야 할 트랙, 새 세션 뒤 서버 발행 수(앱이 켜 둔 것이면 다시 올라간다)] */
type Want = readonly [string, readonly string[], number]
const only = (name: string): Want => [name, [], 0]
const ENABLE: Record<Exclude<Cut, 'none'>, Want> = {
  leave: only('state:STATE_NO_SPEAKING_ROOM'), kick: only('state:STATE_NO_SPEAKING_ROOM'), expire: only('closed:REQ_EXPIRED'),
  newSession: only('closed:TRANSPORT'), linkLost: only('closed:LINK_LOST'), close: only('closed:CLOSED'),
}
const keeps = (left: string, m: Record<Exclude<Cut, 'none'>, Want> = ENABLE): Record<Exclude<Cut, 'none'>, Want> =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [v[0], [left], 0]])) as never

interface Row { readonly call: string; readonly hold: number; readonly prep?: (w: World) => Promise<LocalTrack>; readonly run: (w: World, t: LocalTrack | null) => Promise<unknown>; readonly cells: Partial<Record<Cut, Want>> }
const ROWS: Row[] = [
  { call: 'enableMicrophone', hold: Op.PUBLISH_TRACKS, run: (w) => w.c.media.enableMicrophone(), cells: { none: ['ok', ['microphone:full:sending'], 1], ...ENABLE } },
  { call: 'enableCamera', hold: Op.PUBLISH_TRACKS, run: (w) => w.c.media.enableCamera(), cells: { none: ['ok', ['camera:full:sending'], 1], ...ENABLE } },
  // 실패해도 획득한 장치는 앱 것이라 남는다 — 발행만 되돌린다
  { call: 'publish(획득한 마이크)', hold: Op.PUBLISH_TRACKS, prep: async (w) => (w.acquired = (await w.c.media.acquire({ microphone: true }))[0]!), run: (w, t) => w.c.media.publish(t!), cells: { none: ['ok', ['microphone:full:sending'], 1], ...keeps('microphone:full:acquired'), close: ENABLE.close } },
  { call: 'ptt.enable', hold: Op.PUBLISH_TRACKS, run: (w) => w.room.ptt.enable(), cells: { none: ['ok', ['microphone:half:registered'], 1], kick: ENABLE.kick, expire: ENABLE.expire, newSession: ENABLE.newSession, linkLost: ENABLE.linkLost, close: ENABLE.close } },
  // 이미 켜 둔 트랙이다 — 부른 일만 실패하고 트랙은 남는다
  { call: 'setMuted(false)', hold: Op.TRACK_SET, prep: async (w) => { const t = await w.ok(w.c.media.enableCamera()); await w.ok(t.setMuted(true)); return t }, run: (_w, t) => t!.setMuted(false),
    cells: { none: ['ok', ['camera:full:sending'], 1], expire: ['closed:REQ_EXPIRED', ['camera:full:sending'], 1], newSession: ['closed:TRANSPORT', ['camera:full:sending'], 1], close: ENABLE.close } },
  { call: 'setDuplex', hold: Op.TRACK_SET, prep: (w) => w.ok(w.c.media.enableMicrophone()), run: (_w, t) => t!.setDuplex('half'),
    cells: { none: ['ok', ['microphone:half:registered'], 1], kick: only('closed:CLOSED'), expire: ['closed:REQ_EXPIRED', ['microphone:full:sending'], 1], newSession: ['closed:TRANSPORT', ['microphone:full:sending'], 1], linkLost: ENABLE.linkLost, close: ENABLE.close } },
]

for (const row of ROWS) for (const [how, want] of Object.entries(row.cells) as [Cut, Want][]) test(`${row.call} × ${how}`, async () => {
  const w = await World.up()
  const t = row.prep ? await row.prep(w) : null
  w.held.add(row.hold)
  const b = watch(row.run(w, t))
  await w.serve()
  assert.equal(b.out, null, 'stand check — 답을 기다리는 중')
  if (how === 'leave') { const p = w.room.leave(); w.held.clear(); await w.ok(p) }
  else if (how === 'kick') await w.kick()
  else if (how === 'expire') await w.expire()
  else if (how === 'newSession') await w.newSession()
  else if (how === 'linkLost') await w.giveUp()
  else if (how === 'close') { await w.c.close(); w.pubs.clear(); await tick(); assert.equal(w.acquired?.mediaStreamTrack.readyState ?? 'live', 'live', '앱이 획득한 장치는 앱 것이다') }
  w.held.clear()
  await w.serve()
  const got = [b.out, w.left()]
  if (how !== 'close') await w.newSession()
  assert.deepEqual([...got, w.pubs.size], [want[0], want[1], want[2]], 'SD-ENTRY-PUB-DROP-SERVER② — 있던 일의 이름으로 끝나고 저절로 켜지지 않는다')
})

// ══ 표에 안 드는 사건 ═════════════════════════════════════════════════════════════

test('방이 하나뿐일 때 강퇴 · 끊긴 사이의 강퇴 — 켜 둔 마이크와 카메라가 끝나고 장치를 놓는다', async () => {
  for (const how of ['kick', 'gone'] as const) {
    const w = await World.up()
    w.watchEnd(await w.ok(w.c.media.enableMicrophone())); w.watchEnd(await w.ok(w.c.media.enableCamera()))
    if (how === 'kick') await w.kick()
    else { w.rooms.clear(); w.speaking = null; w.pubs.clear(); await w.resume() }
    assert.deepEqual([w.events, w.left()], [['microphone:no_speaking_room', 'camera:no_speaking_room'], []], how)
  }
})

test('실패로 돌려준 켜기 · 서버가 거둔 트랙은 새 세션에서 저절로 켜지지 않는다', async () => {
  const w = await World.up()
  const t = (await w.c.media.acquire({ microphone: true }))[0]!
  w.refuse = true
  const b = watch(w.c.media.publish(t)); await w.serve()
  w.refuse = false
  assert.equal(b.out, 'limit:TRACK_LIMIT')
  await w.newSession()
  assert.deepEqual([w.left(), w.pubs.size], [['microphone:full:acquired'], 0], 'SD-EFFECT-PUB-APP-PUBLISH-FAILED②')
  await w.ok(w.c.setSpeakingRoom('r1'))
  await w.ok(w.c.media.publish(t))
  await w.revoke([...w.pubs.keys()][0]!)
  await w.newSession()
  assert.equal(w.pubs.size, 0)
})

test('기다리는 호출이 없는 다시 올리기 — 또 새 세션이 되어도 실패로 알리지 않고 이어서 올린다(연:PUB.C.any.drop_server) · 거절되면 publishFailed 로 알리고 끝낸다', async () => {
  const w = await World.up()
  w.watchEnd(await w.ok(w.c.media.enableMicrophone()))
  await w.newSession(Op.PUBLISH_TRACKS)
  assert.equal(w.c.media.tracks[0]!.state, 'staged', 'stand check — 다시 올리는 중')
  await w.newSession()
  assert.deepEqual([w.left(), w.events], [['microphone:full:sending'], []], 'SD-ENTRY-PUB-DROP-SERVER② — 기다리는 호출이 없으면 알리지 않고 다시 올린다')
  w.refuse = true
  await w.newSession()
  w.refuse = false
  assert.deepEqual([w.events, w.left()], [['microphone:failed:TRACK_LIMIT', 'microphone:publish_failed'], []])
  await w.newSession()
  assert.equal(w.pubs.size, 0, 'SD-EFFECT-PUB-APP-PUBLISH-FAILED③ — 스스로 다시 켜지 않는다')
})

test('이어 붙은 뒤의 대조 — 답을 기다리는 add 는 지우지 않고 · 끄기가 기한을 넘기면 다시 지운다(연:RULE-TRN-REQ-ABANDON)', async () => {
  const w = await World.up()
  w.held.add(Op.PUBLISH_TRACKS)
  const p = w.c.media.enableMicrophone(); const b = watch(p); await w.serve()
  await w.resume()
  assert.deepEqual([b.out, w.removes()], [null, []], '다시 보낸 add 가 떠 있는 동안')
  w.held.clear(); await w.serve()
  assert.deepEqual([b.out, w.left(), w.removes()], ['ok', ['microphone:full:sending'], []])
  w.held.add(Op.PUBLISH_TRACKS); w.lost.add(Op.PUBLISH_TRACKS)
  assert.equal(await (await p).stop().then(() => 'ok'), 'ok')
  await w.expire()
  assert.deepEqual([w.removes(), w.left()], [['r1:t-1'], []])
})

test('켜는 중에 서버를 건너 옮기면 옛 서버의 발행은 답이 온 뒤 그 방으로 지운다 · 옮기기가 실패해 돌아와도 새로 올린 발행은 지우지 않는다', async () => {
  for (const fails of [false, true]) {
    const w = await World.up()
    await w.enter('r3', SB)
    if (fails) w.refuseRoom = 'r3'
    w.held.add(Op.PUBLISH_TRACKS)
    const b = watch(w.c.media.enableMicrophone()); await w.serve()
    const m = watch(w.c.setSpeakingRoom('r3')); await tick()
    w.held.clear(); await w.serve()
    assert.deepEqual([b.out, m.out === 'ok', w.removes(), [...w.pubs.values()].map((q) => q.room_id), w.left()],
      ['ok', !fails, ['r1:t-1'], [fails ? 'r1' : 'r3'], ['microphone:full:sending']], `SD-ENTRY-PUB-PUB-RES② — 옮기기 실패=${String(fails)}`)
  }
})

test('앞 발행을 거두는 중인 트랙을 다시 켜면 성공으로 답하지 않는다', async () => {
  const w = await World.up()
  const t = (await w.c.media.acquire({ microphone: true }))[0]!
  w.held.add(Op.PUBLISH_TRACKS)
  const a = watch(w.c.media.publish(t)); await w.serve()
  await w.giveUp()
  const b = watch(w.c.media.publish(t)); await w.serve()
  assert.deepEqual([a.out, b.out], ['closed:LINK_LOST', 'state:STATE_NOT_PUBLISHED'])
})

test('setDuplex — 답을 기다리다 방을 잃으면 방이 하나든 둘이든 그 자리에서 한 번 끝난다(연:PUB.C.any.room_gone) — 늦게 온 전환 응답은 되살리지 않는다', async () => {
  const once = ['microphone:no_speaking_room']
  for (const two of [false, true]) for (const how of ['kick', 'kick · newSession', 'leave', 'leave · refused', 'leave · newSession']) {
    const w = await World.up()
    if (two) await w.enter('r2')
    const t = w.watchEnd(await w.ok(w.c.media.enableMicrophone()))
    w.held.add(Op.TRACK_SET); w.held.add(Op.ROOM_LEAVE)
    const d = watch(t.setDuplex('half')); await w.serve()
    if (how.startsWith('leave')) { w.room.leave().catch(() => undefined); await w.serve() } else await w.kick()
    if (how.endsWith('newSession')) await w.newSession()
    w.refuseSet = how.endsWith('refused')
    w.held.delete(Op.TRACK_SET); await w.serve()
    w.held.clear(); await w.serve()
    assert.deepEqual([d.out, w.events, w.left()], ['closed:CLOSED', once, []], `SD-ENTRY-PUB-DROP-SERVER③ — ${how} · 방 둘=${String(two)}`)
  }
})

test('다시 들어가는 사이에 그 방을 잃으면 켜 둔 마이크가 끝난다 — 다시 올리는 중(STAGED)이라 갈 방 없음이 거둔다', async () => {
  for (const how of ['leave', 'refused']) {
    const w = await World.up()
    w.watchEnd(await w.ok(w.c.media.enableMicrophone()))
    w.r.trace.length = 0
    await w.newSession(Op.ROOM_JOIN)
    if (how === 'leave') w.room.leave().catch(() => undefined)
    else w.shut.add('r1')
    w.held.clear(); await w.serve()
    assert.deepEqual([w.r.trace.filter((x) => x.layer === 'PUB').map((x) => x.label), w.events.filter((e) => !e.includes('failed')), w.left()],
      [['PUB.C.any.drop_server', 'PUB.C.any.reregister', 'PUB.C.STAGED.no_room'], ['microphone:no_speaking_room'], []], how)
    await w.newSession()
    assert.deepEqual([w.left(), w.pubs.size], [[], 0], `${how} — 스스로 다시 켜지지 않는다`)
  }
})

// ══ 발언 방을 뺀 동안의 재구축(연:RULE-AFF-NO-ROOM 끝 행 · context 202612/20261229b 6) ═══════════════════════

const wakes = (w: World): number => w.ws.requests(Op.PUBLISH_TRACKS).filter((f) => (f.body as { action: string }).action === 'add').length

test('SD-EFFECT-PUB-APP-PUBLISH-FAILED④ — 발언 방을 뺀 동안 서버가 다시 서도 켜 둔 마이크 · 카메라는 끝나지 않는다 — 다시 발행하지 않고 기다렸다가 발언 방이 서면 켠다', async () => {
  for (const before of ['되찾을 방 없음', '되찾기 전에 뺌'] as const) {
    const w = await World.up()
    const ts = [w.watchEnd(await w.ok(w.c.media.enableMicrophone())), w.watchEnd(await w.ok(w.c.media.enableCamera()))]
    if (before === '되찾을 방 없음') { await w.ok(w.c.setSpeakingRoom(null)); await w.newSession() }
    else {
      await w.newSession(Op.ROOM_JOIN)
      const off = w.c.setSpeakingRoom(null)
      w.held.clear()
      await w.ok(off)
    }
    assert.deepEqual([w.events, w.pubs.size, ts.map((t) => t.mediaStreamTrack.readyState)], [[], 0, ['live', 'live']], `SD-EFFECT-PUB-APP-PUBLISH-FAILED④ — ${before} — 기다린다`)
    if (before === '되찾을 방 없음') assert.equal(wakes(w), 0, '갈 방이 없으면 발행 요청을 보내지 않는다')
    await w.ok(w.c.setSpeakingRoom('r1'))
    assert.deepEqual([w.left(), w.pubs.size, w.events], [['microphone:full:sending', 'camera:full:sending'], 2, []], `SD-EFFECT-PUB-APP-PUBLISH-FAILED④ — ${before} — 발언 방이 서면 켠다`)
  }
})

test('SD-EFFECT-PUB-APP-PUBLISH-FAILED④ — 기다리는 동안 그 방을 나가거나 다시 고르기가 거절되면 끝난다 — 장치를 놓는다', async () => {
  for (const how of ['leave', 'kick', 'refused'] as const) {
    const w = await World.up()
    w.watchEnd(await w.ok(w.c.media.enableCamera()))
    await w.ok(w.c.setSpeakingRoom(null))
    await w.newSession()
    if (how === 'leave') await w.ok(w.room.leave())
    else if (how === 'kick') await w.kick()
    else { w.refuseRoom = 'r1'; await w.ok(w.c.setSpeakingRoom('r1').catch(() => undefined)) }
    assert.deepEqual([w.events, w.left(), nav.gum.filter((g) => g.track.readyState === 'live').length], [['camera:no_speaking_room'], [], 0], `SD-EFFECT-PUB-APP-PUBLISH-FAILED④ — ${how}`)
  }
})
