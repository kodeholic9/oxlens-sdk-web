// author: kodeholic (powered by Claude)
// 연:RULE-LINK-SDP-* 조립 — 판정 근거는 연동규격서 완성 예시(연:EX-LINK-SDP-PUB-ANSWER · SUB-OFFER · LISTEN-ONLY)다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Sdp from '../src/internal/link/sdp.js'
import { pickRoom } from '../src/internal/link/transport.js'
import { ROOM_OPUS_FMTP } from '../src/domain/defaults.js'
import { SC, ROWS, MLINES, CODECS, subRows, SUB_OFFER, PUB_OFFER, PUB_ANSWER, DC_OFFER, DC_ANSWER } from './_fixtures.js'

const sub: Sdp.Wire = { sc: SC, creds: { ufrag: 'subUf1', pwd: 'subPw1' }, udp: true }
const pub: Sdp.Wire = { sc: SC, creds: { ufrag: 'pubUf1', pwd: 'pubPw1' }, udp: true }
const lines = (s: string): string[] => s.split('\r\n').filter((l) => l)

test('연:EX-LINK-SDP-SUB-OFFER — 배정표만으로 구독 offer 를 짓는다(빈 줄도 같은 모양)', () => {
  assert.deepEqual(lines(Sdp.subOffer(sub, { id: '1756000000000', version: 1 }, ROWS)), SUB_OFFER, 'C-sym-RULE-LINK-SDP-SUB-MLINE-1 · C-sym-RULE-LINK-SDP-SUB-MLINE-6 · C-sym-R-LINK-SDP-WE-1PC-2 — 빈 줄도 port · BUNDLE 유지 · FID · setup:passive')
})

test('연:EX-LINK-SDP-PUB-ANSWER — offer 의 m-line 순서 · 개수 그대로 · rtcp-fb 만 서버 값', () => {
  assert.deepEqual(lines(Sdp.answer(pub, Sdp.parse(PUB_OFFER), () => ROOM_OPUS_FMTP)), PUB_ANSWER, 'C-sym-R-LINK-SDP-WE-1PC-2 — setup:passive · PT · 프로파일 · extmap 번호는 offer 그대로')
})

test('연:EX-LINK-SDP-LISTEN-ONLY — m=application 하나로 협상이 선다', () => {
  assert.deepEqual(lines(Sdp.answer(pub, Sdp.parse(DC_OFFER), () => ROOM_OPUS_FMTP)), DC_ANSWER)
})

test('연:RULE-LINK-SDP-SUB-MLINE 정렬 — mid 수치 오름차순("10" 은 "2" 뒤)', () => {
  const rows = [{ ...ROWS[2]!, mid: '10' }, { ...ROWS[0]!, mid: '2' }]
  const got = lines(Sdp.subOffer(sub, { id: '1', version: 1 }, rows)).filter((l) => l.startsWith('a=mid:'))
  assert.deepEqual(got, ['a=mid:2', 'a=mid:10'], 'C-sym-RULE-LINK-SDP-SUB-MLINE-2 — mid 순서 = 서버 순서')
})

test('연:RULE-LINK-SDP-SUB-MLINE RTX — 짝이 깨지면 실패로 다룬다', () => {
  const broken = [{ ...ROWS[1]!, rtx_ssrc: undefined } as unknown as (typeof ROWS)[number]]
  assert.throws(() => Sdp.subOffer(sub, { id: '1', version: 1 }, broken))
})

test('연:RULE-LINK-SDP-COMMON — 웹의 TCP 후보는 QA 스위치 · tcp_port 가 오고 켜면 TCP passive 줄 · UDP 스위치가 UDP 줄을 끈다', () => {
  const sc = { ...SC, ice: { ...SC.ice, tcp_port: 7443 } }
  const cands = (w: Sdp.Wire): string[] => lines(Sdp.subOffer(w, { id: '1', version: 1 }, [ROWS[0]!])).filter((l) => l.startsWith('a=candidate'))
  assert.deepEqual(cands({ ...sub, sc }), ['a=candidate:1 1 udp 2113937151 203.0.113.10 7000 typ host generation 0'], '상용 웹은 UDP 한 줄 · C-cond-RULE-DOC-COND-INDEX-11① — 후보는 UDP 1')
  assert.deepEqual(cands({ ...sub, sc, udp: false, tcp: true }), ['a=candidate:2 1 tcp 2113937150 203.0.113.10 7443 typ host tcptype passive generation 0'], 'C-cond-RULE-DOC-COND-INDEX-11① — tcp_port 가 오면 TCP passive 한 줄(켠 쪽)')
  assert.deepEqual(cands({ ...sub, sc, udp: true, tcp: true }).map((l) => l.split(' ')[2]), ['udp', 'tcp'], 'C-cond-RULE-DOC-COND-INDEX-11① — UDP 1 + TCP passive 1(더) — 둘 다 켜면 둘')
  assert.ok(lines(Sdp.subOffer({ ...sub, sc }, { id: '1', version: 1 }, [ROWS[0]!])).includes('a=ice-lite'), 'C-cond-RULE-DOC-COND-INDEX-11① — lite 플래그(a=ice-lite)')
})

