// author: kodeholic (powered by Claude)
// SDK:IMPL-SES-API · 연:DEV-SES-TOKEN-PROVIDER · 연:DEV-SES-GIVE-UP-CLOSES · 연:DEV-SES-CONNECT-NOW · 연:DEV-SES-NET-CHANGE-PROBE · 연:DEV-ROOM-LEAVE-OFFLINE — WS 재접속과 포기 1층(context 202612/20261225b).
// 진짜 클라이언트 위 가짜 WebSocket(test/_ws) · 가짜 장치와 발행 연결(test/_pub).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { SA, BIND_OK, FAIL, up, enter, joinBody, joinFrame, linkOf, drain, httpMock, getRoom, type Rig } from './_rig.js'
import { pubUp, mic, halfMic, settlePublish, answerLast, pubReqs, nav, ft, type X } from './_pub.js'
import { injectLink } from './_inject.js'
import { Op } from '../src/internal/wire/ws.js'
import { createClient, OxLensError, type OxLensClient, type ClientOptions } from '../src/index.js'
import * as SES from '../src/domain/gen/session_client.js'
import * as SB from '../src/domain/gen/session_binding.js'
import * as LINK from '../src/domain/gen/link_client.js'

const flush = async (n = 12): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)) }
const last = (): FakeWS => FakeWS.made.at(-1)!
const binds = (ws: FakeWS): Record<string, unknown> => ws.last(Op.BIND).body as Record<string, unknown>
const RESUMED = { snapshot: {}, publications: [], mline_tables: [] }

/** 위 결합 ENTRY 의 그 입구가 불린 수 */
function spyOn(k: string): { n(): number; args: unknown[][]; restore(): void } {
  const E = SB.ENTRY as unknown as Record<string, (...a: unknown[]) => unknown>
  const saved = E[k]!
  const args: unknown[][] = []
  E[k] = (...a: unknown[]) => { args.push(a.slice(1)); return saved(...a) }
  return { n: () => args.length, args, restore: () => { E[k] = saved } }
}

/** 새 소켓(백오프 칸 뒤에 열린다)을 기다린다 */
async function next(prev: FakeWS): Promise<FakeWS> {
  for (let i = 0; i < 400 && (last() === prev || last().readyState !== 0); i++) await tick(10)
  assert.notEqual(last(), prev, 'stand check — 다시 붙는 소켓이 섰다')
  return last()
}

/** 같은 세션으로 다시 붙는다 — BIND · RESUME */
async function resume(r: Rig, body: unknown = RESUMED): Promise<FakeWS> {
  const ws = await next(r.ws)
  ws.open(); await tick()
  ws.reply(Op.BIND, BIND_OK); await tick(); await tick()
  ws.reply(Op.RESUME, body); await tick(); await tick()
  r.ws = ws
  return ws
}

/** 가짜 시계 위의 클라이언트 — 토큰 함수의 답을 시험이 정한다 */
interface T { c: OxLensClient; asks: number; give: () => Promise<string | null>; closed: { name: string; retryable: boolean }[] }
function timed(o: Partial<ClientOptions> = {}): T {
  FakeWS.made.length = 0
  const t: T = { c: undefined as unknown as OxLensClient, asks: 0, give: async () => 'tok', closed: [] }
  t.c = createClient({ base: 'https://hub.example', tokenProvider: () => { t.asks++; return t.give() }, pcMode: '2pc', massJitterMs: 0, ...o })
  t.c.on('closed', (x) => t.closed.push(x))
  return t
}
async function timedUp(t: T): Promise<FakeWS> {
  const p = t.c.connect()
  await flush(); last().open(); await flush()
  last().reply(Op.BIND, { ...BIND_OK, heartbeat_interval: 600_000 }); await flush()
  await p
  return last()
}
const wait = async (ms: number): Promise<void> => { mock.timers.tick(ms); await flush() }

// ══ 토큰 함수 ═══════════════════════════════════════════════════════════════════════════

