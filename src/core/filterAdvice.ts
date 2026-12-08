// Turns filter measurements into conservative, explainable suggestions. Thresholds are this app's
// engineering choices (marked below), not Betaflight limits; every suggestion is one small step.
import { airborneSeconds, FLEW_S, hasRawGyro, isDamaged, isMultirotor, motorCount, type FlightLog } from './blackbox'
import type { FilterAnalysis, Resonance } from './filterAnalysis'
import { dynIdleStart, isOneCell, type Build } from './propwash'

/** Filtered gyro vibration (deg/s RMS above 80 Hz) considered clean / noisy. App heuristics. */
export const CLEAN_DEG_S = 1.0
export const NOISY_DEG_S = 3.0
/** A resonance still this far above its surroundings after filtering is treated as not handled. */
export const RESIDUAL_DB = 3
export const SLIDER_STEP = 10
/** Below this (a 1 kHz log) motor noise sits above Nyquist: no filter advice at all. */
export const MIN_FILTER_RATE_HZ = 900
/** Weakening the filter needs to see the noise above 500 Hz, so a 2 kHz log or faster. */
export const MIN_LOOSEN_RATE_HZ = 1900
/**
 * Unfiltered gyro noise (°/s) above which the quad itself is damaged. Healthy quads measured 1.5–25 °/s
 * (3"–10", own and public logs); a sub-250 with damage measured 200–285. Three times the highest healthy value.
 */
export const MECHANICAL_DPS = 80
/**
 * The same for a 1S whoop: light frames and 20000+ KV motors shake more. A healthy 75 mm whoop measured
 * 46–80 °/s over 26 flights (Nov 2026, BetaFPV G473); twice its highest.
 */
export const MECHANICAL_DPS_1S = 160
/** Less than this is not a flight: only the «too little data» note. */
export const MIN_FLIGHT_S = 5

export type Severity = 'ok' | 'suggest' | 'warn' | 'info'

export type Advice =
  | { kind: 'rpm-ok'; severity: 'ok' }
  | { kind: 'rpm-mismatch'; severity: 'warn'; poles: number }
  | { kind: 'rpm-off'; severity: 'suggest' }
  | { kind: 'dyn-idle-off'; severity: 'suggest'; cli: string[]; value: number; propInch: number | null; whoop?: boolean }
  | { kind: 'dyn-idle-low'; severity: 'suggest'; cli: string[]; value: number; now: number; propInch: number | null; whoop?: boolean }
  | { kind: 'resonance'; severity: 'warn' | 'ok'; res: Resonance; handled: boolean; cli: string[]; fix: 'none' | 'notch-count' | 'notch-min' | 'notch-max' }
  | { kind: 'gyro-slider'; severity: 'suggest' | 'ok' | 'warn'; direction: 'less' | 'more' | 'keep'; from: number; to: number; noise: number; cli: string[]; blockedByResonance: boolean }
  | { kind: 'short-log'; severity: 'warn'; seconds: number; bins: number }
  /** Vibration before the filters far above any healthy quad: a bent prop, a bad motor or a loose mount. */
  | { kind: 'mechanical'; severity: 'warn'; raw: number; motorShare: number }
  /** Armed but never flew (throttle at zero all along): a bench recording, nothing to judge. */
  | { kind: 'no-flight'; severity: 'warn'; seconds: number }
  /** A wing or plane (fewer than four motors): quad advice does not apply. */
  | { kind: 'not-multirotor'; severity: 'warn'; motors: number }
  /** No unfiltered gyro in the log: noise before the filters cannot be measured. */
  | { kind: 'no-raw'; severity: 'warn' }
  | { kind: 'damaged'; severity: 'warn'; sharePct: number; rateHz: number; cli: string[] }
  /** Logged too slowly: with `loosenOnly` the log is fine for everything but weakening the filter. */
  | { kind: 'low-rate'; severity: 'warn' | 'info'; rateHz: number; loosenOnly: boolean }

