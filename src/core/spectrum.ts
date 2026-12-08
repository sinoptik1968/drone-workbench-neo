import type { FlightLog } from './blackbox'
import { fft, hann } from './fft'

export interface ThrottleSpectrum {
  /** Frequency of each column, Hz. */
  freqs: Float64Array
  /** Centre of each throttle bin, percent. */
  throttle: number[]
  /** power[bin][freq] in dB; NaN where the bin had no data. */
  db: Float64Array[]
  /** Mean motor fundamental (mechanical Hz) per throttle bin, NaN without RPM telemetry. */
  motorHz: number[]
  windows: number[]
}

export interface SpectrumOptions {
  nfft?: number
  bins?: number
}

/** Motor mechanical rotation frequency from logged eRPM/100 values. */
export function erpmToHz(erpmDiv100: number, poles: number): number {
  return (erpmDiv100 * 100) / (poles / 2) / 60
}

/** Throttle percent 0..100 from rcCommand[3] (1000..2000). */
function throttlePercent(log: FlightLog, i: number): number {
  // A log without the throttle column (some debug logs) is treated as one mid-throttle bin.
  const thr = log.columns['rcCommand[3]']
  if (!thr) return 50
  const t = thr[i]
  return Math.min(100, Math.max(0, (t - 1000) / 10))
}

/**
 * Average power spectrum of the given channels, grouped by throttle.
 * Hann window, 75% overlap; power summed across channels, averaged per bin.
 */
export function throttleSpectrum(log: FlightLog, channels: string[], opts: SpectrumOptions = {}): ThrottleSpectrum {
  const nfft = opts.nfft ?? 512
  const bins = opts.bins ?? 25
  const fs = log.sampleRateHz
  const half = nfft / 2 + 1
  const freqs = new Float64Array(half).map((_, k) => (k * fs) / nfft)
  const sum = Array.from({ length: bins }, () => new Float64Array(half))
  const windows = new Array(bins).fill(0)
  const motorSum = new Array(bins).fill(0)
  const motorCount = new Array(bins).fill(0)
  const win = hann(nfft)
  const re = new Float64Array(nfft), im = new Float64Array(nfft)
  const data = channels.map((c) => log.columns[c]).filter(Boolean)
  const poles = Number(log.sysConfig.motor_poles) || 14
  const erpm = [0, 1, 2, 3].map((i) => log.columns[`eRPM[${i}]`]).filter(Boolean)

  for (let start = 0; start + nfft <= log.frames; start += nfft >> 2) {
    let thr = 0
    for (let i = start; i < start + nfft; i += 16) thr += throttlePercent(log, i)
    thr /= nfft / 16
    const bin = Math.min(bins - 1, Math.floor((thr / 100) * bins))
    for (const ch of data) {
      let mean = 0
      for (let i = 0; i < nfft; i++) mean += ch[start + i]
      mean /= nfft
      for (let i = 0; i < nfft; i++) { re[i] = (ch[start + i] - mean) * win[i]; im[i] = 0 }
      fft(re, im)
      const row = sum[bin]
      for (let k = 0; k < half; k++) row[k] += re[k] * re[k] + im[k] * im[k]
    }
    windows[bin]++
    if (erpm.length) {
      let m = 0
      for (const col of erpm) for (let i = start; i < start + nfft; i += 32) m += col[i]
      motorSum[bin] += erpmToHz(m / (erpm.length * (nfft / 32)), poles)
      motorCount[bin]++
    }
  }

  const db = sum.map((row, b) => row.map((p) => (windows[b] ? 10 * Math.log10(p / windows[b] + 1e-3) : NaN)))
  return {
    freqs,
    throttle: Array.from({ length: bins }, (_, b) => ((b + 0.5) * 100) / bins),
    db,
    motorHz: motorSum.map((s, b) => (motorCount[b] ? s / motorCount[b] : NaN)),
    windows,
  }
}

/** Frequency of the strongest raw-gyro line per throttle bin within a band; used to locate motor noise. */
export function peakPerBin(spec: ThrottleSpectrum, minHz = 60): number[] {
  return spec.db.map((row) => {
    let best = NaN, bestDb = -Infinity
    for (let k = 0; k < row.length; k++) {
      if (spec.freqs[k] < minHz || !(row[k] > bestDb)) continue
      bestDb = row[k]; best = spec.freqs[k]
    }
    return best
  })
}