test('SD-ENTRY-SES-TOKEN-RES · CP-TIMER-T-TOKEN①② — 토큰이면 소켓을 연다 · 던짐 · 빈 값 · 10초 무응답은 횟수를 쓰고 다시 부른다 · 늦은 답은 쓰지 않는다 · null 이면 곧바로 끝', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const spy = spyOn('tokenRes')
  try {
    const t = timed()
    const answers: (() => Promise<string | null>)[] = [async () => { throw new Error('백엔드가 안 닿는다') }, async () => '']
    let late!: (v: string) => void
    answers.push(() => new Promise((ok) => { late = ok }))
    answers.push(async () => 'tok-good')
    t.give = () => answers.shift()!()
    const p = t.c.connect()
    p.catch(() => undefined)
    await flush()
    assert.deepEqual([t.asks, spy.n(), FakeWS.made.length, t.c.core.ses.tries], [1, 1, 0, 0], 'SD-ENTRY-SES-TOKEN-RES — 던짐: 입구 하나 · 소켓 0')
    await wait(0)
    assert.deepEqual([t.asks, t.c.core.ses.tries], [2, 1], 'SD-ENTRY-SES-TOKEN-RES — 첫 칸(0ms) 뒤 다시 부른다 · 횟수 1')
    await wait(300)
    assert.deepEqual([t.asks, t.c.core.ses.tries, FakeWS.made.length], [3, 2, 0], 'SD-ENTRY-SES-TOKEN-RES — 빈 값도 실패다 · 다음 칸 뒤 다시')
    await wait(SES.TIMER_MS.TToken! - 1)
    assert.deepEqual([t.asks, t.c.core.ses.wait], [3, 'TOKEN'], 'CP-TIMER-T-TOKEN① — 시한 직전에는 그대로 기다린다')
    await wait(1)
    assert.equal(t.c.core.ses.wait, 'NONE', 'CP-TIMER-T-TOKEN① — 10초 무응답은 실패와 같다')
    late('tok-late'); await flush()
    assert.deepEqual([FakeWS.made.length, t.c.core.token], [0, ''], 'CP-TIMER-T-TOKEN② — 만료 뒤에 온 늦은 답으로는 붙지 않는다')
    await wait(2200)   // 1200 + 지터
    assert.deepEqual([t.asks, t.c.core.ses.tries, FakeWS.made.length], [4, 3, 1], 'CP-TIMER-T-TOKEN① — 백오프를 지나 다시 부른다 · 토큰이 오면 소켓 하나')
    last().open(); await flush()
    assert.equal(binds(last())['token'], 'tok-good')
    last().reply(Op.BIND, BIND_OK); await flush()
    await p
    await t.c.close()
  } finally { spy.restore(); mock.timers.reset() }
})

test('SD-EFFECT-SES-TOKEN-FETCH①② · CP-CODE-TOKEN-EXPIRED③ — HTTP 둘이 함께 401 이면 함수는 하나 · 둘 다 새 토큰으로 한 번 다시 · 앱 이벤트 0 · 못 구하면 그 요청만 auth(세션 그대로) · 4004 로는 안 부른다', async () => {
  let asks = 0
  let give: () => Promise<string | null> = async () => 'tok'
  let good = ''
  const http = httpMock((_u, h) => (h['Authorization'] === `Bearer ${good}` ? { status: 200, body: { rooms: [] } } : { status: 401, body: FAIL(2003, 'TOKEN_EXPIRED') }))
  try {
    const r = await up({ tokenProvider: () => { asks++; return give() } })
    const seen: string[] = []
    r.c.on('closed', () => seen.push('closed'))
    r.c.on('session', () => seen.push('session'))
    asks = 0; good = 'tok-2'; give = async () => { await tick(10); return 'tok-2' }
    const both = await Promise.all([r.c.listRooms(), r.c.listRooms()])
    assert.deepEqual([both, asks, http.calls.length], [[[], []], 1, 4], 'SD-EFFECT-SES-TOKEN-FETCH② · CP-CODE-TOKEN-EXPIRED③ — 함수 하나 · 요청마다 한 번 다시')
    asks = 0; good = 'tok-3'; give = async () => null
    const e = await r.c.listRooms().catch((x: unknown) => x)
    assert.ok(e instanceof OxLensError && e.category === 'auth' && e.name === 'TOKEN_REFUSED', '못 구하면 그 요청만 auth 로 실패')
    assert.deepEqual([asks, r.c.session.state, seen], [1, 'active', []], 'SD-EFFECT-SES-TOKEN-FETCH① — 함수 하나 · 앱 이벤트 0 · 세션 그대로')
    asks = 0
    const j = r.c.join('r1').catch((x: unknown) => x)
    await tick()
    r.ws.answer(joinFrame(r.ws, 'r1'), FAIL(4004, 'LISTEN_LIMIT'), false)
    assert.equal(((await j) as OxLensError).code, 4004)
    assert.equal(asks, 0, '4004 로는 함수를 부르지 않는다')
    await r.c.close()
  } finally { http.restore() }
})

