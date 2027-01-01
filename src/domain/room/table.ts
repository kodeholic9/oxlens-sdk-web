// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-ROOM-API join · SDK:IMPL-AFF-SPEAKING-ROOM · SDK:RULE-MOD-AREA-MIRROR domain/room · SDK:RULE-PLAT-WEB-MIC-FIRST 앞 마이크 · SDK:RULE-API-SUSPEND 전체 멈춤 · model: claude-opus-5-5
// 옛 domain/session.ts 의 방 부분(join · dropRoom)을 옮겨 왔다.
import type { Core } from '../ses/core.js'
import type { RoomSnapshot } from '../../internal/wire/ws.js'
import * as ROOM from '../gen/room_client.js'
import type { Reply } from '../../internal/ses/signaling.js'
import { RoomCore, type JoinOptions } from './core.js'
import { AffCore } from '../aff/core.js'
import { Press } from '../flr/press.js'
import { Playback } from '../trk/playback.js'
import { closedFault, stateFault } from '../../platform/fault.js'
import { Restores } from './hold.js'
import type { MediaRegistry } from '../pub/registry.js'

/** 클라이언트 객체 하나의 방 목록 — 소속(발언 방)은 방 목록 위에 하나다 */
export class RoomTable extends Map<string, RoomCore> {
  readonly aff: AffCore
  /** 지금 발언이 진행 중인 방 — 사용자에 하나(SDK:RULE-FLR-ROOM-SWITCH) */
  readonly press = new Press(this)
  /** 받는 오디오 재생 — 방 전부가 한 재생을 쓴다(SDK:IMPL-SRC-BLOCKS Playback = rooms · RemoteTrack) */
  readonly playback: Playback
  /** 전체 멈춤 — 방마다의 것은 RoomCore 가 든다(SDK:RULE-API-SUSPEND) */
  suspended = false
  private readonly restores = new Restores()

  constructor(private readonly core: Core) {
    super()
    this.aff = new AffCore(this, core.book.scope('aff'))
    this.playback = new Playback(core.book.scope('playback'))
  }

  async join(roomId: string, opts: JoinOptions): Promise<RoomCore> {
    await this.core.untilActive()
    const live = this.get(roomId)
    // 살아 있는 Room 이면 그것을 — 재구축이 내려 다시 들어갈 방(rs NONE · want)도 살아 있다(SDK:RULE-API-HANDLES · 옛 핸들이 joining 에 굳지 않게)
    if (live && (live.st.rs !== 'NONE' || live.st.want)) return live.joined()
    // 받는 소리보다 마이크를 먼저 — 입장 요청 전에 앞 마이크(SDK:RULE-PLAT-WEB-MIC-FIRST)
    await this.core.media.openLead()
    const room = new RoomCore(this.core, roomId, opts)
    this.set(roomId, room)
    const joined = await room.start()
    // select:false 로 들어간 talk 입장 — 입장 뒤 소속 전환으로 옮긴다 · 전환이 실패해도 입장은 그대로(speakingRoomFailed 로 안다 · 연:RULE-ROOM-JOIN-START 2)
    if (joined.mode === 'talk' && !joined.joinSel && this.aff.speakingRoom !== roomId) await this.aff.afterJoin(roomId)
    return joined
  }

  /** 이어받은 스냅샷에 있는데 이쪽에는 없는 방(끊긴 동안 나갔다) — 위가 퇴장을 다시 보내라고 한다(연:ROOM.C.NONE.resume_orphan) */
  orphan(roomId: string, s: RoomSnapshot): void {
    const step = ROOM.resumeSnap(ROOM.initial(), true, s.version.seq, this.core.epochs.id(s.version.epoch))
    if (!step) return
    this.record('ROOM', roomId, step.s.rs, step.s.rs, step.label, 'RESUME.snapshot')
    for (const tx of step.out) if (tx.ws === 'ROOM_LEAVE') this.core.sig.request('ROOM_LEAVE', { room_id: roomId }).catch(() => undefined)
  }

