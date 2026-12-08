// Filter analysis on synthetic flights with a known answer: motor noise that follows the logged eRPM,
// a frame resonance at a fixed frequency, and gyro filters that remove a known share of it all.
import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { adviseFilters } from './filterAdvice'
import { analyseFilters } from './filterAnalysis'

interface Synth {
  /** Pole count used to make the noise; the header may claim another. */
  poles?: number
  headerPoles?: number
  resonanceHz?: number
  /** Throttle range (percent) where the resonance rings. */
  resonanceThr?: [number, number]
  /** The filters remove the resonance (a notch on it) or let it through scaled like the rest. */
  notched?: boolean
  /** Filtered = raw × this (amplitude): 0.1 = 20 dB. */
  filterGain?: number
  notchMaxHz?: number
}

function synthetic(o: Synth = {}): FlightLog {
  const { poles = 14, headerPoles = poles, resonanceHz = 180, resonanceThr = [20, 60], notched = false, filterGain = 0.1, notchMaxHz = 600 } = o
  const fs = 4000, seconds = 60, n = fs * seconds
  const cols: Record<string, Float32Array> = {}
  for (const c of ['gyroUnfilt[0]', 'gyroUnfilt[1]', 'gyroADC[0]', 'gyroADC[1]', 'axisD[0]', 'axisD[1]', 'rcCommand[3]', 'eRPM[0]', 'eRPM[1]', 'eRPM[2]', 'eRPM[3]', 'setpoint[0]']) cols[c] = new Float32Array(n)
  let phase = 0, seed = 11
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5)
  for (let i = 0; i < n; i++) {
    const t = i / fs
    // Throttle sweeps 10 → 90 → 10 % twice: every throttle bin gets data.
    const tri = (t / 15) % 2, thr = 10 + 80 * (tri < 1 ? tri : 2 - tri)
    const motorHz = 80 + 5 * thr
    phase += (2 * Math.PI * motorHz) / fs
    const motor = 20 * Math.sin(phase) + 8 * Math.sin(2 * phase)
    const ringing = thr >= resonanceThr[0] && thr <= resonanceThr[1] ? 15 * Math.sin(2 * Math.PI * resonanceHz * t) : 0
    for (const ax of [0, 1]) {
      const white = 2 * rnd()
      const raw = motor + ringing + white
      cols[`gyroUnfilt[${ax}]`][i] = raw
      cols[`gyroADC[${ax}]`][i] = filterGain * (motor + white + (notched ? 0 : ringing))
      cols[`axisD[${ax}]`][i] = 0.5 * cols[`gyroADC[${ax}]`][i]
    }
    cols['rcCommand[3]'][i] = 1000 + thr * 10
    const erpm = (motorHz * 60 * (poles / 2)) / 100
    for (const m of [0, 1, 2, 3]) cols[`eRPM[${m}]`][i] = erpm
  }
  return {
    index: 0, frames: n, durationS: seconds, sampleRateHz: fs, levelModeShare: 0, fieldNames: [...Object.keys(cols), 'motor[0]', 'motor[1]', 'motor[2]', 'motor[3]'], columns: cols,
    sysConfig: { motor_poles: headerPoles, dshot_bidir: 1, dynamic_idle_min_rpm: 30, dyn_notch_min_hz: 100, dyn_notch_max_hz: notchMaxHz, dyn_notch_count: 1, simplified_gyro_filter_multiplier: 100 },
  } as unknown as FlightLog
}

describe('filter analysis on synthetic flights with a known answer', () => {
  it('finds the frame resonance at its frequency and throttle range', () => {
    const a = analyseFilters(synthetic())
    expect(a.resonances).toHaveLength(1)
    expect(a.resonances[0].hz).toBeGreaterThan(170)
    expect(a.resonances[0].hz).toBeLessThan(190)
    expect(a.resonances[0].throttle[0]).toBeLessThanOrEqual(25)
    expect(a.resonances[0].throttle[1]).toBeGreaterThanOrEqual(55)
  }, 30000)

  it('measures how much the filters remove (filtered = raw / 10 → 20 dB)', () => {
    expect(analyseFilters(synthetic()).reductionDb).toBeCloseTo(20, 0)
  }, 30000)

  it('a resonance the filters remove is «handled»; one they let through is not', () => {
    const through = adviseFilters(synthetic(), analyseFilters(synthetic())).find((x) => x.kind === 'resonance')
    const notchedLog = synthetic({ notched: true })
    const removed = adviseFilters(notchedLog, analyseFilters(notchedLog)).find((x) => x.kind === 'resonance')
    expect(through).toMatchObject({ handled: false })
    expect(removed).toMatchObject({ handled: true })
  }, 60000)

  it('right pole count: RPM telemetry matches the motor noise', () => {
    expect(analyseFilters(synthetic()).rpmTelemetryMatches).toBe(true)
  }, 30000)

  it('wrong pole count in the header (12 instead of 14): mismatch is reported', () => {
    const log = synthetic({ headerPoles: 12 })
    const a = analyseFilters(log)
    expect(a.rpmTelemetryMatches).toBe(false)
    expect(adviseFilters(log, a).some((x) => x.kind === 'rpm-mismatch')).toBe(true)
  }, 30000)

  it('a resonance above the dynamic notch range: suggests raising dyn_notch_max_hz', () => {
    const log = synthetic({ resonanceHz: 700, notchMaxHz: 600 })
    const r = adviseFilters(log, analyseFilters(log)).find((x) => x.kind === 'resonance')
    expect(r).toMatchObject({ handled: false, fix: 'notch-max' })
    expect(r && 'cli' in r ? r.cli[0] : '').toMatch(/^set dyn_notch_max_hz = (8[5-9]0|900)$/)
  }, 30000)

  it('most raw vibration lies on the motor lines', () => {
    expect(analyseFilters(synthetic({ resonanceHz: 180, resonanceThr: [200, 200] })).motorShare).toBeGreaterThan(0.7)
  }, 30000)
})
