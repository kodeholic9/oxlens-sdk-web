// author: kodeholic (powered by Claude)
// 샘플 앱 — README 「빠른 시작」의 실행판. SDK 는 dist/index.js 의 공개 표면만 쓴다.
// 회의: 말하기 모드로 들어가 마이크 · 카메라를 켜고 남의 영상을 타일로 붙인다.
// 채팅: 무전 방은 room_id 가 곧 공간이다(연:RULE-CHAT-SPACE) — 그 공간의 메시지 · 발언 기록 · 답장 · 반응을 한 패널에.
// 무전: 말하기 모드로 들어가 ptt.enable() 로 마이크를 데우고, 누르고 말하기(hold)는 버튼을 누른 동안 press · 떼면 release ·
//       토글(toggle)은 한 번 눌러 press · 다시 눌러 release(큐에서 차례가 오면 다시 눌러 받는다 — 원문 T132 · 기본 2초 안에 PTT 를 눌러야 한다).
//       차례가 오면 진동 · 삑 소리로 알린다(원문 6.2.4.9.4 「floor granted notification」).
import { createClient, OxLensError } from '/dist/index.js'

const $ = (id) => document.getElementById(id)
const ui = {
  form: $('enter'), userId: $('userId'), roomId: $('roomId'), mode: $('mode'), join: $('join'), leave: $('leave'),
  status: $('status'), banner: $('banner'), tiles: $('tiles'), roster: $('roster'),
  ptt: $('ptt'), pttBtn: $('pttBtn'), pttState: $('pttState'), speaker: $('speaker'), log: $('log'),
  logCopy: $('logCopy'), logClear: $('logClear'), hideBeat: $('hideBeat'),
  chat: $('chat'), chatSpace: $('chatSpace'), chatUnread: $('chatUnread'), chatRead: $('chatRead'), chatOlder: $('chatOlder'),
  chatList: $('chatList'), chatReply: $('chatReply'), chatSend: $('chatSend'), chatText: $('chatText'),
}

const LOG_MAX = 2000

// beat = 상태가 그대로인 전이(하트비트 등) — 「하트비트 숨김」이 켜져 있으면 보이지도 복사되지도 않는다
function log(level, text, beat = false) {
  const line = document.createElement('div')
  line.className = beat ? `${level} beat` : level
  line.textContent = `${new Date().toLocaleTimeString('ko-KR', { hour12: false })}.${String(Date.now() % 1000).padStart(3, '0')} ${text}`
  ui.log.append(line)
  while (ui.log.childElementCount > LOG_MAX) ui.log.firstElementChild.remove()
  ui.log.scrollTop = ui.log.scrollHeight
}

// 클립보드 API 는 보안 문맥(https · localhost)에서만 있다 — 없으면 예전 방식으로
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true } catch { /* 아래로 */ }
  }
  const ta = document.createElement('textarea')
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'
  document.body.append(ta); ta.select()
  const ok = document.execCommand('copy')
  ta.remove()
  return ok
}

ui.logCopy.addEventListener('click', async () => {
  const hide = ui.hideBeat.checked
  const lines = [...ui.log.children].filter((el) => !(hide && el.classList.contains('beat'))).map((el) => el.textContent)
  const ok = await copyText(lines.join('\n'))
  ui.logCopy.textContent = ok ? `복사됨 ${lines.length}줄` : '복사 실패'
  setTimeout(() => { ui.logCopy.textContent = '복사' }, 1500)
})
ui.logClear.addEventListener('click', () => ui.log.replaceChildren())
ui.hideBeat.addEventListener('change', () => {
  ui.log.classList.toggle('hideBeat', ui.hideBeat.checked)
  ui.log.scrollTop = ui.log.scrollHeight
})

