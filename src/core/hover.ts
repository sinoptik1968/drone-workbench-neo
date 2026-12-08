// Altitude hold (Betaflight 2025.12+, ALTHOLD mode): the throttle the quad hovers at, found from the log —
// moments when the barometer says the height does not change, the quad is level and not rotating — and the
// settings that put that throttle at the centre of the stick, so switching altitude hold on and off with the
// stick in the middle does not jump.
//
// Betaflight source (2025.12.1): ALTHOLD starts from `ap_hover_throttle` (1100–1700, rcCommand units);
// the throttle curve maps stick `thr_mid` (%) to `thr_hover` (% of 1000–2000); the stick changes the target
// height only outside `alt_hold_deadband` (% either side of hover) and never at zero throttle (below
// min_check) — there it holds; `alt_hold_climb_rate` is in 0.1 m/s. Altitude comes from the barometer or GPS.
import type { FlightLog } from './blackbox'

/** Height may drift this much per second and still count as hovering. */
const STILL_M_S = 0.3
/** Rotation above this (°/s, all axes together) is flying, not hovering. */
const CALM_DPS = 40
/** Tilt above this (degrees) needs extra throttle to hold height. */
const LEVEL_DEG = 12
/** The quad must have left the ground: the barometer moved at least this much over the log. */
const FLEW_M = 1.5
/** Seconds of steady hover for a trustworthy value. */
export const HOVER_MIN_S = 10
/** Altitude range (m) no bench recording reaches through barometer drift or prop wash. */
const SURELY_FLEW_M = 3
/** A pilot's hand always moves the stick a little; a dead-still throttle is a bench test. */
const BENCH_IQR = 2

export const HOVER_RANGE: [number, number] = [1100, 1700]

export interface HoverMeasure {
  verdict: 'ok' | 'short' | 'bench' | 'no-baro' | 'no-flight'
  /** Median rcCommand throttle while hovering (1000–2000). */
  throttle: number
  seconds: number
  /** Middle half of the hover throttle values. */
  low: number
  high: number
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]

export function measureHover(log: FlightLog): HoverMeasure {
  const c = log.columns, n = log.frames, fs = log.sampleRateHz
  const thr = c['rcCommand[3]'], baro = c.baroAlt, hold = c.holdMode
  const none = (verdict: HoverMeasure['verdict']): HoverMeasure => ({ verdict, throttle: 0, seconds: 0, low: 0, high: 0 })
  if (!thr || !baro || !(fs > 0)) return none('no-baro')
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < n; i++) { lo = Math.min(lo, baro[i]); hi = Math.max(hi, baro[i]) }
  if (!(hi - lo >= FLEW_M * 100)) return none('no-flight')

  const g = [0, 1, 2].map((a) => c[`gyroADC[${a}]`])
  const q = [0, 1].map((a) => c[`imuQuaternion[${a}]`])
  const w = Math.max(1, Math.round(fs)) // vertical speed over ±1 s: the barometer is noisy sample to sample
  const values: number[] = []
  for (let i = w; i < n - w; i++) {
    if (hold?.[i]) continue
    if (thr[i] < 1080) continue
    if (Math.abs(baro[i + w] - baro[i - w]) / 200 > STILL_M_S) continue
    if (g[0] && Math.hypot(g[0][i], g[1]?.[i] ?? 0, g[2]?.[i] ?? 0) > CALM_DPS) continue
    // Quaternion x, y (×10000): the tilt of the quad away from level.
    if (q[0] && q[1] && Math.asin(Math.min(1, 2 * Math.hypot(q[0][i], q[1][i]) / 10000)) * 180 / Math.PI > LEVEL_DEG) continue
    values.push(thr[i])
  }
  const seconds = Math.round((values.length / fs) * 10) / 10
  if (!values.length) return { ...none('short'), seconds }
  values.sort((a, b) => a - b)
  const m = { throttle: Math.round(quantile(values, 0.5)), seconds, low: Math.round(quantile(values, 0.25)), high: Math.round(quantile(values, 0.75)) }
  // A dead-still throttle in a log that clearly climbed and descended is a finger off a non-centring stick
  // (cruising, see the Cruise tab), not a bench test: the hover reading is real.
  if (m.high - m.low < BENCH_IQR && seconds >= HOVER_MIN_S && hi - lo < SURELY_FLEW_M * 100) return { verdict: 'bench', ...m }
  return { verdict: seconds >= HOVER_MIN_S ? 'ok' : 'short', ...m }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Firmware year from the log header: altitude hold needs Betaflight 2025.12 or newer. */
export function hasAltHold(log: FlightLog): boolean {
  const m = /(\d{4})\.(\d+)/.exec(String(log.sysConfig.firmwareVersion ?? ''))
  return !!m && (Number(m[1]) > 2025 || (Number(m[1]) === 2025 && Number(m[2]) >= 12))
}

/** The current settings as the log recorded them (null where the header has no value). */
export function hoverSettings(log: FlightLog) {
  const c = log.sysConfig
  return {
    apHover: num(c.ap_hover_throttle),
    thrMid: num(c.thr_mid ?? c.thrMid),
    thrHover: num(c.thr_hover),
    climbRate: num(c.alt_hold_climb_rate),
    deadband: num(c.alt_hold_deadband),
  }
}

export interface HoverPlan {
  /** Hover throttle rounded to 5, within Betaflight's range. */
  hover: number
  cli: string[]
  from: Record<string, number>
}

/**
 * Hover throttle at the stick centre: `ap_hover_throttle` = measured hover, `thr_mid` = 50 (centre),
 * `thr_hover` = the same throttle in percent. Only values that differ are set.
 */
export function hoverPlan(throttle: number, now: ReturnType<typeof hoverSettings>): HoverPlan {
  const hover = Math.min(HOVER_RANGE[1], Math.max(HOVER_RANGE[0], Math.round(throttle / 5) * 5))
  const want: Record<string, number> = { ap_hover_throttle: hover, thr_mid: 50, thr_hover: Math.round((hover - 1000) / 10) }
  const have: Record<string, number | null> = { ap_hover_throttle: now.apHover, thr_mid: now.thrMid, thr_hover: now.thrHover }
  const cli: string[] = [], from: Record<string, number> = {}
  for (const [name, v] of Object.entries(want)) {
    if (have[name] === v) continue
    cli.push(`set ${name} = ${v}`)
    if (have[name] !== null) from[name] = have[name]!
  }
  return { hover, cli: cli.length ? [...cli, 'save'] : [], from }
}
