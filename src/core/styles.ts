// Flight styles: starting rates (Betaflight ACTUAL rates) and what the PID analysis aims for.
// The numbers are the app's engineering starting points, not Betaflight presets: rates are a matter of
// feel and every pilot adjusts them; the PID targets only change when a suggestion is made.
import type { FlightLog } from './blackbox'

export const STYLES = [
  'cine-soft', 'cine-hard', 'long-range', 'race', 'free-soft', 'free-hard',
  // As pilots name them: kinds of freestyle and cinematic, small quads, speed runs.
  'bando', 'mountain', 'proxy', 'cinewhoop', 'chase', 'tiny-whoop', 'speed',
] as const
export type StyleId = (typeof STYLES)[number]

/** The style page: simple styles for everyone, then pilots' own names grouped by kind. */
export const STYLE_GROUPS: { id: string; styles: StyleId[] }[] = [
  { id: 'simple', styles: ['cine-soft', 'cine-hard', 'long-range', 'race', 'free-soft', 'free-hard'] },
  { id: 'freestyle', styles: ['bando', 'mountain', 'proxy'] },
  { id: 'cinematic', styles: ['cinewhoop', 'chase'] },
  { id: 'small', styles: ['tiny-whoop'] },
  { id: 'speed', styles: ['speed'] },
]

/**
 * Usual FPV camera uptilt for a style, degrees: the faster the flight, the more the nose is down and the higher the
 * camera. Common ranges among pilots, a starting point only.
 */
export const STYLE_CAMERA: Record<StyleId, [number, number]> = {
  'cine-soft': [10, 20], 'cine-hard': [15, 25], 'long-range': [15, 30], race: [35, 50], 'free-soft': [20, 30], 'free-hard': [30, 40],
  bando: [20, 30], mountain: [25, 35], proxy: [25, 35], cinewhoop: [0, 15], chase: [25, 40], 'tiny-whoop': [10, 25], speed: [40, 60],
}

/** Which prop-wash and summary family a style belongs to. */
export function flyingFamily(style: StyleId | null | undefined): 'cine' | 'free' | 'race' {
  if (!style) return 'free'
  if (style.startsWith('cine') || style === 'chase' || style === 'speed') return 'cine'
  return style === 'race' ? 'race' : 'free'
}

/** One axis in ACTUAL rates: center sensitivity and max rate in °/s, expo 0..1. */
export interface AxisRate { center: number; max: number; expo: number }
export interface Rates { type: string; roll: AxisRate; pitch: AxisRate; yaw: AxisRate }

/**
 * Overshoot (percent, PID-Analyzer's step response) by zone: below `overshootLow` the response is soft
 * (more P), up to `overshootModerate` fine, up to `overshootHigh` acceptable (no change), above it a bounce
 * that wants more D. `ringingMax`: swings of 5% or more after the peak before D is wanted.
 */
export interface PidTargets {
  overshootLow: number; overshootModerate: number; overshootHigh: number; ringingMax: number
  /**
   * Lowest I-term relax cutoff the app goes to when a flip bounces back. Top pilots' Betaflight presets:
   * cinematic and long range 5 (UAV Tech cinelifter/cinewhoop, Chris Rosser UL10), freestyle 6–13
   * (SupaflyFPV, mouseFPV), racing 20–45 (Karate, MinChan Kim, ctzsnooze).
   */
  relaxCutoffMin: number
}

