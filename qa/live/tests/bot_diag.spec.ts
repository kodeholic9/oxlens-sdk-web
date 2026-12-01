// author: kodeholic (powered by Claude)
// spec: v1.14 · 정:IMPL-OPS-BOT-UNIT 진단 · 연:RULE-ROOM-BOT-PROBE · SDK:IMPL-DIAG-PROBE · SDK:RULE-FLR-MIC-POWER · 운영:RULE-READ-BOT-DIAG · model: claude-opus-5-5
// 에코 방 진단 — 봇이 그 방 사람의 probe 를 불러 방 하나 = 파일 하나로 쌓는다(202612/20261201b). 3층의 몫: ★실 브라우저가 낸 probe 새 칸이 봇의 파일에 그대로 실리는가.
//   폰 꼴(384×693 · 터치 · DPR 2.8 · Android 자동 재생 정책 document-user-activation-required)에서 —
//   ①받는 영상: 봇이 되돌린 영상 요소를 화면 밖으로 밀면 adaptiveStream 이 멈춤을 낸다 → 파일에 「멈춘 주체 adaptive · 까닭 hidden · 붙은 요소 1 · 보임 false」가 남고 같은 줄의 봇 칸은 「보내는 중」(되돌린 프레임이 는다)
//   ②받는 음성: SDK 재생 요소를 멈추는 결함을 넣고 말하면 → 파일에 「받음(패킷 · 디코딩 소리 크기) · 재생 요소 paused · current_time 안 나아감」
//   ③마이크 전원: keepWarm 으로 쉬게(cold) 한 뒤 누르면 → 파일에 SDK.cold(keep_warm) · SDK.warm(press) · 다시 잡은 ms · 잡힌 장치
//   ④방 한 판: 여는 줄 · 사건 줄 · 닫는 줄(사람이 나가면 room_closed) · 무거운 칸은 사건 · 5초 장만
//   ⑤진단 보강(SDK:RULE-DIAG-FRAMES): 말 단위(보낸 말 · 받은 말 · 되울림 맞대기) · 프레임 단위 칸 · 그려진 프레임 · 후보 쌍 · 하드웨어는 한 번 · 동작 이력은 seq 겹침 없이
// ★판정은 파일(운영 GET /admin/rooms/{room}/bot-diag)에서 한다 — 브라우저 probe 를 바로 읽지 않는다(봇 → 게이트웨이 → 클라 → 파일 전 길).
import { test } from '@playwright/test'
import { Participant, Scope, createBotRoom, expect } from '../fixtures/scope.js'
import { ROOT } from '../fixtures/env.js'
import { CHROMIUM_MEDIA } from '../playwright.config.js'

const S = new Scope('bot_diag')
const PHONE_ARGS = [...CHROMIUM_MEDIA.filter((a) => !a.startsWith('--autoplay-policy')), '--autoplay-policy=document-user-activation-required']
test.use({ viewport: { width: 384, height: 693 }, deviceScaleFactor: 2.8, hasTouch: true, isMobile: true, launchOptions: { args: PHONE_ARGS } })
test.afterEach(async () => { await S.teardown() })

