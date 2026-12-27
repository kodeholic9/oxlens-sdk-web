// author: kodeholic (powered by Claude)
// SDK:RULE-API-ASYNC 「부른 일은 끝난다」 · SDK:IMPL-ERR-TYPE · 연:RULE-PUB-ONE-ROLLBACK · 연:RULE-PUB-REMOVE-FORM · 연:RULE-TRN-REQ-ABANDON — 부른 일을 도중에 끊어 본다(context 202612/20261227c · Android `EndsTest` 의 거울).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick, type Frame } from './_ws.js'
import { BIND_OK, FAIL, joinBody, linkOf, mem, note, up, vers, SA, SB } from './_rig.js'
import { injectLink } from './_inject.js'
import { live, nav, pubPeer, type PubPeer } from './_pub.js'
import { Op, type ServerConfig } from '../src/internal/wire/ws.js'
import { OxLensError, type LocalTrack, type OxLensClient, type Room } from '../src/index.js'
import * as LINK from '../src/domain/gen/link_client.js'

type Body = Record<string, unknown>
interface Pub { readonly track_id: string; readonly mid: string; readonly room_id: string; readonly kind: 'audio' | 'video'; duplex: 'full' | 'half'; readonly codec: string; readonly simulcast: boolean }

/** 부른 일의 끝 — 아직이면 null · 됨 `ok` · 실패 `분류:이름` */
function watch(p: Promise<unknown>): { readonly out: string | null } {
  const w = { out: null as string | null }
  p.then(() => { w.out = 'ok' }, (e: unknown) => { w.out = e instanceof OxLensError ? `${e.category}:${e.name}` : String(e) })
  return w
}

/** 요청에 실제 서버처럼 답하는 세계 — 답을 막아도([hold]) 서버는 처리한다 · 닿지 않게도([lose]) 할 수 있다 */
class World {
  readonly held = new Set<number>()
  readonly lost = new Set<number>()
  readonly pubs = new Map<string, Pub>()
  readonly events: string[] = []
  readonly sfu = new Map<string, ServerConfig>()
  readonly rooms = new Set<string>()
  /** 다시 들어갈 수 없는 방 */
  readonly shut = new Set<string>()
  speaking: string | null = null
  refuse = false
  /** TRACK_SET 을 거절한다 */
  refuseSet = false
  refuseRoom: string | null = null
  room!: Room
  /** 앱이 획득한 트랙 — 그 장치는 close() 도 놓지 않는다 */
  acquired: LocalTrack | null = null
  /** 요청의 열쇠 — 소켓 차례 : 요청 번호 */
  private readonly seen = new Set<string>()
  private readonly answered = new Set<string>()
  private readonly ids = new Map<string, string>()
  private readonly peers = new Map<string, PubPeer>()
  private n = 0
  private epoch = 'e1'
  private constructor(readonly r: Awaited<ReturnType<typeof up>>) {}

  static async up(): Promise<World> {
    nav.reset()
    const w = new World(await up({ silenceWindowMs: 20 }))
    live.push(w.r)
    w.room = await w.enter('r1')
    await w.ok(w.c.setSpeakingRoom('r1'))
    return w
  }
  get c(): OxLensClient { return this.r.c }
  get ws(): FakeWS { return this.r.ws }

  private peer(sc: ServerConfig): void {
    const link = linkOf(this.r, sc)
    if (this.peers.get(sc.sfu_id) === (link.peer as unknown)) return
    const p = pubPeer([])
    link.peer = p as never
    this.r.peers.set(sc.sfu_id, p as never)
    this.peers.set(sc.sfu_id, p)
    // 가짜 연결은 새 연결이 하는 일(송신 자리 확보)을 건너뛴다
    for (const t of this.r.core.media.on(sc.sfu_id)) if (t.wantsSlot()) t.acquireSlot()
  }

