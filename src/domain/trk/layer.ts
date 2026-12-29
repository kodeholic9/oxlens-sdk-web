// author: kodeholic (powered by Claude)
// spec: SDK:RULE-API-APP-WINS 받을 레이어 · 연:RULE-SUB-LAYER-PROC · 연:SUB.op.SUBSCRIBE_LAYER · SDK:RULE-MOD-AREA-MIRROR domain/trk · model: claude-opus-5-6

/** 레이어 칸 — 준 칸만 · null = 그 칸을 지워 자동으로 */
export interface LayerAsk { readonly spatial?: number | null; readonly temporal?: number | null; readonly paused?: boolean | null; readonly priority?: number | null }
/** 적어 둔 칸(앱의 것 · 자동의 것) — 정한 칸만 있다 */
export interface LayerCell { readonly spatial?: number; readonly temporal?: number; readonly paused?: boolean; readonly priority?: number }
/** SUBSCRIBE_LAYER 대상 하나 — 생략한 칸은 안 바꾼다 */
export interface LayerTarget extends LayerCell { readonly track_id: string }
/** 그 트랙의 가장 높은 단 — scalability(L{공간}T{시간}) · 없으면 null(레이어를 고를 수 없다) */
export interface LayerTop { readonly spatial: number; readonly temporal: number }

const FIELDS = ['spatial', 'temporal', 'paused', 'priority'] as const
/** 서버가 새 구독에 두는 우선순위(연:SUB.op.SUBSCRIBE_LAYER priority) */
const PRIORITY = 128
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.floor(v)))

export function topOf(scalability: string | undefined): LayerTop | null {
  const m = /^L(\d+)T(\d+)/.exec(scalability ?? '')
  return m ? { spatial: Number(m[1]) - 1, temporal: Number(m[2]) - 1 } : null
}

/** 준 칸을 얹는다 — null 이면 지운다 */
export function writeCell(was: LayerCell | undefined, v: LayerAsk): LayerCell {
  const o: Record<string, unknown> = { ...(was ?? {}) }
  for (const f of FIELDS) { const x = v[f]; if (x === null) delete o[f]; else if (x !== undefined) o[f] = x }
  return o as LayerCell
}

/** 적은 것을 되돌린다 — 준 칸 가운데 지금도 그때 적은 값인 것만 이전 값으로(그 뒤에 앱이 또 적은 칸은 그대로다) */
export function undoCell(now: LayerCell, o: { readonly was: LayerCell; readonly wrote: LayerCell; readonly given: LayerAsk }): LayerCell {
  const out: Record<string, unknown> = { ...now }
  for (const f of FIELDS) {
    if (o.given[f] === undefined || now[f] !== o.wrote[f]) continue
    if (o.was[f] === undefined) delete out[f]; else out[f] = o.was[f]
  }
  return out as LayerCell
}

/** 낼 값 — 멈춤 → 앱 → 자동 → 기본값 · 멈춘 동안은 받지 않는다 하나뿐이다(다른 칸은 되돌릴 때 · SDK:RULE-TRK-RECV-PAUSE) · 화질은 앱과 자동 가운데 낮은 단(범위 밖은 자른다) · priority 1~255(SDK:RULE-API-APP-WINS) */
export function layerOf(o: { hold: boolean; app: LayerCell; auto: LayerCell }, top: LayerTop | null): LayerCell {
  const { hold, app, auto } = o
  if (hold) return { paused: true }
  const out: { -readonly [K in keyof LayerCell]: LayerCell[K] } = { paused: app.paused ?? auto.paused ?? false, priority: clamp(app.priority ?? auto.priority ?? PRIORITY, 1, 255) }
  if (top) {
    const low = (f: 'spatial' | 'temporal'): number => Math.min(clamp(app[f] ?? top[f], 0, top[f]), clamp(auto[f] ?? top[f], 0, top[f]))
    out.spatial = low('spatial')
    out.temporal = low('temporal')
  }
  return out
}

/** 보낼 칸 — given(이번에 준 칸) · 서버가 아는 값(sent)과 다른 칸 · 냈지만 서버가 아직 아는지 모르는 칸(unsure) */
export function layerDue(want: LayerCell, sent: LayerCell | undefined, unsure: LayerCell | undefined, given: LayerAsk, top: LayerTop | null): LayerCell {
  const known: LayerCell = { ...layerOf({ hold: false, app: {}, auto: {} }, top), ...(sent ?? {}) }
  const out: Record<string, unknown> = {}
  for (const f of FIELDS) {
    if (want[f] === undefined) continue
    if (given[f] !== undefined || want[f] !== known[f] || unsure?.[f] !== undefined) out[f] = want[f]
  }
  return out as LayerCell
}
