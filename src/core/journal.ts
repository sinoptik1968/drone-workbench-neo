// Flight journal of a drone: every analysed flight leaves its main numbers and the settings it flew with.
// From it: «было → стало» after a write (the flight with the new values against the newest one with the old values)
// and the tuning history chart.
import { airborneSeconds, FLEW_S, isMultirotor, type FlightLog } from './blackbox'
import type { Value } from './cli'
import type { Backup } from './dataFolder'
import { analyseFilters } from './filterAnalysis'
import { motorNoise } from './heat'
import { logValue } from './logValue'
import { findShake } from './shake'
import { stepResponse } from './stepResponse'
import { logDate } from './dataFolder'

/** Settings the app writes; the journal keeps them to tell which flight flew with which values. */
export const TRACKED = [
  'dyn_idle_min_rpm', 'dyn_notch_count', 'dyn_notch_min_hz', 'dyn_notch_max_hz', 'dyn_notch_q', 'rpm_filter_harmonics',
  'gyro_lpf1_static_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz', 'gyro_lpf2_static_hz',
  'dterm_lpf1_static_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz', 'dterm_lpf2_static_hz',
  'simplified_gyro_filter_multiplier', 'simplified_dterm_filter_multiplier', 'simplified_master_multiplier',
  'simplified_d_gain', 'simplified_pi_gain', 'simplified_pitch_d_gain', 'simplified_pitch_pi_gain', 'simplified_i_gain',
  'simplified_d_max_gain', 'simplified_feedforward_gain',
  'p_roll', 'i_roll', 'd_roll', 'd_max_roll', 'p_pitch', 'i_pitch', 'd_pitch', 'd_max_pitch', 'p_yaw', 'i_yaw',
  'iterm_relax_cutoff', 'anti_gravity_gain', 'tpa_rate', 'tpa_breakpoint', 'thrust_linear', 'debug_mode',
]

export interface FlightMetrics {
  /** Strongest roll/pitch shake with calm sticks, deg/s; null without enough calm flight. */
  shake: number | null
  /** Gyro noise after the filters and before them, deg/s RMS; D-term noise in PID units. */
  filtered: number
  raw: number | null
  dterm: number
  /** Roll and pitch overshoot, %; null where the estimate is unreliable. */
  overshoot: (number | null)[]
  /** Noise in the motor commands (what warms the motors), % of the motor range RMS; null without motor fields. */
  motor: number | null
}

export interface JournalEntry {
  id: string
  /** ISO date: from the log's file name, else when it was first analysed. */
  date: string
  name: string
  seconds: number
  settings: Record<string, Value>
  m: FlightMetrics
}

/** File names of opened logs, so the journal can date them (set where a log is loaded). */
export const logNames = new WeakMap<FlightLog, string>()

const num = (v: string): Value => (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v.toUpperCase())

export function settingsOf(log: FlightLog): Record<string, Value> {
  const out: Record<string, Value> = {}
  for (const n of TRACKED) {
    const v = logValue(log, n)
    if (v !== '—' && v !== '') out[n] = num(v)
  }
  return out
}

export function metricsOf(log: FlightLog): FlightMetrics {
  const fa = analyseFilters(log)
  const shakes = findShake(log).filter((s) => s !== null)
  const overshoot = [0, 1].map((a) => {
    const r = stepResponse(log, a)
    return r.metrics && !r.issues.length ? Math.round(r.metrics.overshootPct * 10) / 10 : null
  })
  const round = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : 0)
  return {
    shake: shakes.length ? round(Math.max(...shakes.map((s) => s!.dps))) : null,
    filtered: round(fa.filteredNoise),
    raw: Number.isFinite(fa.rawNoise) && fa.rawNoise > 0 ? round(fa.rawNoise) : null,
    dterm: round(fa.dtermNoise),
    overshoot,
    motor: motorNoise(log),
  }
}

/** A journal line for a flown log; null for a bench arm or a non-multirotor log. */
export function entryOf(log: FlightLog, name = logNames.get(log) ?? '', now = new Date()): JournalEntry | null {
  if (!isMultirotor(log)) return null
  const seconds = airborneSeconds(log)
  if (seconds < FLEW_S) return null
  const date = (name && logDate(name)) || now
  return {
    id: `${name || 'log'}#${log.index}#${log.frames}`,
    date: date.toISOString(), name, seconds: Math.round(seconds), settings: settingsOf(log), m: metricsOf(log),
  }
}

