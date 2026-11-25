// author: kodeholic (powered by Claude)
// ★연:RULE-LINK-SDP-PUB-MLINE — 시뮬캐스트 발행의 answer 는 offer 의 rid 를 그 순서로 `a=simulcast:recv` 에 싣고(카메라 기본 l;m;h — 낮은 품질부터) · `a=rid:* recv` · 브라우저는 그 층수로 송신하며
// 앞쪽 rid 가 축소 · 마지막이 원본이다(`outbound-rtp` 해상도). 시험 항목서 `C-sym-RULE-LINK-SDP-PUB-MLINE-3`.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'

const S = new Scope('sim_answer')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Enc { rid: string | null; framesEncoded: number | null; frameWidth?: number | null }

test('SIMANS-01 시뮬캐스트 answer 는 rid 를 낮은 품질부터 그 순서로 받고 브라우저는 그 층수로 보낸다(앞쪽 축소 · 마지막 원본)', { annotation: { type: 'spec', description: 'C-sym-RULE-LINK-SDP-PUB-MLINE-3' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(ctx, { userId: S.user('U01'), pcMode: '1pc' })
  await pub.call('join', ROOM, 'talk')
  const cam = await pub.call<{ simulcast: boolean }>('enableCamera', { simulcast: true })
  expect(cam.simulcast, '시뮬캐스트로 발행됐다(아니면 이 시험이 공허하다)').toBe(true)
  await expect.poll(async () => (await pub.call<Enc[]>('encodings')).filter((e) => (e.framesEncoded ?? 0) > 0).length, { message: '층이 실제로 인코딩된다', timeout: 20_000 }).toBeGreaterThan(1)

  const dump = await pub.call<{ remote: string | null; local: string | null }>('sdpDump')
  const lines = (dump.remote ?? '').split('\r\n')
  const sim = lines.find((l) => l.startsWith('a=simulcast:recv'))
  expect(sim, 'C-sym-RULE-LINK-SDP-PUB-MLINE-3 — answer 에 a=simulcast:recv 가 있다').toBeTruthy()
  const rids = (sim ?? '').replace('a=simulcast:recv', '').trim().split(';').map((x) => x.trim()).filter(Boolean)
  expect(rids[0], 'answer 의 rid 순서는 낮은 품질부터(l 이 앞)').toBe('l')
  expect(rids.at(-1), '마지막 rid 가 가장 높은 품질(h)').toBe('h')
  for (const r of rids) expect(lines.includes(`a=rid:${r} recv`), `C-sym-RULE-LINK-SDP-PUB-MLINE-3 — a=rid:${r} recv 가 있다`).toBe(true)

  const all = (await pub.call<Enc[]>('encodings')).filter((e) => e.rid)
  expect(all.map((e) => e.rid).sort(), 'C-sym-RULE-LINK-SDP-PUB-MLINE-3 — 브라우저가 answer 의 층수대로 송신한다(rid 집합 일치)').toEqual([...rids].sort())
  const encs = rids.map((r) => all.find((e) => e.rid === r)!)
  const widths = encs.map((e) => e.frameWidth ?? 0)
  expect(widths.every((w) => w > 0), '판정 불가 — 층마다 해상도를 읽어야 한다').toBe(true)
  expect(widths.every((w, i) => i === 0 || w > widths[i - 1]!), `C-sym-RULE-LINK-SDP-PUB-MLINE-3 — 앞쪽 rid 가 축소 · 마지막이 원본(폭이 층 순서대로 커진다): ${widths.join(' < ')}`).toBe(true)
})

test('SIMANS-02 정상 SDK 의 합성 offer 는 rid 줄을 recv 로만 낸다 — send 방향 rid 0(Chromium 단일 층 0)', { annotation: { type: 'spec', description: 'C-sym-EX-LINK-SDP-LISTEN-ONLY-4' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const pub = await S.open(ctx, { userId: S.user('U02'), pcMode: '1pc' })
  await pub.call('join', ROOM, 'talk')
  await pub.call('enableCamera', { simulcast: true })
  await expect.poll(async () => (await pub.call<Enc[]>('encodings')).filter((e) => (e.framesEncoded ?? 0) > 0).length, { message: '층이 실제로 인코딩된다(합성 offer 가 rid 를 받아 선 것)', timeout: 20_000 }).toBeGreaterThan(1)
  const dump = await pub.call<{ remote: string | null }>('sdpDump')
  const rid = (dump.remote ?? '').split('\r\n').filter((l) => l.startsWith('a=rid:'))
  expect(rid.length, '판정 불가 — 합성 offer 에 rid 줄이 있어야 한다').toBeGreaterThan(0)
  expect(rid.filter((l) => / send\b/.test(l)), 'C-sym-EX-LINK-SDP-LISTEN-ONLY-4 — 합성 offer 의 rid 줄은 recv 뿐이다(send 면 Chromium 이 단일 층으로 송신 · Firefox 는 거부)').toEqual([])
  expect((await pub.call<Enc[]>('encodings')).filter((e) => e.rid).length, 'C-sym-EX-LINK-SDP-LISTEN-ONLY-4 — Chromium 이 단일 층이 아니다(층이 여럿)').toBeGreaterThan(1)
})
