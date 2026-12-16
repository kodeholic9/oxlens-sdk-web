// author: kodeholic (powered by Claude)
// ★실측(probe) — 전이중 영상 다중 코덱(안 B)의 3층 측정 셋(context 202612/20261214b §6-7 · 외부 검토 #6).
//   ⓐ 스크롤 — oxpeer 발행자 26(H264 13 · VP8 13 — ffmpeg 표본 · 방 코덱 H264) + 크로뮴 구독자가 받기 멈춤(paused)으로 칸을 바꾼다 →
//      구독 원격 SDP 그대로(재협상 0) · 새로 받은 트랙은 키프레임부터(keyFramesDecoded 가 는다).
//   ⓑ 정지 시간 — ⓐ 의 다시 받기마다 「멈춤을 푼 때 → 그 줄의 새 트랙 첫 디코딩 프레임」을 잰다. 그 줄의 앞 코덱(같은 SSRC 줄에서 마지막으로 본 코덱)과
//      새 코덱이 같은 것 · 다른 것으로 나눠 분포를 낸다 — 디코더는 PT 가 바뀌면 버리고 새로 짓는다(libwebrtc decoder_database.cc · 설계서 §6-7).
//   ⓒ 필드 트라이얼 — 크로뮴을 `WebRTC-Video-H26xPacketBuffer/Enabled/` 로 띄워 MIXED-CODEC-02 와 같은 H264 → VP8 → H264 한 판(H264 패킷이 다른 패킷 버퍼로 간다).
//   ★발행 봇은 받지 않는다(--no-recv) — 26 봇이 저마다 남의 영상 · 음성 25 줄씩(약 1,300 흐름)을 받으면 한 기계에 뜬 dev 클러스터(debug oxsfud)의
//   ingress · egress 큐가 넘쳐(drops ingress_queue_full · egress_queue_full) 손실 → NACK 폭주 → PLI 스로틀로 다시 받기가 느려진다. 이것은 측정 환경이 만든 부하다 —
//   실제 발행자는 다른 기계라 제 받기가 같은 SFU 를 이렇게 누르지 않는다(context 202612/20261214b 「#6 정지 시간 원인 규명」 A/B). MCM_RECV=1 이면 받는 판(재현용).
//   판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe). 단언은 「재협상 0 · 키프레임부터 · 디코딩이 는다 · 표본이 갈래마다 하나 이상」만 둔다.
import { chromium, test, type Browser } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPeer, runPeer, type PeerRun } from '../../fixtures/oxpeer.js'

const S = new Scope('mixed_codec_measure')
const MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']

let trial: Browser | null = null
const peers: PeerRun[] = []
test.describe.configure({ mode: 'serial' })
test.beforeAll(() => { buildPeer() })
test.afterEach(async () => { for (const p of peers.splice(0)) p.stop(); await S.teardown(); await trial?.close(); trial = null })

interface Stat { id: string; kind: string; userId: string | null; ssrc: number | null; codec: string | null; framesDecoded: number | null; keyFramesDecoded: number | null; packets?: number | null; pliCount?: number | null; videoWidth?: number; currentTime?: number }

