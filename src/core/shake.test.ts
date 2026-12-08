import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { advisePid, shakeStep } from './pidAdvice'
import { findShake, shaking, type AxisShake } from './shake'

/** Calm flight: sticks still, hover throttle; `shake` adds a sine on an axis' gyro, D and P terms. */
function calmFlight(shake: { axis: number; hz: number; dps: number; d: number; p: number }[], seconds = 20, header: Record<string, unknown> = {}): FlightLog {
  const fs = 2000, n = seconds * fs
  const col = () => new Float32Array(n)
  const c: Record<string, Float32Array> = { time: col(), 'rcCommand[3]': col() }
  for (const a of [0, 1, 2]) { c[`setpoint[${a}]`] = col(); c[`gyroADC[${a}]`] = col(); c[`axisP[${a}]`] = col(); c[`axisD[${a}]`] = col() }
  let seed = 3
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5 }
  for (let i = 0; i < n; i++) {
    c.time[i] = (i * 1e6) / fs
    c['rcCommand[3]'][i] = 1350
    for (const a of [0, 1]) { c[`gyroADC[${a}]`][i] = noise() * 2; c[`axisP[${a}]`][i] = noise(); c[`axisD[${a}]`][i] = noise() }
    for (const s of shake) {
      const w = Math.sin((2 * Math.PI * s.hz * i) / fs)
      c[`gyroADC[${s.axis}]`][i] += s.dps * Math.SQRT2 * w
      c[`axisD[${s.axis}]`][i] += s.d * Math.SQRT2 * w
      c[`axisP[${s.axis}]`][i] += s.p * Math.SQRT2 * w
    }
  }
  return { index: 0, sysConfig: { 'Firmware revision': 'Betaflight 2026.6.2 (x) STM32F405', ...header }, fieldNames: Object.keys(c), frames: n, columns: c, durationS: seconds, sampleRateHz: fs, levelModeShare: 0 }
}

describe('shake with the sticks still', () => {
  it('finds his 10" case: pitch at 54 Hz driven by D, roll calm', () => {
    const [roll, pitch] = findShake(calmFlight([{ axis: 1, hz: 54, dps: 15, d: 60, p: 20 }]))
    expect(pitch).not.toBeNull()
    expect(Math.abs(pitch!.hz - 54)).toBeLessThan(2)
    expect(pitch!.dps).toBeGreaterThan(12)
    expect(pitch!.dps).toBeLessThan(18)
    expect(pitch!.by).toBe('D')
    expect(shaking(pitch)).toBe(true)
    expect(shaking(roll)).toBe(false)
  })

  it('says P when P drives it, and nothing without enough calm flight', () => {
    const [roll] = findShake(calmFlight([{ axis: 0, hz: 35, dps: 8, d: 5, p: 30 }]))
    expect(roll!.by).toBe('P')
    expect(findShake(calmFlight([{ axis: 1, hz: 54, dps: 15, d: 60, p: 20 }], 2))).toEqual([null, null])
  })
})

describe('one small step against the shake', () => {
  const pitchD: AxisShake = { axis: 1, hz: 54, dps: 15, p: 20, d: 60, by: 'D', calmS: 30 }
  const rollD: AxisShake = { ...pitchD, axis: 0 }
  const sliders = { simplified_pids_mode: 2, simplified_d_gain: 120, simplified_pi_gain: 100, simplified_pitch_d_gain: 100, simplified_pitch_pi_gain: 100 }

  it('pitch only, sliders on: the pitch D slider down 15 % (his V4: 100 → 85)', () => {
    const s = shakeStep(calmFlight([], 5, sliders), [pitchD])!
    expect(s).toMatchObject({ kind: 'shake', term: 'D', param: 'simplified_pitch_d_gain', from: 100, to: 85, ratio: 3 })
    expect(s.kind === 'shake' && s.cli).toEqual(['set simplified_pitch_d_gain = 85', 'simplified_tuning apply'])
  })

  it('roll only: the D slider down and the pitch ratio up, so pitch stays', () => {
    const s = shakeStep(calmFlight([], 5, sliders), [rollD])!
    expect(s.kind === 'shake' && s.cli).toEqual(['set simplified_d_gain = 100', 'set simplified_pitch_d_gain = 120', 'simplified_tuning apply'])
  })

  it('both axes: the D slider down', () => {
    const s = shakeStep(calmFlight([], 5, sliders), [pitchD, rollD])!
    expect(s.kind === 'shake' && s.cli).toEqual(['set simplified_d_gain = 100', 'simplified_tuning apply'])
  })

  it('without sliders: D and D max of that axis down 15 %; P-driven: P down 10 %', () => {
    const hand = { rollPID: [35, 63, 28, 38, 47], pitchPID: [37, 67, 32, 44, 49] }
    const d = shakeStep(calmFlight([], 5, hand), [pitchD])!
    expect(d.kind === 'shake' && d.cli).toEqual(['set d_pitch = 27', 'set d_max_pitch = 37'])
    const p = shakeStep(calmFlight([], 5, hand), [{ ...pitchD, by: 'P', p: 60, d: 20 }])!
    expect(p.kind === 'shake' && p.cli).toEqual(['set p_pitch = 33'])
  })
})

describe('«Меня устраивает» and «Продолжить»', () => {
  const sliders = { simplified_pids_mode: 2, simplified_d_gain: 120, simplified_pi_gain: 100, simplified_pitch_d_gain: 100, simplified_pitch_pi_gain: 100 }
  const flight = (dps: number) => ({ ...calmFlight([{ axis: 1, hz: 54, dps, d: 60, p: 20 }], 20, sliders), fieldNames: [] })

  it('without a choice the shake step comes first', () => {
    expect(advisePid(flight(15), [])[0]).toMatchObject({ kind: 'shake', param: 'simplified_pitch_d_gain' })
  })

  it('an accepted shake stays quiet while it is not 1.5 times stronger', () => {
    const a = advisePid(flight(15), [], undefined, undefined, { dps: 12, hz: 54, date: '2026-11-26' })
    expect(a.some((x) => x.kind === 'shake')).toBe(false)
    expect(a.find((x) => x.kind === 'shake-accepted')).toMatchObject({ accepted: 12, date: '2026-11-26' })
  })

  it('a clearly stronger shake brings the step back and says so', () => {
    const a = advisePid(flight(15), [], undefined, undefined, { dps: 6, hz: 54, date: '2026-11-26' })
    expect(a[0]).toMatchObject({ kind: 'shake', worse: 6 })
  })
})
