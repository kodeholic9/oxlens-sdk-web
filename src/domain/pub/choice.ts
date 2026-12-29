// author: kodeholic (powered by Claude)
// spec: SDK:RULE-API-APP-WINS 장치 고르기 · SDK:RULE-SRC-DEVICES 명시 · SDK:RULE-SRC-PROFILE 영상 캡처 · SDK:RULE-SRC-SEIZED · SDK:RULE-MOD-AREA-MIRROR domain/pub · model: claude-opus-5-6
import type { FacingMode, TrackOptions } from './local.js'

/** 고른 장치 — deviceId 와 카메라 방향. 앱의 명시 선택이자 createClient 의 기본값 꼴이다(빈 것 = 고르지 않았다) */
export interface Choice { readonly deviceId?: string; readonly facingMode?: FacingMode }

/** 켜는 옵션에서 앱이 고른 장치 — 고르지 않았으면 null */
export function choiceIn(o: TrackOptions): Choice | null {
  const deviceId = o.deviceId ?? o.capture?.deviceId
  const facingMode = o.facingMode ?? o.capture?.facingMode
  return deviceId || facingMode ? { ...(deviceId ? { deviceId } : {}), ...(facingMode ? { facingMode } : {}) } : null
}

/** 뒤에 고른 것이 이긴다 — 장치를 주면 방향은 그 장치가 없을 때 쓸 값으로 남고 · 방향만 주면 앞서 고른 장치는 지운다 · 없음(null)이면 그대로 */
export function choose(was: Choice, given: Choice | null): Choice {
  if (given === null) return was
  const facingMode = given.facingMode ?? was.facingMode
  return { ...(given.deviceId ? { deviceId: given.deviceId } : {}), ...(facingMode ? { facingMode } : {}) }
}

/** 같은 것을 골랐나 */
export function sameChoice(a: Choice, b: Choice): boolean { return a.deviceId === b.deviceId && a.facingMode === b.facingMode }

/** 열 장치 — 앱이 고른 것 → 쥐고 있던 장치(자동) → createClient 의 기본값 · 고른 장치가 지금 없으면 쥐고 있던 것으로 잇는다 ·
 *  장치 없이 방향만 정했으면 기본 장치를 쓰지 않는다(SDK:RULE-API-APP-WINS) */
export function openWith(o: { choice: Choice; held: string | undefined; base: Choice; present: (deviceId: string) => boolean }): Choice {
  const { choice, held, base } = o
  const picked = choice.deviceId !== undefined && (held === undefined || o.present(choice.deviceId)) ? choice.deviceId : held
  const deviceId = picked ?? (choice.facingMode ? undefined : base.deviceId)
  const facingMode = choice.facingMode ?? base.facingMode
  return { ...(deviceId ? { deviceId } : {}), ...(facingMode ? { facingMode } : {}) }
}

/** 다시 켜기에 준 옵션을 그 트랙의 것 위에 얹는다 — 고른 장치는 따로(choose) · 발행 때 굳는 것(시뮬캐스트 · 코덱)은 바꾸지 못한다 */
export function mergeOptions(was: TrackOptions, given: TrackOptions): { opts: TrackOptions; ignored: string[] } {
  const { deviceId: _d, facingMode: _f, simulcast, capture, encoding, ...rest } = given
  const { codec, ...enc } = encoding ?? {}
  const ignored = [...(simulcast !== undefined && simulcast !== (was.simulcast ?? false) ? ['simulcast'] : []), ...(codec !== undefined && codec !== was.encoding?.codec ? ['codec'] : [])]
  return { opts: { ...was, ...rest, ...(capture ? { capture: { ...was.capture, ...capture } } : {}), ...(encoding ? { encoding: { ...was.encoding, ...enc } } : {}) }, ignored }
}
