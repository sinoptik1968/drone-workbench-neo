import { describe, expect, it } from 'vitest'
import { parseSetLines } from './cli'
import { parseThrottle, throttleAt, throttleCli, throttleFromLog, type ThrottleSettings } from './throttle'
import type { FlightLog } from './blackbox'

// MSP_RC_TUNING of the 10" quad (Betaflight 2026.6, API 1.48): thr_mid 50, thr_expo 0, thr_hover 28, limit OFF/100.
const RC = new Uint8Array([7, 30, 40, 40, 30, 0, 50, 0, 0, 0, 30, 7, 7, 30, 0, 100, 0xce, 7, 0xce, 7, 0xce, 7, 3, 28])
const S = (o: Partial<ThrottleSettings> = {}): ThrottleSettings => ({ mid: 50, expo: 0, hover: 28, limitType: 'OFF', limitPct: 100, ...o })

describe('throttle', () => {
  it('reads thr_mid, thr_expo, thr_hover and the limit from MSP_RC_TUNING', () => {
    expect(parseThrottle(RC)).toEqual(S())
    expect(parseThrottle(RC.subarray(0, 23))?.hover).toBeNull()
    expect(parseThrottle(new Uint8Array([7, 30, 40, 40, 30, 0, 45, 20, 0, 0, 30, 7, 7, 30, 2, 80]))).toEqual({ mid: 45, expo: 20, hover: null, limitType: 'CLIP', limitPct: 80 })
  })

  it('reads them from the log header', () => {
    const log = { sysConfig: { thrMid: 50, thrExpo: 10, thr_hover: 30, throttle_limit_type: 1, throttle_limit_percent: 90 } } as unknown as FlightLog
    expect(throttleFromLog(log)).toEqual({ mid: 50, expo: 10, hover: 30, limitType: 'SCALE', limitPct: 90 })
    expect(throttleFromLog({ sysConfig: {} } as unknown as FlightLog)).toBeNull()
  })

  it('puts the hover throttle at the stick centre and reaches 0 and 100 %', () => {
    const s = S()
    expect(throttleAt(s, 0)).toBeCloseTo(0, 2)
    // Betaflight keeps a 12-point table: between its points the centre lands within ~2 % of thr_hover.
    expect(Math.abs(throttleAt(s, 0.5) - 0.28)).toBeLessThan(0.025)
    expect(throttleAt(s, 1)).toBeCloseTo(1, 2)
    // Monotonic: more stick is never less throttle.
    for (let i = 1; i <= 100; i++) expect(throttleAt(s, i / 100)).toBeGreaterThanOrEqual(throttleAt(s, (i - 1) / 100) - 1e-9)
  })

  it('old firmware curve: straight line without expo, flatter around the middle with it', () => {
    const lin = S({ hover: null })
    expect(throttleAt(lin, 0.3)).toBeCloseTo(0.3, 5)
    const ex = S({ hover: null, expo: 50 })
    expect(throttleAt(ex, 0.5)).toBeCloseTo(0.5, 5)
    expect(throttleAt(ex, 0.6)).toBeLessThan(0.6)
    expect(throttleAt(ex, 1)).toBeCloseTo(1, 5)
  })

  it('throttle limit: scale squeezes, clip cuts', () => {
    expect(throttleAt(S({ limitType: 'SCALE', limitPct: 80 }), 1)).toBeCloseTo(0.8, 2)
    expect(throttleAt(S({ limitType: 'CLIP', limitPct: 80 }), 1)).toBeCloseTo(0.8, 2)
    expect(throttleAt(S({ limitType: 'CLIP', limitPct: 80 }), 0.5)).toBeCloseTo(throttleAt(S(), 0.5), 5)
    expect(throttleAt(S({ limitType: 'SCALE', limitPct: 80 }), 0.5)).toBeCloseTo(throttleAt(S(), 0.5) * 0.8, 5)
  })

  it('CLI: only what changed, accepted by the writer', () => {
    expect(throttleCli(S(), S())).toEqual([])
    const cli = throttleCli(S(), S({ hover: 35, expo: 20, limitType: 'SCALE', limitPct: 85 }))
    expect(cli).toEqual(['set thr_hover = 35', 'set thr_expo = 20', 'set throttle_limit_type = SCALE', 'set throttle_limit_percent = 85', 'save'])
    expect(() => parseSetLines(cli)).not.toThrow()
    // No thr_hover on firmware without it.
    expect(throttleCli(S({ hover: null }), S({ hover: null, mid: 45 }))).toEqual(['set thr_mid = 45', 'save'])
  })
})
