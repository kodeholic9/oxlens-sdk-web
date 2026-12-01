// author: kodeholic (powered by Claude)
// spec: SDK:RULE-DIAG-FRAMES 켬 · PL-SDK-FRAME-TAP · model: claude-opus-5-5
// ★실측 탐침(게이트 밖) — SDK 프레임 단위 측정(통과 변환 · 그려진 프레임)을 늘 켜 둘지 봇 방만 켤지 가르는 부하 A/B(202612/20261201b §7).
//   같은 일을 `frameTap` 끔 · 켬으로 번갈아(끔 · 켬 · 끔 · 켬) 돌린다 — 폰 꼴(384×693 · 터치 · DPR 2.8) · CPU 느리게(CDP Emulation.setCPUThrottlingRate — 기본 4배 · OX_TAP_THROTTLE).
//   일: 에코 봇 방 · 카메라 켬(내 영상 송신 · 봇이 되돌린 영상 수신 · 요소에 붙임 · adaptiveStream 끔 — 폰 화면 밖이라 멈추지 않게 데모 에코와 같이) · 3초 말하기 × 3(되울림까지).
//   잰 것(창 하나): 모든 크롬 프로세스 CPU 초(CDP SystemInfo.getProcessInfo — 통과 변환 일꾼은 렌더러 안) · 렌더러 CPU 초 · 메인 스레드 TaskDuration · ScriptDuration(Performance.getMetrics) ·
//   JS 힙(GC 뒤) · 되울림 시작까지(놓은 때 → 봇이 화자) · 받는 음성 지터 버퍼 평균 지연(ΔjitterBufferDelay / ΔjitterBufferEmittedCount) · 받는 영상 디코딩 fps.
//   판정하지 않는다 — 값을 찍는다(결정은 기록 §7 · 판단 목록).
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../../fixtures/scope.js'
import { CHROMIUM_MEDIA } from '../../playwright.config.js'

const S = new Scope('frametap_load')
const THROTTLE = Number(process.env.OX_TAP_THROTTLE ?? '4')
const ROUNDS = (process.env.OX_TAP_ORDER ?? 'off,on,off,on').split(',').map((x) => x === 'on')
const PHONE_ARGS = [...CHROMIUM_MEDIA.filter((a) => !a.startsWith('--autoplay-policy')), '--autoplay-policy=no-user-gesture-required']
test.use({ viewport: { width: 384, height: 693 }, deviceScaleFactor: 2.8, hasTouch: true, isMobile: true, launchOptions: { args: PHONE_ARGS } })
test.afterEach(async () => { await S.teardown() })

interface Who { userId: string; participantType: string }
interface Stat { id: string; kind: string; jbDelay: number | null; jbEmitted: number | null; framesDecoded: number | null; packets: number | null }
interface Proc { type: string; id: number; cpuTime: number }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const r2 = (x: number): number => Math.round(x * 100) / 100
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)

