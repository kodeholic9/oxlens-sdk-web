// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-TRK-RECEIVE 구독 입구 표 · 연:RULE-SUB-READY-PROC · 연:RULE-SUB-LAYER-PROC · SDK:RULE-TRK-RECV-PAUSE 앱의 멈춤 · SDK:RULE-API-APP-WINS 받을 레이어 · SDK:RULE-MOD-AREA-MIRROR domain/trk(SUB 는 TRK 로 접힌다) · model: claude-opus-5-5
import * as SUB from '../gen/sub_client.js'
import * as UB from '../gen/sub_binding.js'
import { Fault, fromFailure, closedFault } from '../../platform/fault.js'
import { expired } from '../../internal/ses/signaling.js'
import type { RoomCore } from '../room/core.js'
import { layerDue, layerOf, undoCell, writeCell, type LayerAsk, type LayerCell, type LayerTarget, type LayerTop } from './layer.js'

/** 입구 표의 입구 — 위 결합(sub_binding)의 ENTRY 열쇠 그대로 */
export type SubEntry = keyof typeof UB.ENTRY
type Args<K extends SubEntry> = (typeof UB.ENTRY)[K] extends (s: SUB.St, ...a: infer A) => unknown ? A : never

/** 낸 값을 아는 데 드는 트랙 사실 — 가장 높은 단 · 영상인가(방의 멈춤은 영상만 멈춘다) */
export interface LayerFacts { readonly top: LayerTop | null; readonly video: boolean }

interface Waiter { resolve: () => void; reject: (f: Fault) => void }
/** 앱이 부른 것 하나 — 실패하면 준 칸을 부르기 전 값으로 되돌린다(SDK:RULE-API-SET-FAIL) */
interface AppAsk { readonly id: string; was: LayerCell; readonly wrote: LayerCell; readonly given: LayerAsk }

/**
 * 방 하나의 구독 — 위가 지은 구독 상태기 하나(방마다 · READY 는 방 단위).
 * 절차는 위가 정한다 — 여기는 입구 표 · 효과 표 · 보낼 것(READY · SUBSCRIBE_LAYER) · 이음매(sdp.rebuild) 집행만.
 */
export class Subscription {
  st: SUB.St = SUB.initial()
  private readyFault: Fault | null = null
  private queue = new Map<string, LayerTarget>()
  private waiters: Waiter[] = []
  private asks: AppAsk[] = []
  /** 답을 기다리는 앱의 호출 — 앞의 것이 실패하면 뒤의 것이 돌아갈 값도 고친다 */
  private readonly open = new Set<AppAsk>()
  /** 받을 레이어의 칸 — 쓰는 이마다 하나(SDK:RULE-API-APP-WINS) · 앱 조작만 · adaptiveStream 만 · 서버에 낸 값 */
  private readonly app = new Map<string, LayerCell>()
  private readonly auto = new Map<string, LayerCell>()
  private readonly sent = new Map<string, LayerCell>()
  /** 냈지만 서버가 아직 아는지 모르는 칸 — 구독을 새로 받았거나 요청이 닿았는지 모른다 · 다시 내면 sent 로 간다 */
  private readonly unsure = new Map<string, LayerCell>()

  constructor(private readonly room: RoomCore, private readonly facts: (id: string) => LayerFacts) {}

  /** 입구 하나 — 위 결합 ENTRY 를 지나 한 걸음 · plan() 의 목록대로 직접 한다 */
  enter<K extends SubEntry>(name: K, cause: string, args: Args<K>): void {
    const f = UB.ENTRY[name] as unknown as (s: SUB.St, ...a: Args<K>) => SUB.Step
    const prev = this.st
    const plan = UB.plan(f(this.st, ...args))
    this.st = plan.state
    this.room.record('SUB', this.room.id, prev.ready, this.st.ready, plan.label, cause)
    for (const tx of plan.send) {
      if (tx.ws === 'READY') this.sendReady()
      else if (tx.ws === 'SUBSCRIBE_LAYER') this.flushLayers()
    }
    for (const sm of plan.seams) if (sm.fx === 'sdp.rebuild') this.room.link?.renego()
    for (const e of plan.events) if (e === 'error') this.room.events.emit('error', this.readyFault ?? new Fault({ code: 5003, name: 'READY_FAILED' }))
  }

  /** READY — 그 협상에 쓴 배정표의 차례를 싣는다(연:RULE-SUB-READY-PROC) · 연결 상태기가 직접 내기도 한다 */
  sendReady(): void {
    const arev = this.room.link?.sdpArev ?? 0
    this.room.request('READY', { room_id: this.room.id, arev }).then((r) => {
      if (this.room.closed) return
      this.readyFault = r.ok ? null : fromFailure(r.body)
      this.enter('readyRes', r.ok ? 'READY.res' : 'READY.fail', [{ part: r.ok ? 'res' : 'fail' }])
    }, (e: unknown) => { if (expired(e) && !this.room.closed) this.sendReady() })
  }

