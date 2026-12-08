// One list from every check the app runs on a log, in the order a tune is built: filters, PID, the finer
// PID settings, sticks, propwash. The first actionable item is «the next step»; the pilot writes it, flies
// the same kind of flight again and opens the new log.
import { isDamaged, isMultirotor, type FlightLog } from './blackbox'
import { adviseFilters, damagedAdvice, type Advice } from './filterAdvice'
import { analyseFilters } from './filterAnalysis'
import { filterDetails } from './filterDetail'
import { advisePid, type AcceptedShake, type PidAdvice } from './pidAdvice'
import { findPropwash, propwashSteps, type Build, type FlyingStyle } from './propwash'
import { stepResponse } from './stepResponse'
import { stickSteps } from './sticks'
import { DEFAULT_TARGETS, type PidTargets } from './styles'
import { tuneSteps } from './tuning'

export type Area = 'filters' | 'pid' | 'tune' | 'sticks' | 'propwash'
/** fix: a problem with a change to write; check: something to look at or do by hand; suggest: an improvement. */
export type Weight = 'fix' | 'check' | 'suggest' | 'ok' | 'log' | 'fly'

/** How the page words an item: with the filter or PID advice texts, or a plain i18n key with values. */
export type ItemText =
  | { kind: 'filter'; advice: Advice }
  | { kind: 'pid'; advice: PidAdvice }
  | { kind: 'key'; key: string; p: Record<string, number | string> }

export interface SummaryItem {
  area: Area
  weight: Weight
  text: ItemText
  /** Ends with `save`; empty when there is nothing to write. */
  cli: string[]
  from?: Record<string, number | string>
}

export interface Summary {
  /** The first fix, check or suggestion, in tuning order. */
  next: SummaryItem | null
  later: SummaryItem[]
  ok: SummaryItem[]
  /** Why parts of this log could not be judged. */
  log: SummaryItem[]
  /** What to fly next so the missing checks get data. */
  fly: SummaryItem[]
}

const AREAS: Area[] = ['filters', 'pid', 'tune', 'sticks', 'propwash']
const WEIGHTS: Weight[] = ['fix', 'check', 'suggest']

/** `save` last (after `simplified_tuning apply` where slider advice has it). */
const withSave = (cli: string[]) => (cli.length ? [...cli.filter((l) => l !== 'save'), 'save'] : [])

function filterWeight(a: Advice): Weight {
  switch (a.kind) {
    case 'short-log': case 'no-flight': case 'no-raw': case 'not-multirotor': case 'low-rate': return 'log'
    case 'damaged': return a.cli.length ? 'fix' : 'log'
    case 'mechanical': return 'fix'
    case 'rpm-ok': return 'ok'
    case 'rpm-off': return 'check'
    case 'rpm-mismatch': return 'check'
    case 'dyn-idle-off': case 'dyn-idle-low': return 'suggest'
    case 'resonance': return a.handled ? 'ok' : a.cli.length ? 'fix' : 'check'
    case 'gyro-slider': return a.direction === 'keep' ? 'ok' : a.direction === 'more' ? 'fix' : 'suggest'
  }
}

function pidWeight(a: PidAdvice): Weight {
  switch (a.kind) {
    case 'need-acro': case 'low-rate': case 'not-multirotor': case 'no-setpoint': case 'unreliable': case 'damaged': return 'log'
    case 'damping-low': return a.cli.length ? 'fix' : 'check'
    case 'slider-damping': case 'shake': return 'fix'
    case 'can-sharpen': return a.cli.length ? 'suggest' : 'ok'
    case 'slider-sharpen': return 'suggest'
    case 'd-high': case 'ff-overshoot': return 'check'
    case 'pid-ok': case 'overshoot-moderate': case 'shake-accepted': return 'ok'
  }
}

/**
 * Fixes, checks and suggestions in tuning order: the shake first (as in «Мастер»: a quad that shakes is fixed before
 * anything else is judged), then filters, PID, fine tuning, sticks, propwash; within an area fix → check → suggest.
 */
export function orderActionable(items: SummaryItem[]): SummaryItem[] {
  const shake = (i: SummaryItem) => i.text.kind === 'pid' && i.text.advice.kind === 'shake'
  const rank = (i: SummaryItem) => (shake(i) ? -10 : AREAS.indexOf(i.area) * 10) + WEIGHTS.indexOf(i.weight)
  return items.filter((i) => WEIGHTS.includes(i.weight)).sort((a, b) => rank(a) - rank(b))
}