  private take(f: Frame, key: string): void {
    if (this.seen.has(key) || this.lost.has(f.op)) return
    this.seen.add(key)
    const b = f.body as { action: string; room_id: string; track_ids?: string[]; tracks?: { mid: string; kind: 'audio' | 'video'; duplex: 'full' | 'half' }[] }
    if (b.action === 'remove') { for (const id of b.track_ids ?? []) this.pubs.delete(id); return }
    if (this.refuse) return
    const t = b.tracks![0]!
    // 다시 보낸 같은 요청에는 이미 선 발행으로 답한다
    const id = [...this.pubs.values()].find((p) => p.mid === t.mid && p.room_id === b.room_id)?.track_id ?? `t-${++this.n}`
    this.ids.set(key, id)
    this.pubs.set(id, { track_id: id, mid: t.mid, room_id: b.room_id, kind: t.kind, duplex: t.duplex, codec: t.kind === 'audio' ? 'opus' : 'H264', simulcast: false })
  }

  private aff(): Body { return { sub_rooms: [...this.rooms], pub_room: this.speaking, cause: 'user' } }
  /** 방을 떠난 사람의 발행을 정리한다 — 반이중은 방에 묶이지 않아 그 서버에 다른 방이 있으면 남는다 */
  private forget(room: string): void {
    const at = (r: string): string => (this.sfu.get(r) ?? SA).sfu_id
    const stays = [...this.rooms].some((r) => r !== room && at(r) === at(room))
    for (const p of [...this.pubs.values()]) if (p.room_id === room && !(p.duplex === 'half' && stays)) this.pubs.delete(p.track_id)
  }

  /** 나가 있는 요청에 답한다 — 답이 부른 새 요청까지 */
  async serve(): Promise<void> {
    for (let idle = 0; idle < 3;) {
      await tick()
      for (const p of this.peers.values()) p.settle()
      await tick()
      const ws = this.ws
      let any = false
      for (const op of [Op.ROOM_JOIN, Op.ROOM_LEAVE, Op.AFFILIATION, Op.PUBLISH_TRACKS, Op.TRACK_SET]) for (const f of ws.requests(op)) {
        const key = `${FakeWS.made.indexOf(ws)}:${f.pid}`
        if (this.answered.has(key)) continue
        if (op === Op.PUBLISH_TRACKS) this.take(f, key)
        if (this.held.has(op)) continue
        this.answered.add(key)
        any = true
        const b = f.body as Body
        const room = String(b['room_id'] ?? '')
        if (op === Op.ROOM_JOIN) {
          if (this.shut.has(room)) { ws.answer(f, FAIL(3001, 'ROOM_NOT_FOUND'), false); continue }
          const sc = this.sfu.get(room) ?? SA
          this.rooms.add(room)
          this.peer(sc)
          ws.answer(f, joinBody(this.r, room, { sc, subs: [...this.rooms], pub: this.speaking, epoch: this.epoch, jid: `j-${room}-${this.epoch}` } as never))
        } else if (op === Op.ROOM_LEAVE) {
          this.rooms.delete(room); this.forget(room)
          if (this.speaking === room) this.speaking = null
          ws.answer(f, { room_id: room, affiliation: this.aff() })
        } else if (op === Op.AFFILIATION) {
          const to = (b['pub_select'] ?? null) as string | null
          if (to !== null && to === this.refuseRoom) ws.answer(f, FAIL(3005, 'ROOM_NOT_JOINED'), false)
          else { this.speaking = to; ws.answer(f, this.aff()) }
        } else if (op === Op.PUBLISH_TRACKS) {
          if (b['action'] === 'remove') ws.answer(f, { action: 'remove' })
          else if (this.refuse) ws.answer(f, FAIL(4001, 'TRACK_LIMIT'), false)
          else ws.answer(f, { action: 'add', tracks: [{ mid: (b['tracks'] as { mid: string }[])[0]!.mid, track_id: this.ids.get(key)! }] })
        } else if (this.refuseSet || !this.rooms.has(room)) ws.answer(f, FAIL(3005, 'ROOM_NOT_JOINED'), false)
        else {
          const p = this.pubs.get(String(b['track_id']))
          if (p && 'duplex' in b) p.duplex = b['duplex'] as 'full' | 'half'
          ws.answer(f, { ssrc: 1, ...('muted' in b ? { muted: b['muted'] } : {}), ...('duplex' in b ? { duplex: b['duplex'] } : {}) })
        }
        await tick()
      }
      idle = any ? 0 : idle + 1
    }
  }

