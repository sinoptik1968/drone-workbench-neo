import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseLog, type FlightLog } from './blackbox'
import type { FilterAnalysis } from './filterAnalysis'
import { advisePid, slidersOn } from './pidAdvice'
import { stepResponse, type StepMetrics, type StepResult } from './stepResponse'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

const acroLog = { sampleRateHz: 4000, columns: { 'setpoint[0]': new Float32Array(1), 'gyroUnfilt[0]': new Float32Array(1) }, levelModeShare: 0, sysConfig: { 'Firmware revision': 'Betaflight 2026.6.1 (6dbc4218f) STM32F405', rollPID: [68, 135, 41, 43, 170], pitchPID: [68, 135, 46, 48, 175] } } as unknown as FlightLog
const result = (axis: number, m: Partial<StepMetrics>, issues: StepResult['issues'] = []): StepResult => ({
  axis, step: new Float64Array(), dtMs: 0.25, windows: 30, issues,
  metrics: { steady: 1, peak: 1, peakMs: 30, overshootPct: 8, t50Ms: 10, t90Ms: 20, settleMs: 100, oscillations: 0, tailNoise: 0.01, ...m },
})

describe('PID advice', () => {
  it('overshoot → more D (and D max) by ~10%', () => {
    const [a] = advisePid(acroLog, [result(0, { overshootPct: 30, oscillations: 1 })])
    expect(a).toMatchObject({ kind: 'damping-low', cli: ['set d_roll = 45', 'set d_max_roll = 47'] })
  })

  it('bouncy response counts as low damping even with modest overshoot', () => {
    const [a] = advisePid(acroLog, [result(1, { overshootPct: 10, oscillations: 3 })])
    expect(a).toMatchObject({ kind: 'damping-low', axis: 1, cli: ['set d_pitch = 51', 'set d_max_pitch = 53'] })
  })

  it('flat response → a little more P', () => {
    const [a] = advisePid(acroLog, [result(0, { overshootPct: 1 })])
    expect(a).toMatchObject({ kind: 'can-sharpen', cli: ['set p_roll = 75'] })
  })

  it('good response → leave it', () => {
    expect(advisePid(acroLog, [result(0, { overshootPct: 8 })])[0].kind).toBe('pid-ok')
  })

  it('unreliable estimate gives no numbers', () => {
    expect(advisePid(acroLog, [result(0, { overshootPct: 30 }, ['poor-tracking-estimate'])])[0]).toMatchObject({ kind: 'unreliable' })
  })

  it('warns about D when the filters leave noise or a resonance', () => {
    const noisy = { filteredNoise: 1.6, resonances: [] } as unknown as FilterAnalysis
    const resonant = { filteredNoise: 0.5, resonances: [{ filteredProminenceDb: 4 }] } as unknown as FilterAnalysis
    const clean = { filteredNoise: 0.5, resonances: [{ filteredProminenceDb: 1 }] } as unknown as FilterAnalysis
    const d = (f: FilterAnalysis) => advisePid(acroLog, [result(0, { overshootPct: 30 })], f)[0]
    expect(d(noisy)).toMatchObject({ kind: 'damping-low', noiseWarning: true })
    expect(d(resonant)).toMatchObject({ noiseWarning: true })
    expect(d(clean)).toMatchObject({ noiseWarning: false })
  })

  it('Betaflight 4.5: D min is the base D, D is its maximum (public log values)', () => {
    const bf45 = { ...acroLog, sysConfig: { 'Firmware revision': 'Betaflight 4.5.1 (77d01ba3b) STM32F405', rollPID: [45, 80, 40, 30, 120] } } as unknown as FlightLog
    expect(advisePid(bf45, [result(0, { overshootPct: 30 })])[0]).toMatchObject({ kind: 'damping-low', cli: ['set d_min_roll = 33', 'set d_roll = 44'] })
  })

  it('wiggles of a slightly noisy estimate are not taken for ringing', () => {
    expect(advisePid(acroLog, [result(0, { overshootPct: 20, oscillations: 9, tailNoise: 0.033 })])[0]).toMatchObject({ kind: 'overshoot-moderate' })
    expect(advisePid(acroLog, [result(0, { overshootPct: 20, oscillations: 3, tailNoise: 0.01 })])[0]).toMatchObject({ kind: 'damping-low' })
  })

  it('15–25% is acceptable: no change, a note about feedforward', () => {
    expect(advisePid(acroLog, [result(0, { overshootPct: 22 })])[0]).toMatchObject({ kind: 'overshoot-moderate', severity: 'ok' })
    expect(advisePid(acroLog, [result(0, { overshootPct: 12 })])[0]).toMatchObject({ kind: 'pid-ok' })
  })

  it('overshoot with feedforward doing most of the work: lower feedforward, not more D', () => {
    const n = 4000, f = new Float32Array(n), p = new Float32Array(n), sp = new Float32Array(n)
    for (let i = 0; i < n; i++) { sp[i] = (i % 400) * 5; f[i] = 60; p[i] = 20 }
    const ffLog = { ...acroLog, sysConfig: { ...acroLog.sysConfig, ff_weight: [268, 293, 268] }, frames: n, columns: { ...acroLog.columns, 'axisF[0]': f, 'axisP[0]': p, 'setpoint[0]': sp } } as unknown as FlightLog
    expect(advisePid(ffLog, [result(0, { overshootPct: 47 })])[0]).toMatchObject({ kind: 'ff-overshoot', share: 3, ff: 268 })
  })

  it('a bounce with D already high against P: no more D, no numbers', () => {
    const hiD = { ...acroLog, sysConfig: { rollPID: [50, 90, 48, 0, 120] } } as unknown as FlightLog
    expect(advisePid(hiD, [result(0, { overshootPct: 30 })])[0]).toMatchObject({ kind: 'd-high', ratio: 0.96 })
  })

  it('yaw is never tuned', () => {
    expect(advisePid(acroLog, [result(2, { overshootPct: 40 })])).toEqual([])
  })
})