const num = (v: unknown, fallback = NaN) => (typeof v === 'number' ? v : Array.isArray(v) ? Number(v[0]) : Number(v ?? fallback))

/** CLI lines for a gyro filter slider value (percent), mirroring Betaflight's slider scaling of the defaults. */
export function gyroSliderCli(multiplier: number): string[] {
  const m = multiplier / 100
  return [
    `set simplified_gyro_filter_multiplier = ${multiplier}`,
    `set gyro_lpf1_static_hz = ${Math.round(250 * m)}`,
    `set gyro_lpf1_dyn_min_hz = ${Math.round(250 * m)}`,
    `set gyro_lpf1_dyn_max_hz = ${Math.round(500 * m)}`,
    `set gyro_lpf2_static_hz = ${Math.round(500 * m)}`,
  ]
}

/** Above this logging rate a damaged log gets the step to half the rate; below it only a faster card helps. */
export const HALVE_ABOVE_HZ = 1500

/**
 * A log with many corrupt frames: the card or flash could not keep up. What is left looks like noise, so no
 * advice is built on it; the step is to log at half the rate (`blackbox_sample_rate` is the P-frame ratio).
 */
export function damagedAdvice(log: FlightLog): Advice {
  const rate = Math.round(log.sampleRateHz)
  const denom = num(log.sysConfig.frameIntervalPDenom, 1) || 1
  const cli = rate > HALVE_ABOVE_HZ && denom < 16 ? [`set blackbox_sample_rate = 1/${denom * 2}`] : []
  return { kind: 'damaged', severity: 'warn', sharePct: Math.round((log.corruptShare ?? 0) * 100), rateHz: rate, cli }
}

