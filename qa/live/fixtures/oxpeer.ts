// author: kodeholic (powered by Claude)
// 서버사이드 SDK(oxpeer) 를 3층에 섞는다(context 202611/20261108d R9) — 브라우저와 서버사이드 참가자가 한 방에서 주고받는다.
// ★3층의 몫만 본다 — oxpeer 가 낸 진짜 코덱 표본(ffmpeg)을 브라우저가 디코드하나 · AI 브리지가 방에 낸 음성이 들리나. 녹음 · 녹화 결과물은 녹음 유닛 oxtapd 몫이다(context 202611/20261128b).
// oxpeer 예제 agent_echo · AI 브리지 oxbridge-ai(워크스페이스 crates/ 꼴 context 202611/20261112g)는 하네스가 짓고 띄워 ★결과물만 읽는다(2층 labs 와 같은 출처 분리). cargo · ffmpeg 가 없으면 건너뛰지 않고 실패한다(값이 0 ≠ 못 쟀다).
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE } from './env.js'

/** `oxlens/oxlens-sdk-peer` — `OXLENS_SDK_PEER` 가 있으면 그 자리 · 없으면 이 저장소(`oxlens/oxlens-sdk-web`) 옆 */
export const PEER_REPO = process.env.OXLENS_SDK_PEER ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'oxlens-sdk-peer')
/** oxpeer 라이브러리 · 예제는 공개 서버 저장소 `oxlens/oxlens-sfu/crates/oxpeer` — 예제 실행 파일은 그 워크스페이스 target · `OXE2E_SERVER_REPO` 가 있으면 그 자리(하네스 전체의 서버 저장소 이름 — scripts/gate.mjs · labs oxe2epy · scope.ts 와 같다) */
export const SFU_REPO = process.env.OXE2E_SERVER_REPO ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'oxlens-sfu')
const EXAMPLE = (name: string): string => join(SFU_REPO, 'target', 'debug', 'examples', name)

/** 실행 파일 · 예제를 짓는다 — 옛 바이너리로 넘어가지 않는다 */
export function buildPeer(): void {
  execFileSync('cargo', ['build', '--offline', '-p', 'oxpeer', '--features', 'record', '--example', 'agent_echo'], { cwd: SFU_REPO, stdio: 'pipe' })
  // AI 에이전트 브리지(oxbridge-ai — SDK:RULE-PLAT-AGENT · context 202611/20261112a) — 워크스페이스 멤버 실행 파일
  execFileSync('cargo', ['build', '--offline', '-p', 'oxbridge-ai'], { cwd: PEER_REPO, stdio: 'pipe' })
}

/** ffmpeg 로 진짜 표본 — Opus(20ms) · H264(baseline · AUD 경계 · GOP 30) · VP8(IVF) */
export function makeSamples(secs = 3): { dir: string; opus: string; h264: string; vp8: string } {
  const dir = mkdtempSync(join(tmpdir(), 'oxpeer-3l-'))
  const ff = (...a: string[]): void => { execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: 'pipe' }) }
  const src = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', String(secs)]
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(secs), '-c:a', 'libopus', '-frame_duration', '20', '-b:a', '32k', join(dir, 'a.ogg'))
  ff(...src, '-c:v', 'libx264', '-profile:v', 'baseline', '-tune', 'zerolatency', '-g', '30', '-x264-params', 'aud=1', '-f', 'h264', join(dir, 'v.h264'))
  ff(...src, '-c:v', 'libvpx', '-deadline', 'realtime', '-g', '30', '-b:v', '800k', join(dir, 'v.ivf'))
  return { dir, opus: join(dir, 'a.ogg'), h264: join(dir, 'v.h264'), vp8: join(dir, 'v.ivf') }
}

/** ★oxpeer 는 1pc 고정이다(규격 context 42f385e8 — 2pc 폐지). 실행 파일은 모드 인자를 모른다 — 모르는 인자는 종료 코드 2 라 3층도 모드 인자를 싣지 않는다.
 *  1pc 인지는 요약 `session_pc_mode`(BIND 확정값)로 단언한다(`tests/peer_mixed.spec.ts`). */

export interface PeerRun {
  /** 입장 줄이 나오면 풀린다 */
  readonly joined: Promise<void>
  /** 끝나면 표준 출력 마지막 JSON 줄 */
  readonly done: Promise<Record<string, unknown>>
  /** 시험이 먼저 끝났을 때(빨강 포함) 띄운 프로세스를 거둔다 — 같은 user 로 다음 판의 세션을 밀어내지 않게 */
  stop(): void
}

/** 실행 파일 · 예제 하나를 띄운다 — `[agent_echo]`/`[oxbridge-ai]` 의 「들어왔다」 줄을 기다리고 · 끝나면 요약 JSON */
export function runPeer(name: 'agent_echo' | 'oxbridge-ai', args: string[]): PeerRun {
  const bin = name === 'agent_echo' ? EXAMPLE(name) : join(PEER_REPO, 'target', 'debug', name)
  const p = spawn(bin, ['--base', BASE, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  let joinedResolve: () => void = () => {}
  const joined = new Promise<void>((res) => { joinedResolve = res })
  p.stdout.on('data', (d: Buffer) => { out += d.toString() })
  p.stderr.on('data', (d: Buffer) => {
    err += d.toString()
    if (err.includes('들어왔다')) joinedResolve()
  })
  const done = new Promise<Record<string, unknown>>((res, rej) => {
    p.on('close', (code) => {
      // 진단용(선택) — `QA_PEER_LOG_DIR` 가 있으면 실행 파일의 표준 오류(운영 로그 · 진단 줄)를 파일로 남긴다(실패 때만 꼬리 600자를 보이던 것을 되돌려 볼 수 있게)
      if (process.env.QA_PEER_LOG_DIR) { try { mkdirSync(process.env.QA_PEER_LOG_DIR, { recursive: true }); writeFileSync(`${process.env.QA_PEER_LOG_DIR}/${name}-${Date.now()}.log`, err) } catch { /* 진단이 시험을 깨지 않는다 */ } }
      const line = out.split('\n').filter((x) => x.startsWith('{')).pop()
      if (code !== 0 || !line) rej(new Error(`${name} 실패(rc=${code}) — ${err.slice(-600)}`))
      else res(JSON.parse(line) as Record<string, unknown>)
    })
  })
  return { joined, done, stop: () => { if (p.exitCode === null) p.kill('SIGTERM') } }
}
