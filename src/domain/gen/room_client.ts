// ★생성 파일 — gen/axis_client.mts 가 원천(context/spec/protocol · areas/room/behavior)에서 짓는다. 손으로 고치지 않는다.
// IR sha256 3007f8e04023de4e · 영역 ROOM 클라 상태기. 같은 원천의 검증 모형과 한 뿌리다.
// 집행은 부르는 쪽 몫이다 — out(보낼 것) · fx(이 영역의 효과 — 앱 알림 등) · seams(다른 영역 입구로 — 받는 곳은 위가 정했다) · start(새로 걸 타이머). armed() 밖의 타이머는 멈춘다.
/* eslint-disable */

export type RoomSt = 'NONE' | 'JOINING' | 'JOINED' | 'LEAVING'
export type PcMode = '1pc' | '2pc'
export type Conn = 'DISCONNECTED' | 'CONNECTING' | 'ACTIVE' | 'RESUMING'
export type Part = 'req' | 'res' | 'fail' | 'body'
export type RoomEv = 'affiliation' | 'sync_required'
export type Fx = 'app.bug' | 'app.join_failed' | 'app.joined' | 'app.left' | 'app.members' | 'app.room_gone' | 'http.abandon' | 'ws.abandon'
export type SeamFx = 'aff.down' | 'aff.implicit' | 'aff.join_failed' | 'aff.leave' | 'floor.join' | 'floor.leave' | 'link.epoch_changed' | 'link.revive' | 'link.room_left' | 'link.server_ice' | 'link.table' | 'pub.room_down' | 'pub.room_gone' | 'pub.room_left' | 'ready.tracks' | 'room.sub_rooms' | 'sdp.rebuild' | 'store.drop' | 'sub.drop' | 'trk.delta' | 'trk.snapshot'
export type TimerName = never

/** 클라 상태 — 원천 ROOM K */
export interface St {
  /** ★그 방이 붙은 미디어 서버 — 입장 응답 server_config.sfu_id(0 = 아직) · 같은 방의 SUB · TRK · FLR 은 사본 없이 이것으로 서버를 안다(202610/20261013a 축 B) */
  readonly sfu: number
  /** 방 상태(§[RULE-ROOM-STATES]) */
  readonly rs: RoomSt
  /** 보관본의 version.seq — 이 번호의 내용을 들고 있다(§[RULE-ROOM-VERSION-CLIENT-RULES]) */
  readonly cseq: number
  /** 보관본의 version.epoch — 이 기동의 내용이다(0 = 보관본 없음 · 규칙 1) */
  readonly cepoch: number
  /** 그 방 재동기(GET /rooms)가 진행 중이다(§[RULE-ROOM-TIMERS-MEDIA] 재동기 in-flight) */
  readonly rsync: boolean
  /** 재동기 중에 버린 델타의 가장 큰 seq — 응답이 이보다 낮으면 따라잡지 못한 것이다(DEV-ROOM-INFLIGHT-AHEAD) */
  readonly ahead: number
  /** 4009 를 받아 retry_after_ms 를 기다린다(§[ROOM.C.JOINING] 6) */
  readonly retry: boolean
  /** 입장 요청이 나가 있는 동안 앱이 나가려 했다 — 응답을 기다렸다가 성공이면 ROOM_LEAVE 를 보낸다(DEV-ROOM-LEAVE-WHILE-JOINING) */
  readonly quit: boolean
  /** ★앱이 이 방에 있으라고 했다 — 앱의 지시(입장 · 퇴장)와 앱에 알린 끝에서만 바뀐다. 지금 들어가 있는지(rs)에서 뽑지 않는다(DEV-ROOM-REJOIN-LIST) · 재구축은 이 방에 다시 들어간다 */
  readonly want: boolean
  /** 앱이 시킨 입장에 아직 답하지 않았다 — 앱의 입장 지시로 서고, 들어갔거나 앱에 알린 끝이면 내린다 · SDK 가 스스로 다시 들어가는 입장은 세우지 않는다(포기한 미디어를 다시 세우는 것은 앱의 입장뿐 — DEV-LINK-GIVE-UP) */
  readonly byApp: boolean
  /** 마지막으로 안 그 방 입장의 join_id(§[RULE-ROOM-JOIN-ID] — 모형은 세대 수 · 0 = 모름) — 재구축의 다시 입장이 갈아 끼울 값으로 싣는다(§[RULE-ROOM-JOIN-REPLACE]) */
  readonly jid: number
  /** jid 가 서버의 지금 입장이다 — 입장 응답을 받았다 · 입장 요청을 보내면 거짓(그 요청이 값을 바꿨을 수 있다) · 퇴장이 그 값을 싣는다(거짓이면 비운다 — §[RULE-ROOM-LEAVE-FORM]) */
  readonly jsure: boolean
}
export const initial = (): St => ({ sfu: 0, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, quit: false, want: false, byApp: false, jid: 0, jsure: false })

