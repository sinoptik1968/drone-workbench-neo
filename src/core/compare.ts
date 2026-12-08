// Before/after comparison of two flights: what got better, what got worse.
import type { FilterAnalysis } from './filterAnalysis'
import type { StepResult } from './stepResponse'

export type Verdict = 'better' | 'worse' | 'same'

export interface Delta { before: number; after: number; verdict: Verdict }

/** Lower is better; changes within ±tolerance (relative) count as the same. */
function lowerBetter(before: number, after: number, tolerance: number): Delta {
  const rel = before > 0 ? (after - before) / before : 0
  return { before, after, verdict: rel < -tolerance ? 'better' : rel > tolerance ? 'worse' : 'same' }
}

/** Same, with an absolute tolerance (for percentages and counts). */
function lowerBetterAbs(before: number, after: number, tolerance: number): Delta {
  const d = after - before
  return { before, after, verdict: d < -tolerance ? 'better' : d > tolerance ? 'worse' : 'same' }
}

export interface FilterComparison {
  filteredNoise: Delta
  rawNoise: Delta
  dtermNoise: Delta
  resonances: { hz: number; status: 'gone' | 'still' | 'new' }[]
}

/**
 * Flight-to-flight spread with identical settings, measured on 39 pairs of public logs (same pilot, same
 * tune): filtered noise differs by 13% typically and 35–45% in one pair of five to ten, raw noise by 8% / 20–25%,
 * overshoot by 3.7 / 6–8 points, the 50% delay by 0.5 / 1.1–1.3 ms. Changes within about the 90th percentile
 * are called «no change», so ordinary flying differences are not sold as an improvement.
 */
export const NOISE_TOLERANCE = 0.4
export const RAW_NOISE_TOLERANCE = 0.25
export const OVERSHOOT_TOLERANCE_PP = 8
export const DELAY_TOLERANCE_MS = 1.5
export const OSCILLATION_TOLERANCE = 1

export function compareFilters(before: FilterAnalysis, after: FilterAnalysis): FilterComparison {
  const near = (a: number, b: number) => Math.abs(a - b) <= 25
  const resonances = [
    ...before.resonances.map((r) => ({ hz: r.hz, status: after.resonances.some((x) => near(x.hz, r.hz)) ? 'still' as const : 'gone' as const })),
    ...after.resonances.filter((r) => !before.resonances.some((x) => near(x.hz, r.hz))).map((r) => ({ hz: r.hz, status: 'new' as const })),
  ]
  return {
    filteredNoise: lowerBetter(before.filteredNoise, after.filteredNoise, NOISE_TOLERANCE),
    rawNoise: lowerBetter(before.rawNoise, after.rawNoise, RAW_NOISE_TOLERANCE),
    dtermNoise: lowerBetter(before.dtermNoise, after.dtermNoise, NOISE_TOLERANCE),
    resonances,
  }
}

export interface AxisComparison {
  axis: number
  overshoot: Delta
  delay: Delta
  oscillations: Delta
  /** Both estimates trustworthy; otherwise the numbers are shown but not judged. */
  comparable: boolean
}

export function comparePid(before: StepResult[], after: StepResult[]): AxisComparison[] {
  return after.flatMap((a) => {
    const b = before.find((x) => x.axis === a.axis)
    if (!b?.metrics || !a.metrics) return []
    const comparable = !a.issues.length && !b.issues.length
    const judge = (d: Delta): Delta => (comparable ? d : { ...d, verdict: 'same' })
    return [{
      axis: a.axis,
      overshoot: judge(lowerBetterAbs(b.metrics.overshootPct, a.metrics.overshootPct, OVERSHOOT_TOLERANCE_PP)),
      delay: judge(lowerBetterAbs(b.metrics.t50Ms, a.metrics.t50Ms, DELAY_TOLERANCE_MS)),
      oscillations: judge(lowerBetterAbs(b.metrics.oscillations, a.metrics.oscillations, OSCILLATION_TOLERANCE)),
      comparable,
    }]
  })
}
