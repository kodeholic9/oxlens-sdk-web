// author: kodeholic (powered by Claude)
// 연:TRN.frame.DC · 연:RULE-FLR-HEADER~TLV — 판정 근거는 규격 벡터(oxlens-spec/vectors/mbcp.json)와 생성 codec 이다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as C from '../src/internal/wire/floor_codec.js'
import * as Mbcp from '../src/internal/flr/mbcp.js'

declare const __SPEC_VECTORS__: string

interface Vector {
  readonly name: string
  readonly hex: string
  readonly expect: { type?: number; ack?: boolean; tlvs?: { id: number; hex: string }[]; drop?: boolean; reencode?: boolean }
}

const bytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
const hexOf = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')

test('규격 벡터 전량 — 생성 codec 이 읽고 다시 싣는다', () => {
  const doc = JSON.parse(readFileSync(join(__SPEC_VECTORS__, 'mbcp.json'), 'utf8')) as { cases: Vector[] }
  assert.ok(doc.cases.length > 0)
  for (const c of doc.cases) {
    const got = C.decode(bytes(c.hex))
    if (c.expect.drop) { assert.equal(got, null, c.name); continue }
    assert.ok(got, c.name)
    assert.equal(got.type, c.expect.type, `${c.name}: type`)
    assert.equal(got.ack, c.expect.ack, `${c.name}: A`)
    assert.deepEqual(got.fields.map((f) => ({ id: f.id, hex: hexOf(f.value) })), c.expect.tlvs, `${c.name}: TLV`)
    if (c.expect.reencode !== false) assert.equal(hexOf(C.encode(got)), c.hex, `${c.name}: 왕복`)
  }
})

test('연:TRN.frame.DC — ver · svc 0x01 · len(BE) · 잘린 프레임은 조용히 버린다', () => {
  const f = Mbcp.release('r1')
  assert.equal(hexOf(f.subarray(0, 4)), '01010006')
  assert.equal(Mbcp.unwrap(f.subarray(0, 5)), null)
  assert.equal(Mbcp.unwrap(Uint8Array.of(1, 2, 0, 0)), null, '발언권 svc 만 푼다')
})

test('연:RULE-FLR-TLV — 우선순위 0(보통)은 싣지 않는다 · 실으면 값 + 예비', () => {
  assert.equal(hexOf(Mbcp.unwrap(Mbcp.request('r1', 0))!), '00011d027231', 'CP-MSG-FLOOR-REQUEST①② — 필수 TLV 0x1D 하나 · 우선순위 0 은 TLV 0 없음 · 시간(1) 0 · 첫 칸 A 비트 0')
  assert.equal(hexOf(Mbcp.unwrap(Mbcp.request('r1', 5))!), '00021d0272310002' + '0500', 'CP-MSG-FLOOR-REQUEST①② — 우선순위가 0 이 아니면 TLV 0 만 더한다 · 시간(1) 0 · A 비트 0')
})

test('연:RULE-FLR-ROOM-KEY — 방 키는 0x1D 단일 · 없으면 버린다', () => {
  const taken = Mbcp.wrap(C.encode(C.buildTaken({ speaker: 'u2', seq: 7, room: 'ch-3' })))
  assert.deepEqual(Mbcp.parse(taken), { room: 'ch-3', rx: { t: 'TAKEN', ack: true, speaker: 'u2', seq: 7 } })
  const noRoom = Mbcp.wrap(C.encode({ type: C.Type.TAKEN, ack: true, fields: [{ id: C.TlvId.SPEAKER, value: Uint8Array.of(0x75) }, { id: C.TlvId.SEQ, value: Uint8Array.of(0, 7) }] }))
  assert.equal(Mbcp.parse(noRoom), null)
})

test('연:RULE-FLR-MSG-TYPES · 연:RULE-FLR-SEQ — ACK 은 받은 종류만 되돌린다(일련번호 없음 · 원문 8.2.13)', () => {
  const m = C.decode(Mbcp.unwrap(Mbcp.ack('r1', 'GRANTED'))!)!
  assert.equal(m.type, C.Type.ACK)
  assert.deepEqual(C.readAck(m).value, { of: C.Type.GRANTED, room: 'r1' })
  assert.equal(m.fields.some((f) => f.id === C.TlvId.SEQ), false)
})

// ══ 누락 시험 웹 SDK 1층 묶음 7 — 발언권 메시지의 클라 송신 형 ══════════════════

test('CP-MSG-FLOOR-QUEUE-POS-REQUEST① — 클라의 순번 질의는 종류 8 · TLV 는 방 키(0x1D) 하나뿐 · A 안 세움', () => {
  const m = C.decode(Mbcp.unwrap(Mbcp.queuePosRequest('ch-3'))!)!
  assert.deepEqual([m.type, m.ack, m.fields.map((f) => f.id), new TextDecoder().decode(m.fields[0]!.value)], [C.Type.QPOS_REQ, false, [0x1d], 'ch-3'], 'CP-MSG-FLOOR-QUEUE-POS-REQUEST① — QPOS_REQ · TLV [0x1D] · 방 ch-3')
})

test('CP-MSG-FLOOR-RELEASE① — 클라의 반환은 종류 RELEASE · TLV 는 방 키(0x1D) 하나뿐 · A 비트는 선다(우리 이탈 DEV-FLR-RELEASE-ACK)', () => {
  const m = C.decode(Mbcp.unwrap(Mbcp.release('ch-3'))!)!
  assert.deepEqual([m.type, m.fields.map((f) => f.id), new TextDecoder().decode(m.fields[0]!.value)], [C.Type.RELEASE, [0x1d], 'ch-3'], 'CP-MSG-FLOOR-RELEASE① — RELEASE · TLV [0x1D] · 방 ch-3')
  assert.equal(m.ack, true, 'CP-MSG-FLOOR-RELEASE② — 클라 RELEASE 는 A 비트를 세운다')
})

test('CP-MSG-FLOOR-ACK① — 클라 ACK 은 TLV 12(받은 종류) · 0x1D(받은 방) 둘 — 대상 것을 그대로 되돌린다', () => {
  for (const [of, type] of [['TAKEN', C.Type.TAKEN], ['GRANTED', C.Type.GRANTED], ['DENY', C.Type.DENY]] as const) {
    const m = C.decode(Mbcp.unwrap(Mbcp.ack('ch-3', of))!)!
    assert.deepEqual([m.type, m.fields.map((f) => f.id), C.readAck(m).value], [C.Type.ACK, [12, 0x1d], { of: type, room: 'ch-3' }], `CP-MSG-FLOOR-ACK① — ${of} 의 ACK: TLV [12 · 0x1D] · 종류 ${of} · 방 ch-3 에코`)
  }
})