/** 이 상태기가 내는 것 */
export type Tx =
  | { readonly ws: 'ROOM_JOIN'; readonly part: 'req'; readonly join_id: number }
  | { readonly ws: 'ROOM_LEAVE'; readonly part: 'req'; readonly join_id: number }
  | { readonly ws: 'GET_ROOM'; readonly part: 'req'; readonly tracks: number }
/** 다른 영역으로 — 받는 영역(to) · 받는 개체(at: all = 그 영역 개체 전부 · self = 같은 개체 · sameServer · sameRoom) */
export interface Seam { readonly fx: SeamFx; readonly to: string; readonly at: string }
/** 한 걸음의 결과 — label 은 원천의 동작 라벨 */
export interface Step { readonly s: St; readonly label: string; readonly out: readonly Tx[]; readonly fx: readonly Fx[]; readonly seams: readonly Seam[]; readonly start: readonly TimerName[] }

/** 이음매 — 이 영역이 내는 건너가는 효과와 그것을 받는 입구(위가 정한다 · IR seams) */
export const SEAMS = {
  'aff.down': { to: 'AFF', react: ['CDown'] },
  'aff.implicit': { to: 'AFF', react: ['CImplicit'] },
  'aff.join_failed': { to: 'AFF', react: ['CJoinFailed'] },
  'aff.leave': { to: 'AFF', react: ['CLeft'] },
  'floor.join': { to: 'FLR', react: ['CJoin'] },
  'floor.leave': { to: 'FLR', react: ['CLeave'] },
  'link.epoch_changed': { to: 'LINK', react: ['CEpochChanged'] },
  'link.revive': { to: 'LINK', react: ['CRevive'] },
  'link.room_left': { to: 'LINK', react: ['CRoomLeft'] },
  'link.server_ice': { to: 'LINK', react: ['CServerIce'] },
  'link.table': { to: 'LINK', react: ['CTableCarried'] },
  'pub.room_down': { to: 'PUB', react: ['CRoomGone'] },
  'pub.room_gone': { to: 'PUB', react: ['CRoomGone'] },
  'pub.room_left': { to: 'PUB', react: ['CRoomGone'] },
  'ready.tracks': { to: 'SUB', react: ['CReady'] },
  'room.sub_rooms': { to: 'ROOM', react: ['CSubRooms'] },
  'sdp.rebuild': { to: 'LINK', react: ['CRenego'] },
  'store.drop': { to: 'TRK', react: ['CStoreDrop'] },
  'sub.drop': { to: 'SUB', react: ['CDropRoom'] },
  'trk.delta': { to: 'TRK', react: ['CTrackEvent', 'CTrackState'] },
  'trk.snapshot': { to: 'TRK', react: ['CSnapshot'] },
} as const
/** 이음매가 부르는 입구 — 다른 영역(또는 이 영역)의 효과가 부른다 · 부르는 곳은 위가 정했다(아래가 넣는 사건이 아니다) */
export const REACTS = {
  subRooms: ['ROOM:room.sub_rooms'],
  downAll: ['SES:rooms.down_all', 'LINK:store.drop_server'],
  closeAll: ['SES:rooms.close_all'],
  rejoin: ['SES:rooms.rejoin', 'LINK:rooms.rejoin_server'],
  resumeSnap: ['SES:rooms.snapshot'],
} as const
/** 읽는 것 — 판단이 다른 영역 상태를 읽는 인자(부르는 쪽이 넣는다 · 무엇을 읽는지는 위가 정한다) */
export const READS = {
  'joinRes.pcm': ['SES.pcm'],
  'leave.off': ['SES.cs'],
} as const

