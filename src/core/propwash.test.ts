import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import { findPropwash, propwashSteps, dynIdleStart, isOneCell } from './propwash'

/**
 * Synthetic flight at 1 kHz: cruise at 40% throttle with light gyro noise, and every 5 s a cut to 15%.
 * After the cuts at 10 s and 20 s the gyro shakes at 25 Hz (propwash); the others stay calm.
 */
function flight(shakeDps = 12, seconds = 40, fs = 1000): FlightLog {
  const n = seconds * fs
  const time = new Float32Array(n), thr = new Float32Array(n), g0 = new Float32Array(n), g1 = new Float32Array(n)
  let seed = 3
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5)
  for (let i = 0; i < n; i++) {
    const t = i / fs, sinceCut = t % 5
    time[i] = i * 1e6 / fs
    thr[i] = t > 1 && sinceCut < 0.6 && t > 4 ? 1150 : 1400
    const shake = (Math.round(t - sinceCut) === 10 || Math.round(t - sinceCut) === 20) && sinceCut > 0.05 && sinceCut < 0.6
    const w = shake ? shakeDps * Math.SQRT2 * Math.sin(2 * Math.PI * 25 * t) : 0
    g0[i] = rand() * 8 + w; g1[i] = rand() * 8 - w
  }
  return { index: 0, sysConfig: {}, fieldNames: [], frames: n, durationS: seconds, sampleRateHz: fs, levelModeShare: null,
    columns: { time, 'rcCommand[3]': thr, 'gyroADC[0]': g0, 'gyroADC[1]': g1 } }
}

describe('propwash', () => {
  it('finds the throttle cuts and marks only the shaky ones as strong', () => {
    const r = findPropwash(flight())!
    expect(r.events.length).toBeGreaterThanOrEqual(5)
    const strong = r.events.filter((e) => e.level === 'strong').map((e) => Math.round(e.timeS))
    expect(strong).toEqual([10, 20])
    expect(r.afterDropDps).toBeGreaterThan(r.calmDps)
  })

  it('finds nothing strong in a calm flight', () => {
    expect(findPropwash(flight(0))!.events.some((e) => e.level !== 'mild')).toBe(false)
  })

  it('suggests dynamic idle only when it is off and RPM telemetry is logged', () => {
    const log = { ...flight(), fieldNames: ['eRPM[0]'], sysConfig: { 'Firmware revision': 'Betaflight 2025.12.1 (85d201376) STM32F405', dynamic_idle_min_rpm: 0, rollPID: [45, 80, 30, 40, 100] } } as unknown as FlightLog
    const ids = propwashSteps(log, 'free').map((s) => s.id)
    expect(ids).toContain('dynIdle')
    expect(ids).not.toContain('dmax')
    expect(propwashSteps({ ...log, sysConfig: { ...log.sysConfig, dynamic_idle_min_rpm: 30 } }, 'free').map((s) => s.id)).not.toContain('dynIdle')
  })

  it('writes dynamic idle as one checked step', () => {
    const log = { ...flight(), fieldNames: ['eRPM[0]'], sysConfig: { dynamic_idle_min_rpm: 0 } } as FlightLog
    const step = propwashSteps(log, 'free').find((s) => s.id === 'dynIdle')!
    expect(step.cli).toEqual(['set dyn_idle_min_rpm = 30', 'save'])
    expect(parseSetLines(step.cli!)).toEqual([{ name: 'dyn_idle_min_rpm', value: 30 }])
  })

  it('takes a 1S quad without a passport for a 75 mm whoop', () => {
    const one = { sysConfig: { vbatref: 410 }, columns: {} } as unknown as FlightLog
    const four = { sysConfig: { vbatref: 1660 }, columns: {} } as unknown as FlightLog
    expect(isOneCell(one)).toBe(true)
    expect(isOneCell(four)).toBe(false)
    expect(dynIdleStart(null, one)).toBe(94)
    expect(dynIdleStart(null, four)).toBe(30)
    expect(dynIdleStart({ propInch: 1.2 }, one)).toBe(100)
  })

  it('scales dynamic idle with the prop size from the passport', () => {
    expect(dynIdleStart(null)).toBe(30)
    expect(dynIdleStart({ propInch: 5 })).toBe(30)
    expect(dynIdleStart({ propInch: 10 })).toBe(20)
    expect(dynIdleStart({ propInch: 7 })).toBe(21)
    expect(dynIdleStart({ propInch: 3 })).toBe(50)
    expect(dynIdleStart({ propInch: 1.6 })).toBe(94)
    expect(dynIdleStart({ propInch: 1.2 })).toBe(100)
    const log = { ...flight(), fieldNames: ['eRPM[0]'], sysConfig: { dynamic_idle_min_rpm: 0 } } as FlightLog
    const step = propwashSteps(log, 'free', { propInch: 10 }).find((s) => s.id === 'dynIdle')!
    expect(step.cli).toEqual(['set dyn_idle_min_rpm = 20', 'save'])
    expect(step.text).toBe('dynIdleSize')
    expect(step.values).toMatchObject({ v: 20, rpm: 2000, size: 10 })
  })

  it('turns D max on per firmware: D min on 4.x, D max since 2025.12, within the 25% step', () => {
    const v4 = { ...flight(), sysConfig: { 'Firmware revision': 'Betaflight 4.5.2 (024f8e13d) STM32F7X2', rollPID: [45, 80, 40, 0, 120], pitchPID: [47, 84, 46, 0, 125] } } as unknown as FlightLog
    expect(propwashSteps(v4, 'free').find((s) => s.id === 'dmax')!.cli).toEqual(['set d_min_roll = 32', 'set d_min_pitch = 37', 'save'])
    const v2025 = { ...flight(), sysConfig: { 'Firmware revision': 'Betaflight 2025.12.1 (85d201376) STM32F405', rollPID: [45, 80, 30, 30, 120], pitchPID: [47, 84, 34, 34, 125] } } as unknown as FlightLog
    const cli = propwashSteps(v2025, 'free').find((s) => s.id === 'dmax')!.cli!
    expect(cli).toEqual(['set d_max_roll = 37', 'set d_max_pitch = 42', 'save'])
    for (const c of parseSetLines(cli)) expect(Number(c.value) / 30).toBeLessThanOrEqual(1.25 * (c.name.endsWith('pitch') ? 34 / 30 : 1))
  })

  it('does not call working dynamic D «off» on Betaflight 4.x', () => {
    const on = { ...flight(), sysConfig: { 'Firmware revision': 'Betaflight 4.5.2 (024f8e13d) STM32F7X2', rollPID: [45, 80, 40, 30, 120], pitchPID: [47, 84, 46, 34, 125] } } as unknown as FlightLog
    expect(propwashSteps(on, 'free').map((s) => s.id)).not.toContain('dmax')
  })
})

