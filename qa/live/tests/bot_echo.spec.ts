// author: kodeholic (powered by Claude)
// spec: v1.14 · 연:RULE-ROOM-BOT-ROOM · 연:RULE-ROOM-BOT-COMMAND · 연:RULE-ROOM-BOT-METHODS · SDK:IMPL-ROOM-API · 정:IMPL-OPS-BOT-UNIT · model: claude-opus-5-5
// 에코 봇 방 — 3층의 몫: 실 인코더 · 실 디코더 · 브라우저 대역 probe 가 낀 말을 봇이 되돌릴 때 ★듣는 쪽 끝에서 판정한다.
//   음성: 보낸 프레임(인코더가 낸 것)과 돌아온 되울림 프레임을 페이지의 프레임 계측(qa connect `frameTap` — 인코딩 프레임 통과 변환)으로 맞댄다
//         — 수 · 길이(RTP 시각 범위) · 쉼 · 빈 프레임 · 끝맺음(무음 다섯 · DTX 표지 하나) · 되울림이 멎은 뒤 소리 있는 메움 0(getStats 은닉 표본).
//         말 도중 손을 떼는 말도 친다 — 말끝(SDK:RULE-FLR-TALK-TAIL) 동안의 소리까지 되울림에 다 들어오고 · 소리 한가운데서 끝난 되울림도 끝맺음 뒤 메움이 0 이다.
//   영상: 봇이 되돌린 카메라 트랙을 같은 연결이 받는다(한 사람 = user_id 하나) · 보낸 프레임과 돌아온 프레임을 내용 지문으로 맞대 지연 · 층을 잰다(봇은 다시 인코딩하지 않는다).
//   층: 봇 명령 `set_layer`(SDK `room.botCommand`)로 봇이 받는 층의 상한을 바꾸면 돌아온 영상이 그 층이 된다.
// ★봇 방 id 는 서버가 짓는다 — 고정 이름(가이드 §3-1)을 못 쓴다. user id 는 고정이고, 방은 사람이 나가면 서버가 닫는다(그것이 이 시험의 판정이기도 하다).
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect, getRoom } from '../fixtures/scope.js'
import { TrackStat, msOf } from '../fixtures/delta.js'

const S = new Scope('bot_echo')
const FRAME_MS = 20
const TS_PER_MS = 48
const GAP_MS = 40
const TAIL_SILENCE = 5
const TAIL_DTX = 1
// ★소리 있는 메움의 바닥 — 은닉 계수는 사람끼리 말에서도 DTX 쉼 뒤 다시 말할 때 · 끝맺음 뒤 보정으로 몇 ms 오르내린다(대조군 실측 20261201 쉼 낀 말 10 번: 본문 0~3.9ms · 끝 −2.5~0ms).
//   한도는 ONEPC-04 와 같은 480 표본(10ms — 평시 바닥 0~6ms) — 고칠 결함(끝 27~35ms · 끝맺음 없는 소리 도중 끝 438ms · 패딩을 말소리로 담은 빈 소리 패킷마다 20ms)은 다 넘는다.
const FILL_FLOOR_MS = 10
// ★받는 쪽 첫 스트림의 시작 창 — 이 슬롯에 받은 패킷이 아직 없으면(세션 첫 되울림) 본문 창을 되울림 시작에서 이만큼 늦게 연다.
//   NetEQ 는 첫 패킷을 쌓지 않고 곧바로 내기 시작해(neteq_impl.cc 새 스트림 → kNormal) 그 뒤 패킷이 첫 패킷보다 10ms 안쪽(재생 주기 위상)만 늦어도 한 번 비어 메운다
//   — 440Hz 시험음이면 정확히 655 표본 = 13.6ms(오프라인 neteq_rtpplay) · 사람 → 사람도 같은 늦음을 주면 같은 13.6ms(3층 탐침) · 보낸 쪽이 누구든 받는 쪽 지터 버퍼가 시작하는 몫이다(202612/20261201a D-C2 · J76).
//   DTX 쉼 뒤 둘째 말부터는 NetEQ 가 버퍼를 목표의 절반까지 채운 뒤 잇는다(decision_logic.cc PostponeDecode) — 그래서 첫 스트림만 늦게 연다. 값은 선례 PTT-TAIL-01 · 대조군(소리 켠 뒤 300ms 에 창을 연다)과 같다.
//   시작 창의 메움은 판정 밖이지만 숨기지 않는다(표 · 측정 주석의 「시작」).
const STARTUP_MS = 300
const MAX_GAP_MS = 1_000

