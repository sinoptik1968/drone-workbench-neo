import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { hoverPlan, measureHover } from './hover'

function synthetic(opts: { hover: number; jitter: number; seconds: number; climbAt?: number; climbM?: number }): FlightLog {
  const fs = 500, n = opts.seconds * fs
  const thr = new Float32Array(n), baro = new Float32Array(n), z = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / fs
    // Take-off to 3 m (or climbM) in the first 3 s, then hover.
    const top = (opts.climbM ?? 3) * 100
    baro[i] = t < 3 ? (t / 3) * top : top + 5 * Math.sin(t)
    thr[i] = t < 3 ? opts.hover + 150 : opts.hover + opts.jitter * Math.sin(t * 7)
  }
  return { index: 0, sysConfig: { firmwareVersion: '2026.6.2' }, fieldNames: [], frames: n, columns: { 'rcCommand[3]': thr, baroAlt: baro, 'gyroADC[0]': z, 'gyroADC[1]': z, 'gyroADC[2]': z }, durationS: opts.seconds, sampleRateHz: fs, levelModeShare: null }
}

describe('hover throttle', () => {
  it('finds the throttle the quad holds height at', () => {
    const m = measureHover(synthetic({ hover: 1310, jitter: 12, seconds: 30 }))
    expect(m.verdict).toBe('ok')
    expect(Math.abs(m.throttle - 1310)).toBeLessThanOrEqual(3)
    expect(m.seconds).toBeGreaterThan(20)
  })

  it('says when there is too little hover, and spots a bench test', () => {
    expect(measureHover(synthetic({ hover: 1310, jitter: 12, seconds: 9 })).verdict).toBe('short')
    expect(measureHover(synthetic({ hover: 1225, jitter: 0, seconds: 30, climbM: 2 })).verdict).toBe('bench')
    // Climbed 10 m, then a finger off the throttle stick (cruising): a real hover, not a bench test.
    expect(measureHover(synthetic({ hover: 1225, jitter: 0, seconds: 30, climbM: 10 })).verdict).toBe('ok')
  })

  it('puts the hover throttle at the stick centre', () => {
    const plan = hoverPlan(1312, { apHover: 1275, thrMid: 50, thrHover: 28, climbRate: 50, deadband: 20 })
    expect(plan.hover).toBe(1310)
    expect(plan.cli).toEqual(['set ap_hover_throttle = 1310', 'set thr_hover = 31', 'save'])
    expect(plan.from).toEqual({ ap_hover_throttle: 1275, thr_hover: 28 })
    expect(hoverPlan(1310, { apHover: 1310, thrMid: 50, thrHover: 31, climbRate: 50, deadband: 20 }).cli).toEqual([])
  })

})