/** 원장 — 타이머(ms) · 횟수 */
export const TIMER_MS: Partial<Record<TimerName, number>> = {  }
export const COUNTS = { BundleCap: 128, ClientMlines: 32, Sub1pc: 96, Sub2pc: 128, DispatchCh: 20, SlotBudget: 40, FullAudio: 25, FullVideo: 25, MaxRooms: 20 } as const

const done = (prev: St, s: St, label: string, out: Tx[], fx: Fx[], seams: Seam[], start: TimerName[]): Step => {
  for (const t of armed(s)) if (!armed(prev).includes(t) && !start.includes(t)) start.push(t)
  return { s, label, out, fx, seams, start }
}

/** 지금 돌아야 하는 타이머 — 원천 timer(…).armed */
export function armed(s: St): TimerName[] {
  const on: TimerName[] = []
  return on
}

/** 앱이 방에 들어가려 한다(§[ROOM.C.NONE.join]) (앱: 앱이 방에 들어가려 한다) — 받는 상태 밖이면 null(사건이 없던 것) */
export function join(s: St): Step | null {
  if (!(s.rs === 'NONE')) return null
  return done(s, { ...s, rs: 'JOINING', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, quit: false, want: true, byApp: true, jid: s.want ? s.jid : 0, jsure: false }, 'ROOM.C.NONE.join', [{ ws: 'ROOM_JOIN', part: 'req', join_id: s.want ? s.jid : 0 }], [], [], [])
}

