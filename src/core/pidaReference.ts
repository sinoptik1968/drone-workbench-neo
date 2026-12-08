// Reference only (tests and the corpus run, never the app): the step response exactly as PID-Analyzer
// (Plasmatree, Trace class) computes it, to check our own method against it on real logs.
//  - 1 s windows, 16× overlap, numpy Hann window on input and gyro;
//  - Wiener deconvolution whose noise term lets through only what lies below 25 Hz;
//  - cumulative sum → step response over 0.5 s;
//  - windows with peak input ≤ 20 °/s ignored; the shown curve uses windows with peak input ≤ 500 °/s;
//  - «most common trace»: per time sample a 1000-bin histogram over −1.5…3.5, Gaussian-smoothed (σ 7 bins),
//    each column normalised, averaged with weights hist².
// Differences: the input is the logged setpoint (PID-Analyzer rebuilds it from the P term) and the FFT is padded
// to a power of two (PID-Analyzer pads to a multiple of 1024).
import type { FlightLog } from './blackbox'
import { fft } from './fft'

const FRAME_S = 1, RESP_S = 0.5, CUT_HZ = 25, SUPERPOS = 16, HIGH_INPUT = 500, LOW_INPUT = 20
const VBINS = 1000, VMIN = -1.5, VMAX = 3.5

function nextPow2(n: number) { let p = 1; while (p < n) p <<= 1; return p }

/** numpy.hanning */
function npHanning(m: number) {
  const w = new Float64Array(m)
  for (let i = 0; i < m; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (m - 1))
  return w
}

/** scipy.ndimage.gaussian_filter1d (truncate 4); mode 'reflect' or 'constant' (0). */
function gauss1d(v: Float64Array, sigma: number, mode: 'reflect' | 'constant'): Float64Array {
  const r = Math.max(1, Math.round(4 * sigma))
  const k = new Float64Array(2 * r + 1)
  let ks = 0
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp((-0.5 * i * i) / (sigma * sigma)); ks += k[i + r] }
  const n = v.length, out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let j = -r; j <= r; j++) {
      let idx = i + j
      if (idx < 0 || idx >= n) {
        if (mode === 'constant') continue
        idx = idx < 0 ? -idx - 1 : 2 * n - idx - 1
        if (idx < 0 || idx >= n) continue
      }
      s += v[idx] * k[j + r]
    }
    out[i] = s / ks
  }
  return out
}

const toMask = (v: Float64Array) => {
  let lo = Infinity, hi = -Infinity
  for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x) }
  return v.map((x) => (hi > lo ? (x - lo) / (hi - lo) : 0))
}

export interface PidaResult { step: Float64Array; dtMs: number; windows: number; used: number }

export interface PidaOptions {
  /** Noise term that keeps only < 25 Hz (PID-Analyzer); false: flat λ like ours. */
  cut?: boolean
  /** Most-common-trace average (PID-Analyzer); false: plain mean. */
  mode?: boolean
  /** Drop windows with peak input above 500 °/s (PID-Analyzer). */
  limit500?: boolean
  /** Window fills the whole FFT (no zero padding), as in our stepResponse. */
  noPad?: boolean
  superpos?: number
}