export const STYLE_RATES: Record<StyleId, { rp: AxisRate; yaw: AxisRate }> = {
  'cine-soft': { rp: { center: 70, max: 400, expo: 0.3 }, yaw: { center: 70, max: 300, expo: 0.3 } },
  'cine-hard': { rp: { center: 120, max: 550, expo: 0.2 }, yaw: { center: 100, max: 400, expo: 0.2 } },
  // Long range: gentle like hard cinematic, a little more roll for turns at speed.
  'long-range': { rp: { center: 120, max: 500, expo: 0.3 }, yaw: { center: 100, max: 350, expo: 0.3 } },
  race: { rp: { center: 200, max: 700, expo: 0.05 }, yaw: { center: 180, max: 550, expo: 0 } },
  'free-soft': { rp: { center: 100, max: 750, expo: 0.4 }, yaw: { center: 100, max: 600, expo: 0.3 } },
  'free-hard': { rp: { center: 150, max: 1000, expo: 0.5 }, yaw: { center: 120, max: 750, expo: 0.4 } },
  // Bando: tight gaps and quick corrections near the stick centre, flips at the ends.
  bando: { rp: { center: 140, max: 850, expo: 0.45 }, yaw: { center: 120, max: 650, expo: 0.35 } },
  // Mountain surfing and diving: long smooth lines along slopes, big rolls and dives at the ends.
  mountain: { rp: { center: 110, max: 750, expo: 0.4 }, yaw: { center: 100, max: 550, expo: 0.35 } },
  // Proximity: very close to objects, precise centre, fast full-stick moves.
  proxy: { rp: { center: 150, max: 900, expo: 0.5 }, yaw: { center: 120, max: 700, expo: 0.4 } },
  // Cinewhoop: slow indoor and between-people shots, soft and steady.
  cinewhoop: { rp: { center: 80, max: 450, expo: 0.3 }, yaw: { center: 75, max: 350, expo: 0.3 } },
  // Chase (cars, bikes): fast but smooth, enough roll for long banked turns.
  chase: { rp: { center: 110, max: 550, expo: 0.25 }, yaw: { center: 100, max: 400, expo: 0.25 } },
  // Tiny whoop (65–75 mm). Betaflight presets (Nov 2026): SugarK whoop ACTUAL 70/520/0.54, whoop_justice
  // 200/500/0.50 — whoops top out near 500 °/s with high expo; the centre is the middle of the two.
  'tiny-whoop': { rp: { center: 140, max: 520, expo: 0.5 }, yaw: { center: 130, max: 520, expo: 0.4 } },
  // Speed runs: at high speed a small stick move is a big turn — low and linear rates, steady straight lines.
  speed: { rp: { center: 80, max: 350, expo: 0.2 }, yaw: { center: 70, max: 250, expo: 0.2 } },
}

/**
 * Community targets as collected by FPVPIDLab from Oscar Liang, PIDtoolbox and the Betaflight wiki: about
 * 10% is ideal, 15–25% acceptable, a bounce beyond 25% is a problem (smooth flying 8/12, racing 25/35).
 * Cinematic footage shows every bounce, so its zones are tighter and a sharper response is never pushed;
 * racing accepts more overshoot for a faster response. Checked on public logs: a tuned simulator quad reads
 * 8–9%, real freestyle logs mostly 15–35%.
 */
export const STYLE_TARGETS: Record<StyleId, PidTargets> = {
  'cine-soft': { overshootLow: -Infinity, overshootModerate: 8, overshootHigh: 12, ringingMax: 1, relaxCutoffMin: 5 },
  'cine-hard': { overshootLow: 2, overshootModerate: 10, overshootHigh: 18, ringingMax: 1, relaxCutoffMin: 5 },
  'long-range': { overshootLow: 2, overshootModerate: 10, overshootHigh: 18, ringingMax: 1, relaxCutoffMin: 5 },
  race: { overshootLow: 5, overshootModerate: 25, overshootHigh: 35, ringingMax: 3, relaxCutoffMin: 15 },
  'free-soft': { overshootLow: 3, overshootModerate: 15, overshootHigh: 25, ringingMax: 2, relaxCutoffMin: 10 },
  'free-hard': { overshootLow: 3, overshootModerate: 20, overshootHigh: 30, ringingMax: 2, relaxCutoffMin: 10 },
  bando: { overshootLow: 3, overshootModerate: 18, overshootHigh: 28, ringingMax: 2, relaxCutoffMin: 10 },
  mountain: { overshootLow: 3, overshootModerate: 15, overshootHigh: 25, ringingMax: 2, relaxCutoffMin: 8 },
  proxy: { overshootLow: 3, overshootModerate: 20, overshootHigh: 30, ringingMax: 2, relaxCutoffMin: 10 },
  cinewhoop: { overshootLow: -Infinity, overshootModerate: 8, overshootHigh: 12, ringingMax: 1, relaxCutoffMin: 5 },
  chase: { overshootLow: 2, overshootModerate: 10, overshootHigh: 18, ringingMax: 1, relaxCutoffMin: 5 },
  // Whoops are light and noisy: a freestyle band, a slightly wider top so noise does not read as a bounce.
  'tiny-whoop': { overshootLow: 3, overshootModerate: 20, overshootHigh: 30, ringingMax: 2, relaxCutoffMin: 10 },
  // Speed: no bounce on a straight line; a sharper response is not the goal.
  speed: { overshootLow: -Infinity, overshootModerate: 10, overshootHigh: 15, ringingMax: 1, relaxCutoffMin: 5 },
}