test('SD-API-CLIENT-LIST-ROOMS② · SDK:IMPL-SES-API — 접속 전 HTTP 에 토큰이 없으면 보내기 전에 구한다 · 토큰 없이 나간 요청 0 · 막 받은 토큰이 401 이면 다시 부르지 않는다 · 못 구하면 요청 0', async () => {
  let give: string | null = 'tok-1'
  let asks = 0
  const http = httpMock((_u, h) => (h['Authorization'] === 'Bearer tok-1' ? { status: 200, body: { rooms: [] } } : { status: 401, body: FAIL(2003, 'TOKEN_EXPIRED') }))
  const make = (): OxLensClient => createClient({ base: 'https://hub.example', tokenProvider: async () => { asks++; return give }, pcMode: '2pc' })
  try {
    const c = make()
    await Promise.all([c.listRooms(), c.listRooms()])
    assert.deepEqual([asks, http.calls.map((x) => x.headers['Authorization'])], [1, ['Bearer tok-1', 'Bearer tok-1']], 'SD-API-CLIENT-LIST-ROOMS② — 보내기 전에 함수 하나를 함께 기다린다 · 토큰 없이 나간 요청 0')
    asks = 0; http.calls.length = 0; give = 'bad'
    const e = await make().listRooms().catch((x: unknown) => x)
    assert.deepEqual([(e as OxLensError).category, asks, http.calls.length], ['auth', 1, 1])
    asks = 0; http.calls.length = 0; give = null
    const n = await make().listRooms().catch((x: unknown) => x)
    assert.deepEqual([(n as OxLensError).name, asks, http.calls.length], ['TOKEN_REFUSED', 1, 0], 'SD-API-CLIENT-LIST-ROOMS② — 못 구하면 요청 0')
  } finally { http.restore() }
})

test('SDK:IMPL-SES-API closed — 토큰 함수가 null 이면 TOKEN_REFUSED · retryable false 로 곧바로 · 끝내 못 구하면 TOKEN_FAILED · retryable true', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    for (const [name, give, retryable, asks] of [
      ['TOKEN_REFUSED', async () => null, false, 1],
      ['TOKEN_FAILED', async () => { throw new Error('백엔드가 안 닿는다') }, true, SES.LADDER.waits.length],
      ['TOKEN_FAILED', async () => 'old', true, SES.LADDER.waits.length],
    ] as [string, () => Promise<string | null>, boolean, number][]) {
      const t = timed()
      let ws = await timedUp(t)
      t.asks = 0; t.give = give
      ws.close(); await flush()
      for (let i = 0; i < 4000 && !t.closed.length; i++) {
        if (last() !== ws && last().readyState === 0) { ws = last(); ws.open(); await flush(); ws.reply(Op.BIND, FAIL(2003, 'TOKEN_EXPIRED'), false); await flush() }
        await wait(100)
      }
      assert.deepEqual(t.closed, [{ code: 0, name, retryable }], `${name}(${t.asks})`)
      assert.ok(retryable ? t.asks > 1 && t.asks <= asks : t.asks === asks, `함수를 부른 수 ${t.asks}`)
    }
  } finally { mock.timers.reset() }
})

// ══ 다시 붙기 ═══════════════════════════════════════════════════════════════════════════

test('SD-ENTRY-SES-CONNECT①②③④ — 복구 중 connect() 는 남은 대기를 건너뛰고 새 소켓 하나(횟수 그대로) · 시도 중이면 새 소켓 0 · 어느 길로 붙든 그 호출이 끝난다', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const spy = spyOn('connect')
  try {
    const t = timed()
    const ws = await timedUp(t)
    assert.equal(spy.n(), 1, 'SD-ENTRY-SES-CONNECT① — connect() 하나에 입구 하나')
    ws.close(); await flush(); await wait(0)
    last().close(); await flush(); await wait(300)
    last().close(); await flush()
    const before = [FakeWS.made.length, t.c.core.ses.tries]
    let done = 0
    const p1 = t.c.connect().then(() => { done++ })
    await flush()
    assert.deepEqual([FakeWS.made.length - before[0]!, t.c.core.ses.tries, spy.n()], [1, before[1], 2], 'SD-ENTRY-SES-CONNECT② — 남은 대기(1200ms)를 건너뛰고 새 소켓 하나 · 횟수는 그대로')
    const p2 = t.c.connect().then(() => { done++ })
    await flush(); await wait(2000)
    assert.deepEqual([FakeWS.made.length - before[0]!, done], [1, 0], 'SD-ENTRY-SES-CONNECT③ — 시도 중이면 새 소켓 0 · 멈춘 백오프 시계가 소켓을 또 열지 않는다')
    last().open(); await flush()
    last().reply(Op.BIND, BIND_OK); await flush()
    assert.equal(done, 0, '이어받기 응답 전')
    last().reply(Op.RESUME, RESUMED); await flush()
    await Promise.all([p1, p2])
    assert.deepEqual([done, t.c.session.state], [2, 'active'], 'SD-ENTRY-SES-CONNECT④ — 이어받아 붙은 길로도 resolve')
    last().close(); await flush(); await wait(0)
    const p3 = t.c.connect().then(() => 'resolved', (e: unknown) => e)
    for (let i = 0; i < 40 && t.c.session.state !== 'disconnected'; i++) { if (last().readyState === 0) last().close(); await flush(); await wait(8001) }
    const e = await p3
    assert.ok(e instanceof OxLensError && e.category === 'closed', 'SD-ENTRY-SES-CONNECT④ — 포기하면 reject')
  } finally { spy.restore(); mock.timers.reset() }
})

