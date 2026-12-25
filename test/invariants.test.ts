// author: kodeholic (powered by Claude)
// spec: SDK:IMPL-LINK-PROJECTION 실행 중 불변식 점검 · model: claude-opus-5-5
// 실행 중 불변식 점검(SDK:IMPL-LINK-PROJECTION 「디버그 빌드 · 시험」) — 원장 전이만 보고 위반을 잡는다 · 규칙마다 위반 주입(Android InvariantsTest 와 같은 칸)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Invariants, LogBook, debugBuild } from '../src/platform/log.js'

function rig() {
  const inv = new Invariants()
  const t = (layer: string, key: string, from: string, to: string, label: string, cause: string) => inv.observe({ ts: 0, layer, key, from, to, label, cause })
  return t
}

test('SDK IMPL-LINK-PROJECTION 불변식 ① 전이는 출입구 경유 — 앞 to 와 이번 from 이 끊기면 위반 · SDK 판단 기록과 impossible 은 제외', () => {
  const t = rig()
  assert.equal(t('FLR', 'r1', 'NOPERM', 'PREQ', 'FLR.C.NOPERM.press', 'press'), null)
  assert.equal(t('FLR', 'r1', 'PREQ', 'PREQ', 'SDK.tail', 'release'), null, 'SDK 판단 기록은 상태 줄이 아니다')
  assert.equal(t('FLR', 'r1', 'PREQ', 'PREQ', 'release', 'impossible'), null, 'impossible 은 상태를 안 바꾼다')
  assert.match(t('FLR', 'r1', 'PERM', 'PREL', 'FLR.C.PERM.release', 'release') ?? '', /^전이는 출입구 경유/, 'SDK:IMPL-LINK-PROJECTION — 출입구 밖에서 바뀐 상태')
  assert.equal(t('FLR', 'r2', 'NOPERM', 'PERM', 'SDK.reset', 'test'), null, '시험 틀의 주입은 SDK.reset 으로 적는다')
  assert.equal(t('FLR', 'r2', 'PERM', 'PREL', 'FLR.C.PERM.release', 'release'), null, '주입한 값을 앞 상태로 삼는다')
  t('PUB', 'mic', 'STAGED', 'IDLE', 'PUB.C.x', 'x')
  assert.equal(t('PUB', 'mic', 'SENDING', 'IDLE', 'PUB.C.y', 'y'), null, '「출입구 하나」 밖의 상태기(PUB)는 잇기를 보지 않는다')
})

test('SDK IMPL-LINK-PROJECTION 불변식 ② 세션 층 복구 중 러너 보류 — 세션이 ACTIVE 아닌데 연결 시한 걸음이면 위반', () => {
  const t = rig()
  t('SES', 'session', 'CONNECTING', 'ACTIVE', 'SES.C.CONNECTING.bind_ok', 'BIND')
  assert.equal(t('LINK', 'sfu-A', 'WAIT', 'CHECK', 'LINK.C.WAIT.wait_over', 'grace'), null)
  t('SES', 'session', 'ACTIVE', 'RESUMING', 'SES.C.ACTIVE.drop', 'ws')
  assert.equal(t('LINK', 'sfu-A', 'CHECK', 'RESTART', 'LINK.C.CHECK.restart', 'ice'), null, '시한 걸음이 아니면 된다')
  assert.match(t('LINK', 'sfu-A', 'RESTART', 'APPLY', 'LINK.C.APPLY.apply_timeout', 'timer') ?? '', /^세션 층 복구 중 러너 보류/)
})

test('SDK IMPL-LINK-PROJECTION 불변식 ③ 방당 발언 의도 ≤ 1 — NOPERM 밖에서 누름이 받아들여지면 위반', () => {
  const t = rig()
  assert.equal(t('FLR', 'r1', 'NOPERM', 'PREQ', 'FLR.C.NOPERM.press', 'press'), null)
  assert.match(t('FLR', 'r1', 'PREQ', 'PREQ', 'FLR.C.PREQ.press', 'press') ?? '', /^방당 발언 의도 ≤ 1/)
})

