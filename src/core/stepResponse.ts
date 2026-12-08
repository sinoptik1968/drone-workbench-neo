// Step response from flight data: Wiener deconvolution of gyro against setpoint, averaged over
// overlapping windows with real stick input — PID-Analyzer's method (Plasmatree). The noise term is
// PID-Analyzer's too: only what lies below 25 Hz counts as stick input. Checked against a line-by-line copy
// of PID-Analyzer (pidaReference.ts) on 46 axes of public logs: same overshoot and timing.
import type { FlightLog } from './blackbox'
import { fft } from './fft'

export const RESPONSE_MS = 500
/** Windows whose setpoint never exceeds this (deg/s) carry no step information (PID-Analyzer: 20). */
export const MIN_INPUT_DEG_S = 20
/** Flips and rolls above this saturate; PID-Analyzer's main curve uses calmer windows only. */
export const MAX_INPUT_DEG_S = 500
/** 1 s windows shifted by 1/16 s, as in PID-Analyzer: fewer overlaps leave the estimate noisy. */
const SUPERPOS = 16
/** Response histogram: 1000 bins over −1.5…3.5, smoothed with σ = 7 bins (PID-Analyzer). */
const VBINS = 1000, VMIN = -1.5, VMAX = 3.5, BIN = (VMAX - VMIN) / VBINS, SIGMA = 7
/** Above this the deconvolution trusts nothing (PID-Analyzer's `cutfreq`). */
const CUT_HZ = 25
/** About 5 s of flying with stick input (windows overlap 16×). */
const MIN_WINDOWS = 80
/**
 * Tail scatter (see StepMetrics.tailNoise). On public logs smooth estimates stay ≤ 0.026; a 1-minute gentle
 * hover reads 0.13–0.2. Above NOISY the curve is noise; above RINGING_TRUST its wiggles are not counted as ringing.
 */
export const TAIL_NOISY = 0.05
export const TAIL_RINGING_TRUST = 0.025

/**
 * Why a result should not drive advice. A steady level far from 1 means the deconvolution could not
 * separate the response from noise — typically smooth (ANGLE mode) flying without sharp stick moves.
 */
export type StepIssue = 'no-input' | 'few-windows' | 'poor-tracking-estimate' | 'noisy-estimate'

export interface StepResult {
  axis: number
  /** Averaged step response sampled every `dtMs`; ideal tracking settles at 1. */
  step: Float64Array
  dtMs: number
  windows: number
  /** Response metrics; null when there were too few usable windows. */
  metrics: StepMetrics | null
  issues: StepIssue[]
}

export interface StepMetrics {
  steady: number
  peak: number
  peakMs: number
  overshootPct: number
  /** Time to 50% and 90% of the steady value (delay and rise). */
  t50Ms: number
  t90Ms: number
  settleMs: number
  /** Swings beyond ±5% after the peak. */
  oscillations: number
  /** Scatter of the 200–500 ms tail around its level, relative to it: a real response is smooth there. */
  tailNoise: number
}

function nextPow2(n: number) { let p = 1; while (p < n) p <<= 1; return p }

/** Inverse FFT via conjugation. */
function ifft(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < im.length; i++) im[i] = -im[i]
  fft(re, im)
  const n = re.length
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n }
}

export function metricsOf(step: Float64Array, dtMs: number): StepMetrics {
  const at = (ms: number) => Math.min(step.length - 1, Math.round(ms / dtMs))
  let steady = 0
  const from = at(200), to = at(RESPONSE_MS)
  for (let i = from; i <= to; i++) steady += step[i]
  steady /= to - from + 1
  let peakIdx = 0
  for (let i = 0; i < at(250); i++) if (step[i] > step[peakIdx]) peakIdx = i
  const cross = (level: number) => {
    for (let i = 1; i < step.length; i++) if (step[i] >= level) {
      const f = (level - step[i - 1]) / (step[i] - step[i - 1] || 1)
      return (i - 1 + f) * dtMs
    }
    return NaN
  }
  let settle = 0
  for (let i = 0; i < step.length; i++) if (Math.abs(step[i] - steady) > 0.05 * steady) settle = i * dtMs
  let oscillations = 0, sign = 0
  for (let i = peakIdx; i < step.length; i++) {
    const d = (step[i] - steady) / steady
    // Only swings of 5% or more count, so gyro noise on small steps is not taken for ringing (FPVPIDLab's rule).
    const s = d > 0.05 ? 1 : d < -0.05 ? -1 : 0
    if (s && s !== sign) { if (sign) oscillations++; sign = s }
  }
  let v = 0
  for (let i = from; i <= to; i++) v += (step[i] - steady) ** 2
  const tailNoise = Math.sqrt(v / (to - from + 1)) / Math.abs(steady || 1)
  return {
    tailNoise,
    steady,
    peak: step[peakIdx],
    peakMs: peakIdx * dtMs,
    overshootPct: Math.max(0, (step[peakIdx] / steady - 1) * 100),
    t50Ms: cross(0.5 * steady),
    t90Ms: cross(0.9 * steady),
    settleMs: settle,
    oscillations,
  }
}

