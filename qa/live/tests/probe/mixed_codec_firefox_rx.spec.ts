// author: kodeholic (powered by Claude)
// ★실측(probe) — 파이어폭스 구독자가 코덱이 섞인 전이중 영상을 받아 디코딩하는가(context 202612/20261214b 안 B).
//   mixed_codec.spec.ts 를 firefox-probe 로 돌리면 발행자도 파이어폭스라 H264 를 못 보낸다(Playwright 파이어폭스는 OpenH264 가 없어
//   H264 인코딩 0 · 크로뮴 → 파이어폭스 직접 연결의 H264 디코딩은 된다 — 20261215 서버 뺀 대조). 그래서 한 축만 바꾼다 —
//   ★발행자는 크로뮴(이 프로젝트의 browser) · 수신자만 파이어폭스(2pc 고정). 단언은 MIXED-CODEC-01 · 02 와 같다.
//   판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe).
import { firefox, test, type Browser } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'

const S = new Scope('mixed_codec_ffrx')
const FIREFOX_MEDIA = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
}

let ff: Browser | null = null
test.afterEach(async () => { await S.teardown(); await ff?.close(); ff = null })

interface Stat { id: string; kind: string; ssrc: number | null; codec: string | null; videoWidth?: number; currentTime?: number; framesDecoded: number | null }

