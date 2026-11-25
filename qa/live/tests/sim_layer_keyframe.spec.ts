// author: kodeholic (powered by Claude)
// ★연:RULE-LINK-SDP-PUB-MLINE — 시뮬캐스트 발행 answer 의 video 코덱 fmtp 에 `x-google-per-layer-pli=1` 이 실리면(①) 구독자가 낮은 층(l)을 요청해도 발행자의 높은 층(h)이 키프레임을 만들지 않는다(②).
// 시험 항목서 `C-sym-RULE-LINK-SDP-PUB-MLINE-5②` — 실측 probe(`probe/pli_per_layer.spec.ts`) 의 한 축(층별 PLI 손잡이)을 판정으로 올린 것.
// ★대조군 — 같은 절차를 손잡이를 걷어 낸 판(발행자 쪽 remote SDP 에서 `x-google-per-layer-pli` 제거)으로 한 번 더 돈다: 그 판에서 h 키프레임이 오르면 「0」이 공허하지 않다.
import { test, type Browser, type BrowserContext } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('sim_layer_keyframe')
const LAYERS = [{ rid: 'l', scaleResolutionDownBy: 2, maxBitrate: 150_000, maxFramerate: 15 }, { rid: 'h', scaleResolutionDownBy: 1, maxBitrate: 500_000, maxFramerate: 30 }]

test.afterEach(async () => { await S.teardown() })

interface Enc { rid: string | null; keyFramesEncoded: number | null; framesEncoded: number | null; fmtp: string | null }
interface In { id: string; kind: string; framesDecoded: number | null }
const byRid = (es: Enc[]) => Object.fromEntries(es.map((e) => [e.rid ?? '-', e])) as Record<string, Enc>
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** ★발행자 페이지에만 — remote SDP 의 video fmtp 에서 층별 PLI 손잡이를 걷어 낸다(브라우저 엔진은 송신 코덱 파라미터를 상대 SDP 에서 읽는다) */
async function stripPerLayerPli(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    const strip = (sdp: string): string => sdp.split('\r\n')
      .filter((l) => !/^a=fmtp:\d+ x-google-per-layer-pli=1$/.test(l))
      .map((l) => (l.startsWith('a=fmtp:') ? l.replace(';x-google-per-layer-pli=1', '') : l))
      .join('\r\n')
    const orig = RTCPeerConnection.prototype.setRemoteDescription
    RTCPeerConnection.prototype.setRemoteDescription = function (this: RTCPeerConnection, d?: RTCSessionDescriptionInit) {
      return orig.call(this, d && d.sdp ? { type: d.type, sdp: strip(d.sdp) } : d)
    } as typeof orig
  })
}

/** 구독자가 h ↔ l 을 오가며 요청하는 동안 발행자 h 의 keyFramesEncoded 증가분 — l 요청 창만 모은다 */
async function toLowWindows(browser: Browser, perLayer: boolean): Promise<{ fmtp: string; toL: number[] }> {
  const room = S.room(perLayer ? 'on' : 'off')
  await ensureRoom(room)
  const pubCtx = await browser.newContext()
  if (!perLayer) await stripPerLayerPli(pubCtx)
  const pub = await S.open(pubCtx, { userId: S.user(perLayer ? 'PKON' : 'PKOFF'), publishDefaults: { simulcastLayers: LAYERS } })
  await pub.call('join', room, 'talk')
  const sub = await S.open(await browser.newContext(), { userId: S.user(perLayer ? 'SKON' : 'SKOFF'), adaptiveStream: false })
  await sub.call('join', room, 'talk')
  const cam = await pub.call<{ simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam.simulcast, '시뮬캐스트로 발행됐다(아니면 층 판정이 공허하다)').toBe(true)
  const video = async (p: Participant) => (await p.call<In[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
  await expect.poll(async () => (await video(sub))?.framesDecoded ?? 0, { timeout: 25_000, message: '구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  await expect.poll(async () => Object.keys(byRid(await pub.call<Enc[]>('encodings'))).filter((r) => r === 'h' || r === 'l').length, { timeout: 15_000, message: '발행자 인코딩 h · l 둘이 선다' }).toBe(2)
  const tid = (await video(sub))!.id
  await wait(3_000)
  const toL: number[] = []
  let a = byRid(await pub.call<Enc[]>('encodings'))
  for (const spatial of [0, 1, 0, 1, 0, 1]) {
    await sub.call('setLayer', tid, { spatial })
    await wait(2_500)
    const b = byRid(await pub.call<Enc[]>('encodings'))
    if (spatial === 0) toL.push((b.h!.keyFramesEncoded ?? 0) - (a.h!.keyFramesEncoded ?? 0))
    a = b
  }
  return { fmtp: byRid(await pub.call<Enc[]>('encodings')).h!.fmtp ?? '', toL }
}

test('SIMKEY-01 구독자가 낮은 층을 요청해도 높은 층은 키프레임을 만들지 않는다(층별 PLI 손잡이가 있을 때) · 손잡이를 걷으면 만든다(대조)', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-PUB-MLINE-5②' } }, async ({ browser }) => {
  const on = await toLowWindows(browser, true)
  const off = await toLowWindows(browser, false)
  process.stdout.write(`\n  h keyFramesEncoded Δ(l 요청 창) — 손잡이 있음 ${JSON.stringify(on.toL)} · 걷음 ${JSON.stringify(off.toL)}\n`)
  expect(off.fmtp.includes('x-google-per-layer-pli'), '판정 불가 — 대조판은 손잡이를 걷었어야 한다').toBe(false)
  expect(off.toL.some((x) => x >= 1), `판정 불가 — 손잡이를 걷은 판에서 l 요청이 h 키프레임을 만들어야 「0」이 공허하지 않다(걷음 h Δ ${off.toL.join(',')})`).toBe(true)
  expect(on.toL, `C-sym-RULE-LINK-SDP-PUB-MLINE-5② — 손잡이가 있으면 구독자가 l 을 요청한 창에서 h 의 keyFramesEncoded 증가 0(h Δ ${on.toL.join(',')})`).toEqual(on.toL.map(() => 0))
  expect(on.fmtp, 'C-sym-RULE-LINK-SDP-PUB-MLINE-5① — 송신 코덱 fmtp 에 층별 PLI 손잡이가 실렸다').toContain('x-google-per-layer-pli=1')
})
