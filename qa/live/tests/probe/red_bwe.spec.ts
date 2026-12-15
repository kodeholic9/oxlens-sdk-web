// author: kodeholic (powered by Claude)
// ★실측(probe) — RED 를 받는 구독자도 하향 대역 추정(TWCC)이 RED 를 끈 구독자와 같게 서는가(context 202612/20261215a §8 「RED 줄에서 TWCC 피드백이 이어지는가」).
//   소스로는 닫혔다 — 받는 쪽은 패킷의 전송 seq 확장으로 피드백을 짓고 서버는 RED 패킷에도 붙인다. 여기서는 그 결과를 잰다:
//   같은 발행자(RED 음성 + 시뮬캐스트 영상)를 구독자 둘(ON = RED 받음 · OFF = audioRed:false)이 받을 때 서버가 고른 층 · 서버 대역 추정(진단 줄 `in.target`) · 받은 영상 폭.
//   판정이 아니라 수치다 — 정규 게이트 밖(chromium-probe).
import { test } from '@playwright/test'
import { Participant, Scope, ensureRoom, expect } from '../../fixtures/scope.js'
import { ROOT } from '../../fixtures/env.js'
import { TrackStat } from '../../fixtures/delta.js'

const S = new Scope('red_bwe')
test.afterEach(async () => { await S.teardown() })

type Stat = TrackStat & { userId?: string | null }
type History = { nodes: { lines?: string[] }[] }

async function diag(user: string): Promise<string[]> {
  const res = await fetch(`${ROOT}/admin/history?user=${encodeURIComponent(user)}&diag=1&since=0`)
  if (!res.ok) return []
  return ((await res.json()) as History).nodes.flatMap((n) => n.lines ?? [])
}

function targets(lines: string[]): number[] {
  return lines.flatMap((l) => { const m = l.match(/in\.target=(\d+)/); return m ? [Number(m[1])] : [] })
}

async function video(p: Participant, from: string): Promise<Stat | undefined> {
  return (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'video' && t.userId === from)
}

async function audio(p: Participant, from: string): Promise<Stat | undefined> {
  return (await p.call<Stat[]>('trackStats')).find((t) => t.kind === 'audio' && t.userId === from)
}

test('RED-BWE-01 RED 를 받는 구독자도 하향 대역 추정이 끈 구독자와 같게 선다', { annotation: { type: 'spec', description: '정:IMPL-FWD-AUDIO-RED · 정:RULE-SIM-TICK' } }, async ({ browser }) => {
  test.setTimeout(120_000)
  const room = S.room()
  await ensureRoom(room)
  const ctx = await browser.newContext()
  const on = await S.open(ctx, { userId: S.user('ON') })
  const off = await S.open(ctx, { userId: S.user('OFF'), audioRed: false })
  const pub = await S.open(ctx, { userId: S.user('PUB') })
  for (const p of [on, off, pub]) await p.call('join', room, 'talk')
  await pub.call('enableMic')
  await pub.call('enableCamera', { simulcast: true })
  await expect.poll(async () => (await pub.call<{ sendCodecs: string[] }[]>('outboundAudio'))[0]?.sendCodecs[0] ?? null, { message: '발행자는 RED' }).toBe('audio/red')
  for (const p of [on, off]) await expect.poll(async () => (await video(p, pub.userId))?.framesDecoded ?? 0, { timeout: 30_000, message: '영상이 디코딩된다' }).toBeGreaterThan(30)
  await new Promise((r) => setTimeout(r, 25_000))

  const snap = async (p: Participant) => {
    const v0 = await video(p, pub.userId)
    const a0 = await audio(p, pub.userId)
    await new Promise((r) => setTimeout(r, 5_000))
    const v1 = await video(p, pub.userId)
    const a1 = await audio(p, pub.userId)
    const ap = (a1?.packets ?? 0) - (a0?.packets ?? 0)
    return { width: v1?.videoWidth ?? 0, videoKbps: Math.round((((v1?.bytes ?? 0) - (v0?.bytes ?? 0)) * 8) / 5_000), frames: (v1?.framesDecoded ?? 0) - (v0?.framesDecoded ?? 0), audioBytesPerPkt: ap > 0 ? ((a1?.bytes ?? 0) - (a0?.bytes ?? 0)) / ap : 0 }
  }
  const [x, y] = await Promise.all([snap(on), snap(off)])
  const [tx, ty] = await Promise.all([diag(on.userId).then(targets), diag(off.userId).then(targets)])
  const last = (a: number[]) => (a.length ? a[a.length - 1]! : 0)
  const row = { on: { ...x, targets: tx.length, lastTarget: last(tx), maxTarget: Math.max(0, ...tx) }, off: { ...y, targets: ty.length, lastTarget: last(ty), maxTarget: Math.max(0, ...ty) } }
  process.stdout.write(`\n  [red_bwe] ${JSON.stringify(row)}\n`)
  expect(x.audioBytesPerPkt / y.audioBytesPerPkt, 'ON 은 RED 줄이다(패킷당 바이트)').toBeGreaterThan(1.6)
  expect(row.on.targets > 0 && row.off.targets > 0, '분모 — 두 구독자 모두 서버 대역 추정 줄이 있다').toBe(true)
  expect(x.width, '★같은 층 — RED 를 받는 구독자도 끈 구독자와 같은 폭').toBe(y.width)
  expect(row.on.maxTarget, '★RED 를 받는 구독자의 서버 대역 추정이 끈 구독자의 80% 이상').toBeGreaterThanOrEqual(row.off.maxTarget * 0.8)
})
