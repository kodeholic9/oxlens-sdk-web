// author: kodeholic (powered by Claude)
// spec: v1.2 @d626fda · SDK:IMPL-MOD-TABLE internal/probe · SDK:RULE-DIAG-FRAMES · SDK:IMPL-DIAG-PROBE · SDK:RULE-DIAG-STATS · SDK:RULE-DIAG-QUALITY · 연:AUX.op.TASK · model: claude-opus-5-5
import type { FrameRec } from '../platform/frametap.js'

type Row = Record<string, unknown> & { type: string; id: string }

function rows(r: RTCStatsReport): Row[] {
  const out: Row[] = []
  r.forEach((v) => out.push(v as Row))
  return out
}

const PICK_OUT = ['ssrc', 'kind', 'mid', 'rid', 'packetsSent', 'bytesSent', 'framesEncoded', 'framesSent', 'frameWidth', 'frameHeight', 'framesPerSecond', 'qualityLimitationReason', 'qualityLimitationDurations', 'qualityLimitationResolutionChanges', 'encoderImplementation', 'powerEfficientEncoder', 'qpSum', 'totalEncodeTime', 'keyFramesEncoded', 'hugeFramesSent', 'totalPacketSendDelay', 'retransmittedPacketsSent', 'retransmittedBytesSent', 'nackCount', 'pliCount', 'targetBitrate', 'active'] as const
const PICK_IN = ['ssrc', 'kind', 'mid', 'packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'framesDecoded', 'framesReceived', 'framesDropped', 'framesPerSecond', 'frameWidth', 'frameHeight', 'freezeCount', 'totalFreezesDuration', 'pauseCount', 'totalPausesDuration', 'qpSum', 'keyFramesDecoded', 'decoderImplementation', 'powerEfficientDecoder', 'totalInterFrameDelay', 'totalSquaredInterFrameDelay', 'totalDecodeTime', 'totalProcessingDelay', 'pliCount', 'nackCount', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferTargetDelay', 'jitterBufferMinimumDelay', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration', 'audioLevel', 'totalAudioEnergy', 'totalSamplesDuration', 'totalSamplesReceived', 'lastPacketReceivedTimestamp'] as const

function pick(r: Row, keys: readonly string[]): Record<string, unknown> {
  const o: Record<string, unknown> = {}
  for (const k of keys) if (r[k] !== undefined) o[k] = r[k]
  return o
}

const PICK_SOURCE = ['audioLevel', 'totalAudioEnergy', 'totalSamplesDuration'] as const
const PICK_REMOTE_IN = ['roundTripTime', 'totalRoundTripTime', 'roundTripTimeMeasurements', 'fractionLost', 'packetsLost', 'jitter'] as const
const PICK_PLAYOUT = ['totalPlayoutDelay', 'totalSamplesCount', 'synthesizedSamplesDuration', 'synthesizedSamplesEvents'] as const

/** 자기 쪽 값을 그대로 — 가공 · 평균 금지(SDK:RULE-DIAG-STATS) · 음성이면 그 줄의 media-source(보내는 소리 크기)를 `media_source` 로 곁들인다 */
export function outbound(reports: RTCStatsReport[]): Record<string, unknown>[] {
  return reports.flatMap((r) => {
    const all = rows(r)
    return all.filter((x) => x.type === 'outbound-rtp').map((x) => {
      const o = pick(x, PICK_OUT)
      const src = all.find((m) => m.type === 'media-source' && m.id === x['mediaSourceId'] && m['kind'] === 'audio')
      if (src) { const sp = pick(src, PICK_SOURCE); if (Object.keys(sp).length) o['media_source'] = sp }
      const ri = all.find((m) => m.type === 'remote-inbound-rtp' && m['localId'] === x.id)
      if (ri) { const rp = pick(ri, PICK_REMOTE_IN); if (Object.keys(rp).length) o['remote_inbound'] = rp }
      return o
    })
  })
}

/** 받는 줄 — 음성이면 그 줄의 media-playout(재생 지연 · 합성한 소리)을 `playout_stats` 로 곁들인다(playoutId 로 묶음) */
export function inbound(reports: RTCStatsReport[]): Record<string, unknown>[] {
  return reports.flatMap((r) => {
    const all = rows(r)
    return all.filter((x) => x.type === 'inbound-rtp').map((x) => {
      const o = pick(x, PICK_IN)
      const po = x['playoutId'] === undefined ? undefined : all.find((m) => m.type === 'media-playout' && m.id === x['playoutId'])
      if (po) { const pp = pick(po, PICK_PLAYOUT); if (Object.keys(pp).length) o['playout_stats'] = pp }
      return o
    })
  })
}

export interface NetSample {
  readonly rttMs: number | null
  readonly lost: number
  readonly received: number
  readonly outgoingBps: number | null
}

/** 선택된 후보 쌍 · 수신 손실 — RTT · 추정 대역 */
export function network(reports: RTCStatsReport[]): NetSample {
  let rtt: number | null = null
  let bps: number | null = null
  let lost = 0
  let received = 0
  for (const r of reports) {
    const all = rows(r)
    const tp = all.find((x) => x.type === 'transport')
    const selId = tp ? String(tp['selectedCandidatePairId'] ?? '') : ''
    const pair = all.find((x) => x.type === 'candidate-pair' && (x.id === selId || x['nominated'] === true) && x['state'] === 'succeeded')
    if (pair) {
      const t = pair['currentRoundTripTime']
      if (typeof t === 'number') rtt = Math.max(rtt ?? 0, t * 1000)
      const o = pair['availableOutgoingBitrate']
      if (typeof o === 'number') bps = o
    }
    for (const x of all) {
      if (x.type !== 'inbound-rtp') continue
      lost += typeof x['packetsLost'] === 'number' ? (x['packetsLost'] as number) : 0
      received += typeof x['packetsReceived'] === 'number' ? (x['packetsReceived'] as number) : 0
    }
  }
  return { rttMs: rtt, lost, received, outgoingBps: bps }
}

/** 서버마다 선택된 후보 쌍 — 내 쪽 · 서버 쪽 후보 종류 · 프로토콜 · RTT · 추정 대역(SDK:IMPL-DIAG-PROBE network.paths) · 모르는 칸은 뺀다 */
export function paths(reports: RTCStatsReport[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const r of reports) {
    const all = rows(r)
    const tp = all.find((x) => x.type === 'transport')
    const selId = tp ? String(tp['selectedCandidatePairId'] ?? '') : ''
    const pair = all.find((x) => x.type === 'candidate-pair' && (x.id === selId || x['nominated'] === true) && x['state'] === 'succeeded')
    if (!pair) continue
    const cand = (id: unknown): Record<string, unknown> | undefined => {
      const c = all.find((x) => x.id === id)
      return c ? pick(c, ['candidateType', 'protocol', 'relayProtocol', 'networkType', 'address', 'port']) : undefined
    }
    const o: Record<string, unknown> = pick(pair, ['currentRoundTripTime', 'availableOutgoingBitrate', 'availableIncomingBitrate', 'bytesSent', 'bytesReceived'])
    const local = cand(pair['localCandidateId'])
    const remote = cand(pair['remoteCandidateId'])
    if (local) { delete local['address']; delete local['port']; o['local'] = local }
    if (remote) o['remote'] = remote
    if (!out.some((x) => JSON.stringify(x) === JSON.stringify(o))) out.push(o)
  }
  return out
}

export type Quality = 'excellent' | 'good' | 'poor' | 'lost'

/** 4단 — 문턱은 정책서 SDK 기본값 quality · 여러 서버면 최악값(SDK:RULE-DIAG-QUALITY) */
export function grade(prev: NetSample | null, cur: NetSample, alive: boolean, th: { excellent: { lossPct: number; rttMs: number }; good: { lossPct: number; rttMs: number } }): Quality {
  if (!alive) return 'lost'
  const dl = prev ? Math.max(0, cur.lost - prev.lost) : 0
  const dr = prev ? Math.max(0, cur.received - prev.received) : 0
  const loss = dr + dl > 0 ? (dl / (dr + dl)) * 100 : 0
  const rtt = cur.rttMs ?? 0
  if (loss < th.excellent.lossPct && rtt < th.excellent.rttMs) return 'excellent'
  if (loss < th.good.lossPct && rtt < th.good.rttMs) return 'good'
  return 'poor'
}

const ORDER: Record<Quality, number> = { excellent: 0, good: 1, poor: 2, lost: 3 }
export function worst(a: Quality, b: Quality): Quality { return ORDER[a] >= ORDER[b] ? a : b }

/** 송신 트랙의 media-source totalAudioEnergy — silence 판정 재료(SDK:IMPL-PUB-API LocalTrack.on('silence')) */
export function audioEnergy(r: RTCStatsReport): number | null {
  for (const x of rows(r)) if (x.type === 'media-source' && x['kind'] === 'audio' && typeof x['totalAudioEnergy'] === 'number') return x['totalAudioEnergy'] as number
  return null
}

/** 첫 디코딩 프레임 판정 재료 — 수신 framesDecoded · totalSamplesReceived */
export function decoded(r: RTCStatsReport): number {
  for (const x of rows(r)) {
    if (x.type !== 'inbound-rtp') continue
    if (typeof x['framesDecoded'] === 'number') return x['framesDecoded'] as number
    if (typeof x['totalSamplesReceived'] === 'number') return x['totalSamplesReceived'] as number
  }
  return 0
}

// ── 프레임 단위(SDK:RULE-DIAG-FRAMES) — 데모 diag/probe.ts framesSummary · dash/clip.ts measureClip 을 옮김 · 맞대기는 내용 지문으로(되돌린 쪽 끝맺음은 「맞은 범위 뒤」로만 센다) ──

const AUDIO_TS_PER_MS = 48
const FRAME_MS = 20

export function pct(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? null
}

export function round(v: number | null, d = 1): number | null {
  return v === null ? null : Math.round(v * 10 ** d) / 10 ** d
}

/** 값 · 없음(null)을 빼고 객체로 — 모르는 값은 칸을 뺀다 */
function compact(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v
  return out
}

export function unwrap(values: readonly number[], mod: number): number[] {
  const out: number[] = []
  let base = 0
  let prev: number | null = null
  for (const v of values) {
    if (prev !== null) {
      const d = v - prev
      if (d < -mod / 2) base += mod
      else if (d > mod / 2) base -= mod
    }
    out.push(v + base)
    prev = v
  }
  return out
}

/** 프레임 묶음 — 수 · 도착 간격 분포 · RTP 시각 빈틈 · seq 끊김 · 빈 프레임 · 크기 · 키프레임 · 길이(음성은 48kHz RTP 시각) */
export function framesSummary(frames: readonly FrameRec[], kind: 'audio' | 'video' = 'audio'): Record<string, unknown> {
  if (!frames.length) return { n: 0 }
  const byArrival = [...frames].sort((a, b) => a.at - b.at)
  const iv = byArrival.slice(1).map((f, i) => f.at - (byArrival[i] as FrameRec).at).sort((a, b) => a - b)
  let tsGaps = 0
  let tsBack = 0
  let seqBreaks = 0
  const step = kind === 'audio' ? 960 * 2 : 90 * 200
  for (let i = 1; i < byArrival.length; i++) {
    const a = byArrival[i - 1] as FrameRec
    const b = byArrival[i] as FrameRec
    const d = (b.ts - a.ts) >>> 0
    if (d > 0x7fffffff || (kind === 'audio' && d === 0)) tsBack++
    else if (d > step) tsGaps++
    if (a.seq !== null && b.seq !== null && ((b.seq - a.seq) & 0xffff) !== 1) seqBreaks++
  }
  const first = byArrival[0] as FrameRec
  const last = byArrival[byArrival.length - 1] as FrameRec
  const late = kind === 'audio' ? 40 : 66
  return compact({
    n: frames.length,
    ms: kind === 'audio' ? Math.round(((last.ts - first.ts) >>> 0) / AUDIO_TS_PER_MS) + FRAME_MS : null,
    wall_ms: Math.round(last.at - first.at),
    arrival: compact({ p50: round(pct(iv, 50)), p95: round(pct(iv, 95)), max: round(iv.length ? (iv[iv.length - 1] as number) : null), over: iv.filter((x) => x > late).length, over100: iv.filter((x) => x > 100).length }),
    ts_gaps: tsGaps, ts_back: tsBack, seq_breaks: seqBreaks,
    empty: frames.filter((f) => f.bytes === 0).length,
    bytes_p50: pct([...frames.map((f) => f.bytes)].sort((a, b) => a - b), 50),
    keyframes: kind === 'video' ? frames.filter((f) => f.key === true).length : null,
  })
}

export interface Loopback {
  readonly sent_frames: number
  readonly got_frames: number
  readonly sent_ms: number
  readonly got_ms: number
  readonly start_loss_ms: number
  readonly end_loss_ms: number
  readonly mid_lost_frames: number
  /** 맞은 범위 뒤에 온 맞지 않는 프레임(되돌린 쪽이 붙인 끝맺음 등) */
  readonly extra_after: number
}

/** 받은 프레임을 seq 차례로 — 도착 차례로 놓고 seq 를 펼쳐 줄 세운다(seq 가 65535 → 0 을 넘어도) */
export function inSeqOrder(frames: readonly FrameRec[]): FrameRec[] {
  const list = [...frames].sort((a, b) => a.at - b.at)
  if (!list.every((f) => f.seq !== null)) return list
  const seqs = unwrap(list.map((f) => f.seq as number), 65_536)
  return seqs.map((q, i) => [q, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => list[i] as FrameRec)
}

/** 맞대기에서 다음 맞는 보낸 프레임을 찾는 앞보기(프레임) — 가운데 손실을 넘어 잇는 폭(20ms × 150 = 3초) · 첫 맞춤은 끝까지 찾는다 */
const LOOKAHEAD = 150

/**
 * 되울림 맞대기 — 보낸 말과 돌아온 말을 내용 지문으로 · ★차례대로 맞댄다(돌아온 프레임마다 앞서 맞은 자리 뒤에서만 찾는다) —
 * 같은 내용의 프레임(무음 · 편안한 잡음)이 여러 번 나와도 앞뒤가 뒤바뀌지 않는다 · 되돌린 쪽이 붙인 끝맺음은 맞은 자리 뒤에 남아 「맞은 범위 뒤」로 센다 · 맞는 것이 없으면 null(잴 수 없음)
 */
export function loopback(sentIn: readonly FrameRec[], gotIn: readonly FrameRec[]): Loopback | null {
  const sent = sentIn.filter((f) => f.bytes > 0).sort((a, b) => a.at - b.at)
  const got = inSeqOrder(gotIn).filter((f) => f.bytes > 0)
  if (!sent.length || !got.length) return null
  const keyOf = (f: FrameRec): string => `${f.h}:${f.bytes}`
  const sk = sent.map(keyOf)
  let j = 0
  let i0 = -1
  let i1 = -1
  let g0 = -1
  let g1 = -1
  let matched = 0
  got.forEach((g, k) => {
    const key = keyOf(g)
    const lim = i0 < 0 ? sent.length : Math.min(sent.length, j + LOOKAHEAD)
    let hit = -1
    for (let i = j; i < lim; i++) if (sk[i] === key) { hit = i; break }
    if (hit < 0) return
    if (i0 < 0) { i0 = hit; g0 = k }
    i1 = hit
    g1 = k
    j = hit + 1
    matched += 1
  })
  if (i0 < 0) return null
  const sts = unwrap(sent.map((f) => f.ts), 2 ** 32)
  const gts = unwrap(got.map((f) => f.ts), 2 ** 32)
  const ms = (a: number, b: number): number => Math.round((b - a) / AUDIO_TS_PER_MS)
  return {
    sent_frames: sent.length,
    got_frames: matched,
    sent_ms: ms(sts[0] as number, sts[sts.length - 1] as number) + FRAME_MS,
    got_ms: ms(gts[g0] as number, gts[g1] as number) + FRAME_MS,
    start_loss_ms: ms(sts[0] as number, sts[i0] as number),
    end_loss_ms: ms(sts[i1] as number, sts[sts.length - 1] as number),
    mid_lost_frames: i1 - i0 + 1 - matched,
    extra_after: got.length - 1 - g1,
  }
}

/** requestVideoFrameCallback 한 번 — 부른 때(ms) · mediaTime(초) · presentedFrames */
export interface Paint { readonly now: number; readonly mediaTime: number; readonly presented: number }

/** 그려진 프레임 요약 — 수 · fps · 간격 p50/p95/최대 · 66ms 넘는 간격 · mediaTime 간격 p50/p95 */
export function renderSummary(paints: readonly Paint[]): Record<string, unknown> {
  if (paints.length < 2) return { n: paints.length }
  const iv = paints.slice(1).map((p, i) => p.now - (paints[i] as Paint).now).sort((a, b) => a - b)
  const mt = paints.slice(1).map((p, i) => (p.mediaTime - (paints[i] as Paint).mediaTime) * 1000).filter((x) => x >= 0).sort((a, b) => a - b)
  const span = (paints[paints.length - 1] as Paint).now - (paints[0] as Paint).now
  const presented = (paints[paints.length - 1] as Paint).presented - (paints[0] as Paint).presented
  return compact({
    n: paints.length,
    fps: span > 0 ? round(((paints.length - 1) * 1000) / span) : null,
    presented_frames: presented,
    interval: compact({ p50: round(pct(iv, 50)), p95: round(pct(iv, 95)), max: round(iv.length ? (iv[iv.length - 1] as number) : null) }),
    over66: iv.filter((x) => x > 66).length,
    media_interval: compact({ p50: round(pct(mt, 50)), p95: round(pct(mt, 95)) }),
  })
}
