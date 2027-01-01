// author: kodeholic (powered by Claude)
// SDK:RULE-FLR-ROOM-SWITCH · SDK:IMPL-FLR-BUTTON · SDK:IMPL-AFF-SPEAKING-ROOM · 연:RULE-FLR-PROC-PRESS — 진행 중인 발언은 사용자에 하나다: 한 방의 발언이 진행 중이면 다른 방으로 바꾸지 못하고 까닭을 안다 1층(context 202701/20270101c).
// 브라우저 없이 — 요청에 실제 서버처럼 답하는 세계(test/_world) 위에 발언권 DC 의 서버 몫을 얹는다. Android `PressTest` 와 같은 판정이다 — 어느 방이 진행 중인지는 시험이 따로 센다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tick, when } from './_ws.js'
import { SA, SB, linkOf } from './_rig.js'
import { World, watch } from './_world.js'
import * as C from '../src/internal/wire/floor_codec.js'
import * as Mbcp from '../src/internal/flr/mbcp.js'
import { Op, type ServerConfig } from '../src/internal/wire/ws.js'
import type { OxLensError, Room } from '../src/index.js'

/** 앞 누름을 머물게 하는 걸음 — 머물지 않음 · 마이크 다시 잡기 · 발언 방 고르기 · 반이중 발행 · 처음 세우는 연결 */
type Stay = 'none' | 'regrab' | 'select' | 'register' | 'transport'
const STAYS: readonly Stay[] = ['none', 'regrab', 'select', 'register', 'transport']
const IDS = ['r1', 'r2', 'r3', 'r4']
const BUSY = 'STATE_SPEAKING_ROOM_BUSY'

interface Case { readonly at: Stay; readonly far: readonly string[]; readonly pub: string | null; readonly half: boolean; readonly toggle?: boolean; readonly busy?: string; readonly play: readonly string[] }

/** 장치가 마이크를 늦게 내준다 — 부르면 그 뒤로 낸 것을 모두 내준다 */
function slowMic(): () => void {
  const md = navigator.mediaDevices
  const real = md.getUserMedia
  const gates: (() => void)[] = []
  let open = false
  md.getUserMedia = async (c) => {
    if (c?.audio && !open) await new Promise<void>((r) => gates.push(r))
    return real(c)
  }
  return () => { open = true; for (const g of gates.splice(0)) g(); md.getUserMedia = real }
}

