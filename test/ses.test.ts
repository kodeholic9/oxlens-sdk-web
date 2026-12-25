// author: kodeholic (powered by Claude)
// SDK:IMPL-SES-API · SDK:IMPL-SES-EVENTS · SDK:IMPL-SES-CLOCK — 세션 영역 1층. 브라우저 없이 가짜 WebSocket 으로 위 세션 상태기의 집행을 잰다.
// ★입구는 위 결합(session_binding)의 ENTRY 를 지나는지 · 표면은 효과 표(effect)대로 나는지를 SES 단위(SD-ENTRY-SES-* · SD-EFFECT-SES-* · SD-API-* · SD-EVENT-*)마다 잰다.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { decodeFrame, encodeFrame } from '../src/internal/ses/signaling.js'
import { Op } from '../src/internal/wire/ws.js'
import { createClient, OxLensError, type OxLensClient, type ClientOptions, type SessionInfo, type LinkInfo } from '../src/index.js'
import * as SES from '../src/domain/gen/session_client.js'
import * as SB from '../src/domain/gen/session_binding.js'
import * as ROOM from '../src/domain/gen/room_client.js'
import * as LINK from '../src/domain/gen/link_client.js'
import { DEFAULTS } from '../src/domain/gen/sdk_defaults.js'
import { settle } from '../src/domain/defaults.js'
import { LinkCore } from '../src/domain/link/core.js'
import { Timer } from '../src/platform/clock.js'
import { RoomCore } from '../src/domain/room/core.js'
import type { Core } from '../src/domain/ses/core.js'
import * as FC from '../src/internal/wire/floor_codec.js'
import * as Mbcp from '../src/internal/flr/mbcp.js'
import { SC } from './_fixtures.js'
import { createHash } from 'node:crypto'
import { sha256Hex } from '../src/platform/sha256.js'
import { injectLink, putLink } from './_inject.js'

class FakeWS {
  static made: FakeWS[] = []
  readyState = 0
  binaryType = 'blob'
  sent: Uint8Array[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) { FakeWS.made.push(this) }
  /** 다시 붙은 뒤 채팅 따라잡기가 내는 SPACE_LIST 는 서버 몫으로 답한다 — 창 1 이라 답이 없으면 뒤 요청을 막는다(SDK:IMPL-CHAT-CATCHUP 2) */
  send(b: Uint8Array): void {
    this.sent.push(b)
    const f = decodeFrame(b)
    if (f.kind === 'request' && f.op === Op.SPACE_LIST) setTimeout(() => { if (this.readyState === 1) this.deliver(encodeFrame('ok', f.op, f.pid, { spaces: [] })) }, 0)
  }
  close(): void { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.() }
  open(): void { this.readyState = 1; this.onopen?.() }
  deliver(b: Uint8Array): void { const c = b.slice(); this.onmessage?.({ data: c.buffer }) }
  frames(): ReturnType<typeof decodeFrame>[] { return this.sent.map(decodeFrame) }
  last(op: number): ReturnType<typeof decodeFrame> { const f = this.frames().filter((x) => x.op === op && x.kind === 'request'); return f[f.length - 1]! }
  reply(op: number, body: unknown, ok = true): void { const f = this.last(op); this.deliver(encodeFrame(ok ? 'ok' : 'fail', op, f.pid, body)) }
}

;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWS

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
const BIND_OK = { user_id: 'u1', server_ver: 1, heartbeat_interval: 10_000, session_id: 's-1', resume_window_ms: 60_000, pc_mode: '2pc' }

function fresh(): FakeWS { FakeWS.made.length = 0; return undefined as unknown as FakeWS }

test('연:SES.C.CONNECTING.open — 소켓이 열리면 BIND 부터 · 토큰은 body · pc_mode 를 싣는다', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example/media', token: 'tok', pcMode: '2pc' })
  const p = c.connect()
  await tick()
  const ws = FakeWS.made[0]!
  assert.equal(ws.url, 'wss://hub.example/media/ws', 'C-sym-R-TRN-WS-AUTH-SYMPTOMS-1 · C-sym-R-SES-BIND-SYMPTOMS-1 · C-proc-RULE-SES-DISC-CONNECT② — 질의값에 토큰 0(토큰은 BIND 몸)')
  ws.open()
  await tick()
  const bind = ws.last(Op.BIND)
  assert.deepEqual(bind.body, { token: 'tok', client_ver: 1, pc_mode: '2pc' }, 'C-proc-RULE-SES-DISC-CONNECT② — 토큰은 첫 프레임(BIND 몸)')
  ws.reply(Op.BIND, BIND_OK)
  await p
  assert.equal(c.session.state, 'active')
  assert.equal(c.session.userId, 'u1')
  assert.equal(c.session.pcMode, '2pc')
  await c.close()
  assert.ok(ws.frames().some((f) => f.op === Op.LEAVE), 'close() 는 LEAVE 하나를 넣는다')
})

test('연:RULE-TRN-NOTIFY-ACK-STEPS — 통지는 ACK 을 먼저(빈 body 01)', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  const ws = FakeWS.made[0]!
  ws.reply(Op.BIND, BIND_OK)
  await p
  ws.deliver(encodeFrame('request', Op.LINK_EVENT, 77, { type: 'suspect', sfu_id: 'x', ufrag: 'u' }))
  await tick()
  const ack = ws.frames().find((f) => f.kind === 'ok' && f.pid === 77)
  assert.ok(ack, 'ACK 이 없다')
  assert.equal(ack.op, Op.LINK_EVENT)
  assert.equal(ws.sent.find((b) => decodeFrame(b).pid === 77 && decodeFrame(b).kind === 'ok')!.length, 8)
  await c.close()
})

test('SDK:IMPL-SES-API connect — 최초 접속의 토큰 요구(2003)는 reject(auth) · 이벤트가 아니다', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'old', pcMode: '2pc' })
  let asked = 0
  c.on('tokenRequired', () => { asked += 1 })
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  FakeWS.made[0]!.reply(Op.BIND, { code: 2003, name: 'TOKEN_EXPIRED', permanent: false }, false)
  await assert.rejects(p, (e: unknown) => e instanceof OxLensError && e.category === 'auth' && e.code === 2003, 'CP-CODE-TOKEN-EXPIRED① — 최초 접속의 2003 은 reject')
  assert.equal(asked, 0)
  assert.equal(c.session.state, 'disconnected')
})

test('연:SES.C.any.drop_carry 아님 — 방 · 발행이 없으면 끊김 뒤 CONNECTING 으로 다시 붙는다(백오프 첫 칸 0ms)', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  const states: string[] = []
  c.on('session', (s) => states.push(s.state))
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  FakeWS.made[0]!.reply(Op.BIND, BIND_OK)
  await p
  FakeWS.made[0]!.close()
  await tick(5)
  assert.equal(c.session.state, 'connecting')
  assert.equal(FakeWS.made.length, 2, 'C-proc-SES.C.any.Backoff② · C-proc-SES.C.any① — 백오프 진입(CONNECTING) · 첫 칸 0ms 뒤 소켓 재시도 1')
  FakeWS.made[1]!.open(); await tick()
  assert.equal(FakeWS.made[1]!.last(Op.BIND).body && (FakeWS.made[1]!.last(Op.BIND).body as Record<string, unknown>)['session_id'], undefined, '이어받을 것이 없으면 session_id 를 싣지 않는다')
  FakeWS.made[1]!.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' })
  await tick()
  assert.equal(c.session.state, 'active')
  assert.ok(states.includes('connecting') && states.includes('active'))
  await c.close()
})

test('연:SES.fact.LeaveReasons 2010 — 다시 붙지 않는다 · closed{retryable:false}', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  const closed: { code: number; retryable: boolean }[] = []
  c.on('closed', (x) => closed.push(x))
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  FakeWS.made[0]!.reply(Op.BIND, BIND_OK)
  await p
  FakeWS.made[0]!.deliver(encodeFrame('request', Op.LEAVE, 9, { code: 2010, name: 'DUPLICATE_SESSION' }))
  FakeWS.made[0]!.close()
  await tick(5)
  assert.equal(c.session.state, 'disconnected')
  assert.deepEqual(closed.map((x) => [x.code, x.retryable]), [[2010, false]])
  assert.equal(FakeWS.made.length, 1, 'CP-CODE-DUPLICATE-SESSION② — 재접속 0(무한 재접속 0)')
  assert.deepEqual(c.session.reason, { code: 2010, name: 'DUPLICATE_SESSION' })
})

test('SDK:RULE-API-ASYNC 연결 전 요청 — join 은 active 까지 기다린다 · 끊기면 closed 로 reject', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  await assert.rejects(c.join('r1'), (e: unknown) => e instanceof OxLensError && e.category === 'closed')
})

test('연:SES.C.any.drop_final 2001(NOT_BOUND) — BIND 전 다른 op 로 끊기면 다시 붙지 않는다(대장 C-52 ②)', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  const closed: { code: number; retryable: boolean }[] = []
  c.on('closed', (x) => closed.push(x))
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  FakeWS.made[0]!.reply(Op.BIND, BIND_OK)
  await p
  FakeWS.made[0]!.deliver(encodeFrame('request', Op.LEAVE, 9, { code: 2001, name: 'NOT_BOUND' }))
  FakeWS.made[0]!.close()
  await tick(5)
  assert.equal(c.session.state, 'disconnected')
  assert.deepEqual(closed.map((x) => [x.code, x.retryable]), [[2001, false]])
  assert.equal(FakeWS.made.length, 1, '새 소켓을 열지 않는다')
})

test('연:SES.op.RESUME 실패 — 전이 원인은 받은 코드 그대로(SFU_ERROR 를 SESSION_NOT_FOUND 로 적지 않는다 · 대장 C-61 ②)', async () => {
  fresh()
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc' })
  const causes: string[] = []
  c.diagnostics.on('transition', (t) => { if (t.layer === 'SES') causes.push(`${t.label}|${t.cause}`) })
  const p = c.connect()
  await tick(); FakeWS.made[0]!.open(); await tick()
  FakeWS.made[0]!.reply(Op.BIND, BIND_OK)
  await p
  c.join('r1').catch(() => undefined)
  await tick()
  FakeWS.made[0]!.close()
  await tick(5)
  assert.equal(c.session.state, 'resuming', '들어가는 방이 있으면 이어받으러 간다')
  const ws = FakeWS.made[1]!
  ws.open(); await tick()
  assert.equal((ws.last(Op.BIND).body as Record<string, unknown>)['session_id'], 's-1')
  ws.reply(Op.BIND, BIND_OK)
  await tick()
  ws.reply(Op.RESUME, { code: 5002, name: 'SFU_ERROR', permanent: false }, false)
  await tick()
  assert.ok(causes.includes('SES.C.RESUMING.resume_2008|RESUME.5002'), `CP-CODE-SFU-ERROR③ — ${causes.join(' · ')}`)
  await tick(50)
  assert.equal(FakeWS.made.reduce((n, x) => n + x.sent.map(decodeFrame).filter((f) => f.kind === 'request' && f.op === Op.RESUME).length, 0), 1, 'CP-CODE-SFU-ERROR③ — RESUME 을 다시 보내지 않는다')
  assert.ok(!causes.some((x) => x.endsWith('|RESUME.2008')))
  await c.close()
})

test('연:RULE-SES-BIND-PROC — WS 점검은 간격 뒤 보내는 순간에 세션 ACTIVE 를 다시 본다 · 안 보낸 점검은 세지 않는다(대장 C-52 ③)', async () => {
  const probes: number[] = []
  const core = {
    epochs: { id: () => 1 },
    cfg: { wakeDetectMs: 1000, iceRestartBackoffMs: [0, 40], wsProbeTimeoutMs: 10, unreachableAfter: 99 },
    ses: { cs: 'ACTIVE' },
    sig: { probe: () => { probes.push(1); return new Promise<boolean>(() => undefined) } },
    log: { warn: () => undefined, debug: () => undefined },
  }
  const Link = LinkCore as unknown as new (core: unknown, sc: null, peer: null) => LinkCore
  const link = new Link(core, null, null)
  injectLink(link, { ls: 'CHECK' })
  const inner = link as unknown as { wsCheck(): void; attempt: number }
  inner.wsCheck()
  core.ses.cs = 'RESUMING'
  await tick(5)
  assert.equal(probes.length, 0, '세션이 ACTIVE 가 아닌 소켓에 HEARTBEAT 를 내면 NOT_BOUND 로 영구히 끊긴다')
  assert.equal(inner.attempt, 0)
  core.ses.cs = 'ACTIVE'
  link.sessionBack()
  await tick(5)
  assert.equal(probes.length, 1, '세션이 돌아오면 같은 칸(0ms)에서 다시 건다')
  assert.equal(inner.attempt, 1)
})

// ── SES 단위 — 입구 표 · 효과 표 · 표면 ──────────────────────────────────

const flush = async (n = 8): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)) }
const lastWs = (): FakeWS => FakeWS.made[FakeWS.made.length - 1]!
const requests = (ws: FakeWS, op: number): number => ws.frames().filter((f) => f.op === op && f.kind === 'request').length
const serverLeave = (ws: FakeWS, code: number, name: string): void => { ws.deliver(encodeFrame('request', Op.LEAVE, 9, { code, name })); ws.close() }
const real = (): Promise<void> => tick(3)

/** 위 결합 ENTRY 의 입구마다 불린 인자(상태 뒤) — SDK 사건이 결합 코드를 지났나를 잰다 */
function spyEntry(): { calls: Record<string, unknown[][]>; n(k: string): number; restore(): void } {
  const E = SB.ENTRY as unknown as Record<string, (...a: unknown[]) => unknown>
  const saved = { ...E }
  const calls: Record<string, unknown[][]> = {}
  for (const k of Object.keys(saved)) {
    calls[k] = []
    E[k] = (...a: unknown[]) => { calls[k]!.push(a.slice(1)); return saved[k]!(...a) }
  }
  return { calls, n: (k) => calls[k]?.length ?? 0, restore: () => { Object.assign(E, saved) } }
}

interface Rig {
  c: OxLensClient
  core: Core
  labels: string[]
  sessions: SessionInfo[]
  closed: { code: number; name: string; retryable: boolean }[]
  tokens: { cause: string }[]
  rebuilt: number
}

