// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-SRC-BLOCKS Playback(소유 = rooms · RemoteTrack) · SDK:IMPL-TRK-RECEIVE room.audio · SDK:RULE-SRC-DEVICES audioOutput · SDK:RULE-MOD-AREA-MIRROR domain/trk · model: claude-opus-5-5
// 옛 domain/media-registry.ts 의 Playback 을 옮겨 왔다 — 받는 쪽 블록이라 발행(PUB) 몫이 아니다.
import { Emitter } from '../../platform/emitter.js'
import type { Logger } from '../../platform/log.js'
import { canSetSink, documentTarget } from '../../platform/env.js'

/** play() 거절 사유 — DOMException 이름 그대로(없으면 Error) */
function rejectName(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : 'Error'
}

/** 재생 — 방 오디오 요소 · autoplay 정책 · 출력 장치 · 클라이언트 객체 하나에 하나(방 목록이 든다) */
export class Playback {
  allowed = true
  sink: string | null = null
  readonly events = new Emitter<{ audioPlayback: [boolean] }>()
  private readonly els = new Set<HTMLAudioElement>()
  private readonly rejects = new WeakMap<HTMLAudioElement, (name: string) => void>()
  /** 탭이 다시 보이면 막혔던 재생을 다시 — 세션 동안만 단다(close() 뒤 클라이언트를 붙잡지 않는다 · SDK:RULE-API-HANDLES) */
  private readonly onVisible = (): void => {
    const v = documentTarget()?.visibilityState
    this.onVisibility?.(v ?? 'unknown')
    if (v === 'visible' && !this.allowed) void this.start()
  }
  /** 문서 보임이 바뀔 때 — 진단 문서 사건(같은 리스너 하나를 함께 쓴다 · SDK:IMPL-DIAG-PROBE page_events) */
  onVisibility: ((state: string) => void) | null = null
  private watching = false

  constructor(private readonly log: Logger) {}

  watch(on: boolean): void {
    const doc = documentTarget()
    if (!doc || on === this.watching) return
    this.watching = on
    if (on) doc.addEventListener('visibilitychange', this.onVisible)
    else doc.removeEventListener('visibilitychange', this.onVisible)
  }

  /** 재생 요소는 문서에 붙인다(숨김) — 떼어 낸 요소는 탭 정책에 따라 재생이 멎는다 */
  add(el: HTMLAudioElement, onReject?: (name: string) => void): void {
    this.els.add(el)
    if (onReject) this.rejects.set(el, onReject)
    const doc = documentTarget()
    if (doc?.body && !el.isConnected) { el.hidden = true; doc.body.appendChild(el) }
    if (this.sink && canSetSink()) void (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(this.sink).catch(() => undefined)
  }

  remove(el: HTMLAudioElement): void { this.els.delete(el); try { el.pause() } catch { /* 없다 */ } el.remove() }

  /** 재생 요청 — 거절은 사유 이름 그대로 요소의 주인에게(진단 전이 — SDK:IMPL-DIAG-PROBE `rejected:<name>`) · 자동 재생 거절만 재생 허락을 내린다 */
  play(el: HTMLAudioElement): void {
    void el.play().then(() => this.mark(true), (e: unknown) => {
      const name = rejectName(e)
      this.rejects.get(el)?.(name)
      if (name === 'NotAllowedError') this.mark(false)
    })
  }

  private mark(ok: boolean): void {
    if (ok === this.allowed) return
    this.allowed = ok
    this.events.emit('audioPlayback', ok)
  }

  /** 앱이 사용자 제스처 안에서 부른다 */
  async start(): Promise<void> {
    let ok = true
    for (const el of this.els) { try { await el.play() } catch (e) { ok = false; this.rejects.get(el)?.(rejectName(e)) } }
    this.mark(ok)
  }

  /** 고른 출력이 뽑히면 기본으로 내리고 다시 꽂히면 그 장치로 되돌린다(SDK:RULE-SRC-DEVICES 명시) — 크로뮴은 다시 꽂혀도 기본에 머물고, 내려 두지 않은 요소는 같은 id 를 다시 걸어도 옮기지 않는다 · id 가 빈 칸인 목록(권한 없음)으로는 뽑혔다고 보지 않는다 */
  follow(list: readonly MediaDeviceInfo[], d: { readonly added: readonly MediaDeviceInfo[]; readonly removed: readonly MediaDeviceInfo[] }): void {
    const id = this.sink
    if (!id || !canSetSink()) return
    const has = (l: readonly MediaDeviceInfo[], want: string): boolean => l.some((x) => x.kind === 'audiooutput' && x.deviceId === want)
    const to = has(d.added, id) ? id : has(d.removed, id) && !has(list, '') ? '' : null
    if (to === null) return
    this.log.info(to ? '고른 출력이 다시 꽂혔다 — 그 장치로' : '고른 출력이 뽑혔다 — 기본으로', { device: id.slice(0, 12) })
    for (const el of this.els) void (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(to).catch((e: unknown) => this.log.warn('출력 되돌리기 실패', { err: rejectName(e) }))
  }

  async output(deviceId: string | null): Promise<void> {
    this.sink = deviceId
    if (!canSetSink()) { this.log.warn('setSinkId 가 없다 — audioOutput 은 동작하지 않는다'); return }
    for (const el of this.els) await (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(deviceId ?? '')
  }
}