const same = (a: Value | undefined, b: Value | undefined) => {
  if (a === undefined || b === undefined) return false
  const x = Number(a), y = Number(b)
  return Number.isFinite(x) && Number.isFinite(y) ? x === y : String(a).toUpperCase() === String(b).toUpperCase()
}

export interface WriteCheck { write: Backup; names: string[]; before: JournalEntry | null }

/**
 * The newest saved write this flight flew with (every written value it records matches), and the newest earlier
 * flight that still had the old values. Null when this flight is not after any write of the change log.
 */
export function findCheck(current: JournalEntry, journal: JournalEntry[], history: Backup[]): WriteCheck | null {
  const writes = history.filter((b) => b.status === 'saved' && b.after && b.before).sort((a, b) => b.date.localeCompare(a.date))
  for (const w of writes) {
    const names = Object.keys(w.after!).filter((n) => current.settings[n] !== undefined && w.before![n] !== undefined)
    if (!names.length || !names.every((n) => same(current.settings[n], w.after![n]))) continue
    // Values the write did not change are left out: those flew the same before and after.
    const changed = names.filter((n) => !same(w.before![n], w.after![n]))
    if (!changed.length) continue
    const earlier = journal
      .filter((e) => e.id !== current.id && e.date <= current.date && changed.every((n) => same(e.settings[n], w.before![n])))
      .sort((a, b) => b.date.localeCompare(a.date))
    const beforeWrite = earlier.filter((e) => e.date <= w.date)
    return { write: w, names: changed, before: beforeWrite[0] ?? earlier[0] ?? null }
  }
  return null
}

export type Verdict = 'better' | 'worse' | 'same'
export interface CheckRow { key: 'shake' | 'filtered' | 'motor' | 'dterm' | 'overshoot0' | 'overshoot1'; before: number; after: number; verdict: Verdict }

/** Changes within the tolerance count as the same flight: two flights never match to the digit. */
const TOL: Record<CheckRow['key'], number> = { shake: 0.25, filtered: 0.3, motor: 0.2, dterm: 0.3, overshoot0: 8, overshoot1: 8 }
/** Overshoot below this is fine either way; above it, lower is better. */
const OVERSHOOT_OK = 15

export function judge(before: FlightMetrics, after: FlightMetrics): { rows: CheckRow[]; verdict: Verdict } {
  const rows: CheckRow[] = []
  const rel = (key: CheckRow['key'], b: number | null, a: number | null) => {
    if (b === null || a === null || !(b > 0)) return
    const d = (a - b) / b
    rows.push({ key, before: b, after: a, verdict: d < -TOL[key] ? 'better' : d > TOL[key] ? 'worse' : 'same' })
  }
  rel('shake', before.shake, after.shake)
  rel('motor', before.motor, after.motor)
  if (before.motor === null || after.motor === null) rel('dterm', before.dterm, after.dterm)
  rel('filtered', before.filtered, after.filtered)
  ;([0, 1] as const).forEach((a) => {
    const b = before.overshoot[a], n = after.overshoot[a]
    if (b === null || n === null) return
    const key = a === 0 ? 'overshoot0' : 'overshoot1'
    const verdict: Verdict = Math.max(b, n) < OVERSHOOT_OK ? 'same' : n - b < -TOL[key] ? 'better' : n - b > TOL[key] ? 'worse' : 'same'
    rows.push({ key, before: b, after: n, verdict })
  })
  const verdict: Verdict = rows.some((r) => r.verdict === 'worse') ? 'worse' : rows.some((r) => r.verdict === 'better') ? 'better' : 'same'
  return { rows, verdict }
}

/** Adds or replaces an entry (same flight analysed again), oldest first, at most `keep`. */
export function addEntry(journal: JournalEntry[], e: JournalEntry, keep = 200): JournalEntry[] {
  // A log without a dated file name keeps the date it was first seen.
  const old = journal.find((x) => x.id === e.id)
  if (old && !e.name) e = { ...e, date: old.date }
  const out = journal.filter((x) => x.id !== e.id)
  out.push(e)
  // Logs downloaded together share the date in their names: then the log number (LOG00001, LOG00002…) orders them.
  out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
  return out.slice(-keep)
}