function rig(o: Partial<ClientOptions> = {}): Rig {
  FakeWS.made.length = 0
  const c = createClient({ base: 'https://hub.example', token: 'tok', pcMode: '2pc', ...o })
  const r: Rig = { c, core: c.core, labels: [], sessions: [], closed: [], tokens: [], rebuilt: 0 }
  c.diagnostics.on('transition', (t) => { if (t.layer === 'SES') r.labels.push(t.label) })
  c.on('session', (s) => r.sessions.push(s))
  c.on('closed', (x) => r.closed.push(x))
  c.on('tokenRequired', (x) => r.tokens.push(x))
  c.on('rebuilt', () => { r.rebuilt += 1 })
  return r
}

/** 새 소켓(백오프 칸값 뒤에 열린다)을 열고 BIND 에 답한다 */
async function bind(body: unknown, ok = true, wait: () => Promise<void> = real): Promise<FakeWS> {
  await wait()
  for (let i = 0; i < 300 && wait === real && (!FakeWS.made.length || lastWs().readyState !== 0); i++) await tick(10)
  const ws = lastWs()
  ws.open()
  await wait()
  ws.reply(Op.BIND, body, ok)
  await wait()
  return ws
}

async function up(r: Rig, body: unknown = BIND_OK, wait: () => Promise<void> = real): Promise<FakeWS> {
  const p = r.c.connect()
  const ws = await bind(body, true, wait)
  await p
  return ws
}

const FAIL = (code: number, name: string): unknown => ({ code, name, permanent: false })

/** 상태만 가짜인 미디어 연결 — 세션 표면 · 이음매가 읽고 부르는 것만 */
function fakeLink(o: { everUp?: boolean; state?: string; blocked?: boolean; assoc?: boolean } = {}): LinkCore & { repaired: number } {
  const l = {
    st: { assoc: o.assoc ?? true, ice: 'OK' }, everUp: o.everUp ?? true, state: o.state ?? 'up', blocked: o.blocked ?? false, repaired: 0,
    sessionBack: () => undefined, closeForApp: () => undefined, closeAll: () => undefined, pendingTable: () => undefined,
    repair: () => { l.repaired += 1 },
  }
  return l as unknown as LinkCore & { repaired: number }
}

test('SD-ENTRY-SES-CONNECT · SD-API-SET-TOKEN — connect() 와 「재접속 중 토큰 요구 뒤 setToken()」 이 입구 connect 를 하나씩 넣고 새 토큰으로 재접속을 잇는다', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    const ws1 = await up(r)
    assert.equal(spy.n('connect'), 1, 'SD-ENTRY-SES-CONNECT — connect() 는 결합 ENTRY.connect 하나')
    ws1.close()
    await tick(5)
    await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
    assert.equal(r.c.session.state, 'disconnected')
    assert.equal(spy.n('connect'), 1, '토큰을 받기 전에는 다시 붙지 않는다')
    r.c.setToken('tok-2')
    assert.equal(spy.n('connect'), 2, 'SD-ENTRY-SES-CONNECT — 재접속 중 토큰 요구 뒤 setToken() 이면 SDK 가 ENTRY.connect 를 넣는다')
    const ws3 = await bind({ ...BIND_OK, session_id: 's-2' })
    assert.equal((ws3.last(Op.BIND).body as Record<string, unknown>)['token'], 'tok-2', 'SD-API-SET-TOKEN — 새 토큰을 실은 BIND')
    assert.equal(r.c.session.state, 'active', 'SD-API-SET-TOKEN — tokenRequired 뒤 setToken 으로 재접속이 이어졌다')
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-NEW-TOKEN — setToken() 은 ENTRY.newToken 하나 · 위가 받는 때(토큰 요구 뒤)만 전이 · 그 밖은 다음 BIND 에 실릴 뿐', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    const ws = await up(r)
    r.c.setToken('tok-b')
    assert.equal(spy.n('newToken'), 1, 'SD-ENTRY-SES-NEW-TOKEN — setToken() 하나에 ENTRY.newToken 하나')
    assert.ok(!r.labels.includes('SES.C.DISCONNECTED.new_token'), 'ACTIVE 에서는 위가 받지 않는다(사건이 없던 것)')
    assert.equal(r.c.session.state, 'active')
    ws.close()
    await tick(5)
    lastWs().open(); await real()
    assert.equal((lastWs().last(Op.BIND).body as Record<string, unknown>)['token'], 'tok-b', '새 토큰은 다음 BIND 에 실린다')
    lastWs().reply(Op.BIND, FAIL(2003, 'TOKEN_EXPIRED'), false); await real()
    r.c.setToken('tok-c')
    assert.equal(spy.n('newToken'), 2, 'SD-ENTRY-SES-NEW-TOKEN')
    assert.ok(r.labels.includes('SES.C.DISCONNECTED.new_token'), 'SD-ENTRY-SES-NEW-TOKEN — 토큰 요구 뒤에는 위가 받는다')
    await real()
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-SOCK-OPEN · SD-ENTRY-SES-BIND-RES — 소켓 열림은 ENTRY.sockOpen 하나(BIND 를 낸다) · 접속 응답은 ENTRY.bindRes 하나(marked = 다시 들어갈 방 표시)', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    const p = r.c.connect()
    await real()
    const ws = lastWs()
    assert.equal(spy.n('sockOpen'), 0)
    ws.open(); await real()
    assert.equal(spy.n('sockOpen'), 1, 'SD-ENTRY-SES-SOCK-OPEN — WebSocket open 하나에 ENTRY.sockOpen 하나')
    assert.equal(requests(ws, Op.BIND), 1, 'SD-ENTRY-SES-SOCK-OPEN — 위가 낸 BIND · C-proc-SES.C.CONNECTING.open①')
    assert.equal(spy.n('bindRes'), 0)
    ws.reply(Op.BIND, BIND_OK); await p
    assert.equal(spy.n('bindRes'), 1, 'SD-ENTRY-SES-BIND-RES — 접속 응답 하나에 ENTRY.bindRes 하나')
    const [m, marked] = spy.calls['bindRes']![0]! as [Record<string, unknown>, boolean]
    assert.deepEqual([m['part'], m['session_id'], m['heartbeat_interval'], m['resume_window_ms'], m['pc_mode'], marked], ['res', r.core.sids.id('s-1'), 10_000, 60_000, '2pc', false], 'SD-ENTRY-SES-BIND-RES — 응답값 · 읽는 값 marked')
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-DROP — WebSocket close 하나에 ENTRY.drop 하나 · c = 받은 LEAVE code(없으면 0) · carry = 방 · 발행 유무 · 사유별 갈림은 위가(회수 → 다시 붙음 · closed 0)', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    let ws = await up(r)
    ws.close(); await tick(5)
    assert.deepEqual(spy.calls['drop'], [[0, false]], 'SD-ENTRY-SES-DROP — 사유 없음 · 방 없음')
    assert.deepEqual(r.c.session.reason, { code: 0, name: 'TRANSPORT' }, 'SD-ENTRY-SES-DROP — LEAVE 없는 끊김의 사유')
    assert.equal(r.labels.at(-2), 'SES.C.any.drop', 'CP-OP-LEAVE⑦ — LEAVE 없는 끊김 + 방 없음 = drop(CONNECTING)')
    ws = await bind({ ...BIND_OK, session_id: 's-2' })
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(5)
    assert.deepEqual(spy.calls['drop']![1], [0, true], 'SD-ENTRY-SES-DROP — 들어가는 방이 있으면 carry')
    assert.equal(r.c.session.state, 'resuming', 'CP-OP-LEAVE⑦ — LEAVE 없는 끊김 + 방 있음 = drop_carry(RESUMING)')
    ws = await bind({ ...BIND_OK, session_id: 's-2' })
    ws.reply(Op.RESUME, { snapshot: {}, publications: [], mline_tables: [] }); await real()
    assert.equal(r.c.session.state, 'active')
    serverLeave(ws, 2009, 'SESSION_REVOKED'); await tick(5)
    assert.deepEqual(spy.calls['drop']![2], [2009, true], 'SD-ENTRY-SES-DROP — c = 받은 LEAVE code')
    assert.deepEqual(r.c.session.reason, { code: 2009, name: 'SESSION_REVOKED' }, 'SD-ENTRY-SES-DROP · C-proc-SES.C.any③ — session.reason 보관')
    assert.equal(r.c.session.state, 'connecting', 'SD-ENTRY-SES-DROP — 회수는 다시 붙는다(위가 가른다)')
    assert.equal(r.closed.length, 0, 'SD-ENTRY-SES-DROP — 회수에 closed 0')
    assert.equal(spy.n('drop'), 3, 'SD-ENTRY-SES-DROP — 끊김마다 하나')
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-RESUME-RES · SD-EFFECT-SES-APP-RESUMED — 이어받기 응답은 ENTRY.resumeRes 하나 · dead = 연결 투영 · app.resumed 는 session{active} · recovering 거짓', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    let ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    const link = fakeLink()
    putLink(r.core, 'sfu-x', link)
    for (const dead of [false, true]) {
      link.st = { ...link.st, assoc: !dead } as LinkCore['st']
      ws.close(); await tick(5)
      assert.equal(r.c.session.recovering, true)
      ws = await bind(BIND_OK)
      assert.equal(spy.n('resumeRes'), dead ? 1 : 0)
      const before = r.sessions.length
      ws.reply(Op.RESUME, { snapshot: {}, publications: [], mline_tables: [] }); await real()
      assert.deepEqual(spy.calls['resumeRes']!.at(-1), [{ part: 'res' }, dead], 'SD-ENTRY-SES-RESUME-RES — 응답 하나에 ENTRY.resumeRes 하나 · dead = 연결 투영과 같다')
      assert.equal(r.labels.at(-1), dead ? 'SES.C.RESUMING.resume_ok_repair' : 'SES.C.RESUMING.resume_ok')
      assert.equal(SB.effect('app.resumed').event, 'session', 'SD-EFFECT-SES-APP-RESUMED — 결합이 낼 표면을 정한다')
      const fresh = r.sessions.slice(before)
      assert.deepEqual(fresh.map((s) => [s.state, s.recovering]), [['active', false]], 'SD-EFFECT-SES-APP-RESUMED — session{state:active} 하나 · recovering 거짓')
    }
    assert.equal(link.repaired, 1, 'SD-ENTRY-SES-RESUME-RES — 죽은 연결이면 위가 수리를 부른다(media.repair)')
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-LATE — 끊긴 뒤 경과가 보관한 재개 창을 넘으면 ENTRY.late 하나 · 그 뒤 BIND 는 session_id 를 싣지 않는다', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    const ws = await up(r, { ...BIND_OK, resume_window_ms: 40 })
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(10)
    assert.equal(r.c.session.state, 'resuming')
    assert.equal(spy.n('late'), 0, '창 안')
    await tick(80)
    assert.equal(spy.n('late'), 1, 'SD-ENTRY-SES-LATE — 창을 넘자 ENTRY.late 하나')
    assert.ok(r.labels.includes('SES.C.RESUMING.window_passed'))
    lastWs().open(); await real()
    assert.equal((lastWs().last(Op.BIND).body as Record<string, unknown>)['session_id'], undefined, 'SD-ENTRY-SES-LATE — 창을 넘긴 재접속은 이어받지 않는다(open_late)')
    await r.c.close()
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-DISCONNECT · SD-API-CLOSE · SD-EFFECT-SES-APP-DISCONNECTED — close() 는 ENTRY.disconnect 하나 · LEAVE 1 · ROOM_LEAVE 0 · 응답 대기 0 · rooms 비움 · 다시 connect() · closed 0', async () => {
  const spy = spyEntry()
  try {
    const r = rig()
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    assert.equal(r.c.rooms.size, 1)
    let done = false
    void r.c.close().then(() => { done = true })
    await Promise.resolve(); await Promise.resolve()
    assert.equal(done, true, 'SD-API-CLOSE — 응답을 기다리지 않는다')
    assert.equal(spy.n('disconnect'), 1, 'SD-ENTRY-SES-DISCONNECT — close() 하나에 ENTRY.disconnect 하나')
    assert.equal(requests(ws, Op.LEAVE), 1, 'SD-API-CLOSE — LEAVE 하나')
    assert.equal(requests(ws, Op.ROOM_LEAVE), 0, 'SD-API-CLOSE — 방마다 나가지 않는다')
    assert.equal(r.c.rooms.size, 0, 'SD-API-CLOSE — rooms 비움')
    assert.equal(SB.effect('app.disconnected').event, 'session')
    assert.equal(r.sessions.at(-1)!.state, 'disconnected', 'SD-EFFECT-SES-APP-DISCONNECTED① — session{state:disconnected}')
    assert.equal(r.closed.length, 0, 'SD-EFFECT-SES-APP-DISCONNECTED① — 앱이 끊었으면 closed 0')
    await up(r, { ...BIND_OK, session_id: 's-new' })
    assert.equal(r.c.session.state, 'active', 'SD-API-CLOSE — 같은 객체로 다시 connect()')
    assert.equal(r.core.sessionId, 's-new', 'SD-API-CLOSE — 새 세션')
    serverLeave(lastWs(), 2010, 'DUPLICATE_SESSION'); await tick(5)
    assert.equal(r.sessions.at(-1)!.state, 'disconnected')
    assert.deepEqual(r.closed.map((x) => x.code), [2010], 'SD-EFFECT-SES-APP-DISCONNECTED② — 앱이 끊은 것이 아니면 closed 1 더')
  } finally { spy.restore() }
})

test('SD-ENTRY-SES-TOKEN-AGED — 토큰의 시간 경과는 넣지 않는다(ENTRY 에 없다 · ENTRY_ALL 거짓) · 접속 · 재접속 · 끊기 내내 token_expired 0', async () => {
  assert.equal(typeof SES.tokenAged, 'function', '위 상태기에는 입구가 있다')
  assert.equal(SB.ENTRY_ALL.tokenAged, false, 'SD-ENTRY-SES-TOKEN-AGED — 판정표: 넣지 않는다')
  assert.ok(!('tokenAged' in SB.ENTRY), 'SD-ENTRY-SES-TOKEN-AGED — 결합 ENTRY 에 없다')
  const r = rig()
  const ws = await up(r)
  r.c.setToken('t2')
  ws.close(); await tick(5)
  await bind({ ...BIND_OK, session_id: 's-2' })
  await r.c.close()
  assert.ok(!r.labels.includes('SES.C.any.token_expired'), 'SD-ENTRY-SES-TOKEN-AGED — 입구 tokenAged 0')
})

