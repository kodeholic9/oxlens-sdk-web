// author: kodeholic (powered by Claude)
// 1층 서버 세계 — 가짜 WebSocket 위에서 요청에 실제 서버처럼 답하고, 부른 일을 도중에 끊는다(ends · device 시험이 같이 쓴다).
import assert from 'node:assert/strict'
import { FakeWS, tick, type Frame } from './_ws.js'
import { BIND_OK, FAIL, joinBody, linkOf, mem, note, up, vers, SA } from './_rig.js'
import { injectLink } from './_inject.js'
import { live, nav, pubPeer, type PubPeer } from './_pub.js'
import { Op, type ServerConfig } from '../src/internal/wire/ws.js'
import { OxLensError, type ClientOptions, type LocalTrack, type OxLensClient, type Room } from '../src/index.js'
import * as LINK from '../src/domain/gen/link_client.js'

type Body = Record<string, unknown>
interface Pub { readonly track_id: string; readonly mid: string; readonly room_id: string; readonly kind: 'audio' | 'video'; duplex: 'full' | 'half'; readonly codec: string; readonly simulcast: boolean }

/** 부른 일의 끝 — 아직이면 null · 됨 `ok` · 실패 `분류:이름` */
export function watch(p: Promise<unknown>): { readonly out: string | null } {
  const w = { out: null as string | null }
  p.then(() => { w.out = 'ok' }, (e: unknown) => { w.out = e instanceof OxLensError ? `${e.category}:${e.name}` : String(e) })
  return w
}

/** 요청에 실제 서버처럼 답하는 세계 — 답을 막아도([hold]) 서버는 처리한다 · 닿지 않게도([lose]) 할 수 있다 */
export class World {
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

  static async up(o: Partial<ClientOptions> = {}): Promise<World> {
    nav.reset()
    const w = new World(await up({ silenceWindowMs: 20, ...o }))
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
    if (this.refused(b) !== null) return
    const t = b.tracks![0]!
    // 다시 보낸 같은 요청에는 이미 선 발행으로 답한다
    const id = [...this.pubs.values()].find((p) => p.mid === t.mid && p.room_id === b.room_id)?.track_id ?? `t-${++this.n}`
    this.ids.set(key, id)
    this.pubs.set(id, { track_id: id, mid: t.mid, room_id: b.room_id, kind: t.kind, duplex: t.duplex, codec: t.kind === 'audio' ? 'opus' : 'H264', simulcast: false })
  }

  /** 발행을 거절할 까닭 — 전이중은 발행 방에서만이다(연:err:NOT_PUB_ROOM) */
  private refused(b: Body): unknown {
    if (this.refuse) return FAIL(4001, 'TRACK_LIMIT')
    const t = (b['tracks'] as { duplex: string }[] | undefined)?.[0]
    return t?.duplex === 'full' && b['room_id'] !== this.speaking ? FAIL(3011, 'NOT_PUB_ROOM') : null
  }

  private aff(): Body { return { sub_rooms: [...this.rooms], pub_room: this.speaking, cause: 'user' } }
  /** 방을 떠난 사람의 그 방 발행을 정리한다 — 전이중 · 반이중 모두(연:PUB.S.room_gone) */
  private forget(room: string): void {
    for (const p of [...this.pubs.values()]) if (p.room_id === room) this.pubs.delete(p.track_id)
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
          else if (!this.ids.has(key)) ws.answer(f, this.refused(b), false)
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