async function videos(p: Participant): Promise<Stat[]> {
  const stats = await p.call<Stat[]>('trackStats')
  return stats.filter((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
}

async function playing(p: Participant, id: string, why: string): Promise<Stat> {
  await expect.poll(async () => (await videos(p)).find((v) => v.id === id)?.videoWidth ?? 0, { message: `${why} — 폭이 0 이면 검은 화면이다`, timeout: 20_000 }).toBeGreaterThan(0)
  const first = (await videos(p)).find((v) => v.id === id)!
  await expect.poll(async () => (await videos(p)).find((v) => v.id === id)?.currentTime ?? 0, { message: `${why} — 재생 시각이 흐른다`, timeout: 10_000 }).toBeGreaterThan(first.currentTime ?? 0)
  return (await videos(p)).find((v) => v.id === id)!
}

async function firefoxRx(id: string): Promise<Participant> {
  ff = await firefox.launch({ firefoxUserPrefs: FIREFOX_MEDIA })
  const ctx = await ff.newContext()
  // 엔진 통계를 SDK 밖에서 읽으려고 RTCPeerConnection 을 모아 둔다(관측만 · 동작은 그대로)
  await ctx.addInitScript(() => {
    const W = window as unknown as { __pcs: RTCPeerConnection[]; RTCPeerConnection: typeof RTCPeerConnection }
    W.__pcs = []
    const Orig = W.RTCPeerConnection
    W.RTCPeerConnection = new Proxy(Orig, { construct(t, args) { const pc = Reflect.construct(t, args) as RTCPeerConnection; W.__pcs.push(pc); return pc } })
  })
  // ★2pc 로 못 박는다 — 파이어폭스는 1pc 에서 서지 않는다(SDK:RULE-PLAT-PC-MODE 브라우저 행). 'auto' 도 브라우저면 2pc 지만 기본값에 기대지 않는다
  const p = await S.open(ctx, { userId: S.user(id), pcMode: '2pc' })
  expect((await p.call<{ pcMode: string }>('session')).pcMode, '파이어폭스 수신자는 2pc').toBe('2pc')
  return p
}

interface Rx { ssrc: number; pt: number | null; mime: string | null; framesDecoded: number; keyFramesDecoded: number | null; bytes: number }

/** 그 다운링크 SSRC 의 엔진 통계 — 코덱 행의 PT · mime 과 디코딩 프레임 수 */
async function rx(p: Participant, ssrc: number): Promise<Rx | null> {
  return p.page.evaluate(async (ssrc) => {
    const W = window as unknown as { __pcs: RTCPeerConnection[] }
    for (const pc of W.__pcs) {
      if (pc.connectionState === 'closed') continue
      const rows = [...(await pc.getStats()).values()] as Record<string, unknown>[]
      const inb = rows.find((x) => x.type === 'inbound-rtp' && x.kind === 'video' && x.ssrc === ssrc)
      if (!inb) continue
      const c = rows.find((x) => x.id === inb.codecId)
      return { ssrc, pt: (c?.payloadType as number) ?? null, mime: (c?.mimeType as string) ?? null, framesDecoded: (inb.framesDecoded as number) ?? 0, keyFramesDecoded: (inb.keyFramesDecoded as number) ?? null, bytes: (inb.bytesReceived as number) ?? 0 }
    }
    return null
  }, ssrc)
}

test('MIXED-CODEC-FFRX-01 파이어폭스 구독자 — 방 코덱(H264)과 VP8 전이중 영상을 함께 디코딩한다', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-SUB-MLINE-5' } }, async ({ browser }) => {
  const room = S.room()
  await ensureRoom(room)
  const ctx = await browser.newContext()
  const a = await firefoxRx('U01')
  await a.call('join', room, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', room, 'talk')
  const vb = await b.call<{ id: string }>('enableCamera', { encoding: { codec: 'VP8' } })
  const c = await S.open(ctx, { userId: S.user('U03') })
  await c.call('join', room, 'talk')
  const vc = await c.call<{ id: string }>('enableCamera')

  const sb = await playing(a, vb.id, '파이어폭스 수신 — VP8 전이중(방 코덱 H264)')
  const sc = await playing(a, vc.id, '파이어폭스 수신 — H264 전이중(방 코덱)')
  expect([sb.codec, sc.codec]).toEqual(['video/VP8', 'video/H264'])
  expect(sb.ssrc).not.toBe(sc.ssrc)
})

test('MIXED-CODEC-FFRX-02 파이어폭스 구독자 — 같은 구독 줄에 H264 → VP8 → H264 가 이어 실려도 재협상 없이 디코딩한다', { annotation: { type: 'spec', description: 'K-sym-RULE-MOD-BINDING-VALUES-3' } }, async ({ browser }) => {
  const room = S.room()
  await ensureRoom(room)
  const ctx = await browser.newContext()
  const a = await firefoxRx('U01')
  await a.call('join', room, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', room, 'talk')
  const c = await S.open(ctx, { userId: S.user('U03') })
  await c.call('join', room, 'talk')

  const legs: { who: Participant; codec?: 'VP8' | 'H264'; want: string }[] = [
    { who: b, want: 'video/H264' },
    { who: c, codec: 'VP8', want: 'video/VP8' },
    { who: b, want: 'video/H264' },
  ]
  let row: number | null = null
  let sdp: string | null = null
  for (const [i, leg] of legs.entries()) {
    const v = await leg.who.call<{ id: string }>('enableCamera', leg.codec ? { encoding: { codec: leg.codec } } : {})
    const s = await playing(a, v.id, `파이어폭스 수신 ${i + 1}번째 실림(${leg.want})`)
    // 같은 줄을 이어받으면 화면 폭은 앞 실림의 마지막 프레임으로 이미 0 이 아니다 — 엔진 코덱 행이 바뀔 때까지 기다린 뒤 디코딩이 느는지 본다
    await expect.poll(async () => (await rx(a, s.ssrc!))?.mime ?? null, { message: `${i + 1}번째 실림 — 엔진이 받은 코덱(코덱 행)`, timeout: 10_000 }).toBe(leg.want)
    const r0 = await rx(a, s.ssrc!)
    await new Promise((r) => setTimeout(r, 3000))
    const r1 = await rx(a, s.ssrc!)
    console.log(`FFRX leg${i + 1} want=${leg.want} r0=${JSON.stringify(r0)} r1=${JSON.stringify(r1)}`)
    expect((r1?.framesDecoded ?? 0) - (r0?.framesDecoded ?? 0), `${i + 1}번째 실림 — 3초 사이 디코딩 프레임이 는다`).toBeGreaterThan(30)
    const remote = (await a.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? null
    if (row === null) {
      row = s.ssrc
      sdp = remote
      expect([/a=rtpmap:\d+ VP8\/90000/.test(sdp ?? ''), /a=rtpmap:\d+ H264\/90000/.test(sdp ?? '')]).toEqual([true, true])
    }
    expect(s.ssrc, `${i + 1}번째 실림 — 같은 줄(다운링크 SSRC)`).toBe(row)
    expect(remote, `${i + 1}번째 실림 — 원격 SDP 그대로(재협상 0)`).toBe(sdp)
    await leg.who.call('stopLocal', v.id)
    await expect.poll(async () => (await a.call<{ detail: { id: string } }[]>('events', 'remoteEnded')).some((e) => e.detail.id === v.id), { message: `${i + 1}번째 실림 — 내린 트랙이 받는 쪽에서 끝난다`, timeout: 10_000 }).toBe(true)
  }
})
