// author: kodeholic (powered by Claude)
// ★3층의 몫 — 음성 RED(RFC 2198, context 202612/20261215a): 크로뮴 발행자가 우리 answer(red 를 opus 앞)로 실제 RED 를 보내는가(2pc · 1pc 재협상 뒤),
// RED 를 받는 구독자에게는 RED 로 · 끈 구독자에게는 서버가 벗겨 opus 로 가서 둘 다 디코딩되는가.
// ★판정 수단 — 엔진 통계의 코덱 칸은 RED 로 보내도 감싸인 코덱(opus)이다(libwebrtc 송신 통계 · 3층 첫 판 live-20261215-081605 실측).
//   그래서 ①협상된 송신 코덱 차례(앞이 red 면 RED 로 보낸다) ②패킷당 본문 바이트 — RED 는 앞 프레임을 한 번 더 싣는다 — 를
//   같은 방 · 같은 가짜 마이크의 RED 끈 발행자와 견준다(비 · 대조군이 같은 판 안에 있다).
import { test, type BrowserContext } from '@playwright/test'
import { Scope, ensureRoom, expect, type Participant } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('red_audio')

test.afterEach(async () => { await S.teardown() })

type Out = { id: string; sendCodecs: string[]; packetsSent: number | null; bytesSent: number | null }
type Stat = TrackStat & { userId?: string | null; samplesReceived?: number | null }
const audio = (t: Stat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')

/** 창 하나 동안 패킷당 본문 바이트 · 패킷 수 — 발행(내 트랙) */
async function sendRate(p: Participant): Promise<{ per: number; n: number; codecs: string[] }> {
  const a = (await p.call<Out[]>('outboundAudio'))[0]!
  await new Promise((r) => setTimeout(r, 3_000))
  const b = (await p.call<Out[]>('outboundAudio'))[0]!
  const n = (b.packetsSent ?? 0) - (a.packetsSent ?? 0)
  return { per: n > 0 ? ((b.bytesSent ?? 0) - (a.bytesSent ?? 0)) / n : 0, n, codecs: b.sendCodecs }
}

/** 창 하나 동안 받은 트랙마다(보낸 사람 기준) 패킷당 본문 바이트 · 내보낸 표본 */
async function recvRate(p: Participant): Promise<Map<string, { per: number; n: number; samples: number }>> {
  const a = (await p.call<Stat[]>('trackStats')).filter(audio)
  await new Promise((r) => setTimeout(r, 3_000))
  const b = (await p.call<Stat[]>('trackStats')).filter(audio)
  const out = new Map<string, { per: number; n: number; samples: number }>()
  for (const x of b) {
    const y = a.find((t) => t.id === x.id)
    const n = (x.packets ?? 0) - (y?.packets ?? 0)
    out.set(x.userId ?? x.id, { per: n > 0 ? ((x.bytes ?? 0) - (y?.bytes ?? 0)) / n : 0, n, samples: (x.samplesReceived ?? 0) - (y?.samplesReceived ?? 0) })
  }
  return out
}

/** 그 문맥의 페이지들이 보낸 발행 신고(PUBLISH_TRACKS)의 음성 fmtp — 페이지를 열기 전에 건다 */
function publishedOpus(ctx: BrowserContext): { red: string[]; plain: string[] } {
  const out = { red: [] as string[], plain: [] as string[] }
  ctx.on('page', (page) => page.on('websocket', (ws) => ws.on('framesent', (f) => {
    const s = f.payload.toString()
    for (const m of s.matchAll(/\{[^{}]*"kind":"audio"[^{}]*\}/g)) {
      if (!m[0].includes('"ssrc"')) continue   // ROOM_JOIN 의 코덱 목록(1pc)은 신고가 아니다 — ssrc 가 없다
      const fmtp = /"fmtp":"([^"]*)"/.exec(m[0])?.[1]
      if (fmtp !== undefined) (m[0].includes('"red_pt"') ? out.red : out.plain).push(fmtp)
    }
  })))
  return out
}

