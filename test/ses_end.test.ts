// author: kodeholic (powered by Claude)
// 연:RULE-SES-RES-BIND-RES · 연:DEV-SES-RESUMING-BIND-FAIL · 연:DEV-SES-FRESH-REJOIN — 재접속이 끝나는 길에서 다시 붙지 않고 옛 방이 되살아나지 않는가(1층 · 진짜 클라이언트 위 가짜 WebSocket).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeWS, tick } from './_ws.js'
import { Op } from '../src/internal/wire/ws.js'
import { up, enter, BIND_OK, FAIL, type Rig } from './_rig.js'

const real = async (ms = 30): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); await tick() }

/** 방에 든 채 소켓이 끊겨 다시 붙은 소켓이 BIND 를 보낸 때 — reclaimed 면 서버가 세션을 회수했다(LEAVE 2009) */
async function rebinding(reclaimed = false, tokenProvider = async (): Promise<string> => 'tok'): Promise<{ r: Rig; ws: FakeWS; ses: string[] }> {
  const r = await up({ tokenProvider })
  await enter(r, 'r1')
  const ses: string[] = []
  r.c.diagnostics.on('transition', (t) => { if (t.layer === 'SES') ses.push(t.label) })
  if (reclaimed) r.ws.notify(Op.LEAVE, { code: 2009, name: 'SESSION_REVOKED', permanent: false })
  r.ws.close(); await real()
  const ws = FakeWS.made.at(-1)!
  assert.notEqual(ws, r.ws, 'stand check — 다시 붙는 소켓이 섰다')
  ws.open(); await tick()
  return { r, ws, ses }
}

for (const [code, name] of [[1004, 'VERSION_MISMATCH'], [1002, 'INVALID_PAYLOAD']] as const) {
  test(`C-proc-RULE-SES-RES-BIND-RES⑤ — 재접속 BIND 가 ${code} 면 백오프 0 · 곧바로 끝 · 앱에 버그로 알림 1 · 방 닫음`, async () => {
    const { r, ws, ses } = await rebinding()
    const closed: unknown[] = []
    r.c.on('closed', (e: unknown) => closed.push(e))
    const made = FakeWS.made.length
    ws.reply(Op.BIND, FAIL(code, name), false); await real(700)
    assert.deepEqual([ses.at(-1), FakeWS.made.length - made, r.c.session.state], ['SES.C.RESUMING.bind_1xxx', 0, 'disconnected'], 'C-proc-RULE-SES-RES-BIND-RES⑤ — 다시 붙는 소켓 0(백오프 칸 0 · 300ms 를 지나도) · disconnected')
    assert.deepEqual([closed, r.c.rooms.size, r.core.links.size], [[{ code, name, retryable: false }], 0, 0], 'C-proc-RULE-SES-RES-BIND-RES⑤ — closed{retryable:false} 1 · 방 닫음(다시 들어갈 방 0) · 미디어 닫음')
    await r.c.close()
  })
}

for (const reclaimed of [false, true]) {
  test(`C-proc-RULE-SES-RES-BIND-RES⑥ — 토큰을 기다리는 동안 앱이 끊으면 다음 접속이 옛 방에 들어가지 않는다(${reclaimed ? '회수 뒤' : '재접속 중'})`, async () => {
    let give: () => Promise<string> = async () => 'tok'
    const { r, ws, ses } = await rebinding(reclaimed, () => give())
    let late!: (t: string) => void
    give = () => new Promise((ok) => { late = ok })
    ws.reply(Op.BIND, FAIL(2003, 'TOKEN_EXPIRED'), false); await real()
    assert.deepEqual([r.c.session.state, r.c.rooms.size], ['connecting', 1], `stand check — 다시 들어갈 방을 남기고 토큰을 기다린다 ${ses.join(' ')}`)
    await r.c.close(); await real()
    assert.deepEqual([r.c.session.state, r.c.rooms.size], ['disconnected', 0], 'C-proc-RULE-SES-RES-BIND-RES⑥ — 끊는 순간 방이 빈다(다시 들어갈 방 0)')
    const made = FakeWS.made.length
    late('tok-2'); await real()
    assert.equal(FakeWS.made.length, made, 'C-proc-RULE-SES-RES-BIND-RES⑥ — 앱이 끊은 뒤에 온 늦은 토큰으로는 붙지 않는다')
    give = async () => 'tok-3'
    r.c.connect().catch(() => undefined); await real()
    const next = FakeWS.made.at(-1)!
    assert.equal(FakeWS.made.length, made + 1, 'stand check — connect() 가 새 소켓을 열었다')
    next.open(); await tick()
    assert.equal((next.last(Op.BIND).body as { token: string }).token, 'tok-3', '늦은 토큰이 아니라 새로 구한 토큰')
    next.reply(Op.BIND, { ...BIND_OK, session_id: 's-2', user_id: 'u2' }); await real(60)
    assert.deepEqual([next.requests(Op.ROOM_JOIN).length, r.c.rooms.size, ses.at(-1)], [0, 0, 'SES.C.CONNECTING.bind_ok'], 'C-proc-RULE-SES-RES-BIND-RES⑥ — ROOM_JOIN 0 · 새 세션으로 접속')
    await r.c.close()
  })
}