// 토큰은 백엔드(server.mjs)가 발급한다 — 페이지는 API 비밀을 모른다.
async function fetchToken(userId, roomId) {
  const r = await fetch('/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, roomId }) })
  const body = await r.json()
  if (!r.ok) throw new Error(`token: ${body.error ?? r.status}`)
  return body   // { token, base }
}

function tile(key, label, mediaStreamTrack, muted) {
  let el = ui.tiles.querySelector(`[data-key="${key}"]`)
  if (!el) {
    el = document.createElement('div')
    el.className = 'tile'; el.dataset.key = key
    const v = document.createElement('video')
    v.autoplay = true; v.playsInline = true; v.muted = muted
    const l = document.createElement('span'); l.className = 'label'
    el.append(v, l); ui.tiles.append(el)
  }
  el.querySelector('.label').textContent = label
  const v = el.querySelector('video')
  if (mediaStreamTrack) v.srcObject = new MediaStream([mediaStreamTrack])
  return { el, video: v, remove: () => el.remove() }
}

let client = null
let entered = new AbortController()

async function enter(userId, roomId, mode) {
  entered.abort(); entered = new AbortController()
  const { token, base } = await fetchToken(userId, roomId)
  client = createClient({ base, token })

  client.on('session', (s) => {
    ui.status.textContent = `${s.state}${s.recovering ? ' (recovering)' : ''}${s.reason ? ` · ${s.reason.name}` : ''} · ${userId} @ ${roomId} · ${mode}`
  })
  client.on('tokenRequired', async () => { client.setToken((await fetchToken(userId, roomId)).token) })   // 만료 — 새 토큰으로 다시 붙는다
  client.on('closed', (e) => log(e.retryable ? 'warn' : 'error', `closed ${e.code} ${e.name} retryable=${e.retryable}`))
  client.on('link', (l) => log('info', `link ${l.server ?? ''} ${l.state}`))
  client.on('audioPlayback', (ok) => { ui.banner.style.display = ok ? 'none' : 'block' })   // 브라우저 자동재생 정책
  client.diagnostics.on('log', (e) => { if (e.level === 'warn' || e.level === 'error') log(e.level, `[sdk ${e.ns}] ${e.msg}`) })
  client.diagnostics.on('transition', (t) => log('info', `[sdk ${t.layer}] ${t.key} ${t.from} → ${t.to} (${t.label})`, t.from === t.to))

  // ★받는 트랙은 join 전에 client 에 건다 — 입장 직후 오는 트랙을 놓치지 않는다. 오디오는 SDK 가 재생한다.
  client.on('track', (room, t) => {
    log('info', `track ${t.kind} ${t.type} ${t.userId ?? '(slot)'} ${t.id} muted=${t.muted}`)
    t.on('receiving', () => log('info', `track ${t.id} receiving`))        // 첫 미디어가 닿았다
    t.on('muted', (m) => log('info', `track ${t.id} muted=${m}`))
    if (t.kind !== 'video') return
    if (t.type === 'individual') {     // 사람의 카메라 — 바로 붙인다
      const { video, remove } = tile(`remote:${t.id}`, `${t.userId} @ ${room.id}`, null, false)
      t.attach(video)                  // 보이는지 · 크기를 SDK 가 재서 받을 층을 고른다
      t.on('ended', () => { t.detach(video); remove() })
      return
    }
    // 무전 영상 슬롯(userId 없음) — 방마다 늘 있고 발언자가 영상을 보낼 때만 미디어가 온다. 첫 미디어가 닿으면 타일을 둔다.
    let slot = null
    t.on('receiving', () => { if (!slot) { slot = tile(`remote:${t.id}`, `무전 영상 @ ${room.id}`, null, false); t.attach(slot.video) } })
    t.on('ended', () => { if (slot) { t.detach(slot.video); slot.remove(); slot = null } })
  })

  try {
    await client.connect()
  } catch (e) {
    if (e instanceof OxLensError && e.code === 2003) { client.setToken((await fetchToken(userId, roomId)).token); await client.connect() }
    else throw e
  }

  const room = await client.join(roomId, { mode: 'talk' })   // 말하기 모드 = 이 방이 발언 방. 기본은 'listen'(듣기만)
  const roster = (list) => {
    ui.roster.replaceChildren(...list.map((p) => {
      const li = document.createElement('li')
      li.textContent = `${p.userId} · ${p.mode}${p.userId === userId ? ' (나)' : ''}`
      return li
    }))
  }
  roster(room.participants)            // 입장 응답의 명단 — participants 이벤트는 그 뒤의 변화만 알린다
  room.on('participants', roster)
  room.on('forced', (e) => log('error', `서버가 내보냄 (${e.cause})`))
  room.on('trackUnreachable', (t) => log('info', `track ${t.kind} ${t.userId ?? ''} ${t.id} — 받을 줄이 모자람 · 줄이 오면 track 으로 온다`))
  room.on('error', (e) => log('error', `room ${e.code} ${e.name}`))
  void openChat(client, roomId, userId, entered.signal)
  room.ptt.on('speaker', (e) => { ui.speaker.textContent = `speaker: ${e.userId ?? '—'}` })

  if (mode === 'conf') {
    const mic = await client.media.enableMicrophone()
    log('info', `microphone ${mic.state}`)
    const cam = await client.media.enableCamera()
    log('info', `camera ${cam.state}`)
    tile('local', `${userId} (나)`, cam.mediaStreamTrack, true)
  } else {
    ui.ptt.style.display = 'block'
    const ptt = room.ptt
    const toggle = mode === 'ptt-toggle'
    ptt.input = toggle ? 'toggle' : 'hold'                 // 큐에서 차례가 오면 hold 는 버튼을 쥔 채라 바로 열리고 · toggle 은 다시 눌러야 열린다
    await ptt.enable()                                     // 마이크를 미리 데운다(무전 프로필)
    let want = false                                       // 토글 — 지금 말하겠다고 눌러 둔 상태
    let prev = ptt.state.phase
    let talker = null                                      // 남이 말하는 중(TAKEN) — speaker 이벤트의 화자 · 나면 비운다
    const listening = (s) => s.phase === 'no_permission' && talker !== null
    const label = (s) => {
      if (!toggle) return s.phase === 'has_permission' ? '말하는 중' : s.phase === 'queued' ? `대기 ${s.queue?.position ?? ''}` : listening(s) ? `듣는 중 · ${talker}` : '누르고 말하기'
      if (s.acceptPending) return '차례 — 지금 눌러서 말하기'
      if (s.phase === 'has_permission') return '말하는 중 — 눌러서 끝'
      if (s.phase === 'queued') return `대기 ${s.queue?.position ?? ''} — 눌러서 취소`
      if (want) return '요청 중 — 눌러서 취소'
      if (listening(s)) return `듣는 중 · ${talker} — 눌러서 대기`
      return '눌러서 말하기'
    }
    let pending = false
    const show = (s) => {
      if (s.phase === 'no_permission' && prev !== 'no_permission' && prev !== 'off') want = false   // 끝 · 거절 · 회수 — 토글을 내린다
      if (s.acceptPending && !pending) { navigator.vibrate?.([200, 100, 200]); beep(); log('info', '큐 차례 — 지금 누르면 말한다') }
      if (!s.acceptPending && pending && s.lastEnd === 't132_expired') log('warn', '큐 차례를 놓침 (t132_expired)')
      pending = s.acceptPending
      prev = s.phase
      ui.pttBtn.className = listening(s) && !want ? 'listening' : s.phase
      ui.pttBtn.textContent = label(s)
      ui.pttState.textContent = `phase: ${s.phase} · ${toggle ? 'toggle' : 'hold'}${s.remainingSec != null && !s.acceptPending ? ` · ${s.remainingSec}s` : ''}${s.lastDeny ? ` · deny ${s.lastDeny.cause}` : ''}${s.lastRevoke ? ` · revoke ${s.lastRevoke.cause}` : ''}`
    }
    show(ptt.state)
    ptt.on('state', show)
    ptt.on('speaker', (e) => { talker = e.userId && e.userId !== userId ? e.userId : null; show(ptt.state) })
    ptt.on('denied', (s) => log('warn', `denied cause=${s.lastDeny?.cause} ${s.lastDeny?.text ?? ''}`))
    ptt.on('revoked', (s) => log('warn', `revoked cause=${s.lastRevoke?.cause}`))
    const sig = { signal: entered.signal }                 // 나가면 버튼 리스너를 함께 뗀다 — 다시 들어와도 겹치지 않는다
    ui.pttBtn.addEventListener('contextmenu', (ev) => ev.preventDefault(), sig)   // 폰 길게 누름 메뉴
    if (toggle) {
      ui.pttBtn.addEventListener('click', () => {
        unlockBeep()
        if (ptt.state.acceptPending) { void ptt.press(); return }   // 큐에서 차례가 왔다 — 받는다
        want = !want
        void (want ? ptt.press() : ptt.release())
        ui.pttBtn.textContent = label(ptt.state)
      }, sig)
    } else {
      const down = (ev) => { ev.preventDefault(); unlockBeep(); ui.pttBtn.setPointerCapture(ev.pointerId); void ptt.press() }
      const up = () => { void ptt.release() }
      ui.pttBtn.addEventListener('pointerdown', down, sig)
      ui.pttBtn.addEventListener('pointerup', up, sig)
      ui.pttBtn.addEventListener('pointercancel', up, sig)
    }
  }
  return room
}

// ── 채팅 패널 ──────────────────────────────────────────────────────────
// SDK 는 반응 · 고침 · 지움 · 발언 기록 갱신을 원본에 접어 준다(ChatMessage.reactions · talk). 답장(ref 가 있는 글)은 따로 오므로
// 앱이 원본 아래 접는다 — 원본보다 먼저 온 답장은 들고 있다가 원본이 오면 함께 그린다(연:RULE-CHAT-FOLD).
const TRANSLATE = 'demo.translate'     // 「번역」 흉내의 ext 표지 — 확장 kind 는 서버가 아직 받지 않아 답장 글에 싣는다
const REACT = '👍'
const PAGE = 30
const TALK_STATE = { talking: '말하는 중', ok: '정상', short: '짧음', cut: '끊김', silent: '소리 없음', lost: '끝을 못 받음' }
const MEMBER = { join: '들어옴', leave: '나감', add: '추가됨', remove: '빠짐' }

function openChat(client, spaceId, me, signal) {
  const chat = client.chat
  const posts = new Map()     // msgId → 글 · 발언 기록 · 멤버 변경(ref 없음)
  const kids = new Map()      // 원본 msgId → Map(msgId → 답장)
  let replyTo = null
  let oldest = null
  let more = false

  const hm = (t) => new Date(t).toLocaleTimeString('ko-KR', { hour12: false })
  const order = (a, b) => a.t - b.t || (a.msgId < b.msgId ? -1 : a.msgId > b.msgId ? 1 : 0)
  const put = (m) => {
    if (m.ref !== undefined && !m.kind) {
      let k = kids.get(m.ref)
      if (!k) { k = new Map(); kids.set(m.ref, k) }
      k.set(m.msgId, m)
    } else posts.set(m.msgId, m)
    if (oldest === null || m.t < oldest) oldest = m.t
  }
  const take = (list) => { list.forEach(put); draw() }

  const button = (text, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text
    b.addEventListener('click', () => { fn().catch((e) => log('error', `채팅: ${e.code ?? ''} ${e.name ?? ''} ${e.message ?? e}`)) })
    return b
  }
  const reacts = (m) => {
    const r = Object.entries(m.reactions ?? {}).filter(([, who]) => who.length > 0)
    if (!r.length) return null
    const el = document.createElement('div'); el.className = 'reacts'
    el.textContent = r.map(([k, who]) => `${k} ${who.length}`).join('  ')
    el.title = r.map(([k, who]) => `${k} ${who.join(', ')}`).join(' · ')
    return el
  }
  const toggleReact = (m) => () => {
    const mine = (m.reactions?.[REACT] ?? []).includes(me)
    return chat.react(spaceId, m.msgId, mine ? [] : [REACT])
  }
  const talkLine = (m) => {
    const t = m.talk
    const el = document.createElement('div'); el.className = 'talkLine'
    const st = document.createElement('span'); st.className = `state ${t?.state ?? ''}`
    st.textContent = TALK_STATE[t?.state] ?? t?.state ?? '?'
    const len = t?.duration_ms != null ? ` · ${(t.duration_ms / 1000).toFixed(1)}s` : ''
    const why = t?.state === 'cut' && t.reason != null ? ` · 사유 ${t.reason}` : ''
    el.append(`무전 · ${m.userId} · ${hm(t?.start ?? m.t)} · `, st, `${len}${why} · `)
    if (t?.rec) {
      el.append(button(`▶ 녹취 ${(t.rec.duration_ms / 1000).toFixed(1)}s`, async () => {
        const blob = await chat.fetchRec(m)          // 토큰을 머리로 실어 받는다(주소에 싣지 않는다 — 연:CHAT.http.REC_FILE)
        const a = document.createElement('audio'); a.controls = true; a.src = URL.createObjectURL(blob)
        el.append(a); await a.play().catch(() => {})
      }))
    } else el.append('녹취 없음')
    return el
  }
  const kidEl = (k) => {
    const el = document.createElement('div')
    const tr = k.ext?.[TRANSLATE]
    el.className = tr ? 'kid translate' : 'kid'
    if (tr) {
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = `번역(흉내) ${tr.lang ?? ''}`
      el.append(tag, ` ${k.userId}: ${k.deleted ? '(지운 메시지)' : k.content}`)
    } else el.append(`↳ ${k.userId}: ${k.deleted ? '(지운 메시지)' : k.content}`)
    const r = reacts(k); if (r) el.append(r)
    return el
  }
  const msgEl = (m) => {
    const el = document.createElement('div'); el.dataset.id = m.msgId
    if (m.kind in MEMBER) {
      el.className = 'msg member'
      el.textContent = `${hm(m.t)} · ${m.target ?? m.userId} ${MEMBER[m.kind]}`
      return el
    }
    const talk = m.kind === 'talk'
    el.className = talk ? 'msg talk' : 'msg'
    if (talk) el.append(talkLine(m))
    else {
      const who = document.createElement('div'); who.className = 'who'; who.textContent = `${m.userId} · ${hm(m.t)}${m.edited ? ' · 고침' : ''}`
      const body = document.createElement('div'); body.textContent = m.deleted ? '(지운 메시지)' : m.content
      el.append(who, body)
    }
    const r = reacts(m); if (r) el.append(r)
    const acts = document.createElement('div'); acts.className = 'acts'
    acts.append(button('답장', async () => { replyTo = m; showReply() }), button(REACT, toggleReact(m)))
    if (talk) {
      acts.append(button('번역(흉내)', () => chat.send(spaceId, `[번역 흉내] ${m.userId} 님의 발언 — 실제 번역이 아닌 고정 문구입니다`, {
        ref: m.msgId, ext: { [TRANSLATE]: { lang: 'en', rec: m.talk?.rec?.path ?? null } },
      }).then((x) => take([x]))))
    }
    el.append(acts)
    const ks = [...(kids.get(m.msgId)?.values() ?? [])].sort(order)
    if (ks.length) {
      const box = document.createElement('div'); box.className = 'kids'
      box.append(...ks.map(kidEl))
      el.append(box)
    }
    return el
  }
  const draw = () => {
    const stick = ui.chatList.scrollTop + ui.chatList.clientHeight >= ui.chatList.scrollHeight - 4
    ui.chatList.replaceChildren(...[...posts.values()].sort(order).map(msgEl))
    if (stick) ui.chatList.scrollTop = ui.chatList.scrollHeight
    ui.chatOlder.disabled = !more
  }
  const showReply = () => {
    ui.chatReply.style.display = replyTo ? 'block' : 'none'
    ui.chatReply.textContent = replyTo ? `답장 → ${replyTo.userId}: ${replyTo.kind === 'talk' ? '무전 발언' : replyTo.content}  (Esc 로 취소)` : ''
    if (replyTo) ui.chatText.focus()
  }
  const unread = (list) => {
    const s = list.find((x) => x.spaceId === spaceId)
    ui.chatUnread.textContent = String(s?.unread ?? 0)
    ui.chatUnread.className = s?.unread ? '' : 'zero'
  }

  const offs = [
    chat.on('messages', (sid, list) => { if (sid === spaceId) take(list) }),
    chat.on('updates', (sid, list) => { if (sid === spaceId) take(list) }),
    chat.on('spaces', unread),
  ]
  signal.addEventListener('abort', () => { offs.forEach((off) => off()); ui.chat.style.display = 'none'; ui.chatList.replaceChildren() })

  const sig = { signal }
  ui.chatSend.addEventListener('submit', (ev) => {
    ev.preventDefault()
    const text = ui.chatText.value.trim()
    if (!text) return
    const ref = replyTo?.msgId
    ui.chatText.value = ''; replyTo = null; showReply()
    chat.send(spaceId, text, ref ? { ref } : {}).then((m) => take([m])).catch((e) => log('error', `채팅 보내기: ${e.code ?? ''} ${e.name ?? ''}`))
  }, sig)
  ui.chatText.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { replyTo = null; showReply() } }, sig)
  ui.chatRead.addEventListener('click', () => { void chat.view(spaceId).catch(() => {}) }, sig)
  ui.chatOlder.addEventListener('click', async () => {
    const page = await chat.history(spaceId, { before: oldest ?? Date.now(), limit: PAGE })
    more = page.more; take(page.messages)
  }, sig)

  ui.chat.style.display = 'block'
  ui.chatSpace.textContent = `공간 ${spaceId}`
  return (async () => {
    try {
      unread(await chat.spaces())
      const page = await chat.history(spaceId, { limit: PAGE })     // 기준 없이 = 가장 최근 쪽(연:RULE-CHAT-HISTORY-PAGE)
      more = page.more; take(page.messages)
      await chat.catchup({ spaceId })                               // 못 받은 것은 messages(catchup) 로 온다
    } catch (e) {
      const what = { 3014: '이 배포에 채팅이 없다', 3012: '이 방에 붙은 공간이 없다', 3013: '이 공간의 멤버가 아니다' }[e.code] ?? ''
      const why = `${what} (${e.code ?? ''} ${e.name ?? e})`
      ui.chatList.textContent = `채팅을 열지 못했다 — ${why}`
      log('warn', `채팅: ${why}`)
    }
  })()
}

