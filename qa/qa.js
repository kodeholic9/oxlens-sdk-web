// author: kodeholic (powered by Claude)
// 3층 어댑터 — spec 은 이 표면만 쓴다. SDK 내부를 직접 만지지 않는다.
import { createClient } from '../dist/index.js'

// ★QA 스위치 둘 — SDK 가 전역에 낸다(SDK:RULE-PLAT-WEB). 상용 경로는 부르지 않는다.
const qaUdp = (on) => window.__qaSetUdpCandidate?.(on)
const qaTcp = (on) => window.__qaSetTcpCandidate?.(on)

/** 어댑터라 내부에 닿는다 — 서버마다 연결(LinkCore)과 그 PeerLink. spec 은 이 표면만 쓴다. */
const links = () => [...(state.client?.core.links.values() ?? [])]
const pcsOf = (l) => l.peer?.pcs ?? []
/** ★산 연결 — 1pc 는 입장마다 새 연결로 번호표를 만들고 이미 붙은 서버면 버린다(연:RULE-ROOM-JOIN-NUMBER-TAGS). 버린 것은 닫혀 있다 */
const livePc = () => [...seenPcs].reverse().find((pc) => pc.signalingState !== 'closed') ?? null

// ★시험 전용 관측 — 산 연결의 손잡이를 여기서 잡는다. 제품에 구멍을 내지 않으려고
//   페이지가 생성자를 감싼다. 갈래B 가 "브라우저에게 offer 를 시키면 어떻게 되나" 를 재현하는 자리다.
const seenPcs = []
const OriginalPc = window.RTCPeerConnection
window.RTCPeerConnection = function (config) {
  const pc = new OriginalPc(config)
  seenPcs.push(pc)
  // 협상 왕복 = 상대 설명을 넣은 수(setRemoteDescription) — 재협상이 돌았나를 연결마다 센다
  pc.qaRounds = 0
  const setRemote = pc.setRemoteDescription.bind(pc)
  pc.setRemoteDescription = (...x) => { pc.qaRounds += 1; return setRemote(...x) }
  if (tapWorker) tapPc(pc)
  return pc
}
window.RTCPeerConnection.prototype = OriginalPc.prototype

// ★시험 전용 관측 — 나간 요청 프레임(연:TRN 8바이트 머리 뒤 JSON)을 적고, 원치 않은 끊김을 흉내 낼 손잡이를 잡는다.
const sentReqs = []
const seenWs = []
const OriginalWs = window.WebSocket
window.WebSocket = class extends OriginalWs {
  constructor(...x) { super(...x); seenWs.push(this) }
  send(data) {
    const b = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null
    if (b && b.length >= 8 && (b[1] & 3) === 0) {
      // 몸이 없는 요청(RESUME 처럼)도 적는다
      sentReqs.push({ at: Date.now(), op: (b[2] << 8) | b[3], body: b.length > 8 ? JSON.parse(new TextDecoder().decode(b.subarray(8))) : {} })
      if (sentReqs.length > 500) sentReqs.shift()
    }
    return super.send(data)
  }
}

const state = {
  client: null,
  base: null,
  token: null,
  tracks: new Map(),
  events: [],
  elements: new Map(),
  speakers: new Map(),
}

function note(kind, detail) {
  state.events.push({ at: Date.now(), kind, detail })
  if (state.events.length > 500) state.events.shift()
}

/**
 * ★시험 전용 프레임 계측(connect 의 `frameTap`) — 모든 송신 · 수신에 인코딩 프레임 통과 변환(RTCRtpScriptTransform)을 건다.
 * 프레임은 그대로 넘기고 종류 · RTP 시각 · seq · SSRC · 크기 · 끝 128 바이트 지문만 적는다(듣는 쪽 끝 판정 — 보낸 프레임과 돌아온 프레임을 내용으로 맞댄다).
 * ★송신 변환은 트랜시버가 생기는 그 자리에서 건다 — 협상 뒤에 걸면 크로뮴이 송신 프레임을 넘기지 않는다(데모 check-echo 선례).
 */
const frames = []
let tapWorker = null
function startFrameTap(rxShiftMs = 0, txJitter = null) {
  if (tapWorker) return
  // ★탐침 전용 손잡이 txJitter { p, min, max, small } — 보내는 영상 프레임을 망 흔들림처럼 늦춘다(RTP 시각은 찍은 때 그대로 · 보내는 때만 · 차례 그대로 묶인다):
  //   프레임마다 확률 p 로 min~max ms · 아니면 0~small ms 를 더하되 앞 프레임보다 먼저 내보내지 않는다(와이파이 업링크 묶임 · 폰 실기 202612/20261201a J99)
  const J = txJitter && typeof txJitter === 'object' ? { p: Number(txJitter.p) || 0, min: Number(txJitter.min) || 0, max: Number(txJitter.max) || 0, small: Number(txJitter.small) || 0 } : null
  // ★탐침 전용 손잡이 rxShiftMs — 받은 음성 프레임을 지터 버퍼에 넣는 때를 옮긴다(받는 쪽 끝 A/B · 202612/20261201a D-C2):
  //   양수 = 그 스트림 첫 프레임은 곧바로 · 나머지는 그만큼 늦게(첫 프레임이 이르게 온 꼴) · 음수 = 첫 프레임만 그만큼 붙잡고 그사이 온 것은 뒤에 줄 세운다(첫 프레임이 늦게 온 꼴)
  const src = `const SHIFT = ${Number(rxShiftMs) || 0}
  const JIT = ${JSON.stringify(J)}
  onrtctransform = (e) => {
    const t = e.transformer
    let first = true
    let held = null
    let release = 0
    t.readable.pipeThrough(new TransformStream({ transform(f, c) {
      const video = typeof RTCEncodedVideoFrame !== 'undefined' && f instanceof RTCEncodedVideoFrame
      const m = f.getMetadata()
      const b = new Uint8Array(f.data)
      let h = 2166136261
      for (let i = Math.max(0, b.length - 128); i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619) >>> 0 }
      postMessage({ dir: t.options.dir, kind: video ? 'video' : 'audio', ssrc: m.synchronizationSource ?? null, ts: m.rtpTimestamp ?? f.timestamp ?? null, seq: m.sequenceNumber ?? null, bytes: b.length, b0: b.length ? b[0] : null, key: video ? f.type === 'key' : null, h, at: performance.timeOrigin + performance.now() })
      if (JIT && video && t.options.dir === 'tx') {
        const now = performance.now()
        const d = Math.random() < JIT.p ? JIT.min + Math.random() * (JIT.max - JIT.min) : Math.random() * JIT.small
        release = Math.max(release, now + d)
        setTimeout(() => c.enqueue(f), release - now)
        return
      }
      if (SHIFT === 0 || video || t.options.dir !== 'rx') { c.enqueue(f); return }
      if (SHIFT > 0) { if (first) { first = false; c.enqueue(f) } else setTimeout(() => c.enqueue(f), SHIFT); return }
      if (first) { first = false; held = []; setTimeout(() => { c.enqueue(f); for (const x of held) c.enqueue(x); held = null }, -SHIFT); return }
      if (held) held.push(f); else c.enqueue(f)
    } })).pipeTo(t.writable)
  }`
  tapWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
  tapWorker.onmessage = (e) => { frames.push(e.data); if (frames.length > 60000) frames.splice(0, 10000) }
}
const tapped = new WeakSet()
const tapOne = (x, dir) => { if (!tapWorker || tapped.has(x)) return; tapped.add(x); try { x.transform = new RTCRtpScriptTransform(tapWorker, { dir }) } catch { /* 못 걸면 그 줄은 안 잰다 */ } }
function tapPc(pc) {
  const addTransceiver = pc.addTransceiver.bind(pc)
  pc.addTransceiver = (...x) => { const t = addTransceiver(...x); tapOne(t.sender, 'tx'); tapOne(t.receiver, 'rx'); return t }
  pc.addEventListener('track', (e) => tapOne(e.receiver, 'rx'))
  const sweep = setInterval(() => {
    if (pc.signalingState === 'closed') { clearInterval(sweep); return }
    for (const x of pc.getSenders()) tapOne(x, 'tx')
    for (const x of pc.getReceivers()) tapOne(x, 'rx')
  }, 20)
}

