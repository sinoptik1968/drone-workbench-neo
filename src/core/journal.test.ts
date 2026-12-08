import { describe, expect, it } from 'vitest'
import type { Backup } from './dataFolder'
import { addEntry, findCheck, judge, type FlightMetrics, type JournalEntry } from './journal'
import { heatLevel, motorNoise } from './heat'

const m = (o: Partial<FlightMetrics> = {}): FlightMetrics => ({ shake: 17, filtered: 1.1, raw: 9, dterm: 3, overshoot: [null, null], motor: 2.9, ...o })
const entry = (id: string, date: string, settings: Record<string, number>, metrics = m()): JournalEntry => ({ id, date, name: id, seconds: 100, settings, m: metrics })
const write = (date: string, before: Record<string, number>, after: Record<string, number>, status: Backup['status'] = 'saved'): Backup =>
  ({ uid: 'u', board: 'B', date, text: '', status, before, after })

// His V4: 26.11 shake 17 °/с at simplified_pitch_d_gain 100; the advice writes 85.
const flightBefore = entry('a', '2026-11-26T16:51:00Z', { simplified_pitch_d_gain: 100, dyn_notch_count: 3 })
const older = entry('o', '2026-11-20T10:00:00Z', { simplified_pitch_d_gain: 100, dyn_notch_count: 3 }, m({ shake: 30 }))
const d85 = write('2026-11-27T10:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 })

describe('«было → стало»', () => {
  it('pairs the first flight with the new value with the newest flight with the old one', () => {
    const after = entry('b', '2026-11-28T09:00:00Z', { simplified_pitch_d_gain: 85, dyn_notch_count: 3 }, m({ shake: 8, motor: 1.4 }))
    const c = findCheck(after, [older, flightBefore, after], [d85])!
    expect(c.write).toBe(d85)
    expect(c.names).toEqual(['simplified_pitch_d_gain'])
    expect(c.before).toBe(flightBefore)
    const j = judge(c.before!.m, after.m)
    expect(j.verdict).toBe('better')
    expect(j.rows.find((r) => r.key === 'shake')).toMatchObject({ before: 17, after: 8, verdict: 'better' })
    expect(j.rows.find((r) => r.key === 'motor')).toMatchObject({ verdict: 'better' })
  })

  it('a flight that still has the old value, or a write that failed, is not «after»', () => {
    expect(findCheck(flightBefore, [older, flightBefore], [d85])).toBeNull()
    const after = entry('b', '2026-11-28T09:00:00Z', { simplified_pitch_d_gain: 85 })
    expect(findCheck(after, [flightBefore, after], [write(d85.date, d85.before!, d85.after!, 'failed')])).toBeNull()
  })

  it('without a flight before the write it says so instead of comparing', () => {
    const after = entry('b', '2026-11-28T09:00:00Z', { simplified_pitch_d_gain: 85 })
    expect(findCheck(after, [after], [d85])).toMatchObject({ before: null })
  })

  it('worse when the motors jitter more; small differences are the same flight', () => {
    expect(judge(m(), m({ motor: 4.2 })).verdict).toBe('worse')
    expect(judge(m(), m({ shake: 18, filtered: 1.2, motor: 3.1 })).verdict).toBe('same')
    // Overshoot under 15 % either way is not a change worth a verdict.
    expect(judge(m({ overshoot: [6, 9] }), m({ overshoot: [13, 2] })).rows.filter((r) => r.key.startsWith('overshoot')).map((r) => r.verdict)).toEqual(['same', 'same'])
  })

  it('the journal keeps one line per flight, oldest first', () => {
    const j = addEntry(addEntry([flightBefore], older), { ...flightBefore, m: m({ shake: 1 }) })
    expect(j.map((e) => e.id)).toEqual(['o', 'a'])
    expect(j[1].m.shake).toBe(1)
  })
})

describe('motor jitter', () => {
  const log = (jitter: number) => {
    const n = 4000, fs = 2000
    const motor = Float32Array.from({ length: n }, (_, i) => 1000 + 300 * Math.sin(i / 400) + jitter * (i % 2 ? 1 : -1))
    return { frames: n, sampleRateHz: fs, sysConfig: { motorOutput: [48, 2047] }, columns: { 'rcCommand[3]': new Float32Array(n).fill(1500), 'motor[0]': motor, 'motor[1]': motor, 'motor[2]': motor, 'motor[3]': motor } }
  }
  it('measures the fast part of the motor command only', () => {
    const calm = motorNoise(log(0)) ?? 0, rough = motorNoise(log(60))!
    expect(calm).toBeLessThan(0.1)
    expect(rough).toBeGreaterThan(2.5)
    expect(heatLevel(calm)).toBe('cool')
    expect(heatLevel(rough)).toBe('warm')
  })
  it('no motors or constant motors: null', () => {
    expect(motorNoise({ ...log(0), columns: { 'rcCommand[3]': new Float32Array(4000).fill(1500) } })).toBeNull()
  })
})
