// PID suggestions from step responses. One axis, one small step at a time; nothing is suggested when
// the data cannot support it (ANGLE-mode flying, too few stick moves, unreliable estimate).
import { isDamaged, isMultirotor, motorCount, type FlightLog } from './blackbox'
import { SIMPLIFIED_APPLY } from './cli'
import { CLEAN_DEG_S, RESIDUAL_DB } from './filterAdvice'
import type { FilterAnalysis } from './filterAnalysis'
import { TAIL_RINGING_TRUST, type StepResult } from './stepResponse'
import { findShake, shaking, type AxisShake } from './shake'
import { DEFAULT_TARGETS, type PidTargets } from './styles'

/** App heuristics for a rate-mode step response, not Betaflight limits (overshoot band: styles.ts). */
export const PID_STEP = 0.1
/** Above this share of self-levelling flight the step estimate is not trusted. */
export const LEVEL_MODE_LIMIT = 0.5
/** The step response needs about 1 ms resolution: a 1 kHz log or faster. */
export const MIN_PID_RATE_HZ = 900
/**
 * Feedforward against P during stick moves (RMS, frames where the setpoint moves faster than 300 °/s²).
 * On 300 public flights most pilots sit at 0.5–1.2; Oscar Liang's freestyle log (ff_weight 268) and
 * FPVPIDLab's test logs reach 1.5–3.4 — and show the largest overshoot. Above this, overshoot is feedforward's.
 */
export const FF_DOMINANT = 1.5

export function ffShare(log: FlightLog, axis: number): number | null {
  const f = log.columns[`axisF[${axis}]`], p = log.columns[`axisP[${axis}]`], sp = log.columns[`setpoint[${axis}]`]
  if (!f || !p || !sp || !(log.sampleRateHz > 0)) return null
  let ef = 0, ep = 0
  for (let i = 1; i < log.frames; i++) if (Math.abs(sp[i] - sp[i - 1]) * log.sampleRateHz > 300) { ef += f[i] * f[i]; ep += p[i] * p[i] }
  return ep ? Math.sqrt(ef / ep) : null
}

/**
 * D/P beyond which more D is not suggested. FPVPIDLab uses 0.85, but the official Betaflight tune presets by
 * Chris Rosser, UAV Tech, SupaflyFPV and others (127 roll/pitch axes) run a median 0.67 and up to 0.97 at
 * the 90th percentile (1.3 on ducted cinewhoops); 1.0 blocks only what experienced tuners rarely do.
 */
export const MAX_D_TO_P = 1.0

export type PidAdvice =
  | { kind: 'need-acro'; severity: 'warn'; share: number }
  /** Logged too slowly to time the response. */
  | { kind: 'low-rate'; severity: 'warn'; rateHz: number }
  /** A wing or plane: quad PID advice does not apply. */
  | { kind: 'not-multirotor'; severity: 'warn'; motors: number }
  /** No setpoint in the log (old firmware or the field turned off). */
  | { kind: 'no-setpoint'; severity: 'warn' }
  | { kind: 'damaged'; severity: 'warn'; share: number }
  | { kind: 'unreliable'; severity: 'warn'; axis: number }
  | { kind: 'damping-low'; severity: 'suggest'; axis: number; overshootPct: number; oscillations: number; cli: string[]; noiseWarning: boolean }
  | { kind: 'can-sharpen'; severity: 'suggest'; axis: number; overshootPct: number; cli: string[] }
  | { kind: 'pid-ok'; severity: 'ok'; axis: number; overshootPct: number }
  /** Above the ideal but acceptable for the style: no change, often feedforward's doing. */
  | { kind: 'overshoot-moderate'; severity: 'ok'; axis: number; overshootPct: number }
  /** The bounce comes with feedforward doing most of the work on stick moves: lower feedforward, not more D. */
  | { kind: 'ff-overshoot'; severity: 'warn'; axis: number; overshootPct: number; share: number; ff: number | null }
  /** Wants damping, but D is already high against P: more D would mostly add noise and heat. */
  | { kind: 'd-high'; severity: 'warn'; axis: number; overshootPct: number; oscillations: number; ratio: number }
  | { kind: 'slider-damping'; severity: 'suggest'; from: number; to: number; cli: string[]; noiseWarning: boolean }
  | { kind: 'slider-sharpen'; severity: 'suggest'; from: number; to: number; cli: string[] }
  /**
   * The quad shakes by itself with the sticks still (no hard moves needed): one small step down for the term that
   * drives it. `axes` are the shaking axes, `axis` the stronger one; `param`/`from`/`to` the main value changed.
   */
  | { kind: 'shake'; severity: 'suggest'; axis: number; axes: number[]; hz: number; dps: number; term: 'D' | 'P'; ratio: number; param: string; from: number; to: number; cli: string[]; worse?: number }
  /** The pilot said this level of shake is fine for him («Меня устраивает»): no step, until it grows. */
  | { kind: 'shake-accepted'; severity: 'ok'; axis: number; dps: number; accepted: number; date: string }

