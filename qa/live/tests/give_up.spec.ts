// author: kodeholic (powered by Claude)
// ★포기와 단계 — 연:DEV-SES-GIVE-UP-CLOSES · 연:DEV-LINK-GIVE-UP · 연:DEV-SES-FRESH-REJOIN(context 202612/20261225b).
//   WS 를 포기하면 SDK 가 전부 놓고 앱에 알린다 · 미디어 연결만 포기하면 WS 와 방은 그대로다 · 방은 서버가 두 번 이어 끊어도 앱이 나가라고 하기 전에는 남는다.
//   3층의 몫 — 진짜 장치(getUserMedia 트랙)가 꺼지고 · 진짜 PeerConnection 이 닫히고 · 진짜 서버를 다시 띄운 뒤에도 방이 산다.
import { test, type Browser, type BrowserContext } from '@playwright/test'
import { Participant, Scope, ensureRoom, ensureSpace, expect } from '../fixtures/scope.js'
import { ROOT, roomOn } from '../fixtures/env.js'
import { SAMPLE_GAP_MS, TrackStat } from '../fixtures/delta.js'
import { Relay, viaRelay } from '../fixtures/loss_relay.js'

const S = new Scope('give_up')
/** 연:SES.op.BIND */
const BIND = 0x0101
const relay = new Relay(1)

test.afterEach(async () => { relay.cut = false; await S.teardown() })
test.afterAll(() => relay.close())

interface Ev<T> { kind: string; detail: T }
interface LinkEv { server: string; state: string; attempt: number; cause: string | null }
interface Hold { mics: MediaStreamTrack[]; pcs: RTCPeerConnection[]; denyWs: boolean; denied: number }

const heard = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 앱이 쥔 손잡이가 아니라 브라우저 것을 본다 — 연 장치 트랙 전부 · 만든 연결 전부 · 새 WS 막기(닫힌 포트로 돌린다) */
async function holding(ctx: BrowserContext): Promise<BrowserContext> {
  await ctx.addInitScript(() => {
    const h: Hold = { mics: [], pcs: [], denyWs: false, denied: 0 }
    const W = window as unknown as { __hold: Hold; RTCPeerConnection: typeof RTCPeerConnection; WebSocket: typeof WebSocket }
    W.__hold = h
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => { const s = await gum(c); h.mics.push(...s.getTracks()); return s }
    const Pc = W.RTCPeerConnection
    W.RTCPeerConnection = class extends Pc { constructor(...a: ConstructorParameters<typeof RTCPeerConnection>) { super(...a); h.pcs.push(this) } } as typeof RTCPeerConnection
    const Ws = W.WebSocket
    W.WebSocket = class extends Ws { constructor(u: string | URL, p?: string | string[]) { if (h.denyWs) { h.denied += 1; super('ws://127.0.0.1:9/') } else super(u, p) } } as typeof WebSocket
  })
  return ctx
}

const denyWs = (p: Participant, on: boolean): Promise<void> => p.page.evaluate((v) => { (window as unknown as { __hold: Hold }).__hold.denyWs = v }, on)
const held = (p: Participant): Promise<{ devices: string[]; openPcs: number; denied: number }> => p.page.evaluate(() => {
  const h = (window as unknown as { __hold: Hold }).__hold
  return { devices: h.mics.map((t) => `${t.kind}:${t.readyState}`), openPcs: h.pcs.filter((x) => x.signalingState !== 'closed').length, denied: h.denied }
})
const closedEvents = async (p: Participant): Promise<{ name: string; retryable: boolean }[]> => (await p.call<Ev<{ name: string; retryable: boolean }>[]>('events', 'closed')).map((e) => ({ name: e.detail.name, retryable: e.detail.retryable }))
const lastLink = async (p: Participant): Promise<LinkEv | null> => (await p.call<Ev<LinkEv>[]>('events', 'link')).at(-1)?.detail ?? null
/** 서버마다 마지막 연결 상태 — 닫혀 없어진 것은 뺀다(서버가 다시 뜨면 이름이 새로 붙을 수 있다) */
const linkStates = async (p: Participant): Promise<string[]> => [...new Map((await p.call<Ev<LinkEv>[]>('events', 'link')).map((e) => [e.detail.server, e.detail.state])).values()].filter((x) => x !== 'closed')
const roomState = async (p: Participant): Promise<string[]> => (await p.call<{ id: string; state: string }[]>('rooms')).map((r) => `${r.id}:${r.state}`)
/** 듣는 소리의 증가분 — 끝난 옛 트랙도 목록에 남으므로 트랙마다 견줘 가장 많이 온 것을 센다 */
const flows = async (p: Participant): Promise<number> => {
  const read = async (): Promise<Map<string, number>> => new Map((await p.call<TrackStat[]>('trackStats')).filter(heard).map((t) => [t.id, t.packets ?? 0]))
  const was = await read()
  await wait(SAMPLE_GAP_MS)
  return Math.max(0, ...[...(await read())].map(([id, n]) => n - (was.get(id) ?? 0)))
}

