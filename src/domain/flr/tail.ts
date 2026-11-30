// author: kodeholic (powered by Claude)
// spec: SDK:RULE-FLR-TALK-TAIL · 정책:sdk.pttTailMs · model: claude-opus-5-5
// 말끝 — has_permission 에서 손을 떼면 송출을 연 채 정한 길이만큼 두고 그 뒤에 위 입구 release 를 넣는다.
import type { CState } from '../gen/floor_client.js'
import { Timer } from '../../platform/clock.js'

/** 말끝을 둘지의 사유 — on = 쥔 채 뗐다 · off = 길이 0(곧바로 놓는다) · not_holding = has_permission 밖(보낸 소리가 없다) */
export type TailWhy = 'on' | 'off' | 'not_holding'
export interface TailPlan { readonly ms: number; readonly why: TailWhy }

/** 판단 — 손 뗌 때 지금 발언권 상태와 정한 길이로 말끝 길이를 정한다(순수 함수) */
export function tailPlan(cs: CState, tailMs: number): TailPlan {
  if (tailMs <= 0) return { ms: 0, why: 'off' }
  if (cs !== 'PERM') return { ms: 0, why: 'not_holding' }
  return { ms: tailMs, why: 'on' }
}

/** 거둔 사유 — press = 다시 눌러 말을 잇는다 · left = 발언권을 나갔다(회수 · T2 · 퇴장 · 재구축 · 발언 방 옮김) · disposed = 방이 닫혔다 */
export type TailDrop = 'press' | 'left' | 'disposed'

/** 말끝 하나의 주인 — 방의 발언권(FloorCore)이 든다. 끝나면(다 보냄 · 거둠) 기다리던 release() 가 풀린다 */
export class TalkTail {
  private readonly timer: Timer
  private waiters: (() => void)[] = []

  constructor(wakeDetectMs: number) { this.timer = new Timer(wakeDetectMs) }

  get pending(): boolean { return this.timer.armed }

  /** 말끝을 건다 — ms 뒤 fire(위 입구 release) · 이미 걸려 있으면 그것이 끝나기를 기다린다(새로 늘이지 않는다) */
  hold(ms: number, fire: () => void): Promise<void> {
    const done = new Promise<void>((r) => this.waiters.push(r))
    if (!this.timer.armed) this.timer.start(ms, () => { const w = this.take(); fire(); for (const f of w) f() })
    return done
  }

  /** 거둔다 — 입구를 넣지 않고 기다리던 release() 를 푼다 · 걸린 것이 없으면 false */
  drop(): boolean {
    if (!this.timer.armed) return false
    this.timer.stop()
    for (const f of this.take()) f()
    return true
  }

  private take(): (() => void)[] {
    const w = this.waiters
    this.waiters = []
    return w
  }
}
