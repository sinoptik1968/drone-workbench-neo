import { describe, expect, it } from 'vitest'
import { parseSetLines } from './cli'
import { failsafePlan, landingThrottle, parseFailsafe, parseModeRanges, sagPlan, sensorsFromStatus, throttleCurve } from './safety'

describe('autopilot safety', () => {
  it('reads failsafe, switches and sensors as Betaflight sends them', () => {
    // delay 15, landing 60 s, throttle 1000, switch mode 0, low delay 100, procedure DROP (1)
    expect(parseFailsafe(new Uint8Array([15, 60, 0xe8, 0x03, 0, 100, 0, 1, 1]))).toEqual({ delay: 15, landingTime: 60, throttle: 1000, procedure: 'DROP' })
    // ARM on AUX1 1700–2100, ALTHOLD on AUX3 1300–1700, an empty slot, an unknown mode.
    const ranges = parseModeRanges(new Uint8Array([0, 0, 32, 48, 3, 2, 16, 32, 0, 0, 0, 0, 13, 4, 0, 48]))
    expect(ranges).toEqual([{ mode: 'ARM', aux: 1, fromUs: 1700, toUs: 2100 }, { mode: 'ALTHOLD', aux: 3, fromUs: 1300, toUs: 1700 }])
    expect(sensorsFromStatus(new Uint8Array([0, 0, 0, 0, 0b100011, 0]))).toEqual({ baro: true, mag: false, gps: false })
  })

  it('follows the throttle curve through the hover point', () => {
    const f = throttleCurve(50, 28, 0)
    expect(f(0)).toBeCloseTo(0, 3)
    // The firmware interpolates a 12-point table, so the hover point itself comes out within a couple of percent.
    expect(Math.abs(f(0.5) - 0.28)).toBeLessThan(0.03)
    expect(f(1)).toBeCloseTo(1, 3)
    expect(throttleCurve(50, 50, 0)(0.3)).toBeCloseTo(0.3, 2)
  })

  it('puts the landing throttle a little under hover on the stick scale', () => {
    // Curve with the hover point at the stick centre: hover 1280 lands a bit under the centre.
    const centred = landingThrottle(1280, { thrMid: 50, thrHover: 28, thrExpo: 0 })!
    expect(centred).toBeGreaterThan(1400)
    expect(centred).toBeLessThan(1525)
    expect(throttleCurve(50, 28, 0)((centred - 1050) / 950)).toBeCloseTo(0.24, 1)
    // Straight curve (older firmware): hover 1350 → 31% → about 1345 µs.
    expect(landingThrottle(1350, { thrMid: 50, thrHover: null, thrExpo: 0 })).toBe(1345)
    expect(landingThrottle(1350, { thrMid: 50, thrHover: null, thrExpo: 20 })).toBeNull()
  })

  it('proposes landing instead of drop, and sag compensation, in writable lines', () => {
    const now = { delay: 15, landingTime: 60, throttle: 1000, procedure: 'DROP' as const }
    const plan = failsafePlan(now, 1345)
    expect(plan.cli).toEqual(['set failsafe_procedure = AUTO-LAND', 'set failsafe_throttle = 1345', 'save'])
    expect(parseSetLines(plan.cli)).toHaveLength(2)
    expect(failsafePlan({ ...now, procedure: 'AUTO-LAND', throttle: 1340 }, 1345).cli).toEqual([])
    expect(sagPlan(0)).toEqual(['set vbat_sag_compensation = 100', 'save'])
    expect(parseSetLines(sagPlan(0))).toHaveLength(1)
    expect(sagPlan(100)).toEqual([])
  })
})