// 연:RULE-TRN-HTTP-AUTH-TWO — /auth/token 은 앱 백엔드 몫이다. 페이지가 부르지 않는다.
// 시험에서는 하니스(node)가 그 자리를 맡아 토큰을 넣어 준다.

const named = async (f) => { try { await f(); return 'ok' } catch (e) { return `${e?.category ?? '?'}:${e?.name ?? String(e)}` } }

const qa = {
  async connect({ base, token, pcMode, iceTcp, dropUdpCandidate, publishDefaults, adaptiveStream, frameTap, pttTailMs, sdkFrameTap, audioRed, opusFmtpDefault }) {
    if (frameTap) startFrameTap(typeof frameTap === 'object' ? frameTap.rxShiftMs : 0, typeof frameTap === 'object' ? frameTap.txJitter : null)
    // ★QA 전용 실험 손잡이 — 브라우저가 ICE-TCP 를 할 수 있는지 가른다.
    qaUdp(!dropUdpCandidate)
    qaTcp(Boolean(iceTcp))
    state.base = base
    state.token = token
    // 연:RULE-LINK-SDP-1PC-MODE — `pc_mode` 는 붙기 전에 정해진다. 시험이 모드를 지정하는 자리가 여기다.
    // ★`iceTcp` 는 QA 스위치(__qaSetTcpCandidate) — 서버가 알린 tcp_port 를 후보로 낼지.
    // ★`pttTailMs` · `sdkFrameTap` 는 SDK 옵션 그대로(말끝 길이 · SDK 프레임 통과 변환 켬/끔 — 결함 주입 · 부하 A/B) · `frameTap` 은 이 하네스의 시험 계측(위)
    const client = createClient({ base, tokenProvider: async () => state.token, ...(pcMode ? { pcMode } : {}), ...(publishDefaults ? { publishDefaults } : {}), ...(adaptiveStream === false ? { adaptiveStream: false } : {}), ...(typeof pttTailMs === 'number' ? { pttTailMs } : {}), ...(typeof sdkFrameTap === 'boolean' ? { frameTap: sdkFrameTap } : {}), ...(typeof audioRed === 'boolean' ? { audioRed } : {}), ...(opusFmtpDefault ? { opusFmtpDefault } : {}) })
    state.client = client
    client.on('track', (room, t) => {
      state.tracks.set(t.id, { track: t, roomId: room.id })
      note('track', { id: t.id, kind: t.kind, roomId: room.id, slot: t.type === 'slot', userId: t.userId ?? null })
      // 학습 탐침 — 상대 트랙 속성 사건(연:TRK.op.TRACK_STATE muted · 연:TRK.op.TRACK_EVENT 항목 교체 active)
      t.on('muted', (m) => note('remoteMuted', { id: t.id, roomId: room.id, muted: m }))
      t.on('active', (e) => note('remoteActive', { id: t.id, roomId: room.id, active: e.active }))
      t.on('ended', () => note('remoteEnded', { id: t.id, roomId: room.id }))
      if (t.kind === 'video') {
        const el = document.createElement('video')
        el.id = `v-${t.id}`
        el.muted = true
        el.qaLoads = 0
        el.addEventListener('loadstart', () => { el.qaLoads += 1 })
        document.getElementById('tiles').appendChild(el)
        t.attach(el)
        state.elements.set(t.id, el)
      }
    })
    client.on('closed', (e) => note('closed', e))
    client.media.devices.on('change', (e) => note('deviceChange', { added: e.added.map((d) => d.deviceId), removed: e.removed.map((d) => d.deviceId), list: e.list.map((d) => d.deviceId) }))
    client.on('audioPlayback', (ok) => note('audioPlayback', { ok }))
    state.transitions = []
    client.diagnostics.setLogLevel('debug')
    client.diagnostics.on('transition', (t) => { state.transitions.push(t); if (state.transitions.length > 2000) state.transitions.shift() })
    client.on('link', (l) => note('link', { server: l.server, state: l.state, attempt: l.attempt, cause: l.cause ?? null }))
    client.on('session', (s) => note('session', { state: s.state, recovering: s.recovering }))
    client.chat.on('messages', (spaceId, msgs, source) => note('chat', { spaceId, source, msgs: msgs.map((m) => ({ msgId: m.msgId, userId: m.userId, t: m.t, content: m.content, ...(m.kind ? { kind: m.kind, target: m.target } : {}), ...(m.ref ? { ref: m.ref } : {}), ...(m.file ? { file: m.file } : {}), ...(m.edited ? { edited: true } : {}), ...(m.deleted ? { deleted: true } : {}), ...(m.reactions && Object.keys(m.reactions).length ? { reactions: m.reactions } : {}) })) }))
    client.chat.on('spaces', (spaces) => note('chatSpaces', spaces))
    client.chat.on('updates', (spaceId, msgs) => note('chatUpdates', { spaceId, msgs: msgs.map((m) => ({ msgId: m.msgId, content: m.content, edited: !!m.edited, deleted: !!m.deleted, reactions: m.reactions ?? {} })) }))
    await client.connect()
    return { userId: client.session.userId, pcMode: client.session.pcMode }
  },

  async join(roomId, mode) {
    const room = await state.client.join(roomId, mode ? { mode } : {})
    room.on('track', (t) => note('roomTrack', { room: roomId, id: t.id }))
    // 받을 수 없는 트랙(SDK:IMPL-TRK-RECEIVE trackUnreachable · reason unassigned · codec) — 사건만 적는다
    room.on('trackUnreachable', (i) => note('trackUnreachable', { room: roomId, ...i }))
    room.ptt.on('state', (st) => note('ptt', { room: roomId, phase: st.phase, trusted: st.trusted }))
    room.ptt.on('speaker', (e) => {
      state.speakers.set(roomId, e.userId ?? null)
      note('speaker', { room: roomId, userId: e.userId })
    })
    room.on('resync', () => note('resync', { room: roomId }))
    room.on('error', (e) => note('roomError', { room: roomId, name: e.name, code: e.code }))
    return { id: room.id, mode: room.mode, server: room.server, participants: room.participants.length }
  },

  async leave(roomId) { await state.client.rooms.get(roomId)?.leave() },

  /** 연:CHAT.op.MESSAGE — 방 입장과 무관 · 보낸 세션에는 통지가 없다(자기 것은 응답으로 안다). */
  async chatSend(spaceId, content, msgId, ref) {
    const m = await state.client.chat.send(spaceId, content, { ...(msgId ? { msgId } : {}), ...(ref ? { ref } : {}) })
    return { msgId: m.msgId, userId: m.userId, t: m.t, content: m.content, ...(m.ref ? { ref: m.ref } : {}) }
  },

  async chatHistory(spaceId, q) {
    const r = await state.client.chat.history(spaceId, q ?? {})
    return { more: r.more, msgs: r.messages.map((m) => ({ msgId: m.msgId, userId: m.userId, t: m.t, content: m.content, edited: !!m.edited, deleted: !!m.deleted, reactions: m.reactions ?? {} })) }
  },

  /** 연:RULE-CHAT-EDIT · 연:RULE-CHAT-REACT · 연:RULE-CHAT-DELETE — 관계 메시지(새 메시지 + 원본 포인터) · 받는 쪽은 updates 로(events 'chatUpdates') */
  async chatEdit(spaceId, msgId, content) { await state.client.chat.edit(spaceId, msgId, content) },
  async chatReact(spaceId, msgId, keys) { await state.client.chat.react(spaceId, msgId, keys) },
  async chatDelete(spaceId, msgId) { await state.client.chat.delete(spaceId, msgId) },

  /** 연:RULE-CHAT-FILE-UPLOAD · 연:RULE-CHAT-FILE-MSG — 브라우저가 그린 PNG 를 올리기 세 걸음 뒤 첨부로(SDK sendFile) */
  async chatSendFile(spaceId, w, h) {
    const cv = new OffscreenCanvas(w, h)
    const g = cv.getContext('2d')
    g.fillStyle = '#3a7'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.fillRect(0, 0, w / 2, h / 2)
    const blob = await cv.convertToBlob({ type: 'image/png' })
    const m = await state.client.chat.sendFile(spaceId, blob, { name: 'qa.png' })
    return { msgId: m.msgId, t: m.t, kind: m.kind, size: blob.size, file: m.file }
  },

  /** 연:RULE-CHAT-FILE-DOWNLOAD — 첨부 내려받기(SDK fetchFile) · 크기 · 종류 · 앞 바이트 */
  async chatFetchFile(file, variant) {
    const b = await state.client.chat.fetchFile({ spaceId: '', msgId: '', userId: '', t: 0, content: '', kind: 'file', file }, variant ? { variant } : {})
    const head = Array.from(new Uint8Array(await b.slice(0, 4).arrayBuffer())).map((x) => x.toString(16).padStart(2, '0')).join('')
    return { size: b.size, type: b.type, head }
  },

  async chatSpaces() { return state.client.chat.spaces() },

  async chatView(spaceId) { await state.client.chat.view(spaceId) },

  /** 연:CHAT.op.CATCHUP — 앱이 부른다 · 못 받은 것은 그 뒤 messages{catchup} 으로 온다(events 'chat'). */
  async chatCatchup(q) { await state.client.chat.catchup(q ?? {}) },

  async enableMic(opts) {
    const t = await state.client.media.enableMicrophone(opts ?? {})
    return { id: t.trackId, state: t.state, duplex: t.duplex, server: t.server }
  },

  async enableCamera(opts) {
    const t = await state.client.media.enableCamera(opts ?? {})
    return { id: t.trackId, state: t.state, server: t.server, simulcast: t.simulcast }
  },

  /** 받는 트랙의 층 고르기(연:SUB.op.SUBSCRIBE_LAYER — `spatial` 0 이 최저). */
  async setLayer(trackId, v) { await state.tracks.get(trackId).track.setLayer(v) },

  /**
   * ★발행자 층별 송신 통계 — `outbound-rtp` 한 줄이 인코딩(rid) 하나다(W3C webrtc-stats `RTCOutboundRtpStreamStats`).
   * `keyFramesEncoded` 가 「그 층이 키프레임을 몇 번 냈나」이고 `pliCount` 가 「그 층으로 PLI 를 몇 번 받았나」다.
   */
  async encodings() {
    const out = []
    for (const t of state.client.media.tracks) {
      if (t.kind !== 'video') continue
      const rows = [...(await t.getStats()).values()]
      const fmtp = new Map(rows.filter((r) => r.type === 'codec').map((r) => [r.id, r.sdpFmtpLine ?? '']))
      for (const row of rows) {
        if (row.type !== 'outbound-rtp') continue
        out.push({
          fmtp: fmtp.get(row.codecId) ?? null,
          id: t.trackId, rid: row.rid ?? null, ssrc: row.ssrc,
          framesEncoded: row.framesEncoded ?? null, keyFramesEncoded: row.keyFramesEncoded ?? null,
          pliCount: row.pliCount ?? null, nackCount: row.nackCount ?? null, frameWidth: row.frameWidth ?? null,
          active: row.active ?? null, limit: row.qualityLimitationReason ?? null, bytesSent: row.bytesSent ?? null, packetsSent: row.packetsSent ?? null,
          scalabilityMode: row.scalabilityMode ?? null, framesPerSecond: row.framesPerSecond ?? null, framesSent: row.framesSent ?? null,
        })
      }
    }
    return out
  },

  async enableScreen() {
    const t = await state.client.media.enableScreen()
    return { id: t.trackId, state: t.state, source: t.source, server: t.server }
  },

  async setSpeakingRoom(roomId) { await state.client.setSpeakingRoom(roomId) },

  async press(roomId) { await state.client.rooms.get(roomId).ptt.press() },
  async release(roomId) { await state.client.rooms.get(roomId).ptt.release() },

  ptt(roomId) {
    const st = state.client.rooms.get(roomId)?.ptt.state
    return st ? { phase: st.phase, trusted: st.trusted, canRequest: st.canRequest, remainingSec: st.remainingSec ?? null, mic: st.mic } : null
  },

  // 수동 시험(qa/lan) — 발언권 상태 전량과 설정 손잡이. SDK:IMPL-FLR-BUTTON·SDK:IMPL-FLR-EXPOSE 표면을 그대로 낸다.
  pttFull(roomId) {
    const p = state.client?.rooms.get(roomId)?.ptt
    return p ? { ...p.state, input: p.input, wantPriority: p.priority } : null
  },

  pttSet(roomId, { input, priority } = {}) {
    const p = state.client.rooms.get(roomId).ptt
    if (input !== undefined) p.input = input
    if (priority !== undefined) p.priority = priority
    return { input: p.input, priority: p.priority }
  },

  async pttEnable(roomId) { await state.client.rooms.get(roomId).ptt.enable() },

  /** 시험 신호 — 앱이 만든 소리 트랙(WebAudio 사인파 · 처음엔 소리 0)으로 반이중 마이크를 켠다(ptt.enable({ track }) 표면 그대로) */
  async pttEnableTone(roomId, { freq = 440, level = 0.3 } = {}) {
    const ctx = new AudioContext()
    await ctx.resume()
    const osc = ctx.createOscillator()
    osc.frequency.value = freq
    const gain = ctx.createGain()
    gain.gain.value = 0
    const dst = ctx.createMediaStreamDestination()
    osc.connect(gain).connect(dst)
    osc.start()
    state.tone = { ctx, gain, level }
    await state.client.rooms.get(roomId).ptt.enable({ track: dst.stream.getAudioTracks()[0] })
  },
  /** 소리를 켠다 — 켠 벽시계 시각(ms) */
  toneOn() {
    const t = state.tone
    t.gain.gain.setValueAtTime(t.level, t.ctx.currentTime)
    return Date.now()
  },
  /** 소리만 끈다(발언권은 쥔 채 — 말 사이 쉼) — 끈 벽시계 시각(ms) */
  toneOff() {
    const t = state.tone
    t.gain.gain.setValueAtTime(0, t.ctx.currentTime)
    return Date.now()
  },
  /** ★소리를 끄는 같은 걸음에 손을 뗀다(마지막 음절 끝에서 버튼을 놓는 꼴) — 뗀 벽시계 시각(ms) · release 가 끝난 시각 */
  async toneOffRelease(roomId) {
    const t = state.tone
    t.gain.gain.setValueAtTime(0, t.ctx.currentTime)
    const at = Date.now()
    await state.client.rooms.get(roomId).ptt.release()
    return { at, resolvedAt: Date.now() }
  },

  /** 멈춤 · 되돌림(SDK 표면 그대로 — 방을 안 주면 전체) — 실패는 값으로 돌려준다(까닭 판정은 spec 몫) */
  async suspend(roomId) { return named(() => (roomId ? state.client.rooms.get(roomId) : state.client).suspend()) },
  async restore(roomId) { return named(() => (roomId ? state.client.rooms.get(roomId) : state.client).restore()) },
  suspended() { return { client: state.client.suspended, rooms: Object.fromEntries([...state.client.rooms.values()].map((r) => [r.id, r.suspended])) } },
  /** ★재생 요소가 지금 소리를 내나 — 받는 음성 트랙마다(방 · 소리 끔 · 멎음). 판정하지 않는다 */
  heardOut() {
    return [...document.querySelectorAll('audio[data-oxlens-track]')].map((el) => ({ id: el.dataset.oxlensTrack, roomId: state.tracks.get(el.dataset.oxlensTrack)?.roomId ?? null, muted: el.muted, paused: el.paused }))
  },
  keepWarm(roomId, ms) { state.client.rooms.get(roomId).ptt.keepWarm(ms) },

  /** 학습 탐침 — 내 트랙의 속성을 산 채로 바꾼다 · 음소거(연:PUB.op.TRACK_SET muted) · 회의↔무전(연:PUB.op.TRACK_SET duplex) */
  async setLocalMuted(trackId, m) {
    const t = state.client.media.tracks.find((x) => x.trackId === trackId)
    await t.setMuted(m)
    return { id: t.trackId, muted: t.muted }
  },
  /** 내 트랙을 끈다(LocalTrack.stop) — SDK 표면 그대로 · 발행을 내리고 Source 를 멈춘다 */
  async stopLocal(trackId) {
    const t = state.client.media.tracks.find((x) => x.trackId === trackId)
    await t.stop()
    return { id: trackId, state: t.state }
  },
  /** ★진단 — 내 트랙의 캡처 트랙(readyState · enabled)과 소유 · 음소거. 판정하지 않는다 */
  localCapture() {
    return state.client.media.tracks.map((t) => ({ id: t.trackId, kind: t.kind, source: t.source, owner: t.owner, muted: t.muted, readyState: t.mediaStreamTrack?.readyState ?? null, enabled: t.mediaStreamTrack?.enabled ?? null, deviceId: t.mediaStreamTrack?.getSettings?.().deviceId ?? null, capture: t.mediaStreamTrack?.id ?? null }))
  },
  /**
   * ★장치 바뀜 흉내 — 브라우저 장치 목록에 가짜 장치 하나를 더하거나 빼고 devicechange 를 낸다(시험대에는 꽂고 뺄 장치가 없다).
   * SDK 는 표준 enumerateDevices · devicechange 로만 본다 — 캡처는 실 브라우저(가짜 장치)가 한다.
   * o.asDefault = 꽂힌 동안 OS 기본이 그 장치로 옮긴다 — 그 kind 의 별칭 항목(deviceId 'default')이 그 장치의 groupId · 「Default - 이름」 label 을 든다(데스크톱 Chrome 꼴) · 빼면 실 별칭으로 돌아간다.
   */
  fakeDevice(dev, present, o = {}) {
    const md = navigator.mediaDevices
    if (!state.fakeDevs) {
      state.fakeDevs = new Map()
      state.fakeDefault = new Set()
      const real = md.enumerateDevices.bind(md)
      const plain = (d) => ({ ...d, toJSON() { return d } })
      md.enumerateDevices = async () => {
        const fakes = [...state.fakeDevs.values()]
        const def = fakes.filter((d) => state.fakeDefault.has(d.deviceId)).at(-1)
        const list = [...(await real()), ...fakes.map(plain)]
        return def ? list.map((d) => (d.kind === def.kind && d.deviceId === 'default' ? plain({ kind: d.kind, deviceId: 'default', label: `Default - ${def.label}`, groupId: def.groupId }) : d)) : list
      }
    }
    if (present) state.fakeDevs.set(dev.deviceId, dev)
    else state.fakeDevs.delete(dev.deviceId)
    if (present && o.asDefault) state.fakeDefault.add(dev.deviceId)
    else state.fakeDefault.delete(dev.deviceId)
    md.dispatchEvent(new Event('devicechange'))
    return [...state.fakeDevs.keys()]
  },
  /** ★진단 — 브라우저 장치 목록 그대로(SDK 정규화 · 견줌을 거치지 않는다). 판정하지 않는다 */
  async rawDevices(kind) {
    const list = await navigator.mediaDevices.enumerateDevices()
    return list.filter((d) => !kind || d.kind === kind).map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label, groupId: d.groupId }))
  },
  async setLocalDuplex(trackId, d) {
    const t = state.client.media.tracks.find((x) => x.trackId === trackId)
    await t.setDuplex(d)
    return { id: t.trackId, duplex: t.duplex, state: t.state }
  },
  /** 앱이 받는 영상 타일을 숨기거나 다시 보인다(display none) — 보기 가시성은 SDK 의 adaptiveStream 이 읽는다 */
  tileHidden(trackId, hidden) {
    const el = state.elements.get(trackId)
    if (!el) return false
    el.style.display = hidden ? 'none' : ''
    return true
  },
  /** 받는 영상 타일을 화면 밖으로 민다(요소는 붙은 채 — 폰에서 칸이 화면 아래로 밀린 꼴 · adaptiveStream 이 안 보임으로 읽는다) */
  tileOffscreen(trackId, off) {
    const el = state.elements.get(trackId)
    if (!el) return false
    el.style.position = off ? 'absolute' : ''
    el.style.top = off ? '5000px' : ''
    return true
  },
  /** ★결함 주입 — SDK 가 그 수신 트랙을 재생하는 audio 요소(data-oxlens-track)를 멈추거나 소리를 끈다 · 재생 단계 고장을 데스크톱에서 만든다 */
  playbackFault(trackId, how) {
    const el = document.querySelector(`audio[data-oxlens-track="${trackId}"]`)
    if (!el) return false
    if (how === 'pause') el.pause()
    if (how === 'mute') el.muted = true
    if (how === 'clear') { el.muted = false; void el.play().catch(() => undefined) }
    return true
  },
  /** 진단 probe 한 번(TASK 와 같은 조립 — client.diagnostics.probe) */
  async probe() { return state.client.diagnostics.probe() },
  /** ★진단 — 받는 영상 타일이 지금 비추는 것(srcObject 의 트랙 · 크기). 판정하지 않는다 */
  tile(trackId) {
    const el = state.elements.get(trackId)
    if (!el) return null
    const t = el.srcObject?.getVideoTracks?.()[0] ?? null
    return { hidden: el.style.display === 'none', track: t ? t.id : null, readyState: t?.readyState ?? null, videoWidth: el.videoWidth ?? 0 }
  },
  /** ★계측 — 받는 영상 요소의 그려진 프레임(requestVideoFrameCallback)을 ms 동안 모은다: 부른 때 · mediaTime(RTP 시각 · 초) · presentedFrames(부장님 폰 실기 잼과 같은 꼴 · 202612/20261201a J99) */
  frameTimes(trackId, ms) {
    const el = state.elements.get(trackId)
    if (!el || typeof el.requestVideoFrameCallback !== 'function') return Promise.resolve(null)
    return new Promise((resolve) => {
      const out = []
      const end = performance.now() + ms
      const step = (now, m) => {
        out.push({ now, mediaTime: m.mediaTime, presented: m.presentedFrames })
        if (performance.now() < end) el.requestVideoFrameCallback(step)
        else resolve(out)
      }
      el.requestVideoFrameCallback(step)
      setTimeout(() => resolve(out), ms + 2000)
    })
  },
  remoteTracks() {
    return [...state.tracks.values()].map(({ track: t, roomId }) => ({ id: t.id, roomId, kind: t.kind, userId: t.userId ?? null, active: t.active, muted: t.muted ?? null, receiving: t.receiving }))
  },

  speaker(roomId) { return state.speakers.get(roomId) ?? null },

  /** 방 명단 — 참가자 종류까지(SDK `room.participants` 표면 그대로 · `participantType: 'user' | 'recorder' | 'bot'`) */
  participants(roomId) {
    return (state.client.rooms.get(roomId)?.participants ?? []).map((p) => ({ userId: p.userId, participantType: p.participantType }))
  },

  /** 봇 명령(SDK:IMPL-ROOM-API `room.botCommand` · 연:ROOM.http.BOT_COMMAND) — 성공 · 실패를 값으로 돌려준다(코드 판정은 spec 몫) */
  async botCommand(roomId, method, params) {
    try {
      return { ok: true, result: await state.client.rooms.get(roomId).botCommand(method, params) }
    } catch (e) {
      return { ok: false, code: e?.code ?? null, name: e?.name ?? String(e) }
    }
  },

  /** 입장 시도 — 성공 · 실패를 값으로(실패면 코드 · details) */
  async tryJoin(roomId, mode) {
    try {
      const r = await state.client.join(roomId, mode ? { mode } : {})
      return { ok: true, id: r.id }
    } catch (e) {
      return { ok: false, code: e?.code ?? null, name: e?.name ?? String(e), details: e?.details ?? null }
    }
  },

  /** ★계측 — 프레임 계측(connect `frameTap`)이 모은 프레임을 꺼낸다(꺼낸 것은 비운다) · 지금 시각(같은 시계) */
  takeFrames() { return frames.splice(0) },
  now() { return performance.timeOrigin + performance.now() },

  /** ★진단 — 내 오디오 송신 계수(outbound-rtp) · 패딩만 든 패킷은 인코더 프레임 수와의 차로 본다 */
  async outboundAudio() {
    const out = []
    for (const t of state.client.media.tracks) {
      if (t.kind !== 'audio') continue
      const rows = [...(await t.getStats()).values()]
      // 통계의 코덱 — ★RED 로 보내도 libwebrtc 는 감싸인 코덱(opus)을 적는다. 협상된 송신 코덱 차례(`sendCodecs` — 앞이 RED 면 RED 로 보낸다)와
      // 패킷당 본문 바이트(RED 는 앞 프레임을 한 번 더 싣는다)로 가른다(연:RULE-LINK-SDP-PUB-MLINE RED 행 · context 202612/20261215a)
      const mimes = new Map(rows.filter((x) => x.type === 'codec').map((x) => [x.id, x.mimeType ?? null]))
      const sendCodecs = (t.core?.sender?.getParameters?.()?.codecs ?? []).map((c) => c.mimeType)
      for (const row of rows) {
        if (row.type === 'outbound-rtp') out.push({ id: t.trackId, ssrc: row.ssrc, codec: mimes.get(row.codecId) ?? null, sendCodecs, packetsSent: row.packetsSent ?? null, retransmittedPacketsSent: row.retransmittedPacketsSent ?? null, bytesSent: row.bytesSent ?? null, headerBytesSent: row.headerBytesSent ?? null })
      }
    }
    return out
  },

  speakingRoom() { return state.client?.speakingRoom?.id ?? null },

  mark(label) { note('mark', { label }) },

  /** 연:ROOM.http.LIST_ROOMS — SDK 표면으로 부른다. 페이지 origin 이 hub 와 다르면 CORS 가 없으면 막힌다. */
  async listRooms() {
    const rooms = await state.client.listRooms()
    return rooms.map((r) => ({ roomId: r.roomId, userCount: r.userCount }))
  },

  /** 연:ROOM.http.GET_ROOM ① — 정원을 먹지 않고 명단에 오르지 않는다. */
  async preview(roomId) {
    const p = await state.client.preview(roomId)
    return {
      roomId: p.roomId, userCount: p.userCount,
      participants: p.participants.map((x) => x.userId),
      version: p.version,
    }
  },

  /**
   * 장치만 죽인다 — 등록·배관은 살아 있고 RTP 만 멎는다.
   * ★깨끗한 퇴장은 정체가 아니다(배관이 같이 걷힌다). 서버 감지가 보는 것은 이 형상이다.
   */
  killSource() {
    for (const t of state.client.media.tracks) t.mediaStreamTrack.stop()
    return state.client.media.tracks.length
  },

  /** ★진단 — 내 오디오 송신이 지금 쓰는 코덱의 fmtp(협상 결과 — 통계의 codec 행). 판정하지 않는다. */
  async audioFmtp() {
    const t = state.client.media.tracks.find((x) => x.kind === 'audio')
    const rows = [...(await t.getStats()).values()]
    const out = rows.find((r) => r.type === 'outbound-rtp')
    return rows.find((r) => r.type === 'codec' && r.id === out?.codecId)?.sdpFmtpLine ?? null
  },

  /** ★진단 — 내 트랙마다 제 getStats 가 낸 outbound-rtp 행의 종류들. 판정하지 않는다. */
  async localReports() {
    const out = []
    for (const t of state.client.media.tracks) out.push({ kind: t.kind, rows: [...(await t.getStats()).values()].filter((r) => r.type === 'outbound-rtp').map((r) => r.kind) })
    return out
  },

  /** ★진단 — 내 송신 SSRC 들(outbound-rtp · 종류별). 판정하지 않는다. */
  async localSsrcs() {
    const out = []
    for (const t of state.client.media.tracks) {
      for (const row of (await t.getStats()).values()) {
        if (row.type === 'outbound-rtp') out.push({ kind: t.kind, ssrc: row.ssrc ?? null, deviceId: t.mediaStreamTrack?.getSettings?.().deviceId ?? null })
      }
    }
    return out
  },

  /** 앱이 장치를 바꾼다 — SDK 표면 그대로(media.switchDevice). */
  async switchDevice(kind, deviceId) { await state.client.media.switchDevice(kind, deviceId) },

  /** 앱이 개인 오디오 트랙 볼륨을 바꾼다(RemoteTrack.setVolume) — SDK 표면 그대로. */
  setRemoteVolume(trackId, v) { state.tracks.get(trackId).track.volume = v },

  /** 내 트랙 인코딩 손잡이(LocalTrack.setEncoding) — SDK 표면 그대로. */
  async setEncoding(trackId, e) { await state.client.media.tracks.find((x) => x.trackId === trackId).setEncoding(e) },

  /** ★진단 — 내 송신기의 인코딩 파라미터(`getParameters().encodings`). 판정하지 않는다. */
  senderEncodings(trackId) {
    const h = state.client.media.tracks.find((x) => x.trackId === trackId)
    const sender = h?.core?.sender ?? null
    const p = sender?.getParameters?.()
    return p ? (p.encodings ?? []).map((x) => ({ rid: x.rid ?? null, maxBitrate: x.maxBitrate ?? null, maxFramerate: x.maxFramerate ?? null, scaleResolutionDownBy: x.scaleResolutionDownBy ?? null, active: x.active ?? null })) : null
  },

  async localTracks() {
    const out = []
    for (const t of state.client.media.tracks) {
      let packets = null
      for (const row of (await t.getStats()).values()) {
        if (row.type === 'outbound-rtp') packets = row.packetsSent ?? null
      }
      out.push({
        id: t.trackId, kind: t.kind, state: t.state, duplex: t.duplex, muted: t.muted, owner: t.owner,
        server: t.server ?? null, packets,
      })
    }
    return out
  },

  /**
   * ★전송로 후보쌍 — RFC 6544 축(구멍 A). `sender.getStats()` 가 그 transport 의
   * candidate-pair·local/remote-candidate 를 함께 낸다.
   *
   * ★**prune 된 쌍도 여기 남는다** — `state` 와 `requestsSent` 가 *"STUN 을 보내기나
   * 했는가"* 를 말한다. 그것이 판정의 축이다.
   */
  /** ★진단 — 클라가 조립해 심은 remote SDP 의 후보 줄. */
  remoteCandidateLines() {
    const out = []
    for (const link of links()) {
      for (const pc of pcsOf(link)) {
        const sdp = pc.remoteDescription?.sdp ?? ''
        for (const l of sdp.split(/\r?\n/)) if (l.startsWith('a=candidate:')) out.push(l)
      }
    }
    return out
  },

  /** ★진단 — 서버가 무엇을 알렸나. tcp_port 가 없으면 클라 탓이 아니다. */
  serverCfg() {
    return links().map((l) => ({ sfuId: l.server, ice: l.sc?.ice ?? null }))
  },

  /** ★진단 — 어느 후보가 실제로 섰는지. 쌍이 안 서면 후보부터 없는지 가른다. */
  async iceCandidates() {
    const out = []
    for (const link of links()) {
      for (const report of (await link.peer?.stats()) ?? []) {
        for (const row of report.values()) {
          if (row.type === 'local-candidate' || row.type === 'remote-candidate') {
            out.push({
              side: row.type, protocol: row.protocol ?? null, port: row.port ?? null,
              candidateType: row.candidateType ?? null, tcpType: row.tcpType ?? null,
            })
          }
        }
      }
    }
    return out
  },

  async icePairs() {
    // ★track.getStats() 는 ssrc 로 거른다 — candidate-pair 는 ssrc 가 없어 걸러진다.
    //   전량은 link.statsAll() 이다. 어댑터라 내부에 닿아도 되고, spec 은 이 표면만 쓴다.
    const rows = new Map()
    for (const link of links()) {
      for (const report of (await link.peer?.stats()) ?? []) {
        for (const [id, row] of report) rows.set(id, row)
      }
    }
    const cands = new Map()
    for (const row of rows.values()) {
      if (row.type === 'local-candidate' || row.type === 'remote-candidate') cands.set(row.id, row)
    }
    const out = []
    for (const row of rows.values()) {
      if (row.type !== 'candidate-pair') continue
      const local = cands.get(row.localCandidateId)
      const remote = cands.get(row.remoteCandidateId)
      out.push({
        state: row.state ?? null,
        nominated: row.nominated ?? null,
        requestsSent: row.requestsSent ?? 0,
        responsesReceived: row.responsesReceived ?? 0,
        bytesSent: row.bytesSent ?? 0,
        bytesReceived: row.bytesReceived ?? 0,
        requestsReceived: row.requestsReceived ?? 0,
        responsesSent: row.responsesSent ?? 0,
        consentRequestsSent: row.consentRequestsSent ?? 0,
        packetsSent: row.packetsSent ?? 0,
        packetsReceived: row.packetsReceived ?? 0,
        availableOutgoingBitrate: row.availableOutgoingBitrate ?? null,
        localProtocol: local?.protocol ?? null,
        localType: local?.candidateType ?? null,
        remoteProtocol: remote?.protocol ?? null,
        remotePort: remote?.port ?? null,
        remoteTcpType: remote?.tcpType ?? null,
      })
    }
    return out
  },

  /** ★진단용 — 브라우저가 ICE failed 를 알린 것과 같은 입구(link.fact)로 복구 층을 태운다(WS 점검 → ICE_RESTART). 판정하지 않는다. */
  forceIceFailed() {
    for (const link of links()) link.fact({ t: 'ice', state: 'failed' })
    return links().length
  },

  /**
   * ★진단용 — 산 연결의 DataChannel 만 닫고(`dc.close()` — 브라우저가 낸 DC 끊김 사실과 같다) `ms` 동안 10ms 마다 발언권 `trusted` 를 훑는다.
   * 판정하지 않는다 — 관측만 낸다(`sawFalse`: 한 번이라도 false · `final`: 끝의 값 · `ice`: 시작 · 끝의 서버 ufrag 줄).
   */
  async dcCutWatch(roomId, ms) {
    const ufrag = () => (livePc()?.remoteDescription?.sdp ?? '').split('\r\n').find((l) => l.startsWith('a=ice-ufrag:')) ?? ''
    const u0 = ufrag()
    for (const link of links()) { try { link.peer?.dc?.close() } catch { /* 닫혔다 */ } }
    let sawFalse = false
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (state.client.rooms.get(roomId)?.ptt.state.trusted === false) sawFalse = true
      await new Promise((r) => setTimeout(r, 10))
    }
    return { sawFalse, final: state.client.rooms.get(roomId)?.ptt.state.trusted ?? null, ufragBefore: u0, ufragAfter: ufrag() }
  },

  /** 연결(전송)마다 ICE · DTLS 상태 — 판정하지 않는다(재료만 낸다). 미디어가 흐르는지는 trackStats 가 말한다. */
  async transports() {
    const out = []
    for (const link of links()) {
      for (const report of (await link.peer?.stats()) ?? []) {
        for (const row of report.values()) {
          if (row.type === 'transport') out.push({ dtlsState: row.dtlsState ?? null, iceState: row.iceState ?? null, selectedCandidatePairId: row.selectedCandidatePairId ?? null })
        }
      }
    }
    return out
  },

  rooms() {
    return [...state.client.rooms.values()].map((r) => ({
      id: r.id, state: r.state, mode: r.mode, server: r.server,
      participants: r.participants.map((p) => p.userId),
      tracks: r.tracks.map((t) => ({ id: t.id, kind: t.kind, slot: t.type === 'slot', userId: t.userId ?? null })),
    }))
  },

  /**
   * 트랙 단위 권위 ② — ★실제로 받는가. 절대값이 아니라 두 스냅샷의 차분으로 판정한다.
   * `packets`·`bytes` 는 그 ssrc 의 inbound-rtp 에서 온다 — 트랙이 붙은 것과 흐르는 것은 다르다.
   */
  async trackStats() {
    const out = []
    for (const [id, { track, roomId }] of state.tracks) {
      const el = state.elements.get(id)
      let packets = null
      let bytes = null
      let framesDecoded = null
      // 연:RULE-LINK-SDP-1PC 규칙 2 — 끊김은 계수가 멎는 것으로도, 디코더가 얼어붙는 것으로도 드러난다.
      let freezeCount = null
      let pauseCount = null
      // 연:RULE-LINK-SDP-1PC 규칙 2 의 ★폭을 재는 눈금. 패킷 계수는 표본 창보다 짧은 끊김을 못 본다
      //   (opus 20ms ptime 이면 250ms 창에 12.5 패킷이라 40ms 가 비어도 계수는 는다).
      //   오디오 은닉은 48kHz 샘플 단위라 480 샘플이 곧 10ms 다.
      let concealed = null
      let silentConcealed = null
      let packetsLost = null
      let inserted = null
      let removed = null
      let samplesReceived = null
      let freezeMs = null
      let keyFramesDecoded = null
      let pliCount = null
      let nackCount = null
      let frameWidth = null
      // 받는 쪽 지터 버퍼 — 누적 초 · 내보낸 표본 수. 두 번 읽은 차를 나누면 그 창의 평균 지연이다(최소 = 외부 요인 뺀 NetEQ 자체 하한)
      let jbDelay = null
      let jbTarget = null
      let jbMinimum = null
      let jbEmitted = null
      let energy = null
      let energyDur = null
      // 받은 줄(다운링크 SSRC — 줄마다 고정)과 그 패킷의 코덱 — 같은 줄 위에서 코덱이 바뀌는지 본다(연:RULE-LINK-EGRESS-REWRITE · context 202612/20261214b)
      let ssrc = null
      let codec = null
      const rows = [...(await track.getStats()).values()]
      const mimes = new Map(rows.filter((x) => x.type === 'codec').map((x) => [x.id, x.mimeType ?? null]))
      for (const row of rows) {
        if (row.type !== 'inbound-rtp') continue
        ssrc = row.ssrc ?? null
        codec = mimes.get(row.codecId) ?? null
        packets = row.packetsReceived ?? null
        bytes = row.bytesReceived ?? null
        framesDecoded = row.framesDecoded ?? null
        freezeCount = row.freezeCount ?? null
        pauseCount = row.pauseCount ?? null
        concealed = row.concealedSamples ?? null
        silentConcealed = row.silentConcealedSamples ?? null
        packetsLost = row.packetsLost ?? null
        inserted = row.insertedSamplesForDeceleration ?? null
        removed = row.removedSamplesForAcceleration ?? null
        samplesReceived = row.totalSamplesReceived ?? null
        freezeMs = row.totalFreezesDuration ?? null
        keyFramesDecoded = row.keyFramesDecoded ?? null
        pliCount = row.pliCount ?? null
        nackCount = row.nackCount ?? null
        frameWidth = row.frameWidth ?? null
        jbDelay = row.jitterBufferDelay ?? null
        jbTarget = row.jitterBufferTargetDelay ?? null
        jbMinimum = row.jitterBufferMinimumDelay ?? null
        jbEmitted = row.jitterBufferEmittedCount ?? null
        energy = row.totalAudioEnergy ?? null
        energyDur = row.totalSamplesDuration ?? null
      }
      out.push({
        id, roomId, kind: track.kind, active: track.active, userId: track.userId ?? null,
        // ★줄이 비면(발행자가 나감 — 연:RULE-SUB-TABLE-SERVER 「줄은 지우지 않는다」) 원격 트랙의 receiver 가 없어 null 이다.
        muted: track.mediaStreamTrack?.muted ?? null,
        readyState: track.mediaStreamTrack?.readyState ?? null,
        packets, bytes, framesDecoded, freezeCount, pauseCount,
        concealed, silentConcealed, inserted, removed, samplesReceived, freezeMs, keyFramesDecoded, pliCount, nackCount, frameWidth,
        jbDelay, jbTarget, jbMinimum, jbEmitted, energy, energyDur, ssrc, codec, packetsLost,
        ...(el ? { videoWidth: el.videoWidth, videoHeight: el.videoHeight, currentTime: el.currentTime } : {}),
      })
    }
    return out
  },

  /**
   * 연:RULE-LINK-SDP-1PC 규칙 1 을 어긴다 — 산 연결에서 ★브라우저가 자기 offer 를 내게 한다.
   * 성공하면 되돌려 세션을 원래대로 둔다(대조군이 그 뒤로도 돌아야 한다).
   */
  /** ★진단용 — 산 연결의 SDP 두 벌. 판정하지 않는다(재료만 낸다). */
  sdpDump() {
    const pc = livePc()
    if (!pc) return null
    return { remote: pc.remoteDescription?.sdp ?? null, local: pc.localDescription?.sdp ?? null }
  },

  async forceBrowserOffer() {
    const pc = livePc()
    if (!pc) return { refused: false, message: 'no pc', mids: [] }
    const mids = pc.getTransceivers().map((t) => `${t.mid}:${t.currentDirection}`)
    try {
      await pc.setLocalDescription(await pc.createOffer())
      await pc.setLocalDescription({ type: 'rollback' })
      return { refused: false, message: '', mids }
    } catch (e) {
      return { refused: true, message: String(e.message ?? e), mids }
    }
  },

  /**
   * 연:RULE-LINK-SDP-1PC 규칙 2(무중단 불변)의 관측 재료 — 산 연결의 m-line 자리를 그대로 낸다.
   * ★판정 재료만이다. "늘었나" 를 spec 이 정한다(연:RULE-LINK-SDP-1PC-PROC 2② 의 씨앗 셋이 성립하는지).
   */
  mlines() {
    const pc = livePc()
    if (!pc) return null
    return pc.getTransceivers().map((t) => ({
      mid: t.mid, kind: t.receiver.track.kind, direction: t.direction,
    }))
  },

  session() {
    const s = state.client.session
    return { state: s.state, recovering: s.recovering, userId: s.userId, pcMode: s.pcMode, fingerprint: s.fingerprint }
  },

  /** ★진단 — SDK 로그 · 전이 기록(판정하지 않는다) */
  diag() {
    const c = state.client
    if (!c) return null
    return { logs: c.diagnostics.logs().slice(-200), transitions: state.transitions.slice(-300) }
  },

  /** ★진단 — 나간 요청(op 번호 · 몸). 판정하지 않는다. */
  sent(op) { return op ? sentReqs.filter((r) => r.op === op) : sentReqs },
  /** ★진단 — 지금까지 만든 연결마다 협상 왕복 수 · 닫힘. 판정하지 않는다. */
  rounds() { return seenPcs.map((pc) => ({ rounds: pc.qaRounds, closed: pc.signalingState === 'closed' })) },
  /** 앱이 다시 접속한다(SDK 표면 그대로 — 포기한 뒤의 접속은 앱이 부른다) */
  async reconnect() { await state.client.connect() },
  /** ★원치 않은 WS 끊김 흉내 — 앱의 나감이 아니라 소켓만 닫는다(SDK 는 다시 붙어 이어받는다) */
  cutSocket() { const w = seenWs.at(-1); w?.close(); return Boolean(w) },
  /** ★받는 트랙에 보기를 붙여 본다 — 던지면 분류 이름을 돌려준다 */
  tryAttach(trackId) {
    const el = document.createElement('audio')
    try { state.tracks.get(trackId).track.attach(el); return { thrown: null, src: el.srcObject !== null } } catch (e) { return { thrown: e?.category ?? String(e), src: el.srcObject !== null } }
  },
  detach(trackId) { const el = state.elements.get(trackId); state.tracks.get(trackId).track.detach(el); return el.srcObject === null },
  attachAgain(trackId) { state.tracks.get(trackId).track.attach(state.elements.get(trackId)) },
  /** ★진단 — 그 타일에 영상이 새로 걸린 수(loadstart — srcObject 를 넣을 때마다 하나). 판정하지 않는다. */
  tileLoads(trackId) { return state.elements.get(trackId).qaLoads },
  /** ★진단 — 그 타일이 지금 그리는 그림의 가장 밝은 값(0 이면 검은 화면). 판정하지 않는다. */
  tileLuma(trackId) {
    const c = new OffscreenCanvas(32, 18).getContext('2d')
    c.drawImage(state.elements.get(trackId), 0, 0, 32, 18)
    return Math.max(...c.getImageData(0, 0, 32, 18).data.filter((_, i) => i % 4 !== 3))
  },

  events(kind) { return kind ? state.events.filter((e) => e.kind === kind) : state.events },

  // SDK:IMPL-TRK-RECEIVE — 수신 오디오는 SDK 가 낸다. ★그 계약을 3층이 볼 자리다.
  //   패킷 차분(trackStats)은 "온다" 까지고, 실제로 소리가 나는지는 재생 요소가 말한다.
  //   판정 재료만 낸다 — 참·거짓은 spec 이 정한다.
  audioOut() {
    const els = [...document.querySelectorAll('audio')]
    return {
      count: els.length,
      playing: els.filter((el) => !el.paused && el.srcObject !== null).length,
      muted: els.filter((el) => el.muted).length,
      volumes: els.map((el) => el.volume),
      sinkIds: els.map((el) => el.sinkId ?? null),
      allowed: state.client ? state.client.media.audio.playbackAllowed : null,
    }
  },

  /** 출력 장치 전환(SDK 표면 그대로 — client.media.audioOutput). */
  async audioOutput(deviceId) { await state.client.media.audioOutput(deviceId) },

  async startAudio() { await state.client.media.startAudio() },

  roomAudio(roomId, patch) {
    const r = state.client.rooms.get(roomId)
    if (patch.muted !== undefined) r.audio.setMuted(patch.muted)
    if (patch.volume !== undefined) r.audio.setVolume(patch.volume)
    return { muted: r.audio.muted, volume: r.audio.volume }
  },

  async devices(kind) {
    const list = await state.client.media.devices.list(kind ? { kind } : undefined)
    return list.map((d) => ({ deviceId: d.deviceId, kind: d.kind, groupId: d.groupId }))
  },

  permissions() { return state.client.media.permissions() },

  async teardown() {
    if (!state.client) return
    await state.client.close()
    state.client = null
    state.tracks.clear()
    state.elements.clear()
    document.getElementById('tiles').innerHTML = ''
  },
}

window.qa = qa
window.qaReady = true
