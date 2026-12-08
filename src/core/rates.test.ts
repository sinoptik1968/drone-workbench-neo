import { describe, expect, it } from 'vitest'
import { convert, convertAxis, DEFAULTS, editCli, maxRate, rateAt } from './rates'

describe('rates editor', () => {
  it('follows Betaflight curves', () => {
    // Betaflight defaults: rc 1.00, super 0.70 → 667 °/s; ACTUAL 70/670.
    expect(maxRate('BETAFLIGHT', DEFAULTS.BETAFLIGHT.roll)).toBe(667)
    expect(maxRate('ACTUAL', DEFAULTS.ACTUAL.roll)).toBe(670)
    expect(rateAt('ACTUAL', { rc: 7, srate: 67, expo: 0 }, 0.5)).toBeCloseTo(185, 0)
    expect(maxRate('BETAFLIGHT', { rc: 255, srate: 100, expo: 0 })).toBe(1998)
  })

  it('converts between types keeping the curve close', () => {
    const bf = { rc: 120, srate: 75, expo: 20 }
    const act = convertAxis('BETAFLIGHT', bf, 'ACTUAL')
    expect(Math.abs(maxRate('ACTUAL', act) - maxRate('BETAFLIGHT', bf))).toBeLessThanOrEqual(10)
    const back = convertAxis('ACTUAL', act, 'BETAFLIGHT')
    for (const s of [0.25, 0.5, 0.75, 1]) {
      expect(Math.abs(rateAt('BETAFLIGHT', back, s) - rateAt('BETAFLIGHT', bf, s))).toBeLessThan(40)
    }
    const all = convert('ACTUAL', DEFAULTS.ACTUAL, 'BETAFLIGHT')
    expect(Math.abs(maxRate('BETAFLIGHT', all.yaw) - 670)).toBeLessThanOrEqual(15)
    expect(Math.abs(rateAt('BETAFLIGHT', all.yaw, 0.5) - rateAt('ACTUAL', DEFAULTS.ACTUAL.yaw, 0.5))).toBeLessThan(40)
  })

  it('writes only what changed, and the type when it changes', () => {
    const now = DEFAULTS.ACTUAL
    const edit = { ...now, roll: { rc: 8, srate: 67, expo: 0 } }
    expect(editCli('ACTUAL', now, 'ACTUAL', edit)).toEqual(['set roll_rc_rate = 8', 'save'])
    expect(editCli('ACTUAL', now, 'ACTUAL', now)).toEqual([])
    const sw = editCli('ACTUAL', now, 'BETAFLIGHT', DEFAULTS.BETAFLIGHT)
    expect(sw[0]).toBe('set rates_type = BETAFLIGHT')
    expect(sw).toHaveLength(11)
  })
})
