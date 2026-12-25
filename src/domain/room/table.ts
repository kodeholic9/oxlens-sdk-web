// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-ROOM-API join · SDK:IMPL-AFF-SPEAKING-ROOM · SDK:RULE-MOD-AREA-MIRROR domain/room · SDK:RULE-PLAT-WEB-MIC-FIRST 앞 마이크 · model: claude-opus-5-5
// 옛 domain/session.ts 의 방 부분(join · dropRoom)을 옮겨 왔다.
import type { Core } from '../ses/core.js'
import type { RoomSnapshot } from '../../internal/wire/ws.js'
import * as ROOM from '../gen/room_client.js'
import type { Reply } from '../../internal/ses/signaling.js'
import { RoomCore, type JoinOptions } from './core.js'
import { AffCore } from '../aff/core.js'
import { Playback } from '../trk/playback.js'
import type { MediaRegistry } from '../pub/registry.js'

/** 클라이언트 객체 하나의 방 목록 — 소속(발언 방)은 방 목록 위에 하나다 */
export class RoomTable extends Map<string, RoomCore> {
  readonly aff: AffCore
  /** 받는 오디오 재생 — 방 전부가 한 재생을 쓴다(SDK:IMPL-SRC-BLOCKS Playback = rooms · RemoteTrack) */
  readonly playback: Playback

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
    if (joined.mode === 'talk' && !joined.joinSel && this.aff.speakingRoom !== roomId) await this.aff.setSpeakingRoom(roomId).catch(() => undefined)
    return joined
  }

  /** 이어받은 스냅샷에 있는데 이쪽에는 없는 방(끊긴 동안 나갔다) — 위가 퇴장을 다시 보내라고 한다(연:ROOM.C.NONE.resume_orphan) */
  orphan(roomId: string, s: RoomSnapshot): void {
    const step = ROOM.resumeSnap(ROOM.initial(), true, s.version.seq, this.core.epochs.id(s.version.epoch))
    if (!step) return
    this.record('ROOM', roomId, step.s.rs, step.s.rs, step.label, 'RESUME.snapshot')
    for (const tx of step.out) if (tx.ws === 'ROOM_LEAVE') this.core.sig.request('ROOM_LEAVE', { room_id: roomId }).catch(() => undefined)
  }

  drop(room: RoomCore): void {
    if (this.get(room.id) === room) this.delete(room.id)
    if (this.size === 0) this.core.media.closeLead('no_room')
  }

  // ── 소속(AFF)이 방 목록을 지나 쓰는 것 — 소속은 세션 영역을 부르지 않는다(may_use) ─────

  untilActive(): Promise<void> { return this.core.untilActive() }

  /** 발행 무리 — 소속 이음매 pub.move_out · pub.move_in 이 닿는 곳(AFF → PUB) */
  get media(): MediaRegistry { return this.core.media }

  /** 소속 요청 — AFFILIATION */
  request(op: 'AFFILIATION', body: Record<string, unknown>): Promise<Reply> { return this.core.sig.request(op, body) }

  record(layer: string, key: string, from: string, to: string, label: string, cause: string): void { this.core.record(layer, key, from, to, label, cause) }
  impossible(layer: string, key: string, from: string, entry: string): void { this.core.impossible(layer, key, from, entry) }
}
