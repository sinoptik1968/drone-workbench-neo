import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseLog, type FlightLog } from './blackbox'
import { parseSetLines } from './cli'
import { advisePid } from './pidAdvice'
import type { StepMetrics, StepResult } from './stepResponse'
import { actualRate, parseRcTuning, ratesCli, ratesFromLog, STYLE_TARGETS, STYLES, styleRates } from './styles'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

describe('ACTUAL rates curve (Betaflight applyActualRates)', () => {
  const r = { center: 100, max: 520, expo: 0.15 }
  it('starts at 0, ends at the max rate, is odd-symmetric', () => {
    expect(actualRate(r, 0)).toBe(0)
    expect(actualRate(r, 1)).toBeCloseTo(520, 6)
    expect(actualRate(r, -0.4)).toBeCloseTo(-actualRate(r, 0.4), 9)
  })
  it('has the center sensitivity as its slope at the center', () => {
    expect(actualRate(r, 0.001) / 0.001).toBeCloseTo(100, 0)
  })
  it('every style rises monotonically to its max', () => {
    for (const s of STYLES) {
      const t = styleRates(s)
      for (const axis of [t.roll, t.yaw]) {
        let prev = -1
        for (let i = 0; i <= 50; i++) { const v = actualRate(axis, i / 50); expect(v).toBeGreaterThan(prev); prev = v }
        expect(prev).toBeCloseTo(axis.max, 6)
      }
    }
  })
})

describe('reading rates', () => {
  it('parses MSP_RC_TUNING in Betaflight byte order', () => {
    // roll rc, roll expo, rates r/p/y, 0, thrMid, thrExpo, 0,0, yaw expo, yaw rc, pitch rc, pitch expo, ..., rates_type at 22
    const p = new Uint8Array(24)
    p.set([10, 15, 52, 52, 43, 0, 50, 20, 0, 0, 20, 10, 10, 15])
    p[22] = 3
    expect(parseRcTuning(p)).toEqual({
      type: 'ACTUAL',
      roll: { center: 100, max: 520, expo: 0.15 }, pitch: { center: 100, max: 520, expo: 0.15 }, yaw: { center: 100, max: 430, expo: 0.2 },
    })
  })

  it.skipIf(!existsSync(LOG))('reads the 3.5" rates from the log header', () => {
    const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
    expect(ratesFromLog(log)).toEqual({
      type: 'ACTUAL',
      roll: { center: 100, max: 520, expo: 0.15 }, pitch: { center: 100, max: 520, expo: 0.15 }, yaw: { center: 100, max: 430, expo: 0.2 },
    })
  })
})

describe('writing a style', () => {
  const current = { type: 'ACTUAL', roll: { center: 100, max: 520, expo: 0.15 }, pitch: { center: 100, max: 520, expo: 0.15 }, yaw: { center: 100, max: 430, expo: 0.2 } }

  it('sets only what differs, and the lines pass the CLI allow-list', () => {
    const cli = ratesCli(current, styleRates('free-hard'))
    expect(cli).toContain('set roll_srate = 100')
    expect(cli).toContain('set roll_expo = 50')
    expect(cli).not.toContain('set rates_type = ACTUAL')
    expect(cli.at(-1)).toBe('save')
    expect(() => parseSetLines(cli)).not.toThrow()
  })

  it('switches the rates type when the drone is not on ACTUAL, and is empty when nothing changes', () => {
    expect(ratesCli({ ...current, type: 'BETAFLIGHT' }, styleRates('race'))[0]).toBe('set rates_type = ACTUAL')
    expect(ratesCli(styleRates('race'), styleRates('race'))).toEqual([])
  })
})

describe('PID targets by style', () => {
  const log = { sampleRateHz: 4000, columns: { 'setpoint[0]': new Float32Array(1), 'gyroUnfilt[0]': new Float32Array(1) }, levelModeShare: 0, sysConfig: { rollPID: [68, 135, 41, 43, 170], pitchPID: [68, 135, 46, 48, 175] } } as unknown as FlightLog
  const result = (m: Partial<StepMetrics>): StepResult => ({
    axis: 0, step: new Float64Array(), dtMs: 0.25, windows: 30, issues: [],
    metrics: { steady: 1, peak: 1, peakMs: 30, overshootPct: 8, t50Ms: 10, t90Ms: 20, settleMs: 100, oscillations: 0, tailNoise: 0.01, ...m },
  })

  it('cinematic asks for damping earlier and never pushes a sharper response', () => {
    expect(advisePid(log, [result({ overshootPct: 14 })], undefined, STYLE_TARGETS['cine-soft'])[0].kind).toBe('damping-low')
    expect(advisePid(log, [result({ overshootPct: 14 })])[0].kind).toBe('pid-ok')
    expect(advisePid(log, [result({ overshootPct: 1 })], undefined, STYLE_TARGETS['cine-soft'])[0].kind).toBe('pid-ok')
  })

  it('racing flags a soft response earlier', () => {
    expect(advisePid(log, [result({ overshootPct: 4 })], undefined, STYLE_TARGETS.race)[0].kind).toBe('can-sharpen')
    expect(advisePid(log, [result({ overshootPct: 4 })])[0].kind).toBe('pid-ok')
  })

  it('racing accepts more overshoot before asking for D', () => {
    expect(advisePid(log, [result({ overshootPct: 30 })], undefined, STYLE_TARGETS.race)[0].kind).toBe('overshoot-moderate')
    expect(advisePid(log, [result({ overshootPct: 30 })])[0].kind).toBe('damping-low')
  })
})
