import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { summarise } from './summary'

/** 30 s at 1 kHz, 40% throttle, four flips at 600 °/s that bounce back 100 °/s. No raw gyro, no punches. */
function flight(sys: Record<string, unknown> = {}, fs = 1000): FlightLog {
  const n = 30 * fs
  const time = new Float32Array(n), thr = new Float32Array(n).fill(1400), sp = new Float32Array(n), g = new Float32Array(n), zero = new Float32Array(n)
  let seed = 5
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5)
  for (let i = 0; i < n; i++) { time[i] = (i * 1e6) / fs; g[i] = rand() * 4 }
  for (let k = 0; k < 4; k++) {
    const t = (8 + 2 * k) * fs, stop = t + 0.3 * fs
    for (let i = t; i < stop; i++) { sp[i] = 600; g[i] += 600 }
    for (let i = stop; i < stop + 0.15 * fs; i++) g[i] -= 100 * Math.sin((Math.PI * (i - stop)) / (0.15 * fs))
  }
  return {
    index: 0, fieldNames: [], frames: n, durationS: 30, sampleRateHz: fs, levelModeShare: 0,
    sysConfig: { 'Firmware revision': 'Betaflight 4.4.3 (738127e7e) STM32F405', iterm_relax: 0, iterm_relax_cutoff: 15, anti_gravity_gain: 80, tpa_rate: 65, tpa_breakpoint: 1350, ...sys },
    columns: { time, 'rcCommand[3]': thr, 'setpoint[0]': sp, 'setpoint[1]': zero, 'gyroADC[0]': g, 'gyroADC[1]': zero },
  } as unknown as FlightLog
}

describe('summary', () => {
  it('makes the one actionable item the next step, with save, and asks to fly the missing checks', () => {
    const s = summarise(flight())
    expect(s.next?.area).toBe('tune')
    expect(s.next?.cli).toEqual(['set iterm_relax = RP', 'save'])
    expect(s.fly.map((i) => i.text.kind === 'key' && i.text.key)).toEqual(['tune.antiGravity.need', 'tune.tpa.need'])
    // No raw gyro: said once, about the log.
    expect(s.log.some((i) => i.text.kind === 'filter' && i.text.advice.kind === 'no-raw')).toBe(true)
  })

  it('puts filters before the finer PID settings', () => {
    const s = summarise(flight({ dshot_bidir: 1, dynamic_idle_min_rpm: 0 }))
    expect(s.next?.area).toBe('filters')
    expect(s.next?.cli).toEqual(['set dyn_idle_min_rpm = 30', 'save'])
    expect(s.later[0].area).toBe('tune')
  })

  it('lists a strong relax that still bounces as a check by hand, and only plain set lines to write', () => {
    const s = summarise(flight({ iterm_relax: 1, iterm_relax_cutoff: 10 }))
    expect(s.next?.weight).toBe('check')
    expect(s.next?.cli).toEqual([])
    expect([...(s.next ? [s.next] : []), ...s.later].every((i) => i.cli.every((l) => l.startsWith('set ') || l === 'save' || l === 'simplified_tuning apply'))).toBe(true)
  })
})