/** ROOM_JOIN 응답을 받았다(§[ROOM.C.JOINING.join_ok] · §[ROOM.C.JOINING]) (받음: ROOM_JOIN) — 받는 상태 밖이면 null(사건이 없던 것) · 읽는 것: pcm = SES.pcm */
export function joinRes(s: St, m: { readonly code: number; readonly join_id: number; readonly part: Part; readonly server_config: { readonly pc_mode: PcMode; readonly sfu_id: number }; readonly version: { readonly epoch: number; readonly seq: number } }, pcm: PcMode): Step | null {
  if (!(s.rs === 'JOINING')) return null
  if (m.part === 'res' && s.quit) {
    return done(s, { ...s, rs: 'LEAVING', quit: false, sfu: m.server_config.sfu_id, jid: m.join_id, jsure: true }, 'ROOM.C.JOINING.join_ok_quit', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: m.join_id }], [], [{ fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'room.sub_rooms', to: 'ROOM', at: 'sameServer' }], [])
  }
  if (m.part !== 'res' && s.quit && m.code >= 2000) {
    return done(s, { ...s, rs: 'NONE', quit: false, retry: false, jid: 0 }, 'ROOM.C.JOINING.join_fail_quit', [], ['app.left'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (m.part === 'res' && m.server_config.pc_mode !== pcm) {
    return done(s, { ...s, rs: 'LEAVING', want: false, byApp: false, sfu: m.server_config.sfu_id, jid: m.join_id, jsure: true }, 'ROOM.C.JOINING.join_pc_mismatch', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: m.join_id }], ['app.join_failed'], [{ fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'room.sub_rooms', to: 'ROOM', at: 'sameServer' }], [])
  }
  if (m.part === 'res' && !s.byApp) {
    return done(s, { ...s, rs: 'JOINED', cseq: m.version.seq, cepoch: m.version.epoch, sfu: m.server_config.sfu_id, jid: m.join_id, jsure: true }, 'ROOM.C.JOINING.rejoin_ok', [], ['app.joined'], [{ fx: 'trk.snapshot', to: 'TRK', at: 'self' }, { fx: 'link.server_ice', to: 'LINK', at: 'sameServer' }, { fx: 'link.table', to: 'LINK', at: 'sameServer' }, { fx: 'sdp.rebuild', to: 'LINK', at: 'sameServer' }, { fx: 'ready.tracks', to: 'SUB', at: 'self' }, { fx: 'room.sub_rooms', to: 'ROOM', at: 'sameServer' }, { fx: 'floor.join', to: 'FLR', at: 'self' }, { fx: 'aff.implicit', to: 'AFF', at: 'self' }], [])
  }
  if (m.part === 'res') {
    return done(s, { ...s, rs: 'JOINED', cseq: m.version.seq, cepoch: m.version.epoch, sfu: m.server_config.sfu_id, jid: m.join_id, jsure: true, byApp: false }, 'ROOM.C.JOINING.join_ok', [], ['app.joined'], [{ fx: 'trk.snapshot', to: 'TRK', at: 'self' }, { fx: 'link.server_ice', to: 'LINK', at: 'sameServer' }, { fx: 'link.table', to: 'LINK', at: 'sameServer' }, { fx: 'sdp.rebuild', to: 'LINK', at: 'sameServer' }, { fx: 'ready.tracks', to: 'SUB', at: 'self' }, { fx: 'room.sub_rooms', to: 'ROOM', at: 'sameServer' }, { fx: 'floor.join', to: 'FLR', at: 'self' }, { fx: 'aff.implicit', to: 'AFF', at: 'self' }, { fx: 'link.revive', to: 'LINK', at: 'sameServer' }], [])
  }
  if (m.code === 4009) {
    return done(s, { ...s, retry: true }, 'ROOM.C.JOINING.join_4009', [], [], [], [])
  }
  if (m.code < 2000) {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, jid: 0 }, 'ROOM.C.JOINING.join_1xxx', [], ['app.bug'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  return done(s, { ...s, rs: 'NONE', want: false, byApp: false, jid: 0 }, 'ROOM.C.JOINING.join_fail', [], ['app.join_failed'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
}

/** 4009 의 retry_after_ms 하한이 지났다(서버가 준 값 — 원장 시한이 아니다) (바깥: 4009 의 retry_after_ms 하한이 지났다) — 받는 상태 밖이면 null(사건이 없던 것) */
export function retryDue(s: St): Step | null {
  if (!(s.rs === 'JOINING' && s.retry)) return null
  return done(s, { ...s, retry: false }, 'ROOM.C.JOINING.retry_join', [{ ws: 'ROOM_JOIN', part: 'req', join_id: s.jid }], [], [], [])
}

/** 앱이 나가려 한다(§[ROOM.C.JOINED.leave]) · JOINING 이면 4009 대기를 멈춘다 · 끊긴 중이면 그 자리에서 끝난다(DEV-ROOM-LEAVE-OFFLINE) (앱: 앱이 방을 나가려 한다) — 받는 상태 밖이면 null(사건이 없던 것) · 읽는 것: off = SES.cs */
export function leave(s: St, off: boolean): Step | null {
  if (!(s.rs === 'JOINED' || (s.rs === 'JOINING' && !s.quit) || (s.rs === 'NONE' && s.want))) return null
  if (off && s.rs === 'NONE') {
    return done(s, { ...s, want: false, byApp: false, jid: 0, jsure: false }, 'ROOM.C.NONE.app_leave_off', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: s.jsure ? s.jid : 0 }], ['app.left'], [{ fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (off && s.rs === 'JOINING' && !s.retry) {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, jid: 0, jsure: false }, 'ROOM.C.JOINING.app_leave_off', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: 0 }], ['ws.abandon', 'app.left'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (off && s.rs === 'JOINED') {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, cseq: 0, cepoch: 0, rsync: false, ahead: 0, jid: 0, jsure: false }, 'ROOM.C.JOINED.leave_off', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: s.jid }], ['http.abandon', 'app.left'], [{ fx: 'floor.leave', to: 'FLR', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }, { fx: 'pub.room_left', to: 'PUB', at: 'sameRoom' }, { fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (s.rs === 'NONE') {
    return done(s, { ...s, rs: 'LEAVING', want: false, byApp: false }, 'ROOM.C.NONE.app_leave', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: s.jsure ? s.jid : 0 }], [], [{ fx: 'aff.leave', to: 'AFF', at: 'self' }], [])
  }
  if (s.rs === 'JOINING' && s.retry) {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, retry: false }, 'ROOM.C.JOINING.app_leave', [], ['app.left'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (s.rs === 'JOINING') {
    return done(s, { ...s, want: false, byApp: false, quit: true }, 'ROOM.C.JOINING.app_leave_wait', [], [], [], [])
  }
  return done(s, { ...s, rs: 'LEAVING', want: false, byApp: false, rsync: false, ahead: 0 }, 'ROOM.C.JOINED.leave', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: s.jid }], ['http.abandon'], [{ fx: 'floor.leave', to: 'FLR', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }, { fx: 'pub.room_left', to: 'PUB', at: 'sameRoom' }], [])
}

/** ROOM_LEAVE 응답을 받았다(§[RULE-ROOM-LEAVE-RES]) (받음: ROOM_LEAVE) */
export function leaveRes(s: St, m: { readonly part: Part }): Step {
  if (s.rs !== 'LEAVING') {
    return done(s, s, 'ROOM.C.any.leave_res_stale', [], [], [], [])
  }
  if (m.part === 'res') {
    return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, jid: 0, jsure: false }, 'ROOM.C.LEAVING.leave_ok', [], ['app.left'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, jid: 0, jsure: false }, 'ROOM.C.LEAVING.leave_fail', [], ['app.left'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
}

/** version 을 실은 통지를 받았다 — ACK · 판정(§[RULE-ROOM-VERSION-CLIENT-RULES] 규칙 3~5) · 반영(§[RULE-ROOM-NOTE-ORDER]) (받음: PARTICIPANT_EVENT · PARTICIPANT_STATE · TRACK_EVENT · TRACK_STATE) */
export function delta(s: St, m: { readonly t: 'PARTICIPANT_EVENT' | 'PARTICIPANT_STATE' | 'TRACK_EVENT' | 'TRACK_STATE'; readonly version: { readonly epoch: number; readonly seq: number } }, bare: boolean): Step {
  if (s.rs !== 'JOINED') {
    return done(s, s, 'ROOM.C.any.delta_not_joined', [], [], [], [])
  }
  if (bare) {
    return done(s, s, 'ROOM.C.JOINED.delta_bare', [], ['app.members'], [], [])
  }
  if (m.version.epoch !== s.cepoch) {
    return done(s, s, 'ROOM.C.JOINED.delta_epoch', [], [], [{ fx: 'link.epoch_changed', to: 'LINK', at: 'sameServer' }], [])
  }
  if (m.version.seq <= s.cseq) {
    return done(s, s, 'ROOM.C.JOINED.delta_old', [], [], [], [])
  }
  if (m.version.seq === s.cseq + 1 && (m.t === 'TRACK_EVENT' || m.t === 'TRACK_STATE')) {
    return done(s, { ...s, cseq: m.version.seq }, 'ROOM.C.JOINED.delta_apply_track', [], [], [{ fx: 'trk.delta', to: 'TRK', at: 'self' }], [])
  }
  if (m.version.seq === s.cseq + 1) {
    return done(s, { ...s, cseq: m.version.seq }, 'ROOM.C.JOINED.delta_apply', [], ['app.members'], [{ fx: 'trk.delta', to: 'TRK', at: 'self' }], [])
  }
  if (s.rsync) {
    return done(s, { ...s, ahead: m.version.seq > s.ahead ? m.version.seq : s.ahead }, 'ROOM.C.JOINED.delta_gap_inflight', [], [], [], [])
  }
  return done(s, { ...s, rsync: true }, 'ROOM.C.JOINED.delta_gap', [{ ws: 'GET_ROOM', part: 'req', tracks: 1 }], [], [], [])
}

/** ROOM_EVENT 를 받았다 — version 없음 · 견주지 않는다(§[RULE-ROOM-NOTE-ORDER] · §[RULE-ROOM-VERSION-CLIENT-RULES] 종결) (받음: ROOM_EVENT) */
export function roomEvent(s: St, m: { readonly type: RoomEv }): Step {
  if (s.rs !== 'JOINED') {
    return done(s, s, 'ROOM.C.any.room_event_not_joined', [], [], [], [])
  }
  if (m.type === 'affiliation') {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, cseq: 0, cepoch: 0, rsync: false, ahead: 0, jid: 0, jsure: false }, 'ROOM.C.JOINED.kicked', [], ['http.abandon', 'app.room_gone'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'floor.leave', to: 'FLR', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }, { fx: 'pub.room_gone', to: 'PUB', at: 'sameRoom' }], [])
  }
  if (s.rsync) {
    return done(s, s, 'ROOM.C.JOINED.sync_required_inflight', [], [], [], [])
  }
  return done(s, { ...s, rsync: true }, 'ROOM.C.JOINED.sync_required', [{ ws: 'GET_ROOM', part: 'req', tracks: 1 }], [], [], [])
}

