// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-AFF-SPEAKING-ROOM · 연:RULE-PUB-HELD 옮기는 중 · 연:RULE-AFF-NO-ROOM · SDK:RULE-MOD-AREA-MIRROR domain/aff · model: claude-opus-5-5
import * as AFF from '../gen/aff_client.js'
import * as AB from '../gen/aff_binding.js'
import type { Affiliation, AffiliationRes } from '../../internal/wire/ws.js'
import { Emitter } from '../../platform/emitter.js'
import type { Logger } from '../../platform/log.js'
import { Fault, fromFailure, closedFault, stateFault } from '../../platform/fault.js'
import type { RoomTable } from '../room/table.js'
import { BUSY } from '../flr/press.js'

export interface AffEvents extends Record<string, unknown[]> {
  speakingRoom: [string | null]
  speakingRoomFailed: [Fault]
}

/** 입구 표의 입구 — 위 결합(aff_binding)의 ENTRY 열쇠 그대로 */
export type Entry = keyof typeof AB.ENTRY
type Args<K extends Entry> = (typeof AB.ENTRY)[K] extends (s: AFF.St, ...a: infer A) => unknown ? A : never
type Reply = Awaited<ReturnType<RoomTable['request']>>

interface Waiter { resolve: () => void; reject: (f: Fault) => void }

const NONE = 'NONE'

/**
 * 클라이언트 객체 하나의 소속(발언 방) — 위가 지은 소속 클라 상태기 하나.
 * 절차는 위가 정한다 — 여기는 입구 표(어느 SDK 사건 · 어느 이음매가 어느 입구를) · 효과 표(위 효과를 어느 표면으로) · 이음매 집행만.
 * 소속은 세션 영역을 부르지 않는다(may_use = FLR · PUB · ROOM) — 요청 · 기록 · 접속 기다림 · 발행 무리는 소속을 든 방 목록(RoomTable)이 내주고, 이벤트는 소속이 직접 낸다.
 */
export class AffCore {
  st: AFF.St = AFF.initial()
  readonly events = new Emitter<AffEvents>()
  /** 기다리는 setSpeakingRoom() 하나 — 전환은 한 번에 하나다(위 상태 wait) */
  private waiter: Waiter | null = null
  /** 떠 있는 전환이 끝나기를 기다리는 setSpeakingRoom() 들 */
  private idlers: (() => void)[] = []
  /** 앱이 부른 고르기 · 빼기의 번호 — 복구 중이면 마지막 것만 산다 */
  private later = 0
  /** 입장이 건 발언 방 고르기가 떠 있다 — 끝나면 부른다 */
  private joining: (() => void) | null = null
  /** 지금 넣는 사건이 실어 온 실패 응답 — 위가 app.aff_failed 를 내면 이것으로 알린다 · 없으면 STATE_AFF_ABANDONED(SDK:IMPL-AFF-SPEAKING-ROOM 효과 표 — 사유는 입구로 정한다) */
  private carried: Fault | null = null

  constructor(private readonly rooms: RoomTable, private readonly log: Logger) {}

  /** 지금 발언 방 — 늘 실제 발행 방이다 · 재구축이 내린 방을 되찾는 동안은 null(SDK:IMPL-AFF-SPEAKING-ROOM 입구 down · 연:PROP-AFF-APP-VIEW) */
  get speakingRoom(): string | null { return this.st.pub !== NONE ? this.st.pub : null }

  /** 발언 방 전환(옮기기 · 빼기 · select:true 입장)의 응답을 기다린다 — 읽는 값 moving(연:RULE-PUB-REVOKED 4) */
  get moving(): boolean { return this.st.wait !== NONE }

  /** 내 전이중 소리가 지금 갈 수 있는 방들 — 발언 방 · 옮기는 중이면 떠나는 방과 갈 방 모두(연:RULE-PUB-HELD) */
  /** 발언 방도 · 고르는 중인 방도 · 재구축 뒤 되찾을 방도 없다 — 발행이 읽는 값 nowhere(연:RULE-AFF-NO-ROOM) */
  get nowhere(): boolean { return this.st.pub === NONE && this.st.want === NONE && this.st.back === NONE }
  get flows(): string[] { return [...new Set([this.st.pub, this.st.want, this.st.from, this.st.back])].filter((r) => r !== NONE) }

  /** 떠 있는 전환이 끝날 때까지 */
  async idle(): Promise<void> { while (this.st.wait !== NONE) await new Promise<void>((r) => this.idlers.push(r)) }

  // ── 앱 조작 ──────────────────────────────────────────────────────────

