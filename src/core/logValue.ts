// A CLI setting as the log header recorded it (the header names differ from the CLI names for some settings).
import type { FlightLog } from './blackbox'

/** Value of a CLI variable as recorded in the log header; '—' when the log does not say. */
export function logValue(log: FlightLog, name: string): string {
  const c = log.sysConfig
  const pick = (k: string, i?: number) => { const v = c[k]; return Array.isArray(v) ? v[i ?? 0] : v }
  const map: Record<string, unknown> = {
    dyn_idle_min_rpm: pick('dynamic_idle_min_rpm'),
    gyro_lpf1_static_hz: pick('gyro_lowpass_hz'),
    gyro_lpf1_dyn_min_hz: pick('gyro_lowpass_dyn_hz', 0),
    gyro_lpf1_dyn_max_hz: pick('gyro_lowpass_dyn_hz', 1),
    gyro_lpf2_static_hz: pick('gyro_lowpass2_hz'),
    thr_mid: pick('thrMid'),
    p_roll: pick('rollPID', 0), d_roll: pick('rollPID', 2), d_max_roll: pick('rollPID', 3),
    p_pitch: pick('pitchPID', 0), d_pitch: pick('pitchPID', 2), d_max_pitch: pick('pitchPID', 3),
    i_roll: pick('rollPID', 1), i_pitch: pick('pitchPID', 1), p_yaw: pick('yawPID', 0), i_yaw: pick('yawPID', 1),
    dterm_lpf1_static_hz: pick('dterm_lpf_hz'),
    dterm_lpf1_dyn_min_hz: pick('dterm_lpf_dyn_hz', 0),
    dterm_lpf1_dyn_max_hz: pick('dterm_lpf_dyn_hz', 1),
    dterm_lpf2_static_hz: pick('dterm_lpf2_hz'),
  }
  const v = name in map ? map[name] : c[name]
  return v === undefined || v === null ? '—' : String(v)
}

