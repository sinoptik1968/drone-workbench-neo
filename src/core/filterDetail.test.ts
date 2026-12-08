import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import type { FilterAnalysis } from './filterAnalysis'
import { dtermSliderCli, filterDetails, gyroDelayMs, lowMotorHz } from './filterDetail'

/** 30 s at 1 kHz: raw gyro is stick motion plus noise, the filtered gyro the same `delay` samples later. */
function flight(sys: Record<string, unknown> = {}, delay = 3, idleErpm = 420, fs = 1000): FlightLog {
  const n = 30 * fs
  let seed = 11
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5)
  const cols: Record<string, Float32Array> = { time: new Float32Array(n), 'rcCommand[3]': new Float32Array(n) }
  for (const a of [0, 1]) {
    const raw = new Float32Array(n), filt = new Float32Array(n)
    for (let i = 0; i < n; i++) raw[i] = 200 * Math.sin((2 * Math.PI * (1.3 + a) * i) / fs) + 50 * Math.sin((2 * Math.PI * 7 * i) / fs) + rand() * 20
    for (let i = delay; i < n; i++) filt[i] = raw[i - delay]
    cols[`gyroUnfilt[${a}]`] = raw; cols[`gyroADC[${a}]`] = filt
  }
  for (let m = 0; m < 4; m++) {
    const e = new Float32Array(n)
    // eRPM/100: idle at `idleErpm` (14 poles: 420 → 100 Hz), most of the flight four times faster.
    for (let i = 0; i < n; i++) e[i] = i % 5000 < 1000 ? idleErpm : idleErpm * 4
    cols[`eRPM[${m}]`] = e
  }
  for (let i = 0; i < n; i++) { cols.time[i] = (i * 1e6) / fs; cols['rcCommand[3]'][i] = 1400 }
  return {
    index: 0, fieldNames: [], frames: n, durationS: 30, sampleRateHz: fs, levelModeShare: 0, columns: cols,
    sysConfig: { motor_poles: 14, dshot_bidir: 1, simplified_dterm_filter: 1, simplified_dterm_filter_multiplier: 100, dyn_notch_count: 3, gyro_rpm_notch_harmonics: 3, gyro_rpm_notch_min: 100, ...sys },
  } as unknown as FlightLog
}

/** Filtered spectrum: flat, with a motor at 100 Hz and `left` dB still standing at each harmonic. */
function analysis(o: { dterm?: number; noise?: number; rpm?: boolean | null; left?: number[]; resonance?: number } = {}): FilterAnalysis {
  const { dterm = 4, noise = 1.5, rpm = true, left = [0, 0, 0], resonance } = o
  const freqs = Float64Array.from({ length: 501 }, (_, k) => k)
  const row = () => { const r = new Float64Array(501); left.forEach((db, h) => { for (let j = -1; j <= 1; j++) r[(h + 1) * 100 + j] = db }); return r }
  const bins = 10
  return {
    rawNoise: 10, filteredNoise: noise, dtermNoise: dterm, reductionDb: 20, motorShare: 0.5, rpmTelemetryMatches: rpm,
    resonances: resonance === undefined ? [] : [{ hz: 220, throttle: [30, 60], prominenceDb: 10, filteredProminenceDb: resonance, binsSeen: 6, binsChecked: 10 }],
    filteredBands: [], throttleBinsChecked: bins,
    spectra: { filtered: { freqs, throttle: Array.from({ length: bins }, (_, b) => 15 + b * 8), db: Array.from({ length: bins }, row), motorHz: new Array(bins).fill(100), windows: new Array(bins).fill(20) } },
  } as unknown as FilterAnalysis
}

const step = (log: FlightLog, a: FilterAnalysis, check: string) => filterDetails(log, a).find((s) => s.check === check)

describe('filter details', () => {
  it('measures how late the filtered gyro is', () => {
    expect(gyroDelayMs(flight({}, 3))).toBeCloseTo(3, 0)
    expect(gyroDelayMs(flight({}, 0))).toBe(0)
  })

  it('finds the slowest motor speed in the air', () => {
    expect(lowMotorHz(flight())).toBe(100)
  })

  it('scales the D-term filters like Betaflight\'s slider', () => {
    expect(dtermSliderCli(80)).toEqual(['set simplified_dterm_filter_multiplier = 80', 'set dterm_lpf1_static_hz = 60', 'set dterm_lpf1_dyn_min_hz = 60', 'set dterm_lpf1_dyn_max_hz = 120', 'set dterm_lpf2_static_hz = 120'])
  })

  it('filters D more when it is noisy, less when it is clean, up to 1.5', () => {
    expect(step(flight(), analysis({ dterm: 12 }), 'dterm')!.cli![0]).toBe('set simplified_dterm_filter_multiplier = 90')
    expect(step(flight(), analysis({ dterm: 1, noise: 0.5 }), 'dterm')!.cli![0]).toBe('set simplified_dterm_filter_multiplier = 110')
    expect(step(flight({ simplified_dterm_filter_multiplier: 150 }), analysis({ dterm: 1, noise: 0.5 }), 'dterm')!.verdict).toBe('ok')
    expect(step(flight(), analysis({ dterm: 4 }), 'dterm')!.verdict).toBe('ok')
  })

  it('drops a dynamic notch beside a working RPM filter, unless a resonance still needs it', () => {
    expect(step(flight(), analysis(), 'notch')!.cli).toEqual(['set dyn_notch_count = 2', 'save'])
    expect(step(flight(), analysis({ resonance: 6 }), 'notch')!.variant).toBe('needed')
    expect(step(flight({ dyn_notch_count: 1 }), analysis(), 'notch')!.verdict).toBe('ok')
    expect(step(flight({ dyn_notch_count: 1 }), analysis({ resonance: 6 }), 'notch')).toBeUndefined()
    // RPM telemetry not confirmed: the notch stays.
    expect(step(flight(), analysis({ rpm: null }), 'notch')).toBeUndefined()
  })

  it('adds an RPM harmonic only for a motor line that is still there', () => {
    expect(step(flight({ gyro_rpm_notch_harmonics: 2 }), analysis({ left: [0, 0, 6] }), 'harmonics')!.cli).toEqual(['set rpm_filter_harmonics = 3', 'save'])
    expect(step(flight({ gyro_rpm_notch_harmonics: 2 }), analysis(), 'harmonics')!.verdict).toBe('ok')
    expect(step(flight(), analysis({ left: [6, 0, 0] }), 'harmonics')!.variant).toBe('left')
  })

  it('lowers the RPM filter floor when motors idle below it, not under 70 Hz', () => {
    expect(step(flight({ gyro_rpm_notch_min: 150 }), analysis(), 'rpmMin')!.cli).toEqual(['set rpm_filter_min_hz = 90', 'save'])
    expect(step(flight({ gyro_rpm_notch_min: 150 }, 3, 126), analysis(), 'rpmMin')!.cli).toEqual(['set rpm_filter_min_hz = 70', 'save'])
    expect(step(flight(), analysis(), 'rpmMin')!.verdict).toBe('ok')
  })

  it('writes only allowed values', () => {
    for (const s of filterDetails(flight({ gyro_rpm_notch_harmonics: 2, gyro_rpm_notch_min: 150 }), analysis({ dterm: 12, left: [0, 0, 6] }))) parseSetLines(s.cli ?? [])
  })
})
