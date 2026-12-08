import { describe, expect, it } from 'vitest'
import { buildGuide, currentStep, unreliableAxes } from './guide'
import { DEFAULT_TARGETS } from './styles'
import { orderActionable, type Summary, type SummaryItem } from './summary'

const shake: SummaryItem = { area: 'pid', weight: 'fix', cli: ['set simplified_pitch_d_gain = 85', 'simplified_tuning apply', 'save'],
  text: { kind: 'pid', advice: { kind: 'shake', severity: 'suggest', axis: 1, axes: [1], hz: 54, dps: 18.7, term: 'D', ratio: 3.2, param: 'simplified_pitch_d_gain', from: 100, to: 85, cli: [] } } }
const rpm: SummaryItem = { area: 'filters', weight: 'check', cli: [], text: { kind: 'key', key: 'x', p: {} } }
const flips: SummaryItem = { area: 'tune', weight: 'fly', cli: [], text: { kind: 'key', key: 'tune.bounce.need', p: {} } }
const unreliable: SummaryItem = { area: 'pid', weight: 'log', cli: [], text: { kind: 'pid', advice: { kind: 'unreliable', severity: 'warn', axis: 0 } } }
const pidOk: SummaryItem = { area: 'pid', weight: 'ok', cli: [], text: { kind: 'pid', advice: { kind: 'pid-ok', severity: 'ok', axis: 0, overshootPct: 9 } } }

describe('tuning guide', () => {
  it('his V4 26.11: shake first even though the filters come first in «Summary»', () => {
    const sum: Summary = { next: rpm, later: [shake], ok: [], log: [unreliable], fly: [flips] }
    const g = buildGuide(sum, DEFAULT_TARGETS, 18.7)
    expect(g.map((s) => s.state)).toEqual(['todo', 'todo', 'fly', 'fly'])
    expect(g[0].todo).toEqual([shake])
    expect(g[0].meter).toEqual({ value: 18.7, good: 4, max: 20, unit: '°/с' })
    expect(currentStep(g)).toBe(0)
  })

  it('a calm, tuned quad: every step ok, the guide opens at the end; overshoot gets a gauge', () => {
    const g = buildGuide({ next: null, later: [], ok: [pidOk], log: [], fly: [] }, DEFAULT_TARGETS, 1.2)
    expect(g.every((s) => s.state === 'ok')).toBe(true)
    expect(currentStep(g)).toBe(4)
    expect(g[2].meter).toMatchObject({ value: 9, good: 15 })
  })

  it('«Итог» starts with the shake too (his 10" 25.11: the notch wish came first)', () => {
    const notch: SummaryItem = { area: 'filters', weight: 'suggest', cli: ['set dyn_notch_count = 2', 'save'], text: { kind: 'key', key: 'fd.notch.suggest', p: {} } }
    const resonance: SummaryItem = { area: 'filters', weight: 'fix', cli: ['set dyn_notch_count = 2', 'save'], text: { kind: 'key', key: 'r', p: {} } }
    expect(orderActionable([notch, pidOk, shake, rpm, flips])).toEqual([shake, rpm, notch])
    // Without a shake the order stays: filters (fix before suggest), then PID.
    expect(orderActionable([notch, resonance])).toEqual([resonance, notch])
  })

  it('names the axes the next flight needs sharp moves on', () => {
    const pitch: SummaryItem = { ...unreliable, text: { kind: 'pid', advice: { kind: 'unreliable', severity: 'warn', axis: 1 } } }
    expect(unreliableAxes({ next: null, later: [], ok: [], log: [pitch, unreliable, pitch], fly: [] })).toEqual([0, 1])
    expect(unreliableAxes({ next: null, later: [], ok: [], log: [], fly: [flips] })).toEqual([])
  })
})