/** GET /rooms/{room_id}?tracks=1 응답을 받았다(§[ROOM.C.JOINED] 3 · §[ROOM.http.GET_ROOM] · §[RULE-ROOM-VERSION-CLIENT-RULES] 규칙 2) (받음: GET_ROOM) */
export function snapshot(s: St, m: { readonly version: { readonly epoch: number; readonly seq: number } }): Step {
  if (s.rs !== 'JOINED' || !s.rsync) {
    return done(s, s, 'ROOM.C.any.snapshot_stale', [], [], [], [])
  }
  if (m.version.epoch !== s.cepoch) {
    return done(s, { ...s, rsync: false, ahead: 0 }, 'ROOM.C.JOINED.snapshot_epoch', [], [], [{ fx: 'link.epoch_changed', to: 'LINK', at: 'sameServer' }], [])
  }
  if (m.version.seq < s.ahead) {
    return done(s, { ...s, cseq: m.version.seq > s.cseq ? m.version.seq : s.cseq, ahead: 0 }, 'ROOM.C.JOINED.snapshot_short', [{ ws: 'GET_ROOM', part: 'req', tracks: 1 }], [], [], [])
  }
  if (m.version.seq < s.cseq) {
    return done(s, { ...s, rsync: false, ahead: 0 }, 'ROOM.C.JOINED.snapshot_behind', [], [], [], [])
  }
  return done(s, { ...s, cseq: m.version.seq, rsync: false, ahead: 0 }, 'ROOM.C.JOINED.snapshot', [], ['app.members'], [{ fx: 'trk.snapshot', to: 'TRK', at: 'self' }, { fx: 'sdp.rebuild', to: 'LINK', at: 'sameServer' }, { fx: 'ready.tracks', to: 'SUB', at: 'self' }], [])
}