type J = Record<string, unknown>
interface Line { line: string; why?: string; ts: number; heavy?: boolean; events?: J[]; bot?: J; probes?: J[]; asked_at?: number }
interface Who { userId: string; participantType: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const botOf = async (p: Participant, room: string): Promise<string | null> => (await p.call<Who[]>('participants', room)).find((x) => x.participantType === 'bot')?.userId ?? null
const phase = (p: Participant, room: string): Promise<string> => p.call<{ phase: string }>('ptt', room).then((s) => s.phase)

async function readDiag(room: string): Promise<Line[]> {
  const res = await fetch(`${ROOT}/admin/rooms/${encodeURIComponent(room)}/bot-diag`)
  expect(res.status, 'OP-PATH-ADMIN-ROOMS-ROOM-ID-BOT-DIAG').toBe(200)
  const v = await res.json() as { files: { node: string; lines: string[] }[] }
  return v.files.flatMap((f) => f.lines.map((l) => JSON.parse(l) as Line)).sort((a, b) => a.ts - b.ts)
}

/** 그 줄에서 그 사람의 result 하나 */
const resultOf = (l: Line, user: string): J | null => {
  const p = (l.probes ?? []).find((x) => x['user_id'] === user) as { sessions?: { result?: J }[] } | undefined
  return p?.sessions?.find((s) => s.result)?.result ?? null
}
const subOf = (r: J | null, pred: (t: J) => boolean): J | null => ((r?.['sub_tracks'] as J[] | undefined) ?? []).find(pred) ?? null
const pubAudio = (r: J | null): J | null => ((r?.['pub_tracks'] as J[] | undefined) ?? []).find((t) => t['kind'] === 'audio' && t['duplex'] === 'half') ?? null
const transitionsOf = (lines: Line[], user: string): J[] => lines.flatMap((l) => (resultOf(l, user)?.['transitions'] as J[] | undefined) ?? [])

async function talk(me: Participant, room: string, bot: string, ms: number): Promise<void> {
  await me.call('press', room)
  await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('has_permission')
  await wait(ms)
  await me.call('release', room)
  await expect.poll(() => phase(me, room), { timeout: 5_000 }).toBe('no_permission')
  await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 10_000, intervals: [50] }).toBe(bot)
  await expect.poll(() => me.call<string | null>('speaker', room), { timeout: 15_000, intervals: [50] }).toBeNull()
}

