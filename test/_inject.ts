// author: kodeholic (powered by Claude)
// spec: SDK:IMPL-LINK-PROJECTION 실행 중 불변식 점검 · model: claude-opus-5-5
// 시험이 상태를 직접 넣는 자리 — ★넣은 것을 원장에 적는다(SDK.reset · SDK.link_new). 점검기(「전이는 출입구 경유」)가 그 주입을 결함으로 세지 않게,
// 그리고 주입이 원장에 드러나게(가리지 않는다). 제품 코드는 이 길을 쓰지 않는다.

import { LocalCore } from '../src/domain/pub/local.js'
import type { MediaRegistry } from '../src/domain/pub/registry.js'

type Rec = { record?: (layer: string, key: string, from: string, to: string, label: string, cause: string) => void }

/** 발언권 상태를 직접 넣는다 — 그 방 원장에 SDK.reset */
export function injectFloor(floor: unknown, patch: Record<string, unknown>): void {
  const f = floor as { st: { cs: string }; room?: Rec & { id: string } }
  const prev = f.st.cs
  f.st = { ...f.st, ...patch } as typeof f.st
  f.room?.record?.('FLR', f.room.id, prev, f.st.cs, 'SDK.reset', 'test')
}

/** 연결 상태를 직접 넣는다 — 그 연결 원장에 SDK.reset */
export function injectLink(link: unknown, patch: Record<string, unknown>): void {
  const l = link as { st: { ls: string }; server?: string; core?: Rec }
  const prev = l.st.ls
  l.st = { ...l.st, ...patch } as typeof l.st
  l.core?.record?.('LINK', l.server ?? '', prev, l.st.ls, 'SDK.reset', 'test')
}

/** 연결을 표에 직접 넣는다 — SDK.link_new(adopt 를 거치지 않는 시험 틀) */
export function putLink(core: unknown, key: string, link: unknown): void {
  const c = core as Rec & { links: Map<string, unknown> }
  c.links.set(key, link)
  const ls = (link as { st?: { ls?: string } }).st?.ls ?? '-'
  c.record?.('LINK', key, ls, ls, 'SDK.link_new', 'test')
}

/** SDK 가 이미 쥔 장치로 트랙을 세운다 — 켜기를 거치지 않는 시험 틀(장치의 주인이 연 뒤와 같은 자리) */
export function holding(media: unknown, kind: 'audio' | 'video', source: 'microphone' | 'camera', dev: unknown): LocalCore {
  const t = new LocalCore(media as MediaRegistry, kind, source, null, {})
  t.device.track = dev as MediaStreamTrack
  t.starting = false
  void t.seat(dev as MediaStreamTrack, 'test')
  return t
}
