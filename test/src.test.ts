// author: kodeholic (powered by Claude)
// SDK:RULE-SRC-DEVICES · SDK:IMPL-SRC-BLOCKS — 소스 · 장치(SRC — 가로지르는 것) 1층. 장치 목록 · 브라우저 손잡이 맵핑표 가운데 발행(PUB) 시험 밖에 남은 칸(목록 · 발행 구조 · duplex · 레이어)을 단위(SD-API-MEDIA-DEVICES-LIST · SD-KNOB-*)마다 잰다.
// 브라우저 없이 — 가짜 WebSocket(test/_ws) · 가짜 navigator · 가짜 발행 PeerLink(test/_pub) · ★진짜 PeerLink(internal/link/transport) 위에 가짜 RTCPeerConnection(이 파일).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tick, when, FakeWS } from './_ws.js'
import { DEFAULTS } from '../src/domain/gen/sdk_defaults.js'
import { SA, up, linkOf, enter, drain, fakeTrack, BIND_OK, type Rig } from './_rig.js'
import { createClient } from '../src/index.js'
import { nav, dev, pubUp, mic, settlePublish, answerLast, pubReqs, live, type FT } from './_pub.js'
import { PUB_OFFER, SC, ROWS } from './_fixtures.js'
import { Op, type TrackEntry, type MlineEntry } from '../src/internal/wire/ws.js'
import { PeerLink } from '../src/internal/link/transport.js'
import { simulcastSendExt, simulcastAnswerFault, parse as parseSdp } from '../src/internal/link/sdp.js'
import type { Logger } from '../src/platform/log.js'

// ══ 가짜 RTCPeerConnection — platform/webrtc.createPeerConnection 이 부르는 전역 ════════════════════

type Desc = { type: string; sdp?: string }
interface Tr { mid: string | null; direction: string; kind: string; init: { direction?: string; sendEncodings?: unknown[] } | null; sender: object; receiver: { track: unknown } }

