// author: kodeholic (powered by Claude)
// ★SDK 정의서 `trk.md` — 「남의 목소리 RTP 가 닿으면 SDK 가 재생한다(room.audio — 발언권 상태와 무관하게 들린다)」.
// 시험 항목서 `SD-API-ROOM-AUDIO`(방 오디오의 「화자 본인 슬롯 음소거 0」 — 남이 말하는 동안 그 방 슬롯 오디오가 SDK 에 의해 음소거되지 않는다 · 내가 대기 · 허가 · 거절 어느 상태든).
// 방 볼륨 · 뮤트가 재생에 걸리는지는 `audio_out.spec.ts` AUDIO-OUT-03 이 잰다 — 여기는 발언권 상태가 소리를 죽이지 않는 쪽이다.
import { test } from '@playwright/test'
import { roomPairFor } from '../fixtures/env.js'
import { Participant, Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { flowOf, TrackStat } from '../fixtures/delta.js'

const S = new Scope('slot_audio')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Ptt { phase: string }
interface AudioOut { count: number; playing: number; muted: number }
const slot = (t: TrackStat): boolean => t.id.startsWith('ptt-')
const ptt = (p: Participant): Promise<Ptt> => p.call<Ptt>('ptt', ROOM)

test('SLOTAUDIO-01 남이 말하는 동안 내가 대기든 허가 전이든 그 방 슬롯 오디오는 SDK 가 음소거하지 않는다', { annotation: { type: 'spec', description: 'SD-API-ROOM-AUDIO' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const speaker = await S.open(ctx, { userId: S.user('U01') })
  await speaker.call('join', ROOM, 'talk')
  const me = await S.open(ctx, { userId: S.user('U02') })
  await me.call('join', ROOM, 'talk')

  await speaker.call('press', ROOM)
  await expect.poll(() => ptt(speaker).then((s) => s.phase), { message: '화자의 허가가 난다' }).toBe('has_permission')

  // 상태 ① — 나는 그냥 듣는다(발언권 없음)
  const idle = await flowOf(me, slot)
  expect(idle!.packets, '판정 불가 — 슬롯이 실제로 흐른다').toBeGreaterThan(0)
  let out = await me.call<AudioOut>('audioOut')
  expect([out.count > 0, out.muted, out.playing > 0], 'SD-API-ROOM-AUDIO — 남이 말하는 동안(내 발언권 없음) 슬롯 오디오 음소거 0 · 재생 중').toEqual([true, 0, true])

  // 상태 ② — 나도 눌러 대기에 선다(남이 쥐고 있어 큐)
  await me.call('press', ROOM)
  await expect.poll(() => ptt(me).then((s) => s.phase), { message: '내 요청이 대기(또는 거절)로 간다', timeout: 10_000 }).not.toBe('has_permission')
  const waiting = await flowOf(me, slot)
  expect(waiting!.packets, '대기 중에도 남의 소리가 흐른다').toBeGreaterThan(0)
  out = await me.call<AudioOut>('audioOut')
  expect([out.muted, out.playing > 0], `SD-API-ROOM-AUDIO — 내가 ${(await ptt(me)).phase} 인 동안에도 슬롯 오디오 음소거 0 · 재생 중`).toEqual([0, true])
})

test('SLOTKEY-01 화자가 있으면 그 방의 「말하는 중」 표시가 비지 않고 · 다른 방에는 안 뜬다', { annotation: { type: 'spec', description: 'C-sym-RULE-FLR-ROOM-KEY-3' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  const [R1, R2] = await roomPairFor('slotkey', 'same')
  await ensureRoom(R1)
  await ensureRoom(R2)
  const speaker = await S.open(ctx, { userId: S.user('U03') })
  await speaker.call('join', R1, 'talk')
  const me = await S.open(ctx, { userId: S.user('U04') })
  await me.call('join', R1, 'listen')
  await me.call('join', R2, 'listen')

  await speaker.call('press', R1)
  await expect.poll(() => me.call<string | null>('speaker', R1), { message: 'C-sym-RULE-FLR-ROOM-KEY-3 — 화자가 있는 동안 「말하는 중」 표시가 비어 있지 않다(그 방 키로)', timeout: 10_000 }).toBe(S.user('U03'))
  expect(await me.call<string | null>('speaker', R2), '다른 방의 표시에는 안 뜬다(방 키가 갈린다)').toBeNull()
  await speaker.call('release', R1)
  await expect.poll(() => me.call<string | null>('speaker', R1), { message: '놓으면 표시가 비는 것이 대조다(늘 차 있지 않다)' }).toBeNull()
})