  /** 앱의 발언 방 고르기 · 빼기(SDK:IMPL-AFF-SPEAKING-ROOM) — 다른 방의 발언이 진행 중이면 그 자리에서 거절한다(SDK:RULE-FLR-ROOM-SWITCH) */
  async setSpeakingRoom(roomId: string | null): Promise<void> {
    const turn = ++this.later
    if (roomId === null) this.rooms.press.drop()
    else this.free(roomId)
    if (!this.rooms.active) {
      // 복구 중 — 마지막 의도 하나만 붙은 뒤에 낸다(SDK:RULE-API-ASYNC 복구 중 입력)
      await this.rooms.untilActive()
      if (turn !== this.later) throw stateFault('STATE_AFF_ABANDONED')
      if (roomId !== null) this.free(roomId)
    }
    if (roomId === null) return this.move(null)
    const end = this.rooms.press.head(roomId)
    try { await this.move(roomId) } finally { end() }
  }

  /** 다른 방의 발언이 진행 중이면 던진다 */
  private free(roomId: string): void { const f = this.rooms.press.busy(roomId); if (f) throw f }

  /** talk 입장 뒤의 고르기 — 입장은 그대로다 · 다른 방의 발언이 진행 중이라 못 고른 것도 speakingRoomFailed 로 안다(연:RULE-ROOM-JOIN-START 2) */
  async afterJoin(roomId: string): Promise<void> {
    await this.setSpeakingRoom(roomId).catch((e: unknown) => { if (e instanceof Fault && e.name === BUSY) this.events.emit('speakingRoomFailed', e) })
  }

  /** 입구 select · deselect — 떠 있는 전환은 끝나기를 기다린다 · wanted = 차례가 왔을 때 아직 필요한가(밀려난 누름은 보내지 않는다) */
  async move(roomId: string | null, wanted: () => boolean = () => true): Promise<void> {
    await this.rooms.untilActive()
    // 함께 깨어난 것끼리도 하나씩 — 앞 것이 새 전환을 띄웠으면 다시 줄 선다(idle() 을 거치면 둘 다 비었다고 본다)
    while (this.st.wait !== NONE) await new Promise<void>((r) => this.idlers.push(r))
    if (!wanted()) return
    if (roomId !== null) {
      if (roomId === this.speakingRoom) return
      const room = this.rooms.get(roomId)
      if (!room || room.st.rs !== 'JOINED') throw stateFault('STATE_NOT_JOINED', { room: roomId })
    }
    const p = new Promise<void>((resolve, reject) => { this.waiter = { resolve, reject } })
    // 뺄 것이 있는지는 위가 안다 — 재구축이 내려 되찾는 중인 방도 뺀다(SDK:RULE-API-APP-WINS · 연:AFF.C.NOPUB.deselect_back)
    const took = roomId === null ? this.enter('deselect', 'app', [], true) : this.enter('select', 'app', [roomId, this.sameServer(this.st.pub, roomId)])
    if (!took) this.settle()
    return p
  }

  // ── 위 이음매 · 입장이 부르는 입구 ─────────────────────────────────────

  /** select:true 로 들어가나 — 입구 joinSelect(talk 입장) · 4009 되풀이는 앞 입장이 건 기다림을 그대로 잇는다 */
  joinSelect(roomId: string, talk: boolean): boolean {
    if (this.st.wait === 'JOIN' && this.st.want === roomId) return true
    if (!talk || this.rooms.press.busy(roomId) !== null || !this.enter('joinSelect', 'app', [roomId], true)) return false
    this.joining = this.rooms.press.head(roomId)
    return true
  }

  /** 이음매 aff.leave — 듣던 방을 떠났다 */
  left(roomId: string, cause: string): void { this.enter('left', cause, [roomId]) }

  /** 이음매 aff.down — 재구축이 그 방을 내렸다(다시 들어간다) */
  down(roomId: string, cause: string): void { this.enter('down', cause, [roomId]) }

  /** 이음매 aff.join_failed — 그 방 입장이 실패했다 */
  joinFailed(roomId: string, fault: Fault | null, cause: string): void { this.enter('joinFailed', cause, [roomId], false, fault) }

  /** 이음매 aff.implicit — 입장 응답의 affiliation · p 는 그 방이 응답의 sub_rooms 에 있을 때만 · onPub = 지금 발언 방이 그 응답을 낸 서버의 방 · 읽는 값 pIn */
  implicit(roomId: string, sel: boolean, a: Affiliation | undefined, sfuId: string | null, cause: string): void {
    const p = a && a.pub_room !== null && a.sub_rooms.includes(a.pub_room) ? a.pub_room : NONE
    this.enter('implicit', cause, [roomId, sel, p, this.onServer(this.st.pub, sfuId), this.joined(p)])
  }