export function summarise(log: FlightLog, style: FlyingStyle = 'free', targets: PidTargets = DEFAULT_TARGETS, build?: Build | null, accepted: AcceptedShake | null = null): Summary {
  const items: SummaryItem[] = []
  // A damaged log: one item (log at half the rate, or a faster card) and nothing judged from the scraps.
  if (isDamaged(log) && isMultirotor(log)) {
    const a = damagedAdvice(log)
    const item: SummaryItem = { area: 'filters', weight: filterWeight(a), text: { kind: 'filter', advice: a }, cli: withSave('cli' in a ? a.cli : []) }
    return item.weight === 'fix' ? { next: item, later: [], ok: [], log: [], fly: [] } : { next: null, later: [], ok: [], log: [item], fly: [] }
  }
  const fa = analyseFilters(log)

  const filterAdvice = adviseFilters(log, fa, build)
  for (const a of filterAdvice) items.push({ area: 'filters', weight: filterWeight(a), text: { kind: 'filter', advice: a }, cli: withSave('cli' in a ? a.cli : []) })
  for (const d of filterDetails(log, fa)) {
    items.push({ area: 'filters', weight: d.verdict === 'suggest' ? 'suggest' : d.verdict === 'note' ? 'check' : 'ok', text: { kind: 'key', key: `fd.${d.check}.${d.variant}`, p: d.p }, cli: withSave(d.cli ?? []), from: d.from })
  }

  if (isMultirotor(log)) {
    const steps = [0, 1, 2].map((a) => stepResponse(log, a))
    const pid = advisePid(log, steps, fa, targets, accepted)
    const slider = pid.some((a) => a.kind === 'slider-damping' || a.kind === 'slider-sharpen')
    for (const a of pid) {
      // With the sliders on, the per-axis items only explain the slider step: list the slider once.
      if (slider && (a.kind === 'damping-low' || a.kind === 'can-sharpen') && !a.cli.length) continue
      items.push({ area: 'pid', weight: pidWeight(a), text: { kind: 'pid', advice: a }, cli: withSave('cli' in a ? a.cli : []) })
    }
  }

  for (const s of tuneSteps(log, targets.relaxCutoffMin)) {
    const weight: Weight = s.verdict === 'suggest' ? 'suggest' : s.verdict === 'note' ? 'check' : s.verdict === 'need-data' ? 'fly' : 'ok'
    const variant = s.verdict === 'need-data' ? 'need' : s.verdict === 'suggest' ? (typeof s.p.what === 'string' ? s.p.what : 'suggest') : s.verdict
    items.push({ area: 'tune', weight, text: { kind: 'key', key: `tune.${s.check}.${variant}`, p: s.p }, cli: withSave(s.cli ?? []), from: s.from })
  }

  for (const s of stickSteps(log)) {
    items.push({ area: 'sticks', weight: s.verdict === 'suggest' ? 'suggest' : s.verdict === 'note' ? 'check' : 'ok', text: { kind: 'key', key: `st.${s.check}.${s.variant}`, p: s.p }, cli: withSave(s.cli ?? []), from: s.from })
  }

  // Propwash steps only when this flight actually shook after throttle drops; dynamic idle is already a filter item.
  const pw = findPropwash(log)
  if (pw && pw.events.some((e) => e.level !== 'mild')) {
    const dynIdleListed = filterAdvice.some((a) => a.kind === 'dyn-idle-off' || a.kind === 'dyn-idle-low')
    for (const s of propwashSteps(log, style, build)) {
      if (!s.cli || (s.id === 'dynIdle' && dynIdleListed)) continue
      items.push({ area: 'propwash', weight: 'suggest', text: { kind: 'key', key: `pw.step.${s.text ?? s.id}`, p: s.values }, cli: s.cli, from: s.from })
    }
  }

  const actionable = orderActionable(items)
  return {
    next: actionable[0] ?? null,
    later: actionable.slice(1),
    ok: items.filter((i) => i.weight === 'ok'),
    log: items.filter((i) => i.weight === 'log'),
    fly: items.filter((i) => i.weight === 'fly'),
  }
}