test('BOT-DIAG-01 에코 방 진단 파일 — 폰 꼴에서 영상 멈춤의 주체 · 까닭 · 재생 요소 고장 · 마이크 전원 바뀜이 봇의 파일에 남는다', { annotation: { type: 'spec', description: 'SD-FIELD-TRANSITIONS · SD-FIELD-SUB-TRACKS · SD-FIELD-PUB-TRACKS · SD-FIELD-NETWORK-PATHS · SD-FIELD-TALKS · SD-FIELD-HARDWARE · SD-FIELD-ACTIONS · S-sym-IMPL-OPS-BOT-UNIT-16 · S-sym-IMPL-OPS-BOT-UNIT-17 · S-sym-IMPL-OPS-BOT-UNIT-21 · O-sym-RULE-READ-BOT-DIAG-1 · C-sym-R-ROOM-BOT-PROBE-SYMPTOMS-2' } }, async ({ browser }) => {
  test.setTimeout(180_000)
  const ctx = await browser.newContext()
  const me = await S.open(ctx, { userId: S.user('U01') })
  const made = await createBotRoom(me.userId)
  expect(made.status, `봇 방 생성 ${JSON.stringify(made.body)}`).toBe(201)
  const room = made.body.room_id!
  await me.call('join', room, 'talk')
  await expect.poll(() => botOf(me, room), { timeout: 15_000 }).not.toBeNull()
  const bot = (await botOf(me, room))!
  await me.call('pttEnable', room)
  const marks: Record<string, number> = {}
  const mark = async (k: string): Promise<void> => { marks[k] = await me.call<number>('now') }

  // ① 말 한 번 — 되울림 시작 · 끝 · 끝난 뒤 1초
  await talk(me, room, bot, 1_500)
  await wait(1_500)

  // ② 카메라 — 봇이 되돌린 영상이 붙고(qa 가 요소에 attach) 디코딩된다 · 그 요소를 화면 밖으로 민다 → adaptiveStream 멈춤
  await me.call('enableCamera', { simulcast: false })
  let botVideo: string | null = null
  await expect.poll(async () => {
    botVideo = (await me.call<{ id: string; kind: string; userId: string | null }[]>('remoteTracks')).find((t) => t.kind === 'video' && t.userId === bot)?.id ?? null
    return botVideo
  }, { timeout: 20_000, message: '봇이 되돌린 영상 트랙' }).not.toBeNull()
  await wait(2_500)
  await mark('offscreen')
  expect(await me.call<boolean>('tileOffscreen', botVideo, true), '되돌림 요소를 화면 밖으로').toBe(true)
  await wait(3_500)
  await mark('onscreen')
  await me.call('tileOffscreen', botVideo, false)
  await wait(2_500)

  // ③ 재생 요소 고장 — SDK 가 무전 슬롯을 재생하는 audio 요소를 멈추고 말한다(받고 디코딩하지만 재생 단계가 멎은 꼴)
  const slot = (await me.call<{ id: string; kind: string }[]>('remoteTracks')).find((t) => t.kind === 'audio' && t.id.startsWith('ptt-'))?.id
  expect(slot, '무전 슬롯 오디오').toBeTruthy()
  await mark('fault')
  expect(await me.call<boolean>('playbackFault', slot, 'pause'), 'SDK 재생 요소를 멈춘다').toBe(true)
  await talk(me, room, bot, 2_000)
  await me.call('playbackFault', slot, 'clear')
  await mark('clear')
  await wait(1_500)

  // ④ 마이크 전원 — keepWarm(1ms)으로 곧바로 쉬게 하고(cold) 누른다 → 다시 잡기
  await me.call('keepWarm', room, 1)
  await expect.poll(() => me.call<{ mic: string }>('ptt', room).then((s) => s.mic), { timeout: 5_000 }).toBe('cold')
  await wait(1_200)
  await mark('warm')
  await talk(me, room, bot, 1_000)
  await wait(1_500)

  // ⑤ 사람이 나간다 → 방 닫힘 → 닫는 줄
  await me.call('teardown')
  let lines: Line[] = []
  await expect.poll(async () => { lines = await readDiag(room); return lines.at(-1)?.line }, { timeout: 20_000, message: '닫는 줄' }).toBe('close')

  const user = me.userId
  const probes = lines.filter((l) => l.line === 'probe')
  const events = lines.flatMap((l) => (l.events ?? []).map((e) => String(e['what'])))
  const report = (k: string, v: unknown): void => { process.stdout.write(`  [bot_diag] ${k} ${typeof v === 'string' ? v : JSON.stringify(v)}\n`) }
  report('줄', `${lines.length} · 묻는 줄 ${probes.length} · 사건 ${[...new Set(events)].join(' ')}`)
  expect(lines[0]?.line, '여는 줄').toBe('open')
  expect(lines.at(-1)?.line, '닫는 줄').toBe('close')
  expect(['room_closed', 'gone'], `닫는 줄의 까닭 — 닫힘 통지 또는 버스 방 토큰이 사라짐(${lines.at(-1)?.why})`).toContain(lines.at(-1)?.why)
  for (const w of ['bot_joined', 'person_joined', 'floor_taken', 'floor_released', 'echo_start', 'echo_end', 'video_published', 'person_left']) expect(events, `사건 ${w}`).toContain(w)
  expect(probes.some((l) => l.why === 'after_end'), '되울림 끝난 뒤 1초 장').toBe(true)
  const answered = probes.filter((l) => resultOf(l, user))
  expect(answered.length, '사람(실 브라우저)의 답이 파일에 실린다').toBeGreaterThan(5)
  expect(answered.every((l) => ('env' in resultOf(l, user)!) === Boolean(l.heavy)), '무거운 칸(env)은 사건 · 5초 장에만').toBe(true)
  const st0 = resultOf(answered[0]!, user)!['state'] as J
  expect((st0['page'] as J | undefined)?.['visibility'], '문서 보임').toBe('visible')
  expect(typeof (st0['audio'] as J | undefined)?.['playback_allowed'], '재생 허락 칸').toBe('boolean')

  // ① 영상 멈춤 — 화면 밖으로 민 뒤의 장: 받는 영상 = adaptive · hidden · 붙은 요소 1 · 보임 false · paused / 같은 줄 봇 = 보내는 중
  const off = answered.filter((l) => (l.asked_at ?? 0) > marks['offscreen']! + 600 && (l.asked_at ?? 0) < marks['onscreen']!)
  const pausedLine = off.find((l) => { const v = subOf(resultOf(l, user), (t) => t['track_id'] === botVideo); return (v?.['ask'] as J | undefined)?.['why'] === 'hidden' })
  expect(pausedLine, `화면 밖 동안의 장에 adaptive 멈춤 — 장 ${off.length}`).toBeTruthy()
  const v = subOf(resultOf(pausedLine!, user), (t) => t['track_id'] === botVideo)!
  const view = v['view'] as { elements: number; items: J[] }
  report('① 영상 멈춤 줄', { ask: v['ask'], paused: v['paused'], view, bot_video: (pausedLine!.bot?.['video'] as J[] | undefined) })
  expect([(v['ask'] as J)['by'], (v['ask'] as J)['why'], v['paused'], view.elements, view.items[0]?.['visible']], '주체 · 까닭 · 멈춤 · 붙은 요소 · 보임').toEqual(['adaptive', 'hidden', true, 1, false])
  const outs = (l: Line): number => ((l.bot?.['video'] as J[] | undefined) ?? []).reduce((a, x) => a + Number(x['frames_out'] ?? 0), 0)
  const before = probes.filter((l) => l.ts < pausedLine!.ts).at(-1)
  expect(before && outs(pausedLine!) > outs(before), `같은 때 봇은 보내는 중(되돌린 프레임 ${before ? outs(before) : '-'} → ${outs(pausedLine!)})`).toBe(true)
  expect(transitionsOf(lines, user).some((t) => t['label'] === 'SDK.adaptive' && t['cause'] === 'hidden' && t['to'] === 'hidden'), '전이 기록 SDK.adaptive hidden').toBe(true)

  // ② 재생 요소 고장 — 받음 · 디코딩 소리 크기 · 재생 요소 paused · current_time 안 나아감
  const faulty = answered.filter((l) => (l.asked_at ?? 0) > marks['fault']! + 300 && (l.asked_at ?? 0) < marks['clear']!)
  const slotRows = faulty.map((l) => subOf(resultOf(l, user), (t) => t['track_id'] === slot)).filter((x): x is J => x !== null)
  report('② 재생 고장 동안', slotRows.map((r) => ({ pk: r['packetsReceived'], lvl: r['audioLevel'], e: r['totalAudioEnergy'], playout: r['playout'] })))
  const stuck = slotRows.filter((r) => (r['playout'] as J | undefined)?.['paused'] === true && (r['playout'] as J | undefined)?.['advancing'] === false)
  expect(stuck.length, '재생 요소 paused · 안 나아감이 남는다').toBeGreaterThan(0)
  const pk = slotRows.map((r) => Number(r['packetsReceived'] ?? 0))
  expect(pk.length > 1 && pk.at(-1)! > pk[0]!, `그 동안 받기는 는다(${pk.join('→')})`).toBe(true)
  expect(slotRows.some((r) => typeof r['totalAudioEnergy'] === 'number' && typeof r['silentConcealedSamples'] === 'number'), '디코딩 소리 크기 · 조용한 메움 칸').toBe(true)
  const es = slotRows.map((r) => Number(r['totalAudioEnergy'] ?? 0))
  expect(es.at(-1), `재생 요소가 멈춘 동안 소리 에너지는 늘지 않는다(${es.join('→')}) — 받음과 들림이 갈린다`).toBe(es[0])
  expect(transitionsOf(lines, user).some((t) => t['label'] === 'SDK.playout' && t['to'] === 'paused' && Number(t['ts']) >= marks['fault']!), '재생 요소 멈춘 순간 — 전이 기록 SDK.playout paused').toBe(true)
  expect(answered.some((l) => (pubAudio(resultOf(l, user))?.['media_source'] as J | undefined)?.['totalAudioEnergy'] !== undefined), '보내는 소리 크기(media_source)').toBe(true)

  // ③ 마이크 전원 — cold(keep_warm) → warm(press) · 걸린 ms · 잡힌 장치
  const tr = transitionsOf(lines, user)
  const cold = tr.find((t) => t['label'] === 'SDK.cold')
  const warm = tr.find((t) => t['label'] === 'SDK.warm' && Number(t['ts']) > marks['warm']! - 200)
  report('③ 마이크 전원', { cold, warm })
  expect([cold?.['from'], cold?.['to'], cold?.['cause']], 'SDK.cold').toEqual(['hot_standby', 'cold', 'keep_warm'])
  expect([warm?.['from'], warm?.['cause']], 'SDK.warm').toEqual(['cold', 'press'])
  const coldRow = answered.map((l) => pubAudio(resultOf(l, user))).find((r) => r?.['mic'] === 'cold')
  expect([coldRow?.['capture'], coldRow?.['gate']], '쉬는 동안 줄 — 캡처 cold · 게이트 닫힘').toEqual(['cold', 'closed'])
  const warmed = answered.map((l) => pubAudio(resultOf(l, user))).filter((r) => r?.['warm']).at(-1)
  const w = warmed?.['warm'] as J | undefined
  report('③ 다시 잡기', w)
  expect(typeof w?.['ms'] === 'number' && typeof w?.['device_label'] === 'string', '다시 잡은 ms · 그때 잡힌 장치 라벨').toBe(true)
  const seqs = tr.map((t) => Number(t['seq']))
  expect(seqs.every((s, i) => i === 0 || s > seqs[i - 1]!), '전이 seq 는 오른다').toBe(true)

  // ⑤ 진단 보강 — SDK 가 잰 프레임 단위 · 말 단위가 파일에 실린다
  const results = answered.map((l) => resultOf(l, user)!)
  const talks = results.flatMap((r) => (r['talks'] as J[] | undefined) ?? [])
  const lb = talks.filter((t) => t['dir'] === 'rx' && t['loopback']).map((t) => t['loopback'] as J)
  report('⑤ 말 단위', talks.map((t) => ({ dir: t['dir'], n: (t['frames'] as J)['n'], ms: (t['frames'] as J)['ms'], loopback: t['loopback'] ?? null })))
  expect(talks.filter((t) => t['dir'] === 'tx').length, 'SD-FIELD-TALKS 보낸 말 셋').toBe(3)
  expect(lb.length, 'SD-FIELD-TALKS 받은 말의 되울림 맞대기(내용 지문)').toBeGreaterThan(0)
  expect(lb.every((x) => typeof x['start_loss_ms'] === 'number' && typeof x['end_loss_ms'] === 'number' && Number(x['got_frames']) > 0), '앞 · 끝 손실 ms · 돌아온 프레임').toBe(true)
  const slotF = results.map((r) => subOf(r, (t) => t['track_id'] === slot)?.['frames'] as J | undefined).filter((x) => x && Number(x['n']) > 0)
  const txF = results.map((r) => pubAudio(r)?.['frames'] as J | undefined).filter((x) => x && Number(x['n']) > 0)
  report('⑤ 프레임 단위', { rx: slotF[0], tx: txF[0] })
  expect([slotF.length > 0, txF.length > 0], '받는 · 보내는 음성 frames 칸(지난 probe 뒤)').toEqual([true, true])
  const paints = results.flatMap((r) => ((subOf(r, (t) => t['track_id'] === botVideo)?.['view'] as { items?: J[] } | undefined)?.items ?? []).map((i) => i['render'] as J | undefined)).filter((x) => x && Number(x['n']) > 1)
  report('⑤ 그려진 프레임', paints.at(-1))
  expect(paints.length, '되돌린 영상 요소의 requestVideoFrameCallback 칸').toBeGreaterThan(0)
  const paths = results.flatMap((r) => ((r['network'] as J | undefined)?.['paths'] as J[] | undefined) ?? [])
  expect(paths.length > 0 && paths.every((p) => !('address' in ((p['local'] as J | undefined) ?? {}))), 'SD-FIELD-NETWORK-PATHS 후보 쌍 · 내 쪽 주소 0').toBe(true)
  const hw = results.filter((r) => r['hardware'])
  report('⑤ 하드웨어', hw[0]?.['hardware'])
  expect([hw.length, typeof (hw[0]?.['hardware'] as J | undefined)?.['cores']], 'SD-FIELD-HARDWARE · S-sym-IMPL-OPS-BOT-UNIT-21 — 세션에서 한 번만 적힌다').toEqual([1, 'number'])
  const acts = results.flatMap((r) => (r['actions'] as J[] | undefined) ?? [])
  const aseq = acts.map((a) => Number(a['seq']))
  report('⑤ 동작 이력', acts.map((a) => `${a['seq']} ${a['method']} ${a['result'] ?? '-'}`).join(' · '))
  expect(aseq.every((q, i) => i === 0 || q > aseq[i - 1]!), 'S-sym-IMPL-OPS-BOT-UNIT-21 — 파일 안에서 seq 겹침 0 · 오름').toBe(true)
  for (const m of ['client.join', 'ptt.enable', 'ptt.press', 'ptt.release', 'ptt.keepWarm']) expect(acts.map((a) => a['method']), `SD-FIELD-ACTIONS ${m}`).toContain(m)
  await ctx.close()
})