  /** 이음매 aff.resume_check — 이어받기 응답의 발언 방을 들어가 있는 방의 서버마다 견준다 · 단말 값이 이긴다(연:RULE-SES-RESUME-APP-VALUE) · 응답에 칸이 없으면 견줄 것이 없다 */
  resumeCheck(pubRooms: readonly string[] | undefined): void {
    if (!pubRooms) return
    const servers = new Set([...this.rooms.values()].filter((r) => this.joined(r.id)).map((r) => r.sfuId))
    for (const s of servers) this.enter('resumeCheck', 'RESUME', [pubRooms.find((r) => this.onServer(r, s)) ?? NONE, this.onServer(this.st.pub, s)])
  }

  // ── 입구 표 — 위 결합 ENTRY 를 지나 한 걸음 ─────────────────────────────

  /** 입구 하나 — 위가 안 받으면(null) 받지 않는 사건으로 적는다 · quiet 면 사건이 없던 것으로 둔다 · 받았는지를 돌려준다 */
  private enter<K extends Entry>(name: K, cause: string, args: Args<K>, quiet = false, fault: Fault | null = null): boolean {
    const f = AB.ENTRY[name] as unknown as (s: AFF.St, ...a: Args<K>) => AFF.Step | null
    const step = f(this.st, ...args)
    if (!step) {
      if (!quiet) this.rooms.impossible('AFF', 'client', show(this.st), name)
      return false
    }
    this.carried = fault
    // 이어받기 · 입장 대조가 낸 빼기는 서버에 남은 것을 지울 뿐이다 — 그 응답은 떠 있는 전환의 것이 아니다(읽는 값 stray)
    this.step(step, cause, name === 'resumeCheck' || name === 'implicit')
    this.carried = null
    return true
  }

  /** 한 걸음의 집행 — plan() 이 돌려준 목록대로(보낼 것 · 이음매 · 이벤트) 직접 한다 */
  private step(step: AFF.Step, cause: string, check: boolean): void {
    const prev = this.st
    const plan = AB.plan(step)
    this.st = plan.state
    this.rooms.record('AFF', 'client', show(prev), show(this.st), plan.label, cause)
    // 옮기기 전에 막는다 — 떠나는 방과 갈 방 가운데 하나라도 멈췄으면 전환 요청보다 음소거 알림이 먼저 나간다(연:RULE-PUB-HELD ①)
    if (plan.send.length) this.rooms.media.shutOut(plan.label)
    for (const tx of plan.send) this.send(tx, check && tx.pub_select === undefined)
    for (const sm of plan.seams) this.seam(sm.fx, prev)
    // 응답이 정한 발언 방이 섰다 — 트랙의 방을 그 방으로 맞추고 그 방의 멈춤을 다시 본다(연:RULE-PUB-HELD ③)
    if (this.st.wait === NONE && this.st.pub !== NONE) this.rooms.media.routed(this.st.pub, plan.label)
    for (const e of plan.events) this.emit(e)
    if (this.st.wait === NONE) this.settle()
  }

  /** 전환이 끝났다 — 기다리던 setSpeakingRoom() resolve(실패는 효과가 먼저 reject 했다) · 뒤에 줄 선 전환을 깨운다 */
  private settle(): void {
    this.joining?.(); this.joining = null
    const w = this.waiter; this.waiter = null
    w?.resolve()
    for (const r of this.idlers.splice(0)) r()
  }

  // ── 보낼 것 · 받은 응답 ───────────────────────────────────────────────

  private send(tx: AFF.Tx, stray: boolean): void {
    const body: Record<string, unknown> = {}
    // 방 칸마다 그 방 지금 입장의 join_id(연:RULE-ROOM-JOIN-ID)
    if (tx.pub_deselect !== undefined) { body['pub_deselect'] = tx.pub_deselect; const j = this.rooms.get(tx.pub_deselect)?.joinId; if (j) body['pub_deselect_join_id'] = j }
    if (tx.pub_select !== undefined) { body['pub_select'] = tx.pub_select; const j = this.rooms.get(tx.pub_select)?.joinId; if (j) body['pub_select_join_id'] = j }
    // 응답할 서버 — 고르는 방의 서버(같은 서버 전환이면 빼는 방과 같다) · 빼기만이면 빼는 방의 서버
    const server = this.rooms.get(tx.pub_select ?? tx.pub_deselect ?? '')?.sfuId ?? null
    // 기한 초과도 응답 실패와 같이 — 단말 값은 그대로고 서버 값은 다음 이어받기가 맞춘다(이음매 aff.resume_check · 연:RULE-TRN-REQ-ABANDON)
    this.rooms.request('AFFILIATION', body).then((r) => this.reply(r, server, stray), (e: unknown) => {
      this.enter('res', 'AFFILIATION.closed', [false, NONE, false, false, false, stray], false, e instanceof Fault ? e : closedFault('TRANSPORT'))
    })
  }

