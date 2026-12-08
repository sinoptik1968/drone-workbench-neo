// Shake with the sticks still: what a quad that is not tuned yet shows in any calm flight, no hard stick moves
// needed. While the quad is in the air and the sticks barely move, whatever the gyro does apart from the sticks is
// the quad's own movement. A steady peak there (20–150 Hz) is a shake; comparing the P and D terms at that
// frequency tells which term drives it, and the advice is one small step down for that term on that axis.
//
// Found on his 10" (Nov 2026): pitch shook at 53–56 Hz at every throttle, strongest around hover, the D term three
// times the P term there, roll calm — and it weakened when the gains came down (sag compensation).
import type { FlightLog } from './blackbox'
import { fft, hann } from './fft'

/** Sticks within this of centre (deg/s of setpoint) count as still. */
const CALM_DPS = 15
/** In the air: throttle above this (rcCommand). */
const AIRBORNE = 1100
/** Shake band (Hz): below it are the pilot's own corrections and wind, above it filter territory. */
const BAND: [number, number] = [20, 150]
/** Seconds of calm flight needed. */
export const SHAKE_MIN_S = 3
/** Shake strength (deg/s, in the peak's band) worth a step. A tuned quad stays near 1–3. */
export const SHAKE_DPS = 4
/** A term drives the shake when it is this much larger than the other at the shake's frequency. */
const DRIVES = 1.5

export interface AxisShake {
  axis: number
  /** Peak frequency, Hz. */
  hz: number
  /** Strength of the shake around the peak (deg/s). */
  dps: number
  /** P and D term sizes at that frequency (same units, compared with each other). */
  p: number
  d: number
  by: 'D' | 'P' | '?'
  calmS: number
}

/** Largest power of two not above n. */
const pow2 = (n: number) => 2 ** Math.floor(Math.log2(Math.max(2, n)))

/**
 * Shake of roll and pitch while the sticks are still. Null for an axis without enough calm flight or without the
 * fields (setpoint, gyro, P and D terms).
 */
export function findShake(log: FlightLog): (AxisShake | null)[] {
  const c = log.columns, fs = log.sampleRateHz, n = log.frames
  const thr = c['rcCommand[3]']
  const sp = [0, 1].map((a) => c[`setpoint[${a}]`]), gy = [0, 1].map((a) => c[`gyroADC[${a}]`])
  const pt = [0, 1].map((a) => c[`axisP[${a}]`]), dt = [0, 1].map((a) => c[`axisD[${a}]`])
  if (!thr || !(fs > 0) || sp.some((x) => !x) || gy.some((x) => !x)) return [null, null]
  const N = pow2(fs) // about one second
  if (N < 256 || n < N) return [null, null]
  const win = hann(N)
  const half = N / 2
  const bins = { lo: Math.ceil((BAND[0] * N) / fs), hi: Math.min(half - 1, Math.floor((BAND[1] * N) / fs)) }
  // Calm windows (half-overlapping): in the air, both sticks still.
  const starts: number[] = []
  for (let s = 0; s + N <= n; s += half) {
    let ok = true
    for (let i = s; i < s + N && ok; i += 4) {
      if (thr[i] < AIRBORNE || Math.abs(sp[0][i]) > CALM_DPS || Math.abs(sp[1][i]) > CALM_DPS) ok = false
    }
    if (ok) starts.push(s)
  }
  const calmS = Math.round(((starts.length + 1) * half) / fs * 10) / 10
  if (!starts.length || calmS < SHAKE_MIN_S) return [null, null]

  const re = new Float64Array(N), im = new Float64Array(N)
  const power = (get: (i: number) => number, out: Float64Array) => {
    for (const s of starts) {
      let mean = 0
      for (let i = 0; i < N; i++) mean += get(s + i)
      mean /= N
      for (let i = 0; i < N; i++) { re[i] = (get(s + i) - mean) * win[i]; im[i] = 0 }
      fft(re, im)
      for (let k = 0; k < half; k++) out[k] += re[k] * re[k] + im[k] * im[k]
    }
    for (let k = 0; k < half; k++) out[k] /= starts.length
  }
  // Window power: a band's share of the signal's variance (Parseval, Hann window).
  let w2 = 0
  for (let i = 0; i < N; i++) w2 += win[i] * win[i]
  const rms = (p: Float64Array, k0: number, k1: number) => {
    let sum = 0
    for (let k = Math.max(1, k0); k <= Math.min(half - 1, k1); k++) sum += p[k]
    return Math.sqrt((2 * sum) / (N * w2))
  }

  return [0, 1].map((a) => {
    const err = new Float64Array(half)
    power((i) => gy[a][i] - sp[a][i], err)
    // Peak of a slightly smoothed spectrum, so one stray bin cannot win.
    let best = -1, bestV = -1
    for (let k = bins.lo; k <= bins.hi; k++) {
      const v = (err[k - 1] ?? 0) + err[k] + (err[k + 1] ?? 0)
      if (v > bestV) { bestV = v; best = k }
    }
    if (best < 0) return null
    const span = Math.max(1, Math.round((3 * N) / fs)) // ±3 Hz around the peak
    const dps = rms(err, best - span, best + span)
    let p = 0, d = 0
    if (pt[a] && dt[a]) {
      const pp = new Float64Array(half), dp = new Float64Array(half)
      power((i) => pt[a][i], pp)
      power((i) => dt[a][i], dp)
      p = rms(pp, best - span, best + span)
      d = rms(dp, best - span, best + span)
    }
    const by: AxisShake['by'] = d > p * DRIVES ? 'D' : p > d * DRIVES ? 'P' : '?'
    const r1 = (x: number) => Math.round(x * 10) / 10
    return { axis: a, hz: r1((best * fs) / N), dps: r1(dps), p: r1(p), d: r1(d), by, calmS }
  })
}

/** Shakes strong enough to act on. */
export const shaking = (s: AxisShake | null): s is AxisShake => !!s && s.dps >= SHAKE_DPS