test('SDK IMPL-LINK-PROJECTION 불변식 ④ 연결당 러너 ≤ 1 — 열린 러너가 있는 서버에 또 러너', () => {
  const t = rig()
  assert.equal(t('LINK', 'sfu-A', 'OK', 'OK', 'SDK.link_new', 'join'), null)
  assert.match(t('LINK', 'sfu-A', 'OK', 'OK', 'SDK.link_new', 'join') ?? '', /^연결당 러너 ≤ 1/)
  t('LINK', 'sfu-B', 'OK', 'OK', 'SDK.link_new', 'join')
  t('LINK', 'sfu-B', 'open', '-', 'SDK.link_gone', 'forget')
  assert.equal(t('LINK', 'sfu-B', 'OK', 'OK', 'SDK.link_new', 'join'), null, '닫힌 뒤 새 러너는 된다')
})

test('SDK IMPL-LINK-PROJECTION 불변식 ⑤ 낡은 세대의 응답은 버려짐 — SDK.stale 바로 뒤 같은 응답으로 전이하면 위반', () => {
  const t = rig()
  t('ROOM', 'r1', 'NONE', 'JOINING', 'ROOM.C.NONE.join', 'app')
  t('ROOM', 'r1', 'JOINING', 'JOINING', 'SDK.stale', 'ROOM_JOIN')
  assert.match(t('ROOM', 'r1', 'JOINING', 'JOINED', 'ROOM.C.JOINING.join_ok', 'ROOM_JOIN.res') ?? '', /^낡은 세대의 응답은 버려짐/)
})

test('SDK IMPL-LINK-PROJECTION 불변식 ⑥ 재구축 칸 첫 방 입장은 분산을 거친다 — 분산 뽑기 없는 재입장은 위반', () => {
  const t = rig()
  t('ROOM', 'r1', 'NONE', 'JOINED', 'ROOM.C.x', 'x')
  t('ROOM', 'r1', 'JOINED', 'NONE', 'ROOM.C.JOINED.down', 'rebuild')
  assert.match(t('ROOM', 'r1', 'NONE', 'JOINING', 'ROOM.C.NONE.rejoin', 'rebuild') ?? '', /^재구축 칸 첫 방 입장은 분산/)
  t('ROOM', 'r2', 'NONE', 'JOINED', 'ROOM.C.x', 'x')
  t('ROOM', 'r2', 'JOINED', 'NONE', 'ROOM.C.JOINED.down', 'rebuild')
  t('SES', 'session', 'ACTIVE', 'ACTIVE', 'SDK.rebuild_jitter', '37ms')
  t('ROOM', 'r2', 'NONE', 'NONE', 'ROOM.C.any.delta_not_joined', 'TRACK_EVENT')
  assert.equal(t('ROOM', 'r2', 'NONE', 'JOINING', 'ROOM.C.NONE.rejoin', 'rebuild'), null, '분산 뽑기 뒤 입장은 된다 · 그 사이 버린 통지는 세지 않는다')
})

test('SDK IMPL-LINK-PROJECTION 점검기 배선 — 디버그 빌드에서만 원장이 위반을 잡아 error 로그 · violations · 배포본은 끔', () => {
  assert.equal(debugBuild(), true, '1층 묶음은 디버그 빌드(__OXLENS_DEBUG__)')
  const book = new LogBook()
  const errs: string[] = []
  book.events.on('log', (e) => { if (e.level === 'error') errs.push(e.msg) })
  const warn = console.error
  console.error = () => undefined
  try { book.record('LINK', 'sfu-A', 'WAIT', 'CHECK', 'LINK.C.WAIT.wait_over', 'grace') } finally { console.error = warn }
  assert.equal(book.violations.length, 1, 'SDK:IMPL-LINK-PROJECTION — 세션 DISCONNECTED 인데 연결 시한 걸음')
  assert.ok(errs.some((m) => m.startsWith('INVARIANT ')))
  ;(globalThis as { __OXLENS_INVARIANT_VIOLATIONS__?: string[] }).__OXLENS_INVARIANT_VIOLATIONS__?.splice(0)
  const off = new LogBook({ checkInvariants: false })
  off.record('LINK', 'sfu-A', 'WAIT', 'CHECK', 'LINK.C.WAIT.wait_over', 'grace')
  assert.equal(off.violations.length, 0, '끄면 보지 않는다')
})
