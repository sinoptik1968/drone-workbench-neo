// What warms the motors: fast jitter in the motor commands. The PID loop passes gyro and D-term noise straight to
// the motors; the motor cannot follow it and turns it into heat. Measured as the part of each motor command that
// changes faster than about 50 Hz (the command minus its 10 ms average), RMS in % of the motor range, in the air.
import type { FlightLog } from './blackbox'

/** Average motor-command jitter in the air, % of the motor range; null without motor fields or rate. */
export function motorNoise(log: Pick<FlightLog, 'columns' | 'frames' | 'sampleRateHz' | 'sysConfig'>): number | null {
  const c = log.columns, n = log.frames, fs = log.sampleRateHz
  const thr = c['rcCommand[3]']
  const motors = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => c[`motor[${k}]`]).filter((m): m is Float32Array => !!m)
  if (!motors.length || !thr || !(fs > 200) || n < fs) return null
  const range = log.sysConfig.motorOutput as unknown[] | undefined
  const lo = Number(range?.[0] ?? 0), hi = Number(range?.[1] ?? 2047)
  const span = hi > lo ? hi - lo : 2047
  const w = Math.max(3, Math.round(fs * 0.01)) | 1
  const half = w >> 1
  let sum = 0, count = 0
  for (const m of motors) {
    // Running sum for the centred moving average.
    let acc = 0
    for (let i = 0; i < w && i < n; i++) acc += m[i]
    for (let i = half; i < n - half - 1; i++) {
      if (thr[i] > 1150) { const r = m[i] - acc / w; sum += r * r; count++ }
      acc += m[i + half + 1] - m[i - half]
    }
  }
  if (count < fs) return null
  const pct = (Math.sqrt(sum / count) / span) * 100
  // Constant motor columns (3D mode, motors not logged) give 0; a broken motor range gives nonsense.
  return pct > 0.005 && pct < 50 ? Math.round(pct * 100) / 100 : null
}

export type HeatLevel = 'cool' | 'warm' | 'hot'
/**
 * Motor jitter bands, % of the motor range, from 936 flights (his and public logs): half are below 1.25, three in
 * four below 2.1, nine in ten below 3.7. Tiny whoops sit high by nature. His 10" V4 was 0.7 in October and 2.6–3.3
 * on 26.11 with the pitch shake.
 */
export const HEAT_WARM = 2
export const HEAT_HOT = 4
export const heatLevel = (pct: number): HeatLevel => (pct >= HEAT_HOT ? 'hot' : pct >= HEAT_WARM ? 'warm' : 'cool')
