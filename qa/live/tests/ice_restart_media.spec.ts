// author: kodeholic (powered by Claude)
// ★연:RULE-LINK-RECOVERY-UNIT · 연:SES.op.ICE_RESTART — 흐르는 연결에서 ICE 재시작이 돌아도 DTLS 는 새로 서지 않고 미디어는 이어진다.
// 시험 항목서 `C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2`(「ICE 재시작 동안 DTLS 핸드셰이크 0 · 미디어 연속」). 2층 봇은 ICE 재시작을 못 하고 서버 1층은 자격 꼴만 본다.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('ice_restart_media')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Transport { dtlsState: string | null; iceState: string | null }
const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
const ufragOf = (sdp: string | null): string => (sdp ?? '').split('\r\n').find((l) => l.startsWith('a=ice-ufrag:')) ?? ''

test('ICERESTART-01 흐르는 연결에서 ICE 재시작 — 서버 자격이 바뀌고 DTLS 는 새로 서지 않고 소리는 이어진다', { annotation: { type: 'spec', description: 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  const b = await S.open(ctx, { userId: S.user('U02') })
  await a.call('join', ROOM, 'talk')
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0, { message: '재시작 전에 소리가 실제로 흐른다' }).toBeGreaterThan(0)
  const before = await a.call<{ remote: string | null }>('sdpDump')
  const ts0 = await a.call<Transport[]>('transports')
  expect(ts0.map((t) => t.dtlsState), '판정 불가 — 재시작 전에 DTLS 가 서 있어야 한다').toEqual(ts0.map(() => 'connected'))
  const pk0 = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!

  // 사건 — 복구 층에 ICE failed 를 알린다(WS 점검 → ICE_RESTART 요청 → 새 자격으로 재협상). 창 동안 100ms 마다 DTLS 상태를 훑는다
  expect(await a.call<number>('forceIceFailed'), '판정 불가 — 연결이 없다').toBeGreaterThan(0)
  const seen: string[] = []
  let changed = false
  for (let i = 0; i < 80 && !changed; i++) {
    const ts = await a.call<Transport[]>('transports')
    seen.push(...(ts.length ? ts.map((t) => String(t.dtlsState)) : ['(전송 없음 — 연결이 닫혔다)']))
    const now = await a.call<{ remote: string | null } | null>('sdpDump')
    changed = ufragOf(now?.remote ?? null) !== '' && ufragOf(now?.remote ?? null) !== ufragOf(before.remote)
    await new Promise((r) => setTimeout(r, 100))
  }
  expect(seen.filter((x) => x !== 'connected'), 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2 — 재시작 동안 DTLS 가 connected 를 벗어난 표본 0(새 핸드셰이크 0 · 연결을 새로 짓지 않는다)').toEqual([])
  expect(changed, '재시작이 실제로 돌았다 — 서버 자격(ice-ufrag)이 바뀐다(안 바뀌면 이 시험은 아무것도 안 잰 것이다)').toBe(true)
  expect(seen.filter((x) => x !== 'connected'), 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2 — 재시작 동안 DTLS 가 connected 를 벗어난 표본 0(새 핸드셰이크 0)').toEqual([])

  const ts1 = await a.call<Transport[]>('transports')
  expect(ts1.length, '전송 수가 그대로다').toBe(ts0.length)
  await new Promise((r) => setTimeout(r, 2_500))
  const pk1 = (await a.call<TrackStat[]>('trackStats')).find((t) => t.id === pk0.id)
  expect(pk1, 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2 — 같은 트랙(신원 그대로)이 이어 받는다').toBeTruthy()
  expect((pk1!.packets ?? 0) - (pk0.packets ?? 0), 'C-sym-R-LINK-ICE-RESTART-SYMPTOMS-2 — 재시작 뒤에도 소리가 계속 흐른다(Δ>0)').toBeGreaterThan(0)
  expect((pk1!.freezeCount ?? 0) - (pk0.freezeCount ?? 0), '얼어붙음 0').toBe(0)
})
