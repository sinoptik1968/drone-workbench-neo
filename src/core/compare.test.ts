import { describe, expect, it } from 'vitest'
import { compareFilters, comparePid } from './compare'
import type { FilterAnalysis, Resonance } from './filterAnalysis'
import type { StepMetrics, StepResult } from './stepResponse'

const res = (hz: number) => ({ hz }) as Resonance
const fa = (filteredNoise: number, resonances: Resonance[] = [], rawNoise = 10, dtermNoise = 3) =>
  ({ filteredNoise, rawNoise, dtermNoise, resonances }) as FilterAnalysis
const sr = (axis: number, m: Partial<StepMetrics>, issues: StepResult['issues'] = []): StepResult => ({
  axis, step: new Float64Array(), dtMs: 0.25, windows: 30, issues,
  metrics: { steady: 1, peak: 1, peakMs: 30, overshootPct: 10, t50Ms: 10, t90Ms: 20, settleMs: 100, oscillations: 1, tailNoise: 0.01, ...m },
})

describe('compareFilters', () => {
  it('judges noise with a 40% dead band (flight-to-flight spread of public logs)', () => {
    expect(compareFilters(fa(1.0), fa(0.5)).filteredNoise.verdict).toBe('better')
    expect(compareFilters(fa(1.0), fa(0.7)).filteredNoise.verdict).toBe('same')
    expect(compareFilters(fa(1.0), fa(1.3)).filteredNoise.verdict).toBe('same')
    expect(compareFilters(fa(1.0), fa(1.5)).filteredNoise.verdict).toBe('worse')
  })

  it('tracks resonances that went away, stayed or appeared', () => {
    const c = compareFilters(fa(1, [res(323), res(150)]), fa(1, [res(330), res(520)]))
    expect(c.resonances).toEqual([{ hz: 323, status: 'still' }, { hz: 150, status: 'gone' }, { hz: 520, status: 'new' }])
  })
})

describe('comparePid', () => {
  it('lower overshoot and fewer oscillations are better', () => {
    const [c] = comparePid([sr(0, { overshootPct: 22, oscillations: 3 })], [sr(0, { overshootPct: 9, oscillations: 1 })])
    expect(c.overshoot.verdict).toBe('better')
    expect(c.oscillations.verdict).toBe('better')
    expect(c.delay.verdict).toBe('same')
  })

  it('does not judge unreliable estimates', () => {
    const [c] = comparePid([sr(0, { overshootPct: 40 }, ['poor-tracking-estimate'])], [sr(0, { overshootPct: 5 })])
    expect(c.comparable).toBe(false)
    expect(c.overshoot.verdict).toBe('same')
  })
})