test('연:RULE-LINK-SDP-PUB-MLINE 남는 코덱 0 개 — 조용히 넘어가지 않는다', () => {
  const vp8only = PUB_OFFER.replace('a=rtpmap:102 H264/90000', 'a=rtpmap:102 VP9/90000')
  const sc = { ...SC, codecs: SC.codecs.filter((c) => c.kind === 'audio') }
  assert.throws(() => Sdp.answer({ ...pub, sc }, Sdp.parse(vp8only), () => ROOM_OPUS_FMTP))
})

test('연:RULE-LINK-SDP-PUB-MLINE 시뮬캐스트 — rid 를 recv 로 뒤집고 낮은 품질부터', () => {
  const sim = PUB_OFFER.replace('a=mid:1\r\n', 'a=mid:1\r\na=rid:l send\r\na=rid:h send\r\na=simulcast:send l;h\r\n').replace(/a=inactive\r\na=rtcp-mux\r\na=rtpmap:102/, 'a=sendonly\r\na=rtcp-mux\r\na=rtpmap:102')
  const got = lines(Sdp.answer(pub, Sdp.parse(sim), () => ROOM_OPUS_FMTP))
  const v = got.slice(got.findIndex((l) => l.startsWith('m=video')))
  assert.ok(v.includes('a=recvonly'))
  assert.deepEqual(v.filter((l) => l.startsWith('a=rid') || l.startsWith('a=simulcast')), ['a=rid:l recv', 'a=rid:h recv', 'a=simulcast:recv l;h'])
})

