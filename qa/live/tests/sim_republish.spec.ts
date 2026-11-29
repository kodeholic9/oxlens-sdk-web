// author: kodeholic (powered by Claude)
// ★3층의 몫 — 실 크롬의 시뮬캐스트 송신기는 그 SSRC 의 RTCP 수신 보고를 한 번 받으면 rid · mid 확장을 더 싣지 않는다(libwebrtc RTPSender ssrc_has_acked_).
//   SDK 는 끈 발행의 트랜시버를 재협상 없이 되쓰므로(연:RULE-PUB-OFF 2) 다시 켠 시뮬캐스트 발행은 같은 SSRC 로 rid 없이 온다 —
//   서버가 그 SSRC 를 새 발행에 묶는가(연:RULE-PUB-RID-TO-SPATIAL · 정:IMPL-PUB-ACCEPT rid 학습). 2층 봇은 rid 를 정해진 대로 실어 이 브라우저 동작을 스스로 만들지 않는다.
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('sim_republish')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface In { id: string; kind: string; framesDecoded: number | null }
interface Ssrc { kind: string; ssrc: number | null }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const videos = async (p: Participant) => (await p.call<In[]>('trackStats')).filter((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
const camSsrcs = async (p: Participant) => (await p.call<Ssrc[]>('localSsrcs')).filter((x) => x.kind === 'video').map((x) => x.ssrc).sort()

/** 구독자가 그 트랙을 3초 동안 몇 프레임 디코딩했나 */
async function decodedIn(sub: Participant, id: string, ms = 3_000): Promise<number> {
  const a = (await videos(sub)).find((v) => v.id === id)?.framesDecoded ?? 0
  await wait(ms)
  const b = (await videos(sub)).find((v) => v.id === id)?.framesDecoded ?? 0
  return b - a
}

test('SIMREPUB-01 시뮬캐스트 카메라를 끄고(stop) 다시 켜면 같은 트랜시버 · 같은 SSRC 로 다시 발행되고 구독자가 영상을 다시 받는다', { annotation: { type: 'spec', description: 'C-sym-RULE-PUB-RID-TO-SPATIAL-1③ · 정:IMPL-PUB-ACCEPT · 연:RULE-PUB-OFF' } }, async ({ browser }) => {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user('P01') })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user('S01'), adaptiveStream: false })
  await sub.call('join', ROOM, 'talk')

  const cam1 = await pub.call<{ id: string; simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam1.simulcast, '판정 불가 — 시뮬캐스트로 발행돼야 이 길을 탄다').toBe(true)
  await expect.poll(async () => (await videos(sub))[0]?.framesDecoded ?? 0, { timeout: 25_000, message: '첫 발행 — 구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  const first = (await videos(sub))[0]!.id
  // 브라우저가 RR 을 받아 rid 를 그만 싣게 할 시간(RTCP 보고 주기 1초 안팎)
  await wait(3_000)
  const ssrc1 = await camSsrcs(pub)
  expect(ssrc1.length, '판정 불가 — 발행자 시뮬캐스트 층 SSRC 를 읽어야 한다').toBeGreaterThan(1)

  await pub.call('stopLocal', cam1.id)
  expect((await pub.call<{ id: string }[]>('localCapture')).some((t) => t.id === cam1.id), '끈 트랙은 내 트랙 목록에서 빠진다').toBe(false)
  await wait(2_000)

  const cam2 = await pub.call<{ id: string; simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam2.id, '다시 켠 발행은 새 track_id 다(연:RULE-PUB-OFF — 지운 뒤 같은 mid 의 add 는 새 발행)').not.toBe(cam1.id)
  await wait(1_500)
  const ssrc2 = await camSsrcs(pub)
  expect(ssrc2, '판정 불가 — 같은 트랜시버를 되써 SSRC 가 같아야 이 결함의 길이다(다르면 브라우저가 rid 를 새로 싣는다)').toEqual(ssrc1)

  let again: string | undefined
  await expect.poll(async () => { again = (await videos(sub)).find((v) => v.id !== first && (v.framesDecoded ?? 0) > 10)?.id; return again !== undefined },
    { timeout: 20_000, message: '연:RULE-PUB-RID-TO-SPATIAL — 다시 켠 시뮬캐스트 발행(rid 없이 오는 같은 SSRC)을 구독자가 디코딩하지 못한다(서버가 새 발행에 SSRC 를 못 묶음 · rtp_unknown_ssrc)' }).toBe(true)
  const d = await decodedIn(sub, again!)
  process.stdout.write(`\n  [sim_republish] 다시 켬 뒤 3초 디코딩 Δ${d} · SSRC ${ssrc2.join(',')}\n`)
  expect(d, '다시 켠 영상이 이어서 흐른다(3초에 20프레임 넘게)').toBeGreaterThan(20)
})

test('SIMREPUB-02 시뮬캐스트 카메라를 setMuted 로 끄고 켜면 발행 · SSRC 를 그대로 두고 구독자 영상이 돌아온다', { annotation: { type: 'spec', description: 'K-sym-RULE-SRC-CAMERA-MUTE-2② · 연:PUB.op.TRACK_SET' } }, async ({ browser }) => {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user('P02') })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user('S02'), adaptiveStream: false })
  await sub.call('join', ROOM, 'talk')

  const cam = await pub.call<{ id: string; simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam.simulcast, '판정 불가 — 시뮬캐스트로 발행돼야 한다').toBe(true)
  await expect.poll(async () => (await videos(sub))[0]?.framesDecoded ?? 0, { timeout: 25_000, message: '구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  const rid = (await videos(sub))[0]!.id
  await wait(3_000)
  const ssrc1 = await camSsrcs(pub)

  await pub.call('setLocalMuted', cam.id, true)
  await wait(3_000)
  await pub.call('setLocalMuted', cam.id, false)
  const ssrc2 = await camSsrcs(pub)
  expect(ssrc2, '음소거는 발행 · SSRC 를 그대로 둔다(재협상 · 재발행 없음)').toEqual(ssrc1)
  await expect.poll(async () => decodedIn(sub, rid, 2_000), { timeout: 20_000, message: '켠 뒤 같은 원격 트랙으로 영상이 돌아온다' }).toBeGreaterThan(10)
})
