// author: kodeholic (powered by Claude)
// ★입장 응답의 `server_config` 와 배정표로 SDP 를 지으면 정상 SDK 는 ★전송이 서고(DTLS connected) · 영상이 디코딩되고(PLI 가 간다) · 구독 SDP 에 PLI · transport-cc 가 실린다.
// 시험 항목서 `C-sym-R-ROOM-JOIN-SYMPTOMS-1 · 2` · `C-sym-RULE-LINK-SDP-SUB-MLINE-5 · 7`. 증상 문장은 「SDK 가 그것을 어기면」이고 이 시험은 그 반대(정상 경로)를 단언한다 —
// 어기면 빨개지는지는 갈래B(SDK 소스를 깨는 쪽)가 잰다.
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('join_media_up')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Stat { id: string; kind: string; framesDecoded: number | null; pliCount: number | null; videoWidth?: number }
interface Transport { dtlsState: string | null; iceState: string | null }

const videoOf = async (p: Participant): Promise<Stat | undefined> => (await p.call<Stat[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))

test('JOINUP-01 입장 응답대로 지은 전송이 선다 · 상대 영상이 디코딩된다 · 구독 SDP 에 PLI · transport-cc', { annotation: { type: 'spec', description: 'C-sym-R-ROOM-JOIN-SYMPTOMS-1 · C-sym-R-ROOM-JOIN-SYMPTOMS-2 · C-sym-RULE-LINK-SDP-SUB-MLINE-5 · C-sym-RULE-LINK-SDP-SUB-MLINE-7' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  // ★늦게 든 사람이 첫 프레임을 얻으려면 키프레임을 청해야 한다 — b 가 먼저 카메라를 켜 두고 a 가 든다
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  await b.call('enableCamera')
  await new Promise((r) => setTimeout(r, 2_000))
  // ★1pc — 연결이 하나라 sdpDump 의 remote 가 구독 절을 든 그 offer 다(2pc 는 첫 연결이 발행 쪽이다)
  const a = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  await a.call('join', ROOM, 'talk')

  // ROOM-JOIN-SYMPTOMS-1 · server_config 대로 지은 전송이 섰다 — DTLS connected(미연결 0) — ★영상 단언보다 먼저(겨눈 단언이 판정해야 그 단언이 살아 있음이 보인다)
  await expect.poll(async () => (await a.call<Transport[]>('transports')).map((t) => t.dtlsState), {
    message: 'C-sym-R-ROOM-JOIN-SYMPTOMS-1 — 모든 전송이 DTLS connected(server_config 를 무시하면 DTLS 가 안 선다)', timeout: 20_000,
  }).toEqual(expect.arrayContaining(['connected']))
  const ts = await a.call<Transport[]>('transports')
  expect(ts.length, '판정 불가 — 전송 정보가 없다').toBeGreaterThan(0)
  expect(ts.map((t) => t.dtlsState), 'C-sym-R-ROOM-JOIN-SYMPTOMS-1 — 모든 전송이 DTLS connected').toEqual(ts.map(() => 'connected'))

  // ROOM-JOIN-SYMPTOMS-2 · 정상 SDK 는 영상이 디코딩된다(검은 화면 0) — 폭 > 0 · 디코딩된 프레임 > 0
  await expect.poll(() => videoOf(a).then((v) => v?.videoWidth ?? 0), { message: '★패킷이 오는 것과 디코딩되는 것은 다르다 — 폭 0 이면 검은 화면이다', timeout: 20_000 }).toBeGreaterThan(0)
  // ★폭(재생 요소)과 framesDecoded(getStats)는 출처가 달라 첫 프레임 순간 어긋난다 — 크로뮴은 getStats 보고를 50ms 동안 같은 것으로 돌려준다(libwebrtc rtc_stats_collector.h cache_lifetime_us).
  //   폭이 선 바로 뒤 한 번 읽으면 그 창에 걸려 framesDecoded 0 이 나온다(탐침 8/8: 폭이 선 뒤 4.7 ~ 39.4ms 동안 0 · gate live-20261212-154623 의 빨강) — 같은 눈금으로 다시 잰다. 검은 화면이면 0 그대로라 빨강은 그대로다.
  await expect.poll(() => videoOf(a).then((v) => v?.framesDecoded ?? 0), { message: 'C-sym-R-ROOM-JOIN-SYMPTOMS-2 — 디코딩된 프레임 > 0(검은 화면 0)', timeout: 5_000 }).toBeGreaterThan(0)
  // ★`pliCount > 0` 은 단언하지 않는다 — 서버가 입장 때 키프레임을 대신 청해 정상 SDK 도 늦은 입장에서 pliCount 가 0 이다(실측 20261125). `pliCount=0` 은 「rtcp-fb PLI 가 없다」의 서명일 뿐 그 역이 아니다 → 아래 구독 SDP 의 PLI 존재로 잰다

  // 구독 SDP — PLI(rtcp-fb) · transport-cc 헤더 확장
  const dump = await a.call<{ remote: string | null }>('sdpDump')
  // ★구독 절만 본다 — 서버가 보내는(`a=sendonly`) video 절. 발행 절에도 같은 줄이 있어 SDP 전체를 훑으면 구독 절이 비어도 초록이다
  const sections = (dump.remote ?? '').split(/\r\n(?=m=)/).filter((m) => m.startsWith('m=video') && m.includes('\r\na=sendonly'))
  expect(sections.length, '판정 불가 — 구독 video 절(서버가 보내는 절)이 없다').toBeGreaterThan(0)
  expect(sections.every((m) => /\r\na=rtcp-fb:\d+ nack pli(\r\n|$)/.test(m)), 'C-sym-RULE-LINK-SDP-SUB-MLINE-5 — 구독 video 절마다 a=rtcp-fb … nack pli').toBe(true)
  expect(sections.every((m) => /\r\na=extmap:\d+ http:\/\/www\.ietf\.org\/id\/draft-holmer-rmcat-transport-wide-cc-extensions/.test(m)), 'C-sym-RULE-LINK-SDP-SUB-MLINE-7 — 구독 video 절마다 transport-cc 헤더 확장 extmap').toBe(true)
  // 대역 추정 동작 — 영상을 보내는 b 의 선택된 쌍에 가용 송신 대역(availableOutgoingBitrate)이 잡힌다(transport-cc 피드백이 돈다)
  await expect.poll(async () => (await b.call<{ nominated: boolean | null; availableOutgoingBitrate: number | null }[]>('icePairs')).some((p) => p.nominated && (p.availableOutgoingBitrate ?? 0) > 0),
    { message: 'C-sym-RULE-LINK-SDP-SUB-MLINE-7 — 대역 추정이 돈다(availableOutgoingBitrate > 0)', timeout: 20_000 }).toBe(true)
})
