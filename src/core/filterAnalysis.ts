// Noise measurements behind the filter advice: noise levels, motor lines and fixed resonances.
import type { FlightLog } from './blackbox'
import { throttleSpectrum, type ThrottleSpectrum } from './spectrum'

export const NFFT = 1024
export const MIN_THROTTLE = 10
/** Below this the spectrum is dominated by stick motion, not vibration. */
export const NOISE_FLOOR_HZ = 80

const RAW = ['gyroUnfilt[0]', 'gyroUnfilt[1]']
const FILTERED = ['gyroADC[0]', 'gyroADC[1]']
const DTERM = ['axisD[0]', 'axisD[1]']

export interface Resonance {
  hz: number
  /** Throttle range (percent) where the line stands out. */
  throttle: [number, number]
  /** How far above the surrounding spectrum, dB (raw gyro). */
  prominenceDb: number
  /** Same measure after filtering; small means the filters already remove it. */
  filteredProminenceDb: number
  binsSeen: number
  binsChecked: number
}

export interface FilterAnalysis {
  /** RMS of vibration above NOISE_FLOOR_HZ, deg/s, Roll+Pitch average. */
  rawNoise: number
  filteredNoise: number
  /** D-term vibration energy, PID units RMS. */
  dtermNoise: number
  /** dB removed by the gyro filters (raw → filtered). */
  reductionDb: number
  /** Share of raw vibration energy lying on motor lines (1st..3rd harmonic). */
  motorShare: number
  /** Raw gyro peak follows eRPM at high throttle: telemetry and pole count are right. */
  rpmTelemetryMatches: boolean | null
  resonances: Resonance[]
  /** Residual vibration after filtering in bands, deg/s RMS. */
  filteredBands: { from: number; to: number; rms: number }[]
  throttleBinsChecked: number
  spectra: { raw: ThrottleSpectrum; filtered: ThrottleSpectrum; dterm: ThrottleSpectrum }
}

function median(values: number[]): number {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? s[s.length >> 1] : NaN
}

/** Mean linear power over throttle bins ≥ MIN_THROTTLE, from the dB grid. */
function meanPower(spec: ThrottleSpectrum): Float64Array {
  const out = new Float64Array(spec.freqs.length)
  let weight = 0
  spec.db.forEach((row, b) => {
    if (spec.throttle[b] < MIN_THROTTLE || !spec.windows[b]) return
    for (let k = 0; k < row.length; k++) out[k] += 10 ** (row[k] / 10) * spec.windows[b]
    weight += spec.windows[b]
  })
  return out.map((p) => p / Math.max(weight, 1))
}

/** RMS (signal units) of a band from |X|² of Hann-windowed frames summed over `channels`. */
function bandRms(power: Float64Array, freqs: Float64Array, from: number, to: number, channels: number): number {
  // Parseval with a Hann window: Σw² = 3N/8; one-sided spectrum doubles the energy.
  const norm = 2 / (NFFT * ((3 * NFFT) / 8))
  let sum = 0
  for (let k = 1; k < freqs.length; k++) if (freqs[k] >= from && freqs[k] < to) sum += power[k]
  return Math.sqrt((sum * norm) / channels)
}

function smooth(row: Float64Array): Float64Array {
  return row.map((_, k) => (row[Math.max(0, k - 1)] + row[k] * 2 + row[Math.min(row.length - 1, k + 1)]) / 4)
}

/** Local peaks that stand at least `minDb` above the median of the surrounding ±`spanHz`. */
function prominentPeaks(row: Float64Array, freqs: Float64Array, fromHz: number, toHz: number, minDb: number, spanHz = 45) {
  const s = smooth(row)
  const res = freqs[1]
  const span = Math.round(spanHz / res)
  const peaks: { hz: number; prominence: number; k: number }[] = []
  for (let k = 1; k < s.length - 1; k++) {
    if (freqs[k] < fromHz || freqs[k] > toHz || !(s[k] >= s[k - 1] && s[k] > s[k + 1])) continue
    const around: number[] = []
    for (let j = Math.max(0, k - span); j <= Math.min(s.length - 1, k + span); j++) if (Math.abs(j - k) > 2) around.push(s[j])
    const prominence = s[k] - median(around)
    if (prominence >= minDb) peaks.push({ hz: freqs[k], prominence, k })
  }
  return peaks
}

function prominenceAt(row: Float64Array, freqs: Float64Array, hz: number, spanHz = 45): number {
  const s = smooth(row)
  const res = freqs[1], k0 = Math.round(hz / res), span = Math.round(spanHz / res)
  let top = -Infinity
  for (let j = k0 - 2; j <= k0 + 2; j++) if (j >= 0 && j < s.length) top = Math.max(top, s[j])
  const around: number[] = []
  for (let j = Math.max(0, k0 - span); j <= Math.min(s.length - 1, k0 + span); j++) if (Math.abs(j - k0) > 3) around.push(s[j])
  return top - median(around)
}

const onMotorLine = (hz: number, motorHz: number) =>
  Number.isFinite(motorHz) && [1, 2, 3].some((h) => Math.abs(hz - h * motorHz) <= 0.12 * h * motorHz)