test.afterEach(async () => { await S.teardown() })

interface Frame { dir: 'tx' | 'rx'; kind: 'audio' | 'video'; ssrc: number | null; ts: number | null; seq: number | null; bytes: number; key: boolean | null; h: number; at: number }
interface Who { userId: string; participantType: string }
interface Enc { id: string; rid: string | null; ssrc: number; frameWidth: number | null; pliCount: number | null; keyFramesEncoded: number | null; framesEncoded: number | null }
interface Cmd { ok: boolean; result?: unknown; code?: number; name?: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)
const slotStat = async (p: Participant): Promise<TrackStat> => {
  const s = (await p.call<TrackStat[]>('trackStats')).find((t) => t.id.startsWith('ptt-') && t.kind === 'audio')
  if (!s) throw new Error('무전 슬롯 오디오가 없다')
  return s
}
const voiced = (s: TrackStat): number => (s.concealed ?? 0) - (s.silentConcealed ?? 0)
/** 이 슬롯에 받은 패킷이 아직 없다 — 다음 되울림이 받는 쪽 지터 버퍼의 첫 스트림이다(NetEQ 새 스트림 시작) */
const freshSlot = async (p: Participant): Promise<boolean> => ((await p.call<TrackStat[]>('trackStats')).find((t) => t.id.startsWith('ptt-') && t.kind === 'audio')?.packets ?? 0) === 0
/** 본문 창을 되울림 시작에서 얼마나 늦게 여나 — 받는 쪽 첫 스트림이면 시작 창(STARTUP_MS) · 아니면 0(DTX 쉼 뒤에는 NetEQ 가 버퍼를 채운 뒤 잇는다) */
const bodyStartMs = (fresh: boolean): number => (fresh ? STARTUP_MS : 0)
const pct = (xs: number[], q: number): number => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * (a.length - 1) + 0.5))]! : NaN }

function unwrap(vals: number[], mod: number): number[] {
  const out: number[] = []
  let base = 0
  let prev: number | null = null
  for (const v of vals) {
    if (prev !== null) { const d = v - prev; if (d < -mod / 2) base += mod; else if (d > mod / 2) base -= mod }
    out.push(v + base)
    prev = v
  }
  return out
}

