// author: kodeholic (powered by Claude)
// 소스 가드 — 「그 길이 코드에 0 개」인 규격 문장(연:성립 조건 · SDK 정의서 이벤트)을 SDK 소스에서 잰다(브라우저 없이).
// 가드는 무엇을 안 하는지를 소스 본문에서 읽는다 — 짧은 문장이라도 그 길을 새로 더하면 빨개진다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as ROOM from '../src/domain/gen/room_client.js'

declare const __SDK_SRC__: string
declare const __LEDGER_IR__: string
const SRC = __SDK_SRC__
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')
const all = (dir: string): string[] => readdirSync(join(SRC, dir)).flatMap((x) => statSync(join(SRC, dir, x)).isDirectory() ? all(join(dir, x)) : x.endsWith('.ts') ? [join(dir, x)] : [])
/** 줄 주석 · 블록 주석을 뺀다 — 설명 문장이 가드에 걸리지 않게 */
const code = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

test('C-cond-RULE-DOC-COND-INDEX-19① — WS Close code 를 읽는 클라 경로 0 — 소켓 닫힘 핸들러는 이벤트 인자를 받지 않고 사유는 LEAVE 프레임만 읽는다', () => {
  const sig = code(read('internal/ses/signaling.ts'))
  assert.ok(/ws\.onclose = \(\) =>/.test(sig), 'C-cond-RULE-DOC-COND-INDEX-19① — onclose 는 인자 없는 핸들러(닫힘 이벤트를 안 읽는다)')
  for (const f of all('')) {
    const c = code(read(f))
    assert.ok(!/CloseEvent|\.wasClean|\bev(ent)?\.code\b|\be\.code\b[^a-zA-Z]*===?\s*\d{4}/.test(c), `C-cond-RULE-DOC-COND-INDEX-19① — ${f} 가 WS Close code 를 읽는다`)
  }
})

test('C-cond-RULE-DOC-COND-INDEX-9② — 발언권 REQUEST 는 DC 로만 나간다 — WS 요청(sig.request)으로 발언권 프레임을 보내는 경로 0', () => {
  assert.ok(/sendFloor\(bytes: Uint8Array\): boolean \{ return this\.link\?\.peer\?\.sendDc\(bytes\)/.test(read('domain/room/core.ts')), 'C-cond-RULE-DOC-COND-INDEX-9② — sendFloor 는 DC(sendDc)로만 보낸다')
  for (const f of all('domain/flr')) {
    const c = code(read(f))
    assert.ok(!/sig\.request\(|ws\.send\(|\.sendRaw\(/.test(c), `C-cond-RULE-DOC-COND-INDEX-9② — ${f} 가 WS 로 발언권을 보낸다`)
  }
})

test('SD-EVENT-FORCED① — 웹 표면에 forced 의 cause 를 system 으로 내는 곳 0 — 사유는 서버 통지(kick · room_closed)가 정한다', () => {
  for (const f of [...all('domain/room'), ...all('api')]) {
    const c = code(read(f))
    assert.ok(!/cause:\s*'system'/.test(c), `SD-EVENT-FORCED① — ${f} 가 cause:'system' 을 낸다`)
  }
  assert.ok(/this\.forcedCause = String\(body\['cause'\] \?\? 'kick'\)/.test(read('domain/room/core.ts')), 'SD-EVENT-FORCED① — forced 의 사유는 서버 통지 본문의 cause(없으면 kick)')
})

test('K-sym-RULE-MOD-TEST-SEAM-1 — platform/ 밖의 src 에서 실행 환경 전역(타이머 · 시계 · window · document · navigator · WebSocket · RTCPeerConnection)을 직접 부르는 곳 0', () => {
  const CALL = /\b(setTimeout|setInterval|clearTimeout|clearInterval)\s*\(|\b(Date|performance)\.now\s*\(|(?<![.\w])(window|document|navigator|globalThis)\.|new\s+(WebSocket|RTCPeerConnection|RTCSessionDescription)\s*\(/
  const files = all('').filter((f) => !f.startsWith('platform/'))
  assert.ok(files.length > 30, 'K-sym-RULE-MOD-TEST-SEAM-1 — 판정 불가 · 훑을 파일이 너무 적다')
  for (const f of files) {
    const m = CALL.exec(code(read(f)))
    assert.ok(!m, `K-sym-RULE-MOD-TEST-SEAM-1 — ${f} 가 실행 환경 전역을 직접 부른다(${m?.[0]})`)
  }
  assert.ok(all('platform').length > 0, 'K-sym-RULE-MOD-TEST-SEAM-1 — platform/ 가 있어야 전역이 그 밑에 모인다')
})

test('K-sym-RULE-MOD-AREA-MIRROR-1 — 한 영역이 may_use 밖 영역을 import 하거나 SES 를 필드로 건너 부르면 arch_check 가 실패한다 · 현행 소스는 판정표 밖 위반 0', () => {
  const root = join(SRC, '..')
  const r = spawnSync(process.execPath, [join(root, 'tools', 'arch_check.mjs')], { encoding: 'utf8' })
  assert.equal(r.status, 0, `K-sym-RULE-MOD-AREA-MIRROR-1 — arch_check 실패: ${r.stderr}`)
  assert.match(r.stdout, /^arch_check OK/, 'K-sym-RULE-MOD-AREA-MIRROR-1 — arch_check OK 줄')
})

test('C-cond-COND-ROOM-BUDGET-1② — SDK 가 가진 m-line 예산 상수(생성본 COUNTS)가 연동규격서 원장 값과 같다(사본 0 — 손으로 둔 수 0)', () => {
  const cnt = (JSON.parse(readFileSync(__LEDGER_IR__, 'utf8')) as { vals: { cnt: Record<string, string> } }).vals.cnt
  const mine = Object.entries(ROOM.COUNTS)
  assert.ok(mine.length >= 9, 'C-cond-COND-ROOM-BUDGET-1② — 판정 불가 · COUNTS 가 비었다')
  for (const [k, v] of mine) assert.equal(String(v), cnt[`ROOM.${k}`], `C-cond-COND-ROOM-BUDGET-1② — SDK ROOM.${k} = 원장 값`)
  for (const k of Object.keys(cnt).filter((x) => x.startsWith('ROOM.'))) assert.ok(k.slice(5) in ROOM.COUNTS, `C-cond-COND-ROOM-BUDGET-1② — 원장 ${k} 가 SDK 상수에 있다`)
})