export const DEFAULT_TARGETS: PidTargets = { overshootLow: 3, overshootModerate: 15, overshootHigh: 25, ringingMax: 2, relaxCutoffMin: 10 }

/** Setpoint in °/s for a stick position -1..1 (Betaflight applyActualRates). */
export function actualRate(r: AxisRate, stick: number): number {
  const a = Math.abs(stick)
  const expoCurve = a * (stick ** 5 * r.expo + stick * (1 - r.expo))
  return stick * r.center + Math.max(0, r.max - r.center) * expoCurve
}

/** CLI values: rc_rate and srate are stored in tens of °/s, expo in hundredths. */
export const toCli = (r: AxisRate) => ({ rc: Math.round(r.center / 10), srate: Math.round(r.max / 10), expo: Math.round(r.expo * 100) })
const fromCli = (rc: number, srate: number, expo: number): AxisRate => ({ center: rc * 10, max: srate * 10, expo: expo / 100 })

const RATES_TYPES = ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICK']

/** MSP_RC_TUNING (111): rc rate / expo / rates per axis in a scattered order; rates_type at byte 22 (API 1.43+). */
export function parseRcTuning(p: Uint8Array): Rates | null {
  if (p.length < 14) return null
  const type = p.length > 22 ? RATES_TYPES[p[22]] ?? 'UNKNOWN' : 'BETAFLIGHT'
  return { type, roll: fromCli(p[0], p[2], p[1]), pitch: fromCli(p[12], p[3], p[13]), yaw: fromCli(p[11], p[4], p[10]) }
}

/** Rates recorded in the log header; the header has no rates_type, which Betaflight 4.3+ defaults to ACTUAL. */
export function ratesFromLog(log: FlightLog): Rates | null {
  const c = log.sysConfig
  const rc = c.rc_rates, ex = c.rc_expo, sr = c.rates
  if (!Array.isArray(rc) || !Array.isArray(ex) || !Array.isArray(sr) || rc.length < 3) return null
  const type = typeof c.rates_type === 'number' ? RATES_TYPES[c.rates_type] ?? 'UNKNOWN' : 'ACTUAL'
  const axis = (i: number) => fromCli(Number(rc[i]), Number(sr[i]), Number(ex[i]))
  return { type, roll: axis(0), pitch: axis(1), yaw: axis(2) }
}

export function styleRates(style: StyleId): Rates {
  const s = STYLE_RATES[style]
  return { type: 'ACTUAL', roll: s.rp, pitch: s.rp, yaw: s.yaw }
}

/** CLI lines that move the active rate profile to the style's rates; only values that differ are set. */
export function ratesCli(current: Rates | null, target: Rates): string[] {
  const out: string[] = []
  if (!current || current.type !== 'ACTUAL') out.push('set rates_type = ACTUAL')
  for (const axis of ['roll', 'pitch', 'yaw'] as const) {
    const want = toCli(target[axis])
    const have = current && current.type === 'ACTUAL' ? toCli(current[axis]) : null
    if (!have || have.rc !== want.rc) out.push(`set ${axis}_rc_rate = ${want.rc}`)
    if (!have || have.srate !== want.srate) out.push(`set ${axis}_srate = ${want.srate}`)
    if (!have || have.expo !== want.expo) out.push(`set ${axis}_expo = ${want.expo}`)
  }
  return out.length ? [...out, 'save'] : []
}