// 차례 알림 소리 — 폰 브라우저는 사용자 손짓 안에서 만든 AudioContext 만 소리를 낸다(버튼을 누를 때 연다)
let ac = null
function unlockBeep() { try { ac ??= new AudioContext(); void ac.resume() } catch { /* 소리 없음 */ } }
function beep() {
  if (!ac) return
  const o = ac.createOscillator(), g = ac.createGain()
  o.frequency.value = 880; g.gain.value = 0.2
  o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.15)
}

ui.banner.addEventListener('click', () => { void client?.media.startAudio() })
ui.leave.addEventListener('click', () => { void client?.close(); client = null; reset() })
window.addEventListener('pagehide', () => { void client?.close() })

function reset() {
  entered.abort()
  ui.pttBtn.className = ''; ui.pttBtn.textContent = '누르고 말하기'
  ui.tiles.replaceChildren(); ui.roster.replaceChildren()
  ui.ptt.style.display = 'none'; ui.leave.style.display = 'none'; ui.join.disabled = false
  ui.status.textContent = 'disconnected'; ui.speaker.textContent = 'speaker: —'
}

// 고른 것은 이 브라우저에만 기억한다(사생활 창 · 막힌 저장소면 그냥 넘어간다)
const PREF = 'oxlens-sample'
try {
  const p = JSON.parse(localStorage.getItem(PREF) ?? '{}')
  if (p.userId) ui.userId.value = p.userId
  if (p.roomId) ui.roomId.value = p.roomId
  if ([...ui.mode.options].some((o) => o.value === p.mode)) ui.mode.value = p.mode
} catch { /* 기억 없음 */ }

ui.form.addEventListener('submit', async (ev) => {
  ev.preventDefault()
  try { localStorage.setItem(PREF, JSON.stringify({ userId: ui.userId.value.trim(), roomId: ui.roomId.value.trim(), mode: ui.mode.value })) } catch { /* 저장 못 함 */ }
  ui.join.disabled = true; ui.leave.style.display = 'inline-block'
  try {
    await enter(ui.userId.value.trim(), ui.roomId.value.trim(), ui.mode.value)
  } catch (e) {
    const msg = e instanceof OxLensError ? `${e.code} ${e.name} (${e.category})` : String(e?.message ?? e)
    log('error', `입장 실패: ${msg}`)
    await client?.close(); client = null; reset()
  }
})