const AXIS_NAMES = ['roll', 'pitch', 'yaw'] as const

/** [P, I, D, D min or D max, F] from the log header, if present (see dTerms for the 4th value). */
export function pidFromLog(log: FlightLog, axis: number): number[] | null {
  const v = log.sysConfig[`${AXIS_NAMES[axis]}PID`]
  return Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number') ? (v as number[]) : null
}

/**
 * The two D values and their CLI names. Betaflight 4.x: `d_roll` is the maximum and `d_min_roll` the base D;
 * since 2025.12 `d_roll` is the base and `d_max_roll` the maximum. The parser puts the second one 4th.
 */
export function dTerms(log: FlightLog, axis: number): { base: number; set: (base: number, max: number) => string[] } | null {
  const pid = pidFromLog(log, axis)
  if (!pid) return null
  const name = AXIS_NAMES[axis]
  const fw = /Betaflight (\d+)\./.exec(String(log.sysConfig['Firmware revision'] ?? ''))
  const v4 = !fw || Number(fw[1]) < 2025
  const other = pid[3] ?? 0
  if (v4) {
    // D min 0 means «off»: then D is the only value.
    return other > 0
      ? { base: other, set: (b, m) => [`set d_min_${name} = ${b}`, `set d_${name} = ${m}`] }
      : { base: pid[2], set: (b) => [`set d_${name} = ${b}`] }
  }
  return other > 0
    ? { base: pid[2], set: (b, m) => [`set d_${name} = ${b}`, `set d_max_${name} = ${m}`] }
    : { base: pid[2], set: (b) => [`set d_${name} = ${b}`] }
}

/** The shake a pilot accepted for a drone (stored per drone by its chip number). */
export interface AcceptedShake { dps: number; hz: number; date: string }
/** An accepted shake comes back as advice only when it grows this much. */
export const SHAKE_WORSE = 1.5

/** Shake steps: D down 15 %, P down 10 % — small enough to be safe on a quad that flies badly. */
export const SHAKE_D_STEP = 0.15
export const SHAKE_P_STEP = 0.1
const round5 = (v: number) => Math.round(v / 5) * 5

const up = (v: number) => Math.max(v + 1, Math.round(v * (1 + PID_STEP)))
/** Sliders move in steps of 5 in the Configurator; stay on that grid. */
const sliderUp = (v: number) => Math.max(v + 5, Math.round((v * (1 + PID_STEP)) / 5) * 5)

/**
 * Betaflight 4.3+ simplified tuning: with `simplified_pids_mode` RP or RPY the Configurator derives the
 * gains from sliders and overwrites hand-set P/D on the next slider move, so advice moves the slider.
 */
export function slidersOn(log: FlightLog): boolean {
  const mode = log.sysConfig.simplified_pids_mode
  return typeof mode === 'number' ? mode > 0 : typeof mode === 'string' ? mode !== 'OFF' && mode !== '0' : false
}

const slider = (log: FlightLog, name: string): number | null => {
  const v = Number(log.sysConfig[name])
  return Number.isFinite(v) && v > 0 ? v : null
}

/**
 * D amplifies whatever noise survives the gyro filters. If the filters leave noticeable noise or a
 * resonance, more D mostly means hotter motors, so the D suggestion carries a warning.
 */
export function noisyForD(filters: FilterAnalysis | undefined): boolean {
  if (!filters) return false
  return filters.filteredNoise > CLEAN_DEG_S || filters.resonances.some((r) => r.filteredProminenceDb >= RESIDUAL_DB)
}