  /** 소속 응답 — 입구 res · pub_room ⊆ sub_rooms 를 깬 응답은 반영하지 않는다(server 실패) */
  private reply(r: Reply, server: string | null, stray: boolean): void {
    if (!r.ok) {
      const f = fromFailure(r.body)
      this.enter('res', `AFFILIATION.${f.code}`, [false, NONE, false, false, false, stray], false, f)
      return
    }
    const b = r.body as AffiliationRes
    if (b.pub_room !== null && !b.sub_rooms.includes(b.pub_room)) {
      this.log.error('pub_room ⊄ sub_rooms 응답 — 반영하지 않는다(서버 결함)', { pub_room: b.pub_room, sub_rooms: b.sub_rooms })
      this.enter('res', 'AFFILIATION.bad', [false, NONE, false, false, false, stray], false, new Fault({ code: 5003, name: 'AFFILIATION_INCONSISTENT', category: 'server' }))
      return
    }
    const p = b.pub_room ?? NONE
    this.enter('res', 'AFFILIATION.res', [true, p, this.onServer(this.st.pub, server), this.onServer(this.st.want, server), this.joined(p), stray])
  }

  // ── 이음매 — 받는 곳은 위가 정했다(발언권: 옛 발언 방 · 새 발언 방 · 발행: 내 트랙 전부) ─────────

  private seam(fx: AFF.SeamFx, prev: AFF.St): void {
    switch (fx) {
      case 'floor.pub_away': if (prev.pub !== NONE) this.rooms.get(prev.pub)?.floor.pubAway(); break
      case 'floor.pub_select': if (this.st.pub !== NONE) this.rooms.get(this.st.pub)?.floor.pubSelect(); break
      // 서버를 건너는 전환 ① · 발언 방이 없을 때의 고르기 — 읽는 값 here = 트랙의 서버가 고른 방(옮겨 갈 방 want — 없으면 새 발행 방 pub)의 서버가 아니다
      //   (연:RULE-AFF-SWITCH-TRACKS · 반이중은 사용자당 하나 — 20261124)
      case 'pub.move_out': {
        const tgt = this.st.want !== NONE ? this.st.want : this.st.pub
        this.rooms.media.moveOut(tgt === NONE ? null : this.rooms.get(tgt)?.sfuId ?? null)
        break
      }
      // ② · ③ — 발행 방이 섰다(새 방 · 되돌린 옛 방) · 서버를 그 방의 서버로 다시 읽는 것은 발행 몫(SDK:IMPL-PUB-API LocalTrack.server)
      case 'pub.move_in': this.rooms.media.moveIn(this.st.pub === NONE ? null : this.st.pub); break
      case 'pub.no_room': this.rooms.media.noRoom(); break
      default: {
        const missing: never = fx
        throw new Error(`이음매 표에 없는 위 이음매: ${String(missing)}`)
      }
    }
  }

  // ── 효과 표 — 낼 표면은 결합(effect)이 정한다 · 덧붙임만 여기 ─────────

  private emit(e: AB.AffEvent): void {
    switch (e) {
      case 'speakingRoom': this.events.emit('speakingRoom', this.speakingRoom); return
      case 'speakingRoomFailed': {
        // 입장(joinSelect)이 건 기다림이면 기다리는 setSpeakingRoom() 이 없다 — 이벤트만 · 실패 응답이 아니면(떠남 · 재구축 · 건너뜀 · 떠난 방) STATE_AFF_ABANDONED
        const f = this.carried ?? stateFault('STATE_AFF_ABANDONED')
        const w = this.waiter; this.waiter = null
        this.events.emit('speakingRoomFailed', f)
        w?.reject(f)
        return
      }
      default: {
        const missing: never = e
        throw new Error(`효과 표에 없는 이벤트: ${String(missing)}`)
      }
    }
  }

  // ── 읽는 값 ──────────────────────────────────────────────────────────

  /** 읽는 값 pIn — 방 r 에 지금 들어가 있다(그 방 핸들 state:'joined' · 연:AFF READS ROOM.rs) */
  private joined(r: string): boolean { return r !== NONE && this.rooms.get(r)?.st.rs === 'JOINED' }

  /** 방 a 와 방 b 가 같은 서버다(a 가 없으면 아니다) */
  private sameServer(a: string, b: string): boolean {
    return a !== NONE && this.onServer(a, this.rooms.get(b)?.sfuId ?? null)
  }

  /** 방 r 이 서버 sfuId 의 방이다 */
  private onServer(r: string, sfuId: string | null): boolean {
    return r !== NONE && sfuId !== null && this.rooms.get(r)?.sfuId === sfuId
  }
}

const show = (s: AFF.St): string => `${s.wait}:${s.pub}${s.from !== NONE ? `<${s.from}` : ''}${s.back !== NONE ? `^${s.back}` : ''}`
