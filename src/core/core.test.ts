import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { countLogs, parseLog } from './blackbox'
import { fft, hann } from './fft'
import { erpmToHz, peakPerBin, throttleSpectrum } from './spectrum'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

describe('fft', () => {
  it('finds a pure tone at the right bin', () => {
    const n = 256, re = new Float64Array(n), im = new Float64Array(n)
    for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 20 * i) / n)
    fft(re, im)
    const mag = Array.from(re.slice(0, n / 2), (r, k) => Math.hypot(r, im[k]))
    expect(mag.indexOf(Math.max(...mag))).toBe(20)
  })

  it('hann window is zero at start and one in the middle', () => {
    const w = hann(8)
    expect(w[0]).toBe(0)
    expect(w[4]).toBeCloseTo(1)
  })
})

describe('erpmToHz', () => {
  it('converts logged eRPM/100 to mechanical Hz', () => {
    // 14 poles: 210 * 100 eRPM / 7 pole pairs = 3000 rpm = 50 Hz
    expect(erpmToHz(210, 14)).toBeCloseTo(50)
  })
})

describe.skipIf(!existsSync(LOG))('3.5" flash log', () => {
  const bytes = new Uint8Array(readFileSync(LOG))
  const log = parseLog(bytes, 0)

  it('matches the reference decoder', () => {
    expect(countLogs(bytes)).toBe(1)
    // blackbox_decode reported 239234 frames over 59.38 s at ~4028 Hz
    expect(Math.abs(log.frames - 239234)).toBeLessThan(50)
    expect(log.durationS).toBeCloseTo(59.38, 1)
    expect(log.sampleRateHz).toBeGreaterThan(4000)
    expect(log.sampleRateHz).toBeLessThan(4060)
    expect(log.sysConfig.motor_poles).toBe(14)
    // ACRO: the pilot has only ARM set up, and the mode field holds just the ARM bit (1).
    expect(log.levelModeShare).toBe(0)
  })

  // Below ~55% throttle this quad has a fixed ~315-340 Hz line that outweighs the motors (likely a frame resonance).
  it('raw gyro noise follows the motor RPM line at high throttle', () => {
    const spec = throttleSpectrum(log, ['gyroUnfilt[0]', 'gyroUnfilt[1]'])
    const peaks = peakPerBin(spec, 80)
    const checked = spec.throttle
      .map((thr, b) => ({ thr, peak: peaks[b], motor: spec.motorHz[b], n: spec.windows[b] }))
      .filter((r) => r.thr > 55 && r.n >= 10)
    expect(checked.length).toBeGreaterThan(5)
    for (const r of checked) expect(Math.abs(r.peak - r.motor) / r.motor).toBeLessThan(0.15)
  })

  it('shows a fixed line near 320 Hz at low and mid throttle', () => {
    const spec = throttleSpectrum(log, ['gyroUnfilt[0]', 'gyroUnfilt[1]'])
    const peaks = peakPerBin(spec, 80)
    const fixed = spec.throttle.filter((thr, b) => thr > 25 && thr < 55 && peaks[b] > 300 && peaks[b] < 350)
    expect(fixed.length).toBeGreaterThanOrEqual(4)
  })
})
