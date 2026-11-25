// author: kodeholic (powered by Claude)
// ★SD-KNOB-SWITCH-DEVICE — 마이크 장치를 바꿔도 송신 트랙은 `replaceTrack` 으로 갈아 끼우고 SSRC 는 그대로 · 듣는 사람의 소리는 이어진다(재협상 · 재등록 없음).
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('switch_device')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
interface Dev { deviceId: string; kind: string }

test('SWITCHDEV-01 마이크 장치를 바꿔도 송신 SSRC 는 그대로이고 듣는 쪽 소리는 이어진다', { annotation: { type: 'spec', description: 'SD-KNOB-SWITCH-DEVICE' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  const b = await S.open(ctx, { userId: S.user('U02') })
  await a.call('join', ROOM, 'talk')
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0, { message: '사건 전에 소리가 흐른다' }).toBeGreaterThan(0)

  const devs = (await b.call<Dev[]>('devices', 'audioinput')).filter((d) => d.deviceId && d.deviceId !== 'default')
  expect(devs.length, '판정 불가 — 바꿀 가짜 마이크가 둘 이상 있어야 한다').toBeGreaterThan(1)
  const before = await b.call<{ kind: string; ssrc: number | null; deviceId: string | null }[]>('localSsrcs')
  const ssrc0 = before.find((x) => x.kind === 'audio')?.ssrc
  expect(ssrc0, '판정 불가 — 사건 전 송신 SSRC 를 읽어야 한다').toBeTruthy()
  const p0 = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!

  await b.call('switchDevice', 'audioinput', devs[1]!.deviceId)
  await new Promise((r) => setTimeout(r, 2_500))

  const ssrc1 = (await b.call<{ kind: string; ssrc: number | null; deviceId: string | null }[]>('localSsrcs')).find((x) => x.kind === 'audio')?.ssrc
  expect(ssrc1, 'SD-KNOB-SWITCH-DEVICE — 장치를 바꿔도 송신 SSRC 불변(replaceTrack — 새 송신기가 아니다)').toBe(ssrc0)
  const dev1 = (await b.call<{ kind: string; ssrc: number | null; deviceId: string | null }[]>('localSsrcs')).find((x) => x.kind === 'audio')?.deviceId
  expect([dev1 === devs[1]!.deviceId, dev1 !== before.find((x) => x.kind === 'audio')?.deviceId], '판정 불가 — 장치가 실제로 바뀌었다(안 바뀌었으면 SSRC 불변은 아무것도 안 잰다)').toEqual([true, true])
  const p1 = (await a.call<TrackStat[]>('trackStats')).find((t) => t.id === p0.id)
  expect(p1, 'SD-KNOB-SWITCH-DEVICE — 듣는 쪽의 같은 트랙(재등록 없음)').toBeTruthy()
  expect((p1!.packets ?? 0) - (p0.packets ?? 0), 'SD-KNOB-SWITCH-DEVICE — 바꾼 뒤에도 소리가 계속 흐른다(Δ>0)').toBeGreaterThan(0)
})