test('연:DEV-SES-ATTEMPT-BOUND · C-proc-RULE-SES-CONN-TBIND — 열리지 않는 소켓은 여는 때부터 10초에 닫고 다시 시도한다', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const t = timed()
    const ws = await timedUp(t)
    ws.close(); await flush(); await wait(0)
    const stuck = last()
    assert.notEqual(stuck, ws)
    await wait(SES.TIMER_MS.TBind! - 1)
    assert.equal(stuck.readyState, 0, '시한 직전')
    await wait(1)
    assert.equal(stuck.readyState, 3, '여는 중인 소켓도 10초에 닫는다')
    await wait(300)
    assert.notEqual(last(), stuck, '다음 칸에 새 소켓')
    await t.c.close()
  } finally { mock.timers.reset() }
})

for (const [code, name] of [[2009, 'SESSION_REVOKED'], [5004, 'SERVER_SHUTDOWN']] as const) {
  test(`연:DEV-SES-FRESH-REJOIN — 서버가 ${code} 로 두 번 이어 끊어도 방을 잊지 않는다 · 붙으면 그 방에 다시 들어간다`, async () => {
    const r = await up()
    const h = await enter(r, 'r1')
    const cut = async (ws: FakeWS): Promise<void> => { ws.notify(Op.LEAVE, { code, name, permanent: false }); ws.close(); await tick(5) }
    await cut(r.ws)
    const ws2 = await next(r.ws)
    ws2.open(); await tick()
    await cut(ws2)
    assert.deepEqual([r.c.rooms.get('r1') === h, h.rebuilding, r.c.session.state], [true, true, 'connecting'], '두 번째 끊김에도 방이 남아 있다')
    const ws3 = await next(ws2)
    ws3.open(); await tick()
    ws3.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(5)
    assert.equal(ws3.requests(Op.ROOM_JOIN).length, 1, '새 세션에 다시 들어간다')
    await r.c.close()
  })
}

test('연:DEV-SES-FRESH-REJOIN · 연:RULE-SES-REBUILD-JITTER — 다시 들어가기를 늦춰 둔 동안 또 끊기면 그 시계는 버린다 · 새 세션이 새로 뽑아 들어간다', async () => {
  const rnd = mock.method(Math, 'random', () => 0.99)
  try {
    const r = await up({ massJitterMs: 60 })
    const h = await enter(r, 'r1')
    const cut = async (ws: FakeWS): Promise<void> => { ws.notify(Op.LEAVE, { code: 2009, name: 'SESSION_REVOKED', permanent: false }); ws.close(); await tick(5) }
    await cut(r.ws)
    const ws2 = await next(r.ws)
    ws2.open(); await tick()
    ws2.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(5)
    assert.deepEqual([r.c.session.state, ws2.requests(Op.ROOM_JOIN).length], ['active', 0], 'stand check — 새 세션이 섰고 다시 들어가기는 아직 늦춰져 있다')
    await cut(ws2)
    const ws3 = await next(ws2)
    await tick(120)
    assert.equal(h.state, 'joining', '연결 전에는 들어가기를 시작하지 않고 표시만 남는다')
    ws3.open(); await tick()
    ws3.reply(Op.BIND, { ...BIND_OK, session_id: 's-3' }); await tick(5)
    assert.equal(ws3.requests(Op.ROOM_JOIN).length, 0, '새 재구축이 새로 뽑은 만큼 늦춘다')
    await tick(120)
    assert.equal(ws3.requests(Op.ROOM_JOIN).length, 1, '그 뒤 다시 들어간다')
    await r.c.close()
  } finally { rnd.mock.restore() }
})

test('연:DEV-SES-NET-CHANGE-PROBE — 망 바뀜 신호는 방이 없어도 WS 를 바로 점검한다 · 답이 없으면 닫고 다시 붙는다 · 재접속 중의 신호는 대기를 줄이지 않는다', async () => {
  const g = globalThis as unknown as { window?: unknown }
  const prev = g.window
  const win = new EventTarget()
  g.window = win
  const auto = FakeWS.auto.get(Op.HEARTBEAT)
  FakeWS.auto.delete(Op.HEARTBEAT)
  try {
    const r = await up({ wsProbeTimeoutMs: 30 })
    win.dispatchEvent(new Event('online')); await tick()
    assert.deepEqual([r.c.rooms.size, r.ws.requests(Op.HEARTBEAT).length], [0, 1], '방이 없어도 점검 하나')
    for (let i = 0; i < 100 && r.ws.readyState === 1; i++) await tick(5)
    assert.equal(r.ws.readyState, 3, '답이 없으면 소켓을 닫는다')
    const ws2 = await next(r.ws)
    ws2.close(); await tick(5)
    const made = FakeWS.made.length
    win.dispatchEvent(new Event('online')); await tick(50)
    assert.equal(FakeWS.made.length, made, '재접속 중의 신호로 새 소켓 0(대기 300ms 안)')
    await r.c.close()
  } finally { g.window = prev; if (auto !== undefined) FakeWS.auto.set(Op.HEARTBEAT, auto) }
})

