// author: kodeholic (powered by Claude)
// 소스 가드 — 「그 길이 코드에 0 개」인 규격 문장(연:성립 조건 · SDK 정의서 이벤트)을 SDK 소스에서 잰다(브라우저 없이).
// 가드는 무엇을 안 하는지를 소스 본문에서 읽는다 — 짧은 문장이라도 그 길을 새로 더하면 빨개진다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as ROOM from '../src/domain/gen/room_client.js'
import * as LINK from '../src/domain/gen/link_client.js'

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

type IrAct = { k: 'set'; set: { f: string; v: string }[] } | { k: 'fx'; fx: string; to?: { k: string } } | { k: 'out'; ws: { op: string; part: string } } | { k: 'noop' }
interface IrCase { when?: string; label: string; act: IrAct[] }
interface IrProc { name: string; side: string; params: string[]; enabled?: string; cases: IrCase[] }

test('C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 전이표 전 칸 순회: 원천(IR) 의 LINK 클라 상태기를 그대로 해석한 기대(칸마다 다음 상태 · 보낼 것 · 효과 · 이음매 · 라벨 · 표 밖은 null)와 생성 상태기가 모든 칸에서 같다', () => {
  const ir = JSON.parse(readFileSync(__LEDGER_IR__, 'utf8')) as { axes: { LINK: { proc: IrProc[] } }; vals: { cnt: Record<string, string> } }
  const Cap = (n: string): number => Number(ir.vals.cnt[`LINK.${n}`])
  const procs = ir.axes.LINK.proc.filter((p) => p.side === 'client')
  assert.ok(procs.length >= 23, `C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 판정 불가 · 원천의 LINK 클라 절차가 ${procs.length} 개뿐이다`)
  const ev = (expr: string, scope: Record<string, unknown>): unknown => new Function(...Object.keys(scope), `return (${expr})`)(...Object.values(scope))
  const other = { A: 7, B: 8, Sa: 9, Sb: 10 }
  const states: LINK.St[] = []
  for (const ls of ['OK', 'WAIT', 'CHECK', 'RESTART', 'APPLY', 'REOPEN', 'REBUILD', 'LOST', 'NONE'] as const)
    for (const ice of ['OK', 'DISC', 'FAILED'] as const)
      for (const assoc of [true, false]) for (const dc of [true, false]) for (const nego of [true, false]) for (const dirty of [true, false]) for (const everUp of [true, false])
        for (const req of [0, 5]) for (const arev of [0, 3]) for (const tries of [0, Cap('CRecover')])
          states.push({ ...LINK.initial(), tries, ls, ice, assoc, dc, nego, dirty, everUp, req, arev, pgen: req === 0 ? 0 : 2, gen: 1, rows: 2 })
  const grid = (name: string, s: LINK.St): Record<string, unknown>[] => {
    const bools = [false, true]
    switch (name) {
      case 'CIceDisc': case 'CAssocLost': case 'CDcClosed': return bools.map((leaving) => ({ leaving }))
      case 'CWaitOver': return bools.flatMap((failed) => bools.map((leaving) => ({ failed, leaving })))
      case 'CLinkEvent': return [{ m: { ufrag: s.gen } }, { m: { ufrag: s.gen + 7 } }]
      case 'CHbRes': return [{ m: {} }]
      case 'CRestartRes': return [0, 3010, 5002].flatMap((code) => ['res', 'fail'].flatMap((part) => [s.req, s.req + 1].map((pid) => ({ m: { code, part, pid, publish: { ufrag: 9 } } }))))
      case 'CReopened': return ['ok', 'fail', 'exhausted'].map((r) => ({ r }))
      case 'CRebuilt': return bools.map((stood) => ({ g: 4, stood }))
      case 'CServerIce': return bools.map((fresh) => ({ fresh, g: 4 }))
      case 'CCloseAll': return bools.map((over) => ({ over }))
      case 'CRoomLeft': return bools.map((last) => ({ last }))
      case 'CNegoRes': return bools.map((ok) => ({ ok }))
      case 'CMlineEvent': return [s.arev, s.arev + 1].flatMap((arev) => [s.mid, other].flatMap((mid) => [s.rows, s.rows + 1].map((rows) => ({ m: { table: { arev, mid, rows } } }))))
      case 'CTableCarried': return [s.arev, s.arev + 1].flatMap((tArev) => [s.mid, other].flatMap((tMid) => [s.rows, s.rows + 1].map((tRows) => ({ tArev, tMid, tRows }))))
      default: return [{}]
    }
  }
  const labels = new Set(procs.flatMap((p) => p.cases.map((c) => c.label)))
  const hit = new Set<string>()
  let cells = 0, nullCells = 0
  const bad: string[] = []
  for (const p of procs) {
    const fn = (LINK as unknown as Record<string, (s: LINK.St, ...a: unknown[]) => LINK.Step | null>)[p.name.slice(1, 2).toLowerCase() + p.name.slice(2)]
    assert.equal(typeof fn, 'function', `C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 생성 상태기에 ${p.name} 의 함수가 있다`)
    const names = p.params.filter((x) => x !== 'k')
    for (const s of states) for (const args of grid(p.name, s)) {
      const scope = { Cap, ...s, ...args } as Record<string, unknown>
      const got = fn!(s, ...names.map((n) => args[n]))
      cells++
      if (p.enabled && !ev(p.enabled, scope)) {
        nullCells++
        if (got !== null) bad.push(`${p.name} ${s.ls}/${s.ice}: 표 밖인데 칸이 있다(${got.label})`)
        continue
      }
      const c = p.cases.find((x) => x.when === undefined || ev(x.when, scope))!
      hit.add(c.label)
      const next: Record<string, unknown> = { ...s }
      const out: unknown[] = [], fx: string[] = [], seams: { fx: string; at: string }[] = []
      for (const a of c.act) {
        if (a.k === 'set') for (const e of a.set) next[e.f] = ev(e.v, scope)
        else if (a.k === 'out') out.push({ ws: a.ws.op, part: a.ws.part })
        else if (a.k === 'fx') { if (a.to) seams.push({ fx: a.fx, at: a.to.k }); else fx.push(a.fx) }
      }
      const want = JSON.stringify({ s: next, label: c.label, out, fx, seams })
      const have = got === null ? 'null' : JSON.stringify({ s: got.s, label: got.label, out: got.out, fx: got.fx, seams: got.seams.map((x) => ({ fx: x.fx, at: x.at })) })
      if (want !== have) bad.push(`${p.name} ${s.ls}/${s.ice} ${JSON.stringify(args).slice(0, 60)}: 기대 ${c.label} ≠ ${got?.label ?? 'null'}`)
      if (got && got.start.length) bad.push(`${p.name}: 타이머 시작이 있다 ${got.start.join(',')}`)
    }
  }
  assert.deepEqual(bad.slice(0, 5), [], `C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 어긋난 칸 ${bad.length} 개(앞 5)`)
  assert.deepEqual([...labels].filter((l) => !hit.has(l)), [], 'C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 원천의 모든 칸(라벨)이 격자에서 한 번 이상 밟혔다(순회 빠짐 0)')
  assert.ok(cells > 10000 && nullCells > 0, `C-proc-RULE-LINK-RECOVERY-UNIT⑨ — 격자가 비지 않았다(칸 ${cells} · 표 밖 ${nullCells})`)
})
