// A log the card could not keep up with (4 kHz on an old SD card, Nov 2026): most frames corrupt. The few that
// are left look like broadband noise; the app once read them as «noisy» and tightened the gyro filter twice.
import { describe, expect, it } from 'vitest'
import { DAMAGED_SHARE, isDamaged, type FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import { adviseFilters } from './filterAdvice'
import type { FilterAnalysis } from './filterAnalysis'
import { advisePid } from './pidAdvice'
import { findPropwash } from './propwash'
import { stickSteps } from './sticks'
import { summarise } from './summary'
import { tuneSteps } from './tuning'

const n = 40000
const col = () => new Float32Array(n)
const log = (corruptShare: number, rate = 4065, denom = 1) => ({
  index: 0, frames: n, durationS: n / rate, sampleRateHz: rate, levelModeShare: 0, corruptShare,
  fieldNames: ['time', 'motor[0]', 'motor[1]', 'motor[2]', 'motor[3]'],
  sysConfig: { 'Firmware revision': 'Betaflight 2026.6.2', frameIntervalPDenom: denom, dshot_bidir: 1, simplified_gyro_filter_multiplier: 60, dynamic_idle_min_rpm: 15 },
  columns: Object.fromEntries(['time', 'rcCommand[3]', 'setpoint[0]', 'setpoint[1]', 'setpoint[2]', 'gyroADC[0]', 'gyroADC[1]', 'gyroADC[2]', 'gyroUnfilt[0]'].map((k) => [k, col()])),
}) as unknown as FlightLog
const noisy = { filteredNoise: 14.9, rawNoise: 25, rpmTelemetryMatches: true, resonances: [], throttleBinsChecked: 8, motorShare: 0.3 } as unknown as FilterAnalysis

describe('damaged log', () => {
  it('more than 5 % corrupt frames is damaged; healthy logs are not', () => {
    expect(isDamaged(log(0.6))).toBe(true)
    expect(isDamaged(log(0.0001))).toBe(false)
    expect(isDamaged({})).toBe(false)
    expect(DAMAGED_SHARE).toBe(0.05)
  })

  it('no filter advice from the scraps: one step, log at half the rate', () => {
    const a = adviseFilters(log(0.6), noisy)
    expect(a).toEqual([{ kind: 'damaged', severity: 'warn', sharePct: 60, rateHz: 4065, cli: ['set blackbox_sample_rate = 1/2'] }])
    expect(parseSetLines(['set blackbox_sample_rate = 1/2'])).toEqual([{ name: 'blackbox_sample_rate', value: '1/2' }])
  })

  it('at a low logging rate only a faster card helps: no button', () => {
    expect(adviseFilters(log(0.3, 1016, 4), noisy)).toMatchObject([{ kind: 'damaged', cli: [] }])
  })

  it('no PID, fine tuning, sticks or propwash verdicts either', () => {
    expect(advisePid(log(0.6), [])).toEqual([{ kind: 'damaged', severity: 'warn', share: 0.6 }])
    expect(tuneSteps(log(0.6))).toEqual([])
    expect(stickSteps(log(0.6))).toEqual([])
    expect(findPropwash(log(0.6))).toBeNull()
  })

  it('the summary has the logging rate as the only next step', () => {
    const s = summarise(log(0.6))
    expect(s.next?.text).toMatchObject({ kind: 'filter', advice: { kind: 'damaged' } })
    expect(s.next?.cli).toEqual(['set blackbox_sample_rate = 1/2', 'save'])
    expect([...s.later, ...s.ok, ...s.fly]).toEqual([])
  })
})