// ══ 포기 — close() 와 같게 놓는다 ════════════════════════════════════════════════════════

/** 다시 붙는 소켓마다 곧바로 끊어 횟수를 다 쓴다 */
async function burnOut(c: OxLensClient): Promise<void> {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    last().close(); await flush()
    for (let i = 0; i < 40 && c.session.state !== 'disconnected'; i++) { await wait(8001); if (last().readyState === 0) last().close(); await flush() }
    assert.equal(c.session.state, 'disconnected', 'stand check — 포기했다')
  } finally { mock.timers.reset() }
}

for (const how of ['give up', 'close()'] as const) {
  test(`연:DEV-SES-GIVE-UP-CLOSES · C-proc-SES.C.RESUMING.Backoff_exhaust②③④⑤ — ${how}: SDK 가 연 마이크 · 카메라를 놓는다 · 앱이 넣은 트랙은 멈추지 않는다 · 방 0 · 망 신호에 새 소켓 0 · 다시 connect() 는 처음 접속이다`, async () => {
    const g = globalThis as unknown as { window?: unknown }
    const prev = g.window
    const win = new EventTarget()
    g.window = win
    try {
      const x = await pubUp()
      await mic(x)
      const cam = x.r.c.media.enableCamera()
      await settlePublish(x, 't-cam'); await cam
      const mine = ft('video', 'canvas')
      const ext = x.r.c.media.publish(mine, { source: 'camera' })
      await settlePublish(x, 't-ext'); await ext
      const [m, v] = [nav.gum.find((q) => q.kind === 'audio')!.track, nav.gum.find((q) => q.kind === 'video')!.track]
      assert.deepEqual([m.readyState, v.readyState, mine.readyState], ['live', 'live', 'live'], 'stand check')
      const closed: { retryable: boolean; mic: string; rooms: number }[] = []
      x.r.c.on('closed', (e) => closed.push({ retryable: e.retryable, mic: m.readyState, rooms: x.r.c.rooms.size }))
      if (how === 'close()') await x.r.c.close()
      else await burnOut(x.r.c)
      assert.deepEqual([m.readyState, v.readyState, mine.readyState], ['ended', 'ended', 'live'], 'C-proc-SES.C.RESUMING.Backoff_exhaust④ — SDK 가 연 장치만 놓는다')
      assert.deepEqual([x.r.c.rooms.size, x.r.core.links.size, x.r.c.media.tracks.length, x.r.c.health], [0, 0, 0, 'offline'], 'C-proc-SES.C.RESUMING.Backoff_exhaust①③ — 방 · 미디어 연결 · 발행 0')
      assert.deepEqual(closed, how === 'close()' ? [] : [{ retryable: true, mic: 'ended', rooms: 0 }], 'C-proc-SES.C.RESUMING.Backoff_exhaust② — closed 하나 · 앱이 받았을 때는 다 놓여 있다')
      const made = FakeWS.made.length
      win.dispatchEvent(new Event('online')); await tick(30)
      assert.equal(FakeWS.made.length, made, 'C-proc-SES.C.RESUMING.Backoff_exhaust⑤ — 그 뒤 망 신호에 새 소켓 0')
      const p = x.r.c.connect()
      await tick(); last().open(); await tick()
      assert.equal(binds(last())['session_id'], undefined, '포기 뒤 접속은 처음 접속과 같다')
      last().reply(Op.BIND, { ...BIND_OK, session_id: 's-9' }); await p
    } finally { g.window = prev }
  })
}

test('연:DEV-SES-GIVE-UP-CLOSES — 장치를 여는 중에 끝나면 열리는 대로 놓는다 · 다시 접속하면 앞 마이크도 다시 연다', async () => {
  const x = await pubUp({ micFirst: true })
  const md = (navigator as unknown as { mediaDevices: { getUserMedia(c: unknown): Promise<unknown> } }).mediaDevices
  const orig = md.getUserMedia
  let open!: () => void
  const gate = new Promise<void>((ok) => { open = ok })
  md.getUserMedia = async (c) => { await gate; return orig(c) }
  try {
    const n = nav.gum.length
    const p = x.r.c.media.enableCamera().catch((e: unknown) => e)
    await tick()
    await x.r.c.close()
    open()
    const e = await p
    assert.ok(e instanceof OxLensError && e.category === 'closed', `closed 로 reject: ${String(e)}`)
    assert.deepEqual(nav.gum.slice(n).map((q) => q.track.readyState), ['ended'], '열린 카메라를 곧바로 놓는다')
    const c = x.r.c.connect()
    await tick(); last().open(); await tick()
    last().reply(Op.BIND, { ...BIND_OK, session_id: 's-9' }); await c
    const k = nav.gum.length
    const j = x.r.c.join('r1').catch(() => undefined)
    await tick(5)
    assert.equal(nav.gum.length, k + 1, '다시 접속한 뒤의 입장은 앞 마이크를 연다')
    await x.r.c.close(); await j
    assert.equal(nav.gum.at(-1)!.track.readyState, 'ended')
  } finally { md.getUserMedia = orig }
})

