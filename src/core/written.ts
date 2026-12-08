// «Did I already write this?» Advice comes from a log recorded before any change the pilot makes afterwards, so
// the same advice keeps showing on every page until the next flight. Two ways to know it is done:
//  - the change log of this drone has a saved write that set these values while the log still had the old ones
//    (a newer log already flew with the new values, so its own advice is new and nothing is marked);
//  - the drone on the cable already has these values (read over MSP: PID and slider values), whoever wrote them.
import type { Change, Value } from './cli'
import type { Backup } from './dataFolder'
import type { FcInfo } from './fc'

export type WrittenStatus =
  | { by: 'log'; date: string; before: Record<string, Value>; after: Record<string, Value> }
  | { by: 'fc' }
  | null

const same = (a: Value | undefined, b: Value | undefined) => {
  if (a === undefined || b === undefined) return false
  const x = Number(a), y = Number(b)
  return Number.isFinite(x) && Number.isFinite(y) ? x === y : String(a).toUpperCase() === String(b).toUpperCase()
}

/** Value of a CLI setting on the connected FC, where MSP tells it; undefined otherwise. */
export function fcValue(info: FcInfo, name: string): number | string | undefined {
  const s = info.sliders
  const sliders: Record<string, number | string | undefined> = s ? {
    simplified_pids_mode: s.mode, simplified_master_multiplier: s.master, simplified_d_gain: s.d, simplified_pi_gain: s.pi,
    simplified_pitch_d_gain: s.pitchD, simplified_pitch_pi_gain: s.pitchPi, simplified_i_gain: s.i,
    simplified_d_max_gain: s.dMax, simplified_dmax_gain: s.dMax, simplified_feedforward_gain: s.ff,
  } : {}
  if (name in sliders) return sliders[name]
  const m = /^(p|i|d)_(roll|pitch|yaw)$/.exec(name)
  if (m && info.pid) return info.pid[m[2] as 'roll' | 'pitch' | 'yaw'][m[1] as 'p' | 'i' | 'd']
  return undefined
}

/**
 * Whether these changes are already done for this log.
 * `logValue` gives the value the log was recorded with ('—' or undefined when the log does not say);
 * `history` is this drone's change log; `fc` the connected drone when it is the log's drone.
 */
export function writtenStatus(changes: Change[], logValue: (name: string) => Value | undefined, history: Backup[], fc?: FcInfo | null): WrittenStatus {
  if (!changes.length) return null
  // The drone itself is the truth for what MSP can read.
  if (fc) {
    const known = changes.map((c) => fcValue(fc, c.name))
    if (known.every((v) => v !== undefined)) return changes.every((c, i) => same(known[i], c.value)) ? { by: 'fc' } : null
    if (changes.some((c, i) => known[i] !== undefined && !same(known[i], c.value))) return null
  }
  // Newest saved write first: every change must have been set by a write made while this log's values were in place.
  const saved = history.filter((b) => b.status === 'saved' && b.after && b.before).sort((a, b) => b.date.localeCompare(a.date))
  let newest = ''
  const before: Record<string, Value> = {}, after: Record<string, Value> = {}
  for (const c of changes) {
    const old = logValue(c.name)
    const hit = saved.find((b) => same(b.after![c.name], c.value) && (old === undefined || old === '—' || same(b.before![c.name], old)))
    if (!hit) return null
    // A later write that changed it again (an undo, another step) means it is no longer what the advice says.
    const later = saved.find((b) => b.date > hit.date && b.after![c.name] !== undefined && !same(b.after![c.name], c.value))
    if (later) return null
    if (hit.date > newest) newest = hit.date
    before[c.name] = hit.before![c.name]; after[c.name] = hit.after![c.name]
  }
  return { by: 'log', date: newest, before, after }
}

/** Several advice scripts as one write: each setting once (the first advice wins), `simplified_tuning apply` and `save` last. */
export function mergeScripts(scripts: string[][]): string[] {
  const seen = new Set<string>(), sets: string[] = []
  let apply = false
  for (const s of scripts) {
    for (const line of s) {
      const l = line.trim()
      if (l === 'save') continue
      if (l === 'simplified_tuning apply') { apply = true; continue }
      const name = /^set ([a-z0-9_]+) =/.exec(l)?.[1]
      if (!name || seen.has(name)) continue
      seen.add(name); sets.push(l)
    }
  }
  return sets.length ? [...sets, ...(apply ? ['simplified_tuning apply'] : []), 'save'] : []
}

/** Settings that let more noise into the motors when raised: weaker filters, more D, a higher master gain. */
const HEAT = /^(simplified_(gyro|dterm)_filter_multiplier|gyro_lpf[12]_(static|dyn_min|dyn_max)_hz|dterm_lpf[12]_(static|dyn_min|dyn_max)_hz|gyro_lpf1_dyn_min_hz|(d|d_max)_(roll|pitch)|simplified_(pitch_)?d_gain|simplified_d_max_gain|simplified_master_multiplier)$/

/** Whether an advice can make the motors warmer: it raises one of the HEAT settings. */
export function heats(cli: string[], from?: Record<string, Value>): boolean {
  for (const line of cli) {
    const m = /^set ([a-z0-9_]+) = (-?\d+)$/.exec(line.trim())
    if (!m || !HEAT.test(m[1])) continue
    const was = Number(from?.[m[1]])
    if (Number.isFinite(was) ? Number(m[2]) > was : /filter_multiplier|lpf/.test(m[1])) return true
  }
  return false
}

/**
 * Several advice ticked for one write: 'heat' when two or more can warm the motors (then one at a time, feeling the
 * motors after each flight); 'many' otherwise (fine together, but a worse flight would not tell which one did it).
 */
export function comboWarning(items: { cli: string[]; from?: Record<string, Value> }[]): { kind: 'heat' | 'many'; heat: number[] } | null {
  if (items.length < 2) return null
  const heat = items.map((i, k) => (heats(i.cli, i.from) ? k : -1)).filter((k) => k >= 0)
  return { kind: heat.length >= 2 ? 'heat' : 'many', heat }
}

/** Lines that put back what a write changed, for the settings of one advice. */
export function undoLines(w: Extract<WrittenStatus, { by: 'log' }>): string[] {
  const names = Object.keys(w.after).filter((n) => w.before[n] !== undefined)
  return names.length ? [...names.map((n) => `set ${n} = ${w.before[n]}`), ...(names.some((n) => n.startsWith('simplified_')) ? ['simplified_tuning apply'] : []), 'save'] : []
}