/** `targets` come from the flight style; without one the default zones (3 / 15 / 25%) apply. */
export function advisePid(log: FlightLog, results: StepResult[], filters?: FilterAnalysis, targets: PidTargets = DEFAULT_TARGETS, accepted: AcceptedShake | null = null): PidAdvice[] {
  if (!isMultirotor(log)) return [{ kind: 'not-multirotor', severity: 'warn', motors: motorCount(log) }]
  if (isDamaged(log)) return [{ kind: 'damaged', severity: 'warn', share: log.corruptShare ?? 0 }]
  if (!log.columns['setpoint[0]']) return [{ kind: 'no-setpoint', severity: 'warn' }]
  if (log.sampleRateHz < MIN_PID_RATE_HZ) return [{ kind: 'low-rate', severity: 'warn', rateHz: Math.round(log.sampleRateHz) }]
  const share = log.levelModeShare ?? 0
  if (share > LEVEL_MODE_LIMIT) return [{ kind: 'need-acro', severity: 'warn', share }]
  const out: PidAdvice[] = []
  for (const r of results) {
    if (r.axis > 1) continue // yaw has no D and responds differently; shown, not tuned
    const m = r.metrics
    if (!m || r.issues.length) { out.push({ kind: 'unreliable', severity: 'warn', axis: r.axis }); continue }
    const pid = pidFromLog(log, r.axis)
    const name = AXIS_NAMES[r.axis]
    // Wiggles of a slightly noisy estimate are not ringing; then only the overshoot counts.
    const ringing = m.tailNoise <= TAIL_RINGING_TRUST && m.oscillations > targets.ringingMax
    if (m.overshootPct > targets.overshootHigh || ringing) {
      // More damping: raise D, and D max with it so the dynamic range keeps its shape — unless D is
      // already high against P; then the bounce more likely comes from feedforward or too much P.
      const share = ffShare(log, r.axis)
      if (share !== null && share >= FF_DOMINANT) {
        const ffw = log.sysConfig.ff_weight
        out.push({ kind: 'ff-overshoot', severity: 'warn', axis: r.axis, overshootPct: m.overshootPct, share: Math.round(share * 10) / 10, ff: Array.isArray(ffw) && typeof ffw[r.axis] === 'number' ? ffw[r.axis] : null })
        continue
      }
      const d = dTerms(log, r.axis)
      if (pid && d && pid[0] > 0 && up(d.base) / pid[0] > MAX_D_TO_P) {
        out.push({ kind: 'd-high', severity: 'warn', axis: r.axis, overshootPct: m.overshootPct, oscillations: m.oscillations, ratio: Math.round((d.base / pid[0]) * 100) / 100 })
        continue
      }
      const max = pid ? Math.max(pid[2], pid[3] ?? 0) : 0
      const cli = pid && d ? d.set(up(d.base), up(max)) : []
      out.push({ kind: 'damping-low', severity: 'suggest', axis: r.axis, overshootPct: m.overshootPct, oscillations: m.oscillations, cli, noiseWarning: noisyForD(filters) })
    } else if (m.overshootPct > targets.overshootModerate) {
      out.push({ kind: 'overshoot-moderate', severity: 'ok', axis: r.axis, overshootPct: m.overshootPct })
    } else if (m.overshootPct < targets.overshootLow && m.oscillations === 0) {
      const cli = pid ? [`set p_${name} = ${up(pid[0])}`] : []
      out.push({ kind: 'can-sharpen', severity: 'suggest', axis: r.axis, overshootPct: m.overshootPct, cli })
    } else {
      out.push({ kind: 'pid-ok', severity: 'ok', axis: r.axis, overshootPct: m.overshootPct })
    }
  }
  // Shake with the sticks still: needs no hard stick moves, so it works on a quad that is not tuned yet.
  const found = findShake(log).filter(shaking)
  const strongest = found.reduce((m, x) => Math.max(m, x.dps), 0)
  // Accepted by the pilot and not grown since: say so quietly and let the other steps (overshoot) go first.
  if (accepted && found.length && strongest <= accepted.dps * SHAKE_WORSE) {
    const main = found.find((x) => x.dps === strongest)!
    const tuned = slidersOn(log) ? toSliders(log, out, filters) : out
    return [...tuned, { kind: 'shake-accepted', severity: 'ok', axis: main.axis, dps: main.dps, accepted: accepted.dps, date: accepted.date }]
  }
  const shakes = found
  const dDriven = new Set(shakes.filter((x) => x.by !== 'P').map((x) => x.axis))
  // More D where D already drives a shake would feed it: those damping steps give way to the shake step.
  const kept = out.filter((a) => !(dDriven.has('axis' in a ? a.axis : -1) && (a.kind === 'damping-low' || a.kind === 'can-sharpen')))
  const tuned = slidersOn(log) ? toSliders(log, kept, filters) : kept
  const final = dDriven.size ? tuned.filter((a) => a.kind !== 'slider-damping' && a.kind !== 'slider-sharpen') : tuned
  const step = shakeStep(log, shakes)
  // Accepted before, now clearly worse: the step comes back, saying how much it grew.
  const shake = step && step.kind === 'shake' && accepted ? { ...step, worse: accepted.dps } : step
  return shake ? [shake, ...final] : final
}

