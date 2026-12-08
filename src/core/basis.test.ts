import { describe, expect, it } from 'vitest'
import { basisOf } from './basis'
import type { FlightLog } from './blackbox'
import type { SummaryItem } from './summary'

// A flight with no stick moves and no calm data: every advice stands on little.
const n = 4000
const log = { index: 0, sysConfig: {}, fieldNames: [], frames: n, durationS: 2, sampleRateHz: 2000, levelModeShare: 0,
  columns: { time: Float32Array.from({ length: n }, (_, i) => i * 500), 'rcCommand[3]': new Float32Array(n).fill(1500) } } as unknown as FlightLog
const filterItem: SummaryItem = { area: 'filters', weight: 'suggest', cli: [], text: { kind: 'key', key: 'x', p: {} } }
const pidItem: SummaryItem = { area: 'pid', weight: 'check', cli: [], text: { kind: 'pid', advice: { kind: 'd-high', severity: 'warn', axis: 1 } } as never }

describe('«на чём основан совет»', () => {
  it('names the air time and the logging rate, and grades a thin log low', () => {
    const b = basisOf(log, filterItem)
    expect(b.facts.slice(0, 2)).toEqual([{ key: 'air', s: 2 }, { key: 'rate', khz: 2 }])
    expect(b.facts).toContainEqual({ key: 'noRaw' })
    expect(b.level).toBe('low')
  })
  it('PID advice counts the sharp moves of its axis', () => {
    const b = basisOf(log, pidItem)
    expect(b.facts).toContainEqual({ key: 'moves', axis: 1, n: 0 })
    expect(b.level).toBe('low')
  })
})