test('연:RULE-LINK-SDP-PUB-MLINE 코덱 고르기 — H264 는 패킷화 · profile 이 방 값과 같은 줄(level 은 보지 않는다)', () => {
  const cs: Sdp.Codec[] = [
    { pt: 96, rtpmap: 'VP8/90000' },
    { pt: 100, rtpmap: 'H264/90000', fmtp: 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f' },
    { pt: 102, rtpmap: 'H264/90000', fmtp: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f' },
    { pt: 108, rtpmap: 'H264/90000', fmtp: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e034', rtx: 109 },
  ]
  assert.deepEqual(pickRoom(cs, { name: 'H264' }).map((c) => c.pt), [108])
  assert.deepEqual(pickRoom(cs, { name: 'VP8' }).map((c) => c.pt), [96])
})

test('연:RULE-LINK-SDP-1PC-FILL 구독 extmap — 번호표 번호 · 없으면 서버 번호 · 겹치면 둘 어디에도 없는 가장 작은 번호', () => {
  const mine = [{ id: 1, uri: 'urn:ietf:params:rtp-hdrext:sdes:mid' }, { id: 3, uri: 'http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01' }, { id: 5, uri: 'urn:example:other' }]
  assert.deepEqual(Sdp.onePcExtId(SC, mine, SC.extmap[0]!), { id: 1, uri: SC.extmap[0]!.uri })
  assert.deepEqual(Sdp.onePcExtId(SC, mine, SC.extmap[3]!), { id: 3, uri: SC.extmap[3]!.uri })
  assert.deepEqual(Sdp.onePcExtId(SC, mine, SC.extmap[1]!), { id: 4, uri: SC.extmap[1]!.uri })
  assert.deepEqual(Sdp.onePcExtId(SC, mine, SC.extmap[2]!), { id: 2, uri: SC.extmap[2]!.uri })
})

test('연:RULE-ROOM-JOIN-NUMBER-TAGS — 번호표는 offer 의 코덱 줄 전량 · 확장 ID 전량', () => {
  const t = Sdp.numberTags(PUB_OFFER)
  assert.deepEqual(t.codecs, [
    { kind: 'audio', pt: 111, name: 'opus', fmtp: 'minptime=10;useinbandfec=1' },
    { kind: 'video', pt: 102, name: 'H264', fmtp: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f', rtx_pt: 103 },
  ])
  assert.deepEqual(t.extmap.map((e) => e.id), [1, 4, 6, 5])
})

test('연:RULE-LINK-SDP-1PC 통합 offer — 발행 절 · 구독 절 · 데이터 채널이 자리 그대로 한 벌에', () => {
  const ans = Sdp.parse(Sdp.answer(pub, Sdp.parse(PUB_OFFER), () => ROOM_OPUS_FMTP))
  const a = ans.media[0]!
  const sections: Sdp.OneSection[] = [
    { t: 'send', s: { mid: a.mid, kind: 'audio', dir: 'recvonly', codecs: a.codecs, ext: a.ext, rids: [] } },
    { t: 'app', mid: '2' },
    { t: 'recv', row: { ...ROWS[0]!, mid: '32' } },
  ]
  const got = lines(Sdp.onePcOffer(pub, { id: '4611731400430051336', version: 3 }, sections, Sdp.numberTags(PUB_OFFER).extmap))
  assert.equal(got[1], 'o=- 4611731400430051336 3 IN IP4 127.0.0.1')
  assert.equal(got[4], 'a=group:BUNDLE 0 2 32')
  assert.ok(got.includes('a=recvonly') && got.includes('a=sendonly'))
  assert.ok(got.every((l) => !l.startsWith('a=ice-ufrag:subUf1')), '1pc 는 subscribe 자격을 쓰지 않는다')
})

/** 연:EX-LINK-SDP-PUB-ANSWER 의 offer 에서 video 만 시뮬캐스트 발행(l · h)으로 — 한 축만 바꾼다 */
function simulcastOffer(dropVideoFmtp = false): string {
  const out: string[] = []
  let video = false
  for (const l of PUB_OFFER.split('\r\n').filter((x) => x)) {
    if (l.startsWith('m=')) video = l.startsWith('m=video')
    if (video && dropVideoFmtp && l.startsWith('a=fmtp:102 ')) continue
    if (video && l === 'a=inactive') { out.push('a=sendonly', 'a=rid:l send', 'a=rid:h send', 'a=simulcast:send l;h'); continue }
    out.push(l)
  }
  return out.join('\r\n') + '\r\n'
}

const videoOf = (sdp: string): string[] => {
  const all = lines(sdp)
  const at = all.findIndex((l) => l.startsWith('m=video'))
  const end = all.findIndex((l, i) => i > at && l.startsWith('m='))
  return all.slice(at, end)
}

test('연:RULE-LINK-SDP-PUB-MLINE 예외 둘 — 시뮬캐스트 video answer 의 코덱 fmtp 에 x-google-per-layer-pli=1 · RTX 줄은 그대로(대장 C-110)', () => {
  const v = videoOf(Sdp.answer(pub, Sdp.parse(simulcastOffer()), () => ROOM_OPUS_FMTP))
  assert.ok(v.includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;x-google-per-layer-pli=1'), 'C-sym-RULE-LINK-SDP-PUB-MLINE-5① — 시뮬캐스트 발행 answer 의 video 코덱 fmtp 에 x-google-per-layer-pli=1')
  assert.ok(v.includes('a=fmtp:103 apt=102'))
  assert.ok(v.includes('a=simulcast:recv l;h'))
  assert.equal(v.filter((l) => l.includes('x-google-per-layer-pli')).length, 1)
})

test('연:RULE-LINK-SDP-PUB-MLINE 예외 둘 — 코덱 fmtp 줄이 없으면 그것만으로 만든다 · 시뮬캐스트가 아니면 넣지 않는다', () => {
  const v = videoOf(Sdp.answer(pub, Sdp.parse(simulcastOffer(true)), () => ROOM_OPUS_FMTP))
  assert.ok(v.includes('a=fmtp:102 x-google-per-layer-pli=1'), v.join('\n'))
  assert.ok(!Sdp.answer(pub, Sdp.parse(PUB_OFFER), () => ROOM_OPUS_FMTP).includes('x-google-per-layer-pli'))
})

// ══ 누락 시험 웹 SDK 1층 묶음 5 — SDP 조립 · 판정 조건 번호 ══════════════════

const sectionOf = (sdp: string, kind: string): string[] => {
  const all = lines(sdp)
  const at = all.findIndex((l) => l.startsWith(`m=${kind}`))
  const end = all.findIndex((l, i) => i > at && l.startsWith('m='))
  return all.slice(at, end < 0 ? undefined : end)
}

test('C-sym-RULE-LINK-SDP-PUB-MLINE-1 — answer 에 서버가 지원하지 않는 코덱 줄 0', () => {
  const offer = PUB_OFFER.replace('m=video 9 UDP/TLS/RTP/SAVPF 102 103', 'm=video 9 UDP/TLS/RTP/SAVPF 98 102 103').replace('a=rtpmap:102 H264/90000', 'a=rtpmap:98 VP9/90000\r\na=fmtp:98 profile-id=0\r\na=rtpmap:102 H264/90000')
  const v = sectionOf(Sdp.answer(pub, Sdp.parse(offer), () => ROOM_OPUS_FMTP), 'video')
  assert.deepEqual([v[0], v.filter((l) => /:98 /.test(l)).length], ['m=video 7000 UDP/TLS/RTP/SAVPF 102 103', 0], 'C-sym-RULE-LINK-SDP-PUB-MLINE-1 — 서버 미지원(VP9 98) 줄 0 · 지원 코덱만')
})

test('C-sym-RULE-LINK-SDP-PUB-MLINE-2 — answer 의 PT · 프로파일은 offer 원문(다시 매김 0) · opus 는 수신 선호만 answer 값', () => {
  const offer = PUB_OFFER.replace(/ 102 103/, ' 120 121').replace(/:102 /g, ':120 ').replace(/:103 /g, ':121 ').replace('apt=102', 'apt=120').replace('profile-level-id=42e01f', 'profile-level-id=42e01f')
  const prefer = 'minptime=10;useinbandfec=1;usedtx=1'
  const ans = Sdp.answer(pub, Sdp.parse(offer), () => prefer)
  const v = sectionOf(ans, 'video')
  const a = sectionOf(ans, 'audio')
  assert.ok(v.includes('a=rtpmap:120 H264/90000') && v.includes('a=fmtp:120 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f') && v.includes('a=fmtp:121 apt=120'), 'C-sym-RULE-LINK-SDP-PUB-MLINE-2 — PT 120/121 · 프로파일 offer 그대로(다시 매김 0)')
  assert.deepEqual(a.filter((l) => l.startsWith('a=fmtp:111')), [`a=fmtp:111 ${prefer}`], 'C-sym-RULE-LINK-SDP-PUB-MLINE-2 — opus fmtp 는 수신 선호(answer 값)')
})

test('C-sym-RULE-LINK-SDP-PUB-MLINE-4 — answer 의 extmap 번호 = offer 번호(다시 매김 0)', () => {
  const offer = PUB_OFFER.replace(/a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid/g, 'a=extmap:9 urn:ietf:params:rtp-hdrext:sdes:mid').replace(/a=extmap:6 http/g, 'a=extmap:13 http')
  const ans = lines(Sdp.answer(pub, Sdp.parse(offer), () => ROOM_OPUS_FMTP)).filter((l) => l.startsWith('a=extmap:'))
  assert.ok(ans.includes('a=extmap:9 urn:ietf:params:rtp-hdrext:sdes:mid') && ans.some((l) => l.startsWith('a=extmap:13 http')), 'C-sym-RULE-LINK-SDP-PUB-MLINE-4 — answer 에 offer 번호(9 · 13)')
  assert.deepEqual(ans.filter((l) => l.startsWith('a=extmap:1 ') || l.startsWith('a=extmap:6 ')), [], 'C-sym-RULE-LINK-SDP-PUB-MLINE-4 — offer 번호(9 · 13) 그대로 · 서버 번호(1 · 6)로 다시 매김 0')
})

test('C-sym-RULE-LINK-SDP-SUB-MLINE-3 — 코덱 목록에 pt 없는 잔존 항목은 정책표로 채우지 않는다(실패로 · 깨진 SDP 0 줄)', () => {
  const noPt = [{ ...ROWS[0]!, codecs: [{ ...ROWS[0]!.codecs[0]!, pt: undefined }] } as unknown as (typeof ROWS)[number]]
  let sdp: string | undefined
  assert.throws(() => { sdp = Sdp.subOffer(sub, { id: '1', version: 1 }, noPt) }, (e: Error) => e.message.includes(`mid ${ROWS[0]!.mid} `) && e.message.includes('pt'), 'C-sym-RULE-LINK-SDP-SUB-MLINE-3 — pt 없는 줄 → throw(메시지에 mid · 정책표 채움 0)')
  assert.equal(sdp, undefined, 'C-sym-RULE-LINK-SDP-SUB-MLINE-3 — 깨진 SDP 0 줄(만들어진 구독 SDP 없음)')
})

test('C-sym-RULE-LINK-SDP-SUB-MLINE-4① · C-cond-RULE-DOC-COND-INDEX-13① — 구독 SDP 는 배정표 코덱 목록의 fmtp 원문(audio · video) · 모든 m-line 에 sdes:mid 선언', () => {
  const rows = subRows(MLINES, { audio: [{ ...CODECS.audio[0]!, fmtp: 'minptime=10;useinbandfec=1;usedtx=1' }], video: [CODECS.video[0]!, { ...CODECS.video[1]!, fmtp: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f' }] })
  const sdp = Sdp.subOffer(sub, { id: '1', version: 1 }, rows)
  assert.ok(sectionOf(sdp, 'audio').includes('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1'), 'C-sym-RULE-LINK-SDP-SUB-MLINE-4① — audio fmtp 원문')
  assert.ok(lines(sdp).includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f'), 'C-sym-RULE-LINK-SDP-SUB-MLINE-4① — video fmtp 원문')
  const ms = lines(sdp).filter((l) => l.startsWith('m='))
  const mids = lines(sdp).filter((l) => l === 'a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid')
  assert.deepEqual([ms.length, mids.length], [3, 3], 'C-cond-RULE-DOC-COND-INDEX-13① — 구독 SDP 모든 m-line(빈 줄 포함)에 sdes:mid 선언 1')
})

/** 연:EX-LINK-SDP-PUB-ANSWER-RED 의 재료 — 2pc · 정책 opus 원소 red · offer 에 red 111/111(context 202612/20261215a) */
const RED_SC = { ...SC, pc_mode: '2pc' as const, codecs: [{ kind: 'audio' as const, name: 'opus', rtcp_fb: ['transport-cc'], red: true }], extmap: [{ id: 1, uri: 'urn:ietf:params:rtp-hdrext:sdes:mid' }, { id: 4, uri: 'urn:ietf:params:rtp-hdrext:ssrc-audio-level' }] }
const RED_OFFER = [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS *',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63', 'c=IN IP4 0.0.0.0', 'a=mid:0', 'a=sendonly', 'a=rtcp-mux',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', 'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111',
  'a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid', 'a=extmap:4 urn:ietf:params:rtp-hdrext:ssrc-audio-level', '',
].join('\r\n')
const RED_ANSWER = [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS *', 'a=ice-lite',
  'm=audio 7000 UDP/TLS/RTP/SAVPF 63 111', 'c=IN IP4 203.0.113.10', 'a=ice-ufrag:pubUf1', 'a=ice-pwd:pubPw1', `a=fingerprint:${SC.dtls.fingerprint}`, 'a=setup:passive', 'a=mid:0', 'a=rtcp-mux', 'a=recvonly',
  'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10', 'a=rtcp-fb:111 transport-cc',
  'a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid', 'a=extmap:4 urn:ietf:params:rtp-hdrext:ssrc-audio-level',
  'a=candidate:1 1 udp 2113937151 203.0.113.10 7000 typ host generation 0', 'a=end-of-candidates',
]

test('연:EX-LINK-SDP-PUB-ANSWER-RED — red 를 opus 앞에 · fmtp {opus}/{opus} · RED 면 opus useinbandfec 를 뺀다(D8)', () => {
  const w: Sdp.Wire = { sc: RED_SC, creds: { ufrag: 'pubUf1', pwd: 'pubPw1' }, udp: true, red: true }
  assert.deepEqual(lines(Sdp.answer(w, Sdp.parse(RED_OFFER), () => ROOM_OPUS_FMTP)), RED_ANSWER)
  const off = lines(Sdp.answer({ ...w, red: false }, Sdp.parse(RED_OFFER), () => ROOM_OPUS_FMTP))
  assert.ok(off.includes('m=audio 7000 UDP/TLS/RTP/SAVPF 111') && !off.some((l) => l.includes('red/')), '클라 설정이 끄면 red 를 남기지 않는다 · opus fmtp 는 바탕 그대로')
  assert.ok(off.includes(`a=fmtp:111 ${ROOM_OPUS_FMTP}`))
  assert.equal(Sdp.serverRed(RED_SC), true)
  assert.equal(Sdp.serverRed(SC), false, '정책 opus 원소에 red 가 없으면 서버가 RED 를 안 받는다')
  const wrong = RED_OFFER.replace('a=fmtp:63 111/111', 'a=fmtp:63 111/109')
  assert.ok(!lines(Sdp.answer(w, Sdp.parse(wrong), () => ROOM_OPUS_FMTP)).some((l) => l.includes('red/')), 'fmtp 가 그 opus PT 만 가리키지 않으면 red 를 남기지 않는다')
  const three = RED_OFFER.replace('a=fmtp:63 111/111', 'a=fmtp:63 111/111/111')
  assert.ok(lines(Sdp.answer(w, Sdp.parse(three), () => ROOM_OPUS_FMTP)).includes('a=rtpmap:63 red/48000/2'), '토큰 셋이 모두 그 opus PT 면 red 를 남긴다(libwebrtc CheckRedParameters 2~32)')
})

test('red fmtp 토큰 잣대 — 2~32 개 · 모두 그 opus PT(context 202612/20261215a 1-4c)', () => {
  assert.ok(Sdp.redPointsAt('111/111', 111))
  assert.ok(Sdp.redPointsAt(' 111/111/111 ', 111))
  assert.ok(Sdp.redPointsAt(Array(32).fill('111').join('/'), 111), '32 개가 상한')
  assert.ok(!Sdp.redPointsAt(Array(33).fill('111').join('/'), 111), '33 개면 RED 없음')
  assert.ok(!Sdp.redPointsAt('111', 111), '토큰 하나면 RED 없음')
  assert.ok(!Sdp.redPointsAt('111/109', 111))
  assert.ok(!Sdp.redPointsAt('111//111', 111), '빈 토큰이면 RED 없음')
  assert.ok(!Sdp.redPointsAt(undefined, 111))
})

test('연:RULE-LINK-SDP-1PC-FILL RED — 확정본의 red 가 재협상 발행 절(방 코덱 고르기 뒤)에도 남는다 · 발행 PT 는 opus', () => {
  const first = Sdp.parse(RED_ANSWER.join('\r\n') + '\r\n')
  const opus = first.media[0]!.codecs
  assert.equal(opus.length, 1, 'red 는 코덱이 아니라 opus 에 딸린 칸')
  assert.equal(opus[0]!.pt, 111)
  assert.equal(opus[0]!.red, 63)
  const picked = pickRoom(opus, { name: 'opus' })
  const sec: Sdp.SendSection = { mid: '0', kind: 'audio', dir: 'recvonly', codecs: picked, ext: [], rids: [] }
  const out = lines(Sdp.onePcOffer({ sc: RED_SC, creds: { ufrag: 'u', pwd: 'p' }, udp: true }, { id: '1', version: 3 }, [{ t: 'send', s: sec }], []))
  assert.ok(out.includes('m=audio 7000 UDP/TLS/RTP/SAVPF 63 111') && out.includes('a=fmtp:63 111/111') && out.includes('a=fmtp:111 minptime=10'), `1pc 재협상 원격 offer 에 red 가 opus 앞 ${out.join(' | ')}`)
})

test('연:EX-LINK-SDP-SUB-OFFER-RED — 표 opus 원소에 red_pt 가 오면 red 를 opus 앞에 쓴다', () => {
  const codecs = { audio: [{ codec: 'opus', pt: 111, fmtp: 'minptime=10;useinbandfec=1', red_pt: 63 }], video: [] }
  const rows = subRows([{ mid: '0', kind: 'audio', track_id: 'ptt-r1-audio', room_id: 'r1', ssrc: 2147484649, stream_id: 'ox-ptt' }], codecs)
  const out = lines(Sdp.subOffer({ sc: RED_SC, creds: { ufrag: 'subUf1', pwd: 'subPw1' }, udp: true }, { id: '1756000000000', version: 1 }, rows))
  const m = out.slice(out.findIndex((l) => l.startsWith('m=audio')))
  assert.deepEqual(m.slice(0, 1), ['m=audio 7000 UDP/TLS/RTP/SAVPF 63 111'])
  assert.deepEqual(m.filter((l) => l.startsWith('a=rtpmap') || l.startsWith('a=fmtp')), ['a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1'], 'SUB-FMTP-MUST — red_pt 가 오면 반드시')
})