  async ok<T>(p: Promise<T>): Promise<T> { p.catch(() => undefined); await this.serve(); return p }
  async enter(id: string, sc: ServerConfig = SA): Promise<Room> { this.sfu.set(id, sc); return this.ok(this.c.join(id)) }

  // ── 끊는 사건 ──

  async kick(): Promise<void> {
    this.forget('r1'); this.rooms.delete('r1')
    if (this.speaking === 'r1') this.speaking = null
    await note(this.r, Op.ROOM_EVENT, { type: 'affiliation', room_id: 'r1', affiliation: { ...this.aff(), cause: 'kick' }, cause: 'kick' })
    await this.serve()
  }
  async revoke(id: string): Promise<void> {
    const p = this.pubs.get(id)!
    this.pubs.delete(id)
    const seq = (this.r.core.rooms.get('r1')!.st.cseq as number) + 1
    await note(this.r, Op.TRACK_EVENT, { action: 'remove', room_id: 'r1', tracks: [{ type: 'individual', room_id: 'r1', track_id: id, kind: p.kind, user_id: 'u1' }], version: vers(seq, this.epoch) })
    await this.serve()
  }
  private async nextSocket(old: FakeWS): Promise<FakeWS> {
    for (let i = 0; i < 400 && FakeWS.made.at(-1) === old; i++) await tick(10)
    const ws = FakeWS.made.at(-1)!
    assert.notEqual(ws, old, 'stand check — 새 소켓')
    ws.open(); await tick()
    this.r.ws = ws
    return ws
  }
  /** 이어 붙는다 — 서버가 지닌 발행을 알린다 */
  async resume(cut = true): Promise<void> {
    const old = this.ws
    if (cut) old.close()
    const ws = await this.nextSocket(old)
    ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
    const snapshot = Object.fromEntries([...this.rooms].map((id) => [id, { participants: [mem('u1')], me: mem('u1'), tracks: [], version: vers(this.r.core.rooms.get(id)!.st.cseq as number, this.epoch) }]))
    ws.reply(Op.RESUME, { snapshot, publications: [...this.pubs.values()], mline_tables: [] })
    await tick(); await this.serve()
  }
  /** 요청이 기한을 넘겨 소켓이 닫히고 이어 붙는다 */
  async expire(): Promise<void> {
    const sig = this.r.core.sig as unknown as { opts: { reqTimeoutMs: number } }
    const old = this.ws
    sig.opts.reqTimeoutMs = 30
    for (let i = 0; i < 400 && FakeWS.made.at(-1) === old; i++) await tick(10)
    sig.opts.reqTimeoutMs = 30_000
    this.held.clear(); this.lost.clear()
    await this.resume(false)
  }
  /** 이어 붙지 못해 새 세션 — [held] = 새 세션에서도 막아 둘 요청 */
  async newSession(...held: number[]): Promise<void> {
    this.held.clear()
    for (const op of held) this.held.add(op)
    const old = this.ws
    old.close()
    const ws = await this.nextSocket(old)
    this.epoch += 'x'; this.pubs.clear(); this.rooms.clear(); this.speaking = null
    ws.reply(Op.BIND, { ...BIND_OK, session_id: `s-${this.epoch}` }); await tick(); await tick()
    await this.serve()
  }
  /** 그 서버의 미디어를 포기한다 — 되살리기 횟수를 다 쓴 연결의 다음 점검 */
  async giveUp(): Promise<void> {
    const link = linkOf(this.r, SA)
    link.stood = true
    injectLink(link, { ls: 'CHECK', ice: 'FAILED', everUp: true, tries: LINK.COUNTS.CRecover, cause: 'ICE' })
    ;(link as unknown as { enter(n: string, c: string, a: unknown[]): boolean }).enter('hbRes', 'HEARTBEAT', [{}])
    assert.equal(link.state, 'lost', 'stand check — 포기했다')
    await this.serve()
  }