test('SD-ENTRY-SES-EXPIRE · SD-API-SESSION-REASON — 위가 건 타이머 만료만 ENTRY.expire 하나 · 걸지 않은 타이머 0 · 값 = 위 원장(시한 · 사다리 · 안정 관찰) · T-bind 만료는 BIND_TIMEOUT', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const spy = spyEntry()
  try {
    const r = rig({ recoveryStableMs: 1234 })
    const armed = (): string[] => [...r.core.clock.timers].filter(([, t]) => t.armed).map(([n]) => n)
    const p = r.c.connect()
    await flush(); lastWs().open(); await flush()
    const first = lastWs()
    assert.deepEqual(armed(), SES.armed(r.core.ses), 'SD-ENTRY-SES-EXPIRE — 도는 타이머 = 위 armed()')
    assert.deepEqual(armed(), ['TBind'], 'SD-ENTRY-SES-EXPIRE — BIND 응답 대기 중에는 T-bind 하나 · C-proc-SES.C.CONNECTING.open②')
    mock.timers.tick(SES.TIMER_MS.TBind! - 1)
    assert.equal(spy.n('expire'), 0, 'SD-ENTRY-SES-EXPIRE — 값 = 위 원장(T-bind 직전 0)')
    assert.equal(r.core.clock.ms('Backoff'), SES.LADDER.waits[0], 'SD-ENTRY-SES-EXPIRE — 백오프 첫 칸 = 위 사다리')
    assert.equal(r.core.clock.ms('TStable'), SES.TIMER_MS.TStable, 'SD-ENTRY-SES-EXPIRE — 세션 층 안정 관찰은 위 원장(연결 층 손잡이 recoveryStableMs 가 아니다)')
    mock.timers.tick(1)
    assert.deepEqual(spy.calls['expire']![0], ['TBind'], 'SD-ENTRY-SES-EXPIRE — T-bind 만료에 ENTRY.expire 하나')
    assert.ok(r.labels.includes('SES.C.any.TBind'))
    assert.deepEqual(r.c.session.reason, { code: 0, name: 'BIND_TIMEOUT' }, 'SD-API-SESSION-REASON · C-proc-RULE-SES-CONN-TBIND② — T-bind 만료 = code:0 · BIND_TIMEOUT')
    assert.deepEqual([first.readyState, r.c.session.state], [3, 'connecting'], 'C-proc-RULE-SES-CONN-TBIND① — 만료한 소켓을 닫고(readyState 3) 백오프로 다시 붙으러 간다')
    assert.deepEqual(spy.calls['expire']![1], ['Backoff'], 'SD-ENTRY-SES-EXPIRE — 첫 칸(0ms) 백오프 만료에 ENTRY.expire 하나')
    assert.equal(spy.n('expire'), 2)
    assert.deepEqual(armed(), SES.armed(r.core.ses), 'SD-ENTRY-SES-EXPIRE — 걸지 않은 타이머 0(소켓 여는 중 — 아무것도 안 돈다)')
    await flush()
    lastWs().open(); await flush()
    lastWs().reply(Op.BIND, { ...BIND_OK, heartbeat_interval: 60_000 }); await flush()
    await p
    assert.deepEqual(armed().sort(), ['THb', 'TStable'], 'SD-ENTRY-SES-EXPIRE · C-proc-SES.C.CONNECTING.bind_ok② — 재시도 뒤 ACTIVE: 하트비트 · 안정 관찰')
    mock.timers.tick(SES.TIMER_MS.TStable!)
    assert.deepEqual(spy.calls['expire']![2], ['TStable'], 'SD-ENTRY-SES-EXPIRE — 안정 관찰 만료에 ENTRY.expire 하나')
    assert.equal(r.core.ses.tries, 0)
    assert.deepEqual(armed(), ['THb'])
    const ws = lastWs()
    mock.timers.tick(60_000 - SES.TIMER_MS.TStable!)
    assert.deepEqual(spy.calls['expire']![3], ['THb'], 'SD-ENTRY-SES-EXPIRE — 하트비트 주기 = 위 상태가 보관한 BIND 응답값')
    assert.equal(requests(ws, Op.HEARTBEAT), 1)
    assert.equal(spy.n('expire'), 4)
    await r.c.close()
  } finally { spy.restore(); mock.timers.reset() }
})

test('SD-EFFECT-SES-APP-CONNECTED — app.connected 는 session{state:active} 하나 · 기다리던 connect() resolve', async () => {
  const r = rig()
  assert.equal(SB.effect('app.connected').event, 'session', 'SD-EFFECT-SES-APP-CONNECTED — 결합이 낼 표면을 정한다')
  let resolved = false
  const p = r.c.connect().then(() => { resolved = true })
  await real(); lastWs().open(); await real()
  assert.equal(resolved, false)
  lastWs().reply(Op.BIND, BIND_OK)
  await p
  assert.equal(resolved, true, 'SD-EFFECT-SES-APP-CONNECTED — connect() resolve')
  assert.equal(r.sessions.filter((s) => s.state === 'active').length, 1, 'SD-EFFECT-SES-APP-CONNECTED — session{state:active} 하나')
  await r.c.close()
})

test('SD-EFFECT-SES-APP-NEED-TOKEN · SD-API-CONNECT — 재접속 중이면 tokenRequired 하나 · 최초 접속이면 이벤트 0 · connect() reject(auth)', async () => {
  assert.equal(SB.effect('app.need_token').event, 'tokenRequired')
  const a = rig()
  const p = a.c.connect()
  p.catch(() => undefined)
  await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
  await assert.rejects(p, (e: unknown) => e instanceof OxLensError && e.category === 'auth' && e.code === 2003, 'SD-API-CONNECT · C-proc-RULE-SES-CONN-BIND-FAIL① — 최초 2003 은 reject')
  assert.equal(a.tokens.length, 0, 'SD-EFFECT-SES-APP-NEED-TOKEN② · C-proc-RULE-SES-CONN-BIND-FAIL① — 최초 접속이면 tokenRequired 0 · connect() reject(auth)')
  const b = rig()
  const ws = await up(b)
  ws.close(); await tick(5)
  await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
  assert.deepEqual(b.tokens, [{ cause: 'expired' }], 'SD-EFFECT-SES-APP-NEED-TOKEN① — 재접속 중이면 tokenRequired 하나')
  await b.c.close()
})

test('SD-EFFECT-SES-APP-BUG — 재접속 중이면 closed{retryable:false} 하나 · 최초 접속이면 connect() reject(bug) 도', async () => {
  assert.equal(SB.effect('app.bug').event, 'closed')
  const a = rig()
  const p = a.c.connect()
  p.catch(() => undefined)
  await bind(FAIL(1002, 'INVALID_PAYLOAD'), false)
  await assert.rejects(p, (e: unknown) => e instanceof OxLensError && e.category === 'bug' && e.code === 1002, 'SD-EFFECT-SES-APP-BUG② — 최초면 connect() reject(bug)')
  assert.deepEqual(a.closed, [{ code: 1002, name: 'INVALID_PAYLOAD', retryable: false }], 'SD-EFFECT-SES-APP-BUG① — closed{retryable:false} 하나')
  const b = rig()
  const ws = await up(b)
  ws.close(); await tick(5)
  await bind(FAIL(1004, 'BAD_VERSION'), false)
  assert.deepEqual(b.closed, [{ code: 1004, name: 'BAD_VERSION', retryable: false }], 'SD-EFFECT-SES-APP-BUG① — 재접속 중 closed{retryable:false} 하나 · CP-CODE-VERSION-MISMATCH②')
  assert.equal(b.c.session.state, 'disconnected')
  await tick(10)
  assert.equal(FakeWS.made.length, 2, '다시 붙지 않는다 · CP-CODE-VERSION-MISMATCH② · C-proc-RULE-SES-CONN-BIND-FAIL② permanent 재시도 0')
})

test('SD-EFFECT-SES-APP-REBUILT — 이어받기 실패 뒤 새 세션이면 rebuilt 하나 · 같은 방 핸들이 rebuilding → rebuilt(다시 입장)', async () => {
  assert.equal(SB.effect('app.rebuilt').event, 'rebuilt')
  const r = rig({ massJitterMs: 0 })
  let ws = await up(r)
  r.c.join('r1').catch(() => undefined); await real()
  const handle = r.c.rooms.get('r1')!
  const room = r.core.rooms.get('r1')!
  ws.close(); await tick(5)
  ws = await bind({ ...BIND_OK, session_id: 's-other' })
  assert.equal(r.labels.filter((l) => !l.startsWith('SDK.')).at(-1), 'SES.C.RESUMING.bind_new', '세션 상태 걸음 가운데 마지막(SDK.rebuild_jitter 판단 기록은 그 뒤)')
  assert.equal(r.rebuilt, 1, 'SD-EFFECT-SES-APP-REBUILT · C-proc-RULE-SES-RES-BIND-RES④ — 다른 session_id 면 전면 재구축 1(rebuilt 하나)')
  assert.equal(requests(ws, Op.RESUME), 0, 'C-proc-RULE-SES-RES-BIND-RES④ — 다른 session_id 면 RESUME 0')
  assert.equal(handle.rebuilding, true, 'SD-EFFECT-SES-APP-REBUILT — 방이 rebuilding')
  assert.equal(r.c.session.recovering, true, '세션 재구축 중 recovering')
  await tick(5)
  assert.equal(requests(ws, Op.ROOM_JOIN), 1, '같은 방에 다시 들어간다')
  assert.equal(r.core.rooms.get('r1'), room, '같은 핸들')
  room.enter('joinRes', 'ROOM_JOIN.res', [{ code: 0, join_id: 1, part: 'res', server_config: { pc_mode: '2pc', sfu_id: 1 }, version: { epoch: 1, seq: 1 } }, '2pc'])
  assert.equal(handle.rebuilding, false, 'SD-EFFECT-SES-APP-REBUILT — 다시 입장하면 rebuilt')
  assert.equal(r.sessions.at(-1)!.recovering, false, '재구축이 끝나면 session 이벤트가 recovering 을 내린다')
  await r.c.close()
})

test('SD-API-CREATE-CLIENT — 안 준 칸은 정책서 §4-1 기본값(연결 복구 손잡이 여덟 포함) · 준 칸이 이긴다', () => {
  const c = createClient({ base: 'https://hub.example', token: 't' })
  const s = c.core.cfg
  const eight = ['wobblyGraceMs', 'iceRestartTimeoutMs', 'recoveryStableMs', 'wakeDetectMs', 'wsProbeTimeoutMs', 'massJitterMs', 'unreachableAfter'] as const
  const want: Record<string, unknown> = { ...DEFAULTS, recoveryStableMs: SES.TIMER_MS.TStable }
  for (const k of eight) assert.equal(s[k], want[k], `SD-API-CREATE-CLIENT — ${k}`)
  assert.deepEqual(s.iceRestartBackoffMs, SES.LADDER.waits, 'SD-API-CREATE-CLIENT — iceRestartBackoffMs = 위 사다리 칸값')
  assert.deepEqual([s.deviceAcquireTimeoutMs, s.statsIntervalMs, s.silenceWindowMs, s.adaptiveStreamSettleMs, s.micColdAfterMs, s.playoutDelayMs], [DEFAULTS.deviceAcquireTimeoutMs, DEFAULTS.statsIntervalMs, DEFAULTS.silenceWindowMs, DEFAULTS.adaptiveStreamSettleMs, DEFAULTS.micColdAfterMs, DEFAULTS.playoutDelayMs], 'SD-API-CREATE-CLIENT — 낱 손잡이')
  assert.deepEqual([s.dcReopen, s.opusFmtpDefault, s.simulcastLayers, s.cameraCapture, s.screenShare, s.quality], [DEFAULTS.dcReopen, DEFAULTS.opusFmtpDefault, DEFAULTS.simulcastLayers, DEFAULTS.cameraCapture, DEFAULTS.screenShare, DEFAULTS.quality], 'SD-API-CREATE-CLIENT — 묶음')
  assert.deepEqual([s.pcMode, s.disconnectOnPageLeave, s.adaptiveStream, s.clientVer], ['auto', true, true, 1], 'SD-API-CREATE-CLIENT — §14-1-1 · §10 기본')
  assert.deepEqual(s, settle({ base: 'https://hub.example', token: 't' }))
  const o = settle({ base: 'b', token: 't', wobblyGraceMs: 7, massJitterMs: 0, unreachableAfter: null })
  assert.deepEqual([o.wobblyGraceMs, o.massJitterMs, o.unreachableAfter], [7, 0, DEFAULTS.unreachableAfter], 'SD-API-CREATE-CLIENT — 준 칸이 이긴다 · null 은 기본값')
  assert.deepEqual([DEFAULTS.pttTailMs, s.pttTailMs, settle({ base: 'b', token: 't', pttTailMs: 0 }).pttTailMs, settle({ base: 'b', token: 't', pttTailMs: 120 }).pttTailMs], [300, 300, 0, 120], 'PL-SDK-PTT-TAIL-MS — 기본 300 · 준 값이 이긴다 · 0 = 곧바로 놓는다')
})

test('PL-SDK-MIC-COLD-AFTER-MS createClient — 기본 30,000 · null 은 기본값 · 준 값이 이긴다 · 0 은 0 · 음수는 0 · NaN 은 기본값 · Infinity 는 그대로(내리지 않는다)', () => {
  const v = (m: number | null | undefined): number => settle(m === undefined ? { base: 'b', token: 't' } : { base: 'b', token: 't', micColdAfterMs: m }).micColdAfterMs
  assert.deepEqual([v(undefined), v(null), v(12000), v(0), v(-5), v(Number.NaN), v(Infinity)], [30000, 30000, 12000, 0, 0, 30000, Infinity], 'PL-SDK-MIC-COLD-AFTER-MS — createClient({ micColdAfterMs }) 정규화')
  assert.equal(createClient({ base: 'https://hub.example', token: 't', micColdAfterMs: 5000 }).core.cfg.micColdAfterMs, 5000, 'PL-SDK-MIC-COLD-AFTER-MS — createClient 가 설정에 싣는다')
})

