// author: kodeholic (powered by Claude)
// ★3층의 몫 — 한 방에 코덱이 다른 전이중 영상이 섞여도 실 디코더가 픽셀을 낸다 · 같은 구독 줄에 코덱이 다른 트랙이 이어 실려도(재협상 없음) 디코더가 따라간다.
// 서버는 구독 영상 줄마다 연결이 받는 코덱(VP8 · H264)을 다 협상해 두고 PT 를 패킷마다 출처 트랙 코덱의 것으로 쓴다(연:RULE-LINK-EGRESS-REWRITE · context 202612/20261214b 안 B).
// libwebrtc 는 PT 로 디패킷타이저 · 디코더를 고른다 — 2층 봇은 디코딩을 못 보니 여기서 잰다(같은 설계서 §8 — H264 → VP8 → H264 의 SPS/PPS 는 실측 항목).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('mixed_codec')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Stat { id: string; kind: string; ssrc: number | null; codec: string | null; videoWidth?: number; currentTime?: number; framesDecoded: number | null }

async function videos(p: Participant): Promise<Stat[]> {
  const stats = await p.call<Stat[]>('trackStats')
  return stats.filter((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
}

/** 그 트랙이 디코딩되어 재생 시각이 흐를 때까지 — 폭이 0 이면 검은 화면 · 첫 프레임만 오고 멎으면 시각이 안 흐른다 */
async function playing(p: Participant, id: string, why: string): Promise<Stat> {
  await expect.poll(async () => (await videos(p)).find((v) => v.id === id)?.videoWidth ?? 0, { message: `${why} — 폭이 0 이면 검은 화면이다`, timeout: 20_000 }).toBeGreaterThan(0)
  const first = (await videos(p)).find((v) => v.id === id)!
  await expect.poll(async () => (await videos(p)).find((v) => v.id === id)?.currentTime ?? 0, { message: `${why} — 재생 시각이 흐른다`, timeout: 10_000 }).toBeGreaterThan(first.currentTime ?? 0)
  return (await videos(p)).find((v) => v.id === id)!
}

test('MIXED-CODEC-01 방 코덱(H264)과 다른 VP8 전이중 영상이 같은 방에서 함께 디코딩된다', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-SUB-MLINE-5' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  // 전제를 시험 안에 적는다 — 구독 크로뮴이 VP8 · H264 를 다 받는다(설계서 §6-7 · 외부 검토 #6). 빠지면 아래 검은 화면이 이 전제 탓인지 가를 수 없다
  const caps = await a.page.evaluate(() => (RTCRtpReceiver.getCapabilities('video')?.codecs ?? []).map((c) => c.mimeType))
  expect(['video/VP8', 'video/H264'].filter((m) => caps.includes(m)), '구독 크로뮴의 수신 능력(getCapabilities)에 VP8 · H264').toEqual(['video/VP8', 'video/H264'])
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  const vb = await b.call<{ id: string }>('enableCamera', { encoding: { codec: 'VP8' } })
  const c = await S.open(ctx, { userId: S.user('U03') })
  await c.call('join', ROOM, 'talk')
  const vc = await c.call<{ id: string }>('enableCamera')

  const sb = await playing(a, vb.id, 'VP8 전이중(방 코덱 H264)')
  const sc = await playing(a, vc.id, 'H264 전이중(방 코덱)')
  expect([sb.codec, sc.codec], '받은 패킷의 코덱이 출처 트랙의 코덱이다 — VP8 · H264').toEqual(['video/VP8', 'video/H264'])
  expect(sb.ssrc, '두 영상은 다른 줄(다운링크 SSRC)이다').not.toBe(sc.ssrc)
})

test('MIXED-CODEC-02 같은 구독 줄에 H264 → VP8 → H264 트랙이 이어 실려도 재협상 없이 디코딩된다', { annotation: { type: 'spec', description: 'K-sym-RULE-MOD-BINDING-VALUES-3' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  const c = await S.open(ctx, { userId: S.user('U03') })
  await c.call('join', ROOM, 'talk')

  const legs: { who: Participant; codec?: 'VP8' | 'H264'; want: string }[] = [
    { who: b, want: 'video/H264' },
    { who: c, codec: 'VP8', want: 'video/VP8' },
    { who: b, want: 'video/H264' },
  ]
  let row: number | null = null
  let sdp: string | null = null
  for (const [i, leg] of legs.entries()) {
    const v = await leg.who.call<{ id: string }>('enableCamera', leg.codec ? { encoding: { codec: leg.codec } } : {})
    // 같은 줄을 이어받으면 화면 폭 · 재생 시각은 앞 실림의 마지막 프레임으로 이미 선다 — 받은 코덱이 바뀔 때까지 기다린 뒤 디코딩이 느는지 본다
    await expect.poll(async () => (await videos(a)).find((x) => x.id === v.id)?.codec ?? null, { message: `${i + 1}번째 실림 — 받은 코덱`, timeout: 20_000 }).toBe(leg.want)
    const s = await playing(a, v.id, `${i + 1}번째 실림(${leg.want})`)
    const f0 = s.framesDecoded ?? 0
    await expect.poll(async () => ((await videos(a)).find((x) => x.id === v.id)?.framesDecoded ?? 0) - f0, { message: `${i + 1}번째 실림 — 그 코덱으로 디코딩 프레임이 는다`, timeout: 10_000 }).toBeGreaterThan(30)
    const remote = (await a.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? null
    if (row === null) {
      row = s.ssrc
      sdp = remote
      expect([/a=rtpmap:\d+ VP8\/90000/.test(sdp ?? ''), /a=rtpmap:\d+ H264\/90000/.test(sdp ?? '')], '견주는 SDP 가 구독 SDP 다 — 영상 줄이 VP8 · H264 를 다 협상해 두었다').toEqual([true, true])
    }
    expect(s.ssrc, `${i + 1}번째 실림 — 비워진 같은 줄(다운링크 SSRC)을 이어받는다`).toBe(row)
    expect(remote, `${i + 1}번째 실림 — 받는 쪽 원격 SDP 가 첫 실림 때와 같다(코덱이 다른 트랙의 재배정에 재협상 0)`).toBe(sdp)
    await leg.who.call('stopLocal', v.id)
    // qa 는 끝난 원격 트랙을 목록에서 지우지 않고 `remoteEnded` 사건만 남긴다(qa.js track 'ended')
    await expect.poll(async () => (await a.call<{ detail: { id: string } }[]>('events', 'remoteEnded')).some((e) => e.detail.id === v.id), { message: `${i + 1}번째 실림 — 내린 트랙이 받는 쪽에서 끝난다(줄이 빈다)`, timeout: 10_000 }).toBe(true)
  }
})