export function adviseFilters(log: FlightLog, a: FilterAnalysis, build?: Build | null): Advice[] {
  const c = log.sysConfig
  if (!isMultirotor(log)) return [{ kind: 'not-multirotor', severity: 'warn', motors: motorCount(log) }]
  if (isDamaged(log)) return [damagedAdvice(log)]
  const out: Advice[] = []

  // Armed on the bench (however long): saying «too short» would mislead, it simply did not fly.
  if (log.durationS >= MIN_FLIGHT_S && log.columns['rcCommand[3]'] && airborneSeconds(log) < FLEW_S) {
    return [{ kind: 'no-flight', severity: 'warn', seconds: Math.round(log.durationS) }]
  }
  if (log.durationS < 20 || a.throttleBinsChecked < 8) {
    out.push({ kind: 'short-log', severity: 'warn', seconds: Math.round(log.durationS), bins: a.throttleBinsChecked })
  }
  // Nothing to judge (a few seconds on the bench, an empty arm/disarm): no advice built on zeros.
  if (log.durationS < MIN_FLIGHT_S || a.throttleBinsChecked === 0) return out

  // Shaking far beyond any healthy quad is mechanical (prop, motor, mount): filters only hide it, motors heat up.
  if (hasRawGyro(log) && a.rawNoise > (isOneCell(log) ? MECHANICAL_DPS_1S : MECHANICAL_DPS)) out.push({ kind: 'mechanical', severity: 'warn', raw: Math.round(a.rawNoise), motorShare: Math.round(a.motorShare * 100) })

  // Settings advice only where the firmware has the setting (Betaflight 3.x has no bidirectional DShot).
  const bidir = num(c.dshot_bidir) === 1
  if (c.dshot_bidir === undefined) { /* firmware without RPM telemetry */ }
  else if (!bidir) out.push({ kind: 'rpm-off', severity: 'suggest' })
  else if (a.rpmTelemetryMatches === false) out.push({ kind: 'rpm-mismatch', severity: 'warn', poles: num(c.motor_poles) })
  else if (a.rpmTelemetryMatches) out.push({ kind: 'rpm-ok', severity: 'ok' })

  const idleNow = num(c.dynamic_idle_min_rpm)
  // Without a passport size a 1S quad is taken for a 75 mm whoop (propwash.ts ONE_CELL_PROP_INCH).
  const whoop = !build?.propInch && isOneCell(log)
  if (bidir && idleNow === 0) {
    const v = dynIdleStart(build, log)
    out.push({ kind: 'dyn-idle-off', severity: 'suggest', cli: [`set dyn_idle_min_rpm = ${v}`], value: v, propInch: build?.propInch ?? null, whoop })
  } else if (bidir && idleNow > 0 && (build?.propInch || whoop)) {
    // Set, but far below what this prop size needs (a whoop left at the 5" value of 30).
    const v = dynIdleStart(build, log)
    if (idleNow < v * 0.6) out.push({ kind: 'dyn-idle-low', severity: 'suggest', cli: [`set dyn_idle_min_rpm = ${v}`], value: v, now: idleNow, propInch: build?.propInch ?? null, whoop })
  }

  const rate = Math.round(log.sampleRateHz)
  if (!hasRawGyro(log)) { out.push({ kind: 'no-raw', severity: 'warn' }); return out }
  if (rate < MIN_FILTER_RATE_HZ) { out.push({ kind: 'low-rate', severity: 'warn', rateHz: rate, loosenOnly: false }); return out }

  const notchMin = num(c.dyn_notch_min_hz), notchMax = num(c.dyn_notch_max_hz), notchCount = num(c.dyn_notch_count)
  let unhandled = false
  for (const res of a.resonances.slice(0, 2)) {
    const handled = res.filteredProminenceDb < RESIDUAL_DB
    if (!handled) unhandled = true
    let fix: 'none' | 'notch-count' | 'notch-min' | 'notch-max' = 'none'
    let cli: string[] = []
    if (!handled) {
      if (res.hz < notchMin) { fix = 'notch-min'; cli = [`set dyn_notch_min_hz = ${Math.max(60, Math.floor((res.hz * 0.8) / 10) * 10)}`] }
      else if (res.hz > notchMax) { fix = 'notch-max'; cli = [`set dyn_notch_max_hz = ${Math.ceil((res.hz * 1.25) / 10) * 10}`] }
      else if (notchCount < 3) { fix = 'notch-count'; cli = [`set dyn_notch_count = ${notchCount + 1}`] }
    }
    out.push({ kind: 'resonance', severity: handled ? 'ok' : 'warn', res, handled, cli, fix })
  }

  // The filter slider exists since Betaflight 4.3; older firmware would not understand the CLI.
  if (c.simplified_gyro_filter_multiplier === undefined) return out
  const current = num(c.simplified_gyro_filter_multiplier, 100) || 100
  const noise = a.filteredNoise
  let direction: 'less' | 'more' | 'keep' = 'keep'
  if (noise < CLEAN_DEG_S && !unhandled) {
    if (rate >= MIN_LOOSEN_RATE_HZ) direction = 'less'
    else out.push({ kind: 'low-rate', severity: 'info', rateHz: rate, loosenOnly: true })
  }
  else if (noise > NOISY_DEG_S) direction = 'more'
  const to = direction === 'less' ? current + SLIDER_STEP : direction === 'more' ? current - SLIDER_STEP : current
  out.push({
    kind: 'gyro-slider',
    severity: direction === 'keep' ? 'ok' : direction === 'more' ? 'warn' : 'suggest',
    direction, from: current, to, noise,
    cli: direction === 'keep' ? [] : gyroSliderCli(to),
    blockedByResonance: unhandled && noise < CLEAN_DEG_S,
  })
  return out
}

/** All CLI lines of the given advice, ready to paste into the Betaflight CLI. */
export function cliScript(advice: Advice[]): string[] {
  const lines = advice.flatMap((x) => ('cli' in x ? x.cli : []))
  return lines.length ? [...lines, 'save'] : []
}
