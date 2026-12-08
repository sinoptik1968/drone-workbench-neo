import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import { ffSpikiness, linkHz, stickSteps } from './sticks'

/**
 * 10 s at 1 kHz of slow stick sweeps. Feedforward follows the stick speed; with `steps` the radio sends a
 * new position only every `steps` ms, so feedforward jumps at each packet instead of moving smoothly.
 */
function flight(sys: Record<string, unknown> = {}, steps = 0, fs = 1000): FlightLog {
  const n = 10 * fs
  const cols: Record<string, Float32Array> = { time: new Float32Array(n) }
  for (const a of [0, 1]) {
    const sp = new Float32Array(n), f = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const at = steps ? Math.floor(i / steps) * steps : i
      sp[i] = 300 * Math.sin((2 * Math.PI * 0.7 * at) / fs)
    }
    // Feedforward ~ setpoint change per packet: smooth input gives a smooth curve, packets give spikes.
    for (let i = 1; i < n; i++) f[i] = (sp[i] - sp[i - 1]) * (steps ? 1 : 10) * 2
    cols[`setpoint[${a}]`] = sp; cols[`axisF[${a}]`] = f
  }
  for (let i = 0; i < n; i++) cols.time[i] = (i * 1e6) / fs
  return {
    index: 0, fieldNames: [], frames: n, durationS: 10, sampleRateHz: fs, levelModeShare: 0, columns: cols,
    sysConfig: { rollPID: [45, 80, 30, 30, 120], pitchPID: [47, 84, 34, 34, 125], rc_smoothing_rx_smoothed: 250, rc_smoothing_active_cutoffs_ff_sp_thr: [60, 60], ff_averaging: 0, ff_smooth_factor: 65, ff_jitter_factor: 7, ...sys },
  } as unknown as FlightLog
}

const step = (log: FlightLog, check: string) => stickSteps(log).find((s) => s.check === check)

describe('sticks and feedforward', () => {
  it('reads the radio packet rate from either header form', () => {
    expect(linkHz(flight())).toBe(250)
    expect(linkHz(flight({ rc_smoothing_rx_smoothed: undefined, rc_smoothing_rx_average: 26037 }))).toBe(38)
    expect(step(flight({ rc_smoothing_rx_smoothed: 50 }), 'link')!.variant).toBe('slow')
    expect(step(flight(), 'link')!.variant).toBe('ok')
  })

  it('tells smooth feedforward from packet spikes', () => {
    expect(ffSpikiness(flight())!).toBeLessThan(0.1)
    expect(ffSpikiness(flight({}, 20))!).toBeGreaterThan(0.5)
    expect(step(flight(), 'ffSpikes')!.verdict).toBe('ok')
  })

  it('smooths spiky feedforward one knob at a time', () => {
    expect(step(flight({}, 20), 'ffSpikes')!.cli).toEqual(['set feedforward_averaging = 2_POINT', 'save'])
    expect(parseSetLines(['set feedforward_averaging = 2_POINT'])).toEqual([{ name: 'feedforward_averaging', value: '2_POINT' }])
    expect(step(flight({ ff_averaging: 1 }, 20), 'ffSpikes')!.cli).toEqual(['set feedforward_smooth_factor = 75', 'save'])
    expect(step(flight({ ff_averaging: 1, ff_smooth_factor: 75 }, 20), 'ffSpikes')!.cli).toEqual(['set feedforward_jitter_factor = 10', 'save'])
    expect(step(flight({ ff_averaging: 1, ff_smooth_factor: 75, ff_jitter_factor: 20 }, 20), 'ffSpikes')!.variant).toBe('max')
  })

  it('says nothing about feedforward that is off', () => {
    expect(step(flight({ rollPID: [45, 80, 30, 30, 0], pitchPID: [47, 84, 34, 34, 0] }, 20), 'ffSpikes')).toBeUndefined()
  })
})