for (const pcMode of ['2pc', '1pc'] as const) {
  test(`RED-AUDIO-01 ${pcMode} — RED 발행자는 red 를 앞에 협상해 앞 프레임을 한 번 더 싣고 · RED 를 받는 구독자는 그대로 받아 디코딩한다`, { annotation: { type: 'spec', description: 'PL-SDK-AUDIO-RED①② · 연:RULE-LINK-SDP-PUB-MLINE · 연:RULE-LINK-SDP-SUB-MLINE · 정:IMPL-FWD-AUDIO-RED' } }, async ({ browser }) => {
    const ctx = await browser.newContext()
    const told = publishedOpus(ctx)
    const ROOM = S.room(pcMode)
    await ensureRoom(ROOM)
    const lis = await S.open(ctx, { userId: S.user(`L${pcMode}`), pcMode })
    await lis.call('join', ROOM, 'talk')
    const red = await S.open(ctx, { userId: S.user(`R${pcMode}`), pcMode })
    await red.call('join', ROOM, 'talk')
    const plain = await S.open(ctx, { userId: S.user(`P${pcMode}`), pcMode, audioRed: false })
    await plain.call('join', ROOM, 'talk')
    for (const p of [lis, red, plain]) expect((await p.call<{ pcMode: string | null }>('session')).pcMode, `이 시험은 ${pcMode} 것이다`).toBe(pcMode)
    await red.call('enableMic')
    await plain.call('enableMic')
    await expect.poll(() => lis.call<Stat[]>('trackStats').then((s) => s.filter((t) => audio(t) && (t.packets ?? 0) > 0).length), { message: '두 발행자의 소리가 붙는다' }).toBe(2)

    const [r, q] = await Promise.all([sendRate(red), sendRate(plain)])
    expect(r.codecs[0], 'RED 발행자의 협상된 송신 코덱 맨 앞 — 1pc 는 첫 협상이 inactive 라 실제 송신은 재협상 뒤다').toBe('audio/red')
    expect(q.codecs[0], '끈 발행자는 opus 가 맨 앞').toBe('audio/opus')
    const fec = (l: string[]): boolean[] => l.map((x) => x.includes('useinbandfec=1'))
    expect(fec(told.red), `RED 발행의 신고 fmtp 는 useinbandfec 를 뺀 값 — 두 모드 같다(${told.red.join(' | ')})`).toEqual([false])
    expect(fec(told.plain), `끈 발행의 신고 fmtp 는 그대로(${told.plain.join(' | ')})`).toEqual([true])
    expect(r.n > 50 && q.n > 50, '두 발행자 모두 보낸다(3초)').toBe(true)
    expect(r.per / q.per, `★패킷당 본문 바이트 — RED ${r.per.toFixed(1)} · opus ${q.per.toFixed(1)}(앞 프레임 하나를 더 싣는다)`).toBeGreaterThan(1.6)

    const got = await recvRate(lis)
    const fromRed = got.get(red.userId)!
    const fromPlain = got.get(plain.userId)!
    expect(fromRed && fromPlain, '두 발행자 트랙을 받는다').toBeTruthy()
    expect(fromRed.per / fromPlain.per, `RED 를 받는 구독자 — 패킷당 바이트 RED ${fromRed.per.toFixed(1)} · opus ${fromPlain.per.toFixed(1)}(서버가 RED 를 그대로 넘긴다)`).toBeGreaterThan(1.6)
    expect(fromRed.samples, '받은 RED 를 디코딩해 내보낸 표본이 는다(3초)').toBeGreaterThan(96_000)
    process.stdout.write(`\n  [red_audio ${pcMode}] ${JSON.stringify({ send: { red: r, opus: q }, recv: { red: fromRed, opus: fromPlain } })}\n`)
  })
}

test('RED-AUDIO-02 — RED 를 끈 구독자에게는 서버가 벗겨 opus 로 보내고 디코딩된다 · 같은 발행자를 RED 로 받는 구독자와 함께', { annotation: { type: 'spec', description: 'PL-SDK-AUDIO-RED② · 정:IMPL-FWD-AUDIO-RED · 연:RULE-LINK-EGRESS-REWRITE · 연:ROOM.op.ROOM_JOIN' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  const ROOM = S.room('mix')
  await ensureRoom(ROOM)
  const on = await S.open(ctx, { userId: S.user('ON') })
  await on.call('join', ROOM, 'talk')
  const off = await S.open(ctx, { userId: S.user('OFF'), audioRed: false })
  await off.call('join', ROOM, 'talk')
  const pub = await S.open(ctx, { userId: S.user('PUB') })
  await pub.call('join', ROOM, 'talk')
  await pub.call('enableMic')
  await expect.poll(async () => (await pub.call<Out[]>('outboundAudio'))[0]?.sendCodecs[0] ?? null, { message: '발행자는 RED' }).toBe('audio/red')
  for (const p of [on, off]) await expect.poll(() => p.call<Stat[]>('trackStats').then((s) => s.filter((t) => audio(t) && (t.packets ?? 0) > 0).length), { message: '구독자가 받는다' }).toBe(1)

  const [a, b] = await Promise.all([recvRate(on), recvRate(off)])
  const x = a.get(pub.userId)!
  const y = b.get(pub.userId)!
  expect(x.per / y.per, `★같은 발행자 — RED 줄 ${x.per.toFixed(1)} · 벗기는 줄 ${y.per.toFixed(1)} 바이트/패킷(벗기는 줄은 주 블록만)`).toBeGreaterThan(1.6)
  expect(y.samples, '벗기는 구독자가 디코딩해 내보낸 표본이 는다(3초)').toBeGreaterThan(96_000)
  expect(x.samples, 'RED 구독자도').toBeGreaterThan(96_000)
  process.stdout.write(`\n  [red_audio mix] ${JSON.stringify({ redRow: x, stripRow: y })}\n`)
})