/** 차례 하나를 끝까지 — 어긋난 것을 돌려준다 */
async function run(c: Case): Promise<string[]> {
  const bad = new Set<string>()
  const w = await World.up({ pttTailMs: 5 } as never)
  const on = (id: string): ServerConfig => c.far.includes(id) ? SB : SA
  const rooms: Record<string, Room> = { r1: c.far.includes('r1') ? await w.enter('r1', SA) : w.room }
  for (const id of IDS.slice(1)) rooms[id] = await w.enter(id, on(id))
  if (c.toggle) for (const r of Object.values(rooms)) r.ptt.input = 'toggle'
  if (c.half) await w.ok(rooms['r1']!.ptt.enable())
  await w.ok(w.c.setSpeakingRoom(c.pub))
  const base = w.ws.requests(Op.AFFILIATION).length
  const selects = (): number => w.ws.requests(Op.AFFILIATION).slice(base).filter((f) => (f.body as { pub_select?: string }).pub_select !== undefined).length
  const st = (id: string): Room['ptt']['state'] => rooms[id]!.ptt.state
  const idle = (id: string): boolean => !st(id).arming && (st(id).phase === 'off' || st(id).phase === 'no_permission')

  // 서버의 답 — 발언 방의 요청이면 허가 · 아니면 거절(101) · 놓으면 거둔다
  const links = [...new Set(IDS.map(on))]
  /** 진행 중인 방 · 앱이 옮기는 중인 갈 방 · 빼는 답을 기다리는 중 */
  let cur: string | null = null
  for (const sc of links) {
    const link = linkOf(w.r, sc)
    const down = (m: C.Message): void => { setTimeout(() => link.fact({ t: 'dcData', data: Mbcp.wrap(C.encode(m)) }), 0) }
    Object.assign(link.peer as object, { sendDc: (b: Uint8Array) => {
      const m = C.decode(Mbcp.unwrap(b)!)!
      const room = C.readRequest(m).value.room as string
      if (m.type === C.Type.REQUEST && w.speaking === room && room === c.busy) { down(C.buildQueueInfo({ info: { position: 2, priority: 0 }, room })); if (cur === room) cur = null }
      else if (m.type === C.Type.REQUEST && w.speaking === room) down(C.buildGranted({ priority: 0, duration: 30, room }))
      else if (m.type === C.Type.REQUEST) { bad.add('발언 방이 아닌 방에서 청했다'); down(C.buildDeny({ cause: 101, room })) }
      else if (m.type === C.Type.RELEASE) down(C.buildIdle({ seq: 1, room }))
      return true
    } })
  }
  const stand = (): void => {
    for (const sc of links) {
      const link = linkOf(w.r, sc)
      Object.assign(link.peer as object, { dcOpen: true, ice: 'connected', sctpState: 'connected' })
      link.fact({ t: 'ice', state: 'connected' })
    }
  }
  if (c.at !== 'transport') stand()
  let free = (): void => undefined
  if (c.at === 'regrab') { free = slowMic(); await w.ok(w.c.media.enableCamera()) }
  if (c.at === 'select') w.held.add(Op.AFFILIATION)
  if (c.at === 'register') w.held.add(Op.PUBLISH_TRACKS)

  let going: { id: string; w: { readonly out: string | null } } | null = null
  let leaving = false
  let moves = 0
  const look = (): void => {
    if (going?.w.out) going = null
    if (leaving && (cur === null || idle(cur))) { leaving = false; cur = null }
    if (IDS.filter((id) => st(id).arming).length > 1) bad.add('두 방이 함께 준비한다')
    if ([...w.pubs.values()].filter((p) => p.duplex === 'half').length > 1) bad.add('반이중 발행이 둘이다')
    const by = cur ?? going?.id
    if (by) for (const id of IDS) if (id !== by && st(id).canRequest) bad.add('진행 중인데 다른 방을 누를 수 있다고 한다')
  }
  const holder = (id: string): string | null => { const by = cur ?? going?.id ?? null; return by === id ? null : by }
  const judge = (what: string, by: string | null, was: string, e: OxLensError | undefined): void => {
    if (by === null) { if (e?.name === BUSY) bad.add(`${what} — 진행 중인 것이 없는데 거절했다`); return }
    if (e?.name !== BUSY || e.details?.['room'] !== by) bad.add(`${what} — 진행 중인데 거절하지 않았다(${String(e?.name)})`)
    if (now(by) !== was) bad.add(`${what} — 진행 중이던 방이 바뀌었다`)
  }
  const now = (id: string | null): string => id === null ? '' : `${st(id).phase} ${String(st(id).arming)}`
  const refused = (id: string): OxLensError | undefined => st(id).lastEnd === 'arm_failed' ? st(id).lastError : undefined

  const step = async (s: string): Promise<void> => {
    const [v, ...ids] = s.split(' ') as [string, ...string[]]
    const id = ids[0]!
    const r = rooms[id]
    if (v === 'press') {
      const by = holder(id); const was = now(by)
      await r!.ptt.press()
      judge('누름', by, was, refused(id))
      if (by === null) { if (idle(id)) bad.add('누른 것을 앱이 모른다'); cur = id; moves++ }
    } else if (v === 'all') {
      // 한꺼번에 — 앞 누름이 한 걸음도 가기 전에 모두 부른다
      await Promise.all(ids.map((x) => rooms[x]!.ptt.press()))
      cur = id; moves++
      for (const x of ids.slice(1)) if (refused(x)?.name !== BUSY || refused(x)?.details?.['room'] !== id) bad.add('함께 누름 — 거절하지 않았다')
    } else if (v === 'set') {
      const to = id === '-' ? null : id
      const by = to === null ? null : holder(to); const was = now(by)
      let err: OxLensError | undefined
      const p = w.c.setSpeakingRoom(to)
      p.catch((e: unknown) => { err = e as OxLensError })
      const q = watch(p)
      await tick()
      // 빼는 답이 오기 전까지 말하던 방은 아직 말한다 — 준비 중이던 누름은 그 자리에서 끝난다
      if (to === null) { if (cur !== null && !idle(cur)) leaving = true; else cur = null } else {
        judge('setSpeakingRoom', by, was, err)
        if (by === null) { moves++; if (cur === null && q.out === null) going = { id: to, w: q } }
      }
    } else if (v === 'turn') {
      // 기다리던 차례가 왔다 — 눌린 채면 말한다 · 옮기는 중이면 받지 않는다
      const moving = going !== null || (cur !== null && cur !== id) || w.held.has(Op.AFFILIATION)
      linkOf(w.r, on(id)).fact({ t: 'dcData', data: Mbcp.wrap(C.encode(C.buildGranted({ priority: 0, duration: 30, room: id }))) })
      await tick()
      if (moving && st(id).phase !== 'queued') bad.add(`옮기는 중인데 옛 방에서 말이 시작됐다(${st(id).phase})`)
      if (st(id).phase === 'has_permission') cur = id
    } else if (v === 'waiting') {
      if (st(id).phase !== 'queued') bad.add(`판정 불가 — 줄 서지 않았다(${st(id).phase})`)
      for (const x of IDS) if (x !== id && !st(x).canRequest) bad.add('기다리는 중인데 다른 방을 누를 수 없다고 한다')
    } else if (v === 'moved') {
      if (!idle(id) || st(id).lastEnd !== 'moved') bad.add(`옛 방의 끝이 ${st(id).phase} ${String(st(id).lastEnd)}`)
    } else if (v === 'leave') {
      await w.ok(r!.leave())
      if (cur === id) cur = null
    } else {
      // let = 놓았고 말끝이 아직 나가는 중
      const q = r!.ptt.release()
      if (v === 'release') await q
      if (cur === id) cur = null
    }
    await w.serve(); look()
  }
  for (const s of c.play) await step(s)
  w.held.clear(); free()
  await w.serve()
  stand()
  const settled = (): boolean => IDS.every((id) => idle(id) || st(id).phase === 'has_permission')
  if (c.busy) { for (let i = 0; i < 3; i++) { await w.serve(); await when(settled, 150) } look(); await step(`moved ${c.busy}`) }
  for (let i = 0; i < 6 && (i < 1 || !settled()); i++) { await w.serve(); await when(settled, 150); look() }

  for (const id of IDS) {
    const end = `${st(id).phase} ${String(st(id).lastEnd)} ${String(st(id).lastError?.name)}`
    if (st(id).arming) bad.add(`준비가 끝나지 않는다(${String(st(id).armingStage)})`)
    else if (id === cur && st(id).phase !== 'has_permission') bad.add(`진행 중이던 방이 말하지 못한다(${end})`)
    else if (id !== cur && st(id).phase === 'has_permission') bad.add('다른 방이 말한다')
  }
  if (selects() > moves) bad.add('발언 방 고르기가 되풀이된다')
  // 놓으면 모든 방을 다시 누를 수 있고 말이 된다
  if (cur !== null) await step(`release ${cur}`)
  await when(() => IDS.every(idle), 150)
  const inside = IDS.filter((id) => rooms[id]!.state === 'joined' && id !== c.busy)
  for (const id of inside) if (!st(id).canRequest) bad.add('놓은 뒤 누를 수 없다')
  const next = inside.at(-1)!
  await step(`press ${next}`)
  await when(() => st(next).phase === 'has_permission', 300)
  if (st(next).phase !== 'has_permission') bad.add(`놓은 뒤 다시 눌러도 말하지 못한다(${String(st(next).lastEnd)} ${String(st(next).lastError?.name)})`)
  await w.c.close()
  return [...bad]
}