class FakePC {
  static made: FakePC[] = []
  iceConnectionState = 'new'
  signalingState = 'stable'
  localDescription: Desc | null = null
  remoteDescription: Desc | null = null
  oniceconnectionstatechange: (() => void) | null = null
  ontrack: (() => void) | null = null
  sctp = null
  /** addTransceiver 로 SDK 가 만든 것(init 을 남긴다) · 서버 offer 로 브라우저가 만든 것(init null) */
  readonly trs: Tr[] = []
  constructor() { FakePC.made.push(this) }
  createDataChannel(): object { return { readyState: 'connecting', close: () => undefined } }
  addTransceiver(kind: string, init: { direction?: string; sendEncodings?: unknown[] }): Tr {
    const t: Tr = { mid: null, direction: init.direction ?? 'sendrecv', kind, init: { ...init }, sender: {}, receiver: { track: fakeTrack(kind) } }
    this.trs.push(t)
    return t
  }
  getTransceivers(): Tr[] { return this.trs }
  async createOffer(): Promise<Desc> { return { type: 'offer', sdp: PUB_OFFER } }
  async createAnswer(): Promise<Desc> { return { type: 'answer', sdp: this.remoteDescription?.sdp ?? '' } }
  async setLocalDescription(d: Desc): Promise<void> {
    if (d.type === 'rollback') { this.signalingState = 'stable'; return }
    this.localDescription = d
    // 브라우저는 로컬 offer 를 적용하며 트랜시버에 mid 를 매긴다(만든 차례)
    if (d.type === 'offer') this.trs.forEach((t, i) => { if (t.mid === null) t.mid = String(i) })
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'
  }
  async setRemoteDescription(d: Desc): Promise<void> {
    this.remoteDescription = d
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'
    if (d.type !== 'offer') return
    // 서버(합성) offer 의 새 절마다 브라우저가 트랜시버를 만든다(recvonly 로 — 보내기 방향은 SDK 가 고친다)
    let kind = ''
    for (const l of (d.sdp ?? '').split('\r\n')) {
      if (l.startsWith('m=')) kind = l.slice(2).split(' ')[0]!
      const mid = l.startsWith('a=mid:') ? l.slice(6) : null
      if (mid !== null && kind !== 'application' && !this.trs.some((t) => t.mid === mid)) this.trs.push({ mid, direction: 'recvonly', kind, init: null, sender: {}, receiver: { track: fakeTrack(kind) } })
    }
  }
  async getStats(): Promise<Map<string, unknown>> { return new Map() }
  close(): void { this.signalingState = 'closed' }
}
;(globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC

const log: Logger = { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as Logger
const LOW_FIRST = [{ rid: 'l', scaleResolutionDownBy: 2, maxBitrate: 250000 }, { rid: 'h', scaleResolutionDownBy: 1, maxBitrate: 1650000 }]

async function rig(): Promise<Rig> { const r = await up(); live.push(r); return r }

// ══ 장치 목록(SDK:RULE-SRC-DEVICES) ═════════════════════════════════════════════════════════════════

test('SD-API-MEDIA-DEVICES-LIST — 권한 전엔 label 이 빈 문자열(브라우저 사실 그대로) · groupId 칸이 있다 · requestPermissions 가 프롬프트(획득)를 띄운 뒤 목록 · \'default\' 는 groupId 로 실제 장치에 정규화', async () => {
  const pre = [dev('audioinput', '', '', ''), dev('videoinput', '', '', ''), dev('audiooutput', '', '', '')]
  const post = [
    dev('audioinput', 'default', 'Default - Headset Mic', 'g-head'), dev('audioinput', 'mic-int', 'Built-in Mic', 'g-int'), dev('audioinput', 'mic-head', 'Headset Mic', 'g-head'),
    dev('audiooutput', 'default', 'Default - Headset', 'g-head'), dev('audiooutput', 'spk-int', 'Built-in Speaker', 'g-int'), dev('audiooutput', 'spk-head', 'Headset', 'g-head'),
    dev('videoinput', 'cam-1', 'FaceTime', 'g-cam'),
  ]
  const md = (globalThis.navigator as unknown as { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } }).mediaDevices
  const gum = md.getUserMedia
  let prompts = 0
  md.getUserMedia = async (c) => { prompts += 1; nav.devices = post; return gum(c) }
  try {
    nav.devices = pre
    const r = await rig()
    const before = await r.c.media.devices.list()
    assert.deepEqual([before.length, prompts], [3, 0], '권한 전 — 프롬프트 없이 목록')
    assert.ok(before.every((d) => d.label === '' && 'groupId' in d && typeof d.groupId === 'string'), 'SD-API-MEDIA-DEVICES-LIST — 권한 전 label \'\' · groupId 칸 있음')
    const after = await r.c.media.devices.list({ requestPermissions: true })
    assert.equal(prompts, 1, 'SD-API-MEDIA-DEVICES-LIST — requestPermissions 가 프롬프트(획득 하나)를 띄운다')
    assert.ok(after.every((d) => d.label !== '' && d.groupId !== ''), 'SD-API-MEDIA-DEVICES-LIST — 권한 뒤 label · groupId 가 있다')
    assert.deepEqual(after.map((d) => `${d.kind}:${d.deviceId}`), ['audioinput:mic-head', 'audioinput:mic-int', 'audiooutput:spk-head', 'audiooutput:spk-int', 'videoinput:cam-1'], 'SD-API-MEDIA-DEVICES-LIST — \'default\' 는 같은 groupId 의 실제 장치로(겹친 것은 하나 · OS 기본이 앞)')
    const mics = await r.c.media.devices.list({ kind: 'audioinput' })
    assert.deepEqual(mics.map((d) => d.deviceId), ['mic-head', 'mic-int'], 'kind 로 거른다')
  } finally { md.getUserMedia = gum }
})

// ══ 브라우저 손잡이(SDK:IMPL-SRC-BLOCKS) ═════════════════════════════════════════════════════════════

test('SD-KNOB-PUBLISH — sendEncodings 는 addTransceiver 때(낮은 품질부터 — 앱이 다른 차례로 줘도) · 같은 kind · 구조의 쉬는 자리 재활용 · 없으면 1pc 는 합성 offer 로 절을 더하고 브라우저가 만든 트랜시버를 보내기로', async () => {
  // SDK 가 만드는 레이어 차례 — 기본값 · 앱이 거꾸로 준 레이어 모두 l → h
  const x = await pubUp()
  const cam = x.r.c.media.enableCamera({ simulcast: true, encoding: { layers: [...LOW_FIRST].reverse() } } as never)
  await settlePublish(x, 't-cam'); await cam
  const encs = x.peer.slots[0]!.encodings as { rid: string }[]
  assert.deepEqual(encs.map((e) => e.rid), ['l', 'h'], 'SD-KNOB-PUBLISH — 앱이 h → l 로 줘도 sendEncodings 는 낮은 품질부터')
  // 2pc — 진짜 PeerLink: 구조(sendEncodings)는 addTransceiver 때 · 재활용
  FakePC.made.length = 0
  const p2 = new PeerLink('2pc', SC, 'minptime=10;useinbandfec=1', log)
  const pc = FakePC.made[0]!
  const room = { name: 'H264' }
  const sim = p2.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.deepEqual(pc.trs.map((t) => [t.kind, t.init?.direction, (t.init?.sendEncodings as { rid: string }[] | undefined)?.map((e) => e.rid)]), [['video', 'sendonly', ['l', 'h']]], 'SD-KNOB-PUBLISH — 시뮬캐스트 구조는 addTransceiver({sendEncodings}) 때 · 낮은 품질부터')
  const single = p2.acquireSlot('video', false, [], room, '')
  assert.equal(pc.trs[1]!.init?.sendEncodings, undefined, '단일 레이어는 sendEncodings 없이')
  p2.releaseSlot(single)
  const again = p2.acquireSlot('video', false, [], room, '')
  assert.deepEqual([again === single, pc.trs.length], [true, 2], 'SD-KNOB-PUBLISH — 같은 kind · 같은 구조의 쉬는 자리를 되쓴다(addTransceiver 0)')
  p2.releaseSlot(sim)
  p2.acquireSlot('video', false, [], room, '')
  assert.equal(pc.trs.length, 3, 'SD-KNOB-PUBLISH — 구조가 다르면(시뮬캐스트 ↔ 단일) 재활용 불가 — 새 트랜시버')
  p2.releaseSlot(again)
  const vp8 = p2.acquireSlot('video', false, [], { name: 'VP8' }, '')
  assert.deepEqual([vp8 === again, pc.trs.length], [false, 4], 'SDK:RULE-SRC-PROFILE 발행 자리 — 코덱이 다르면(H264 자리 · VP8 트랙) 되쓰지 않는다 — 새 트랜시버 · 새 mid(같은 mid 로 다른 코덱 이름이 가면 서버에 남은 옛 발행과 1006 — 202612/20261214b M1)')
  p2.releaseSlot(vp8)
  assert.equal(p2.acquireSlot('video', false, [], { name: 'vp8' }, ''), vp8, 'SDK:RULE-SRC-PROFILE 발행 자리 — 같은 코덱(이름은 대소문자 무관)이면 되쓴다')
  p2.close()
  // 1pc — 첫 협상(audio 1 + video 1) 뒤 맞는 자리가 없으면 합성 offer 로 절을 더한다
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  const pc1 = FakePC.made[0]!
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  const adds = pc1.trs.filter((t) => t.init !== null).length
  const first = p1.acquireSlot('video', false, [], room, '')
  assert.equal(first.transceiver, pc1.trs[1] as unknown as RTCRtpTransceiver, 'SD-KNOB-PUBLISH — 1pc 첫 카메라는 첫 협상의 video 절에 붙는다(재활용)')
  const extra = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.equal(pc1.trs.filter((t) => t.init !== null).length, adds, 'SD-KNOB-PUBLISH — 1pc 는 addTransceiver 를 부르지 않는다')
  assert.equal((await p1.negotiate()).ok, true)
  const made = pc1.trs.find((t) => t.init === null && t.mid === extra.mid)
  assert.ok(made, `SD-KNOB-PUBLISH — 합성 offer 의 새 절(mid ${extra.mid})에 브라우저가 트랜시버를 만들었다`)
  assert.deepEqual([extra.transceiver === (made as unknown as RTCRtpTransceiver), made!.direction], [true, 'sendonly'], 'SD-KNOB-PUBLISH — 그 트랜시버를 SDK 가 보내기(sendonly)로 돌린다')
  p1.close()
})

test('C-sym-RULE-LINK-SDP-1PC-1①③⑤ — 1pc 에서 발행 슬롯이 늘면 합성 offer 의 절이 정확히 +1 · 무관한 절은 글자 단위로 그대로 · 슬롯을 비워도 절은 줄지 않고 그 절만 inactive 가 된다', async () => {
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  const pc1 = FakePC.made[0]!
  const offers: string[] = []
  const orig = pc1.setRemoteDescription.bind(pc1)
  pc1.setRemoteDescription = async (d: Desc) => { if (d.type === 'offer') offers.push(d.sdp ?? ''); return orig(d) }
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  const room = { name: 'H264' }
  p1.acquireSlot('video', false, [], room, '')
  assert.equal((await p1.negotiate()).ok, true)
  const extra = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.equal((await p1.negotiate()).ok, true)
  const sections = (sdp: string): string[] => sdp.split(/\r\n(?=m=)/).slice(1).map((x) => x.replace(/\r\n$/, ''))
  const [a, b] = [sections(offers.at(-2)!), sections(offers.at(-1)!)]
  assert.ok(a.length >= 2 && offers.length >= 2, '판정 불가 — 슬롯을 늘리기 전 · 후 합성 offer 가 있어야 한다')
  assert.equal(b.length, a.length + 1, 'C-sym-RULE-LINK-SDP-1PC-1⑤ — 슬롯 증설은 합성 offer 의 발행 절을 정확히 +1')
  assert.deepEqual(b.slice(0, a.length), a, 'C-sym-RULE-LINK-SDP-1PC-1① — 무관한 절(오디오 · 비디오 · 기존 절)은 직전 확정본과 글자 단위로 같다(mid · PT · extmap · ICE 자격)')
  assert.match(b[a.length]!, /a=recvonly/, 'C-sym-RULE-LINK-SDP-1PC-1⑤ — 새 절은 발행 절이다(합성 offer 는 서버 쪽 방향 recvonly — 브라우저는 보낸다)')
  p1.releaseSlot(extra)
  assert.equal((await p1.negotiate()).ok, true)
  const c = sections(offers.at(-1)!)
  assert.equal(c.length, b.length, 'C-sym-RULE-LINK-SDP-1PC-1③ — 슬롯을 비워도(쉬는 자리로 돌림) 절은 줄지 않는다(m-line 제거 0)')
  assert.deepEqual(c, b, 'C-sym-RULE-LINK-SDP-1PC-1① — 자리만 돌릴 때는 모든 절이 직전 확정본과 글자 단위로 같다')
  const again = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  p1.deactivate(again)
  assert.equal((await p1.negotiate()).ok, true)
  const d = sections(offers.at(-1)!)
  assert.equal(d.length, b.length, 'C-sym-RULE-LINK-SDP-1PC-1③ — 서버가 발행을 지워도(deactivate) 절은 줄지 않는다(m-line 제거 0)')
  assert.deepEqual(d.slice(0, a.length), a, 'C-sym-RULE-LINK-SDP-1PC-1① — 지울 때도 무관한 절은 글자 단위로 같다')
  assert.match(d[a.length]!, /a=inactive/, 'C-sym-RULE-LINK-SDP-1PC-1③ — 서버가 지운 발행의 절은 inactive 로 비워 둔다')
  p1.close()
})

test('SD-KNOB-SET-DUPLEX — setDuplex 의 손잡이는 wire 만(TRACK_SET{duplex} 하나) · 그 호출이 부르는 브라우저 손잡이 0(sender · track 그대로 — 응답 뒤 게이트 · 프로필은 그 표 칸의 몫)', async () => {
  const x = await pubUp()
  const t = await mic(x)
  const s = x.peer.slots[0]!.transceiver.sender
  const dev0 = t.mediaStreamTrack as unknown as FT
  const before = { sent: x.r.ws.sent.length, replaced: s.replaced.length, params: s.params.length, applied: dev0.applied.length, enabled: dev0.enabled, assembled: x.peer.assembled, slots: x.peer.slots.length, pubs: pubReqs(x).length }
  const d = t.setDuplex('half'); await tick()
  assert.deepEqual(x.r.ws.frames().slice(before.sent).filter((f) => f.kind === 'request').map((f) => [f.op, f.body]), [[Op.TRACK_SET, { room_id: 'r1', join_id: 'j-r1', track_id: 't-mic', duplex: 'half' }]], 'SD-KNOB-SET-DUPLEX① — 응답 전 wire 는 TRACK_SET{duplex} 하나')
  assert.deepEqual([s.replaced.length, s.params.length, dev0.applied.length, dev0.enabled, x.peer.assembled], [before.replaced, before.params, before.applied, before.enabled, before.assembled], 'SD-KNOB-SET-DUPLEX① — 응답 전 브라우저 손잡이 0(replaceTrack · setParameters · applyConstraints · enabled · 재협상)')
  answerLast(x, Op.TRACK_SET, { ssrc: 1000, duplex: 'half' }); await d
  assert.deepEqual([s.replaced.at(-1), dev0.enabled, t.core.gateOpen, x.peer.assembled], [null, true, false, before.assembled], 'SD-KNOB-SET-DUPLEX② — 응답 뒤(위 입구 setDuplexRes) SDK:RULE-PUB-DUPLEX-SWITCH — 게이트 닫힘(replaceTrack(null)) · enabled=true · 재협상 0')
  assert.equal(pubReqs(x).length, 1, '재발행 0')
  assert.deepEqual([pubReqs(x).length, x.peer.slots.length, x.peer.deactivated.length], [before.pubs, before.slots, 0], 'C-sym-R-PUB-SET-SYMPTOMS-2 — duplex 전환은 PUBLISH_TRACKS 우회 0 · 트랜시버 수 불변(새 자리 0 · 내린 자리 0)')
})

test('SD-KNOB-SET-LAYER — setLayer 의 손잡이는 wire 만(SUBSCRIBE_LAYER) · 수신 트랜시버 · 트랙 · 협상에 손대지 않는다', async () => {
  const r = await rig()
  linkOf(r, SA)
  const touched: string[] = []
  const track = fakeTrack('video')
  const receiver = new Proxy({ track, getStats: async () => new Map() } as Record<string, unknown>, {
    get: (o, k) => { if (typeof o[k as string] === 'function') touched.push(`call:${String(k)}`); return o[k as string] },
    set: (o, k, v) => { touched.push(`set:${String(k)}`); o[k as string] = v; return true },
  })
  r.peers.get('sfu-a')!.rx.set('0', receiver as never)
  const tr: TrackEntry = { type: 'individual', room_id: 'r1', track_id: 't2', kind: 'video', user_id: 'u2', scalability: 'L3T3' }
  const row: MlineEntry = { mid: '0', kind: 'video', ssrc: 2147480000, stream_id: 'ox-m0', track_id: 't2', room_id: 'r1' }
  const h = await enter(r, 'r1', { tracks: [tr], mlines: [row] })
  const t = h.tracks[0]!
  const peer = r.peers.get('sfu-a')!
  const asm = peer.assembled
  const sent = r.ws.sent.length
  touched.length = 0
  const p = t.setLayer({ spatial: 1, temporal: 2, paused: false })
  await tick()
  r.ws.answer(r.ws.last(Op.SUBSCRIBE_LAYER), {})
  await p
  assert.deepEqual(r.ws.frames().slice(sent).filter((f) => f.kind === 'request').map((f) => f.op), [Op.SUBSCRIBE_LAYER], 'SD-KNOB-SET-LAYER — wire 는 SUBSCRIBE_LAYER 하나')
  assert.deepEqual([touched, peer.assembled, (track as unknown as { muted: boolean }).muted], [[], asm, true], 'SD-KNOB-SET-LAYER — 브라우저 손잡이 0(수신 트랜시버 · 트랙 · 재협상 무변)')
})

test('C-proc-ROOM.C.NONE.join①③④ — 세션 active 전 join() 은 기다린다 · ROOM_JOIN 하나 · 1pc 는 요청 전에 연결(DC + inactive 트랜시버 + setLocalDescription) 하나를 세우고 번호표(codecs · extmap)를 싣는다', async () => {
  FakeWS.made.length = 0
  FakePC.made.length = 0
  const proto = FakePC.prototype as unknown as { createDataChannel: (...a: unknown[]) => object }
  const orig = proto.createDataChannel
  const dcs: FakePC[] = []
  proto.createDataChannel = function (this: FakePC, ...a: unknown[]) { dcs.push(this); return orig.apply(this, a) }
  try {
    const c = createClient({ base: 'https://hub.example', tokenProvider: async () => 'tok', pcMode: 'auto', massJitterMs: 0 })
    const conn = c.connect()
    await tick()
    const ws = FakeWS.made[0]!
    ws.open(); await tick()
    const jp = c.join('r1').catch(() => undefined)
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(ws.requests(Op.ROOM_JOIN).length, 0, 'C-proc-ROOM.C.NONE.join① — 세션이 active 가 되기 전엔 ROOM_JOIN 0(기다린다)')
    ws.reply(Op.BIND, { ...BIND_OK, pc_mode: '1pc' })
    await conn
    for (let i = 0; i < 10; i++) await tick()
    const reqs = ws.requests(Op.ROOM_JOIN)
    assert.equal(reqs.length, 1, 'C-proc-ROOM.C.NONE.join③ — active 뒤 ROOM_JOIN 하나')
    const body = reqs[0]!.body as { codecs?: unknown[]; extmap?: unknown[] }
    assert.ok(Array.isArray(body.codecs) && body.codecs.length > 0 && Array.isArray(body.extmap) && body.extmap.length > 0, 'C-proc-ROOM.C.NONE.join④ · C-cond-RULE-DOC-COND-INDEX-20① — 1pc 번호표(codecs · extmap)를 ROOM_JOIN 에 싣는다')
    const pc = FakePC.made[0]!
    assert.deepEqual([FakePC.made.length, dcs.filter((x) => x === pc).length, pc.localDescription?.type, pc.trs.filter((x) => x.init !== null).map((x) => [x.kind, x.init!.direction])], [1, 1, 'offer', [['audio', 'inactive'], ['video', 'inactive']]], 'C-proc-ROOM.C.NONE.join④ — 요청 전에 연결 하나 — DC 하나 · inactive 트랜시버(audio · video) · setLocalDescription(offer)')
    await c.close()
    await jp
  } finally { proto.createDataChannel = orig }
})

test('C-proc-PUB.C.STAGED.nego_ok — 협상 끝 발행 항목: video 는 codec + fmtp(answer 의 것)를 싣는다 · ssrc 는 단일 트랙만(시뮬캐스트는 0 · rtx_ssrc 없음)', async () => {
  const H264 = 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'
  const vid = (mid: string, extra: string[]): string[] => ['m=video 9 UDP/TLS/RTP/SAVPF 102 103', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:cliU', 'a=ice-pwd:cliP', 'a=fingerprint:sha-256 11:22', 'a=setup:actpass', `a=mid:${mid}`, 'a=sendonly', 'a=rtcp-mux', 'a=rtpmap:102 H264/90000', `a=fmtp:102 ${H264}`, 'a=rtpmap:103 rtx/90000', 'a=fmtp:103 apt=102', ...extra]
  const OFFER = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1 2', 'a=msid-semantic: WMS',
    ...vid('0', ['a=msid:s0 t0', 'a=ssrc-group:FID 111 222', 'a=ssrc:111 cname:x', 'a=ssrc:222 cname:x']),
    ...vid('1', ['a=msid:s1 t1', 'a=rid:l send', 'a=rid:h send', 'a=simulcast:send l;h']),
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:2', 'a=sctp-port:5000'].join('\r\n') + '\r\n'
  FakePC.made.length = 0
  const proto = FakePC.prototype as unknown as { createOffer: () => Promise<Desc> }
  const orig = proto.createOffer
  proto.createOffer = async () => ({ type: 'offer', sdp: OFFER })
  try {
    const pl = new PeerLink('2pc', SC, 'minptime=10;useinbandfec=1', log)
    const room = { name: 'H264' }
    const single = pl.acquireSlot('video', false, [], room, '')
    const sim = pl.acquireSlot('video', true, [{ rid: 'l' }, { rid: 'h' }] as never, room, '')
    assert.equal((await pl.negotiate()).ok, true, '전제 — 협상 성공')
    const a = pl.sendInfo(single)!.track
    const b = pl.sendInfo(sim)!.track
    const ansFmtp = (mid: string): string | undefined => { const m = /a=mid:(\d+)[\s\S]*?a=fmtp:102 ([^\r\n]+)/g; let x; const sdp = FakePC.made[0]!.remoteDescription!.sdp!; while ((x = m.exec(sdp))) if (x[1] === mid) return x[2]; return undefined }
    assert.deepEqual([a.codec, a.fmtp, b.codec, b.fmtp], ['H264', ansFmtp('0'), 'H264', ansFmtp('1')], 'C-proc-PUB.C.STAGED.nego_ok① — video 발행 항목은 codec + fmtp(answer 의 것)를 싣는다')
    assert.ok(a.fmtp?.startsWith(H264), '양성 대조 — fmtp 가 비지 않았다')
    assert.deepEqual([a.ssrc, a.rtx_ssrc], [111, 222], 'C-proc-PUB.C.STAGED.nego_ok② — 단일 트랙은 ssrc(+ rtx_ssrc)를 싣는다')
    assert.deepEqual([b.ssrc, b.rtx_ssrc], [0, undefined], 'C-proc-PUB.C.STAGED.nego_ok② — 시뮬캐스트는 ssrc 를 싣지 않는다(0 · rtx_ssrc 없음)')
    pl.close()
  } finally { proto.createOffer = orig }
})

test('C-proc-PUB.C.STAGED.nego_ok — 단일 트랙인데 내 offer 에 a=ssrc 가 없으면 발행 재료가 없다(ssrc 0 을 짓지 않는다 — 서버 1003 · 연:PUB.type.PublishTrack ssrc)', async () => {
  const OFFER = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1', 'a=msid-semantic: WMS',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:cliU', 'a=ice-pwd:cliP', 'a=fingerprint:sha-256 11:22', 'a=setup:actpass', 'a=mid:0', 'a=sendonly', 'a=rtcp-mux', 'a=rtpmap:111 opus/48000/2', 'a=msid:s0 t0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:1', 'a=sctp-port:5000'].join('\r\n') + '\r\n'
  FakePC.made.length = 0
  const proto = FakePC.prototype as unknown as { createOffer: () => Promise<Desc> }
  const orig = proto.createOffer
  proto.createOffer = async () => ({ type: 'offer', sdp: OFFER })
  try {
    const pl = new PeerLink('2pc', SC, 'minptime=10;useinbandfec=1', log)
    const aud = pl.acquireSlot('audio', false, [], { name: 'opus' }, '')
    assert.equal((await pl.negotiate()).ok, true, '전제 — 협상 성공')
    assert.equal(pl.sendInfo(aud), null, 'a=ssrc 없는 단일 트랙 — 발행 재료 없음(옛 판은 ssrc 0 을 실었다)')
    pl.close()
  } finally { proto.createOffer = orig }
})

// ══ 누락 시험 웹 SDK 1층 묶음 4 — 장치 · 획득 · 발행 손잡이 · 판정 조건 번호 ══════════════════

test('C-proc-PUB.C.IDLE.on① — enable* 는 트랜시버를 더하고 발행 SDP 를 다시 조립한다(offer)', async () => {
  const x = await pubUp()
  const slots = x.peer.slots.length
  const asm = x.peer.assembled
  const p = x.r.c.media.enableMicrophone()
  await tick(); await tick()
  assert.deepEqual([x.peer.slots.length - slots, x.peer.assembled - asm], [1, 1], 'C-proc-PUB.C.IDLE.on① — 트랜시버 1 추가 → 다시 조립(offer) 1')
  assert.equal(pubReqs(x, 'add').length, 0, 'C-proc-PUB.C.IDLE.on② — 협상이 끝나기 전엔 PUBLISH_TRACKS 0')
  await drain(x.r)
  assert.equal(pubReqs(x, 'add').length, 1, 'C-proc-PUB.C.IDLE.on② — 협상 성공(STAGED.nego_ok) 뒤 PUBLISH_TRACKS add 1')
  await settlePublish(x, 't-mic')
  await p
})

test('PL-SDK-CAMERA-CAPTURE — 제약 없는 enableCamera 는 1280×720 · 30(ideal) · 호출별 값이 이긴다', async () => {
  {
    const x = await pubUp()
    nav.gum.length = 0
    const p = x.r.c.media.enableCamera()
    await settlePublish(x, 't-cam')
    await p
    assert.deepEqual(nav.gum.filter((g) => g.kind === 'video').map((g) => g.c), [{ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }], 'PL-SDK-CAMERA-CAPTURE — 기본 1280×720 · 30 ideal')
  }
  {
    const x = await pubUp()
    nav.gum.length = 0
    const p = x.r.c.media.enableCamera({ width: 640, frameRate: 15 })
    await settlePublish(x, 't-cam')
    await p
    assert.deepEqual(nav.gum.filter((g) => g.kind === 'video').map((g) => g.c), [{ width: { ideal: 640 }, height: { ideal: 720 }, frameRate: { ideal: 15 } }], 'PL-SDK-CAMERA-CAPTURE — 호출별 값(폭 640 · 15)이 이긴다 · 안 준 칸은 기본')
  }
})

test('K-sym-RULE-SRC-PROFILE-4 — enableCamera({ facingMode }) 는 방향을 ideal 로 싣는다 · deviceId 가 있어도 함께 · 방향을 안 주면 0 · 카메라 획득 한 번', async () => {
  {
    const x = await pubUp()
    nav.gum.length = 0
    const p = x.r.c.media.enableCamera({ facingMode: 'user' })
    await settlePublish(x, 't-cam')
    await p
    const v = nav.gum.filter((g) => g.kind === 'video')
    assert.equal(v.length, 1, 'K-sym-RULE-SRC-PROFILE-4④ — 카메라 획득 1번')
    assert.deepEqual(v[0]!.c.facingMode, { ideal: 'user' }, 'K-sym-RULE-SRC-PROFILE-4① — 제약에 facingMode:{ideal}')
  }
  {
    const x = await pubUp()
    nav.gum.length = 0
    const p = x.r.c.media.enableCamera({ deviceId: 'cam-1', facingMode: 'environment' })
    await settlePublish(x, 't-cam')
    await p
    const v = nav.gum.filter((g) => g.kind === 'video')
    assert.deepEqual([v[0]!.c.facingMode, v[0]!.c.deviceId], [{ ideal: 'environment' }, { exact: 'cam-1' }], 'K-sym-RULE-SRC-PROFILE-4② — deviceId 가 있어도 방향이 실린다 · 장치는 exact 그대로')
  }
  {
    const x = await pubUp()
    nav.gum.length = 0
    const p = x.r.c.media.enableCamera()
    await settlePublish(x, 't-cam')
    await p
    assert.equal('facingMode' in nav.gum.filter((g) => g.kind === 'video')[0]!.c, false, 'K-sym-RULE-SRC-PROFILE-4③ — 방향을 안 주면 제약에 facingMode 0')
  }
})

test('PL-SDK-SCREEN-SHARE — 화면공유 발행은 단일 레이어 · contentHint detail · maintain-resolution · 1,500,000 · 15', async () => {
  const x = await pubUp()
  const link = x.r.core.links.get('sfu-a') as unknown as { sc: { max_bitrate_bps?: number | undefined } }
  assert.equal(link.sc.max_bitrate_bps, 800000, '전제 — 받침 서버 설정의 송신 상한 800,000(상한이 정책값을 깎는다 — 아래 대조)')
  link.sc = { ...link.sc, max_bitrate_bps: undefined }
  const p = x.r.c.media.enableScreen()
  await settlePublish(x, 't-screen')
  const t = await p
  const slot = x.peer.slots.at(-1)!
  const s = slot.transceiver.sender as unknown as { params: { encodings: Record<string, unknown>[]; degradationPreference?: string }[] }
  const last = s.params.at(-1)!
  assert.deepEqual([slot.simulcast, last.encodings.length], [false, 1], 'PL-SDK-SCREEN-SHARE — 단일 레이어(시뮬캐스트 0)')
  assert.deepEqual([last.encodings[0]!['maxBitrate'], last.encodings[0]!['maxFramerate'], last.degradationPreference], [1500000, 15, 'maintain-resolution'], 'PL-SDK-SCREEN-SHARE — 1,500,000 · 15 · maintain-resolution')
  assert.equal((t.mediaStreamTrack as unknown as FT).contentHint, 'detail', "PL-SDK-SCREEN-SHARE — contentHint='detail'")
})

test('SD-API-MEDIA-PERMISSIONS — 권한 state 는 표준 셋(granted · denied · prompt) 그대로 · 못 물으면 unknown', async () => {
  const n = globalThis.navigator as unknown as { permissions: unknown }
  const saved = n.permissions
  try {
    const c = createClient({ base: 'https://hub.example', tokenProvider: async () => 'tok' })
    const want: Record<string, string> = { microphone: 'denied', camera: 'prompt' }
    n.permissions = { query: async (d: { name: string }) => ({ state: want[d.name] }) }
    assert.deepEqual(await c.media.permissions(), { microphone: 'denied', camera: 'prompt' }, 'SD-API-MEDIA-PERMISSIONS — denied · prompt 그대로')
    n.permissions = { query: async () => ({ state: 'granted' }) }
    assert.deepEqual(await c.media.permissions(), { microphone: 'granted', camera: 'granted' }, 'SD-API-MEDIA-PERMISSIONS — granted 그대로')
    n.permissions = { query: async () => { throw new TypeError('camera 이름을 모른다') } }
    assert.deepEqual(await c.media.permissions(), { microphone: 'unknown', camera: 'unknown' }, 'SD-API-MEDIA-PERMISSIONS — 질의가 던지면 unknown(값을 지어내지 않는다)')
    n.permissions = undefined
    assert.deepEqual(await c.media.permissions(), { microphone: 'unknown', camera: 'unknown' }, 'SD-API-MEDIA-PERMISSIONS — permissions API 가 없으면 unknown')
    await c.close().catch(() => undefined)
  } finally { n.permissions = saved }
})

test('PL-SDK-SILENCE-WINDOW-MS — 기본 창 1s · 창 동안 totalAudioEnergy 증가 0 → silence 1 · 소리가 있으면(에너지가 는다) 0', async () => {
  assert.equal(DEFAULTS.silenceWindowMs, 1000, 'PL-SDK-SILENCE-WINDOW-MS — 기본 1s')
  {
    const x = await pubUp({ silenceWindowMs: 200 })
    const t = await mic(x)
    let n = 0
    t.on('silence', () => { n++ })
    await when(() => n > 0)
    await tick(260)
    assert.equal(n, 1, 'PL-SDK-SILENCE-WINDOW-MS — 창(시험 200ms) 동안 에너지 그대로 → silence 1')
  }
  {
    const x = await pubUp({ silenceWindowMs: 200 })
    const p = x.r.c.media.enableMicrophone()
    await tick()
    // 읽을 때마다 는다 — 소리가 끊이지 않는 마이크
    let e = 5
    Object.defineProperty(x.peer.slots.at(-1)!.transceiver.sender, 'energy', { get: () => (e += 0.01) })
    {
      await settlePublish(x, 't-mic')
      const t = await p
      let n = 0
      t.on('silence', () => { n++ })
      await tick(260)
      assert.equal(n, 0, 'PL-SDK-SILENCE-WINDOW-MS — 소리가 있으면(창 동안 에너지 증가) silence 0')
    }
  }
})

// ══ 누락 시험 웹 SDK 1층 묶음 5 — 연결 · 1pc 조립(진짜 PeerLink · 가짜 RTCPeerConnection) ══════════════════

test('C-sym-R-LINK-SDP-WE-1PC-1 — 2pc 구독 연결은 클라 createOffer 0 · 서버(합성) offer 를 적용하고 answer · m-line > 0', async () => {
  FakePC.made.length = 0
  const offers = new Map<FakePC, number>()
  const orig = FakePC.prototype.createOffer
  FakePC.prototype.createOffer = async function (this: FakePC) { offers.set(this, (offers.get(this) ?? 0) + 1); return orig.call(this) }
  try {
    const p = new PeerLink('2pc', SC, 'minptime=10;useinbandfec=1', log)
    p.open2pc(SC)
    p.setRows(ROWS)
    assert.equal((await p.negotiate()).ok, true)
    const sub = FakePC.made.find((pc) => pc.remoteDescription?.type === 'offer')!
    const ms = (sub.remoteDescription!.sdp ?? '').split('\r\n').filter((l) => l.startsWith('m='))
    assert.deepEqual([offers.get(sub) ?? 0, sub.localDescription?.type, ms.length > 0], [0, 'answer', true], 'C-sym-R-LINK-SDP-WE-1PC-1 — 구독 연결 createOffer 0 · 서버 offer 적용 → answer · m-line > 0')
    p.close()
  } finally { FakePC.prototype.createOffer = orig }
})

test('K-sym-IMPL-TRK-RECEIVE-3 — 받는 줄의 수신기는 구독 연결에서 찾는다 · 2pc 는 발행 슬롯과 mid 글자가 같아도 수신기 · 발행 절을 거르는 것은 1pc 뿐', async () => {
  FakePC.made.length = 0
  const room = { name: 'H264' }
  const p2 = new PeerLink('2pc', SC, 'minptime=10;useinbandfec=1', log)
  p2.open2pc(SC)
  p2.setRows(ROWS)
  assert.equal((await p2.negotiate()).ok, true)
  const sub = FakePC.made.find((pc) => pc.remoteDescription?.type === 'offer')!
  // 발행 연결의 슬롯 mid 는 발행 협상이 매긴다 — 에코 2pc 실측(마이크 1 · 카메라 2)과 같게 놓는다
  const slots = [p2.acquireSlot('audio', false, [], room, ''), p2.acquireSlot('video', false, [], room, '')]
  slots.forEach((s, i) => { const m = String(i + 1); s.mid = m; (s.transceiver as unknown as Tr).mid = m })
  const shared = ROWS.map((r) => r.mid).filter((m) => slots.some((s) => s.mid === m))
  assert.ok(shared.length > 0, `시험 전제 — 2pc 발행 슬롯 mid(${slots.map((s) => s.mid)})와 구독 줄 mid(${ROWS.map((r) => r.mid)})가 같은 글자로 겹친다`)
  for (const m of shared) {
    const want = sub.trs.find((t) => t.mid === m)!.receiver
    assert.equal(p2.receiverOf(m), want as unknown as RTCRtpReceiver, `K-sym-IMPL-TRK-RECEIVE-3① — 2pc 는 발행 슬롯과 같은 글자(mid ${m})여도 구독 연결의 수신기`)
  }
  assert.equal(p2.receiverOf('99'), null, 'K-sym-IMPL-TRK-RECEIVE-3③ — 없는 mid 는 null')
  p2.close()
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  const cam = p1.acquireSlot('video', false, [], room, '')
  assert.ok(cam.mid !== '', '시험 전제 — 1pc 발행 절에 mid 가 있다')
  assert.equal(p1.receiverOf(cam.mid), null, 'K-sym-IMPL-TRK-RECEIVE-3② — 1pc 는 한 연결이라 발행 절 mid 에 수신기 0')
  assert.equal(p1.receiverOf('99'), null, 'K-sym-IMPL-TRK-RECEIVE-3③ — 없는 mid 는 null')
  p1.close()
})

test('C-sym-EX-LINK-SDP-LISTEN-ONLY-3 · C-cond-RULE-DOC-COND-INDEX-17①② — 1pc 첫 협상은 audio · video · DC 셋 · 새 발행 절 mid 는 0~31 최소 빈 값(구독 ≥32 와 충돌 0) · 멈춘 자리는 같은 구조에 다시 쓴다', async () => {
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  const pc1 = FakePC.made[0]!
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  const sdk = pc1.trs.filter((t) => t.init !== null).map((t) => t.kind)
  const dc = (pc1.localDescription?.sdp ?? '').split('\r\n').filter((l) => l.startsWith('m=application')).length
  assert.deepEqual([sdk, dc], [['audio', 'video'], 1], 'C-cond-RULE-DOC-COND-INDEX-17① — 1pc 첫 협상 3(audio 1 + video 1 + DC)')
  p1.setRows([{ ...ROWS[0]!, mid: '32' }, { ...ROWS[2]!, mid: '33' }])
  const room = { name: 'H264' }
  const nBefore = pc1.trs.length
  const cam = p1.acquireSlot('video', false, [], room, '')
  const screen = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.equal((await p1.negotiate()).ok, true, 'C-sym-EX-LINK-SDP-LISTEN-ONLY-3 — 협상 성공')
  const screenTr = pc1.trs.find((t) => t.mid === '3')
  assert.deepEqual([pc1.trs.length - nBefore - 2, screenTr?.direction, [cam.mid, screen.mid].every((m) => Number(m) < 32)], [1, 'sendonly', true],
    'C-cond-RULE-DOC-COND-INDEX-17①③ — 화면공유 증설 = 발행 절 +1(구독 줄 둘은 서버 offer 가 만든 것) · 새 트랜시버는 sendonly 로 만든다 · 발행 절 mid 는 모두 32 미만(32 도달 0)')
  const used = new Set(['0', '1', '2', '32', '33'])
  const free = [...Array(32).keys()].map(String).find((m) => !used.has(m))
  assert.deepEqual([cam.mid, screen.mid, free], ['1', '3', '3'], 'C-sym-EX-LINK-SDP-LISTEN-ONLY-3 · C-cond-RULE-DOC-COND-INDEX-17① — 첫 카메라는 첫 협상 video 절 · 새 발행 절 mid = 0~31 최소 빈 값(3) · 구독 mid(32 · 33)와 충돌 0')
  const before = pc1.trs.length
  p1.releaseSlot(screen)
  const again = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.deepEqual([again.mid, pc1.trs.length], ['3', before], 'C-cond-RULE-DOC-COND-INDEX-17② — 멈춘 자리는 같은 kind · 구조에 다시 쓴다(절 증가 0)')
  p1.close()
})

test('C-sym-R-PUB-PUBLISH-SYMPTOMS-3 — 시뮬캐스트 송신 항목의 ssrc 는 0(SDP 에 층별 a=ssrc 가 없다 — 채우지 않는다) · 단일 층은 SDP 의 a=ssrc', async () => {
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  p1.setRows([{ ...ROWS[0]!, mid: '32' }, { ...ROWS[2]!, mid: '33' }])
  const room = { name: 'H264' }
  const sim = p1.acquireSlot('video', true, LOW_FIRST, room, '')
  assert.equal((await p1.negotiate()).ok, true)
  const one = p1.sendInfo(sim)
  assert.ok(one, '판정 불가 — 송신 정보를 읽어야 한다')
  assert.equal(one!.track.ssrc, 0, 'C-sym-R-PUB-PUBLISH-SYMPTOMS-3 — 시뮬캐스트 송신 항목의 ssrc 는 0(시뮬캐스트인데 ssrc≠0 이면 서버 1003)')
  p1.close()
})

test('C-sym-RULE-LINK-SDP-1PC-FILL-1 — 첫 offer 에 rid 확장이 없는 엔진(Firefox 꼴)도 1pc 시뮬캐스트 발행 절에 rid · repaired-rid 확장을 싣고 rid_extmap_id 를 보고한다', async () => {
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  await p1.first1pc()
  assert.ok(!PUB_OFFER.includes('rtp-stream-id'), '판정 불가 — 시험 재료의 첫 offer 에 rid 확장이 없어야 한다')
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  p1.setRows([{ ...ROWS[0]!, mid: '32' }, { ...ROWS[2]!, mid: '33' }])
  const sim = p1.acquireSlot('video', true, LOW_FIRST, { name: 'H264' }, '')
  assert.equal((await p1.negotiate()).ok, true)
  const offer = parseSdp(FakePC.made[0]!.remoteDescription!.sdp!)
  const sec = offer.media.find((m) => m.mid === sim.mid)!
  const rid = sec.ext.find((e) => e.uri.endsWith('sdes:rtp-stream-id'))
  const rrid = sec.ext.find((e) => e.uri.endsWith('sdes:repaired-rtp-stream-id'))
  assert.ok(rid && rrid, 'C-sym-RULE-LINK-SDP-1PC-FILL-1① — 확정본에 없어도 시뮬캐스트 발행 절은 rid · repaired-rid 확장을 싣는다')
  const byId = new Map<number, string>()
  for (const m of offer.media) for (const e of m.ext) {
    assert.ok(!byId.has(e.id) || byId.get(e.id) === e.uri, `C-sym-RULE-LINK-SDP-1PC-FILL-1② — 한 BUNDLE 에 번호 ${e.id} 가 두 URI(${byId.get(e.id)} · ${e.uri})`)
    byId.set(e.id, e.uri)
  }
  const info = p1.sendInfo(sim)
  assert.equal(info?.ext['rid_extmap_id'], rid!.id, 'C-sym-RULE-LINK-SDP-1PC-FILL-1③ — answer 가 받은 번호를 rid_extmap_id 로 보고한다(없으면 서버 1003)')
  assert.equal(p1.ridFault(sim), null, 'C-sym-RULE-LINK-SDP-1PC-FILL-1④ — answer 가 rid 확장 · rid 를 그대로 받았으면 발행을 막지 않는다')
  const clash = simulcastSendExt({ ...SC, pc_mode: '1pc' }, [{ id: 1, uri: 'urn:ietf:params:rtp-hdrext:sdes:mid' }, { id: 10, uri: 'urn:3gpp:video-orientation' }, { id: 11, uri: 'urn:ietf:params:rtp-hdrext:toffset' }], [])
  const ids = clash.filter((e) => /stream-id$/.test(e.uri)).map((e) => e.id)
  assert.equal(new Set(ids).size, 2, 'C-sym-RULE-LINK-SDP-1PC-FILL-1⑤ — 서버 번호(10 · 11)를 번호표가 다른 URI 에 썼으면 rid · repaired-rid 는 서로 다른 빈 번호')
  assert.ok(ids.every((id) => id >= 1 && id <= 14 && ![1, 4, 5, 6, 10, 11].includes(id)), 'C-sym-RULE-LINK-SDP-1PC-FILL-1⑤ — 빈 번호는 번호표 · 서버 표 · 구독 절 어디에도 없는 것')
  p1.close()
})

test('C-sym-RULE-LINK-SDP-1PC-FILL-2 — 시뮬캐스트 발행의 answer 가 a=simulcast · rid 확장 · rid · (RTX 면) repaired-rid 를 받지 않았으면 PUBLISH_TRACKS 전에 발행 실패로 알린다 · 층을 줄인 answer 는 통과', () => {
  const ans = (ext: string[], rids: string[], o: { sim?: boolean; rtx?: boolean } = {}): ReturnType<typeof parseSdp>['media'][number] => parseSdp(['v=0', `m=video 9 UDP/TLS/RTP/SAVPF 102${o.rtx ? ' 103' : ''}`, 'a=mid:3', 'a=rtpmap:102 H264/90000', ...(o.rtx ? ['a=rtpmap:103 rtx/90000', 'a=fmtp:103 apt=102'] : []), ...ext, ...rids.map((r) => `a=rid:${r} send`), ...(rids.length && o.sim !== false ? [`a=simulcast:send ${rids.join(';')}`] : []), ''].join('\r\n')).media[0]!
  const RID = 'a=extmap:10 urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id'
  const RRID = 'a=extmap:11 urn:ietf:params:rtp-hdrext:sdes:repaired-rtp-stream-id'
  assert.equal(simulcastAnswerFault(ans([RID], ['l', 'h']), ['l', 'h']), null, 'C-sym-RULE-LINK-SDP-1PC-FILL-2① — 맞는 answer 는 통과')
  assert.equal(simulcastAnswerFault(ans([RID], ['l']), ['l', 'h']), null, 'C-sym-RULE-LINK-SDP-1PC-FILL-2① — 층을 줄인 answer 도 통과(RFC 8853 §5.3.2 줄임 허용)')
  assert.equal(simulcastAnswerFault(ans([RID, RRID], ['l', 'h'], { rtx: true }), ['l', 'h']), null, 'C-sym-RULE-LINK-SDP-1PC-FILL-2① — RTX 와 repaired-rid 를 함께 받은 answer 는 통과')
  assert.ok(simulcastAnswerFault(ans([], ['l', 'h']), ['l', 'h']), 'C-sym-RULE-LINK-SDP-1PC-FILL-2② — rid 확장을 뺀 answer 는 발행 실패(서버 1003 앞에서)')
  assert.ok(simulcastAnswerFault(ans([RID], ['0', '1']), ['l', 'h']), 'C-sym-RULE-LINK-SDP-1PC-FILL-2③ — rid 이름을 바꾼 answer 는 발행 실패(층을 못 배우기 앞에서)')
  assert.ok(simulcastAnswerFault(ans([RID], ['l', 'h'], { sim: false }), ['l', 'h']), 'C-sym-RULE-LINK-SDP-1PC-FILL-2④ — a=simulcast 를 뺀 answer 는 발행 실패(RFC 8853 §5.3.3 — 시뮬캐스트를 쓰지 않는다)')
  assert.ok(simulcastAnswerFault(ans([RID], ['l', 'h'], { rtx: true }), ['l', 'h']), 'C-sym-RULE-LINK-SDP-1PC-FILL-2⑤ — RTX 를 협상했는데 repaired-rid 를 뺀 answer 는 발행 실패(서버가 RTX 를 못 배운다)')
})

test('CP-OP-PUBLISH-TRACKS② — 발행 신고 항목: video 는 codec 을 싣고 · fmtp 는 kind 무관하게 확정본에 있으면 그대로 싣는다(audio 도)', async () => {
  FakePC.made.length = 0
  const proto = FakePC.prototype as unknown as { createAnswer: () => Promise<Desc> }
  const orig = proto.createAnswer
  // 브라우저 answer 는 보내는 절마다 제 a=ssrc 를 싣는다 — 가짜 answer(받은 offer 그대로)에 그 줄을 더한다(단일 트랙 ssrc 는 a=ssrc 에서만 읽는다)
  proto.createAnswer = async function (this: FakePC) { const d = await orig.call(this); return { ...d, sdp: (d.sdp ?? '').split('\r\n').flatMap((l) => (/^a=mid:\d+$/.test(l) ? [l, `a=ssrc:${7000 + Number(l.slice(6))} cname:cli`] : [l])).join('\r\n') } }
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  p1.setRows([{ ...ROWS[0]!, mid: '32' }, { ...ROWS[2]!, mid: '33' }])
  const aud = p1.acquireSlot('audio', false, [], { name: 'opus' }, '')
  const vid = p1.acquireSlot('video', false, [], { name: 'H264' }, '')
  assert.equal((await p1.negotiate()).ok, true)
  const a = p1.sendInfo(aud)
  const v = p1.sendInfo(vid)
  proto.createAnswer = orig
  assert.ok(a && v, '판정 불가 — 송신 정보를 읽어야 한다')
  assert.equal(v!.track.codec, 'H264', 'CP-OP-PUBLISH-TRACKS② — video 항목은 codec 을 싣는다')
  assert.equal(a!.track.codec, 'opus', 'CP-OP-PUBLISH-TRACKS② — audio 항목도 codec 을 싣는다')
  assert.equal(a!.track.fmtp, 'minptime=10;useinbandfec=1', 'CP-OP-PUBLISH-TRACKS② — fmtp 는 kind 무관 — 확정본에 있으면 audio 항목에도 그대로 실린다')
  assert.ok(typeof v!.track.fmtp === 'string' && v!.track.fmtp.includes('packetization-mode'), 'CP-OP-PUBLISH-TRACKS② — video 항목에도 확정본 fmtp')
  p1.close()
})

test('연:RULE-LINK-SDP-PUB-MLINE RED 행 — 1pc 재협상에서도 발행 신고의 opus fmtp 는 서버 쪽이 정한 받는 쪽 선호다(브라우저 answer 의 제 값이 아니다) · RED 면 useinbandfec 없음 · usedtx 있음', async () => {
  const OFFER = PUB_OFFER.replace(/(m=audio 9 UDP\/TLS\/RTP\/SAVPF) 111/, '$1 111 63').replace('a=rtpmap:111 opus/48000/2', 'a=rtpmap:63 red/48000/2\r\na=fmtp:63 111/111\r\na=rtpmap:111 opus/48000/2')
  const RSC = { ...SC, pc_mode: '1pc' as const, codecs: SC.codecs.map((c) => (c.kind === 'audio' ? { ...c, red: true } : c)) }
  const proto = FakePC.prototype as unknown as { createAnswer: () => Promise<Desc> }
  const orig = proto.createAnswer
  // ★크롬의 answer 는 opus fmtp 에 제 받는 선호(minptime=10;useinbandfec=1)를 싣는다 — 받은 offer 의 값을 되돌려 주지 않는다(1pc 회차 실측 20261224)
  proto.createAnswer = async function (this: FakePC) { const d = await orig.call(this); return { ...d, sdp: (d.sdp ?? '').split('\r\n').flatMap((l) => (/^a=mid:\d+$/.test(l) ? [l, `a=ssrc:${7000 + Number(l.slice(6))} cname:cli`] : l.startsWith('a=fmtp:111 ') ? ['a=fmtp:111 minptime=10;useinbandfec=1'] : [l])).join('\r\n') } }
  try {
    for (const on of [true, false]) {
      FakePC.made.length = 0
      const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1;usedtx=1', log, null, on)
      const pc1 = FakePC.made[0]!
      pc1.createOffer = async () => ({ type: 'offer', sdp: OFFER })
      await p1.first1pc()
      assert.equal((await p1.complete1pc(RSC)).ok, true)
      const aud = p1.acquireSlot('audio', false, [], { name: 'opus' }, '')
      assert.equal((await p1.negotiate()).ok, true)
      const asked = /a=fmtp:111 ([^\r]*)/.exec(pc1.remoteDescription?.sdp ?? '')?.[1]
      const want = on ? 'minptime=10;usedtx=1' : 'minptime=10;useinbandfec=1;usedtx=1'
      assert.equal(asked, want, '전제 — 브라우저에 준 받는 쪽 선호')
      const t = p1.sendInfo(aud)!.track as { fmtp?: string; red_pt?: number }
      assert.deepEqual([t.fmtp, t.red_pt], [want, on ? 63 : undefined], `연:RULE-LINK-SDP-PUB-MLINE — 신고값 = 브라우저에 준 선호(red ${on ? '켬' : '끔'})`)
      p1.close()
    }
  } finally { proto.createAnswer = orig }
})

test('C-sym-RULE-LINK-SDP-1PC-PROC-2 — 1pc 첫 협상: negotiationneeded 로 시작된 협상 0(듣지 않는다 · 큐 밖 브라우저 offer 0) · 뒤 협상의 발행 절 코덱 = 확정본(answer) 것 — offer 에만 있던 코덱 되살아남 0', async () => {
  FakePC.made.length = 0
  const p1 = new PeerLink('1pc', null, 'minptime=10;useinbandfec=1', log)
  const pc1 = FakePC.made[0]! as FakePC & { onnegotiationneeded?: (() => void) | null }
  // 브라우저 offer 에 서버가 모르는 VP8 을 섞는다 — 확정본(answer)은 서버 코덱(H264)만 남긴다
  const withVp8 = PUB_OFFER.replace('m=video 9 UDP/TLS/RTP/SAVPF 102 103', 'm=video 9 UDP/TLS/RTP/SAVPF 102 103 96').replace('a=rtpmap:102 H264/90000', 'a=rtpmap:96 VP8/90000\r\na=rtpmap:102 H264/90000')
  assert.notEqual(withVp8, PUB_OFFER)
  let offers = 0
  pc1.createOffer = async () => { offers++; return { type: 'offer', sdp: withVp8 } }
  await p1.first1pc()
  assert.equal((await p1.complete1pc({ ...SC, pc_mode: '1pc' })).ok, true)
  assert.equal(typeof pc1.onnegotiationneeded, 'undefined', 'C-sym-RULE-LINK-SDP-1PC-PROC-2 — negotiationneeded 를 듣지 않는다(손잡이 0)')
  pc1.onnegotiationneeded?.()
  // 뒤 협상(구독 줄이 생김) — 쉬는 발행 video 절은 확정본 코덱 목록을 그대로 싣는다(켜진 절은 방 코덱만 골라 VP8 이 어차피 걸러진다 — 그래서 쉬는 절에서 잰다)
  p1.setRows([{ ...ROWS[0]!, mid: '32' }])
  assert.equal((await p1.negotiate()).ok, true)
  const video = (pc1.remoteDescription?.sdp ?? '').split('\r\nm=').find((s) => s.startsWith('video') && s.includes('a=mid:1\r\n')) ?? ''
  assert.deepEqual([offers, video.includes('a=inactive'), /VP8/.test(video), /a=rtpmap:102 H264/.test(video)], [1, true, false, true], 'C-sym-RULE-LINK-SDP-1PC-PROC-2 — 브라우저 offer 는 첫 협상의 하나뿐(큐 밖 offer 0) · 뒤 협상의 쉬는 발행 video 절 코덱 = 확정본(H264) · offer 의 VP8 되살아남 0')
  p1.close()
})

test('SDK:RULE-SRC-PROFILE 음성 RED — 켬 · 서버 정책 red · offer 에 red 111/111 이면 answer 에 red 를 opus 앞에 · 발행 항목은 pt 111 · red_pt 63(끄면 red_pt 없음)', async () => {
  const OFFER = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1', 'a=msid-semantic: WMS',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 63', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:cliU', 'a=ice-pwd:cliP', 'a=fingerprint:sha-256 11:22', 'a=setup:actpass', 'a=mid:0', 'a=sendonly', 'a=rtcp-mux',
    'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', 'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=msid:s0 t0', 'a=ssrc:555 cname:x',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:1', 'a=sctp-port:5000'].join('\r\n') + '\r\n'
  const RSC = { ...SC, codecs: SC.codecs.map((c) => (c.kind === 'audio' ? { ...c, red: true } : c)) }
  FakePC.made.length = 0
  const proto = FakePC.prototype as unknown as { createOffer: () => Promise<Desc> }
  const orig = proto.createOffer
  proto.createOffer = async () => ({ type: 'offer', sdp: OFFER })
  try {
    for (const on of [true, false]) {
      const pl = new PeerLink('2pc', RSC, 'minptime=10;useinbandfec=1;usedtx=1', log, null, on)
      const aud = pl.acquireSlot('audio', false, [], { name: 'opus' }, 'minptime=10;useinbandfec=1;usedtx=1')
      assert.equal((await pl.negotiate()).ok, true, '전제 — 협상 성공')
      const t = pl.sendInfo(aud)!.track as { pt: number; red_pt?: number; fmtp?: string }
      const ans = FakePC.made[FakePC.made.length - 1]!.remoteDescription!.sdp!
      if (on) {
        assert.deepEqual([t.pt, t.red_pt], [111, 63], 'PL-SDK-AUDIO-RED① SDK:RULE-SRC-PROFILE — 발행 PT 는 opus · red_pt 는 확정본의 red')
        assert.ok(ans.includes('m=audio 7000 UDP/TLS/RTP/SAVPF 63 111'), 'answer 의 PT 목록에서 red 가 opus 앞')
        assert.equal(t.fmtp, 'minptime=10;usedtx=1', 'D8 — RED 면 answer opus fmtp 에서 useinbandfec 를 뺀다')
      } else {
        assert.deepEqual([t.pt, t.red_pt], [111, undefined], 'PL-SDK-AUDIO-RED③ 끄면 red 를 남기지 않는다')
        assert.ok(!ans.includes('red/48000'))
      }
      pl.close()
    }
  } finally { proto.createOffer = orig }
})