/** 같은 서버 방의 입장 응답이 왔다 — 응답 affiliation.sub_rooms 가 그 서버의 진실이다(RULE-ROOM-JOIN-PROC) · listed = 이 방이 그 목록에 있다 */
export function subRooms(s: St, listed: boolean): Step {
  if (s.rs === 'JOINED' && !listed) {
    return done(s, { ...s, rs: 'JOINING', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, jid: 0, jsure: false }, 'ROOM.C.JOINED.not_in_sub_rooms', [{ ws: 'ROOM_JOIN', part: 'req', join_id: 0 }], ['http.abandon'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'floor.leave', to: 'FLR', at: 'self' }, { fx: 'aff.down', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }, { fx: 'pub.room_down', to: 'PUB', at: 'sameRoom' }], [])
  }
  return done(s, s, 'ROOM.C.any.sub_rooms_ok', [], [], [], [])
}

/** 재구축으로 방을 내린다 — 세션 전체면 전부 · 그 서버면 그 서버 방(§[RULE-SES-REBUILD] 2 · RULE-LINK-RECOVERY-REBUILD) */
export function downAll(s: St): Step {
  if (s.rs === 'LEAVING') {
    return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, jid: 0, jsure: false }, 'ROOM.C.LEAVING.down', [], ['http.abandon', 'ws.abandon', 'app.left'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }], [])
  }
  if (s.rs === 'JOINING' && s.quit) {
    return done(s, { ...s, rs: 'LEAVING', quit: false, cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, jid: 0, jsure: false }, 'ROOM.C.JOINING.down_quit', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: 0 }], ['http.abandon', 'ws.abandon'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }], [])
  }
  return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false }, 'ROOM.C.any.down', [], ['http.abandon', 'ws.abandon'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'aff.down', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }], [])
}