/** One small step against the shake: the driving term down on the shaking axes (sliders when they are on). */
export function shakeStep(log: FlightLog, shakes: AxisShake[]): PidAdvice | null {
  if (!shakes.length) return null
  const main = [...shakes].sort((a, b) => b.dps - a.dps)[0]
  const axes = shakes.map((x) => x.axis).sort()
  const term: 'D' | 'P' = main.by === 'P' ? 'P' : 'D'
  const ratio = Math.round((term === 'D' ? main.d / Math.max(0.1, main.p) : main.p / Math.max(0.1, main.d)) * 10) / 10
  const base = { kind: 'shake' as const, severity: 'suggest' as const, axis: main.axis, axes, hz: main.hz, dps: main.dps, term, ratio }
  const k = term === 'D' ? 1 - SHAKE_D_STEP : 1 - SHAKE_P_STEP
  const both = axes.length > 1
  if (slidersOn(log)) {
    const all = term === 'D' ? 'simplified_d_gain' : 'simplified_pi_gain'
    const pitchOnly = term === 'D' ? 'simplified_pitch_d_gain' : 'simplified_pitch_pi_gain'
    const cur = (n: string) => slider(log, n) ?? 100
    const down = (v: number) => Math.max(30, Math.min(v - 5, round5(v * k)))
    if (!both && main.axis === 1) {
      const from = cur(pitchOnly), to = down(from)
      return { ...base, param: pitchOnly, from, to, cli: [`set ${pitchOnly} = ${to}`, SIMPLIFIED_APPLY] }
    }
    const from = cur(all), to = down(from)
    const cli = [`set ${all} = ${to}`]
    // Roll alone: the pitch ratio rises by the same factor, so pitch stays where it was.
    if (!both) cli.push(`set ${pitchOnly} = ${Math.min(200, round5((cur(pitchOnly) * from) / to))}`)
    return { ...base, param: all, from, to, cli: [...cli, SIMPLIFIED_APPLY] }
  }
  const cli: string[] = []
  let from = 0, to = 0, param = ''
  for (const a of axes) {
    const pid = pidFromLog(log, a)
    if (!pid) continue
    if (term === 'D') {
      const d = dTerms(log, a)
      if (!d) continue
      const max = Math.max(pid[2], pid[3] ?? 0)
      const nb = Math.max(1, Math.round(d.base * k)), nm = Math.max(nb, Math.round(max * k))
      cli.push(...d.set(nb, nm))
      if (a === main.axis) { from = d.base; to = nb; param = `d_${AXIS_NAMES[a]}` }
    } else {
      const np = Math.max(5, Math.round(pid[0] * k))
      cli.push(`set p_${AXIS_NAMES[a]} = ${np}`)
      if (a === main.axis) { from = pid[0]; to = np; param = `p_${AXIS_NAMES[a]}` }
    }
  }
  return cli.length ? { ...base, param, from, to, cli } : null
}

/**
 * Sliders act on roll and pitch together. More damping is the safe direction, so one axis asking for it
 * is enough; a sharper response is suggested only when every tuned axis asks for it.
 */
function toSliders(log: FlightLog, axes: PidAdvice[], filters?: FilterAnalysis): PidAdvice[] {
  const out: PidAdvice[] = axes.map((a) => ('cli' in a ? { ...a, cli: [] } : a))
  const d = slider(log, 'simplified_d_gain'), pi = slider(log, 'simplified_pi_gain')
  if (axes.some((a) => a.kind === 'damping-low')) {
    if (d !== null) out.push({ kind: 'slider-damping', severity: 'suggest', from: d, to: sliderUp(d), cli: [`set simplified_d_gain = ${sliderUp(d)}`, SIMPLIFIED_APPLY], noiseWarning: noisyForD(filters) })
  } else if (axes.length && axes.every((a) => a.kind === 'can-sharpen') && pi !== null) {
    out.push({ kind: 'slider-sharpen', severity: 'suggest', from: pi, to: sliderUp(pi), cli: [`set simplified_pi_gain = ${sliderUp(pi)}`, SIMPLIFIED_APPLY] })
  }
  return out
}