/** 받은 프레임을 seq 차례로 — 도착 차례로 놓고 seq 를 펼친 값으로 줄 세운다(생값으로 세우면 seq 가 65535 → 0 을 넘는 판에서 끝맺음이 맨 끝에 안 온다 — 데모 check-echo 실측 20261201) */
function inSeqOrder(frames: Frame[]): Frame[] {
  const list = [...frames].sort((a, b) => a.at - b.at)
  const seqs = unwrap(list.map((f) => f.seq ?? 0), 65_536)
  return seqs.map((q, i) => [q, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => list[i]!)
}

/** 음성 프레임 묶음 → 수 · 길이(RTP 시각 범위 + 한 프레임) · 쉼(> 40ms) · 빠짐 — 받은 쪽은 seq 차례로 놓는다(데모 check-echo 와 같은 셈) */
function measure(frames: Frame[], bySeq: boolean): { n: number; ms: number; pauses: number[]; seqBreaks: number; back: number; empty: number } {
  if (!frames.length) return { n: 0, ms: 0, pauses: [], seqBreaks: 0, back: 0, empty: 0 }
  let list = [...frames].sort((a, b) => a.at - b.at)
  let seqBreaks = 0
  if (bySeq && list.every((f) => typeof f.seq === 'number')) {
    const seqs = unwrap(list.map((f) => f.seq as number), 65_536)
    const order = seqs.map((s, i) => [s, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i)
    const ss = order.map((i) => seqs[i]!)
    list = order.map((i) => list[i]!)
    for (let i = 1; i < ss.length; i++) if (ss[i]! - ss[i - 1]! !== 1) seqBreaks++
  }
  const ts = unwrap(list.map((f) => f.ts ?? 0), 2 ** 32)
  const pauses: number[] = []
  let back = 0
  for (let i = 1; i < ts.length; i++) {
    const d = (ts[i]! - ts[i - 1]!) / TS_PER_MS
    if (d <= 0) back++
    else if (d > GAP_MS) pauses.push(Math.round(d))
  }
  return { n: list.length, ms: Math.round((ts[ts.length - 1]! - ts[0]!) / TS_PER_MS) + FRAME_MS, pauses, seqBreaks, back, empty: list.filter((f) => !f.bytes).length }
}

/** 사람이 봇 방을 짓고 들어가 명단에 봇이 서기까지 — 봇이 선 시간(ms)도 낸다 */
async function enterBotRoom(p: Participant): Promise<{ room: string; bot: string; botAfterMs: number }> {
  const made = await createBotRoom(p.userId)
  expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
  expect(made.body.bot, '생성 응답의 bot').toBe('echo')
  const room = made.body.room_id!
  const t0 = Date.now()
  await p.call('join', room, 'talk')
  const seenBot = await expect.poll(() => botOf(p, room), { timeout: 15_000 }).not.toBeNull().then(() => true, () => false)
  if (!seenBot) {
    // 클라 명단 · 서버 방 상세를 같은 때 떠서 남긴다(가이드 §3-5 — 어느 쪽 거짓말인지 가른다)
    const server = await getRoom(room)
    throw new Error(`명단에 봇(participant_type 2)이 안 선다 — 클라 ${JSON.stringify(await p.call('participants', room))} · 서버 ${server.status} ${JSON.stringify(server.body.participants ?? server.body)}`)
  }
  return { room, bot: (await botOf(p, room))!, botAfterMs: Date.now() - t0 }
}

test('BOT-ECHO-01 음성 되울림 — 듣는 쪽 끝에서 보낸 길이 = 받은 길이 · 빈틈 0 · 쉼 그대로 · 끝맺음 뒤 소리 있는 메움 0 · 말 도중 뗌 · 브라우저 probe 패딩이 낀 말', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-6①②③ · S-sym-IMPL-OPS-BOT-UNIT-7 · S-sym-IMPL-OPS-BOT-UNIT-8①②③ · S-sym-IMPL-OPS-BOT-UNIT-14 · C-sym-R-ROOM-BOT-ROOM-SYMPTOMS-7②' } }, async ({ browser }) => {
  test.setTimeout(150_000)
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('U01'), frameTap: true })
  const { room, bot, botAfterMs } = await enterBotRoom(me)
  await me.call('pttEnableTone', room)
  process.stdout.write(`\n  [bot_echo] 입장 → 명단에 봇 ${botAfterMs}ms(${bot})\n`)

  // 말 셋(1 · 3 · 8초 — 연속 음)과 쉼이 낀 말 하나(1초 · 쉼 600ms · 1초) — 소리를 끄는 같은 걸음에 손을 뗀다(말끝은 무음)
  // ★말 도중 뗌(1초 · `cut`) — 소리를 켠 채 손을 떼고 놓인 뒤에 끈다: 말끝(pttTailMs) 동안의 소리까지 봇이 받아 되울림이 소리 한가운데서 끝난다
  //   (데모 실기에서 말끝 없이 놓던 폰과 같은 꼴 — 그때 끝맺음 없는 되울림은 듣는 쪽이 430ms 를 소리로 메웠다 · context 202611/20261129a)
  const plans: { name: string; parts: number[]; cut?: boolean }[] = [{ name: '1s', parts: [1_000] }, { name: '3s', parts: [3_000] }, { name: '8s', parts: [8_000] }, { name: '1s+쉼+1s', parts: [1_000, -600, 1_000] }, { name: '1s 말 도중 뗌', parts: [1_000], cut: true }]
  const rows: Record<string, unknown>[] = []
  const bad: string[] = []
  let padding = 0
  const conceal: string[] = []
  for (const plan of plans) {
    const fresh = await freshSlot(me)
    await me.call('takeFrames')
    const o0 = await me.call<{ packetsSent: number | null; retransmittedPacketsSent: number | null }[]>('outboundAudio')
    const pressAt = await me.call<number>('now')
    await me.call('press', room)
    await expect.poll(() => phase(me, room), { timeout: 3_000 }).toBe('has_permission')
    for (const part of plan.parts) {
      if (part > 0) { await me.call('toneOn'); await wait(part) } else { await me.call('toneOff'); await wait(-part) }
    }
    const liftAt = await me.call<number>('now')
    if (plan.cut) await me.call('release', room)
    else await me.call('toneOffRelease', room)
    await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('no_permission')
    if (plan.cut) await me.call('toneOff')
    const releaseAt = await me.call<number>('now')
    await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [50], message: `${plan.name} 봇이 되돌리기 시작한다` }).toBe(bot)
    const sStart = await slotStat(me)
    // 되울림 본문 — 받아 둔 길이보다 300ms 짧게(끝은 따로 본다) · 받는 쪽 첫 스트림이면 시작 창(STARTUP_MS) 뒤부터
    const talked = plan.parts.reduce((a, x) => a + Math.abs(x), 0)
    const startup = bodyStartMs(fresh)
    if (startup) await wait(startup)
    const s0 = startup ? await slotStat(me) : sStart
    await wait(talked - 300 - startup)
    const sBody = await slotStat(me)
    await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [50] }).toBeNull()
    const endAt = await me.call<number>('now')
    await wait(1_000)
    const s1 = await slotStat(me)
    const o1 = await me.call<{ packetsSent: number | null; retransmittedPacketsSent: number | null }[]>('outboundAudio')
    const frames = await me.call<Frame[]>('takeFrames')
    // 보낸 쪽 — 인코더가 낸 프레임 중 망에 나간 것(DTX 동안 인코더가 내는 0 바이트 프레임은 나가지 않는다 · 데모 check-echo 실측)
    const tx = frames.filter((f) => f.dir === 'tx' && f.kind === 'audio' && f.bytes > 0 && f.at >= pressAt && f.at <= releaseAt + 500)
    const sent = measure(tx, false)
    // 브라우저가 낸 패딩만 든 패킷 = 송신 패킷 수 차 − 나간 프레임 − 재전송(인코더 프레임 하나 = 패킷 하나)
    const dPk = (o1[0]?.packetsSent ?? 0) - (o0[0]?.packetsSent ?? 0)
    const dRtx = (o1[0]?.retransmittedPacketsSent ?? 0) - (o0[0]?.retransmittedPacketsSent ?? 0)
    const pad = Math.max(0, dPk - dRtx - frames.filter((f) => f.dir === 'tx' && f.kind === 'audio' && f.bytes > 0).length)
    padding += pad
    // 받은 쪽 — 손을 뗀 뒤 돌아온 되울림 · 봇의 끝맺음(맨 끝 DTX 표지 1 바이트 · 그 앞 Opus 무음 3 바이트 다섯)을 떼어 센다
    const rx = inSeqOrder(frames.filter((f) => f.dir === 'rx' && f.kind === 'audio' && f.at > liftAt && f.at <= endAt + 1_000))
    let dtx = 0
    if (rx.length && rx[rx.length - 1]!.bytes === 1) { rx.pop(); dtx++ }
    let tail = 0
    while (tail < TAIL_SILENCE && rx.length && rx[rx.length - 1]!.bytes === 3) { rx.pop(); tail++ }
    const got = measure(rx, true)
    const bodyVoiced = msOf(voiced(sBody) - voiced(s0))
    const startVoiced = msOf(voiced(s0) - voiced(sStart))
    const tailVoiced = msOf(voiced(s1) - voiced(sBody))
    const why: string[] = []
    if (!sent.n) why.push('보낸 프레임 없음')
    if (Math.abs(got.ms - sent.ms) > FRAME_MS) why.push(`길이 차 ${got.ms - sent.ms}ms`)
    if (got.n !== sent.n) why.push(`프레임 수 ${got.n}/${sent.n}`)
    if (got.empty) why.push(`빈 프레임 ${got.empty}`)
    if (got.seqBreaks || got.back) why.push(`seq 끊김 ${got.seqBreaks} · 시각 역행 ${got.back}`)
    if (tail !== TAIL_SILENCE || dtx !== TAIL_DTX) why.push(`끝맺음 무음 ${tail}/${TAIL_SILENCE} · DTX 표지 ${dtx}/${TAIL_DTX}`)
    // ★듣는 쪽 끝 — 되울림이 멎은 뒤 소리 있는 메움 0(S-sym-IMPL-OPS-BOT-UNIT-8 · 은닉 계수 바닥 안)
    if (tailVoiced > FILL_FLOOR_MS) why.push(`되울림이 멎은 뒤 소리 있는 메움 ${tailVoiced}ms(바닥 ${FILL_FLOOR_MS}ms)`)
    const sp = sent.pauses.map((x) => Math.min(x, MAX_GAP_MS))
    if (sp.length !== got.pauses.length || sp.some((x, i) => Math.abs(x - got.pauses[i]!) > FRAME_MS)) why.push(`쉼 ${JSON.stringify(got.pauses)}/${JSON.stringify(sent.pauses)}`)
    // ★되울림 본문의 소리 있는 메움 0 — 같은 기계 · 손실 0 이라 빈틈이 없어야 한다(은닉 계수 바닥 안) · 받는 쪽 첫 스트림의 시작 창은 지터 버퍼 몫이라 뺀다(STARTUP_MS · 202612/20261201a D-C2)
    if (bodyVoiced > FILL_FLOOR_MS) why.push(`되울림 본문 소리 있는 메움 ${bodyVoiced}ms(바닥 ${FILL_FLOOR_MS}ms)`)
    conceal.push(`${startup ? `시작 ${startVoiced} · ` : ''}${bodyVoiced}/${tailVoiced}`)
    if (why.length) bad.push(`${plan.name}: ${why.join(' · ')}`)
    rows.push({ 말: plan.name, 보낸: `${sent.n} · ${sent.ms}ms`, 받은: `${got.n} · ${got.ms}ms`, 쉼: `${got.pauses.length}/${sent.pauses.length}`, 끝맺음: `${tail}+${dtx}`, 메움: `${startup ? `시작 ${startVoiced} · ` : ''}본문 ${bodyVoiced} · 끝 ${tailVoiced}ms`, 패딩: pad, 돌아오기: `${Math.round((rx[0]?.at ?? NaN) - releaseAt)}ms` })
    await wait(300)
  }
  process.stdout.write(`\n  [bot_echo] ${JSON.stringify(rows)}\n  [bot_echo] 브라우저 패딩만 든 오디오 패킷 합 ${padding} · 소리 있는 메움 본문/끝 ${JSON.stringify(conceal)}ms\n`)
  test.info().annotations.push({ type: 'measure', description: `${JSON.stringify(rows)} · 패딩 ${padding} · 메움 본문/끝 ${JSON.stringify(conceal)}` })
  expect(padding, '브라우저가 패딩만 든 오디오 패킷을 한 번도 안 냈다 — 「probe 패딩이 낀 말」 전제가 서지 않았다(판정 불가)').toBeGreaterThan(0)
  expect(bad, '듣는 쪽 되울림이 보낸 말과 다르다').toEqual([])
})

