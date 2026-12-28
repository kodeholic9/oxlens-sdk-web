// author: kodeholic (powered by Claude)
// ★3층의 몫 — 실 Chrome 인코더가 SDK 기본값대로 시뮬캐스트 세 층(l · m · h)을 층마다 L1T3 로 내고, 서버가 ①rid 고정 번호로 m 을 고르고
//   ②시간 층 상한으로 프레임을 빼 fps 를 줄였다 되돌리는가(정:IMPL-SIM-SWITCH 「시간 층」 — 기본 코덱 H264 는 dependency-descriptor 로 TID 를 읽는다).
//   2층 봇은 시간 층 표지를 싣지 않아 빼기를 못 본다 — 실 인코더 · 실 디코더 몫(context 202611/20261122a S4 · 시험 단위 S-sym-IMPL-SIM-SWITCH-5 ~ 7).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('sim_temporal')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Enc { rid: string | null; framesEncoded: number | null; frameWidth: number | null; scalabilityMode: string | null }
interface In { id: string; kind: string; framesDecoded: number | null; keyFramesDecoded: number | null; freezeCount: number | null; frameWidth: number | null; pliCount: number | null }

const FREEZE_AVG_FRAMES = 30
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const byRid = (es: Enc[]) => Object.fromEntries(es.map((e) => [e.rid ?? '-', e])) as Record<string, Enc>
const video = async (p: Participant) => (await p.call<In[]>('trackStats')).find((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))

/** 같은 창의 받는 쪽 디코딩 fps 와 발행자 h 인코드 fps — 비율로 견준다(발행자가 느려져도 판정이 흔들리지 않게) */
async function window(sub: Participant, pub: Participant, ms: number): Promise<{ recv: number; sent: number; ratio: number; a: In; b: In }> {
  const a = (await video(sub))!
  const pa = byRid(await pub.call<Enc[]>('encodings'))['h']!
  await wait(ms)
  const b = (await video(sub))!
  const pb = byRid(await pub.call<Enc[]>('encodings'))['h']!
  const recv = ((b.framesDecoded ?? 0) - (a.framesDecoded ?? 0)) * 1000 / ms
  const sent = ((pb.framesEncoded ?? 0) - (pa.framesEncoded ?? 0)) * 1000 / ms
  return { recv, sent, ratio: sent > 0 ? recv / sent : 0, a, b }
}

