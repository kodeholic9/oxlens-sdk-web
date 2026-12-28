// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-SRC-BLOCKS · SDK:RULE-PLAT-WEB · 연:RULE-LINK-SDP-COMMON · model: claude-opus-5-5

/** PeerConnection 구현체 — 서버는 ICE-lite host 하나라 ICE 서버가 없다 */
export function createPeerConnection(): RTCPeerConnection {
  return new RTCPeerConnection({ bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require', iceServers: [] })
}

/** 브라우저가 음성 RED 를 받을 수 있는가 — 수신 능력에 audio/red(SDK:RULE-SRC-PROFILE · 연:ROOM.op.ROOM_JOIN audio_red · context 202612/20261215a) */
export function canReceiveRed(): boolean {
  try {
    const caps = typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function' ? RTCRtpReceiver.getCapabilities('audio') : null
    return Boolean(caps?.codecs.some((c) => c.mimeType.toLowerCase() === 'audio/red'))
  } catch { return false }
}

let udpCandidate = true
let tcpCandidate = false

/** QA 스위치 — 3층 TCP 형상이 UDP 후보를 끄는 시험 수단이다. 상용 경로는 부르지 않는다(SDK:RULE-PLAT-WEB) */
export function qaSetUdpCandidate(on: boolean): void {
  udpCandidate = on
}

export function udpCandidateOn(): boolean {
  return udpCandidate
}

/** QA 스위치 — 웹의 TCP 후보는 QA 전용이다(상용 웹은 UDP 한 줄 — 연:RULE-LINK-SDP-COMMON) */
export function qaSetTcpCandidate(on: boolean): void {
  tcpCandidate = on
}

export function tcpCandidateOn(): boolean {
  return tcpCandidate
}

if (typeof globalThis !== 'undefined') {
  const g = globalThis as unknown as { __qaSetUdpCandidate?: (on: boolean) => void; __qaSetTcpCandidate?: (on: boolean) => void }
  g.__qaSetUdpCandidate = qaSetUdpCandidate
  g.__qaSetTcpCandidate = qaSetTcpCandidate
}

/** 수신 지연 손잡이 — 표준 jitterBufferTarget, 없으면 playoutDelayHint, 둘 다 없으면 못 건다(SDK:RULE-PLAT-WEB) */
export function setPlayoutDelay(receiver: RTCRtpReceiver, ms: number | null): boolean {
  const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number | null }
  if ('jitterBufferTarget' in r) { if ((r.jitterBufferTarget ?? null) !== ms) r.jitterBufferTarget = ms; return true }
  const h = r as { playoutDelayHint?: number | null }
  if ('playoutDelayHint' in h) { const s = ms === null ? null : ms / 1000; if ((h.playoutDelayHint ?? null) !== s) h.playoutDelayHint = s; return true }
  return false
}

const DD_URI = 'https://aomediacodec.github.io/av1-rtp-spec/#dependency-descriptor-rtp-header-extension'

/** 발행 video 트랜시버가 dependency-descriptor 를 협상하게 켠다 — Chrome 은 기본이 stopped 라 offer 에 싣지 않는다(실측 Chrome 153 · H264 시간 층은 DD 로만 서버에 닿는다 — 연:PUB.op.PUBLISH_TRACKS dd_extmap_id) · 표준 RTP Header Extension Control · API 가 없거나 거부하면 그대로(시간 층만 못 고른다) */
export function enableDependencyDescriptor(tr: RTCRtpTransceiver): boolean {
  const t = tr as RTCRtpTransceiver & { getHeaderExtensionsToNegotiate?: () => { uri: string; direction: string }[]; setHeaderExtensionsToNegotiate?: (x: { uri: string; direction: string }[]) => void }
  if (!t.getHeaderExtensionsToNegotiate || !t.setHeaderExtensionsToNegotiate) return false
  try {
    const list = t.getHeaderExtensionsToNegotiate()
    if (!list.some((e) => e.uri === DD_URI && e.direction === 'stopped')) return list.some((e) => e.uri === DD_URI)
    t.setHeaderExtensionsToNegotiate(list.map((e) => (e.uri === DD_URI ? { ...e, direction: 'sendrecv' } : e)))
    return true
  } catch {
    return false
  }
}

/** 트랙 하나를 엘리먼트에 붙일 스트림 — 수신 트랙 장착 · 수신 오디오 재생(SDK:IMPL-SRC-BLOCKS Playback) */
export function streamOf(t: MediaStreamTrack): MediaStream {
  return new MediaStream([t])
}