test('BOT-ECHO-02 영상 되돌림 · 지연 · 봇 명령 set_layer 로 층이 바뀐다 · 첫 되돌림 프레임까지 · 둘째 사람 4001 · 사람이 나가면 방이 닫힌다', { annotation: { type: 'spec', description: 'S-sym-IMPL-OPS-BOT-UNIT-9② · SD-API-ROOM-BOT-COMMAND①②③ · C-sym-R-ROOM-BOT-ROOM-SYMPTOMS-3② · C-sym-R-ROOM-BOT-ROOM-SYMPTOMS-4①' } }, async ({ browser }) => {
  test.setTimeout(150_000)
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('U01'), frameTap: true })
  const { room, bot } = await enterBotRoom(me)

  // ① 봇 명령 — SDK 표면이 실 서버에 닿는다(실패 코드 그대로 · 성공은 result 없음)
  const unknown = await me.call<Cmd>('botCommand', room, 'nope', {})
  expect([unknown.ok, unknown.code], '메서드 표에 없는 이름은 1009').toEqual([false, 1009])
  const badArg = await me.call<Cmd>('botCommand', room, 'set_layer', { spatial: 7 })
  expect([badArg.ok, badArg.code], 'set_layer 꼴 밖 spatial 은 1002').toEqual([false, 1002])

  /** 카메라를 켜고 봇이 되돌린 영상의 첫 디코딩까지 — 시각(카메라 켠 때 기준 ms)과 원인 가르기 재료(보낸 키프레임 · 받은 PLI · 첫 되돌림 프레임의 원본) */
  const startCamera = async (simulcast: boolean): Promise<{ id: string; track: string; first: Record<string, unknown> }> => {
    await me.call('takeFrames')
    const camAt = await me.call<number>('now')
    const cam = await me.call<{ id: string; simulcast: boolean }>('enableCamera', { simulcast })
    expect(cam.simulcast, `시뮬캐스트 ${simulcast}`).toBe(simulcast)
    const pubAt = await me.call<number>('now')
    const plis: { at: number; rid: string; pli: number }[] = []
    let botVideo: string | null = null
    let decodedAt: number | null = null
    // 디코딩은 차분으로 — 다시 쓰는 수신 줄은 앞 트랙의 누적 framesDecoded 를 들고 있어 절대값 > 0 은 프레임 하나 없이도 참이다(가이드 §4-2 · 봇 트랙이 첫 RTP 전에 오면 드러난다 · context 202612/20261207a)
    let decodedBase: number | null = null
    for (const until = Date.now() + 30_000; Date.now() < until && decodedAt === null;) {
      const now = await me.call<number>('now')
      for (const e of await me.call<Enc[]>('encodings')) if (e.id === cam.id) plis.push({ at: now - camAt, rid: e.rid ?? '-', pli: e.pliCount ?? 0 })
      botVideo ??= (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === bot && !seen.has(t.id))?.id ?? null
      if (botVideo) {
        const n = (await me.call<TrackStat[]>('trackStats')).find((t) => t.id === botVideo)?.framesDecoded ?? 0
        if (decodedBase === null) decodedBase = n
        else if (n > decodedBase) decodedAt = now
      }
      await wait(50)
    }
    expect(botVideo, '봇이 되돌린 카메라 트랙이 온다').not.toBeNull()
    expect(decodedAt, '되돌아온 영상이 30초 안에 디코딩된다(검은 화면 0)').not.toBeNull()
    seen.add(botVideo!)
    const trackAt = (await me.call<{ at: number; detail: { id: string } }[]>('events', 'track')).find((e) => e.detail.id === botVideo)?.at ?? NaN
    const fs = await me.call<Frame[]>('takeFrames')
    const txV = fs.filter((f) => f.dir === 'tx' && f.kind === 'video')
    const rxV = fs.filter((f) => f.dir === 'rx' && f.kind === 'video')
    const lastPli = new Map<string, number>()
    const pliSeen: string[] = []
    for (const x of plis) { if (x.pli > (lastPli.get(x.rid) ?? 0)) pliSeen.push(`${x.rid}@${Math.round(x.at)}`); lastPli.set(x.rid, x.pli) }
    const src = rxV[0] ? txV.find((t) => t.h === rxV[0]!.h) : undefined
    const first = {
      시뮬캐스트: simulcast, 발행: Math.round(pubAt - camAt), 첫송신: txV[0] ? Math.round(txV[0].at - camAt) : '계측 밖(시뮬캐스트 송신은 크로뮴이 변환에 안 넘긴다)',
      송신키프레임: txV.filter((f) => f.key).map((f) => Math.round(f.at - camAt)), PLI받음: pliSeen,
      봇트랙: Math.round(trackAt - camAt), 첫되돌림: Math.round((rxV[0]?.at ?? NaN) - camAt), 첫되돌림키: rxV[0]?.key ?? null,
      첫되돌림원본: src ? `${src.key ? 'key' : 'delta'}@${Math.round(src.at - camAt)}` : '—', 첫디코딩: Math.round((decodedAt ?? NaN) - camAt),
    }
    process.stdout.write(`\n  [bot_echo] 첫 프레임(카메라 켠 때 기준 ms) ${JSON.stringify(first)}\n`)
    return { id: cam.id, track: botVideo!, first }
  }
  const seen = new Set<string>()

  // ② 홑 층 카메라 — 첫 되돌림 프레임까지 · 지연 · 받은 바이트 그대로(다시 인코딩 0). ★시뮬캐스트 송신 프레임은 크로뮴이 변환에 넘기지 않으므로 지문 맞대기는 홑 층에서 한다
  const a = await startCamera(false)
  await me.call('takeFrames')
  const winAt = await me.call<number>('now')
  await wait(5_000)
  const fs = await me.call<Frame[]>('takeFrames')
  const txAt = new Map(fs.filter((f) => f.dir === 'tx' && f.kind === 'video').map((f) => [f.h, f.at]))
  // 창 첫 100ms 에 돌아온 것은 창 앞에 보낸 프레임일 수 있어 뺀다(지연 최대 수십 ms)
  const rx = fs.filter((f) => f.dir === 'rx' && f.kind === 'video' && f.at >= winAt + 100)
  const lats = rx.flatMap((r) => (txAt.has(r.h) ? [r.at - txAt.get(r.h)!] : []))
  const lat = { 받음: rx.length, 맞댐: lats.length, p50: Math.round(pct(lats, 0.5) * 10) / 10, p95: Math.round(pct(lats, 0.95) * 10) / 10, max: Math.round(Math.max(...lats) * 10) / 10 }
  process.stdout.write(`\n  [bot_echo] 영상 지연(보낸 프레임 → 돌아온 같은 바이트 프레임 · ms) ${JSON.stringify(lat)}\n`)
  expect(rx.length, '5초 동안 돌아온 프레임').toBeGreaterThan(50)
  expect(lats.length, '돌아온 프레임이 모두 보낸 프레임 바이트와 같다(다시 인코딩 0)').toBe(rx.length)
  await me.call('stopLocal', a.id)

  // ③ 시뮬캐스트 카메라 — 봇 명령 set_layer{0} → 돌아온 영상이 l 폭 · set_layer{2} → h 폭(층은 키프레임에서 바뀐다)
  const b = await startCamera(true)
  const encs = (await me.call<Enc[]>('encodings')).filter((e) => e.id === b.id)
  const widthOf = (rid: string): number | null => encs.find((e) => e.rid === rid)?.frameWidth ?? null
  const width = async (): Promise<number> => ((await me.call<TrackStat[]>('trackStats')).find((t) => t.id === b.track) as { frameWidth?: number } | undefined)?.frameWidth ?? 0
  const startW = await width()
  const layers: Record<string, unknown>[] = []
  for (const [spatial, rid] of [[0, 'l'], [2, 'h'], [0, 'l'], [2, 'h']] as const) {
    const at = Date.now()
    const r = await me.call<Cmd>('botCommand', room, 'set_layer', { spatial })
    expect(r, `set_layer ${spatial} 성공 · result 없음`).toEqual({ ok: true })
    const want = widthOf(rid)
    expect(want, `${rid} 층 송신 폭을 못 읽었다 · 판정 불가`).toBeTruthy()
    await expect.poll(width, { timeout: 30_000, intervals: [100], message: `set_layer ${spatial} 뒤 돌아온 폭이 ${rid}(${want})` }).toBe(want)
    layers.push({ spatial, 층: rid, 폭: want, 바뀜ms: Date.now() - at })
    await wait(1_500)
  }
  process.stdout.write(`\n  [bot_echo] 층(처음 받은 폭 ${startW} · h ${widthOf('h')} · l ${widthOf('l')}) ${JSON.stringify(layers)}\n`)
  test.info().annotations.push({ type: 'measure', description: `첫 프레임 ${JSON.stringify([a.first, b.first])} · 지연 ${JSON.stringify(lat)} · 층 ${JSON.stringify(layers)}` })

  // ⑤ 둘째 사람 — 사람 정원 1(ROOM_FULL · details.capacity 1)
  const other = await S.open(await browser.newContext(), { userId: S.user('U02') })
  const second = await other.call<{ ok: boolean; code: number | null; details: { capacity?: number } | null }>('tryJoin', room, 'talk')
  expect([second.ok, second.code, second.details?.capacity], '둘째 사람은 4001 · capacity 1').toEqual([false, 4001, 1])

  // ⑥ 사람이 나가면 방이 닫힌다(봇이 남아 있어도) — 다음 쓸기 안에
  await me.call('leave', room)
  const gone = Date.now()
  await expect.poll(async () => (await getRoom(room)).body.code ?? 0, { timeout: 15_000, intervals: [250], message: '사람이 나간 봇 방이 닫힌다(3001)' }).toBe(3001)
  process.stdout.write(`\n  [bot_echo] 사람 나감 → 방 닫힘 ${Date.now() - gone}ms\n`)
})