const cache = new WeakMap<FlightLog, StepResult[]>()

/** Memoised per log object and axis. */
export function stepResponse(log: FlightLog, axis: number): StepResult {
  let list = cache.get(log)
  if (!list) { list = []; cache.set(log, list) }
  return (list[axis] ??= computeStep(log, axis))
}

function computeStep(log: FlightLog, axis: number): StepResult {
  const fs = log.sampleRateHz
  const sp = log.columns[`setpoint[${axis}]`], gy = log.columns[`gyroADC[${axis}]`]
  const respLen = Math.round((RESPONSE_MS / 1000) * fs)
  const n = nextPow2(Math.round(fs * 1.0))
  const dtMs = fs > 0 ? 1000 / fs : 0
  const sum = new Float64Array(respLen)
  if (!sp || !gy || !(fs > 0) || log.frames < n) return { axis, step: sum, dtMs, windows: 0, metrics: null, issues: ['no-input'] }

  // 1 s of samples under a symmetric Hann window, zero-padded to the FFT size (as PID-Analyzer).
  const flen = Math.floor(fs)
  const win = new Float64Array(n)
  for (let i = 0; i < flen; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (flen - 1))
  const noise = noiseTerm(n, fs)
  const sr = new Float64Array(n), si = new Float64Array(n), gr = new Float64Array(n), gi = new Float64Array(n)
  // Per time sample, a histogram of the responses (PID-Analyzer's «most common trace»): a few odd windows
  // (a crash, a prop strike) cannot drag the curve the way they drag a plain mean.
  const calm = new Float32Array(respLen * VBINS), all = new Float32Array(respLen * VBINS)
  let calmCount = 0, allCount = 0
  for (let start = 0; start + n <= log.frames; start += Math.max(1, Math.floor(flen / SUPERPOS))) {
    let maxIn = 0
    for (let i = 0; i < n; i++) maxIn = Math.max(maxIn, Math.abs(sp[start + i] * win[i]))
    if (maxIn <= MIN_INPUT_DEG_S) continue
    for (let i = 0; i < n; i++) {
      sr[i] = sp[start + i] * win[i]; si[i] = 0
      gr[i] = gy[start + i] * win[i]; gi[i] = 0
    }
    fft(sr, si); fft(gr, gi)
    // H = G·conj(S) / (|S|² + N(f)); N is tiny below CUT_HZ and huge above, so only real stick motion counts.
    for (let k = 0; k < n; k++) {
      const s2 = sr[k] * sr[k] + si[k] * si[k] + noise[k]
      const hr = (gr[k] * sr[k] + gi[k] * si[k]) / s2
      const hi = (gi[k] * sr[k] - gr[k] * si[k]) / s2
      gr[k] = hr; gi[k] = hi
    }
    ifft(gr, gi)
    const isCalm = maxIn <= MAX_INPUT_DEG_S
    let acc = 0
    for (let i = 0; i < respLen; i++) {
      acc += gr[i]
      if (acc < VMIN || acc > VMAX) continue
      const b = i * VBINS + Math.min(VBINS - 1, Math.floor((acc - VMIN) / BIN))
      all[b]++
      if (isCalm) calm[b]++
    }
    allCount++; if (isCalm) calmCount++
  }
  // Calm windows when there are enough of them (PID-Analyzer's main curve), otherwise every window.
  const useCalm = calmCount >= MIN_WINDOWS
  const windows = useCalm ? calmCount : allCount
  const hist = useCalm ? calm : all
  if (!windows) return { axis, step: sum, dtMs, windows: 0, metrics: null, issues: ['no-input'] }
  const step = mostCommon(hist, respLen)
  const metrics = windows >= MIN_WINDOWS / 2 ? metricsOf(step, dtMs) : null
  const issues: StepIssue[] = []
  if (windows < MIN_WINDOWS) issues.push('few-windows')
  if (metrics && (metrics.steady < 0.8 || metrics.steady > 1.2)) issues.push('poor-tracking-estimate')
  if (metrics && metrics.tailNoise > TAIL_NOISY) issues.push('noisy-estimate')
  return { axis, step, dtMs, windows, metrics, issues }
}