  watchEnd(t: LocalTrack): LocalTrack { t.on('ended', (e) => this.events.push(`${t.source}:${e.reason}`)); t.on('publishFailed', (e) => this.events.push(`${t.source}:failed:${e.name}`)); return t }

  /** 남은 것 — `media.tracks` 의 `종류:반이중:상태` 와 그와 짝이 안 맞는 장치 · 서버 발행 */
  left(): string[] {
    const ts = this.c.media.tracks
    const app = this.acquired !== null && !ts.includes(this.acquired) ? this.acquired.mediaStreamTrack as unknown : null
    const odd: string[] = []
    const upN = ts.filter((t) => t.state === 'sending' || t.state === 'registered').length
    if (this.pubs.size !== upN) odd.push(`서버 발행 ${[...this.pubs.keys()].join()} ≠ 켜진 트랙 ${upN}`)
    const devices = nav.gum.filter((g) => g.track.readyState === 'live' && g.track !== app).length
    if (devices > ts.length) odd.push(`주인 없는 장치 ${devices - ts.length}`)
    if (this.r.core.media.tracks.size !== ts.length) odd.push('표 ≠ 목록')
    return [...ts.map((t) => `${t.source}:${t.duplex}:${t.state}`), ...odd]
  }
  removes(): string[] { return this.ws.requests(Op.PUBLISH_TRACKS).map((f) => f.body as { action: string; room_id: string; join_id?: string; track_ids?: string[] }).filter((b) => b.action === 'remove').map((b) => `${b.room_id}:${b.track_ids!.join()}${b.join_id ? '' : ':join_id 없음'}`) }
}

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
  { call: 'ptt.enable', hold: Op.PUBLISH_TRACKS, run: (w) => w.room.ptt.enable(), cells: { none: ['ok', ['microphone:half:registered'], 1], kick: only('closed:TRANSPORT'), expire: ENABLE.expire, newSession: ENABLE.newSession, linkLost: ENABLE.linkLost, close: ENABLE.close } },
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

test('기다리는 호출이 없는 다시 올리기 — 또 새 세션이 되어도 실패로 알리지 않고 이어서 올린다(연:PUB.C.any.drop_server) · 거절되면 publishFailed 로 알리고 거둔다', async () => {
  const w = await World.up()
  w.watchEnd(await w.ok(w.c.media.enableMicrophone()))
  await w.newSession(Op.PUBLISH_TRACKS)
  assert.equal(w.c.media.tracks[0]!.state, 'staged', 'stand check — 다시 올리는 중')
  await w.newSession()
  assert.deepEqual([w.left(), w.events], [['microphone:full:sending'], []], 'SD-ENTRY-PUB-DROP-SERVER② — 기다리는 호출이 없으면 알리지 않고 다시 올린다')
  w.refuse = true
  await w.newSession()
  w.refuse = false
  assert.deepEqual(w.events, ['microphone:failed:TRACK_LIMIT'])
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

test('setDuplex — 답을 기다리다 방을 잃으면 방이 하나든 둘이든 한 번 끝난다(연:PUB.C.any.set_lost_drop · 연:PUB.C.any.drop_server_lost)', async () => {
  const once = ['microphone:no_speaking_room']
  // hub 는 차례로 답한다 — 내가 나가는 길은 전환의 답이 먼저다: 됐으면 무전 마이크로 남고(방에 묶이지 않는다) 거절이면 끝난다
  const cases: [string, unknown[], unknown[]?][] = [
    ['kick', ['closed:CLOSED', once, []]],
    ['kick · newSession', ['closed:CLOSED', once, []]],
    ['leave', ['ok', [], ['microphone:half:acquired']], ['ok', [], ['microphone:half:registered']]],
    ['leave · refused', ['closed:CLOSED', once, []]],
    ['leave · newSession', ['closed:CLOSED', once, []]],
  ]
  for (const two of [false, true]) for (const [how, one, both] of cases) {
    const want = two ? both ?? one : one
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
    assert.deepEqual([d.out, w.events, w.left()], want, `SD-ENTRY-PUB-DROP-SERVER③ — ${how} · 방 둘=${String(two)}`)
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