/** 끝날 때까지 — 새 소켓마다 open(답 있음/없음) · 망 실패(open 전 close) · 시계를 민다 */
async function exhaust(r: Rig, p: Promise<unknown>, each: (ws: FakeWS) => void): Promise<void> {
  let settled = false
  p.then(() => { settled = true }, () => { settled = true })
  let seen = 0
  for (let i = 0; i < 40 && !settled; i++) {
    await flush()
    if (FakeWS.made.length > seen) { seen = FakeWS.made.length; each(lastWs()); await flush() }
    mock.timers.tick(10_000)
    await flush()
  }
  assert.equal(settled, true, '백오프가 끝나지 않았다')
  void r
}

test('SD-API-CONNECT — 최초 접속 실패 집합 다섯: auth(2002 · 2003) · bug(1002) · limit(4003 — 백오프 소진 뒤) · closed(T-bind 만료)', async () => {
  for (const [code, name, cat] of [[2003, 'TOKEN_EXPIRED', 'auth'], [2002, 'INVALID_TOKEN', 'auth'], [1002, 'INVALID_PAYLOAD', 'bug']] as const) {
    const r = rig()
    const p = r.c.connect()
    p.catch(() => undefined)
    await bind(FAIL(code, name), false)
    await assert.rejects(p, (e: unknown) => e instanceof OxLensError && e.category === cat && e.code === code, `SD-API-CONNECT — ${code} → ${cat}`)
    assert.equal(r.c.session.state, 'disconnected')
  }
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const lim = rig()
    const p1 = lim.c.connect()
    p1.catch(() => undefined)
    await exhaust(lim, p1, (ws) => { ws.open(); queueMicrotask(() => ws.reply(Op.BIND, FAIL(4003, 'SESSION_LIMIT'), false)) })
    await assert.rejects(p1, (e: unknown) => e instanceof OxLensError && e.category === 'limit' && e.code === 4003, 'SD-API-CONNECT — 4003 → limit')
    assert.equal(lim.closed.length, 1)
    const tb = rig()
    const p2 = tb.c.connect()
    p2.catch(() => undefined)
    await exhaust(tb, p2, (ws) => { ws.open() })
    await assert.rejects(p2, (e: unknown) => e instanceof OxLensError && e.category === 'closed' && e.name === 'BIND_TIMEOUT', 'SD-API-CONNECT — T-bind 만료 → closed')
  } finally { mock.timers.reset() }
})

test('SD-API-SESSION-STATE — 상태 넷은 위 연결 상태 넷을 소문자로 그대로(연:RULE-SES-CONN-DIAGRAM 동형)', async () => {
  const r = rig()
  const conns: SES.Conn[] = ['DISCONNECTED', 'CONNECTING', 'ACTIVE', 'RESUMING']
  const saved = r.core.ses
  for (const cs of conns) {
    r.core.ses = { ...saved, cs }
    assert.equal(r.c.session.state, cs.toLowerCase(), `SD-API-SESSION-STATE — ${cs}`)
  }
  r.core.ses = saved
  const ws = await up(r)
  r.c.join('r1').catch(() => undefined); await real()
  ws.close(); await tick(5)
  await r.c.close()
  assert.deepEqual([...new Set(r.sessions.map((s) => s.state))].sort(), ['active', 'connecting', 'disconnected', 'resuming'], 'SD-API-SESSION-STATE — 흐름에서 넷이 다 보인다')
})

test('SD-API-SESSION-RECOVERING — resuming · 세션 재구축 중 참 · up 이 아닌 연결(첫 수립 중은 뺀다) 참 · 다 up 이면 거짓 · 파생값', async () => {
  const r = rig()
  await up(r)
  const a = fakeLink(); const b = fakeLink()
  putLink(r.core, 'a', a); putLink(r.core, 'b', b)
  assert.equal(r.c.session.recovering, false, 'SD-API-SESSION-RECOVERING④ — 다 up 이면 거짓')
  const saved = r.core.ses
  r.core.ses = { ...saved, cs: 'RESUMING' }
  assert.equal(r.c.session.recovering, true, 'SD-API-SESSION-RECOVERING① — resuming')
  r.core.ses = saved
  const room = new RoomCore(r.core, 'r9', {})
  r.core.rooms.set('r9', room)
  room.rebuilding = true
  assert.equal(r.c.session.recovering, true, 'SD-API-SESSION-RECOVERING① — 세션 재구축 중인 방')
  room.rebuilding = false
  for (const s of ['wobbly', 'restarting', 'rebuilding']) {
    Object.assign(b, { state: s })
    assert.equal(r.c.session.recovering, true, `SD-API-SESSION-RECOVERING② — 한 서버 연결만 ${s}`)
  }
  for (const s of ['connecting', 'restarting']) {
    Object.assign(b, { state: s, everUp: false })
    assert.equal(r.c.session.recovering, false, `SD-API-SESSION-RECOVERING③ — 한 번도 up 에 닿지 않은 서버의 ${s}`)
  }
  Object.assign(b, { state: 'up', everUp: true })
  assert.equal(r.c.session.recovering, false, 'SD-API-SESSION-RECOVERING④')
  assert.equal(r.core.info().recovering, r.c.session.recovering, 'SD-API-SESSION-RECOVERING — 따로 들지 않는다(표면 · 이벤트가 같은 계산)')
  r.core.rooms.delete('r9'); r.core.links.clear()
  await r.c.close()
})

test('SD-API-CLIENT-HEALTH — wobbly/restarting → degraded · rebuilding 또는 세션 층 복구 → recovering · WS 끊김 · path_unreachable → offline · 한 곳에서 계산 · 바뀌면 session', async () => {
  const r = rig()
  await up(r)
  const a = fakeLink(); const b = fakeLink()
  putLink(r.core, 'a', a); putLink(r.core, 'b', b)
  assert.equal(r.c.health, 'ok')
  for (const s of ['wobbly', 'restarting']) { Object.assign(b, { state: s }); assert.equal(r.c.health, 'degraded', `SD-API-CLIENT-HEALTH① — ${s}`) }
  Object.assign(b, { state: 'rebuilding' })
  assert.equal(r.c.health, 'recovering', 'SD-API-CLIENT-HEALTH② — rebuilding')
  Object.assign(b, { state: 'up' })
  const room = new RoomCore(r.core, 'r9', {})
  r.core.rooms.set('r9', room); room.rebuilding = true
  assert.equal(r.c.health, 'recovering', 'SD-API-CLIENT-HEALTH② — 세션 재구축 중')
  room.rebuilding = false; r.core.rooms.delete('r9')
  Object.assign(a, { blocked: true })
  assert.equal(r.c.health, 'offline', 'SD-API-CLIENT-HEALTH③ — path_unreachable')
  Object.assign(a, { blocked: false })
  const saved = r.core.ses
  for (const cs of ['RESUMING', 'CONNECTING'] as const) { r.core.ses = { ...saved, cs }; assert.equal(r.c.health, 'offline', `SD-API-CLIENT-HEALTH③ — WS 끊김(${cs})`) }
  r.core.ses = saved
  const n = r.sessions.length
  const info = (state: string): LinkInfo => ({ server: 'b', state: state as LinkInfo['state'], rung: 0, attempt: 0, cause: null, since: 1 })
  Object.assign(b, { state: 'wobbly' }); r.core.emitLink(info('wobbly'))
  assert.deepEqual(r.sessions.slice(n).map((s) => s.health), ['degraded'], 'SD-API-CLIENT-HEALTH④ — 바뀌면 session 이벤트')
  r.core.emitLink(info('wobbly'))
  assert.equal(r.sessions.length, n + 1, 'SD-API-CLIENT-HEALTH④ — 그대로면 0')
  Object.assign(b, { state: 'up' }); r.core.emitLink(info('up'))
  assert.deepEqual(r.sessions.slice(n).map((s) => s.health), ['degraded', 'ok'], 'SD-API-CLIENT-HEALTH④')
  assert.equal(r.c.health, r.sessions.at(-1)!.health, 'SD-API-CLIENT-HEALTH④ — 계산 지점 하나(표면 = 이벤트)')
  r.core.links.clear()
  await r.c.close()
})

test('SD-API-SESSION-REASON — LEAVE 의 code/name 보관 · LEAVE 없는 끊김 = code:0 + TRANSPORT · 접속 실패 = BIND_FAILED · 클라 주도 = 없음', async () => {
  const r = rig()
  let ws = await up(r)
  assert.equal(r.c.session.reason, null)
  ws.close(); await tick(5)
  assert.deepEqual(r.c.session.reason, { code: 0, name: 'TRANSPORT' }, 'SD-API-SESSION-REASON · C-proc-SES.C.any③ — LEAVE 없는 끊김(사유 없음 보관)')
  await bind(FAIL(5003, 'INTERNAL_ERROR'), false)
  assert.deepEqual(r.c.session.reason, { code: 0, name: 'BIND_FAILED' }, 'SD-API-SESSION-REASON — 접속 실패')
  await r.c.close()
  assert.equal(r.c.session.reason, null, 'SD-API-SESSION-REASON — 클라 주도 = 없음')
  ws = await up(r, { ...BIND_OK, session_id: 's-3' })
  serverLeave(ws, 4006, 'FLOW_TIMEOUT'); await tick(5)
  assert.deepEqual(r.c.session.reason, { code: 4006, name: 'FLOW_TIMEOUT' }, 'SD-API-SESSION-REASON — LEAVE 의 code/name')
})

test('SD-API-SESSION-USER-ID — BIND 응답의 user_id · pc_mode 에코를 그대로(2pc · 1pc)', async () => {
  for (const pc of ['2pc', '1pc'] as const) {
    const r = rig({ pcMode: pc })
    await up(r, { ...BIND_OK, user_id: `u-${pc}`, pc_mode: pc })
    assert.deepEqual([r.c.session.userId, r.c.session.pcMode], [`u-${pc}`, pc], `SD-API-SESSION-USER-ID — ${pc} 에코`)
    await r.c.close()
  }
})

test('SD-API-SESSION-QUALITY — getStats 로 4단 · 여러 서버면 최악값 · 문턱 = 정책서 · 바뀌면 session', async () => {
  const r = rig()
  await up(r)
  const th = DEFAULTS.quality
  const report = (rttMs: number): RTCStatsReport => new Map<string, unknown>([
    ['T', { type: 'transport', id: 'T', selectedCandidatePairId: 'P' }],
    ['P', { type: 'candidate-pair', id: 'P', state: 'succeeded', currentRoundTripTime: rttMs / 1000 }],
  ]) as unknown as RTCStatsReport
  const link = (server: string) => {
    const l = { server, state: 'up', rtt: 10, peer: { stats: async () => [report(l.rtt)] } }
    return l
  }
  const a = link('a'); const b = link('b')
  putLink(r.core, 'a', a); putLink(r.core, 'b', b)
  const stats = (): Promise<void> => r.core.diag.stats()
  const seen: string[] = []
  r.c.on('session', (s) => seen.push(s.quality))
  b.rtt = th.excellent.rttMs - 1; await stats()
  assert.equal(r.c.session.quality, 'excellent', 'SD-API-SESSION-QUALITY — 문턱 = 정책서(excellent RTT 미만)')
  b.rtt = th.excellent.rttMs; await stats()
  assert.equal(r.c.session.quality, 'good', 'SD-API-SESSION-QUALITY — 한 서버만 나빠도 최악값')
  b.rtt = th.good.rttMs; await stats()
  assert.equal(r.c.session.quality, 'poor', 'SD-API-SESSION-QUALITY — good 문턱')
  b.state = 'rebuilding'; await stats()
  assert.equal(r.c.session.quality, 'lost', 'SD-API-SESSION-QUALITY — 죽음 판정')
  b.state = 'up'; b.rtt = 10; await stats()
  assert.deepEqual(seen, ['good', 'poor', 'lost', 'excellent'], 'SD-API-SESSION-QUALITY — 바뀔 때마다 session 하나')
  r.core.links.clear()
  await r.c.close()
})

test('SD-EVENT-SESSION — 상태 변화 하나에 session 이벤트 하나', async () => {
  const r = rig()
  const ws = await up(r)
  ws.close(); await tick(5)
  await bind({ ...BIND_OK, session_id: 's-2' })
  await r.c.close()
  assert.deepEqual(r.sessions.map((s) => s.state), ['connecting', 'active', 'connecting', 'active', 'disconnected'], 'SD-EVENT-SESSION — 변화마다 하나(소켓 열림 · BIND 송신은 변화가 아니다)')
})

test('SD-EVENT-TOKEN-REQUIRED — cause 는 expired 하나(BIND 2003 · HTTP 401) · 4004 로는 0', async () => {
  const r = rig()
  let ws = await up(r)
  const g = globalThis as unknown as { fetch: unknown }
  const savedFetch = g.fetch
  g.fetch = async () => ({ status: 401, text: async () => JSON.stringify(FAIL(2003, 'TOKEN_EXPIRED')) })
  try { await assert.rejects(r.c.listRooms()) } finally { g.fetch = savedFetch }
  r.c.join('r1').catch(() => undefined); await real()
  ws.reply(Op.ROOM_JOIN, FAIL(4004, 'LISTEN_LIMIT'), false); await real()
  assert.equal(r.tokens.length, 1, 'SD-EVENT-TOKEN-REQUIRED② — 4004 로는 발동 0(401 하나만) · CP-CODE-TOKEN-EXPIRED③')
  ws.close(); await tick(5)
  ws = await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
  assert.deepEqual(r.tokens, [{ cause: 'expired' }, { cause: 'expired' }], 'SD-EVENT-TOKEN-REQUIRED① — cause 는 expired 하나')
  await r.c.close()
})

