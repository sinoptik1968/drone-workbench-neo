import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { pidaStep } from './pidaReference'
import { metricsOf, stepResponse } from './stepResponse'

/** Random stick steps through a known second-order system: both methods must find its overshoot. */
function synthetic(zeta: number, wnHz: number, fs = 2000, seconds = 60): FlightLog {
  const n = fs * seconds, sp = new Float32Array(n), gy = new Float32Array(n), thr = new Float32Array(n).fill(1500)
  let target = 0, y = 0, v = 0, seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const wn = 2 * Math.PI * wnHz, dt = 1 / fs
  for (let i = 0; i < n; i++) {
    if (i % Math.round(fs * (0.15 + rnd() * 0.3)) === 0) target = (rnd() - 0.5) * 600
    sp[i] = target
    v += (wn * wn * (target - y) - 2 * zeta * wn * v) * dt
    y += v * dt
    gy[i] = y + (rnd() - 0.5) * 4
  }
  return { frames: n, sampleRateHz: fs, durationS: seconds, levelModeShare: 0, sysConfig: {}, fieldNames: [], index: 0,
    columns: { 'setpoint[0]': sp, 'gyroADC[0]': gy, 'rcCommand[3]': thr } } as unknown as FlightLog
}

describe('PID-Analyzer reference', () => {
  // ζ = 0.45 → 20% overshoot, ζ = 0.7 → 4.6%.
  it.each([[0.45, 20.5], [0.7, 4.6]])('ζ=%s: both find ~%s%% overshoot', (zeta, expected) => {
    const log = synthetic(zeta, 12)
    const ref = pidaStep(log, 0)!
    const ours = stepResponse(log, 0)
    expect(metricsOf(ref.step, ref.dtMs).overshootPct).toBeCloseTo(expected, -1)
    expect(ours.metrics!.overshootPct).toBeCloseTo(expected, -1)
  }, 30000)
})