test('연:DEV-SES-GIVE-UP-CLOSES — replaceSource 로 앱 트랙을 넣은 마이크: 포기하면 SDK 가 보관하던 장치는 놓고 앱 트랙은 그대로', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const device = nav.gum[0]!.track
  const mine = ft('audio', 'blur')
  await t.replaceSource(mine)
  assert.equal(device.readyState, 'live', 'stand check — 자기 장치를 살려 둔다')
  await burnOut(x.r.c)
  assert.deepEqual([device.readyState, mine.readyState], ['ended', 'live'])
})

// ══ 복구 중 앱 지시 ═════════════════════════════════════════════════════════════════════

test('연:DEV-ROOM-LEAVE-OFFLINE · 연:ROOM.C.NONE.resume_orphan — 끊긴 중의 leave() 는 그 자리에서 끝난다 · 붙은 뒤 서버에 알린다 · 다시 들어가지 않는다', async () => {
  const r = await up()
  const h = await enter(r, 'r1')
  r.ws.close(); await tick(5)
  const done = await Promise.race([h.leave().then(() => 'left'), tick(20).then(() => 'pending')])
  assert.deepEqual([done, h.state, r.c.rooms.size], ['left', 'closed', 0], '붙기를 기다리지 않고 끝난다')
  const ws = await resume(r, { ...RESUMED, snapshot: { r1: getRoom('r1', 3) } })
  assert.deepEqual([ws.requests(Op.ROOM_LEAVE).length, ws.requests(Op.ROOM_JOIN).length, r.c.rooms.size], [1, 0, 0], '받아 둔 ROOM_LEAVE 하나 · 다시 입장 0')
  for (let n = 0; n < ws.requests(Op.ROOM_LEAVE).length; n++) { ws.reply(Op.ROOM_LEAVE, {}); await tick(5) }
  // 받아 둔 요청이 없는 방 — 스냅샷에만 남았다
  ws.close(); await tick(5)
  const again = await resume(r, { ...RESUMED, snapshot: { r9: getRoom('r9', 1) } })
  assert.deepEqual([again.requests(Op.ROOM_LEAVE).map((f) => (f.body as { room_id: string }).room_id), r.c.rooms.size], [['r9'], 0], '연:ROOM.C.NONE.resume_orphan — 이쪽에 없는 방에 ROOM_LEAVE 하나')
  await r.c.close()
})

/** 소속을 받은 차례대로 바꾸는 서버 — 방에 없거나 다른 입장이면 3002(연:RULE-ROOM-JOIN-ID) */
interface Seat { inside: Map<string, string>; log: string[]; n: number; done: Set<unknown> }
function seatServe(r: Rig, ws: FakeWS, s: Seat, only = Infinity): number {
  let k = 0
  for (const f of ws.frames()) {
    if (f.kind !== 'request' || (f.op !== Op.ROOM_JOIN && f.op !== Op.ROOM_LEAVE) || s.done.has(`${FakeWS.made.indexOf(ws)}/${f.pid}`)) continue
    if (k++ >= only) break
    s.done.add(`${FakeWS.made.indexOf(ws)}/${f.pid}`)
    const { room_id: id, join_id: jid } = f.body as { room_id: string; join_id?: string }
    if (f.op === Op.ROOM_LEAVE) {
      const ok = s.inside.has(id) && (jid === undefined || jid === s.inside.get(id))
      s.log.push(ok ? 'leave' : 'leave:3002')
      if (ok) s.inside.delete(id)
      ws.answer(f, ok ? { room_id: id, affiliation: { sub_rooms: [...s.inside.keys()], pub_room: null } } : FAIL(3002, 'NOT_IN_ROOM'), ok)
    } else {
      if (!s.inside.has(id)) s.inside.set(id, `j${++s.n}`)
      s.log.push('join')
      linkOf(r, SA)
      ws.answer(f, joinBody(r, id, { jid: s.inside.get(id)! }))
    }
  }
  return k
}
const seated = async (r: Rig, s: Seat): Promise<void> => { for (let i = 0; i < 12; i++) { seatServe(r, r.ws, s); await tick(2); await drain(r) } }
const seatSnap = (s: Seat): unknown => ({ ...RESUMED, snapshot: Object.fromEntries([...s.inside.keys()].map((id) => [id, getRoom(id, 3)])) })