test('SD-EVENT-CLOSED — retryable 사상: 끝내는 LEAVE 사유 · 클라 버그 = false · 회수 · 서버 내려감 = closed 0 · 백오프 소진 = true', async () => {
  for (const [code, name] of [[1008, 'PROTOCOL_ERROR'], [2001, 'NOT_BOUND'], [4006, 'FLOW_TIMEOUT'], [4007, 'FLOW_OVERFLOW'], [2010, 'DUPLICATE_SESSION']] as const) {
    const r = rig()
    serverLeave(await up(r), code, name); await tick(5)
    assert.deepEqual(r.closed, [{ code, name, retryable: false }], `SD-EVENT-CLOSED — ${code} 는 retryable:false`)
  }
  for (const [code, name] of [[2009, 'SESSION_REVOKED'], [5004, 'SERVER_SHUTDOWN']] as const) {
    const r = rig()
    serverLeave(await up(r), code, name); await tick(5)
    assert.equal(r.closed.length, 0, `SD-EVENT-CLOSED — ${code} 는 다시 붙는다(closed 0)`)
    await r.c.close()
  }
  const bug = rig()
  const ws = await up(bug)
  ws.close(); await tick(5)
  await bind(FAIL(1002, 'INVALID_PAYLOAD'), false)
  assert.deepEqual(bug.closed.map((x) => x.retryable), [false], 'SD-EVENT-CLOSED — 클라 버그는 retryable:false')
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const r = rig()
    const p = r.c.connect()
    await flush(); lastWs().open(); await flush(); lastWs().reply(Op.BIND, BIND_OK); await flush(); await p
    r.c.join('r1').catch(() => undefined); await flush()
    let mediaClosed = 0
    const link = fakeLink()
    ;(link as unknown as { closeAll: () => void }).closeAll = () => { mediaClosed += 1 }
    putLink(r.core, 'sfu-x', link)
    assert.equal(r.c.rooms.size, 1, '양성 대조 — 들고 있는 방이 있다')
    lastWs().close(); await flush()
    const gone = new Promise<void>((res) => r.c.once('closed', () => res()))
    await exhaust(r, gone, (w) => { w.close() })
    assert.deepEqual(r.closed.map((x) => [x.name, x.retryable]), [['TRANSPORT', true]], 'SD-EVENT-CLOSED · C-proc-SES.C.RESUMING.Backoff_exhaust② — 백오프 소진은 retryable:true')
    assert.ok(mediaClosed >= 1, 'C-proc-SES.C.RESUMING.Backoff_exhaust① — 소진하면 미디어를 닫는다')
    assert.equal(r.c.rooms.size, 0, 'C-proc-SES.C.RESUMING.Backoff_exhaust③ — rooms 를 비운다')
    assert.ok(r.labels.includes('SES.C.RESUMING.Backoff_exhaust'))
  } finally { mock.timers.reset() }
})

test('SD-EVENT-LINK — 서버 둘 중 하나가 흔들리면 그 서버 link 만 · 필드 다섯+server · 상태가 바뀔 때마다 하나', () => {
  const r = rig()
  const Link = LinkCore as unknown as new (core: Core, sc: typeof SC, peer: null) => LinkCore
  const a = new Link(r.core, { ...SC, sfu_id: 'sfu-a' }, null)
  const b = new Link(r.core, { ...SC, sfu_id: 'sfu-b' }, null)
  a.st = { ...a.st, everUp: true }; b.st = { ...b.st, everUp: true }
  putLink(r.core, 'sfu-a', a); putLink(r.core, 'sfu-b', b)
  const got: LinkInfo[] = []
  r.c.on('link', (i) => got.push(i))
  a.step('iceDisc', LINK.iceDisc(a.st, false), 'ice')
  assert.deepEqual(got.map((i) => [i.server, i.state]), [['sfu-a', 'wobbly']], 'SD-EVENT-LINK① — 흔들린 서버만 · 다른 서버 0')
  assert.deepEqual(Object.keys(got[0]!).sort(), ['attempt', 'cause', 'rung', 'server', 'since', 'state'], 'SD-EVENT-LINK② — state · rung · attempt · cause · since')
  a.step('iceDisc', LINK.iceDisc(a.st, true), 'ice')
  r.core.emitLink(a.info())
  assert.equal(got.length, 1, 'SD-EVENT-LINK③ — 상태가 그대로면 0')
  a.step('iceBack', LINK.iceBack(a.st), 'ice')
  assert.deepEqual(got.map((i) => [i.server, i.state]), [['sfu-a', 'wobbly'], ['sfu-a', 'up']], 'SD-EVENT-LINK③ — 바뀔 때마다 하나')
  assert.ok(!got.some((i) => i.server === 'sfu-b'), 'SD-EVENT-LINK① — 다른 서버 0')
  // 직접 만든 연결은 닫는다 — 안정 관찰 시계(recoveryStableMs)가 시험 프로세스를 붙잡지 않게
  a.closeForApp(); b.closeForApp()
  r.core.links.clear()
})

test('K-sym-IMPL-SES-EVENTS-1 — 재구축 중 press 는 대기한다(arming · recovering) · FLOOR_REQUEST 0 · DENY 0', async () => {
  const sent: number[] = []
  const link = { state: 'rebuilding', everUp: true, peer: { dcOpen: false, sendDc: (b: Uint8Array) => { sent.push(FC.decode(Mbcp.unwrap(b)!)!.type); return true } } }
  const core = {
    cfg: { wakeDetectMs: 1000 },
    ses: { cs: 'ACTIVE' },
    rooms: { aff: { speakingRoom: 'ch-1' }, playback: {} },
    record: () => undefined,
    impossible: () => undefined,
    linkFor: () => link,
    log: { debug: () => undefined, warn: () => undefined, error: () => undefined },
    media: { hasHalfMic: () => true, halfMicCold: () => false, ensureHalfMic: async () => undefined, warmHalf: async () => undefined, floorClose: () => undefined, floorOpen: () => undefined },
  } as unknown as Core
  const room = new RoomCore(core, 'ch-1', {})
  room.st = { ...ROOM.initial(), rs: 'JOINED' }
  room.rebuilding = true
  let denied = 0
  room.floor.events.on('denied', () => { denied += 1 })
  await room.floor.press()
  await tick(120)
  const s = room.floor.snapshot()
  assert.deepEqual([s.arming, s.armingStage], [true, 'recovering'], 'K-sym-IMPL-SES-EVENTS-1 — 재구축 중 press 는 대기로 보인다')
  assert.equal(sent.length, 0, 'K-sym-IMPL-SES-EVENTS-1 — FLOOR_REQUEST 0')
  assert.equal(denied, 0, 'K-sym-IMPL-SES-EVENTS-1 — DENY 미수신 0(거절 없이 사라지지 않는다)')
  room.floor.dispose()
  await tick(60)
})

test('K-sym-IMPL-SES-EVENTS-2 — tokenRequired 를 받아 setToken 하면 재접속이 이어진다(안 받으면 재접속마다 멈춘다)', async () => {
  const stuck = rig()
  let ws = await up(stuck)
  ws.close(); await tick(5)
  await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
  await tick(20)
  assert.equal(stuck.c.session.state, 'disconnected', '주입 — 미처리면 멈춘다')
  assert.equal(FakeWS.made.length, 2)
  await stuck.c.close()
  const ok = rig()
  ok.c.on('tokenRequired', () => ok.c.setToken('fresh'))
  ws = await up(ok)
  ws.close(); await tick(5)
  await bind(FAIL(2003, 'TOKEN_EXPIRED'), false)
  await bind({ ...BIND_OK, session_id: 's-9' })
  assert.equal(ok.c.session.state, 'active', 'K-sym-IMPL-SES-EVENTS-2 — 정상: 재접속 지속')
  await ok.c.close()
})


// ══ 요청 수명 — 대기표(연:RULE-TRN-REQ-LIFE · SDK:IMPL-SES-CLOCK) ═══════════════════

/** 시그널링에 낸 요청을 그대로 적는다 — 소켓이 닫혀 wire 에 안 나간 요청까지 본다 */
function sends(core: Core): [string, unknown][] {
  const log: [string, unknown][] = []
  const sig = core.sig as unknown as { request: (op: string, body: unknown) => Promise<unknown> }
  const orig = sig.request.bind(sig)
  sig.request = (op, body) => { log.push([op, body]); return orig(op, body) }
  return log
}

test('연:RULE-TRN-REQ-LIFE ②③④⑥ — 끊긴 동안 보낸 요청을 들고 있다가 같은 세션 RESUME 뒤 처음 pid 로 다시 · 끊긴 동안 낸 요청은 그 뒤 · 새 세션이면 버린다', async () => {
  const r = rig()
  let ws = await up(r)
  r.c.join('r1').catch(() => undefined); await real()
  const join = ws.last(Op.ROOM_JOIN)
  ws.close(); await tick(5)
  let later: string | null = null
  r.core.sig.request('MESSAGE', { room_id: 'r1', content: 'b' }).then((x) => { later = x.ok ? 'ok' : 'fail' }, (f: { name: string }) => { later = f.name })
  ws = await bind(BIND_OK)
  assert.equal(r.labels.at(-1), 'SES.C.RESUMING.bind_same')
  assert.deepEqual([requests(ws, Op.ROOM_JOIN), requests(ws, Op.MESSAGE)], [0, 0], '② 세션이 서기 전(RESUME 응답 전)에는 대기표 요청이 나가지 않는다 · 끊김은 버림이 아니다')
  assert.equal(requests(ws, Op.RESUME), 1, 'C-proc-RULE-SES-RES-BIND-RES③ — 성공 + 같은 session_id 면 RESUME 1')
  ws.reply(Op.RESUME, { snapshot: {}, publications: [], mline_tables: [] }); await real()
  const again = ws.last(Op.ROOM_JOIN)
  assert.deepEqual([requests(ws, Op.ROOM_JOIN), again.pid, again.body], [1, join.pid, join.body], '③ · C-sym-R-SES-RESUME-SYMPTOMS-5 — 같은 세션이 이어지면 처음 pid · 처음 본문 그대로 다시 보낸다(보낸 뒤 응답을 잃은 입장 요청 포함)')
  assert.equal(requests(ws, Op.MESSAGE), 0, '③ 끊긴 동안 낸 요청은 다시 보낸 요청 뒤에 간다(창 1)')
  ws.reply(Op.ROOM_JOIN, { code: 3005, name: 'X', permanent: true }, false); await real()
  const msg = ws.last(Op.MESSAGE)
  assert.ok(msg && msg.pid > join.pid, '⑥ pid 는 세션 동안 이어 센다 — 다시 보낸 요청의 번호와 겹치지 않는다')
  ws.reply(Op.MESSAGE, {}); await real()
  assert.equal(later, 'ok')
  // 새 세션 — 옛 세션의 대기 요청은 버린다(TRANSPORT)
  ws.close(); await tick(5)
  let dropped: string | null = null
  r.core.sig.request('MESSAGE', { room_id: 'r1', content: 'c' }).then(() => { dropped = 'answered' }, (f: { name: string }) => { dropped = f.name })
  ws = await bind({ ...BIND_OK, session_id: 's-2' })
  await real()
  assert.deepEqual([dropped, requests(ws, Op.MESSAGE)], ['TRANSPORT', 0], '④ 새 세션이면 옛 세션의 대기 요청은 버린다 — 새 소켓에 나가지 않는다')
  await r.c.close()
})

