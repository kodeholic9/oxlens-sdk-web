// author: kodeholic (powered by Claude)
// 3층 픽스처 — 서버사이드 참가자(oxpeer) 픽스처가 서버 · sdk-peer 저장소 자리를 환경 변수에서 먼저 읽는다(같은 폴더 scope.ts 의 OXLENS_SFU 와 같은 길 — worktree 판을 형제 자리 밖에 둬도 그 판을 탄다).
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('3층 oxpeer 픽스처는 저장소 자리를 OXLENS_SFU · OXLENS_SDK_PEER 에서 먼저 읽는다', async () => {
  process.env.OXLENS_SFU = '/tmp/qa-fixture-sfu'
  process.env.OXLENS_SDK_PEER = '/tmp/qa-fixture-sdk-peer'
  const m = await import('../qa/live/fixtures/oxpeer.js')
  assert.equal(m.SFU_REPO, '/tmp/qa-fixture-sfu', '서버 저장소(oxpeer 예제 · 워크스페이스 target)')
  assert.equal(m.PEER_REPO, '/tmp/qa-fixture-sdk-peer', 'sdk-peer 저장소(oxbridge-ai)')
})
