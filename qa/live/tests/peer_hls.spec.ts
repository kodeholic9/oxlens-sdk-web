// author: kodeholic (powered by Claude)
// ★3층의 몫 — 서버사이드 SDK(oxpeer) 녹화기의 HLS 결과물(fMP4 · SDK:RULE-PLAT-REC-HLS · context 202611/20261110b)을 ★브라우저 재생기가 실제로 재생 · 디코드한다.
//   PEER-MIX-03 브라우저(크로미움 실 인코더 H264 + Opus)가 발행 → 녹화기 `--hls` → 크로미움 기본 HLS 재생기가 끝까지(ENDLIST) 재생.
//   PEER-MIX-04 해상도가 바뀌는 진짜 H264(ffmpeg 640x360 → 320x180) + Opus 를 공개 결과물 HlsSink 로 지은 목록(실측 `scripts/media_check.sh`)을 ★끊김 · init 교체를 건너 재생.
//     ★ffmpeg HLS 읽개는 재생 목록 중간의 EXT-X-MAP 교체를 따라가지 않아 실패했다(20261110) — 실제 재생기가 판정한다.
//   와이어 · 조각 구조 · 디코드 시각은 2층(peer_hls_streams)이 본다 — 여기는 재생기가 판정을 바꾸는 것만.
import { test, type Page } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { OXPEER_DIR, buildPeer, runPeer } from '../fixtures/oxpeer.js'
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'

const S = new Scope('peer_hls')
/** 정적 서버 뿌리(playwright.config webServer — `oxlens-sdk-web`) 아래에 둬야 같은 출처로 재생한다 */
const ROOT = resolve('..', '..')
const OUT = resolve('test-results', 'peer-hls')

test.beforeAll(() => { buildPeer() })
test.afterEach(async () => { await S.teardown() })

interface Played {
  ended: boolean
  error: number | null
  duration: number
  currentTime: number
  width: number
  widths: string[]
  frames: number
  dropped: number
  audioBytes: number
}

/** 그 목록을 기본 재생기로 끝까지(2배속) 재생하고 수치를 잰다 — 폭 차례는 재생 중 0.25초마다 */
async function play(page: Page, playlist: string, timeoutMs: number): Promise<Played> {
  await page.goto('/qa/page.html')
  const url = '/' + relative(ROOT, playlist).split('\\').join('/')
  return page.evaluate(async ({ url, timeoutMs }) => {
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    document.body.appendChild(v)
    const widths: string[] = []
    const tick = setInterval(() => {
      const w = `${v.videoWidth}x${v.videoHeight}`
      if (v.videoWidth && widths[widths.length - 1] !== w) widths.push(w)
    }, 250)
    v.src = url
    await new Promise<void>((res) => {
      const t = setTimeout(res, timeoutMs)
      v.addEventListener('ended', () => { clearTimeout(t); res() })
      v.addEventListener('error', () => { clearTimeout(t); res() })
      v.addEventListener('loadedmetadata', () => { v.playbackRate = 2; void v.play() })
    })
    clearInterval(tick)
    const q = v.getVideoPlaybackQuality()
    const ext = v as unknown as { webkitAudioDecodedByteCount?: number }
    return {
      ended: v.ended, error: v.error?.code ?? null, duration: v.duration, currentTime: v.currentTime, width: v.videoWidth, widths,
      frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, audioBytes: ext.webkitAudioDecodedByteCount ?? -1,
    }
  }, { url, timeoutMs })
}

