// author: kodeholic (powered by Claude)
// ★손잡이가 브라우저 송신기에 실제로 걸린다 — `LocalTrack.setEncoding` 은 `setParameters` 값 반영 · 층(인코딩) 개수 불변(SD-KNOB-SET-ENCODING) ·
// `RemoteTrack.setVolume` 은 그 개인 오디오 요소의 볼륨에 걸린다(SD-API-REMOTE-TRACK-VOLUME).
import { test } from '@playwright/test'
import { Scope, ensureRoom, expect } from '../fixtures/scope.js'
import { TrackStat } from '../fixtures/delta.js'

const S = new Scope('encoding_knobs')
const ROOM = S.room()

test.afterEach(async () => { await S.teardown() })

interface Enc { rid: string | null; maxBitrate: number | null }
interface LTrack { id: string; kind: string }
const peerAudio = (t: TrackStat): boolean => t.kind === 'audio' && !t.id.startsWith('ptt-')

test('ENCKNOB-01 setEncoding 은 송신기 파라미터에 걸리고 층 개수는 그대로다', { annotation: { type: 'spec', description: 'SD-KNOB-SET-ENCODING · SD-API-LOCAL-TRACK-GET-STATS · SD-KNOB-GET-STATS①' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const b = await S.open(ctx, { userId: S.user('U01') })
  await b.call('join', ROOM, 'talk')
  await b.call('enableCamera', { simulcast: false })
  const cam = (await b.call<LTrack[]>('localTracks')).find((t) => t.kind === 'video')!
  const aud = await b.call<{ id: string }>('enableMic')
  await expect.poll(async () => (await b.call<{ kind: string; rows: string[] }[]>('localReports')).map((t) => [t.kind, [...new Set(t.rows)]]).sort(),
    { message: 'SD-API-LOCAL-TRACK-GET-STATS — 트랙마다 제 송신 행만 낸다(다른 트랙 행 0)' }).toEqual([['audio', ['audio']], ['video', ['video']]])
  const camBefore = (await b.call<Enc[] | null>('senderEncodings', cam.id))!
  expect(camBefore?.length, '판정 불가 — 송신기 인코딩을 읽어야 한다').toBeGreaterThan(0)

  expect(camBefore.some((e) => (e.maxBitrate ?? 0) > 300_000), '판정 불가 — 바꾸기 전 값이 이미 300000 이하면 반영을 못 가른다').toBe(true)
  await b.call('setEncoding', cam.id, { maxBitrate: 300_000 })
  const camAfter = (await b.call<Enc[] | null>('senderEncodings', cam.id))!
  expect(camAfter.length, 'SD-KNOB-SET-ENCODING — 층(인코딩) 개수 불변').toBe(camBefore.length)
  expect(camAfter.every((e) => e.maxBitrate !== null && e.maxBitrate <= 300_000), `SD-KNOB-SET-ENCODING — setParameters 값 반영(maxBitrate ≤ 300000 — 시뮬캐스트의 층별 값은 layers 손잡이 몫이라 단일 층 카메라로 잰다): ${JSON.stringify(camAfter)}`).toBe(true)

  await b.call('setEncoding', aud.id, { maxBitrate: 24_000 })
  const audAfter = (await b.call<Enc[] | null>('senderEncodings', aud.id))!
  expect(audAfter[0]?.maxBitrate, 'SD-KNOB-SET-ENCODING — 오디오 maxBitrate 값 반영').toBe(24_000)
})

test('REMVOL-01 개인 오디오 setVolume 은 그 트랙의 재생 볼륨에 걸린다', { annotation: { type: 'spec', description: 'SD-API-REMOTE-TRACK-VOLUME' } }, async ({ browser }) => {
  const ctx = await browser.newContext()
  await ensureRoom(ROOM)
  const a = await S.open(ctx, { userId: S.user('U02') })
  const b = await S.open(ctx, { userId: S.user('U03') })
  await a.call('join', ROOM, 'talk')
  await b.call('join', ROOM, 'talk')
  await b.call('enableMic')
  await expect.poll(async () => (await a.call<TrackStat[]>('trackStats')).find(peerAudio)?.packets ?? 0, { message: '사건 전에 소리가 흐른다' }).toBeGreaterThan(0)
  const id = (await a.call<TrackStat[]>('trackStats')).find(peerAudio)!.id
  const before = (await a.call<{ volumes: number[] }>('audioOut')).volumes

  await a.call('setRemoteVolume', id, 0.3)
  await expect.poll(async () => (await a.call<{ volumes: number[] }>('audioOut')).volumes.filter((v) => Math.abs(v - 0.3) < 1e-6).length,
    { message: 'SD-API-REMOTE-TRACK-VOLUME — 개인 오디오 setVolume(0.3) 이 그 요소 볼륨에 걸린다' }).toBe(1)
  expect((await a.call<{ volumes: number[] }>('audioOut')).volumes.length, '다른 요소는 그대로(요소 수 불변)').toBe(before.length)
})