  /** 앱이 받을 레이어를 정했다 — 앱 칸에 적고 준 칸은 늘 낸다 · 내 요청이라 실패는 reject · 멈춘 동안은 적기만(되돌릴 때 낸다 · SDK:RULE-TRK-RECV-PAUSE) */
  setLayer(id: string, v: LayerAsk): Promise<void> {
    const was = this.app.get(id) ?? {}
    const wrote = writeCell(was, v)
    this.app.set(id, wrote)
    if (this.room.hold !== null) return Promise.resolve()
    this.put(id, this.due(id, v))
    const a: AppAsk = { id, was, wrote, given: v }
    this.asks.push(a)
    this.open.add(a)
    return this.ask('app')
  }

  /** adaptiveStream 이 정했다 — 자동 칸에 적는다 · 낼 값이 그대로면(앱이 정한 칸) 내지 않는다 */
  adapt(id: string, v: LayerAsk): Promise<void> {
    this.auto.set(id, writeCell(this.auto.get(id), v))
    if (this.room.hold !== null || !Object.keys(this.due(id)).length) return Promise.resolve()
    this.put(id, this.due(id, v))
    return this.ask('adaptive')
  }

  /** 트랙마다 마지막으로 낸 요청의 값(줄 없음 판정 · probe sub_tracks) */
  lastAsked(id: string): LayerCell | undefined {
    const sent = this.sent.get(id)
    const unsure = this.unsure.get(id)
    return sent || unsure ? { ...unsure, ...sent } : undefined
  }

  /** 그 트랙이 목록에서 빠졌다 — 서버의 값도 그 보기도 끝났다 · 앱이 정한 것은 방에 있는 동안 남는다 */
  gone(id: string): void { this.auto.delete(id); this.sent.delete(id); this.unsure.delete(id) }

  /** 이 방 구독을 새로 받았다 — 서버가 낸 값을 아는지 모른다 · 낸 것을 한 번 다시 낸다 */
  forget(): void { for (const id of [...this.sent.keys()]) this.doubt(id) }

  private doubt(id: string): void {
    this.unsure.set(id, this.lastAsked(id) ?? {})
    this.sent.delete(id)
  }

  /** 트랙마다 낼 값을 서버가 아는 값에 맞춘다 — 멈춤 · 되돌림 · 새로 받은 구독 · 새로 온 트랙 */
  follow(ids: readonly string[], cause: string): void {
    if (this.room.st.rs !== 'JOINED') return
    const due = ids.map((id) => [id, this.due(id)] as const).filter(([, v]) => Object.keys(v).length)
    if (!due.length) return
    for (const [id, v] of due) this.put(id, v)
    this.enter('layer', cause, [])
  }

  private due(id: string, given: LayerAsk = {}): LayerCell {
    const { top, video } = this.facts(id)
    const want = layerOf({ hold: video && this.room.hold !== null, app: this.app.get(id) ?? {}, auto: this.auto.get(id) ?? {} }, top)
    return layerDue(want, this.sent.get(id), this.unsure.get(id), given, top)
  }

  private put(id: string, v: LayerCell): void {
    this.sent.set(id, { ...this.sent.get(id), ...v })
    const left = Object.entries(this.unsure.get(id) ?? {}).filter(([f]) => !(f in v))
    if (left.length) this.unsure.set(id, Object.fromEntries(left)); else this.unsure.delete(id)
    this.queue.set(id, { ...(this.queue.get(id) ?? {}), ...v, track_id: id })
  }

  private ask(cause: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject })
      this.enter('layer', cause, [])
    })
  }

  private flushLayers(): void {
    const targets = [...this.queue.values()]
    this.queue.clear()
    const waiters = this.waiters.splice(0)
    const asks = this.asks.splice(0)
    if (!targets.length) { for (const a of asks) this.open.delete(a); for (const w of waiters) w.resolve(); return }
    const fail = (f: Fault): void => {
      this.failed(targets, asks)
      for (const w of waiters) w.reject(f)
    }
    this.room.request('SUBSCRIBE_LAYER', { room_id: this.room.id, targets }).then((r) => {
      if (!this.room.closed) this.enter('layerRes', r.ok ? 'SUBSCRIBE_LAYER.res' : 'SUBSCRIBE_LAYER.fail', [])
      if (!r.ok) { fail(fromFailure(r.body)); return }
      for (const a of asks) this.open.delete(a)
      for (const w of waiters) w.resolve()
    }, (e: unknown) => fail(e instanceof Fault ? e : closedFault('TRANSPORT')))
  }

  /** 낸 요청이 실패했다 — 서버가 적용했는지 모른다(다음 변화나 이어받기가 다시 낸다) · 앱이 부른 것은 그 뒤에 또 적지 않은 칸만 이전 값으로(SDK:RULE-API-SET-FAIL) */
  private failed(targets: readonly LayerTarget[], asks: readonly AppAsk[]): void {
    for (const t of targets) this.doubt(t.track_id)
    for (const a of asks) {
      this.open.delete(a)
      this.app.set(a.id, undoCell(this.app.get(a.id) ?? {}, a))
      for (const b of this.open) if (b.id === a.id) b.was = undoCell(b.was, a)
    }
  }
}