const cache = new WeakMap<FlightLog, FilterAnalysis>()

/** Memoised per log object: several screens show the same analysis. */
export function analyseFilters(log: FlightLog): FilterAnalysis {
  let a = cache.get(log)
  if (!a) { a = computeFilters(log); cache.set(log, a) }
  return a
}

function computeFilters(log: FlightLog): FilterAnalysis {
  const opts = { nfft: NFFT, bins: 20 }
  const raw = throttleSpectrum(log, RAW, opts)
  const filtered = throttleSpectrum(log, FILTERED, opts)
  const dterm = throttleSpectrum(log, DTERM, opts)
  const nyquist = log.sampleRateHz / 2
  const top = 0.9 * nyquist
  const freqs = raw.freqs

  const rawP = meanPower(raw), filtP = meanPower(filtered), dP = meanPower(dterm)
  const rawNoise = bandRms(rawP, freqs, NOISE_FLOOR_HZ, top, 2)
  const filteredNoise = bandRms(filtP, freqs, NOISE_FLOOR_HZ, top, 2)
  const dtermNoise = bandRms(dP, freqs, NOISE_FLOOR_HZ, top, 2)

  const checked = raw.throttle.map((_, b) => b).filter((b) => raw.throttle[b] >= MIN_THROTTLE && raw.windows[b] >= 6)

  // Share of raw vibration on motor lines.
  let onLines = 0, total = 0
  for (const b of checked) {
    const m = raw.motorHz[b]
    raw.db[b].forEach((v, k) => {
      if (freqs[k] < NOISE_FLOOR_HZ || freqs[k] > top) return
      const p = 10 ** (v / 10) * raw.windows[b]
      total += p
      if (onMotorLine(freqs[k], m)) onLines += p
    })
  }

  // eRPM agreement: at high throttle the strongest raw line should sit on the fundamental.
  const high = checked.filter((b) => raw.throttle[b] >= 55 && Number.isFinite(raw.motorHz[b]))
  let rpmTelemetryMatches: boolean | null = null
  if (high.length >= 3) {
    const agree = high.filter((b) => {
      const peaks = prominentPeaks(raw.db[b], freqs, NOISE_FLOOR_HZ, top, 3)
      const best = peaks.sort((a, c) => raw.db[b][c.k] - raw.db[b][a.k])[0]
      return best && Math.abs(best.hz - raw.motorHz[b]) <= 0.12 * raw.motorHz[b]
    })
    rpmTelemetryMatches = agree.length >= Math.ceil(high.length * 0.6)
  }

  // Fixed lines: prominent raw peaks that are not motor harmonics, clustered by frequency across throttle.
  const hits: { hz: number; thr: number; prominence: number }[] = []
  for (const b of checked) {
    for (const p of prominentPeaks(raw.db[b], freqs, NOISE_FLOOR_HZ, top, 6)) {
      if (!onMotorLine(p.hz, raw.motorHz[b])) hits.push({ hz: p.hz, thr: raw.throttle[b], prominence: p.prominence })
    }
  }
  hits.sort((a, b) => a.hz - b.hz)
  const clusters: (typeof hits)[] = []
  for (const h of hits) {
    const last = clusters.at(-1)
    if (last && h.hz - median(last.map((x) => x.hz)) <= 25) last.push(h)
    else clusters.push([h])
  }
  const resonances: Resonance[] = clusters
    .map((c) => {
      const bins = new Set(c.map((x) => x.thr))
      const hz = median(c.map((x) => x.hz))
      const thr = c.map((x) => x.thr)
      const filteredProm = median(checked.filter((b) => bins.has(raw.throttle[b])).map((b) => prominenceAt(filtered.db[b], freqs, hz)))
      return {
        hz: Math.round(hz),
        throttle: [Math.round(Math.min(...thr) - 2.5), Math.round(Math.max(...thr) + 2.5)] as [number, number],
        prominenceDb: Math.round(median(c.map((x) => x.prominence)) * 10) / 10,
        filteredProminenceDb: Math.round(filteredProm * 10) / 10,
        binsSeen: bins.size,
        binsChecked: checked.length,
      }
    })
    .filter((r) => r.binsSeen >= 4 && r.binsSeen >= checked.length * 0.25)
    .sort((a, b) => b.binsSeen * b.prominenceDb - a.binsSeen * a.prominenceDb)

  const edges = [NOISE_FLOOR_HZ, 150, 300, 500, top]
  const filteredBands = edges.slice(0, -1).map((from, i) => ({ from, to: Math.round(edges[i + 1]), rms: bandRms(filtP, freqs, from, edges[i + 1], 2) }))

  return {
    rawNoise, filteredNoise, dtermNoise,
    reductionDb: 20 * Math.log10(rawNoise / Math.max(filteredNoise, 1e-9)),
    motorShare: total ? onLines / total : 0,
    rpmTelemetryMatches,
    resonances,
    filteredBands,
    throttleBinsChecked: checked.length,
    spectra: { raw, filtered, dterm },
  }
}
