import { describe, expect, it } from 'vitest'
import { STYLE_TARGETS } from './styles'
import type { FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import { tuneSteps } from './tuning'

interface Opts { flips?: number; bounce?: number; punches?: number; punchError?: number; highS?: number; highWobble?: number }

/**
 * Synthetic 1 kHz flight at 40% throttle with light gyro noise. Flips: 0.3 s at 600 °/s, then the gyro turns
 * back by `bounce`. Punches: throttle 30 → 90% with the nose swinging `punchError`. Then `highS` seconds at
 * 85% throttle with a 40 Hz wobble of `highWobble`.
 */
function flight(o: Opts, sys: Record<string, unknown> = {}, fs = 1000): FlightLog {
  const { flips = 0, bounce = 0, punches = 0, punchError = 0, highS = 0, highWobble = 0 } = o
  const seconds = 8 + flips * 2 + punches * 2 + highS + 2, n = seconds * fs
  const time = new Float32Array(n), thr = new Float32Array(n).fill(1400)
  const sp = [new Float32Array(n), new Float32Array(n)], g = [new Float32Array(n), new Float32Array(n)]
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5)
  for (let i = 0; i < n; i++) { time[i] = (i * 1e6) / fs; g[0][i] = rand() * 4; g[1][i] = rand() * 4 }
  let t = 8 * fs
  for (let k = 0; k < flips; k++, t += 2 * fs) {
    for (let i = t; i < t + 0.3 * fs; i++) { sp[0][i] = 600; g[0][i] += 600 }
    const stop = t + 0.3 * fs
    for (let i = stop; i < stop + 0.15 * fs; i++) g[0][i] -= bounce * Math.sin((Math.PI * (i - stop)) / (0.15 * fs))
  }
  for (let k = 0; k < punches; k++, t += 2 * fs) {
    for (let i = t; i < t + 2 * fs; i++) thr[i] = i < t + 0.5 * fs ? 1300 : i < t + 0.6 * fs ? 1300 + (600 * (i - t - 0.5 * fs)) / (0.1 * fs) : 1900
    for (let i = t + 0.5 * fs; i < t + 0.9 * fs; i++) g[1][i] += punchError * Math.SQRT2 * Math.sin((2 * Math.PI * 5 * i) / fs)
  }
  for (let i = t; i < t + highS * fs; i++) {
    thr[i] = 1850
    g[0][i] += highWobble * Math.SQRT2 * Math.sin((2 * Math.PI * 40 * i) / fs)
  }
  return {
    index: 0, fieldNames: [], frames: n, durationS: seconds, sampleRateHz: fs, levelModeShare: 0,
    sysConfig: { 'Firmware revision': 'Betaflight 4.4.3 (738127e7e) STM32F405', iterm_relax: 1, iterm_relax_cutoff: 15, anti_gravity_gain: 80, tpa_rate: 65, tpa_breakpoint: 1350, ...sys },
    columns: { time, 'rcCommand[3]': thr, 'setpoint[0]': sp[0], 'setpoint[1]': sp[1], 'gyroADC[0]': g[0], 'gyroADC[1]': g[1] },
  } as unknown as FlightLog
}

const step = (log: FlightLog, check: string) => tuneSteps(log).find((s) => s.check === check)!

describe('fine tuning', () => {
  it('asks for flips, punches and full throttle when the flight has none', () => {
    expect(tuneSteps(flight({})).map((s) => s.verdict)).toEqual(['need-data', 'need-data', 'need-data'])
    expect(step(flight({ flips: 2, bounce: 100 }), 'relax').verdict).toBe('need-data')
  })

  it('leaves a small bounce-back alone', () => {
    expect(step(flight({ flips: 4, bounce: 20 }), 'relax').verdict).toBe('ok')
  })

  it('turns I-term relax on, or lowers its cutoff, for a visible bounce-back', () => {
    const off = step(flight({ flips: 4, bounce: 100 }, { iterm_relax: 0 }), 'relax')
    expect(off.cli).toEqual(['set iterm_relax = RP', 'save'])
    expect(parseSetLines(off.cli!)).toEqual([{ name: 'iterm_relax', value: 'RP' }])
    expect(step(flight({ flips: 4, bounce: 100 }), 'relax').cli).toEqual(['set iterm_relax_cutoff = 10', 'save'])
    // Already at 10: no lower, the bounce is D's or feedforward's.
    const strong = step(flight({ flips: 4, bounce: 100 }, { iterm_relax_cutoff: 10 }), 'relax')
    expect(strong.verdict).toBe('note')
    expect(strong.cli).toBeUndefined()
  })

  it('lowers I-term relax as far as the flying style allows, like top pilots\' presets', () => {
    const bounce = flight({ flips: 4, bounce: 100 }, { iterm_relax_cutoff: 10 })
    // Cinematic and long range go down to 5 (UAV Tech, Chris Rosser); freestyle stops at 10; racing at 15.
    expect(tuneSteps(bounce, STYLE_TARGETS['long-range'].relaxCutoffMin).find((s) => s.check === 'relax')!.cli).toEqual(['set iterm_relax_cutoff = 5', 'save'])
    expect(tuneSteps(bounce, STYLE_TARGETS['free-soft'].relaxCutoffMin).find((s) => s.check === 'relax')!.verdict).toBe('note')
    const race = flight({ flips: 4, bounce: 100 }, { iterm_relax_cutoff: 45 })
    expect(tuneSteps(race, STYLE_TARGETS.race.relaxCutoffMin).find((s) => s.check === 'relax')!.cli).toEqual(['set iterm_relax_cutoff = 40', 'save'])
  })

  it('gives no anti-gravity verdict on Betaflight 4.3, which still had the old 2000–15000 scale', () => {
    const old = flight({ flips: 4, bounce: 100 }, { 'Firmware revision': 'Betaflight 4.3.1 (8d4f005) STM32F405', anti_gravity_gain: 3500 })
    expect(tuneSteps(old).some((s) => s.check === 'antiGravity')).toBe(false)
    expect(tuneSteps(old).some((s) => s.check === 'relax')).toBe(true)
  })

  it('raises anti-gravity when the nose swings on punches, and stops at 150', () => {
    expect(step(flight({ punches: 4, punchError: 5 }), 'antiGravity').verdict).toBe('ok')
    const s = step(flight({ punches: 4, punchError: 60 }), 'antiGravity')
    expect(s.cli).toEqual(['set anti_gravity_gain = 100', 'save'])
    expect(step(flight({ punches: 4, punchError: 60 }, { anti_gravity_gain: 150 }), 'antiGravity').verdict).toBe('note')
  })

  it('raises TPA for wobble only at high throttle, then moves the breakpoint', () => {
    expect(step(flight({ highS: 3, highWobble: 2 }), 'tpa').verdict).toBe('ok')
    expect(step(flight({ highS: 3, highWobble: 20 }), 'tpa').cli).toEqual(['set tpa_rate = 75', 'save'])
    expect(step(flight({ highS: 3, highWobble: 20 }, { tpa_rate: 80 }), 'tpa').cli).toEqual(['set tpa_breakpoint = 1250', 'save'])
    for (const s of tuneSteps(flight({ flips: 4, bounce: 100, punches: 4, punchError: 60, highS: 3, highWobble: 20 }))) parseSetLines(s.cli ?? [])
  })

  it('says nothing for firmware older than 4.3', () => {
    expect(tuneSteps(flight({ flips: 4, bounce: 100 }, { 'Firmware revision': 'Betaflight 3.1.5 (4646f9d) OMNIBUSF4' }))).toEqual([])
  })
})
