// «На чём основан совет»: how much of the flight an advice stands on, and how sure it is because of that.
// Competitors print a confidence and give advice anyway; here the numbers behind it are shown.
import { airborneSeconds, hasRawGyro, type FlightLog } from './blackbox'
import { analyseFilters } from './filterAnalysis'
import { findShake } from './shake'
import { stepResponse } from './stepResponse'
import type { SummaryItem } from './summary'

export type Level = 'high' | 'medium' | 'low'
export type Fact =
  | { key: 'air'; s: number }
  | { key: 'rate'; khz: number }
  | { key: 'calm'; s: number }
  | { key: 'moves'; axis: number; n: number }
  | { key: 'bins'; n: number }
  | { key: 'noRaw' }

/** Throttle ranges with data for the filter checks (of 20), calm seconds for the shake, sharp moves for PID. */
const BINS = [3, 6], CALM = [8, 20], MOVES = [5, 15]
const grade = (v: number, [mid, high]: number[]): Level => (v >= high ? 'high' : v >= mid ? 'medium' : 'low')
const worst = (...l: Level[]): Level => (l.includes('low') ? 'low' : l.includes('medium') ? 'medium' : 'high')

export function basisOf(log: FlightLog, item: SummaryItem): { level: Level; facts: Fact[] } {
  const facts: Fact[] = [{ key: 'air', s: Math.round(airborneSeconds(log)) }, { key: 'rate', khz: Math.round(log.sampleRateHz / 100) / 10 }]
  const rateLevel: Level = log.sampleRateHz >= 1900 ? 'high' : log.sampleRateHz >= 950 ? 'medium' : 'low'
  if (item.text.kind === 'pid' && (item.text.advice.kind === 'shake' || item.text.advice.kind === 'shake-accepted')) {
    const s = findShake(log).filter((x) => x !== null)
    const calm = s.length ? Math.max(...s.map((x) => x!.calmS)) : 0
    facts.push({ key: 'calm', s: Math.round(calm) })
    return { level: worst(grade(calm, CALM), rateLevel), facts }
  }
  if (item.area === 'pid') {
    const axes = item.text.kind === 'pid' && 'axis' in item.text.advice ? [item.text.advice.axis] : [0, 1]
    const n = axes.map((a) => ({ a, n: stepResponse(log, a).windows }))
    for (const x of n) facts.push({ key: 'moves', axis: x.a, n: x.n })
    return { level: worst(grade(Math.min(...n.map((x) => x.n)), MOVES), rateLevel), facts }
  }
  if (item.area === 'filters') {
    const bins = analyseFilters(log).throttleBinsChecked
    facts.push({ key: 'bins', n: bins })
    const raw = hasRawGyro(log)
    if (!raw) facts.push({ key: 'noRaw' })
    return { level: worst(grade(bins, BINS), rateLevel, raw ? 'high' : 'medium'), facts }
  }
  const air = facts[0].key === 'air' ? facts[0].s : 0
  return { level: worst(air >= 60 ? 'high' : air >= 20 ? 'medium' : 'low', rateLevel), facts }
}