async function pair(browser: Browser, ctx: BrowserContext, room: string, tag: string): Promise<[Participant, Participant]> {
  await ensureRoom(room)
  const a = await S.open(ctx, { userId: S.user(`${tag}_A`) })
  const b = await S.open(await browser.newContext(), { userId: S.user(`${tag}_B`) })
  await a.call('join', room, 'talk')
  await b.call('join', room, 'talk')
  await a.call('enableMic')
  await b.call('enableMic')
  await expect.poll(() => flows(a), { message: '판정 불가 — 사건 전에 소리가 흐른다' }).toBeGreaterThan(50)
  return [a, b]
}

test('GIVEUP-WS 재접속을 포기하면 마이크 · 카메라가 꺼지고 연결과 방을 다 놓는다 · 다시 붙는 것은 앱이 부를 때뿐이다', { annotation: { type: 'spec', description: 'C-proc-SES.C.RESUMING.Backoff_exhaust①②③ · SDK:IMPL-SES-API' } }, async ({ browser }) => {
  test.setTimeout(180_000)
  const room = S.room('ws')
  const [a, b] = await pair(browser, await holding(await browser.newContext()), room, 'ws')
  await a.call('enableCamera')
  expect(new Set((await held(a)).devices), '판정 불가 — 마이크와 카메라가 켜져 있다').toEqual(new Set(['audio:live', 'video:live']))

  await denyWs(a, true)
  await a.call('cutSocket')
  await wait(3_000)
  expect([await closedEvents(a), (await held(a)).devices.filter((d) => d.endsWith(':ended'))], '다시 해 보는 동안에는 아무것도 놓지 않는다').toEqual([[], []])
  await expect.poll(() => closedEvents(a), { message: '연:DEV-SES-GIVE-UP-CLOSES — 포기하면 이유와 함께 한 번 알린다', timeout: 90_000 }).toEqual([{ name: expect.any(String), retryable: true }])

  const after = await held(a)
  expect(after.denied, '열 번 해 보고 포기했다').toBe(10)
  expect(after.devices.filter((d) => !d.endsWith(':ended')), '연:DEV-SES-GIVE-UP-CLOSES — SDK 가 연 마이크 · 카메라가 꺼졌다').toEqual([])
  expect([after.openPcs, await roomState(a)], 'close() 와 같이 연결과 방을 놓는다').toEqual([0, []])

  await denyWs(a, false)
  await wait(4_000)
  expect([(await a.call<{ state: string }>('session')).state, (await held(a)).openPcs], '포기한 뒤 스스로 다시 하는 길은 없다').toEqual(['disconnected', 0])

  // 다시 붙을지 · 방에 들어갈지는 앱이 정한다 — 접속만 하면 방은 비어 있다
  await a.call('reconnect')
  await wait(1_000)
  expect([(await a.call<{ state: string }>('session')).state, await roomState(a)]).toEqual(['active', []])
  await a.call('join', room, 'talk')
  await a.call('enableMic')
  await expect.poll(() => flows(b), { message: '앱이 다시 들어와 마이크를 켜면 상대가 다시 듣는다', timeout: 30_000 }).toBeGreaterThan(50)
})

