// author: kodeholic (powered by Claude)
// SDK:RULE-PLAT-WEB-MIC-FIRST — 받는 소리보다 마이크를 먼저(웹 전용 필드 micFirst · media.leadMic) 1층.
// 재생 요소가 재생을 시작하는 순간에 산 마이크 입력이 몇인지 · SDK 마이크가 선 뒤 앞 마이크를 닫는 차례(입력 0 틈 없음)를 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · 가짜 navigator(test/_pub) · 가짜 문서(이 파일 — 재생 요소의 play 를 센다).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tick } from './_ws.js'
import { SA, up, linkOf, enter, fakeTrack, type Rig, type FakeTrack } from './_rig.js'
import { nav, live, wire, settlePublish, type X } from './_pub.js'
import { Op, type TrackEntry, type MlineEntry } from '../src/internal/wire/ws.js'

const slotOf = (room: string): TrackEntry => ({ type: 'slot', room_id: room, track_id: `ptt-${room}-audio`, kind: 'audio' })
const row = (mid: string, track_id: string, room_id: string): MlineEntry => ({ mid, kind: 'audio', pt: 111, codec: 'opus', ssrc: 2147480000 + Number(mid), stream_id: `ox-m${mid}`, track_id, room_id })

/** 지금 산 마이크 입력 수 — 가짜 getUserMedia 가 낸 음성 트랙 가운데 멈추지 않은 것 */
const liveMics = (): number => nav.gum.filter((g) => g.kind === 'audio' && g.track.readyState === 'live').length

/** 가짜 문서 — 재생 요소가 play 를 부를 때마다 그 순간의 산 입력 수를 적는다 */
function fakeDoc(): { plays: number[]; restore(): void } {
  const plays: number[] = []
  const g = globalThis as unknown as Record<string, unknown>
  g['document'] = { addEventListener() { /* 없다 */ }, removeEventListener() { /* 없다 */ }, createElement: () => { const el = { attrs: {} as Record<string, string>, muted: false, volume: 1, srcObject: null as unknown, autoplay: false, isConnected: false, setAttribute(k: string, v: string) { el.attrs[k] = v }, pause() { /* 없다 */ }, remove() { /* 없다 */ }, play() { plays.push(liveMics()); return Promise.resolve() } }; return el } }
  g['MediaStream'] = class { constructor(readonly ts: unknown[]) {} getAudioTracks(): unknown[] { return this.ts } }
  return { plays, restore: () => { delete g['document']; delete g['MediaStream'] } }
}

/** 방 r1 에 들어가 무전 슬롯 오디오를 받는다 — 첫 디코딩 프레임(unmute)이 재생을 연다 */
async function joinWithSlot(o: Record<string, unknown>): Promise<{ r: Rig; x: X; a: FakeTrack }> {
  const r = await up({ silenceWindowMs: 20, ...o })
  live.push(r)
  linkOf(r, SA)
  const a = fakeTrack('audio')
  r.peers.get(SA.sfu_id)!.rx.set('0', { track: a, getStats: async () => new Map() })
  const room = await enter(r, 'r1', { mode: 'talk', pub: 'r1', tracks: [slotOf('r1')], mlines: [row('0', 'ptt-r1-audio', 'r1')] })
  const log: string[] = []
  const peer = wire(r, SA, log)
  return { r, x: { r, room, peer, log }, a }
}

const mf = (r: Rig): string[] => r.trace.filter((t) => t.label === 'SDK.mic_first').map((t) => `${t.to}:${t.cause}`)