/** 응답 없이 버려진 입장 · 퇴장 요청 — 상태를 맞추고 앱에 알린다(§[RULE-TRN-REQ-ABANDON]) (바깥: 그 방의 입장 · 퇴장 요청이 기한(T-req)을 넘겼다 — 응답 없이 버린다(운반 · RULE-TRN-REQ-LIFE 5)) — 받는 상태 밖이면 null(사건이 없던 것) */
export function reqExpired(s: St): Step | null {
  if (!((s.rs === 'JOINING' && !s.retry) || s.rs === 'LEAVING')) return null
  if (s.rs === 'JOINING' && s.quit) {
    return done(s, { ...s, rs: 'NONE', quit: false, jid: 0, jsure: false }, 'ROOM.C.JOINING.expired_quit', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: 0 }], ['ws.abandon', 'app.left'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  if (s.rs === 'JOINING') {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, jid: 0, jsure: false }, 'ROOM.C.JOINING.expired', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: 0 }], ['ws.abandon', 'app.join_failed'], [{ fx: 'aff.join_failed', to: 'AFF', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
  }
  return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, jid: 0, jsure: false }, 'ROOM.C.LEAVING.expired', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: s.jsure ? s.jid : 0 }], ['ws.abandon', 'app.left'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }], [])
}

/** 세션이 끝났다 — 방을 전부 내리고 다시 들어갈 방 표시를 지운다(DEV-SES-FRESH-REJOIN · 앱이 다시 들어간다) */
export function closeAll(s: St): Step {
  return done(s, { ...s, rs: 'NONE', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, want: false, byApp: false, jid: 0, jsure: false }, 'ROOM.C.any.close_all', [], ['http.abandon', 'ws.abandon'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }], [])
}

/** 재구축 — 내렸던 방에 다시 들어간다(§[RULE-SES-REBUILD] 3 · RULE-LINK-RECOVERY-REBUILD) — 받는 상태 밖이면 null(사건이 없던 것) */
export function rejoin(s: St): Step | null {
  if (!(s.rs === 'NONE' && s.want)) return null
  return done(s, { ...s, rs: 'JOINING', cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, jsure: false }, 'ROOM.C.NONE.rejoin', [{ ws: 'ROOM_JOIN', part: 'req', join_id: s.jid }], [], [], [])
}

/** RESUME 성공 — 응답 스냅샷으로 방 보관본을 다시 맞춘다(§[RULE-SES-RES-RESUME-OK] 1 · 2 ②) — 받는 상태 밖이면 null(사건이 없던 것) */
export function resumeSnap(s: St, present: boolean, seq: number, epoch: number): Step | null {
  if (!(s.rs === 'JOINED' || (s.rs === 'NONE' && !s.want))) return null
  if (s.rs === 'NONE' && present) {
    return done(s, s, 'ROOM.C.NONE.resume_orphan', [{ ws: 'ROOM_LEAVE', part: 'req', join_id: 0 }], [], [], [])
  }
  if (s.rs === 'NONE') {
    return done(s, s, 'ROOM.C.NONE.resume_absent', [], [], [], [])
  }
  if (!present) {
    return done(s, { ...s, rs: 'NONE', want: false, byApp: false, cseq: 0, cepoch: 0, rsync: false, ahead: 0, retry: false, jid: 0, jsure: false }, 'ROOM.C.JOINED.resume_gone', [], ['http.abandon', 'app.room_gone'], [{ fx: 'store.drop', to: 'TRK', at: 'self' }, { fx: 'floor.leave', to: 'FLR', at: 'self' }, { fx: 'aff.leave', to: 'AFF', at: 'self' }, { fx: 'sub.drop', to: 'SUB', at: 'self' }, { fx: 'link.room_left', to: 'LINK', at: 'sameServer' }, { fx: 'pub.room_gone', to: 'PUB', at: 'sameRoom' }], [])
  }
  if (epoch !== s.cepoch) {
    return done(s, s, 'ROOM.C.JOINED.resume_epoch', [], [], [{ fx: 'link.epoch_changed', to: 'LINK', at: 'sameServer' }], [])
  }
  return done(s, { ...s, cseq: seq }, 'ROOM.C.JOINED.resume_snapshot', [], ['app.members'], [{ fx: 'trk.snapshot', to: 'TRK', at: 'self' }, { fx: 'link.table', to: 'LINK', at: 'sameServer' }], [])
}
