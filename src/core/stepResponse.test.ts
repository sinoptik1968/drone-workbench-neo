import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseLog, type FlightLog } from './blackbox'
import { metricsOf, stepResponse } from './stepResponse'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

/**
 * Synthetic flight: random stick steps fed through a second-order system with known damping.
 * ζ = 0.4 gives ~25% overshoot, ζ = 0.8 gives ~1.5%.
 */
function simulate(zeta: number, wn = 2 * Math.PI * 12, seconds = 40, fs = 2000): FlightLog {
  const n = seconds * fs, dt = 1 / fs
  const sp = new Float32Array(n), gy = new Float32Array(n), thr = new Float32Array(n).fill(1500), time = new Float32Array(n)
  let target = 0, x = 0, v = 0, seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  for (let i = 0; i < n; i++) {
    if (i % Math.round(fs * 0.4) === 0) target = (rand() - 0.5) * 600
    const a = wn * wn * (target - x) - 2 * zeta * wn * v
    v += a * dt; x += v * dt
    sp[i] = target; gy[i] = x + (rand() - 0.5) * 2; time[i] = i * dt * 1e6
  }
  return { index: 0, sysConfig: {}, fieldNames: [], frames: n, durationS: seconds, sampleRateHz: fs,
    columns: { time, 'setpoint[0]': sp, 'gyroADC[0]': gy, 'rcCommand[3]': thr } }
}

describe('step response', () => {
  it('measures overshoot of an underdamped system', () => {
    const r = stepResponse(simulate(0.4), 0)
    expect(r.metrics).not.toBeNull()
    expect(r.metrics!.steady).toBeGreaterThan(0.9)
    expect(r.metrics!.steady).toBeLessThan(1.1)
    expect(r.metrics!.overshootPct).toBeGreaterThan(18)
    expect(r.metrics!.overshootPct).toBeLessThan(32)
  })

  it('sees a well-damped system as flat', () => {
    const m = stepResponse(simulate(0.8), 0).metrics!
    expect(m.overshootPct).toBeLessThan(6)
    expect(m.oscillations).toBe(0)
  })

  it('metrics of an ideal first-order step', () => {
    const dt = 0.25, step = new Float64Array(2000).map((_, i) => 1 - Math.exp(-(i * dt) / 20))
    const m = metricsOf(step, dt)
    expect(m.overshootPct).toBeCloseTo(0, 1)
    expect(m.t50Ms).toBeCloseTo(20 * Math.LN2, 0)
  })
})

describe.skipIf(!existsSync(LOG))('3.5" log', () => {
  // Same numbers as PID-Analyzer on this flight (checked with pidaReference.ts); speed matters in the app.
  it('finds a usable estimate quickly', () => {
    const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
    for (const axis of [0, 1]) {
      const t0 = performance.now()
      const r = stepResponse(log, axis)
      expect(performance.now() - t0).toBeLessThan(3000)
      expect(r.windows).toBeGreaterThan(80)
      expect(r.issues).not.toContain('poor-tracking-estimate')
    }
  })
})
