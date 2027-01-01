// author: kodeholic (powered by Claude)
// spec: SDK:RULE-FLR-ROOM-SWITCH · SDK:IMPL-FLR-BUTTON · SDK:IMPL-AFF-SPEAKING-ROOM · 연:RULE-FLR-PROC-PRESS · SDK:RULE-MOD-AREA-MIRROR domain/flr · model: claude-opus-5-6
// 지금 발언이 진행 중인 방 — 발언 방과 반이중 마이크가 사용자에 하나라 진행 중인 발언도 하나다.
import { stateFault, type Fault } from '../../platform/fault.js'

/** 방의 발언권이 여기에 내주는 것 */
export interface Presser {
  /** 이 방의 발언이 진행 중이다 — 준비 · 요청 · 말하는 중 */
  readonly engaged: boolean
  /** 발언 방이 이 방을 떠난다 — 준비를 끝낸다 */
  overtaken(): void
  /** 누를 수 있는지를 다시 낸다 */
  surface(): void
}

/** 다른 방의 발언이 진행 중이다(분류 state · details.room = 그 방) */
export const BUSY = 'STATE_SPEAKING_ROOM_BUSY'

/**
 * 클라이언트 객체에 하나 — 한 방의 발언이 진행 중이면 다른 방으로 바꾸지 못한다(SDK:RULE-FLR-ROOM-SWITCH).
 * 누름과 setSpeakingRoom 이 busy() 하나를 지난다.
 */
export class Press {
  private who: Presser | null = null
  /** 앱이 옮기는 중인 발언 방 — 누름이 시킨 전환은 그 누름이 대신한다(손을 떼면 막지 않는다) */
  private readonly heads = new Set<{ readonly room: string }>()
  private told = ''

  constructor(private readonly rooms: ReadonlyMap<string, { readonly id: string; readonly floor: Presser }>) {}

  /** 준비(arming) 중인 누름의 방 · 없으면 null */
  get at(): Presser | null { return this.who }

  /** 그 방의 누름이 준비에 들어간다 — 앞에 남은 것은 이미 손을 뗀 것뿐이다(busy 가 걸렀다) */
  take(f: Presser): void {
    const prev = this.who
    this.who = f
    if (prev !== null && prev !== f) prev.overtaken()
  }

  /** 그 방의 준비가 끝났다(입구에 닿음 · 실패 · 취소) — 이미 넘어갔으면 아무것도 하지 않는다 */
  end(f: Presser): void { if (this.who === f) this.who = null }

  /** 앱이 발언 방을 뺀다 — 준비 중이던 누름도 끝낸다 */
  drop(): void { this.who?.overtaken() }

  /** 앱이 그 방으로 옮기기 시작했다 — 끝나면 돌려준 것을 부른다 */
  head(room: string): () => void {
    const h = { room }
    this.heads.add(h)
    this.changed()
    return () => { if (this.heads.delete(h)) this.changed() }
  }

  private engaged(): string[] {
    return [...new Set([...[...this.rooms.values()].filter((r) => r.floor.engaged).map((r) => r.id), ...[...this.heads].map((h) => h.room)])]
  }

  /** 그 방으로 바꿀 수 없는 까닭 — 다른 방의 발언이 진행 중이다 · 바꿀 수 있거나 진행 중인 방이 그 방이면 null */
  busy(target: string): Fault | null {
    const on = this.engaged()
    return on.length === 0 || on.includes(target) ? null : stateFault(BUSY, { room: on[0] })
  }

  /** 진행 중인 방이 바뀌었나 다시 본다 — 바뀌었으면 방마다 누를 수 있는지를 다시 낸다 */
  changed(): void {
    const on = this.engaged().join(' ')
    if (on === this.told) return
    this.told = on
    for (const r of [...this.rooms.values()]) r.floor.surface()
  }
}
