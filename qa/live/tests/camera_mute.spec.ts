// author: kodeholic (powered by Claude)
// ★SDK 가 연 카메라의 음소거는 캡처를 멈춘다(장치를 놓아 카메라 불이 꺼진다) · 발행 · SSRC 는 그대로 · 풀면 같은 장치를 다시 잡아 얹는다(SDK:RULE-SRC-CAMERA-MUTE).
//   3층의 몫 — 실 브라우저의 캡처 트랙 readyState · 실 인코더의 송신 SSRC · 실 디코더의 재개. 앱이 준 트랙 · 마이크의 그대로 동작은 1층(test/pub.test.ts)이 본다.
import { test, type Browser } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('camera_mute')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface In { id: string; kind: string; framesDecoded: number | null }
interface Cap { id: string; kind: string; owner: string; muted: boolean; readyState: string | null; deviceId: string | null }
interface Ssrc { kind: string; ssrc: number | null }
interface Enc { framesEncoded: number | null }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const video = async (p: Participant) => (await p.call<In[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
const capOf = async (p: Participant, id: string) => (await p.call<Cap[]>('localCapture')).find((t) => t.id === id)
const camSsrcs = async (p: Participant) => (await p.call<Ssrc[]>('localSsrcs')).filter((x) => x.kind === 'video').map((x) => x.ssrc).sort()
const encoded = async (p: Participant) => (await p.call<Enc[]>('encodings')).reduce((s, e) => s + (e.framesEncoded ?? 0), 0)

async function muteCycle(browser: Browser, simulcast: boolean, tag: string, dwellMs: number): Promise<void> {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user(`P${tag}`) })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user(`S${tag}`), adaptiveStream: false })
  await sub.call('join', ROOM, 'talk')

  const cam = await pub.call<{ id: string; simulcast: boolean }>('enableCamera', { simulcast })
  expect(cam.simulcast).toBe(simulcast)
  await expect.poll(async () => (await video(sub))?.framesDecoded ?? 0, { timeout: 25_000, message: '구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  const rid = (await video(sub))!.id
  const c0 = (await capOf(pub, cam.id))!
  expect([c0.owner, c0.readyState], '판정 불가 — SDK 소유 · 살아 있는 캡처에서 시작한다').toEqual(['sdk', 'live'])
  await wait(2_000)
  const ssrc0 = await camSsrcs(pub)

  // ① 음소거 — 캡처 트랙이 끝나고(장치를 놓음) 인코더가 프레임을 더 내지 않는다 · 발행은 남는다
  await pub.call('setLocalMuted', cam.id, true)
  const c1 = (await capOf(pub, cam.id))!
  expect([c1.muted, c1.readyState, c1.owner], 'K-sym-RULE-SRC-CAMERA-MUTE-1① — 음소거하면 SDK 가 연 카메라의 캡처를 멈춘다(readyState ended · 소유는 sdk 그대로)').toEqual([true, 'ended', 'sdk'])
  await wait(1_000)
  const e1 = await encoded(pub)
  await wait(2_000)
  const e2 = await encoded(pub)
  expect(e2 - e1, 'K-sym-RULE-SRC-CAMERA-MUTE-1① — 캡처를 멈춘 동안 인코더가 프레임을 내지 않는다').toBe(0)
  expect((await camSsrcs(pub)).length, '음소거는 발행을 내리지 않는다(송신기 그대로)').toBe(ssrc0.length)
  // 음소거로 멈춘 흐름은 서버 정체 판정 밖 — 판정 주기(5초) 둘을 넘겨 머물러도 구독자에게 재동기 지시가 오지 않는다(정:IMPL-ROOM-STALL)
  const rs0 = (await sub.call<unknown[]>('events', 'resync')).length
  await wait(dwellMs)
  const rs1 = (await sub.call<unknown[]>('events', 'resync')).length
  expect(rs1 - rs0, `S-sym-IMPL-ROOM-STALL-5 — 음소거 ${dwellMs}ms 동안 구독자 재동기 ${rs1 - rs0}(음소거로 멈춘 흐름을 정체로 잼)`).toBe(0)

  // ② 풀기 — 같은 장치를 다시 잡아 같은 송신기에 얹는다 · SSRC 그대로 · 구독자의 같은 원격 트랙으로 영상이 돌아온다
  await pub.call('setLocalMuted', cam.id, false)
  const c2 = (await capOf(pub, cam.id))!
  expect([c2.muted, c2.readyState, c2.owner], 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 풀면 캡처를 다시 잡는다(소유 sdk)').toEqual([false, 'live', 'sdk'])
  expect(c2.deviceId, 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 같은 장치를 다시 잡는다').toBe(c0.deviceId)
  expect(await camSsrcs(pub), 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 송신 SSRC 그대로(재협상 · 재발행 없음)').toEqual(ssrc0)
  await expect.poll(async () => {
    const a = (await video(sub))?.framesDecoded ?? 0
    await wait(2_000)
    const v = await video(sub)
    return v?.id === rid ? (v.framesDecoded ?? 0) - a : -1
  }, { timeout: 20_000, message: 'K-sym-RULE-SRC-CAMERA-MUTE-1② — 풀면 구독자의 같은 원격 트랙으로 영상이 돌아온다' }).toBeGreaterThan(10)
}

test('CAMMUTE-01 SDK 가 연 카메라(단일 층)를 음소거하면 캡처가 멈추고(정체 재동기 없이 머문다) 풀면 같은 SSRC 로 영상이 돌아온다', { annotation: { type: 'spec', description: 'K-sym-RULE-SRC-CAMERA-MUTE-1①② · K-sym-RULE-SRC-CAMERA-MUTE-2② · S-sym-IMPL-ROOM-STALL-5 · 연:PUB.op.TRACK_SET' } }, async ({ browser }) => { await muteCycle(browser, false, '01', 14_000) })

test('CAMMUTE-02 SDK 가 연 카메라(시뮬캐스트)를 음소거하면 캡처가 멈추고 풀면 같은 SSRC 로 영상이 돌아온다', { annotation: { type: 'spec', description: 'K-sym-RULE-SRC-CAMERA-MUTE-1①② · K-sym-RULE-SRC-CAMERA-MUTE-2② · 연:PUB.op.TRACK_SET' } }, async ({ browser }) => { await muteCycle(browser, true, '02', 1_000) })