test('SD-ENTRY-ROOM-REQ-EXPIRED · 연:RULE-TRN-REQ-LIFE ⑤ · 연:RULE-TRN-REQ-ABANDON · ROOM.C.JOINING.expired — 기한을 넘긴 입장은 그것만 버리고 소켓을 끊는다 · join() 은 closed(REQ_EXPIRED) · join_id 없는 ROOM_LEAVE', async () => {
  const r = rig()
  const ws = await up(r)
  ;(r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs = 30
  const log = sends(r.core)
  const rooms: string[] = []
  r.c.diagnostics.on('transition', (t) => { if (t.layer === 'ROOM') rooms.push(t.label) })
  let err: unknown = null
  r.c.join('r1').catch((e: unknown) => { err = e })
  await real()
  assert.equal(requests(ws, Op.ROOM_JOIN), 1)
  for (let i = 0; i < 300 && err === null; i++) await tick(10)
  assert.ok(err instanceof OxLensError && err.category === 'closed' && err.name === 'REQ_EXPIRED', `입장 실패는 closed(REQ_EXPIRED) — 다시 시도할 수 있는 분류: ${String(err)}`)
  assert.ok(rooms.includes('ROOM.C.JOINING.expired'), '위 경우 ROOM.C.JOINING.expired')
  assert.deepEqual(log.filter(([op]) => op === 'ROOM_LEAVE'), [['ROOM_LEAVE', { room_id: 'r1' }]], '서버 맞추기 — 입장 응답을 못 받았으니 join_id 없는 퇴장(연:RULE-ROOM-LEAVE-FORM)')
  assert.equal(ws.readyState, 3, '⑤ 기한을 넘기면 소켓을 끊는다')
  await r.c.close()
})

test('연:RULE-TRN-REQ-LIFE ②⑤ — 끊긴 동안 들고 있던 요청도 기한이 간다 · 다시 붙기 전에 넘기면 그것만 closed(REQ_EXPIRED)', async () => {
  const r = rig()
  const ws = await up(r)
  ;(r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs = 30
  let err: unknown = null
  r.c.join('r1').catch((e: unknown) => { err = e })
  await real()
  ws.close(); await tick(5)
  for (let i = 0; i < 300 && err === null; i++) await tick(10)
  assert.ok(err instanceof OxLensError && err.name === 'REQ_EXPIRED', `끊긴 동안 들고 있던 입장이 기한을 넘겼다: ${String(err)}`)
  await r.c.close()
})

test('연:RULE-TRN-REQ-LIFE 4 — 세션이 끝난 뒤(앱 close 가 아닌 길) 낸 요청은 곧바로 closed(CLOSED) · 매달리지 않는다(검증 세션 S1)', async () => {
  const r = rig()
  const ws = await up(r)
  ws.close(); await tick(5)
  await bind(FAIL(2002, 'TOKEN_INVALID'), false)
  assert.equal(r.core.ses.cs, 'DISCONNECTED')
  let out: string | null = null
  r.core.sig.request('MESSAGE', { room_id: 'r1', content: 'x' }).then(() => { out = 'answered' }, (f: { name: string }) => { out = f.name })
  await tick(20)
  assert.equal(out, 'CLOSED')
})

test('SD-API-SESSION-FINGERPRINT — 세션 지문(통화 번호) = SHA-256(session_id) 앞 8자 · 접속 전 null · 이어받으면 그대로 · 새 세션이면 바뀌고 session 이벤트 · 원값은 표면 0(연:RULE-SES-FINGERPRINT)', async () => {
  const node = (x: string): string => createHash('sha256').update(x, 'utf8').digest('hex')
  for (const x of ['', 'abc', 's-1', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), '세션-번호 ✓']) assert.equal(sha256Hex(x), node(x), `SD-API-SESSION-FINGERPRINT② SHA-256 동치 — 길이 ${x.length}`)
  const fp = (sid: string): string => node(sid).slice(0, 8)
  const r = rig()
  assert.equal(r.c.session.fingerprint, null, 'SD-API-SESSION-FINGERPRINT① 접속 전 null')
  let ws = await up(r)
  assert.equal(r.c.session.fingerprint, fp('s-1'), 'SD-API-SESSION-FINGERPRINT② 16진 소문자 8자 · 서버와 같은 식')
  assert.match(r.c.session.fingerprint!, /^[0-9a-f]{8}$/)
  assert.equal(r.sessions.at(-1)!.fingerprint, fp('s-1'), 'SD-API-SESSION-FINGERPRINT② session 이벤트도 싣는다')
  ws.close(); await tick(5)
  ws = await bind({ ...BIND_OK, session_id: 's-1' })
  assert.equal(r.c.session.fingerprint, fp('s-1'), 'SD-API-SESSION-FINGERPRINT③ 이어받으면(같은 session_id) 그대로')
  const before = r.sessions.length
  ws.close(); await tick(5)
  ws = await bind({ ...BIND_OK, session_id: 's-2' })
  assert.equal(r.c.session.fingerprint, fp('s-2'), 'SD-API-SESSION-FINGERPRINT③ 새 세션이면 바뀐다')
  assert.ok(r.sessions.slice(before).some((s) => s.fingerprint === fp('s-2')), 'SD-API-SESSION-FINGERPRINT③ 바뀌면 session 이벤트')
  const surface = JSON.stringify({ events: r.sessions, getters: Object.getOwnPropertyNames(Object.getPrototypeOf(r.c.session)).filter((k) => k !== 'constructor').map((k) => (r.c.session as unknown as Record<string, unknown>)[k]) })
  assert.ok(!surface.includes('"s-1"') && !surface.includes('"s-2"'), 'SD-API-SESSION-FINGERPRINT④ session_id 원값이 공개 표면 어디에도 없다')
  await r.c.close()
})

test('C-proc-LINK.C.any.hb_res② — 하트비트 응답이 T-req(30초) 안에 없으면 소켓을 끊는다(절단 인식) · 다시 붙으러 간다', async () => {
  assert.equal(SES.TIMER_MS.TReq, 30000, 'C-proc-LINK.C.any.hb_res② — 기한 30초(위 원장)')
  const r = rig()
  assert.equal((r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs, 30000, 'C-proc-LINK.C.any.hb_res② — 신호 층 기한 = 위 원장 T-req')
  const ws = await up(r, { ...BIND_OK, heartbeat_interval: 20 })
  ;(r.core.sig as unknown as { opts: { reqTimeoutMs: number } }).opts.reqTimeoutMs = 40
  for (let i = 0; i < 100 && requests(ws, Op.HEARTBEAT) === 0; i++) await tick(5)
  assert.ok(requests(ws, Op.HEARTBEAT) >= 1, 'C-proc-LINK.C.any.hb_res① — 하트비트를 보냈다')
  for (let i = 0; i < 300 && ws.readyState !== 3; i++) await tick(10)
  assert.equal(ws.readyState, 3, 'C-proc-LINK.C.any.hb_res② — 응답 없는 하트비트가 기한을 넘기면 소켓을 끊는다')
  assert.notEqual(r.c.session.state, 'active', 'C-proc-LINK.C.any.hb_res② — 절단으로 인식(ACTIVE 가 아니다)')
  await r.c.close()
})

test('C-proc-SES.C.CONNECTING.bind_ok③ — 이어받을 것(방 · 발행)이 없으면 BIND 성공 뒤 RESUME 0', async () => {
  const r = rig()
  const ws = await up(r)
  await real()
  assert.deepEqual([r.c.session.state, requests(ws, Op.RESUME)], ['active', 0], 'C-proc-SES.C.CONNECTING.bind_ok①③ — ACTIVE · 첫 접속은 이어받을 것이 없다 — RESUME 0')
  ws.close(); await tick(5)
  const ws2 = await bind(BIND_OK)
  await real()
  assert.deepEqual([r.c.session.state, requests(ws2, Op.RESUME)], ['active', 0], 'C-proc-SES.C.CONNECTING.bind_ok③ · C-sym-R-SES-RESUME-SYMPTOMS-1 — 방 없이 끊겼다 다시 붙어도 RESUME 0')
  await r.c.close()
})

test('C-cond-RULE-DOC-COND-INDEX-2② — 백오프 열 칸의 합은 지터 없이 44s · 지터 최대로 52s 아래 · 둘 다 이어받기 창 60s 보다 작다(창 안에 다 시도한다)', async () => {
  const r = rig()
  const st = r.core as unknown as { ses: SES.St }
  const orig = Math.random
  const sum = (rand: number): number => {
    Math.random = () => rand
    try {
      let t = 0
      for (let i = 0; i < SES.LADDER.waits.length; i++) { st.ses = { ...st.ses, tries: i }; t += r.core.clock.ms('Backoff') }
      return t
    } finally { Math.random = orig }
  }
  const [lo, hi] = [sum(0), sum(0.999999)]
  assert.equal(lo, 44_000, 'C-cond-RULE-DOC-COND-INDEX-2② — 지터 0 합 = 44s(하한)')
  assert.ok(hi > lo && hi < 52_000, `C-cond-RULE-DOC-COND-INDEX-2② — 지터 최대 합 ${hi}ms 는 52s 아래`)
  assert.ok(hi < BIND_OK.resume_window_ms, 'C-cond-RULE-DOC-COND-INDEX-2② — 합 상한이 이어받기 창(서버 기본 60s)보다 작다')
})

test('C-proc-SES.C.any.Backoff① — n 회차 대기 = 사다리 칸값(0 · 300 · 1200 · 2700 · 4800 · 7000 …) · 넷째 칸부터 지터 1초 안', async () => {
  assert.deepEqual(SES.LADDER.waits.slice(0, 6), [0, 300, 1200, 2700, 4800, 7000], 'C-proc-SES.C.any.Backoff① · C-cond-RULE-DOC-COND-INDEX-2① — 표값(위 원장 — SDK 기본값 = 연:RULE-SES-BACKOFF-LADDER 표)')
  const r = rig()
  const st = r.core as unknown as { ses: SES.St }
  for (let i = 0; i < SES.LADDER.waits.length + 2; i++) {
    st.ses = { ...st.ses, tries: i }
    const want = SES.LADDER.waits[Math.min(i, SES.LADDER.waits.length - 1)]!
    const span = i >= SES.LADDER.jitterFrom - 1 ? SES.LADDER.jitterMs : 1
    for (let k = 0; k < 20; k++) {
      const ms = r.core.clock.ms('Backoff')
      assert.ok(ms >= want && ms < want + span, `C-proc-SES.C.any.Backoff① — ${i + 1} 회차 대기 ${ms}ms = 칸값 ${want}${span > 1 ? ' + 지터 < 1초' : ''}`)
    }
  }
  await r.c.close()
})

test('C-proc-RULE-SES-RES-OPEN — 다시 연 소켓은 같은 토큰 + 옛 session_id 로 BIND · BIND 응답 전 RESUME 0 · 죽은 연결이 있어도 RESUME 1', async () => {
  const r = rig()
  const ws = await up(r)
  r.c.join('r1').catch(() => undefined); await real()
  const link = fakeLink({ assoc: false })
  putLink(r.core, 'sfu-x', link)
  ws.close(); await tick(5)
  for (let i = 0; i < 300 && (FakeWS.made.length < 2 || lastWs().readyState !== 0); i++) await tick(10)
  const ws2 = lastWs()
  ws2.open(); await real()
  const body = ws2.last(Op.BIND).body as Record<string, unknown>
  assert.deepEqual([body['token'], body['session_id']], ['tok', 's-1'], 'C-proc-RULE-SES-RES-OPEN① — 같은 토큰 + 옛 session_id 로 BIND 를 다시 보낸다')
  assert.equal(requests(ws2, Op.RESUME), 0, 'C-proc-RULE-SES-RES-OPEN② — BIND 응답 전 RESUME 0')
  ws2.reply(Op.BIND, BIND_OK); await real()
  assert.equal(requests(ws2, Op.RESUME), 1, 'C-proc-RULE-SES-RES-OPEN③ — 죽은 연결이 있어도 이어받을 방이 있으면 RESUME 1')
  await r.c.close()
})

test('C-proc-SES.C.any② — 소켓이 끊기면 미디어 축은 LEAVE 사유 표대로: 4008 · 모르는 사유 · 사유 없음은 닫지 않는다 · 1008 · 4006 · 4007 · 2010 은 닫고 DISCONNECTED · 2009 · 5004 는 닫고 CONNECTING(session_id 0)', async () => {
  const cases: [number | null, boolean, string][] = [[4008, false, 'resuming'], [4999, false, 'resuming'], [null, false, 'resuming'], [1008, true, 'disconnected'], [4006, true, 'disconnected'], [4007, true, 'disconnected'], [2010, true, 'disconnected'], [2009, true, 'connecting'], [5004, true, 'connecting']]
  for (const [code, closes, state] of cases) {
    const r = rig()
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    let closed = 0
    const link = fakeLink()
    ;(link as unknown as { closeAll: () => void }).closeAll = () => { closed += 1 }
    putLink(r.core, 'sfu-x', link)
    if (code === null) ws.close()
    else serverLeave(ws, code, `X${code}`)
    await tick(5)
    assert.deepEqual([closed > 0, r.c.session.state], [closes, state], `C-proc-SES.C.any①② — 사유 ${code ?? '없음'}: 미디어 ${closes ? '닫음' : '닫지 않음'} · ${state}`)
    if (state === 'connecting') {
      for (let i = 0; i < 300 && (FakeWS.made.length < 2 || lastWs().readyState !== 0); i++) await tick(10)
      lastWs().open(); await real()
      assert.equal((lastWs().last(Op.BIND).body as Record<string, unknown>)['session_id'], undefined, `C-proc-SES.C.any② — 사유 ${code}: 새 세션(BIND 에 session_id 0)`)
    }
    await r.c.close()
  }
})

test('CP-TIMER-T-REQ — 요청을 처음 보낸 때부터 T-req 안에 응답이 없으면 버린다 · 다시 붙어 다시 보내도 기한을 다시 재지 않는다', async () => {
  assert.equal(SES.TIMER_MS.TReq, 30000, 'CP-TIMER-T-REQ① — 30초(위 원장)')
  const r = rig()
  const ws = await up(r)
  const sig = r.core.sig as unknown as { opts: { reqTimeoutMs: number }; inflight: Map<number, { op: string; pid: number; sentAt: number }>; held: { op: string; pid: number; sentAt: number }[] }
  let err: unknown = null
  r.c.join('r1').catch((e: unknown) => { err = e })
  await real()
  const first = [...sig.inflight.values()].find((x) => x.op === 'ROOM_JOIN')!
  const [pid, sentAt] = [first.pid, first.sentAt]
  assert.ok(pid > 0 && sentAt > 0, '전제 — 처음 보낸 요청에 pid · 보낸 시각')
  await tick(30)
  ws.close(); await tick(5)
  const ws2 = await bind(BIND_OK)
  for (let i = 0; i < 50 && requests(ws2, Op.ROOM_JOIN) === 0; i++) { if (requests(ws2, Op.RESUME) > 0) ws2.reply(Op.RESUME, { snapshot: {}, publications: [], mline_tables: [] }); await tick(10) }
  assert.equal(ws2.last(Op.ROOM_JOIN).pid, pid, '전제 — 다시 붙어 같은 pid 로 다시 보냈다')
  const again = [...sig.inflight.values(), ...sig.held].find((x) => x.pid === pid)!
  assert.equal(again.sentAt, sentAt, 'CP-TIMER-T-REQ② — 다시 보내도 기한의 시작(sentAt)은 처음 보낸 때 그대로 — 다시 재지 않는다')
  sig.opts.reqTimeoutMs = 30
  for (let i = 0; i < 300 && err === null; i++) await tick(10)
  assert.ok(err instanceof OxLensError && err.name === 'REQ_EXPIRED', `CP-TIMER-T-REQ① — 기한 안에 응답이 없으면 그 요청을 버린다: ${String(err)}`)
  await r.c.close()
})

// ══ 누락 시험 웹 SDK 1층 묶음 2 — 오류 코드의 SDK 쪽(LEAVE 사유 · RESUME 2008) · 판정 조건 번호 ══════════════════

/** 방 하나 든 세션 + 닫힘을 세는 가짜 미디어 연결 */
async function upHolding(): Promise<{ r: Rig; ws: FakeWS; closes: () => number }> {
  const r = rig({ massJitterMs: 0 })
  const ws = await up(r)
  r.c.join('r1').catch(() => undefined); await real()
  let n = 0
  const link = fakeLink()
  ;(link as unknown as { closeAll: () => void }).closeAll = () => { n += 1 }
  putLink(r.core, 'sfu-x', link)
  return { r, ws, closes: () => n }
}
const nextWs = async (k: number): Promise<FakeWS | null> => {
  for (let i = 0; i < 300 && (FakeWS.made.length < k || lastWs().readyState !== 0); i++) await tick(10)
  return FakeWS.made.length >= k ? lastWs() : null
}

test('CP-CODE-HEARTBEAT-TIMEOUT — LEAVE{4008} 은 다시 붙을 사유 — 백오프 · 미디어 유지 · 같은 세션으로 RESUME 이어받기', async () => {
  const { r, ws, closes } = await upHolding()
  serverLeave(ws, 4008, 'HEARTBEAT_TIMEOUT'); await tick(5)
  assert.deepEqual([r.closed.length, r.c.session.state, r.labels.some((l) => l.includes('Backoff') || l.includes('drop'))], [0, 'resuming', true], 'CP-CODE-HEARTBEAT-TIMEOUT② — retryable:true → closed 0 · 백오프(이어받으러 간다)')
  assert.equal(closes(), 0, 'CP-CODE-HEARTBEAT-TIMEOUT③ — 미디어 유지(Peer 닫기 0)')
  const w2 = (await nextWs(2))!
  w2.open(); await real()
  assert.equal((w2.last(Op.BIND).body as Record<string, unknown>)['session_id'], 's-1', '양성 대조 — 같은 세션으로 다시 BIND')
  w2.reply(Op.BIND, BIND_OK); await real()
  assert.deepEqual([requests(w2, Op.RESUME), closes()], [1, 0], 'CP-CODE-HEARTBEAT-TIMEOUT③ — RESUME 로 이어받는다 · 그동안 미디어 닫힘 0')
  await r.c.close()
})

test('CP-CODE-FLOW-TIMEOUT② · CP-CODE-FLOW-OVERFLOW② — LEAVE{4006 · 4007} 가 오면 재접속 0(새 소켓 0 · closed{retryable:false} 하나) · 미디어 닫힘', async () => {
  for (const [code, name] of [[4006, 'FLOW_TIMEOUT'], [4007, 'FLOW_OVERFLOW']] as const) {
    const { r, ws, closes } = await upHolding()
    const made = FakeWS.made.length
    serverLeave(ws, code, name); await tick(5)
    await tick(160)
    assert.deepEqual([FakeWS.made.length - made, r.closed, closes()], [0, [{ code, name, retryable: false }], 1],
      `${code === 4006 ? 'CP-CODE-FLOW-TIMEOUT②' : 'CP-CODE-FLOW-OVERFLOW②'} — LEAVE{${code}} → 재접속 0(새 소켓 0 · closed{retryable:false} 하나) · 미디어 닫힘`)
    await r.c.close()
  }
})

test('CP-CODE-FLOW-OVERFLOW③ — 4007 의 LEAVE 를 못 받고 소켓만 끊기면 사유 없는 끊김 — 같은 세션으로 다시 붙는다(closed 0 · 미디어 유지 · RESUME)', async () => {
  const { r, ws, closes } = await upHolding()
  ws.close(); await tick(5)
  assert.deepEqual([r.closed.length, r.c.session.state, closes()], [0, 'resuming', 0], 'CP-CODE-FLOW-OVERFLOW③ — LEAVE 없는 끊김 → 재접속 갈래(RESUMING · closed 0 · 미디어 유지)')
  const w2 = (await nextWs(2))!
  w2.open(); await real()
  assert.equal((w2.last(Op.BIND).body as Record<string, unknown>)['session_id'], 's-1', 'CP-CODE-FLOW-OVERFLOW③ — 새 소켓이 같은 session_id 로 BIND')
  await r.c.close()
})

test('CP-CODE-SESSION-REVOKED — LEAVE{2009} 는 새 세션으로 자동 재접속 — closed 0 · 미디어 닫힘 · reason 2009 · 새 BIND(session_id 0) · RESUME 0', async () => {
  const { r, ws, closes } = await upHolding()
  serverLeave(ws, 2009, 'SESSION_REVOKED'); await tick(5)
  assert.equal(r.closed.length, 0, 'CP-CODE-SESSION-REVOKED③ — closed 0(재접속 금지가 아니다)')
  assert.deepEqual([closes() > 0, r.c.session.reason?.code], [true, 2009], 'CP-CODE-SESSION-REVOKED④ — 미디어 닫힘 · session.reason={2009}')
  const w2 = (await nextWs(2))!
  w2.open(); await real()
  assert.deepEqual([requests(w2, Op.BIND), (w2.last(Op.BIND).body as Record<string, unknown>)['session_id']], [1, undefined], 'CP-CODE-SESSION-REVOKED② — 백오프 뒤 BIND 1 · session_id 0')
  w2.reply(Op.BIND, BIND_OK); await real()
  assert.equal(requests(w2, Op.RESUME), 0, 'CP-CODE-SESSION-REVOKED② — RESUME 0')
  await r.c.close()
})

test('CP-CODE-DUPLICATE-SESSION — 옛 소켓의 LEAVE{2010} 은 끝 — closed{retryable:false} · 재접속 0(무한 재접속 0)', async () => {
  const { r, ws } = await upHolding()
  const made = FakeWS.made.length
  serverLeave(ws, 2010, 'DUPLICATE_SESSION'); await tick(5)
  assert.deepEqual(r.closed, [{ code: 2010, name: 'DUPLICATE_SESSION', retryable: false }], 'CP-CODE-DUPLICATE-SESSION① — closed{retryable:false}')
  await tick(1500)
  assert.deepEqual([FakeWS.made.length - made, r.c.session.state], [0, 'disconnected'], 'CP-CODE-DUPLICATE-SESSION①② — 재접속 0(백오프 첫 칸들이 지나도 소켓 0)')
})

test('CP-CODE-SERVER-SHUTDOWN — LEAVE{5004} 는 같은 base 로 백오프 재접속 · 미디어 닫힘 · CONNECTING · RESUME 0', async () => {
  const { r, ws, closes } = await upHolding()
  const url = ws.url
  serverLeave(ws, 5004, 'SERVER_SHUTDOWN'); await tick(5)
  assert.deepEqual([closes() > 0, r.c.session.state], [true, 'connecting'], 'CP-CODE-SERVER-SHUTDOWN② — 미디어 닫힘 · CONNECTING')
  const w2 = (await nextWs(2))!
  assert.equal(w2.url, url, 'CP-CODE-SERVER-SHUTDOWN① — 백오프 재접속은 같은 {base}')
  w2.open(); await real()
  w2.reply(Op.BIND, BIND_OK); await real()
  assert.equal(requests(w2, Op.RESUME), 0, 'CP-CODE-SERVER-SHUTDOWN② — RESUME 0(새 세션)')
  await r.c.close()
})

test('CP-CODE-SESSION-NOT-FOUND② — RESUME 이 2008 이면 전면 재구축 — 미디어 닫음 · 든 방 다시 입장 · rebuilt 하나', async () => {
  const { r, ws, closes } = await upHolding()
  const joins0 = requests(ws, Op.ROOM_JOIN)
  assert.equal(joins0, 1, '전제 — 방 하나 입장')
  ws.close(); await tick(5)
  const w2 = (await nextWs(2))!
  w2.open(); await real()
  w2.reply(Op.BIND, BIND_OK); await real()
  assert.equal(requests(w2, Op.RESUME), 1, '전제 — 이어받으러 RESUME')
  w2.reply(Op.RESUME, { code: 2008, name: 'SESSION_NOT_FOUND', permanent: false }, false); await real()
  assert.ok(r.labels.includes('SES.C.RESUMING.resume_2008'), r.labels.join(' · '))
  for (let i = 0; i < 300 && requests(w2, Op.ROOM_JOIN) === 0; i++) await tick(10)   // 다시 입장은 몰림 분산(massJitterMs) 뒤
  assert.deepEqual([closes() > 0, r.rebuilt, requests(w2, Op.ROOM_JOIN)], [true, 1, 1], 'CP-CODE-SESSION-NOT-FOUND② — 전면 재구축: 미디어 닫음 · rebuilt 1 · 든 방(r1) ROOM_JOIN 다시 1')
  await r.c.close()
})

test('C-proc-RULE-SES-REBUILD②⑤ — 전면 재구축 방아쇠 셋(RESUME 2008 · 다른 session_id · 창 초과 뒤 새 세션)은 같은 결과: 미디어 전부 닫음 · 든 방 다시 입장 · rebuilt 1 · ACTIVE', async () => {
  for (const trig of ['resume_2008', 'bind_new', 'window'] as const) {
    const { r, ws, closes } = await upHolding()
    if (trig === 'window') r.core.ses = { ...r.core.ses, winMs: 1 }
    ws.close(); await tick(5)
    const w2 = (await nextWs(2))!
    w2.open(); await real()
    if (trig === 'resume_2008') {
      w2.reply(Op.BIND, BIND_OK); await real()
      w2.reply(Op.RESUME, { code: 2008, name: 'SESSION_NOT_FOUND', permanent: false }, false); await real()
    } else {
      w2.reply(Op.BIND, { ...BIND_OK, session_id: 's-new' }); await real()
    }
    for (let i = 0; i < 300 && requests(w2, Op.ROOM_JOIN) === 0; i++) await tick(10)
    const want = trig === 'resume_2008' ? 'SES.C.RESUMING.resume_2008' : trig === 'bind_new' ? 'SES.C.RESUMING.bind_new' : 'SES.C.RESUMING.open_late'
    assert.ok(r.labels.includes(want), `판정 불가 — ${trig} 방아쇠가 안 걸렸다: ${r.labels.join(' · ')}`)
    assert.deepEqual([closes() > 0, requests(w2, Op.ROOM_JOIN), r.rebuilt], [true, 1, 1], `C-proc-RULE-SES-REBUILD② — ${trig}: 미디어 닫음 · 든 방 ROOM_JOIN 다시 1 · rebuilt 1`)
    assert.equal(r.c.session.state, 'active', `C-proc-RULE-SES-REBUILD⑤ — ${trig}: 재구축 끝에 ACTIVE`)
    await r.c.close()
  }
})

test('C-sym-R-SES-LEAVE-SYMPTOMS-1 — 사유는 LEAVE 로만 판단 — WS Close code 는 보지 않는다(어긋나게 실어도 LEAVE 를 따른다 · LEAVE 없으면 사유 없음)', async () => {
  const closeWith = (ws: FakeWS, code: number): void => { ws.readyState = 3; (ws.onclose as unknown as ((e: { code: number; reason: string }) => void) | null)?.({ code, reason: 'X' }) }
  {
    const r = rig()
    const ws = await up(r)
    ws.deliver(encodeFrame('request', Op.LEAVE, 9, { code: 4008, name: 'HEARTBEAT_TIMEOUT' }))
    closeWith(ws, 4007)
    await tick(5)
    assert.deepEqual([r.closed.length, r.c.session.state, r.c.session.reason?.code], [0, 'connecting', 4008], 'C-sym-R-SES-LEAVE-SYMPTOMS-1 — LEAVE{4008} 와 Close 4007 이 어긋나면 LEAVE 를 따른다(다시 붙는다 · 끝내지 않는다 · reason 4008)')
    await r.c.close()
  }
  {
    const r = rig()
    const ws = await up(r)
    closeWith(ws, 4007)
    await tick(5)
    assert.deepEqual([r.closed.length, r.c.session.state], [0, 'connecting'], 'C-sym-R-SES-LEAVE-SYMPTOMS-1 — LEAVE 없이 Close 4007 만 오면 사유 없음(끝내지 않는다 — close code 로 판단 0)')
    await r.c.close()
  }
})

test('C-proc-RULE-SES-DISC-CONNECT① — connect() 하면 CONNECTING · 소켓 하나', async () => {
  const r = rig()
  const p = r.c.connect()
  for (let i = 0; i < 50 && FakeWS.made.length === 0; i++) await tick(2)
  await tick(20)
  assert.deepEqual([r.c.session.state, FakeWS.made.length], ['connecting', 1], 'C-proc-RULE-SES-DISC-CONNECT① — CONNECTING · 소켓 1(열리기 전 더 만들지 않는다)')
  lastWs().open(); await real(); lastWs().reply(Op.BIND, BIND_OK); await p
  await r.c.close()
})

test('CP-CODE-NOT-BOUND② — SDK 는 BIND 응답 전에 다른 op 을 보내지 않는다(2001 을 낼 길 0)', async () => {
  const r = rig()
  const p = r.c.connect()
  for (let i = 0; i < 50 && FakeWS.made.length === 0; i++) await tick(2)
  const ws = lastWs()
  r.c.join('r1').catch(() => undefined)
  ws.open(); await real()
  await tick(30)
  assert.deepEqual(ws.frames().filter((f) => f.kind === 'request').map((f) => f.op), [Op.BIND], 'CP-CODE-NOT-BOUND② — BIND 응답 전 송신은 BIND 하나(입장 요청은 기다린다)')
  ws.reply(Op.BIND, BIND_OK); await p; await real()
  assert.equal(requests(ws, Op.ROOM_JOIN), 1, '양성 대조 — BIND 응답 뒤 입장이 나간다')
  await r.c.close()
})

test('C-cond-RULE-DOC-COND-INDEX-15①②③ — 창 밖 재접속은 토큰 갈래 BIND(session_id 0) · 만료 토큰 2003 → tokenRequired 1 · 새 토큰이면 붙는다 · 안 주면 복구 0(판정 시간 800ms 안 — 영원히 0 은 아니다)', async () => {
  {
    const r = rig()
    const ws = await up(r, { ...BIND_OK, resume_window_ms: 40 })
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(120)
    const w2 = (await nextWs(2))!
    w2.open(); await real()
    assert.equal((w2.last(Op.BIND).body as Record<string, unknown>)['session_id'], undefined, 'C-cond-RULE-DOC-COND-INDEX-15① — 창을 넘긴 재접속 BIND 는 토큰 갈래(session_id 미탑재)')
    w2.reply(Op.BIND, FAIL(2003, 'TOKEN_EXPIRED'), false); await real()
    assert.equal(r.tokens.length, 1, 'C-cond-RULE-DOC-COND-INDEX-15② — 만료 토큰 2003 → tokenRequired 1')
    r.c.setToken('tok-2')
    const w3 = await bind({ ...BIND_OK, session_id: 's-2' })
    assert.deepEqual([(w3.last(Op.BIND).body as Record<string, unknown>)['token'], r.c.session.state], ['tok-2', 'active'], 'C-cond-RULE-DOC-COND-INDEX-15② — 새 토큰을 주면 붙는다')
    const binds = FakeWS.made.flatMap((w) => w.frames().filter((f) => f.op === Op.BIND && f.kind === 'request').map((f) => Object.keys(f.body as object)))
    assert.ok(binds.length >= 3, '판정 불가 — 첫 접속 · 창 밖 재접속 · 새 토큰 재접속 BIND 셋이 있어야 한다')
    assert.deepEqual(binds.flat().filter((k) => !['token', 'session_id', 'client_ver', 'pc_mode', 'source_tag'].includes(k)), [], 'C-cond-RULE-DOC-COND-INDEX-15④ — 재접속 자격은 token · session_id 둘뿐: BIND 본문에 장수명 재접속 자격 같은 제3의 칸 0')
    await r.c.close()
  }
  {
    // 방에 든 채 끊긴다 — 이어받을 것이 있어 RESUMING(창 초과 → 토큰 갈래 BIND) 길로 간다(방이 없으면 CONNECTING 길 — 위 블록 · ses 의 다른 시험)
    const r = rig()
    const ws = await up(r, { ...BIND_OK, resume_window_ms: 40 })
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(120)
    const w2 = (await nextWs(2))!
    w2.open(); await real()
    assert.equal((w2.last(Op.BIND).body as Record<string, unknown>)['session_id'], undefined, '창을 넘긴 재접속 — 토큰 갈래')
    w2.reply(Op.BIND, FAIL(2003, 'TOKEN_EXPIRED'), false); await real()
    const made = FakeWS.made.length
    await tick(800)
    // ③ 은 판정 시간(800ms) 안의 관측이다 — 「영원히 0」을 증명하지는 않는다(백오프 첫 칸들이 지나는 시간만 본다)
    assert.deepEqual([FakeWS.made.length - made, r.c.session.state, r.closed.length, r.tokens.length], [0, 'disconnected', 0, 1], 'C-cond-RULE-DOC-COND-INDEX-15③ — 앱이 토큰을 안 주면 복구 0: 800ms 동안 새 소켓 0 · DISCONNECTED 에 머문다 · closed 0(tokenRequired 하나로 기다린다)')
  }
})

// ══ 누락 시험 웹 SDK 1층 묶음 7 — 신호 op 의 SDK 쪽(RESUME · BIND 에코 · 끊긴 동안 요청) ══════════════════

test('CP-OP-RESUME①③④ — 같은 세션 BIND 응답 뒤 RESUME 하나 · body 비어 있음(rooms · publish 필드 0 · 0바이트) · BIND 응답 전 송신 0 · 이어받을 것 없으면 op 생략', async () => {
  {
    const r = rig()
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(5)
    for (let i = 0; i < 300 && (FakeWS.made.length < 2 || lastWs().readyState !== 0); i++) await tick(10)
    const ws2 = lastWs()
    ws2.open(); await real()
    assert.equal(requests(ws2, Op.RESUME), 0, 'CP-OP-RESUME③ — BIND 응답 전 RESUME 송신 0(직렬)')
    ws2.reply(Op.BIND, BIND_OK); await real()
    const i = ws2.sent.findIndex((b) => decodeFrame(b).op === Op.RESUME)
    const f = decodeFrame(ws2.sent[i]!)
    assert.deepEqual([requests(ws2, Op.RESUME), f.body, ws2.sent[i]!.length], [1, {}, 8], 'CP-OP-RESUME① — RESUME 하나 · body 비어 있음(rooms · publish 필드 0 — 프레임 머리 8바이트뿐)')
    await r.c.close()
  }
  {
    const r = rig()
    const ws = await up(r)
    await real()
    ws.close(); await tick(5)
    const ws2 = await bind(BIND_OK)
    await real()
    assert.deepEqual([r.c.session.state, requests(ws2, Op.RESUME)], ['active', 0], 'CP-OP-RESUME④ — 이어받을 것(방 · 발행)이 없으면 RESUME op 생략(프레임 0)')
    await r.c.close()
  }
})

test('C-sym-R-SES-BIND-SYMPTOMS-4 — pc_mode auto 로 붙으면 session.pcMode 는 요청이 아니라 BIND 응답 에코의 확정값을 따른다', async () => {
  for (const echo of ['1pc', '2pc'] as const) {
    const r = rig({ pcMode: 'auto' })
    const ws = await up(r, { ...BIND_OK, pc_mode: echo })
    const asked = (ws.last(Op.BIND).body as Record<string, unknown>)['pc_mode']
    assert.deepEqual([asked, r.c.session.pcMode], ['2pc', echo], `C-sym-R-SES-BIND-SYMPTOMS-4 — auto 요청은 2pc 로 묻는다(SDK:RULE-PLAT-PC-MODE) · 에코 ${echo} → session.pcMode ${echo}`)
    await r.c.close()
  }
})

// ══ 누락 시험 웹 SDK 1층 묶음 8 — 정책 손잡이(PL-SDK-*) · 세션 쪽 ══════════════════

test('PL-SDK-MASS-JITTER-MS — 기본 5,000 · 재구축 칸 첫 ROOM_JOIN 지연은 [0, 5000) 균등(0ms 몰림 0) · 가벼운 칸(BIND)은 지연 0', async () => {
  assert.equal(DEFAULTS.massJitterMs, 5000, 'PL-SDK-MASS-JITTER-MS — 기본값 5,000(정책:sdk.massJitterMs)')
  {
    const r = rig({ massJitterMs: 5000 })
    const core = r.core as unknown as { jitter: unknown; jitterRooms: Set<unknown>; rejoinAll(rooms: unknown[]): void }
    const draws: number[] = []
    for (let i = 0; i < 800; i++) {
      core.jitter = { armed: false, start: (ms: number) => { draws.push(ms) }, stop: () => undefined }
      core.jitterRooms.clear()
      core.rejoinAll([{ id: `r${i}`, st: { rejoin: true } }])
    }
    const bins = [0, 0, 0, 0]
    for (const d of draws) bins[Math.min(3, Math.floor(d / 1250))]! += 1
    const zeros = draws.filter((d) => d === 0).length
    assert.ok(draws.length === 800 && draws.every((d) => Number.isInteger(d) && d >= 0 && d < 5000), 'PL-SDK-MASS-JITTER-MS — 지연은 모두 [0, 5000) 정수')
    assert.ok(bins.every((n) => n > 140 && n < 260) && zeros <= 4, `PL-SDK-MASS-JITTER-MS — 네 구간 고르게(기대 200 · ${JSON.stringify(bins)}) · 0ms 몰림 0(${zeros})`)
    await r.c.close()
  }
  {
    const r = rig({ massJitterMs: 60_000 })
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    ws.close(); await tick(5)
    for (let i = 0; i < 300 && (FakeWS.made.length < 2 || lastWs().readyState !== 0); i++) await tick(10)
    const ws2 = lastWs()
    ws2.open(); await real()
    assert.equal(requests(ws2, Op.BIND), 1, 'PL-SDK-MASS-JITTER-MS — 가벼운 칸(BIND)은 분산 창(60s)과 무관하게 열리자마자')
    await r.c.close()
  }
})

test('PL-SDK-WAKE-DETECT-MS — 기본 2,000 · 문턱보다 덜 늦은 만료는 시한 초과로 센다 · 문턱을 넘긴 만료(동결 뒤 깨어남)는 시한 초과로 안 세고 다시 잰다', async () => {
  assert.equal(DEFAULTS.wakeDetectMs, 2000, 'PL-SDK-WAKE-DETECT-MS — 기본값 2,000(정책:sdk.wakeDetectMs)')
  const block = (ms: number): void => { const e = performance.now() + ms; while (performance.now() < e) { /* 이벤트 고리를 붙잡는다(동결 흉내) */ } }
  const fired = (late: number): Promise<{ lateMs: number; woke: boolean }> => new Promise((res) => { const t = new Timer(100); t.start(5, res); block(late) })
  const a = await fired(60)
  const b = await fired(300)
  assert.deepEqual([a.woke, b.woke], [false, true], `PL-SDK-WAKE-DETECT-MS — 문턱 100 에 늦음 ${Math.round(a.lateMs)}ms(1.2s 꼴) → 시한 초과로 셈 · ${Math.round(b.lateMs)}ms(30s 꼴) → 깨어남`)
  const r = rig()
  const labels: string[] = []
  r.c.diagnostics.on('transition', (t) => labels.push(`${t.label}|${t.cause}`))
  const expired: string[] = []
  const core = r.core as unknown as { expired(n: string, c: string): void; clock: { fire(n: string, w: boolean): void } }
  core.expired = (n, c) => { expired.push(`${n}|${c}`) }
  core.clock.fire('TBind', true)
  core.clock.fire('TBind', false)
  // 다시 잰 TBind(10s)가 시험 프로세스를 붙잡지 않게 멈춘다
  ;(core.clock as unknown as { timers: Map<string, Timer> }).timers.get('TBind')?.stop()
  assert.deepEqual([labels.filter((l) => l.startsWith('SDK.wake.TBind')).length, expired], [1, ['TBind|timer']], 'C-proc-RULE-LINK-RECOVERY-UNIT⑦ · PL-SDK-WAKE-DETECT-MS — 깨어난 만료는 시한 초과 0(다시 잼 · wake 기록 1) · 보통 만료만 시한 초과 1')
  await r.c.close()
})

test('C-proc-RULE-TRN-NOTIFY-ACK-STEPS①② — 모르는 통지 op 는 실패 응답 1(flags 10 · op · pid 그대로 · 1001 UNKNOWN_OP) · WARN 1 · 처리 0 · 소켓 · 세션 그대로', async () => {
  const r = rig()
  const ws = await up(r)
  const trace: string[] = []
  const warns: string[] = []
  r.c.diagnostics.on('transition', (t) => trace.push(t.label))
  r.c.diagnostics.on('log', (e) => { if (e.level === 'warn') warns.push(e.msg) })
  const sent0 = ws.sent.length
  ws.deliver(encodeFrame('request', 0x7f7f, 88, { x: 1 }))
  await real()
  const out = ws.sent.slice(sent0)
  const f = out.map(decodeFrame)
  const body = (f[0]?.body ?? {}) as { code?: number; name?: string; permanent?: boolean }
  assert.deepEqual([out.length, f[0]?.kind, f[0]?.op, f[0]?.pid, body.code, body.name, body.permanent], [1, 'fail', 0x7f7f, 88, 1001, 'UNKNOWN_OP', true], 'C-proc-RULE-TRN-NOTIFY-ACK-STEPS① — 모르는 op 의 통지에는 실패 응답 하나(op · pid 받은 그대로 · flags 10 · Failure 1001 UNKNOWN_OP)')
  assert.equal(warns.filter((m) => m.includes('0x7f7f')).length, 1, 'C-proc-RULE-TRN-NOTIFY-ACK-STEPS① — 버린 op 를 WARN 진단 줄 하나로 남긴다')
  assert.deepEqual([trace.length, ws.readyState, r.c.session.state], [0, 1, 'active'], 'C-proc-RULE-TRN-NOTIFY-ACK-STEPS② — 처리 0(전이 0 · 다른 송신 0) · 소켓 · 세션 그대로')
  await r.c.close()
})

test('C-proc-RULE-TRN-NOTIFY-ACK-STEPS① — 아는 op 의 통지는 body 가 형에 안 맞아도 ACK(flags 01 · 8바이트) — 실패로 답하는 것은 op 번호를 모를 때뿐', async () => {
  const r = rig()
  const ws = await up(r)
  const sent0 = ws.sent.length
  ws.deliver(encodeFrame('request', Op.TRACK_STATE, 89, { room_id: 7, nonsense: [1, 2] }))
  await real()
  const out = ws.sent.slice(sent0).filter((b) => decodeFrame(b).pid === 89)
  const f = out.map(decodeFrame)
  assert.deepEqual([out.length, f[0]?.kind, f[0]?.op, out[0]?.length], [1, 'ok', Op.TRACK_STATE, 8], 'C-proc-RULE-TRN-NOTIFY-ACK-STEPS① — 아는 op 는 body 를 못 읽어도 ACK 하나(ACK 은 처리 결과가 아니다)')
  assert.equal(ws.readyState, 1, '소켓 그대로')
  await r.c.close()
})

test('C-proc-RULE-SES-RES-BIND-RES①② — 재접속 BIND 가 2003 이면 tokenRequired 1 · 미디어 닫음 · 방은 내림(다시 들어갈 방으로 남김) · disconnected / 2002 면 미디어 · 방을 닫음(다시 들어갈 방 0) · 앱에 끊김 1', async () => {
  for (const [code, name] of [[2003, 'TOKEN_EXPIRED'], [2002, 'TOKEN_INVALID']] as const) {
    const r = rig()
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    let closed = 0
    const link = fakeLink()
    ;(link as unknown as { closeAll: () => void }).closeAll = () => { closed += 1 }
    putLink(r.core, 'sfu-x', link)
    const handle = r.c.rooms.get('r1')!
    const mark = r.sessions.length
    ws.close(); await tick(5)
    await bind(FAIL(code, name), false)
    const ended = r.sessions.slice(mark).filter((x) => x.state === 'disconnected').length
    if (code === 2003) {
      assert.deepEqual([r.tokens, closed > 0, r.c.session.state], [[{ cause: 'expired' }], true, 'disconnected'], 'C-proc-RULE-SES-RES-BIND-RES① — 2003 → tokenRequired{expired} 1 · 미디어 닫음 · disconnected')
      assert.deepEqual([r.c.rooms.has('r1'), handle.rebuilding, r.labels.at(-1)], [true, true, 'SES.C.RESUMING.bind_2003'], 'C-proc-RULE-SES-RES-BIND-RES① — 방은 내림만(다시 들어갈 방으로 남음 · 닫지 않음)')
    } else {
      assert.deepEqual([r.tokens.length, closed > 0, r.c.session.state, ended], [0, true, 'disconnected', 1], 'C-proc-RULE-SES-RES-BIND-RES② — 2002 → tokenRequired 0 · 미디어 닫음 · disconnected · 앱에 끊김 1')
      assert.deepEqual([r.c.rooms.size, r.labels.at(-1)], [0, 'SES.C.RESUMING.bind_2002'], 'C-proc-RULE-SES-RES-BIND-RES② — 방 닫음(다시 들어갈 방 0)')
    }
  }
})

test('CP-CODE-TOKEN-INVALID② — 위조 토큰 2002 는 재시도 0 — 소켓을 새로 만들지 않고 auth 로 닫는다', async () => {
  {
    const r = rig()
    const p = r.c.connect()
    p.catch(() => undefined)
    await bind(FAIL(2002, 'INVALID_TOKEN'), false)
    await assert.rejects(p, (e: unknown) => e instanceof OxLensError && e.category === 'auth' && e.code === 2002)
    const made = FakeWS.made.length
    await tick(30)
    assert.deepEqual([FakeWS.made.length, r.c.session.state], [made, 'disconnected'], 'CP-CODE-TOKEN-INVALID② — 2002 뒤 첫 백오프 칸(0ms)이 지나도 새 소켓 0 · disconnected')
  }
})

test('CP-CODE-PROTOCOL-ERROR③ — LEAVE{1008}: 클라 재접속 0 · 미디어 닫힘 · closed{retryable:false}', async () => {
  {
    const r = rig()
    const ws = await up(r)
    r.c.join('r1').catch(() => undefined); await real()
    let closed = 0
    const link = fakeLink()
    ;(link as unknown as { closeAll: () => void }).closeAll = () => { closed += 1 }
    putLink(r.core, 'sfu-x', link)
    const made = FakeWS.made.length
    serverLeave(ws, 1008, 'PROTOCOL_ERROR')
    await tick(5)
    await tick(20)
    assert.deepEqual([closed > 0, FakeWS.made.length, r.c.session.state, r.closed], [true, made, 'disconnected', [{ code: 1008, name: 'PROTOCOL_ERROR', retryable: false }]], 'CP-CODE-PROTOCOL-ERROR③ — 미디어 닫힘 · 재접속 0(새 소켓 0 · disconnected) · closed{retryable:false}')
  }
})
