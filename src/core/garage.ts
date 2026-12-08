// «My drones»: what each drone in the data folder has, without connecting it, and a side-by-side of two
// drones. Settings come from the header of the drone's newest log: Betaflight writes every setting that
// matters for flight there (a settings copy, `diff all`, lists only what differs from the defaults).
import type { Passport } from './passport'

export type Group = 'build' | 'firmware' | 'pid' | 'rates' | 'filters' | 'motors' | 'other'

export interface Row { group: Group; name: string; a: string; b: string; same: boolean }

const ON_OFF = ['OFF', 'ON']
const ENUMS: Record<string, string[]> = {
  rates_type: ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICK'],
  fast_pwm_protocol: ['PWM', 'ONESHOT125', 'ONESHOT42', 'MULTISHOT', 'BRUSHED', 'DSHOT150', 'DSHOT300', 'DSHOT600', 'PROSHOT1000', 'DISABLED'],
  dshot_bidir: ON_OFF,
  simplified_pids_mode: ['OFF', 'RP', 'RPY'],
  simplified_gyro_filter: ON_OFF,
  simplified_dterm_filter: ON_OFF,
  rc_smoothing_mode: ON_OFF,
  ff_averaging: ['OFF', '2_POINT', '3_POINT', '4_POINT'],
  gyro_soft_type: ['PT1', 'BIQUAD', 'PT2', 'PT3'],
  dterm_filter_type: ['PT1', 'BIQUAD', 'PT2', 'PT3'],
  iterm_relax: ['OFF', 'RP', 'RPY', 'RP_INC', 'RPY_INC'],
}

/** Settings shown, by group, under the header names of the log; the PID rows read [P, I, D, D max, FF]. */
const SETTINGS: [Group, string[]][] = [
  ['firmware', ['firmwareVersion', 'Board information', 'pid_loop']],
  ['pid', ['rollPID', 'pitchPID', 'yawPID', 'simplified_pids_mode', 'simplified_master_multiplier', 'simplified_pi_gain', 'simplified_i_gain', 'simplified_d_gain', 'simplified_d_max_gain', 'simplified_feedforward_gain', 'tpa_rate', 'tpa_breakpoint', 'anti_gravity_gain', 'iterm_relax', 'iterm_relax_cutoff', 'ff_averaging', 'ff_smooth_factor', 'ff_jitter_factor', 'ff_boost', 'levelPID', 'angle_limit']],
  ['rates', ['rates_type', 'rc_rates', 'rates', 'rc_expo', 'thrMid', 'thrExpo', 'thr_hover', 'rc_smoothing_mode']],
  ['filters', ['simplified_gyro_filter', 'simplified_gyro_filter_multiplier', 'simplified_dterm_filter', 'simplified_dterm_filter_multiplier', 'gyro_lowpass_hz', 'gyro_lowpass_dyn_hz', 'gyro_lowpass2_hz', 'dterm_lpf_hz', 'dterm_lpf_dyn_hz', 'dterm_lpf2_hz', 'dyn_notch_count', 'dyn_notch_q', 'dyn_notch_min_hz', 'dyn_notch_max_hz', 'gyro_rpm_notch_harmonics', 'gyro_rpm_notch_q', 'gyro_rpm_notch_min']],
  ['motors', ['dshot_bidir', 'motor_poles', 'fast_pwm_protocol', 'motor_idle', 'dynamic_idle_min_rpm', 'motor_output_limit', 'thrust_linear', 'throttle_boost', 'vbat_sag_compensation', 'motor_kv']],
  ['other', ['ap_hover_throttle', 'airmode_activate_throttle']],
]

/** One header value as the pilot reads it; '' when the log does not have it (older firmware). */
export function shownSetting(c: Record<string, unknown> | null, key: string): string {
  if (!c) return ''
  if (key === 'pid_loop') {
    const loop = Number(c.looptime), denom = Number(c.pid_process_denom)
    return loop > 0 && denom > 0 ? `${(1000 / (loop * denom)).toFixed(1)} kHz` : ''
  }
  const v = c[key]
  if (v === undefined || v === null || v === '') return ''
  if (Array.isArray(v)) return v.map((x) => (x === null ? '—' : String(x))).join(' / ')
  const names = ENUMS[key]
  if (names?.length && typeof v === 'number') return names[v] ?? String(v)
  return String(v)
}

/** The two drones' settings, group by group; rows that neither log has are left out. */
export function compareSettings(a: Record<string, unknown> | null, b: Record<string, unknown> | null): Row[] {
  const out: Row[] = []
  for (const [group, keys] of SETTINGS) {
    for (const key of keys) {
      const x = shownSetting(a, key), y = shownSetting(b, key)
      if (!x && !y) continue
      out.push({ group, name: key === 'Board information' ? 'board' : key, a: x || '—', b: y || '—', same: x === y })
    }
  }
  return out
}

const PASSPORT_ROWS: (keyof Passport)[] = ['frameInch', 'frameModel', 'cameraAngle', 'propInch', 'propPitch', 'propBlades', 'propModel', 'motorSize', 'motorKv', 'motorBrand', 'motorPoles', 'cells', 'chemistry', 'batteryMah', 'weightDry', 'weightBattery']

/** The passports side by side; the name is the passport field (shown through its label). */
export function comparePassports(a: Passport, b: Passport): Row[] {
  return PASSPORT_ROWS.flatMap((key) => {
    const x = a[key] === undefined ? '' : String(a[key]), y = b[key] === undefined ? '' : String(b[key])
    return x || y ? [{ group: 'build' as const, name: key, a: x || '—', b: y || '—', same: x === y }] : []
  })
}
