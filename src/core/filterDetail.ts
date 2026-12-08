// Filter settings one by one, beyond the gyro slider and notch range of filterAdvice: how late the
// filtered gyro is, the D-term filter slider, the dynamic notch count beside a working RPM filter, and the
// RPM filter's harmonics and lowest frequency. Each verdict is one small step or none.
import { hasRawGyro, type FlightLog } from './blackbox'
import { MIN_FILTER_RATE_HZ, NOISY_DEG_S, RESIDUAL_DB } from './filterAdvice'
import type { FilterAnalysis } from './filterAnalysis'
import { erpmToHz } from './spectrum'

/** Delay of the filtered gyro behind the raw one, ms (peak of their cross-correlation on roll and pitch). */
export function gyroDelayMs(log: FlightLog): number | null {
  const fs = log.sampleRateHz, n = log.frames
  if (!hasRawGyro(log) || !(fs > 0) || n < fs * 2) return null
  const maxLag = Math.max(2, Math.round(0.012 * fs))
  const corr = new Float64Array(maxLag + 1)
  for (const axis of [0, 1]) {
    const r = log.columns[`gyroUnfilt[${axis}]`], f = log.columns[`gyroADC[${axis}]`]
    if (!r || !f) continue
    let mr = 0, mf = 0
    for (let i = 0; i < n; i++) { mr += r[i]; mf += f[i] }
    mr /= n; mf /= n
    for (let lag = 0; lag <= maxLag; lag++) {
      let s = 0
      for (let i = 0; i + lag < n; i++) s += (r[i] - mr) * (f[i + lag] - mf)
      corr[lag] += s
    }
  }
  let best = 0
  for (let lag = 1; lag <= maxLag; lag++) if (corr[lag] > corr[best]) best = lag
  if (best === maxLag) return null
  // Parabola through the peak and its neighbours for a sub-sample estimate.
  const a = corr[Math.max(0, best - 1)], b = corr[best], c = corr[best + 1]
  const shift = best > 0 && a - 2 * b + c < 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0
  return Math.round(((best + shift) / fs) * 1000 * 10) / 10
}

/** Lowest motor frequency in flight: 5th percentile of the slowest motor, Hz. Null without eRPM. */
export function lowMotorHz(log: FlightLog): number | null {
  const cols = [0, 1, 2, 3].map((i) => log.columns[`eRPM[${i}]`])
  if (cols.some((c) => !c)) return null
  const poles = Number(log.sysConfig.motor_poles) || 14
  const thr = log.columns['rcCommand[3]']
  const lows: number[] = []
  const stride = Math.max(1, Math.round(log.sampleRateHz / 200))
  for (let i = 0; i < log.frames; i += stride) {
    // In the air only: a disarmed or spun-down motor reads 0.
    if (thr && thr[i] < 1050) continue
    let m = Infinity
    for (const c of cols) m = Math.min(m, c![i])
    if (m > 0) lows.push(erpmToHz(m, poles))
  }
  if (lows.length < 200) return null
  lows.sort((a, b) => a - b)
  return Math.round(lows[Math.floor(lows.length * 0.05)])
}

/** How far each motor harmonic (1st..3rd) stands out after the filters, dB (median over throttle bins). */
export function motorLinesLeft(a: FilterAnalysis): number[] | null {
  const { filtered } = a.spectra
  const freqs = filtered.freqs
  const res = freqs[1], top = freqs[freqs.length - 1] * 0.9
  const out: number[][] = [[], [], []]
  filtered.db.forEach((row, b) => {
    const m = filtered.motorHz[b]
    if (filtered.throttle[b] < 10 || filtered.windows[b] < 6 || !Number.isFinite(m)) return
    for (let h = 1; h <= 3; h++) {
      const hz = h * m
      if (hz > top || hz < 80) continue
      const k0 = Math.round(hz / res), span = Math.round(45 / res)
      let peak = -Infinity
      for (let j = k0 - 2; j <= k0 + 2; j++) if (j > 0 && j < row.length) peak = Math.max(peak, row[j])
      const around: number[] = []
      for (let j = Math.max(1, k0 - span); j <= Math.min(row.length - 1, k0 + span); j++) if (Math.abs(j - k0) > 3) around.push(row[j])
      around.sort((x, y) => x - y)
      if (around.length) out[h - 1].push(peak - around[around.length >> 1])
    }
  })
  if (out.every((x) => x.length < 4)) return null
  return out.map((x) => { x.sort((p, q) => p - q); return x.length >= 4 ? Math.round(x[x.length >> 1] * 10) / 10 : NaN })
}

export type DetailCheck = 'delay' | 'dterm' | 'notch' | 'harmonics' | 'rpmMin'
export interface DetailStep {
  check: DetailCheck
  verdict: 'ok' | 'suggest' | 'note' | 'info'
  /** Text variant within the check. */
  variant: string
  p: Record<string, number | string>
  cli?: string[]
  from?: Record<string, number | string>
}

/** D-term noise (PID units RMS above 80 Hz) that heats motors, and the level where D is clean. App heuristics. */
export const DTERM_NOISY = 8
export const DTERM_CLEAN = 2
const SLIDER_STEP = 10
/** Lowest RPM filter frequency this app suggests: below it the notches reach into the flight's own motion. */
export const RPM_MIN_FLOOR = 70

const num = (v: unknown) => { const x = Array.isArray(v) ? Number(v[0]) : Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(x) ? null : x }