for (const how of ['same', 'cutAgain', 'lost', 'expired', 'fresh'] as const) {
  test(`연:DEV-ROOM-LEAVE-OFFLINE — 끊긴 중에 나가고 곧바로 다시 들어가면 퇴장이 모두 입장보다 먼저 닿는다 · 끝에는 방 안이다 (${how})`, async () => {
    const r = await up()
    const s: Seat = { inside: new Map([['r1', 'j-r1']]), log: [], n: 0, done: new Set() }
    const h = await enter(r, 'r1')
    r.ws.close(); await tick(5)
    await h.leave()
    const p = r.c.join('r1')
    if (how === 'fresh') {
      const ws = await next(r.ws)
      ws.open(); await tick()
      ws.reply(Op.BIND, { ...BIND_OK, session_id: 's-2' }); await tick(5)
      s.inside.clear()
      r.ws = ws
    } else await resume(r, seatSnap(s))
    if (how === 'cutAgain' || how === 'lost' || how === 'expired') {
      await tick(5)
      if (how === 'lost') { s.inside.delete('r1'); s.log.push('leave') } // 서버는 받았는데 응답이 안 왔다
      r.ws.close(); await tick(5)
      if (how === 'expired') { const sig = r.core.sig as unknown as { held: { sentAt: number }[]; checkTimeouts(): void }; assert.equal(sig.held.length, 1, 'stand check — 보낸 퇴장 하나를 들고 있다'); sig.held[0]!.sentAt -= 1e6; sig.checkTimeouts() }
      await resume(r, seatSnap(s))
    }
    await seated(r, s)
    const again = await p
    const at = s.log.lastIndexOf('join')
    assert.deepEqual([s.log.filter((x) => x === 'join').length, s.log.slice(at + 1), [...s.inside.keys()], again.state, again === h], [1, [], ['r1'], 'joined', false])
    await r.c.close()
  })
}

test('SDK:IMPL-ROOM-API — 끊긴 중의 join() 은 붙은 뒤 들어간다 · 그 사이 포기하면 closed 로 reject', async () => {
  const r = await up()
  r.ws.close(); await tick(5)
  let got: unknown = null
  const p = r.c.join('r2').then((h) => { got = h })
  await tick(20)
  assert.deepEqual([got, FakeWS.made.flatMap((w) => w.requests(Op.ROOM_JOIN)).length], [null, 0], '받아 둔다')
  const ws = await resume(r)
  linkOf(r, SA)
  ws.answer(joinFrame(ws, 'r2'), joinBody(r, 'r2')); await tick(); await drain(r)
  await p
  assert.equal(r.c.rooms.get('r2'), got)
  ws.close(); await tick(5)
  const e = r.c.join('r3').catch((x: unknown) => x)
  await r.c.close()
  assert.ok((await e as OxLensError).category === 'closed')
})

/** 발언권 채널이 산 연결 */
function dcUp(x: X): number[] {
  const sent: number[] = []
  const link = linkOf(x.r, SA)
  Object.assign(link.peer as object, { dcOpen: true, sendDc: () => { sent.push(1); return true } })
  injectLink(link, { ls: 'OK', everUp: true, dc: true, assoc: true })
  link.stood = true
  return sent
}

test('SD-API-PTT-PRESS⑥⑦ — WS 만 끊긴 중: 발언 방도 마이크도 그대로면 누름이 나간다 · 발언 방을 바꿔야 하면 그 자리에서 거절(STATE_RECOVERING) · 붙은 뒤 저절로 나가지 않는다', async () => {
  const x = await pubUp()
  await halfMic(x)
  const h2 = await enter(x.r, 'r2', { pub: 'r1' })
  const sent = dcUp(x)
  x.r.ws.close(); await tick(5)
  assert.deepEqual([x.room.ptt.state.canRequest, h2.ptt.state.canRequest], [true, false], '버튼도 같은 판단을 보인다')
  await h2.ptt.press(); await tick(20)
  assert.deepEqual([h2.ptt.state.arming, h2.ptt.state.lastEnd, h2.ptt.state.lastError?.name, sent.length], [false, 'arm_failed', 'STATE_RECOVERING', 0], 'SD-API-PTT-PRESS⑥ — 소속 변경은 WS 로 간다 — 거절')
  await x.room.ptt.press(); await tick(20)
  assert.ok(sent.length >= 1, 'SD-API-PTT-PRESS⑦ — 바꿀 것이 없으면 REQUEST 가 DC 로 나간다')
  await x.room.ptt.release()
  const n = x.r.ws.requests(Op.AFFILIATION).length
  const ws = await resume(x.r, { ...RESUMED, snapshot: { r1: getRoom('r1', 3), r2: getRoom('r2', 3) }, publications: [{ track_id: 't-half', kind: 'audio', source: 'microphone', duplex: 'half' }] })
  await tick(30)
  assert.deepEqual([ws.requests(Op.AFFILIATION).length, n, h2.ptt.state.arming], [0, 0, false], '거절한 누름을 기억했다가 넣지 않는다')
  await x.r.c.close()
})

