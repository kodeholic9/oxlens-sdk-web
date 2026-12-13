// author: kodeholic (powered by Claude)
// 3층 픽스처 — 서버사이드 참가자(oxpeer) 픽스처가 서버 · sdk-peer 저장소 자리를 환경 변수에서 먼저 읽는다(서버 저장소는 하네스 전체의 이름 OXE2E_SERVER_REPO — scripts/gate.mjs · labs oxe2epy 와 같다 · worktree 판을 형제 자리 밖에 둬도 그 판을 탄다).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

declare const __SDK_SRC__: string

test('3층 oxpeer 픽스처는 저장소 자리를 OXE2E_SERVER_REPO · OXLENS_SDK_PEER 에서 먼저 읽는다', async () => {
  process.env.OXE2E_SERVER_REPO = '/tmp/qa-fixture-sfu'
  process.env.OXLENS_SDK_PEER = '/tmp/qa-fixture-sdk-peer'
  const m = await import('../qa/live/fixtures/oxpeer.js')
  assert.equal(m.SFU_REPO, '/tmp/qa-fixture-sfu', '서버 저장소(oxpeer 예제 · 워크스페이스 target)')
  assert.equal(m.PEER_REPO, '/tmp/qa-fixture-sdk-peer', 'sdk-peer 저장소(oxbridge-ai)')
})

test('3층 픽스처는 서버 저장소 자리를 OXE2E_SERVER_REPO 하나로 읽는다(scope.ts 채팅 공간 준비 포함)', () => {
  const dir = join(__SDK_SRC__, '..', 'qa', 'live', 'fixtures')
  const names = readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((x) => `${f} ${x[1]}`))
  assert.ok(names.includes('scope.ts OXE2E_SERVER_REPO') && names.includes('oxpeer.ts OXE2E_SERVER_REPO'), `두 픽스처가 서버 저장소를 같은 이름으로 읽는다: ${names.join(' · ')}`)
  assert.deepEqual(names.filter((n) => n.endsWith(' OXLENS_SFU')), [], 'scripts/gate.mjs · labs oxe2epy 와 다른 서버 저장소 이름(OXLENS_SFU)을 픽스처가 읽지 않는다')
})