/**
 * PID-Analyzer's noise term 1/sn: a step at CUT_HZ softened by a Gaussian as wide as the pass band / 6,
 * 0.1 below the cut and ~1e8 above it.
 */
export function noiseTerm(n: number, fs: number): Float64Array {
  const sn = new Float64Array(n)
  let pass = 0
  for (let k = 0; k < n; k++) {
    const f = Math.abs((k < n / 2 ? k : k - n) * fs / n)
    sn[k] = f >= CUT_HZ ? 1 : 0
    pass += 1 - sn[k]
  }
  const sigma = pass / 6, r = Math.max(1, Math.round(4 * sigma))
  const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / sigma) ** 2))
  const ksum = kernel.reduce((a, b) => a + b, 0)
  const smooth = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let j = -r; j <= r; j++) {
      let idx = i + j
      if (idx < 0) idx = -idx - 1
      else if (idx >= n) idx = 2 * n - idx - 1
      s += sn[Math.min(n - 1, Math.max(0, idx))] * kernel[j + r]
    }
    smooth[i] = s / ksum
  }
  let lo = Infinity, hi = -Infinity
  for (const x of smooth) { lo = Math.min(lo, x); hi = Math.max(hi, x) }
  return smooth.map((x) => 1 / (10 * (1 - (x - lo) / (hi - lo || 1) + 1e-9)))
}

const KERNEL = (() => {
  const r = Math.round(4 * SIGMA)
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / SIGMA) ** 2))
  const sum = k.reduce((a, b) => a + b, 0)
  return k.map((v) => v / sum)
})()

/** Per time sample: smooth the histogram, scale its peak to 1, average the levels weighted by height². */
function mostCommon(hist: Float32Array, respLen: number): Float64Array {
  const out = new Float64Array(respLen)
  const r = (KERNEL.length - 1) / 2
  const col = new Float64Array(VBINS)
  for (let t = 0; t < respLen; t++) {
    const base = t * VBINS
    let lo = VBINS, hi = -1
    for (let b = 0; b < VBINS; b++) if (hist[base + b]) { lo = Math.min(lo, b); hi = b }
    if (hi < 0) continue
    col.fill(0)
    let max = 0
    for (let b = Math.max(0, lo - r); b <= Math.min(VBINS - 1, hi + r); b++) {
      let s = 0
      for (let j = -r; j <= r; j++) { const x = b + j; if (x >= 0 && x < VBINS) s += hist[base + x] * KERNEL[j + r] }
      col[b] = s
      if (s > max) max = s
    }
    let num = 0, den = 0
    for (let b = Math.max(0, lo - r); b <= Math.min(VBINS - 1, hi + r); b++) {
      const h = col[b] / max
      num += (VMIN + (b * (VMAX - VMIN)) / (VBINS - 1)) * h * h; den += h * h
    }
    out[t] = num / den
  }
  return out
}

/**
 * A reference curve to compare against: a smooth second-order response with the given overshoot that
 * reaches 50% at `t50Ms`. It is a picture of the target shape, not a measurement.
 */
export function idealStep(overshootPct: number, t50Ms: number, dtMs: number): number[] {
  const os = Math.max(0.5, overshootPct) / 100
  const zeta = -Math.log(os) / Math.sqrt(Math.PI ** 2 + Math.log(os) ** 2)
  const wd = Math.sqrt(1 - zeta * zeta), phi = Math.acos(zeta)
  const unit = (t: number) => 1 - (Math.exp(-zeta * t) / wd) * Math.sin(wd * t + phi)
  let t50 = 0
  while (unit(t50) < 0.5) t50 += 0.001
  const wn = t50 / Math.max(1, t50Ms)
  return Array.from({ length: Math.round(RESPONSE_MS / dtMs) + 1 }, (_, i) => unit(i * dtMs * wn))
}