test('SD-API-PTT-PRESS⑥ — arming 중에 WS 가 끊기면 거기서 끝난다(발언 방 전환을 기다리던 누름)', async () => {
  const x = await pubUp()
  await halfMic(x)
  const h2 = await enter(x.r, 'r2', { pub: 'r1' })
  const sent = dcUp(x)
  await h2.ptt.press(); await tick(10)
  assert.deepEqual([h2.ptt.state.arming, h2.ptt.state.armingStage], [true, 'select'], 'stand check')
  x.r.ws.close(); await tick(5)
  assert.deepEqual([h2.ptt.state.arming, h2.ptt.state.lastEnd, h2.ptt.state.lastError?.name, sent.length], [false, 'arm_failed', 'STATE_RECOVERING', 0])
  await x.r.c.close()
})

// ══ 그 서버의 미디어를 포기했다 — 발행 쪽 ══════════════════════════════════════════════════

/** 되살리기 횟수를 다 쓴 연결 — 다음 점검이 살아 있다고 답하는 걸음에서 위가 포기한다 */
function giveUp(r: Rig): void {
  const link = linkOf(r, SA)
  link.stood = true
  injectLink(link, { ls: 'CHECK', ice: 'FAILED', everUp: true, tries: LINK.COUNTS.CRecover, cause: 'ICE' })
  ;(link as unknown as { enter(n: string, c: string, a: unknown[]): boolean }).enter('hbRes', 'HEARTBEAT', [{}])
  assert.equal(link.state, 'lost', 'stand check — 포기했다')
}

test('SD-ENTRY-PUB-LINK-LOST①②③④ — 미디어를 포기하면 켠 트랙마다 remove 하나 · ended{link_lost} 하나 · SDK 장치 정지 · 앱 트랙 정지 0 · 기다리던 enable* 는 LINK_LOST · 방과 WS 는 그대로', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const m = nav.gum[0]!.track
  const mine = ft('video', 'canvas')
  const ext = x.r.c.media.publish(mine, { source: 'camera' })
  await settlePublish(x, 't-ext'); const e = await ext
  const ended: string[] = []
  t.on('ended', (i) => ended.push(`mic:${i.reason}`)); e.on('ended', (i) => ended.push(`ext:${i.reason}`))
  const late = x.r.c.media.enableScreen().catch((q: unknown) => q)
  await tick()
  const leaves = x.r.ws.requests(Op.ROOM_LEAVE).length
  giveUp(x.r); await tick()
  answerLast(x, Op.PUBLISH_TRACKS); await tick(); answerLast(x, Op.PUBLISH_TRACKS); await tick()
  assert.deepEqual(pubReqs(x, 'remove').flatMap((q) => q.track_ids ?? []).sort(), ['t-ext', 't-mic'], 'SD-ENTRY-PUB-LINK-LOST① — 트랙마다 remove 하나')
  assert.deepEqual([ended.sort(), t.state, m.readyState, mine.readyState], [['ext:link_lost', 'mic:link_lost'], 'idle', 'ended', 'live'], 'SD-ENTRY-PUB-LINK-LOST①② — ended 하나씩 · SDK 가 연 장치만 정지')
  const err = await late
  assert.ok(err instanceof OxLensError && err.category === 'closed' && err.name === 'LINK_LOST', `SD-ENTRY-PUB-LINK-LOST③ — ${String(err)}`)
  assert.deepEqual([x.r.ws.requests(Op.ROOM_LEAVE).length - leaves, x.room.state, x.r.c.session.state, x.r.c.health, x.room.link], [0, 'joined', 'active', 'offline', 'lost'], '방 · WS 는 그대로 · 연결은 lost')
  const adds = pubReqs(x, 'add').length
  const again = await x.r.c.media.enableMicrophone().catch((q: unknown) => q)
  assert.ok(again instanceof OxLensError && again.name === 'LINK_LOST', '포기한 서버에 새로 켜는 것도 곧바로 LINK_LOST')
  await x.room.ptt.press(); await tick()
  assert.deepEqual([x.room.ptt.state.lastEnd, x.room.ptt.state.lastError?.name, pubReqs(x, 'add').length - adds], ['arm_failed', 'LINK_LOST', 0], 'SD-ENTRY-PUB-LINK-LOST④ — 누름도 거절 · 다시 발행 0')
  await x.r.c.close()
})

