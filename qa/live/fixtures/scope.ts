// author: kodeholic (powered by Claude)
// ★확인이 아니라 clear — 전제 검사는 남아 있다를 알려줄 뿐 해결하지 않는다.
// 시험마다 user_id 를 가르면 서버 Peer 재사용이 아예 안 일어난다(가장 확실한 대응).
import { BrowserContext, Page, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE, PAGE, roomFor, userFor } from './env.js'

export interface Participant {
  readonly page: Page
  readonly userId: string
  call<T>(fn: string, ...args: unknown[]): Promise<T>
}

export class Scope {
  private readonly parts: Participant[] = []

  constructor(readonly tag: string) {}

  room(role?: string): string { return roomFor(this.tag, role) }
  user(label: string): string { return userFor(this.tag, label) }

  /** ★참가자는 이 문으로만 연다 — 회수 목록에 들어가야 방이 비워진다. */
  async open(
    context: BrowserContext,
    opts: { userId: string; priority?: number; pcMode?: '1pc' | '2pc'; iceTcp?: boolean; dropUdpCandidate?: boolean; publishDefaults?: unknown; adaptiveStream?: boolean; base?: string; frameTap?: boolean | { rxShiftMs?: number; txJitter?: { p: number; min: number; max: number; small: number } }; pttTailMs?: number; sdkFrameTap?: boolean },
  ): Promise<Participant> {
    const page = await context.newPage()
    // ★누구의 콘솔인지 붙인다 — 두 페이지가 섞이면 증거가 증거 노릇을 못 한다.
    page.on('console', (m) => {
      if (m.type() === 'error') process.stdout.write(`  [console ${opts.userId}] ${m.text()}\n`)
    })
    page.on('pageerror', (e) => process.stdout.write(`  [pageerror] ${e.message}\n`))
    await page.goto(PAGE)
    await page.waitForFunction(() => (window as { qaReady?: boolean }).qaReady === true)

    const part: Participant = {
      page,
      userId: opts.userId,
      call: <T>(fn: string, ...args: unknown[]) => page.evaluate(
        ([name, a]) => (window as unknown as { qa: Record<string, (...x: unknown[]) => Promise<unknown>> })
          .qa[name as string]!(...(a as unknown[])),
        [fn, args] as const,
      ) as Promise<T>,
    }
    await part.call('connect', {
      base: opts.base ?? BASE,
      token: await userToken(opts.userId),
      ...(opts.pcMode ? { pcMode: opts.pcMode } : {}),
      ...(opts.iceTcp ? { iceTcp: true } : {}),
      ...(opts.dropUdpCandidate ? { dropUdpCandidate: true } : {}),
      ...(opts.publishDefaults ? { publishDefaults: opts.publishDefaults } : {}),
      ...(opts.adaptiveStream === false ? { adaptiveStream: false } : {}),
      ...(opts.frameTap ? { frameTap: opts.frameTap } : {}),
      ...(typeof opts.pttTailMs === 'number' ? { pttTailMs: opts.pttTailMs } : {}),
      ...(typeof opts.sdkFrameTap === 'boolean' ? { sdkFrameTap: opts.sdkFrameTap } : {}),
    })
    this.parts.push(part)
    return part
  }

  /** ★정리를 판정보다 먼저 한다 — expect 가 던지면 뒤가 안 돌아 빨강 하나가 스위트를 오염시킨다. */
  async teardown(): Promise<void> {
    for (const p of this.parts) {
      await p.call('teardown').catch(() => {})
      await p.page.close().catch(() => {})
    }
    this.parts.length = 0
  }
}

/** 그 방이 실제로 비었는지 서버에 물어본다 — 값이 0 과 못 물어본 것은 다르다. */
export async function roomHeadcount(roomId: string): Promise<number | null> {
  const res = await fetch(`${BASE}/rooms/${roomId}`, {
    headers: { Authorization: `Bearer ${await userToken('qa-admin')}` },
  })
  if (!res.ok) return null
  const body = await res.json() as { participants?: unknown[]; user_count?: number }
  return body.participants?.length ?? body.user_count ?? null
}

