# oxlens-sdk-web — OxLens 웹 클라이언트 SDK

브라우저에서 [OxLens SFU](https://github.com/kodeholic9/oxlens-sfu) 에 붙는 TypeScript SDK 다. 무전(PTT — 발언권 · 다방 청취)과 화상회의(전이중 · 시뮬캐스트)를 한 클라이언트로 쓴다.
*Browser SDK for the OxLens SFU — push-to-talk and video conferencing. The documents are in Korean.*

라이선스: Apache-2.0 · 판: `1.0.0-alpha` — 아직 최종 판이 아니다(표면이 바뀔 수 있고 npm 에 올리지 않았다).

- 서버와의 계약: [클라 통신 규격](https://github.com/kodeholic9/oxlens-sfu/blob/main/docs/protocol/README.md)
- 서버와 SDK 가 실제로 주고받는 흐름(실측): [학습 문서](https://github.com/kodeholic9/oxlens-sfu/blob/main/docs/learn/00_INDEX.md)
- 기여 · 시험 · 구조: [CONTRIBUTING.md](CONTRIBUTING.md)

## 빠른 시작

**1. 서버를 띄운다** — [oxlens-sfu 빠른 시작](https://github.com/kodeholic9/oxlens-sfu#quick-start). 기본 접속점은 `http://127.0.0.1:11001/media` 다.

**2. SDK 를 짓는다** — 아직 npm 에 올리지 않았다. 저장소를 받아 짓고 `dist/`(ES 모듈)를 쓴다.

```bash
git clone https://github.com/kodeholic9/oxlens-sdk-web
```

```bash
cd oxlens-sdk-web && npm install && npm run build
```

**3. 토큰과 방은 앱 백엔드가 만든다** — 토큰은 hub 의 `POST {base}/auth/token` 이 API 키로 발급한다. ★API 비밀은 브라우저에 두지 않는다. 아래는 개발용 데모 계정(서버 `system.toml` 의 `ox_k_demo` / `ox_s_demo`)으로 백엔드에서 부르는 예다.

```ts
// 백엔드(Node 18+)
const BASE = 'http://127.0.0.1:11001/media'
export async function tokenFor(userId: string): Promise<string> {
  const r = await fetch(`${BASE}/auth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: 'ox_k_demo', api_secret: 'ox_s_demo', user_id: userId }),
  })
  return (await r.json()).token
}
export async function createRoom(roomId: string, token: string): Promise<void> {
  const r = await fetch(`${BASE}/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ room_id: roomId, name: roomId }),
  })
  if (!r.ok && r.status !== 409) throw new Error(`room ${r.status}`)   // 409 = 이미 있다
}
```

**4. 붙는다** — 회의 방에 들어가 마이크 · 카메라를 켜고, 남의 영상을 화면에 붙인다.

```ts
import { createClient, OxLensError } from './oxlens-sdk-web/dist/index.js'

const client = createClient({ base: 'http://127.0.0.1:11001/media', tokenProvider: () => myBackend.token() })

// 받는 트랙은 join 전에 client 에 건다 — 입장 직후 오는 트랙을 놓치지 않는다
client.on('track', (room, t) => {
  if (t.kind !== 'video') return                     // 오디오는 SDK 가 재생한다
  const v = document.createElement('video')
  v.autoplay = true; v.playsInline = true
  t.attach(v)                                        // 보이는지 · 크기를 SDK 가 재서 받을 층을 고른다
  document.body.append(v)
  t.on('ended', () => v.remove())
})
client.on('audioPlayback', (ok) => { if (!ok) showTapToEnableAudio() })   // 브라우저 자동재생 정책
client.on('closed', (e) => showDisconnected(e.name))                      // SDK 가 재접속을 포기했다 — 다 놓았다 · 다시 붙을지는 앱이 정한다
client.on('link', (l) => { if (l.state === 'lost') showMediaLost(l.server) })   // 그 서버의 음성 · 영상만 포기했다 — 아래 「포기한 뒤」

await client.connect()
const room = await client.join('my-room', { mode: 'talk' })   // 기본은 'listen'(듣기만)
await client.media.enableMicrophone()
await client.media.enableCamera()

room.on('participants', (list) => renderRoster(list))
window.addEventListener('pagehide', () => { void client.close() })
```

**포기한 뒤** — SDK 는 정한 횟수만큼 스스로 다시 해 보고, 안 되면 놓고 앱에 알린다. 그 뒤로는 스스로 다시 하지 않는다.

| 알림 | 무엇을 잃었나 | 앱이 할 일 |
|---|---|---|
| `closed` · `retryable: true` | 전부(WS · 방 · 음성 · 영상). 다시 해 볼 만하다 | 재시도 버튼 — `connect()` 뒤 방에 다시 들어간다 |
| `closed` · `retryable: false` | 전부. 다시 붙어도 소용없다. 토큰 함수가 `null` 을 줬으면 `name` 이 `TOKEN_REFUSED` 다 | 다시 로그인하는 화면 |
| `link` · `state: 'lost'` | 그 서버의 음성 · 영상만. WS 와 방은 남아 있다 | 그 서버의 방을 나갔다 다시 들어간다 |

`link` 가 `lost` 인 서버의 방은 명단과 상태를 믿지 않는다. 그 사이 서버가 재기동하면 SDK 가 모를 수 있어 옛 명단이 남는다. 방을 나갔다 다시 들어가면 맞는다.

무전(PTT)은 방 핸들의 `ptt` 로 한다.

```ts
const ch = await client.join('ch-1', { mode: 'talk' })   // 말하기 모드로 들어간 방이 발언 방 — 듣기만 하는 방은 'listen' 으로 여럿
await ch.ptt.enable()                                     // 마이크를 미리 데운다(무전 프로필)
ch.ptt.on('state', (s) => renderPtt(s))
ch.ptt.on('speaker', (e) => showSpeaker(e.userId))
button.onpointerdown = () => { void ch.ptt.press() }
button.onpointerup = () => { void ch.ptt.release() }
// 말할 방을 바꿀 때: await client.setSpeakingRoom(otherRoom.id)
```

더 긴 예: [`examples/dispatch-console.ts`](examples/dispatch-console.ts)(지령대 — 채널 열 개 청취 + 한 채널 PTT) · [`examples/ptt-handset.ts`](examples/ptt-handset.ts)(PTT 단말 — 토글 · 무전 영상).

**띄워 보기** — 위 빠른 시작을 그대로 돌리는 샘플 앱이 [`examples/web/`](examples/web/) 에 있다(백엔드 `server.mjs` 가 토큰 · 방을 맡고 정적 파일을 낸다 · 페이지 `index.html` + `app.js`). 서버를 띄운 뒤:

```bash
npm run build && node examples/web/server.mjs
```

브라우저 탭 둘로 `http://localhost:11903` 을 열고 이름을 달리해 같은 방에 들어가면 회의(서로의 영상) · 무전(누르고 말하기 또는 토글 · 화자 표시)을 볼 수 있다. 화면은 폰 폭에 맞춰 한 단으로 쌓이고, 로그는 복사할 수 있다(상태가 그대로인 하트비트 줄은 기본으로 숨긴다). 접속점 · 계정은 환경 변수 `OXLENS_BASE` · `OXLENS_API_KEY` · `OXLENS_API_SECRET` 로 바꾼다.

카메라 · 마이크는 `localhost` 또는 https 에서만 열린다. 폰 같은 다른 기기에서 붙이려면 `--https` 로 띄운다 — LAN IP 인증서([mkcert](https://github.com/FiloSottile/mkcert) · 또는 `OXLENS_TLS_CERT` · `OXLENS_TLS_KEY`)로 https 를 열고 hub 접속점(HTTP · WebSocket)을 같은 주소 아래로 중계한다. 미디어는 서버로 곧장 가므로 같은 네트워크여야 한다.

```bash
node examples/web/server.mjs --https     # 찍히는 https://<LAN IP>:11903 을 폰에서 연다 · 경고가 뜨면 /ca.crt 로 CA 를 깔거나 한 번 넘긴다
```

## 표면 한눈에

| 핸들 | 무엇 | 주요 멤버 |
|---|---|---|
| `createClient(opts)` → `OxLensClient` | 세션 하나 — 만드는 길은 이것 하나 | `connect()` · `close()` · `join(roomId, {mode})` · `setSpeakingRoom(id)` · `listRooms()` · `preview(roomId)` · 이벤트 `session` · `track` · `link` · `closed` · `audioPlayback` · `speakingRoom` |
| `client.media` | 내 장치와 발행 | `enableMicrophone()` · `enableCamera()` · `enableScreen()` · `acquire()` · `publish()` · `switchDevice()` · `startAudio()` · `devices` |
| `Room` | 들어간 방 하나 | `leave()` · `participants` · `tracks` · `audio`(음량 · 음소거) · `ptt` · 이벤트 `track` · `trackUnreachable` · `participants` · `forced` · `state` |
| `Ptt` | 그 방의 발언권 | `press()` · `release()` · `input`(hold · toggle) · `priority` · `enable()` · `enableVideo()` · 이벤트 `state` · `speaker` · `granted` · `denied` · `revoked` |
| `LocalTrack` | 내가 보내는 트랙 | `trackId` · `state` · `muted` · `duplex` · `mediaStreamTrack` |
| `RemoteTrack` | 받는 트랙 | `attach(el)` · `detach()` · `setLayer()` · `volume` · `userId` · `type`(individual · slot) · 이벤트 `ended` · `active` |
| `OxLensError` | 모든 실패 | `code` · `name` · `category` · `retryable` |
| `client.chat` | 채팅(공간) — 방 입장과 무관 | `send(spaceId, content, {msgId})` · `history(spaceId, {after · before · limit})` · `spaces()` · `spaceList` · `view()` · `catchup()` · `enabled` · 이벤트 `messages`(배열 + 출처 live · catchup · history) · `spaces` |
| `client.diagnostics` | 진단 | `logs()` · `setLogLevel()` · `probe()` · 이벤트 `transition` |

`ClientOptions` 의 손잡이(연결 방식 `pcMode` · `adaptiveStream` · 복구 시계 등)는 [`src/domain/defaults.ts`](src/domain/defaults.ts) 에 있다.

## 지원 · 한계

- 브라우저: 시험은 Chromium 으로 돈다(Playwright). Firefox · Safari 는 아직 정규 시험 밖이다.
- 영상 무전(비디오 발언권)은 보류 중이다 — 브라우저의 송신 pacer 를 앱에서 다룰 수 없다.
- 판 번호: 서버 · SDK 가 같은 이름(`v1.N`)으로 함께 태그된다. 같은 태그끼리 맞춰 쓴다.

## 라이선스

Apache License 2.0 — [LICENSE](LICENSE).