test('PEER-MIX-03 브라우저 발행을 oxpeer 녹화기가 HLS 로 쓰고 기본 재생기가 끝까지 재생한다', { annotation: { type: 'spec', description: 'SDK:RULE-PLAT-REC-HLS · SDK:RULE-PLAT-SERVER' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const ROOM = S.room('rec')
  await ensureRoom(ROOM)
  const ctx = await browser.newContext()
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  await a.call('enableMic')
  await a.call('enableCamera')
  const out = join(OUT, 'mix03')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const rec = runPeer('oxrec', ['--room', ROOM, '--out', out, '--secs', '14', '--user', S.user('REC'), '--hls'])
  await rec.joined
  const summary = await rec.done
  const streams = (summary.hls as Array<{ owner?: string; refused?: string | null; event: string; segments: unknown[]; keyframe_requests: number; over_target: number }>) ?? []
  const mine = streams.find((s) => s.owner === S.user('U01'))
  expect(mine, '브라우저 사람의 HLS 묶음이 있다 — 없으면 받지도 못했다').toBeTruthy()
  expect(mine!.refused ?? null, '방 코덱 H264 — 거절이 아니다').toBeNull()
  expect(mine!.segments.length, '14초 녹화 · 목표 4초 — 조각 셋 이상').toBeGreaterThanOrEqual(3)
  expect(mine!.over_target, '브라우저는 주기 키프레임이 없다 — 요청한 키가 와서 TARGETDURATION 안에 잘렸다(M4)').toBe(0)
  expect(mine!.keyframe_requests, '조각 경계마다 키프레임을 요청했다').toBeGreaterThanOrEqual(mine!.segments.length - 1)
  const p = await (await browser.newContext()).newPage()
  const r = await play(p, mine!.event, 30_000)
  // ★재생 목록을 회차 보고에 붙여 남긴다 — 「해상도가 바뀔 때마다 새 init + 끊김」을 그 판으로 대조한다(김대리 검토 #10 · 202611/20261110e)
  await test.info().attach('event.m3u8', { path: mine!.event, contentType: 'application/vnd.apple.mpegurl' })
  const pl = readFileSync(mine!.event, 'utf8')
  const discs = (pl.match(/^#EXT-X-DISCONTINUITY$/gm) ?? []).length
  const maps = (pl.match(/^#EXT-X-MAP:/gm) ?? []).length
  console.log('[PEER-MIX-03]', JSON.stringify({ ...r, discs, maps }))
  expect(maps, 'init 은 처음 하나 + 끊김마다 하나').toBe(discs + 1)
  expect(discs, '재생 중 본 화면 크기가 바뀐 횟수만큼은 끊김이 있다(SPS 가 바뀌면 새 init — SDK:RULE-PLAT-REC-HLS 끊김)').toBeGreaterThanOrEqual(r.widths.length - 1)
  expect(r.error, '재생기 오류 — fMP4 · 목록을 재생기가 거부했다').toBeNull()
  expect(r.ended, 'ENDLIST 까지 재생했다').toBe(true)
  expect(r.width, '폭이 0 이면 검은 화면이다').toBeGreaterThan(0)
  expect(r.frames, '디코드한 영상 프레임(초당 10 이상)').toBeGreaterThan(r.duration * 10)
  expect(r.dropped, '버린 프레임이 디코드한 것의 10% 를 넘지 않는다').toBeLessThan(r.frames / 10)
  expect(r.audioBytes, 'Opus 음성을 디코드했다').toBeGreaterThan(0)
})

test('PEER-MIX-05 해상도 고정 발행 — 요청한 키프레임이 와서 목표 길이 T 마다 자른다(끊김 없는 경계 · 조각 길이 ≈ T)', { annotation: { type: 'spec', description: 'SDK:RULE-PLAT-REC-HLS · SDK:RULE-PLAT-SERVER' } }, async ({ browser }) => {
  // ★PEER-MIX-03 은 브라우저 인코더가 올라가는 해상도(대역 추정이 오르는 동안 크기가 바뀐다) 위에서 잰다 — 조각이 크기 바뀜(끊김)에서도 잘린다.
  //   이 판은 ★해상도를 처음부터 고정해(단일 층 · 캡처 320×180 — 인코더가 올라갈 위가 없다 · maintain-resolution) 「T 로 자르는 길」만 남긴다 — 요청한 키프레임이 돌아오지 않으면(PLI 길 결함) 조각이 T 로 안 잘려 빨강이다.
  test.setTimeout(120_000)
  const ROOM = S.room('rec5')
  await ensureRoom(ROOM)
  const ctx = await browser.newContext()
  const a = await S.open(ctx, { userId: S.user('U05') })
  await a.call('join', ROOM, 'talk')
  await a.call('enableMic')
  await a.call('enableCamera', { simulcast: false, width: 320, height: 180, frameRate: 15, encoding: { degradationPreference: 'maintain-resolution', maxBitrate: 500_000 } })
  const out = join(OUT, 'mix05')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const rec = runPeer('oxrec', ['--room', ROOM, '--out', out, '--secs', '14', '--user', S.user('REC5'), '--hls'])
  await rec.joined
  const summary = await rec.done
  const streams = (summary.hls as Array<{ owner?: string; refused?: string | null; event: string; segments: unknown[]; keyframe_requests: number; over_target: number }>) ?? []
  const mine = streams.find((s) => s.owner === S.user('U05'))
  expect(mine, '브라우저 사람의 HLS 묶음이 있다').toBeTruthy()
  const pl = readFileSync(mine!.event, 'utf8')
  await test.info().attach('event.m3u8', { path: mine!.event, contentType: 'application/vnd.apple.mpegurl' })
  const durs = [...pl.matchAll(/^#EXTINF:([0-9.]+)/gm)].map((m) => Number(m[1]))
  const discs = (pl.match(/^#EXT-X-DISCONTINUITY$/gm) ?? []).length
  const maps = (pl.match(/^#EXT-X-MAP:/gm) ?? []).length
  console.log('[PEER-MIX-05]', JSON.stringify({ segments: mine!.segments.length, durs, discs, maps, keyframe_requests: mine!.keyframe_requests, over_target: mine!.over_target }))
  expect(mine!.segments.length, '14초 녹화 · 목표 4초 — 조각 셋 이상').toBeGreaterThanOrEqual(3)
  expect(maps, '해상도가 고정이라 init 은 하나다 — 크기가 바뀌었다면 이 판의 전제가 깨졌다').toBe(1)
  expect(discs, '처음 init 말고는 끊김이 없다(크기가 안 바뀐다)').toBeLessThanOrEqual(1)
  expect(durs.length - Math.max(discs, 1), 'T 로 잘린 경계(DISCONTINUITY 없는 경계) 수 — 조각 수 − 끊김 수').toBeGreaterThanOrEqual(2)
  for (const d of durs.slice(0, -1)) {
    expect(d, '조각 길이 ≈ T(4 s) + 키프레임 도착 여유').toBeGreaterThanOrEqual(3.9)
    // ★상한 5.5 s 의 근거 — SDK:RULE-PLAT-REC-HLS 「자르기」: 목표 T(기본 4 s) 지난 뒤 영상 첫 키프레임에서 자르고, T − 1 s 에 키프레임을 요청한다
    //   (키 요청은 「원함 상태」 — 정리층이 T 이상 키가 올 때까지 간격마다 다시 요청한다 · 2e). 서버는 같은 발행자의 PLI 를 간격 1 s(정책 `pli_throttle_high_ms` = 1000 · 경계 ≥ 1000)로 거른다.
    //   그래서 요청 하나가 서버 간격에 걸려 버려져도(`pli_throttled`) 1 s 뒤 다시 나가 키가 온다 → 그 조각은 T + 1 s + 왕복 · 인코더 도착 여유 ≈ 5.15~5.3 s 에서 잘린다.
    //   계산: 4.0(T) + 1.0(서버 간격) + 0.5(왕복 · 인코딩 여유) = 5.5. 규격 TARGETDURATION(6 = ⌈1.5T⌉) 안이다 — 넘으면(`over_target`) 요청이 회복되지 못한 것이라 아래에서 따로 0 을 요구한다.
    //   (옛 상한 4.6 s 는 이 재요청을 몰라 걸린 회차 9/12 를 빨갛게 했다 — 2e 시험 기록 context 202611/20261128a)
    expect(d, '조각 길이 ≈ T + 0.1~0.3 s(걸리면 T + 1 s) — 그보다 길면 요청한 키프레임이 안 온 것').toBeLessThanOrEqual(5.5)
  }
  expect(mine!.over_target, 'TARGETDURATION 안에 잘렸다').toBe(0)
  expect(mine!.keyframe_requests, '조각 경계마다 키프레임을 요청했다').toBeGreaterThanOrEqual(mine!.segments.length - 1)
  const p = await (await browser.newContext()).newPage()
  const r = await play(p, mine!.event, 30_000)
  expect(r.widths.length, '재생 중 본 화면 크기가 하나(해상도 고정)').toBe(1)
  expect(r.error, '재생기 오류').toBeNull()
  expect(r.ended, 'ENDLIST 까지 재생했다').toBe(true)
})

test('PEER-MIX-04 해상도가 바뀐 HLS(끊김 · init 교체)를 기본 재생기가 건너 재생한다', { annotation: { type: 'spec', description: 'SDK:RULE-PLAT-REC-HLS' } }, async ({ browser }) => {
  test.setTimeout(240_000)
  execFileSync('bash', ['scripts/media_check.sh'], { cwd: OXPEER_DIR, stdio: 'pipe' })
  const out = join(OUT, 'mix04')
  rmSync(out, { recursive: true, force: true })
  cpSync(join(OXPEER_DIR, 'target', 'media-check', 'hls', 'mkvcheck-u'), out, { recursive: true })
  const p = await (await browser.newContext()).newPage()
  const r = await play(p, join(out, 'event.m3u8'), 30_000)
  console.log('[PEER-MIX-04]', JSON.stringify(r))
  expect(r.error, '재생기 오류 — 끊김 뒤 새 init 을 재생기가 거부했다').toBeNull()
  expect(r.ended, 'ENDLIST 까지 — 끊김에서 멎지 않았다').toBe(true)
  expect(r.widths, '화면 크기가 640x360 → 320x180 으로 바뀐다(새 init 의 SPS)').toEqual(['640x360', '320x180'])
  expect(r.frames, '디코드한 영상 프레임(표본 120)').toBeGreaterThanOrEqual(110)
  expect(r.audioBytes, 'Opus 음성을 디코드했다').toBeGreaterThan(0)
})