/** 연:RULE-TRN-HTTP-AUTH-TWO — 토큰 발급은 앱 백엔드 몫이다. 하니스가 그 자리를 맡는다. */
export async function userToken(userId: string, opts: { participantType?: number; hidden?: boolean } = {}): Promise<string> {
  const res = await fetch(`${BASE}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: 'ox_k_demo', api_secret: 'ox_s_demo',
      user_id: userId,
      participant_type: opts.participantType ?? 0,
      hidden: opts.hidden ?? false,
    }),
  })
  if (!res.ok) throw new Error(`token ${res.status}`)
  return (await res.json() as { token: string }).token
}

/** 연:ROOM.http.CREATE_ROOM — 방 생성은 HTTP 다. 앱 백엔드도 부르는 자리라 하니스가 낸다. */
export async function ensureRoom(roomId: string): Promise<void> {
  const res = await fetch(`${BASE}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await userToken('qa-admin')}` },
    body: JSON.stringify({ room_id: roomId, name: roomId }),
  })
  if (!res.ok && res.status !== 409) throw new Error(`POST /rooms ${roomId}: ${res.status}`)
}

/**
 * 봇 방(연:RULE-ROOM-BOT-ROOM) — `bot` 을 실어 방을 짓는다. ★방 id 는 서버가 짓는다(요청에 `room_id` 를 실으면 `1002`) — 그래서 이 방만은 고정 이름(가이드 §3-1)을 못 쓴다.
 * 정원 · 수명도 서버가 정한다(사람이 나가면 닫힌다 · 아무도 안 오면 60초) — 회수는 사람이 나가는 것이 한다. 방을 짓는 사람의 토큰으로 부른다(앱 백엔드 자리).
 */
export async function createBotRoom(userId: string, kind = 'echo'): Promise<{ status: number; body: { room_id?: string; bot?: string; code?: number } }> {
  const res = await fetch(`${BASE}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await userToken(userId)}` },
    body: JSON.stringify({ name: kind, bot: kind }),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) as { room_id?: string; bot?: string; code?: number } }
}

/** 방 상세 한 번 — 상태 번호와 몸통(없는 방이면 `3001`) */
export async function getRoom(roomId: string): Promise<{ status: number; body: { code?: number; bot?: string; participants?: { user_id: string; participant_type?: number }[] } }> {
  const res = await fetch(`${BASE}/rooms/${encodeURIComponent(roomId)}`, { headers: { Authorization: `Bearer ${await userToken('qa-admin')}` } })
  return { status: res.status, body: await res.json().catch(() => ({})) as { code?: number } }
}

/**
 * 채팅 공간 — 만들고 멤버를 넣는다. ★공간 관리 입구는 아직 정하지 않았다(연:CAND-CHAT-SPACE-ADMIN) —
 * 그때까지 서버 저장소의 `chat_seed`(게이트웨이와 같은 저장소 코드)로 준비한다. 저장소 자리는 개발 형상의 `[chat] db`.
 */
export function ensureSpace(spaceId: string, users: string[]): void {
  const sfu = process.env.OXE2E_SERVER_REPO ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../oxlens-sfu')
  const sys = fs.readFileSync(path.join(sfu, 'dev', 'system.node-a.toml'), 'utf8')
  const db = /\[chat\][^[]*?db\s*=\s*"([^"]+)"/.exec(sys)?.[1]
  if (!db) throw new Error('개발 형상에 [chat] db 가 없다 — 채팅 시험을 못 한다')
  const exe = path.join(sfu, 'target', 'debug', 'chat_seed')
  execFileSync(exe, [db, 'space', spaceId])
  if (users.length) execFileSync(exe, [db, 'join', spaceId, ...users])
}

export { expect }