/** 두 방 — 누름 · 놓음 · 앱의 발언 방 바꾸기 */
export const TWO = [
  ['press r1', 'press r2'],
  ['press r1', 'press r2', 'release r1', 'press r2'],
  ['press r1', 'press r2', 'press r1'],
  ['press r1', 'press r2', 'release r2'],
  ['press r1', 'release r1', 'press r2'],
  ['press r1', 'release r1', 'press r2', 'press r1'],
  ['press r1', 'let r1', 'press r2'],
  ['press r1', 'let r1', 'press r1', 'press r2'],
  ['press r1', 'set r2'],
  ['press r1', 'set r1'],
  ['press r1', 'release r1', 'set r2'],
  ['press r1', 'set -', 'press r2'],
  ['set r2', 'press r1'],
  ['set r2', 'press r2'],
  ['set r2', 'set r1'],
  ['set r2', 'press r2', 'press r1'],
  ['press r1', 'leave r1', 'press r2'],
]

/** 셋 · 넷 — 잇달아 · 한꺼번에 */
export const MANY = [
  ['press r1', 'press r2', 'press r3'],
  ['press r1', 'press r2', 'press r3', 'press r4'],
  ['press r4', 'press r3', 'press r2', 'press r1', 'release r4', 'press r2'],
  ['press r1', 'release r1', 'press r2', 'press r3', 'press r4'],
  ['all r1 r2 r3 r4'],
  ['all r3 r1 r4'],
  ['all r2 r4 r1 r3', 'release r2', 'all r4 r1 r2'],
  ['set r4', 'press r1', 'press r2', 'press r4'],
  ['press r2', 'set r1', 'set r3', 'press r4'],
]

