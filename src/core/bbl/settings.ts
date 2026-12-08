// Flight controller settings from a recording's header lines.
//
// Every header line is kept under its own name (numbers as numbers, comma lists as number lists). On top of that
// come the names the rest of the app was written against (rollPID, thrMid, gyro_lowpass_hz, …): they gather the
// same setting across firmware versions, which renamed many of them over the years.
import type { Header } from './decode'

/** minthrottle when the header has none (newer firmware dropped it). */
export const DEFAULT_MINTHROTTLE = 1150

const NUMBER = /^-?\d+(\.\d+)?$/
const NUMBERS = /^-?\d+(\.\d+)?(,-?\d+(\.\d+)?)+$/

export function headerValue(text: string): unknown {
  const t = text.trim()
  if (NUMBER.test(t)) return Number(t)
  if (NUMBERS.test(t)) return t.split(',').map(Number)
  return text
}

/** Firmware version from the revision line: "Betaflight 4.4.3 (738127e7e) STM32F405" → "4.4.3". */
function version(revision: string): { full: string; short: string } | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(revision) ?? /(\d+)\.(\d+)/.exec(revision)
  if (!m) return null
  return { full: m[0], short: `${m[1]}.${m[2]}` }
}

export function settingsOf(h: Header): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, value] of h.order) out[name] = headerValue(value)
  const get = (name: string) => out[name]
  const list = (name: string): number[] | null => {
    const v = get(name)
    return Array.isArray(v) ? (v as number[]) : typeof v === 'number' ? [v] : null
  }
  const first = (...names: string[]) => { for (const n of names) if (get(n) !== undefined) return get(n); return undefined }
  const alias = (to: string, ...from: string[]) => { const v = first(...from); if (v !== undefined) out[to] = v }

  // Firmware.
  // Only Betaflight's version numbers mean Betaflight features; EmuFlight 3.7 or Rotorflight 4.3 must not
  // pass for Betaflight 3.7 / 4.3.
  const revision = String(get('Firmware revision') ?? '')
  const v = /^(Betaflight|ButterFlight)\s/.test(revision) ? version(revision) : null
  out.firmwareVersion = v ? v.full : '0.0.0'
  out.firmware = v ? v.short : 0

  // PID per axis: P, I, D, then D max (D min before Betaflight 4.5... renamed), then feedforward.
  const dExtra = list('d_max') ?? list('d_min')
  const ff = list('ff_weight')
  ;(['roll', 'pitch', 'yaw'] as const).forEach((axis, k) => {
    const pid = list(`${axis}PID`)
    if (!pid) { out[`${axis}PID`] = [null, null, null]; return }
    out[`${axis}PID`] = [...pid.slice(0, 3), ...(dExtra ? [dExtra[k] ?? null] : []), ...(ff ? [ff[k] ?? null] : [])]
  })

  // Throttle curve.
  alias('thrMid', 'thr_mid')
  alias('thrExpo', 'thr_expo')
  alias('tpa_rate', 'tpa_rate', 'dynThrPID')

  // Stick rates: one value per axis since Betaflight 3.3; before, roll and pitch shared one and yaw had its own.
  const perAxis = (to: string, rp: string[], yaw: string[]) => {
    if (Array.isArray(out[to])) return
    const a = first(...rp), y = first(...yaw)
    out[to] = typeof a === 'number' ? [a, a, typeof y === 'number' ? y : null] : [null, null, null]
  }
  perAxis('rc_rates', ['rc_rate', 'rcRate'], ['rc_rate_yaw', 'rcYawRate'])
  perAxis('rc_expo', ['rc_expo', 'rcExpo'], ['rc_expo_yaw', 'rcYawExpo'])
  for (const n of ['rates', 'levelPID', 'rc_smoothing_active_cutoffs_ff_sp_thr']) if (out[n] === undefined) out[n] = [null, null, null]

  // Gyro and D-term lowpass filters (names before Betaflight 4.3 were already these).
  alias('gyro_lowpass_hz', 'gyro_lpf1_static_hz', 'gyro_lowpass_hz')
  alias('gyro_lowpass_dyn_hz', 'gyro_lpf1_dyn_hz', 'gyro_lowpass_dyn_hz')
  alias('gyro_lowpass2_hz', 'gyro_lpf2_static_hz', 'gyro_lowpass2_hz')
  for (const n of ['gyro_lowpass_dyn_hz', 'dterm_lpf_dyn_hz']) if (out[n] === undefined) out[n] = [null, null]
  alias('gyro_soft_type', 'gyro_lpf1_type', 'gyro_lowpass_type', 'gyro_soft_type')
  // Betaflight 4.0–4.2 wrote dterm_lowpass…, 4.3+ dterm_lpf1…/lpf2….
  alias('dterm_lpf_hz', 'dterm_lpf1_static_hz', 'dterm_lowpass_hz', 'dterm_lpf_hz')
  alias('dterm_lpf_dyn_hz', 'dterm_lpf1_dyn_hz', 'dterm_lowpass_dyn_hz', 'dterm_lpf_dyn_hz')
  alias('dterm_lpf2_hz', 'dterm_lpf2_static_hz', 'dterm_lowpass2_hz', 'dterm_lpf2_hz')
  alias('dterm_filter_type', 'dterm_lpf1_type', 'dterm_filter_type')

  // Betaflight 2.x and 3.0.0 wrote these lowpass frequencies in hundredths of a hertz (11000 = 110 Hz).
  const [major, minor, patch] = v ? v.full.split('.').map(Number) : [NaN, NaN, NaN]
  if (major < 3 || (major === 3 && minor === 0 && (patch || 0) === 0)) {
    for (const n of ['gyro_lowpass_hz', 'dterm_lpf_hz']) if (typeof out[n] === 'number') out[n] = (out[n] as number) / 100
  }

  // RPM filter.
  alias('gyro_rpm_notch_harmonics', 'rpm_filter_harmonics', 'gyro_rpm_notch_harmonics')
  alias('gyro_rpm_notch_min', 'rpm_filter_min_hz', 'gyro_rpm_notch_min')
  alias('gyro_rpm_notch_q', 'rpm_filter_q', 'gyro_rpm_notch_q')

  // Feedforward.
  alias('ff_averaging', 'feedforward_averaging', 'ff_averaging')
  alias('ff_boost', 'feedforward_boost', 'ff_boost')
  alias('ff_jitter_factor', 'feedforward_jitter_factor', 'ff_jitter_factor')
  alias('ff_smooth_factor', 'feedforward_smooth_factor', 'ff_smooth_factor')

  // Motors, idle, battery.
  alias('fast_pwm_protocol', 'motor_pwm_protocol', 'fast_pwm_protocol')
  alias('dynamic_idle_min_rpm', 'dyn_idle_min_rpm', 'dynamic_idle_min_rpm')
  // Idle is written in hundredths of a percent (550 = 5.5 %).
  const idle = get('motor_idle')
  out.motor_idle = typeof idle === 'number' ? idle / 100 : null
  const dshotIdle = get('dshot_idle_value')
  if (typeof dshotIdle === 'number') out.digitalIdleOffset = dshotIdle / 100
  // Newer Betaflight writes no minthrottle; 1150 was its old default.
  if (out.minthrottle === undefined) out.minthrottle = DEFAULT_MINTHROTTLE
  if (out.thrust_linear === undefined) out.thrust_linear = null
  alias('vbatscale', 'vbat_scale', 'vbatscale')
  alias('simplified_d_max_gain', 'simplified_d_max_gain', 'simplified_dmax_gain')

  // RC smoothing.
  alias('rc_smoothing_mode', 'rc_smoothing', 'rc_smoothing_type', 'rc_smoothing_mode')
  if (out.rc_smoothing_mode === undefined) out.rc_smoothing_mode = null
  for (const n of ['rc_smoothing_rx_average', 'rc_smoothing_rx_smoothed']) if (out[n] === undefined) out[n] = null

  // Values the app falls back to when the header has none (very old or cut-down logs).
  // Before motorOutput existed (Betaflight 2.x–3.1) the motor range was minthrottle…maxthrottle.
  if (out.motorOutput === undefined) {
    const min = headerValue(h.lines.minthrottle ?? ''), max = headerValue(h.lines.maxthrottle ?? '')
    out.motorOutput = typeof min === 'number' ? [min, typeof max === 'number' ? max : null] : [null, null]
  }
  const fallback: Record<string, unknown> = { acc_1G: 2048, maxthrottle: 1850, vbatref: 4095, vbatscale: 110, motor_poles: 1 }
  for (const [k, v] of Object.entries(fallback)) if (out[k] === undefined) out[k] = v

  // Logging rate: P frames per loop iterations.
  out.frameIntervalI = h.iInterval
  out.frameIntervalPNum = h.pNum
  out.frameIntervalPDenom = h.pDenom
  return out
}