async function videos(p: Participant): Promise<Stat[]> {
  return (await p.call<Stat[]>('trackStats')).filter((s) => s.kind === 'video' && !s.id.startsWith('ptt-'))
}
/** 작은 표본 — 발행자 26 이 저마다 남의 영상 25 줄을 받으므로(oxpeer 는 받기를 멈추지 않는다) 크기 · 비트레이트를 낮춰 기계 부하가 수치를 흐리지 않게 한다(160x120 · 30fps · GOP 30 · 약 100kbps) */
function smallSamples(secs = 4): { opus: string; h264: string; vp8: string } {
  const dir = mkdtempSync(join(tmpdir(), 'oxpeer-mcm-'))
  const ff = (...a: string[]): void => { execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: 'pipe' }) }
  const src = ['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=30', '-t', String(secs)]
  ff(...src, '-c:v', 'libx264', '-profile:v', 'baseline', '-tune', 'zerolatency', '-g', '30', '-b:v', '100k', '-x264-params', 'aud=1', '-f', 'h264', join(dir, 'v.h264'))
  ff(...src, '-c:v', 'libvpx', '-deadline', 'realtime', '-g', '30', '-b:v', '100k', join(dir, 'v.ivf'))
  // 음성도 실제로 보낸다 — 발행만 하고 RTP 가 없는 트랙은 서버 정체 판정(정:IMPL-ROOM-STALL)이 구독자에게 재동기를 시켜 측정 중 협상이 하나 더 난다
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(secs), '-c:a', 'libopus', '-frame_duration', '20', '-b:a', '16k', join(dir, 'a.ogg'))
  return { opus: join(dir, 'a.ogg'), h264: join(dir, 'v.h264'), vp8: join(dir, 'v.ivf') }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pct = (xs: number[], q: number): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN }

test('MC-MEAS-A·B 26 발행자(H264 · VP8 섞음) 스크롤 — 재협상 0 · 새 칸 키프레임부터 · 같은 코덱 · 다른 코덱 재배정의 정지 시간', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-SUB-MLINE-5 · K-sym-RULE-MOD-BINDING-VALUES-3' } }, async ({ browser }) => {
  test.setTimeout(300_000)
  const ROOM = S.room('scroll')
  await ensureRoom(ROOM)
  const sm = smallSamples(4)
  const ctx = await browser.newContext()
  // 칸 바꾸기는 시험이 setLayer 로 한다 — 화면 밖 타일을 adaptiveStream 이 먼저 멈추지 않게 끈다(sim_layer.spec.ts 와 같은 까닭)
  const sub = await S.open(ctx, { userId: S.user('SUB'), adaptiveStream: false })
  await sub.call('join', ROOM, 'talk')
  for (let i = 0; i < 26; i++) {
    const codec = i % 2 === 0 ? ['--h264', sm.h264] : ['--vp8', sm.vp8]
    const run = runPeer('agent_echo', ['--room', ROOM, '--secs', '200', '--user', S.user(`P${String(i).padStart(2, '0')}`), '--mode', 'file', '--opus', sm.opus, ...codec, ...(process.env.MCM_RECV === '1' ? [] : ['--no-recv'])])
    run.done.catch(() => null)
    peers.push(run)
  }
  await Promise.all(peers.map((p) => p.joined))
  // ★종류마다 줄 상한이 25 라(정 oxsfud sub FULL_VIDEO · FULL_AUDIO) 26 발행자 가운데 하나는 기다린다 — 그것이 스크롤의 전제다(설계서 §6-7).
  //   기다리는 하나는 멈춤으로 빈 줄을 먼저 받는다 · 측정은 디코딩되는 트랙으로 하고 기다리는 수를 보고에 싣는다.
  await expect.poll(async () => (await videos(sub)).filter((v) => (v.framesDecoded ?? 0) > 0).length, { message: '영상이 디코딩된다(빠진 수는 보고에)', timeout: 60_000 }).toBeGreaterThanOrEqual(24)
  // 예열 20초 — 26 봇이 들어오며 받기를 멈추기 전까지 dev 클러스터 큐가 넘친다(5초 예열은 첫 걸음들이 그 꼬리를 잰다 · 같은 #6 절 A/B) · MCM_WARM_MS 로 바꾼다
  await wait(Number(process.env.MCM_WARM_MS ?? 20_000))
  const missing = 26 - (await videos(sub)).filter((v) => (v.framesDecoded ?? 0) > 0).length
  console.log(`MC-MEAS-WAITING ${missing} — 줄 상한으로 기다리는 발행자 영상 수 · probe ${JSON.stringify((await sub.call<{ sub_tracks: { track_id?: string; kind?: string; user_id?: string; row?: string }[] }>('probe')).sub_tracks.filter((x) => x.row === 'pushed'))}`)
  const all = (await videos(sub)).filter((v) => (v.framesDecoded ?? 0) > 0)
  const codecOf = new Map(all.map((v) => [v.id, v.codec]))
  expect([[...codecOf.values()].filter((c) => c === 'video/VP8').length, [...codecOf.values()].filter((c) => c === 'video/H264').length].every((n) => n >= 11), 'VP8 · H264 가 다 섞여 있다(각 11 이상)').toBe(true)
  const sdp0 = (await sub.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? null
  expect(sdp0, '구독 원격 SDP').not.toBeNull()
  // 줄(다운링크 SSRC)마다 마지막으로 본 디코딩 수 · 키프레임 수 · 코덱 — 멈춘 트랙은 줄이 빠지면 통계가 사라지므로 빠지기 직전 값이 그 줄의 바닥이다
  const lastByRow = new Map<number, { f: number; k: number; p: number; pli: number; codec: string | null }>()
  const snap = async (): Promise<Stat[]> => {
    const vs = await videos(sub)
    for (const v of vs) if (v.ssrc !== null) lastByRow.set(v.ssrc, { f: v.framesDecoded ?? 0, k: v.keyFramesDecoded ?? 0, p: v.packets ?? 0, pli: v.pliCount ?? 0, codec: v.codec })
    return vs
  }
  const pause = async (id: string): Promise<void> => {
    await snap()
    await sub.call('setLayer', id, { paused: true })
    const t0 = Date.now()
    while (Date.now() - t0 < 5_000) {
      const v = (await snap()).find((x) => x.id === id)
      if (!v || v.ssrc === null) break
      await wait(40)
    }
    await wait(300)
  }

  // 멈춘 트랙 둘을 두고 돌린다 — 걸음마다 받는 트랙 하나를 멈추고(줄이 빈다 — 기다리던 트랙이 있으면 그것이 먼저 받는다) · 멈춰 있던 트랙 하나를 다시 받는다
  const ids = all.map((v) => v.id)
  const paused: string[] = [ids[0]!, ids[1]!]
  for (const id of paused) await pause(id)
  await wait(1_500)
  const stuck: { step: number; go: string; user: string | null; t0: number }[] = []
  let verAt = (sdp0 ?? '').split('\r\n').find((l) => l.startsWith('o=')) ?? ''
  const samples: { same: boolean; ms: number; key: number; from: string | null; to: string | null; fresh: boolean; user: string | null; t0: number; rowMs: number | null; pktMs: number | null; pli: number; recv?: number | null; dropped?: number | null; lost?: number | null; nack?: number | null }[] = []
  for (let step = 0; step < 24; step++) {
    const live = ids.filter((id) => !paused.includes(id))
    const stop = live[(step * 7 + 3) % live.length]!
    await pause(stop)
    paused.push(stop)
    const go = paused.shift()!
    type Row = { ssrc?: number; framesReceived?: number; framesDropped?: number; packetsLost?: number; nackCount?: number; keyFramesDecoded?: number; framesDecoded?: number; pliCount?: number }
    const rowsNow = async (): Promise<Map<number, Row>> => new Map((await sub.call<{ sub_tracks: Row[] }>('probe')).sub_tracks.filter((r) => typeof r.ssrc === 'number').map((r) => [r.ssrc!, r]))
    const pr0 = await rowsNow()
    const t0 = Date.now()
    await sub.call('setLayer', go, { paused: false })
    let hit: { ms: number; ssrc: number; key: number; pli: number; base: { f: number; k: number; p: number; pli: number; codec: string | null } | undefined } | null = null
    // 시각 분해(#6 정지 시간 원인 규명) — 다시 받기 → 줄을 받음(SSRC 가 섬) → 그 줄에 새 패킷 → 새 키프레임 디코딩
    let rowMs: number | null = null
    let pktMs: number | null = null
    let user: string | null = null
    while (Date.now() - t0 < 8_000) {
      const v = (await videos(sub)).find((x) => x.id === go)
      if (v) user = v.userId
      if (v && v.ssrc !== null) {
        const b = lastByRow.get(v.ssrc)
        rowMs ??= Date.now() - t0
        if (pktMs === null && (v.packets ?? 0) > (b?.p ?? 0) && v.codec === codecOf.get(go)) pktMs = Date.now() - t0
        if (v.codec === codecOf.get(go) && (v.framesDecoded ?? 0) > (b?.f ?? 0) && (v.keyFramesDecoded ?? 0) > (b?.k ?? 0)) { hit = { ms: Date.now() - t0, ssrc: v.ssrc, key: (v.keyFramesDecoded ?? 0) - (b?.k ?? 0), pli: (v.pliCount ?? 0) - (b?.pli ?? 0), base: b }; break }
      }
      await wait(20)
    }
    const now = (await videos(sub)).find((x) => x.id === go)
    if (!hit) {
      console.log(`MC-MEAS-STUCK ${JSON.stringify({ step, go, user, t0, rowMs, pktMs, base: now?.ssrc !== null && now?.ssrc !== undefined ? lastByRow.get(now.ssrc) : null, stat: now, paused })}`)
      stuck.push({ step, go, user, t0 })
      await snap()
      continue
    }
    const from = hit.base?.codec ?? null
    const to = codecOf.get(go) ?? null
    const pr1 = (await rowsNow()).get(hit.ssrc)
    const r0 = pr0.get(hit.ssrc) ?? {}
    const dd = (k: keyof Row): number | null => (pr1?.[k] === undefined ? null : (pr1[k] as number) - ((r0[k] as number | undefined) ?? 0))
    samples.push({ same: from === to, ms: hit.ms, key: hit.key, from, to, fresh: hit.base === undefined, user, t0, rowMs, pktMs, pli: hit.pli, recv: dd('framesReceived'), dropped: dd('framesDropped'), lost: dd('packetsLost'), nack: dd('nackCount') })
    const ver = ((await sub.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? '').split('\r\n').find((l) => l.startsWith('o=')) ?? ''
    if (ver !== verAt) { console.log(`MC-MEAS-RENEGO ${JSON.stringify({ step, stop, go, from: verAt, to: ver, tr: ((await sub.call<{ transitions: unknown[] }>('probe')).transitions ?? []).slice(-40) })}`); verAt = ver }
    await snap()
  }
  const sdp1 = (await sub.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? null
  const same = samples.filter((s) => s.same).map((s) => s.ms)
  const diff = samples.filter((s) => !s.same).map((s) => s.ms)
  const report = { missing, stuck: stuck.length, steps: samples.length, same: { n: same.length, p50: pct(same, 0.5), p95: pct(same, 0.95), max: Math.max(...same) }, diff: { n: diff.length, p50: pct(diff, 0.5), p95: pct(diff, 0.95), max: Math.max(...diff) }, samples }
  console.log(`MC-MEAS ${JSON.stringify(report)}`)
  test.info().annotations.push({ type: 'measure', description: JSON.stringify(report) })
  if (sdp1 !== sdp0) {
    const a0 = (sdp0 ?? '').split('\r\n'), a1 = (sdp1 ?? '').split('\r\n')
    console.log(`MC-MEAS-SDPDIFF ${JSON.stringify({ m0: a0.filter((l) => l.startsWith('m=')).length, m1: a1.filter((l) => l.startsWith('m=')).length, only0: a0.filter((l) => !a1.includes(l)).slice(0, 12), only1: a1.filter((l) => !a0.includes(l)).slice(0, 12) })}`)
  }
  expect(stuck, `ⓑ 다시 받은 트랙은 모두 8초 안에 키프레임부터 디코딩된다 — 멈춘 걸음 ${JSON.stringify(stuck)}`).toEqual([])
  expect(sdp1, 'ⓐ 스크롤 24걸음 — 구독 원격 SDP 가 첫 판과 같다(빈 줄 되쓰기 · 코덱이 다른 트랙에도 재협상 0)').toBe(sdp0)
  expect(samples.every((s) => s.key >= 1), `ⓐ 다시 받은 트랙은 키프레임부터 — 키프레임 증가 ${samples.map((s) => s.key).join(',')}`).toBe(true)
  expect([same.length > 0, diff.length > 0, samples.every((x) => !x.fresh)], 'ⓑ 같은 코덱 · 다른 코덱 재배정이 둘 다 하나 이상(공허한 비교 아님) · 다시 받은 트랙은 모두 있던 줄을 받는다(새 줄 0)').toEqual([true, true, true])
})

test('MC-MEAS-C 필드 트라이얼 WebRTC-Video-H26xPacketBuffer 를 켠 크로뮴 — 같은 줄 H264 → VP8 → H264 가 재협상 없이 디코딩된다', { annotation: { type: 'spec', description: 'K-sym-RULE-MOD-BINDING-VALUES-3' } }, async () => {
  test.setTimeout(180_000)
  const ROOM = S.room('trial')
  await ensureRoom(ROOM)
  trial = await chromium.launch({ args: [...MEDIA, '--force-fieldtrials=WebRTC-Video-H26xPacketBuffer/Enabled/'] })
  const ctx = await trial.newContext()
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const trials = await a.page.evaluate(() => navigator.userAgent)
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  const c = await S.open(ctx, { userId: S.user('U03') })
  await c.call('join', ROOM, 'talk')
  const legs: { who: Participant; codec?: 'VP8'; want: string }[] = [{ who: b, want: 'video/H264' }, { who: c, codec: 'VP8', want: 'video/VP8' }, { who: b, want: 'video/H264' }]
  let row: number | null = null
  let sdp: string | null = null
  const got: { want: string; frames: number; keys: number }[] = []
  for (const [i, leg] of legs.entries()) {
    const v = await leg.who.call<{ id: string }>('enableCamera', leg.codec ? { encoding: { codec: leg.codec } } : {})
    await expect.poll(async () => (await videos(a)).find((x) => x.id === v.id)?.codec ?? null, { message: `${i + 1}번째 실림 — 받은 코덱`, timeout: 20_000 }).toBe(leg.want)
    const s0 = (await videos(a)).find((x) => x.id === v.id)!
    await expect.poll(async () => ((await videos(a)).find((x) => x.id === v.id)?.framesDecoded ?? 0) - (s0.framesDecoded ?? 0), { message: `${i + 1}번째 실림 — 디코딩 프레임이 는다`, timeout: 10_000 }).toBeGreaterThan(30)
    const s1 = (await videos(a)).find((x) => x.id === v.id)!
    got.push({ want: leg.want, frames: (s1.framesDecoded ?? 0) - (s0.framesDecoded ?? 0), keys: s1.keyFramesDecoded ?? 0 })
    const remote = (await a.call<{ remote: string | null } | null>('sdpDump'))?.remote ?? null
    if (row === null) { row = s1.ssrc; sdp = remote }
    expect(s1.ssrc, `${i + 1}번째 실림 — 같은 줄`).toBe(row)
    expect(remote, `${i + 1}번째 실림 — 재협상 0`).toBe(sdp)
    await leg.who.call('stopLocal', v.id)
    await expect.poll(async () => (await a.call<{ detail: { id: string } }[]>('events', 'remoteEnded')).some((e) => e.detail.id === v.id), { message: `${i + 1}번째 실림 — 줄이 빈다`, timeout: 10_000 }).toBe(true)
  }
  console.log(`MC-MEAS-C ${JSON.stringify({ ua: trials, legs: got })}`)
  test.info().annotations.push({ type: 'measure', description: JSON.stringify({ legs: got }) })
})
