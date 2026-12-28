// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-API-SUSPEND · 연:RULE-PUB-HELD · SDK:RULE-SRC-SEIZED · SDK:IMPL-SRC-BLOCKS enabled 판정 · SDK:RULE-MOD-AREA-MIRROR domain/room · model: claude-opus-5-6
import type { Fault } from '../../platform/fault.js'

/** 막는 멈춤 — 전체 · 방 · 없음(null) */
export type Hold = 'client' | 'room' | null

/** 그 방에서 지금 내보내고 들려도 되나 — 재생 · 받기 · 누름 · 송출이 읽는 판정 하나(순수 함수) · 멈춤 값은 전체 하나와 방마다 하나뿐이다 */
export function holdOf(client: boolean, room: boolean): Hold {
  return client ? 'client' : room ? 'room' : null
}

/** 내보내지 않는 까닭 — 열려 있으면 null */
export type OutBlock = 'muted' | 'taken' | 'client' | 'room' | null

/** 트랙의 enabled 를 켜도 되나 — 앱의 음소거 · 뺏김 · 멈춤이 모두 아닐 때만(순수 함수) · hold = 그 트랙이 흐르는 방들의 멈춤 ·
 *  음소거는 전이중에만 적용한다 — 반이중(half)의 송출은 발언권 게이트가 정한다(SDK:RULE-PUB-DUPLEX-SWITCH) */
export function outBlock(o: { readonly muted: boolean; readonly half: boolean; readonly taken: boolean; readonly hold: Hold }): OutBlock {
  return o.hold ?? (o.taken ? 'taken' : o.muted && !o.half ? 'muted' : null)
}

/** 기다리는 되돌림들 — 다시 멈추거나 세션이 끝나면 그 사실로 끝난다 */
export class Restores {
  private readonly open = new Set<(f: Fault) => void>()

  run(work: Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.open.add(reject)
      work.then(resolve, reject).finally(() => this.open.delete(reject))
    })
  }

  cancel(f: Fault): void {
    for (const reject of [...this.open]) reject(f)
    this.open.clear()
  }
}