const HOVER = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-31.bbl', import.meta.url)

describe.skipIf(!existsSync(HOVER))('3.5" indoor ACRO hover log', () => {
  it('a gentle hover gives no PID change, only "unreliable" on roll and pitch', () => {
    const log = parseLog(new Uint8Array(readFileSync(HOVER)), 0)
    const advice = advisePid(log, [0, 1, 2].map((a) => stepResponse(log, a)))
    expect(advice.map((a) => a.kind)).toEqual(['unreliable', 'unreliable'])
  })
})

describe.skipIf(!existsSync(LOG))('3.5" outdoor log', () => {
  it('reads the response as PID-Analyzer does, and sees that roll is too noisy to judge', () => {
    const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
    const [roll, pitch] = [0, 1].map((a) => stepResponse(log, a))
    expect(roll.metrics!.overshootPct).toBeCloseTo(17.5, 0)
    expect(pitch.metrics!.overshootPct).toBeCloseTo(20.9, 0)
    expect(roll.issues).toContain('noisy-estimate')
    expect(advisePid(log, [roll, pitch]).map((a) => a.kind)).toEqual(['unreliable', 'overshoot-moderate'])
  })

  it('reads the slider settings from the header (sliders off on this drone)', () => {
    const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
    expect(log.sysConfig.simplified_pids_mode).toBe(0)
    expect(log.sysConfig.simplified_d_gain).toBe(100)
    expect(slidersOn(log)).toBe(false)
  })
})

describe('PID advice with Betaflight sliders', () => {
  const sliderLog = { ...acroLog, levelModeShare: 0, sysConfig: { ...acroLog.sysConfig, simplified_pids_mode: 1, simplified_d_gain: 100, simplified_pi_gain: 115 } } as unknown as FlightLog

  it('moves the D slider instead of setting D, and applies it', () => {
    const out = advisePid(sliderLog, [result(0, { overshootPct: 30 }), result(1, { overshootPct: 8 })])
    expect(out.find((a) => a.kind === 'damping-low')).toMatchObject({ cli: [] })
    expect(out.at(-1)).toMatchObject({ kind: 'slider-damping', from: 100, to: 110, cli: ['set simplified_d_gain = 110', 'simplified_tuning apply'] })
  })

  it('raises the P and I slider only when both axes are soft, on the 5-step grid', () => {
    expect(advisePid(sliderLog, [result(0, { overshootPct: 1 }), result(1, { overshootPct: 8 })]).some((a) => a.kind === 'slider-sharpen')).toBe(false)
    expect(advisePid(sliderLog, [result(0, { overshootPct: 1 }), result(1, { overshootPct: 2 })]).at(-1))
      .toMatchObject({ kind: 'slider-sharpen', from: 115, to: 125, cli: ['set simplified_pi_gain = 125', 'simplified_tuning apply'] })
  })

  it('keeps plain numbers when the sliders are off', () => {
    const off = { ...sliderLog, sysConfig: { ...sliderLog.sysConfig, simplified_pids_mode: 0 } } as FlightLog
    expect(advisePid(off, [result(0, { overshootPct: 30 })])[0]).toMatchObject({ kind: 'damping-low', cli: ['set d_roll = 45', 'set d_max_roll = 47'] })
  })
})

describe('PID advice only where the log can show it', () => {
  it('no setpoint in the log', () => {
    expect(advisePid({ ...acroLog, columns: {} } as FlightLog, [result(0, { overshootPct: 30 })])).toEqual([{ kind: 'no-setpoint', severity: 'warn' }])
  })
  it('250 Hz log is too coarse for the step response', () => {
    expect(advisePid({ ...acroLog, sampleRateHz: 250 } as FlightLog, [result(0, { overshootPct: 1 })])).toEqual([{ kind: 'low-rate', severity: 'warn', rateHz: 250 }])
  })
})