test('FRAMETAP-LOAD frameTap 끔 · 켬 부하 A/B — 폰 꼴 · CPU 느리게', { annotation: { type: 'spec', description: 'PL-SDK-FRAME-TAP · SDK:RULE-DIAG-FRAMES' } }, async ({ browser }) => {
  test.setTimeout(60_000 + ROUNDS.length * 70_000)
  const bcdp = await browser.newBrowserCDPSession()
  const procs = async (): Promise<Proc[]> => ((await bcdp.send('SystemInfo.getProcessInfo')) as { processInfo: Proc[] }).processInfo
  const rows: Record<string, unknown>[] = []
  for (const [k, on] of ROUNDS.entries()) {
    const ctx = await browser.newContext()
    const me = await S.open(ctx, { userId: S.user(`U${k}`), sdkFrameTap: on, adaptiveStream: false })
    const cdp = await ctx.newCDPSession(me.page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
    await cdp.send('Performance.enable')
    const made = await createBotRoom(me.userId)
    expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
    const room = made.body.room_id!
    await me.call('join', room, 'talk')
    let bot: string | null = null
    await expect.poll(async () => (bot = (await me.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null), { timeout: 15_000 }).not.toBeNull()
    await me.call('pttEnable', room)
    await me.call('enableCamera', { simulcast: false })
    await expect.poll(async () => (await me.call<{ kind: string; userId: string | null }[]>('remoteTracks')).some((t) => t.kind === 'video' && t.userId === bot), { timeout: 20_000 }).toBe(true)
    await wait(3_000)

    const metric = async (): Promise<Record<string, number>> => Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map((m) => [m.name, m.value]))
    const stats = (): Promise<Stat[]> => me.call<Stat[]>('trackStats')
    const p0 = await procs()
    const m0 = await metric()
    const s0 = await stats()
    const t0 = Date.now()
    const returns: number[] = []
    for (let i = 0; i < 3; i++) {
      await me.call('press', room)
      await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('has_permission')
      await wait(3_000)
      await me.call('release', room)
      const rel = Date.now()
      await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [10] }).toBe(bot)
      returns.push(Date.now() - rel)
      await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 15_000, intervals: [50] }).toBeNull()
      await wait(500)
    }
    const secs = (Date.now() - t0) / 1000
    const p1 = await procs()
    const m1 = await metric()
    const s1 = await stats()
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = (await metric())['JSHeapUsedSize'] ?? NaN
    const cpu = (pred: (p: Proc) => boolean): number => p1.filter(pred).reduce((a, p) => a + p.cpuTime - (p0.find((q) => q.id === p.id && q.type === p.type)?.cpuTime ?? 0), 0)
    const audio = (l: Stat[]): Stat | undefined => l.find((t) => t.kind === 'audio' && t.id.startsWith('ptt-'))
    const video = (l: Stat[]): Stat | undefined => l.filter((t) => t.kind === 'video' && t.packets !== null).sort((a, b) => (b.packets ?? 0) - (a.packets ?? 0))[0]
    const a0 = audio(s0)
    const a1 = audio(s1)
    const jb = a0 && a1 && (a1.jbEmitted ?? 0) > (a0.jbEmitted ?? 0) ? (((a1.jbDelay ?? 0) - (a0.jbDelay ?? 0)) / ((a1.jbEmitted ?? 0) - (a0.jbEmitted ?? 0))) * 1000 : NaN
    const v0 = video(s0)
    const v1 = video(s1)
    const probe = await me.call<{ sub_tracks?: { kind: string; frames?: { n: number } }[]; talks?: unknown[] }>('probe')
    const row = {
      tap: on ? 'on' : 'off', throttle: THROTTLE, secs: r2(secs),
      cpu_all_pct: r2((cpu(() => true) / secs) * 100), cpu_renderer_pct: r2((cpu((p) => p.type === 'renderer') / secs) * 100),
      main_task_pct: r2((((m1['TaskDuration'] ?? 0) - (m0['TaskDuration'] ?? 0)) / secs) * 100), script_pct: r2((((m1['ScriptDuration'] ?? 0) - (m0['ScriptDuration'] ?? 0)) / secs) * 100),
      heap_mb: r2(heap / 1048576), echo_return_ms: Math.round(mean(returns)), jb_ms: r2(jb),
      video_fps: v0 && v1 ? r2(((v1.framesDecoded ?? 0) - (v0.framesDecoded ?? 0)) / secs) : null,
      sdk_frames_seen: (probe.sub_tracks ?? []).some((t) => (t.frames?.n ?? 0) > 0), talks: (probe.talks ?? []).length,
    }
    rows.push(row)
    process.stdout.write(`  [frametap_load] ${JSON.stringify(row)}\n`)
    expect(row.sdk_frames_seen, `켬이면 SDK 프레임 칸이 있고 끔이면 없다(${row.tap})`).toBe(on)
    await S.teardown()
    await ctx.close()
  }
  const avg = (tap: string, k: string): number => r2(mean(rows.filter((r) => r['tap'] === tap).map((r) => Number(r[k]))))
  const keys = ['cpu_all_pct', 'cpu_renderer_pct', 'main_task_pct', 'script_pct', 'heap_mb', 'echo_return_ms', 'jb_ms', 'video_fps']
  process.stdout.write(`  [frametap_load] 평균 off ${JSON.stringify(Object.fromEntries(keys.map((k) => [k, avg('off', k)])))}\n`)
  process.stdout.write(`  [frametap_load] 평균 on  ${JSON.stringify(Object.fromEntries(keys.map((k) => [k, avg('on', k)])))}\n`)
})
