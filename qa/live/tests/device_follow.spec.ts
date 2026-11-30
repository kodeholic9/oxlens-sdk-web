// author: kodeholic (powered by Claude)
// ★OS 기본의 별칭(default)으로 잡힌 자동 마이크는 그 kind 장치가 빠지면 다시 잡는다(SDK:RULE-SRC-DEVICE-WATCH 「자동 · 기본 되돌아감」).
//   Android Chrome 은 마이크를 열 때 통화 경로를 정하므로 다시 잡지 않으면 블루투스가 빠진 뒤 스피커로 못 돌아온다 — 그 귀 판정은 폰 실기 몫이다.
//   3층의 몫 — 실 브라우저가 장치를 고르지 않은 마이크를 정말 별칭(default)으로 보고하는지 · 다시 잡은 마이크가 같은 송신기로 흐르는지.
//   장치 꽂기 · 빼기는 흉내다(qa.fakeDevice — 표준 enumerateDevices · devicechange · asDefault 면 별칭 항목이 그 장치를 가리킨다). 판정 갈래 · 기준 목록 · cold 저장은 1층(test/pub.test.ts)이 본다.
//   ★DEVFOLLOW-02 — 기본이 아닌 장치가 빠지면(별칭이 가리키는 장치 그대로) 말하는 마이크를 다시 잡지 않는다. 실 Chromium 가짜 장치의 별칭(Fake Default Audio Input)은
//   제 groupId 를 들어 가리키는 실제 장치가 없다(20261130 실측) — 그 꼴은 「가를 정보 없음」이라 줄어듦으로 다시 잡는다. 그래서 별칭이 가리키는 꼴은 asDefault 흉내로 세운다.
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { flowOf, TrackStat } from '../fixtures/delta.js'

const S = new Scope('device_follow')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Cap { id: string; kind: string; owner: string; readyState: string | null; deviceId: string | null; capture: string | null }
const BT = { kind: 'audioinput', deviceId: 'qa-bt-headset', label: 'Bluetooth headset', groupId: 'qa-bt' }
const USB = { kind: 'audioinput', deviceId: 'qa-usb-mic', label: 'USB mic', groupId: 'qa-usb' }
const HEADSET = { kind: 'audioinput', deviceId: 'qa-headset', label: 'Headset', groupId: 'qa-hs' }
interface Raw { deviceId: string; kind: string; label: string; groupId: string }