/** CLI lines for a D-term filter slider value (percent), mirroring Betaflight's slider scaling of the defaults. */
export function dtermSliderCli(multiplier: number): string[] {
  const m = multiplier / 100
  return [
    `set simplified_dterm_filter_multiplier = ${multiplier}`,
    `set dterm_lpf1_static_hz = ${Math.round(75 * m)}`,
    `set dterm_lpf1_dyn_min_hz = ${Math.round(75 * m)}`,
    `set dterm_lpf1_dyn_max_hz = ${Math.round(150 * m)}`,
    `set dterm_lpf2_static_hz = ${Math.round(150 * m)}`,
  ]
}

/**
 * One verdict per filter. Needs Betaflight 4.3+ (the sliders) and raw gyro; the RPM checks need
 * bidirectional DShot with matching telemetry (`rpmOk`, from filterAdvice).
 */
export function filterDetails(log: FlightLog, a: FilterAnalysis): DetailStep[] {
  const c = log.sysConfig
  if (!hasRawGyro(log) || log.durationS < 20 || a.throttleBinsChecked < 4) return []
  const out: DetailStep[] = []

  const delay = gyroDelayMs(log)
  if (delay !== null) out.push({ check: 'delay', verdict: 'info', variant: 'info', p: { ms: delay } })
  // Below 900 Hz the motor noise of small quads folds back into the band measured here (an 800 Hz whoop log read
  // D-term noise 50–200 and asked for a stronger filter after every flight): no filter is judged.
  if (log.sampleRateHz < MIN_FILTER_RATE_HZ) return out

  // D-term slider: D amplifies what the gyro filters leave; the D-term filter is the last guard of the motors.
  const dSlider = num(c.simplified_dterm_filter_multiplier)
  if (dSlider !== null && num(c.simplified_dterm_filter) !== 0) {
    const p = { noise: Math.round(a.dtermNoise * 10) / 10, from: (dSlider / 100).toFixed(2) }
    if (a.dtermNoise > DTERM_NOISY && dSlider > 50) {
      const to = dSlider - SLIDER_STEP
      out.push({ check: 'dterm', verdict: 'suggest', variant: 'more', p: { ...p, to: (to / 100).toFixed(2) }, cli: [...dtermSliderCli(to), 'save'], from: { simplified_dterm_filter_multiplier: dSlider } })
    } else if (a.dtermNoise < DTERM_CLEAN && a.filteredNoise < NOISY_DEG_S && dSlider < 150) {
      // Clean D: a lighter D-term filter gives D less delay. Only while the gyro itself is not noisy.
      const to = dSlider + SLIDER_STEP
      out.push({ check: 'dterm', verdict: 'suggest', variant: 'less', p: { ...p, to: (to / 100).toFixed(2) }, cli: [...dtermSliderCli(to), 'save'], from: { simplified_dterm_filter_multiplier: dSlider } })
    } else out.push({ check: 'dterm', verdict: 'ok', variant: 'ok', p })
  }

  const bidir = num(c.dshot_bidir) === 1
  if (!bidir || a.rpmTelemetryMatches !== true) return out

  // With a working RPM filter one dynamic notch is enough for frame resonances; each extra notch adds delay.
  const count = num(c.dyn_notch_count)
  const unhandled = a.resonances.slice(0, 2).filter((r) => r.filteredProminenceDb >= RESIDUAL_DB).length
  if (count !== null && count > 1) {
    if (unhandled === 0) out.push({ check: 'notch', verdict: 'suggest', variant: 'fewer', p: { from: count, to: count - 1 }, cli: [`set dyn_notch_count = ${count - 1}`, 'save'], from: { dyn_notch_count: count } })
    else out.push({ check: 'notch', verdict: 'ok', variant: 'needed', p: { from: count } })
  } else if (count !== null && unhandled === 0) out.push({ check: 'notch', verdict: 'ok', variant: 'ok', p: { from: count } })
  // A single notch with a resonance left: the resonance advice above already asks for more.

  const harmonics = num(c.gyro_rpm_notch_harmonics), lines = motorLinesLeft(a)
  if (harmonics !== null && lines) {
    // A harmonic above the log's frequency range is not measured.
    const db = (x: number) => (Number.isFinite(x) ? x : '—')
    const p = { h: harmonics, l1: db(lines[0]), l2: db(lines[1]), l3: db(lines[2]) }
    const missing = lines.findIndex((db, i) => i + 1 > harmonics && db >= RESIDUAL_DB)
    const covered = lines.findIndex((db, i) => i + 1 <= harmonics && db >= RESIDUAL_DB)
    if (missing >= 0 && harmonics < 3) out.push({ check: 'harmonics', verdict: 'suggest', variant: 'more', p: { ...p, line: missing + 1, to: missing + 1 }, cli: [`set rpm_filter_harmonics = ${missing + 1}`, 'save'], from: { rpm_filter_harmonics: harmonics } })
    else if (covered >= 0) out.push({ check: 'harmonics', verdict: 'note', variant: 'left', p: { ...p, line: covered + 1, db: lines[covered] } })
    else out.push({ check: 'harmonics', verdict: 'ok', variant: 'ok', p })
  }

  const rpmMin = num(c.gyro_rpm_notch_min), low = lowMotorHz(log)
  if (rpmMin !== null && low !== null) {
    const p = { min: rpmMin, low }
    if (low < rpmMin * 0.9 && rpmMin > RPM_MIN_FLOOR) {
      const to = Math.max(RPM_MIN_FLOOR, Math.floor((low * 0.9) / 10) * 10)
      out.push({ check: 'rpmMin', verdict: 'suggest', variant: 'lower', p: { ...p, to }, cli: [`set rpm_filter_min_hz = ${to}`, 'save'], from: { rpm_filter_min_hz: rpmMin } })
    } else out.push({ check: 'rpmMin', verdict: 'ok', variant: 'ok', p })
  }
  return out
}