test('SIM-LAYER-02 세 층 · 층마다 L1T3 — m 을 고르고 시간 층 상한으로 fps 가 줄었다 돌아온다', { annotation: { type: 'spec', description: 'PL-SDK-SIMULCAST-LAYERS · 정:IMPL-SIM-SWITCH · 연:RULE-PUB-RID-TO-SPATIAL' } }, async ({ browser }) => {
  const pubCtx = await browser.newContext()
  const subCtx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(pubCtx, { userId: S.user('P01') })
  await pub.call('join', ROOM, 'talk')
  const sub = await S.open(subCtx, { userId: S.user('S01'), adaptiveStream: false })
  await sub.call('join', ROOM, 'talk')
  const cam = await pub.call<{ simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam.simulcast, '시뮬캐스트로 발행됐다(아니면 층 시험이 공허하다)').toBe(true)

  // ① 발행 — 세 층이 서고 층마다 L1T3(SDK 기본값 정책:sdk.simulcastLayers)
  await expect.poll(async () => { const e = byRid(await pub.call<Enc[]>('encodings')); return ['l', 'm', 'h'].filter((r) => (e[r]?.framesEncoded ?? 0) > 0).length },
    { timeout: 20_000, message: '발행자 인코딩 l · m · h 셋이 다 프레임을 낸다' }).toBe(3)
  const enc = byRid(await pub.call<Enc[]>('encodings'))
  for (const r of ['l', 'm', 'h']) expect(enc[r]!.scalabilityMode, `${r} 층 scalabilityMode — 정책:sdk.simulcastLayers L1T3 이 인코더에 안 실렸다`).toBe('L1T3')
  const [lW, mW, hW] = [enc['l']!.frameWidth ?? 0, enc['m']!.frameWidth ?? 0, enc['h']!.frameWidth ?? 0]
  process.stdout.write(`\n  [sim_temporal] 발행 폭 l ${lW} · m ${mW} · h ${hW}\n`)
  expect(lW < mW && mW < hW, `층 폭이 l < m < h 가 아니다(${lW} · ${mW} · ${hW})`).toBe(true)

  await expect.poll(async () => (await video(sub))?.framesDecoded ?? 0, { timeout: 25_000, message: '구독자가 영상을 디코딩한다' }).toBeGreaterThan(10)
  const tid = (await video(sub))!.id

  // ② spatial 1 = m(rid 고정 번호) — 수신 폭이 그때 발행자 m 층 폭으로
  const nowW = async (rid: string) => byRid(await pub.call<Enc[]>('encodings'))[rid]?.frameWidth ?? -1
  await sub.call('setLayer', tid, { spatial: 1 })
  await expect.poll(async () => (await video(sub))?.frameWidth === await nowW('m'), { timeout: 15_000, intervals: [250], message: 'spatial 1 뒤 수신 폭이 발행자 m 층 폭이 아니다' }).toBe(true)

  // ③ h 로 올리고 시간 층 상한 2 → 0 → 2 — 받는 fps / 보내는 fps 가 약 1 → 약 1/4(L1T3 TID0) → 약 1, 그동안 얼어붙음 · 키프레임 요청이 늘지 않는다
  await sub.call('setLayer', tid, { spatial: 2, temporal: 2 })
  await expect.poll(async () => (await video(sub))?.frameWidth === await nowW('h'), { timeout: 15_000, intervals: [250], message: 'spatial 2 뒤 수신 폭이 발행자 h 층 폭이 아니다' }).toBe(true)
  await wait(2_000)
  const full = await window(sub, pub, 4_000)
  await sub.call('setLayer', tid, { temporal: 0 })
  await wait(1_000)
  // 얼어붙음은 최근 30 프레임 평균 간격으로 세므로(libwebrtc VideoQualityObserver) 평균이 줄인 fps 로 다 찬 뒤에 잰다 — 그 전에는 정상 간격 200ms 도 얼어붙음으로 센다
  const cut = (await video(sub))!
  await expect.poll(async () => ((await video(sub))?.framesDecoded ?? 0) - (cut.framesDecoded ?? 0), { timeout: 10_000, intervals: [250], message: '상한 0 뒤 30 프레임이 10초 안에 디코딩되지 않는다 — 영상이 멈췄다' }).toBeGreaterThanOrEqual(FREEZE_AVG_FRAMES)
  const low = await window(sub, pub, 4_000)
  await sub.call('setLayer', tid, { temporal: 2 })
  await wait(1_500)
  const back = await window(sub, pub, 4_000)
  const d = (x: { a: In; b: In }, k: 'freezeCount' | 'pliCount' | 'keyFramesDecoded') => (x.b[k] ?? 0) - (x.a[k] ?? 0)
  const row = (n: string, x: typeof full) => `${n} 받음 ${x.recv.toFixed(1)} / 보냄 ${x.sent.toFixed(1)} fps(비 ${x.ratio.toFixed(2)}) · 얼어붙음 Δ${d(x, 'freezeCount')} · PLI Δ${d(x, 'pliCount')} · 키프레임 Δ${d(x, 'keyFramesDecoded')}`
  process.stdout.write(`\n  [sim_temporal] ${row('상한 2', full)}\n  [sim_temporal] ${row('상한 0', low)}\n  [sim_temporal] ${row('다시 2', back)}\n`)
  expect(full.sent, `발행자 h 가 ${full.sent.toFixed(1)} fps — 발행이 서지 않아 판정이 공허하다`).toBeGreaterThan(10)
  expect(full.ratio, `상한 2 에서 받는 비 ${full.ratio.toFixed(2)} — 다 받지 못한다`).toBeGreaterThan(0.8)
  expect(low.ratio, `상한 0 에서 받는 비 ${low.ratio.toFixed(2)} — 시간 층을 안 뺐다(L1T3 TID0 은 1/4 · H264 는 dependency-descriptor 로 TID 를 읽는다)`).toBeLessThan(0.4)
  expect(low.ratio, `상한 0 에서 받는 비 ${low.ratio.toFixed(2)} — TID0 까지 빠졌다`).toBeGreaterThan(0.15)
  for (const [n, x] of [['상한 0', low], ['다시 2', back]] as const) {
    expect(d(x, 'freezeCount'), `${n} 창에서 얼어붙음 — 빼기가 디코딩을 깼다`).toBe(0)
    expect(d(x, 'pliCount'), `${n} 창에서 받는 쪽 PLI — 참조 없는 프레임을 받았다(전환점 아닌 곳에서 올렸다)`).toBe(0)
  }
  expect((low.a.pliCount ?? 0) - (cut.pliCount ?? 0), '상한 0 으로 줄이고 재기 전까지 받는 쪽 PLI — 참조 없는 프레임을 받았다').toBe(0)
  expect(back.ratio, `상한을 2 로 되돌렸는데 받는 비 ${back.ratio.toFixed(2)} — 전환점에서 안 올랐다`).toBeGreaterThan(0.8)
})