/** 걸음마다 시험 하나 — 파일 하나의 시한이 60초라 서버 짜임마다 파일을 나눈다 */
export function table(name: string, far: readonly string[], plays: readonly (readonly string[])[], toggle = false): void {
  for (const at of STAYS) test(`SDK:RULE-FLR-ROOM-SWITCH — ${name} · 앞 누름이 머문 걸음 ${at} — 한 방의 발언이 진행 중이면 다른 방은 그 자리에서 거절되고 진행 중이던 방은 그대로 말한다`, async () => {
    const bad = new Map<string, string[]>()
    // 카메라는 발언 방이 있어야 켠다 — 다시 잡기는 발언 방이 있을 때만 본다
    for (const [pub, half] of at === 'regrab' ? [['r1', true], ['r2', true]] as const : [[null, false], ['r1', true], ['r2', true]] as const) for (const play of plays) {
      for (const why of await run({ at, far, pub, half, play, toggle })) bad.set(why, [...(bad.get(why) ?? []), `발언 방 ${String(pub)} · 미리 발행 ${String(half)} · ${play.join(' → ')}`])
    }
    assert.equal([...bad].map(([why, xs]) => `${why} = ${xs.length} · 예 ${xs.slice(0, 2).join(' | ')}`).join('\n'), '')
  })
}

/** 차례를 기다리는 중에는 옮긴다 — 옛 방은 moved · 옮기는 사이(고르기의 답이 아직) 옛 방의 차례가 와도 거기서 말이 시작되지 않는다 */
export function waiting(): void {
  for (const far of [[], ['r2']]) for (const toggle of [false, true]) test(`SDK:RULE-FLR-ROOM-SWITCH — 차례를 기다리는 중에는 다른 방으로 옮긴다 · ${far.length ? '다른' : '같은'} 서버 · ${toggle ? '토글' : '누르고 말하기'}`, async () => {
    const bad: string[] = []
    for (const go of [['press r2'], ['set r2'], ['press r2', 'release r2']]) for (const late of [false, true]) {
      const play = ['press r1', 'waiting r1', ...go, ...(late ? ['turn r1'] : [])]
      const why = await run({ at: late ? 'select' : 'none', far, pub: 'r1', half: true, toggle, busy: 'r1', play })
      if (why.length) bad.push(`${play.join(' → ')} · ${why.join(' · ')}`)
    }
    assert.equal(bad.join('\n'), '')
  })
}
