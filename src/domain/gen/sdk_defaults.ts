// author: kodeholic (powered by Claude)
// ★생성 파일 — context/spec/policy/keys.ts SDK_DEFAULTS 가 정본(gen/policy.mts). 값이 연 원장 · SDK 정의서에 있는 것(canon)은 여기 없다. 앱이 안 준 칸(undefined · null)은 이 값으로 채운다.
export const DEFAULTS = {
  micColdAfterMs: 30000,   // 무발화 뒤 `cold` 진입
  pttTailMs: 300,   // 손 뗀 뒤 말끝을 보내는 길이(`has_permission` 에서 송출을 연 채 두고 그 뒤에 놓는다)
  deviceAcquireTimeoutMs: 30000,   // `getUserMedia` 대기 상한(프롬프트 방치 포함)
  opusFmtpDefault: {"usedtx":1,"useinbandfec":1,"stereo":0},   // `1pc` 에서 `PeerLink` 단위로 굳는 opus `fmtp` 선호
  audioRed: true,   // 음성 RED(RFC 2198) 쓰기 — 발행 줄에 red 를 opus 앞에 두고 · 입장에 RED 수신 신고(`audio_red`)를 싣는다
  simulcastLayers: [{"rid":"l","scaleResolutionDownBy":4,"maxBitrate":160000,"maxFramerate":20,"scalabilityMode":"L1T3"},{"rid":"m","scaleResolutionDownBy":2,"maxBitrate":450000,"maxFramerate":20,"scalabilityMode":"L1T3"},{"rid":"h","scaleResolutionDownBy":1,"maxBitrate":1650000,"maxFramerate":30,"scalabilityMode":"L1T3"}],   // 카메라 시뮬캐스트 세 단 — `sendEncodings`(낮은 품질부터 `l` → `m` → `h` · 층마다 시간 층 셋)
  cameraCapture: {"width":1280,"height":720,"frameRate":30},   // 카메라 획득 제약 기본
  screenShare: {"simulcast":false,"contentHint":"detail","degradationPreference":"maintain-resolution","maxBitrate":1500000,"maxFramerate":15},   // 화면공유 발행 기본
  playoutDelayMs: null,   // 수신 지터 버퍼 목표
  silenceWindowMs: 1000,   // `silence` 판정 창
  adaptiveStreamSettleMs: 500,   // `adaptiveStream` 바뀜 묶음
  dcReopen: {"tries":3,"intervalMs":1000},   // DC 만 끊겼을 때 같은 `PeerLink` 위 재개설
  wobblyGraceMs: 2000,   // ICE `disconnected` 뒤 재시작 전 기다림
  iceRestartTimeoutMs: 5000,   // 재시작 적용 뒤 `connected` 대기
  wsProbeTimeoutMs: 2000,   // WS 점검 시한
  massJitterMs: 5000,   // 재구축 칸 첫 `ROOM_JOIN` 분산 창
  unreachableAfter: 3,   // 경로 불가 표시 문턱(회)
  wakeDetectMs: 2000,   // 깨어남 판정 문턱
  stunIntervalMs: 2500,   // 연결 확인(STUN Binding) 주기 — 직전 주기에 RTP 가 오갔을 때(Android 엔진 · 웹은 브라우저가 정한다)
  stunIdleIntervalMs: 10000,   // 대기 연결 확인 주기 — 직전 주기에 RTP 가 없었을 때(Android 엔진 · 웹은 브라우저가 정한다)
  pttMaxDelayMs: 280,   // 무전 음성 줄 수신 지터 버퍼 목표 지연 상한(Android 엔진 — NetEQ 최대 지연)
  playoutHoldMs: 30000,   // 받는 소리가 모두 멈춘 뒤 재생 장치를 잡아 두는 시간(Android 엔진)
  connectTimeoutMs: 10000,   // 미디어 연결 첫 붙기 한도 — ICE · DTLS 각각(Android 엔진 · 웹은 브라우저가 정한다)
  frameTap: true,   // 프레임 단위 측정(진단 — 송수신 인코딩 프레임 통과 변환 · 그려진 프레임)
  statsIntervalMs: 5000,   // `diagnostics.stats` 주기
  quality: {"excellent":{"lossPct":2,"rttMs":150},"good":{"lossPct":5,"rttMs":400}},   // 4단 문턱
  adaptiveStream: {"tolerance":0.9,"shortSides":[180,360]},   // 타일 크기 문턱 — 엘리먼트의 짧은 변 쪽 길이(가로 영상은 높이 · 세로 영상은 폭 · 물리 픽셀 = CSS × DPR)
} as const