  // ── 전체 멈춤 · 되돌림(SDK:RULE-API-SUSPEND) — 접속하지 않은 동안은 받지 않는다 ─────

  suspend(): void {
    this.needSession()
    if (this.suspended) return
    this.setSuspended(true, 'app')
    const f = stateFault('STATE_SUSPENDED')
    this.restores.cancel(f)
    for (const r of this.values()) r.restores.cancel(f)
    this.holdChanged([...this.values()], 'client.suspend')
  }

  async restore(): Promise<void> {
    this.needSession()
    if (this.suspended) this.setSuspended(false, 'app')
    const rooms = [...this.values()]
    this.holdChanged(rooms, 'client.restore')
    await this.restores.run(this.bring(rooms, null))
  }

  /** 멈춤이 바뀌었다 — 보내는 것부터 막고(단말에서 바로) 누름 · 받는 것이 같은 판정을 다시 읽는다 */
  holdChanged(rooms: readonly RoomCore[], cause: string): void {
    this.media.syncOut(cause)
    for (const r of rooms) r.holdChanged()
  }

  /** 푼 방에서 켜 둔 것이 다시 나가고 들릴 때까지 — 못 한 단계의 사실 하나로 끝난다(접속 → 연결 → 장치) · 장치는 먼저 열기 시작한다 · only = 그 방만(null = 전체) */
  async bring(rooms: readonly RoomCore[], only: RoomCore | null): Promise<void> {
    if (only && only.hold !== null) return
    const to = only?.id ?? null
    const devices = this.media.reopen(to)
    // 기다리는 사이 접속 · 연결이 다시 끊겼으면 처음부터 — 모두 선 순간에만 나간다
    do {
      await this.core.untilActive()
      const lost = (await Promise.all(rooms.filter((r) => r.standing).map((r) => r.settled()))).find((f) => f !== null)
      if (lost) throw lost
      await this.aff.idle()
      await this.media.resent(to)
    } while (this.core.ses.cs !== 'ACTIVE' || rooms.some((r) => r.standing && r.media !== 'up'))
    const dev = await devices
    if (dev) throw dev
  }

  /** 세션이 끝났다 — 다음 접속은 멈추지 않은 채 시작한다 · 기다리던 되돌림은 closed */
  forgetHold(): void {
    if (this.suspended) this.setSuspended(false, 'session_end')
    this.restores.cancel(closedFault('CLOSED'))
  }

  private setSuspended(on: boolean, cause: string): void {
    this.suspended = on
    this.record('ROOM', 'client', on ? 'open' : 'suspended', on ? 'suspended' : 'open', 'SDK.hold', cause)
  }

  private needSession(): void { if (this.core.ses.cs === 'DISCONNECTED') throw closedFault('CLOSED') }

  drop(room: RoomCore): void {
    if (this.get(room.id) === room) this.delete(room.id)
    if (this.size === 0) this.core.media.closeLead('no_room')
  }

  // ── 소속(AFF)이 방 목록을 지나 쓰는 것 — 소속은 세션 영역을 부르지 않는다(may_use) ─────

  untilActive(): Promise<void> { return this.core.untilActive() }
  /** 세션이 붙어 있다 */
  get active(): boolean { return this.core.ses.cs === 'ACTIVE' }

  /** 발행 무리 — 소속 이음매 pub.move_out · pub.move_in 이 닿는 곳(AFF → PUB) */
  get media(): MediaRegistry { return this.core.media }

  /** 소속 요청 — AFFILIATION */
  request(op: 'AFFILIATION', body: Record<string, unknown>): Promise<Reply> { return this.core.sig.request(op, body) }

  record(layer: string, key: string, from: string, to: string, label: string, cause: string): void { this.core.record(layer, key, from, to, label, cause) }
  impossible(layer: string, key: string, from: string, entry: string): void { this.core.impossible(layer, key, from, entry) }
}
