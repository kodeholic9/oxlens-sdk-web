// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:RULE-PLAT-PC-MODE · 연:RULE-LINK-SDP-1PC-MODE · model: claude-opus-5-5

export type PcMode = '1pc' | '2pc'

/**
 * 붙기 전 판정 — 'auto' 는 2pc(브라우저 1pc 는 answer 쪽 송신기 값을 진다 — 연:R-LINK-SDP-WE-1PC) ·
 * 앱 지정이 이긴다 · 능력표는 앱이 '1pc' 를 고를 때 보는 사실이라 여기서 읽지 않는다 · 런타임 폴백은 없다(SDK:RULE-PLAT-PC-MODE)
 */
export function decide(asked: PcMode | 'auto'): PcMode {
  return asked === 'auto' ? '2pc' : asked
}