test('SDK:RULE-PLAT-WEB-MIC-FIRST — micFirst 면 받는 소리 재생이 시작되는 순간 마이크 입력이 열려 있고 · SDK 마이크가 선 뒤에 앞 마이크를 닫는다(입력 0 틈 없음)', async () => {
  const d = fakeDoc()
  try {
    const { r, x, a } = await joinWithSlot({ micFirst: true })
    assert.equal(r.c.media.leadMic !== null, true, 'SDK:RULE-PLAT-WEB-MIC-FIRST — 입장 뒤 앞 마이크를 쥐고 있다(media.leadMic)')
    a.unmute()
    await tick()
    assert.ok(d.plays.length > 0, '받는 소리 재생 요소가 재생을 열었다')
    assert.ok(Math.min(...d.plays) >= 1, `K-sym-RULE-PLAT-WEB-MIC-FIRST-1① — SDK:RULE-PLAT-WEB-MIC-FIRST · 재생을 여는 순간 산 마이크 입력 ≥ 1(재생 때 입력 ${d.plays.join(',')})`)
    // SDK 반이중 마이크(미리 데우기) — 새 입력이 열린 뒤 앞 마이크를 닫는다 · 닫는 순간의 산 입력 수를 잰다(앞 마이크 자신 포함)
    const lead = nav.gum.find((g) => g.kind === 'audio')!.track
    const stopLead = lead.stop.bind(lead)
    let atClose = -1
    lead.stop = () => { atClose = liveMics(); stopLead() }
    const p = x.room.ptt.enable()
    await settlePublish(x, 't-half')
    await p
    const audio = nav.gum.filter((g) => g.kind === 'audio')
    assert.equal(audio.length, 2, '음성 획득 둘 — 앞 마이크 · SDK 반이중 마이크')
    assert.deepEqual([audio[0]!.track.stops, audio[1]!.track.readyState, liveMics(), r.c.media.leadMic], [1, 'live', 1, null], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-3① — SDK:RULE-PLAT-WEB-MIC-FIRST · SDK 마이크가 서면 앞 마이크를 닫는다(산 입력은 SDK 마이크 하나)')
    assert.equal(atClose, 2, 'K-sym-RULE-PLAT-WEB-MIC-FIRST-2 — SDK:RULE-PLAT-WEB-MIC-FIRST · 앞 마이크를 닫는 순간 새 입력이 이미 열려 있다(입력 0 틈 없음)')
    assert.deepEqual(mf(r), ['opened:join', 'closed:acquire'], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-2 — SDK:RULE-PLAT-WEB-MIC-FIRST · 진단 전이 SDK.mic_first 열림(입장) · 닫힘(획득 — 새 입력이 연 뒤)')
    assert.equal(audio[0]!.c.channelCount, 1, 'SDK:RULE-PLAT-WEB-MIC-FIRST — 앞 마이크 제약은 반이중(ptt) 캡처와 같다')
  } finally { d.restore() }
})

test('SDK:RULE-PLAT-WEB-MIC-FIRST — 기본(끔)이면 앞 마이크가 없다 · 받는 소리가 입력 없이 재생된다(SDK 는 플랫폼마다 다르게 굴지 않는다)', async () => {
  const d = fakeDoc()
  try {
    const { r, a } = await joinWithSlot({})
    a.unmute()
    await tick()
    assert.deepEqual([r.c.media.leadMic, nav.gum.filter((g) => g.kind === 'audio').length, Math.max(...d.plays)], [null, 0, 0], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-1② — SDK:RULE-PLAT-WEB-MIC-FIRST · 기본 false: 입장이 마이크를 열지 않는다')
    assert.deepEqual(mf(r), [], 'SDK.mic_first 전이 없음')
  } finally { d.restore() }
})

test('SDK:RULE-PLAT-WEB-MIC-FIRST — 들어가 있는 방이 없어지면(마지막 leave) 앞 마이크를 닫는다 · close() 도', async () => {
  const { r, x } = await joinWithSlot({ micFirst: true })
  const lead = nav.gum.find((g) => g.kind === 'audio')!
  assert.equal(lead.track.readyState, 'live')
  const p = x.room.leave()
  await tick()
  r.ws.answer(r.ws.last(Op.ROOM_LEAVE), {})
  await p.catch(() => undefined)
  await tick()
  assert.deepEqual([lead.track.stops, r.c.media.leadMic, mf(r).at(-1)], [1, null, 'closed:no_room'], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-3② — SDK:RULE-PLAT-WEB-MIC-FIRST · 마지막 방을 나가면 앞 마이크를 닫는다')
  const r2 = (await joinWithSlot({ micFirst: true })).r
  const lead2 = nav.gum.filter((g) => g.kind === 'audio').at(-1)!
  await r2.c.close()
  // close() 는 방을 먼저 거둔다 — 닫는 까닭은 no_room(방 없음)이 먼저 선다 · 어느 쪽이든 닫힘 하나
  assert.deepEqual([lead2.track.stops, r2.c.media.leadMic, mf(r2).filter((m) => m.startsWith('closed:')).length], [1, null, 1], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-3② — SDK:RULE-PLAT-WEB-MIC-FIRST · close() 가 앞 마이크를 닫는다')
})

test('SDK:RULE-PLAT-WEB-MIC-FIRST — 앞 마이크를 못 열면 입장은 그대로 간다(로그 · 전이 open_failed)', async () => {
  nav.failKind = 'audio'
  const { r } = await joinWithSlot({ micFirst: true })
  assert.deepEqual([r.c.media.leadMic, mf(r)], [null, ['closed:open_failed']], 'K-sym-RULE-PLAT-WEB-MIC-FIRST-1③ — SDK:RULE-PLAT-WEB-MIC-FIRST · 권한 · 장치 실패여도 입장 성공 · 앞 마이크 없음')
})