export function pidaStep(log: FlightLog, axis: number, o: PidaOptions = {}): PidaResult | null {
  const { cut = true, mode = true, limit500 = true, noPad = false, superpos = SUPERPOS } = o
  const fs = log.sampleRateHz
  const sp = log.columns[`setpoint[${axis}]`], gy = log.columns[`gyroADC[${axis}]`]
  const flen = noPad ? nextPow2(Math.floor(FRAME_S * fs)) : Math.floor(FRAME_S * fs), rlen = Math.floor(RESP_S * fs), dt = 1 / fs
  if (!sp || !gy || log.frames < flen * 2) return null
  const shift = Math.floor(flen / superpos)
  const wins = Math.floor(log.frames / shift) - superpos
  const L = nextPow2(flen)
  const win = npHanning(flen)

  // Noise term 1/sn: tiny below CUT_HZ, huge above.
  let sn = new Float64Array(L)
  for (let k = 0; k < L; k++) {
    const f = Math.abs((k < L / 2 ? k : k - L) / (L * dt))
    sn[k] = Math.min(Math.max(f, CUT_HZ - 1e-9), CUT_HZ)
  }
  sn = toMask(sn)
  let lenLpf = 0
  for (const x of sn) lenLpf += 1 - x
  sn = toMask(gauss1d(sn, lenLpf / 6, 'reflect'))
  const noise = sn.map((x) => 1 / (10 * (1 - x + 1e-9)))

  const traces: Float64Array[] = [], maxIn: number[] = []
  const ir = new Float64Array(L), ii = new Float64Array(L), or = new Float64Array(L), oi = new Float64Array(L)
  for (let w = 0; w < wins; w++) {
    const s0 = w * shift
    if (s0 + flen > log.frames) break
    ir.fill(0); ii.fill(0); or.fill(0); oi.fill(0)
    let m = 0
    for (let i = 0; i < flen; i++) {
      ir[i] = sp[s0 + i] * win[i]; or[i] = gy[s0 + i] * win[i]
      m = Math.max(m, Math.abs(ir[i]))
    }
    fft(ir, ii); fft(or, oi)
    // G·conj(H) / (|H|² + 1/sn), then inverse FFT via conjugation.
    let meanS = 0
    if (!cut) { for (let k = 0; k < L; k++) meanS += ir[k] * ir[k] + ii[k] * ii[k]; meanS /= L }
    for (let k = 0; k < L; k++) {
      const d = ir[k] * ir[k] + ii[k] * ii[k] + (cut ? noise[k] : meanS * 0.002)
      const re = (or[k] * ir[k] + oi[k] * ii[k]) / d
      const im = (oi[k] * ir[k] - or[k] * ii[k]) / d
      or[k] = re; oi[k] = -im
    }
    fft(or, oi)
    const t = new Float64Array(rlen)
    let acc = 0
    for (let i = 0; i < rlen; i++) { acc += or[i] / L; t[i] = acc }
    traces.push(t); maxIn.push(m)
  }
  const tooLow = maxIn.map((m): number => (m > LOW_INPUT ? 1 : 0))
  if (tooLow.reduce((a, b) => a + b, 0) < 10) tooLow.fill(0)
  const weights = maxIn.map((m, i) => (m <= HIGH_INPUT || !limit500 ? 1 : 0) * tooLow[i])
  const used = weights.reduce((a, b) => a + b, 0)
  if (!used) return { step: new Float64Array(rlen), dtMs: dt * 1000, windows: traces.length, used: 0 }

  const step = new Float64Array(rlen)
  if (!mode) {
    for (let w = 0; w < traces.length; w++) if (weights[w]) for (let i = 0; i < rlen; i++) step[i] += traces[w][i] / used
    return { step, dtMs: dt * 1000, windows: traces.length, used }
  }
  // Most common trace.
  const col = new Float64Array(VBINS)
  const binW = (VMAX - VMIN) / VBINS
  for (let ti = 0; ti < rlen; ti++) {
    col.fill(0)
    for (let w = 0; w < traces.length; w++) {
      if (!weights[w]) continue
      const v = traces[w][ti]
      if (v < VMIN || v > VMAX) continue
      col[Math.min(VBINS - 1, Math.floor((v - VMIN) / binW))] += weights[w]
    }
    const sm = gauss1d(col, 7, 'constant')
    let mx = 0
    for (const x of sm) mx = Math.max(mx, x)
    let num = 0, den = 0
    for (let b = 0; b < VBINS; b++) {
      const h = mx ? sm[b] / mx : 0
      const y = VMIN + (b * (VMAX - VMIN)) / (VBINS - 1)
      num += y * h * h; den += h * h
    }
    step[ti] = den ? num / den : 0
  }
  return { step, dtMs: dt * 1000, windows: traces.length, used }
}