test('GIVEUP-MEDIA 미디어 연결만 포기하면 방은 남는다 — 명단 · 메시지가 오고, 서버를 다시 띄워도 스스로 세우지 않고, 앱이 나갔다 들어오면 다시 선다', { annotation: { type: 'spec', description: 'SD-EFFECT-LINK-APP-LINK-FAILED② · SDK:RULE-LINK-LAYERS' } }, async ({ browser }) => {
  test.setTimeout(420_000)
  const [room, space] = [await roomOn(S.tag, 'node-a', 'media'), S.room('space')]
  await ensureSpace(space, [S.user('media_A'), S.user('media_B')])
  const [a, b] = await pair(browser, await holding(await viaRelay(browser, relay)), room, 'media')

  relay.cut = true
  await expect.poll(async () => (await lastLink(a))?.state, { message: '연:DEV-LINK-GIVE-UP — 다시 해 보다 포기한다', timeout: 180_000 }).toBe('lost')
  const lost = await held(a)
  expect([lost.devices.filter((d) => !d.endsWith(':ended')), lost.openPcs], '그 연결의 음성 · 영상과 SDK 가 연 장치를 놓는다').toEqual([[], 0])
  expect([(await a.call<{ state: string }>('session')).state, await roomState(a), await closedEvents(a)], 'WS 와 방은 그대로다').toEqual(['active', [`${room}:joined`], []])

  const names = async (): Promise<string[]> => (await a.call<{ userId: string }[]>('participants', room)).map((p) => p.userId)
  const hears = async (why: string): Promise<void> => {
    const said = `들리나 ${Date.now()}`
    await b.call('chatSend', space, said)
    await expect.poll(async () => (await a.call<Ev<{ msgs: { content: string }[] }>[]>('events', 'chat')).flatMap((e) => e.detail.msgs.map((m) => m.content)), { message: why }).toContain(said)
  }
  const c = await S.open(await browser.newContext(), { userId: S.user('media_C') })
  await c.call('join', room, 'talk')
  await expect.poll(names, { message: '미디어 연결 없이도 명단이 온다', timeout: 20_000 }).toContain(S.user('media_C'))
  await hears('미디어 연결 없이도 메시지가 온다')
  await c.call('leave', room)
  await expect.poll(names, { message: '나간 사람도 명단에서 빠진다', timeout: 20_000 }).not.toContain(S.user('media_C'))

  // 그 방의 미디어 서버를 다시 띄운다 — 방은 앱 서버가 다시 만든다
  const unit = async (): Promise<{ epoch?: string; state: string } | undefined> => ((await (await fetch(`${ROOT}/admin/supervisor/status`)).json()) as { units: { id: string; epoch?: string; state: string }[] }).units.find((u) => u.id === 'node-a')
  const before = (await b.call<Ev<LinkEv>[]>('events', 'link')).length
  const old = (await unit())?.epoch
  const kill = await fetch(`${ROOT}/admin/supervisor/kill/node-a?if_epoch=${old}`, { method: 'POST' })
  expect(kill.ok, `판정 불가 — 서버를 죽였다: ${await kill.text()}`).toBe(true)
  await expect.poll(async () => { const u = await unit(); return u?.state === 'Running' && u.epoch !== undefined && u.epoch !== old }, { message: '판정 불가 — 서버가 새로 떴다', timeout: 60_000, intervals: [50] }).toBe(true)
  await ensureRoom(room)
  await expect.poll(async () => {
    const ev = (await b.call<Ev<LinkEv>[]>('events', 'link')).slice(before).map((e) => e.detail.state)
    return ev.length > 1 && ev.at(-1) === 'up'
  }, { message: '판정 불가 — 새로 뜬 서버에 상대가 다시 붙었다', timeout: 90_000 }).toBe(true)
  await hears('서버가 다시 떠도 메시지가 온다')
  await expect.poll(() => roomState(a), { message: '방은 남아 있다 — 새 서버의 통지를 받으면 스스로 다시 들어간다', timeout: 15_000 }).toEqual([`${room}:joined`])
  const still = await held(a)
  expect([await roomState(a), await linkStates(a), still.openPcs], '방은 남아 있고, 포기한 연결을 스스로 다시 세우지 않는다').toEqual([[`${room}:joined`], ['lost'], 0])

  // 다시 뜬 뒤 들어온 사람 — 그동안 단말의 명단은 옛것일 수 있어 여기서는 보지 않는다(연:DEV-LINK-GIVE-UP 한계)
  await c.call('join', room, 'talk')
  // 망이 풀린 뒤에도 앱이 나갔다 들어와야 선다
  relay.cut = false
  await wait(3_000)
  expect(await linkStates(a), '망이 풀려도 스스로 세우지 않는다').toEqual(['lost'])
  await a.call('leave', room)
  await a.call('join', room, 'talk')
  await expect.poll(() => linkStates(a), { message: '나갔다 들어오면 다시 선다', timeout: 30_000 }).toEqual(['up'])
  await expect.poll(() => flows(a), { message: '다시 들린다', timeout: 30_000 }).toBeGreaterThan(50)
  expect((await names()).sort(), '명단이 지금 방과 맞는다').toEqual([S.user('media_A'), S.user('media_B'), S.user('media_C')].sort())
})

test('GIVEUP-CUTS 서버가 두 번 이어 끊어도 방이 남는다', { annotation: { type: 'spec', description: '연:RULE-SES-REBUILD-JITTER · 연:SES.C.any' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const room = S.room('cuts')
  const [a] = await pair(browser, await holding(await browser.newContext()), room, 'cuts')
  const binds = async (): Promise<number> => (await a.call<unknown[]>('sent', BIND)).length
  const cut = async (): Promise<number> => (await fetch(`${ROOT}/admin/users/${S.user('cuts_A')}/cut`, { method: 'POST' })).status
  const b0 = await binds()
  expect(await cut(), '첫 번째 — 운영자가 세션을 폐기한다(2009)').toBe(200)
  await expect.poll(binds, { intervals: [20] }).toBe(b0 + 1)
  await expect.poll(cut, { message: '두 번째 — 다시 들어가기 전에 또 끊는다', intervals: [20] }).toBe(200)
  await expect.poll(binds, { intervals: [50] }).toBe(b0 + 2)
  await expect.poll(() => roomState(a), { message: '연:DEV-SES-FRESH-REJOIN — 앱이 나가라고 하지 않은 방은 다시 든다', timeout: 40_000 }).toEqual([`${room}:joined`])
  await expect.poll(() => flows(a), { message: '다시 들린다', timeout: 30_000 }).toBeGreaterThan(50)
  expect(await closedEvents(a), '끝난 것이 아니다').toEqual([])
})