test('DEVFOLLOW-01 기본 별칭으로 잡힌 자동 마이크는 블루투스가 빠지면 다시 잡고(같은 송신기) 받는 쪽 소리가 이어진다', { annotation: { type: 'spec', description: 'K-sym-RULE-SRC-DEVICE-WATCH-1①④ · SDK:RULE-SRC-DEVICES' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U01') })
  await a.call('join', ROOM, 'talk')
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  const mine = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')
  await expect.poll(() => a.call<TrackStat[]>('trackStats').then((s) => s.filter(mine).length), { message: '판정 불가 — 상대 오디오가 붙는다' }).toBe(1)
  const micOf = async () => (await b.call<Cap[]>('localCapture')).find((t) => t.kind === 'audio')!

  const c0 = await micOf()
  expect([c0.owner, c0.deviceId], 'K-sym-RULE-SRC-DEVICE-WATCH-1④ — 장치를 고르지 않은 SDK 마이크는 OS 기본의 별칭(default)으로 잡힌다(실 Chromium getSettings)').toEqual(['sdk', 'default'])

  // 블루투스가 붙는다 — 자동 모드는 늘어난 장치를 따라 다시 잡는다(있던 동작)
  await b.call('fakeDevice', BT, true, { asDefault: true })
  await expect.poll(async () => (await micOf()).capture, { timeout: 10_000, message: '판정 불가 — 장치가 늘면 자동 마이크를 다시 잡는다' }).not.toBe(c0.capture)
  const c1 = await micOf()

  // 블루투스가 빠진다 — 별칭은 목록에 남아 「사라짐」이 아니다 · OS 기본이 되돌아가 별칭이 가리키는 장치가 바뀌었으니 다시 잡아야 한다
  await b.call('fakeDevice', BT, false)
  await expect.poll(async () => (await micOf()).capture, { timeout: 10_000, message: 'K-sym-RULE-SRC-DEVICE-WATCH-1① — 기본 별칭으로 잡힌 자동 마이크는 그 kind 장치가 빠지면 다시 잡는다' }).not.toBe(c1.capture)
  const c2 = await micOf()
  expect([c2.readyState, c2.deviceId, c2.owner], 'K-sym-RULE-SRC-DEVICE-WATCH-1① — 다시 잡은 마이크는 산 별칭(default) · 소유 sdk').toEqual(['live', 'default', 'sdk'])
  const flow = await flowOf(a, mine)
  expect(flow?.packets ?? 0, 'K-sym-RULE-SRC-DEVICE-WATCH-1① — 다시 잡은 뒤 받는 쪽 소리가 이어진다(같은 송신기 · 재협상 없음)').toBeGreaterThan(0)
})

test('DEVFOLLOW-02 기본이 아닌 입력 장치가 빠지면(별칭이 가리키는 장치 그대로) 기본 별칭 마이크를 다시 잡지 않는다', { annotation: { type: 'spec', description: 'K-sym-RULE-SRC-DEVICE-WATCH-5① · SDK:RULE-SRC-DEVICE-WATCH' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const b = await S.open(ctx, { userId: S.user('U02') })
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  const micOf = async () => (await b.call<Cap[]>('localCapture')).find((t) => t.kind === 'audio')!
  expect((await micOf()).deviceId, '판정 불가 — 장치를 고르지 않은 SDK 마이크는 별칭(default)으로 잡힌다').toBe('default')

  // 헤드셋이 붙고 OS 기본이 그리로 옮긴다 — 별칭 항목이 헤드셋을 가리킨다(데스크톱 Chrome 꼴 · 실 Chromium 가짜 장치의 별칭은 제 groupId 를 들어 가리키는 장치가 없다)
  const c0 = await micOf()
  await b.call('fakeDevice', HEADSET, true, { asDefault: true })
  await expect.poll(async () => (await micOf()).capture, { timeout: 10_000, message: '판정 불가 — 장치가 늘면 자동 마이크를 다시 잡는다' }).not.toBe(c0.capture)
  const raw = await b.call<Raw[]>('rawDevices', 'audioinput')
  const alias = raw.find((d) => d.deviceId === 'default')
  expect([alias?.groupId, raw.some((d) => d.deviceId === HEADSET.deviceId)], '판정 불가 — 별칭이 같은 groupId 의 실제 장치(헤드셋)를 가리킨다').toEqual([HEADSET.groupId, true])

  // 기본이 아닌 USB 마이크가 붙는다 — 자동 모드는 늘어난 장치를 따라 다시 잡는다(있던 동작 · 별칭은 그대로)
  const c1 = await micOf()
  await b.call('fakeDevice', USB, true)
  await expect.poll(async () => (await micOf()).capture, { timeout: 10_000, message: '판정 불가 — 장치가 늘면 자동 마이크를 다시 잡는다' }).not.toBe(c1.capture)
  const c2 = await micOf()

  // USB 가 빠진다 — 별칭이 가리키는 장치(헤드셋)는 그대로다 · 목록 읽기가 같은 견줌 줄 뒤에 서므로 그 처리가 끝난 뒤에 본다
  await b.call('fakeDevice', USB, false)
  await b.call('devices', 'audioinput')
  const c3 = await micOf()
  expect([c3.capture, c3.readyState], 'K-sym-RULE-SRC-DEVICE-WATCH-5① — 기본이 아닌 장치가 빠져도 말하는 마이크를 다시 잡지 않는다(같은 캡처 트랙 · 산 채)').toEqual([c2.capture, 'live'])
})
