import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseLog, type FlightLog } from './blackbox'
import { adviseFilters, cliScript, gyroSliderCli } from './filterAdvice'
import { analyseFilters, type FilterAnalysis, type Resonance } from './filterAnalysis'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

const fakeLog = (cfg: Record<string, unknown>, durationS = 60) =>
  ({ sysConfig: { dshot_bidir: 1, motor_poles: 14, dynamic_idle_min_rpm: 30, dyn_notch_min_hz: 100, dyn_notch_max_hz: 600, dyn_notch_count: 1, simplified_gyro_filter_multiplier: 100, ...cfg }, durationS, sampleRateHz: 4000, columns: { 'setpoint[0]': new Float32Array(1), 'gyroUnfilt[0]': new Float32Array(1) } }) as unknown as FlightLog

const res = (hz: number, filteredProminenceDb: number): Resonance => ({ hz, throttle: [20, 60], prominenceDb: 8, filteredProminenceDb, binsSeen: 8, binsChecked: 18 })

const fakeAnalysis = (over: Partial<FilterAnalysis>) =>
  ({ filteredNoise: 2, rpmTelemetryMatches: true, resonances: [], throttleBinsChecked: 18, ...over }) as FilterAnalysis

const kinds = (advice: ReturnType<typeof adviseFilters>) => advice.map((a) => a.kind)

describe('filter advice rules', () => {
  it('clean log without resonances: one step less filtering', () => {
    const advice = adviseFilters(fakeLog({}), fakeAnalysis({ filteredNoise: 0.5 }))
    const slider = advice.find((a) => a.kind === 'gyro-slider')
    expect(slider).toMatchObject({ direction: 'less', from: 100, to: 110 })
  })

  it('noisy log: one step more filtering', () => {
    const slider = adviseFilters(fakeLog({ simplified_gyro_filter_multiplier: 120 }), fakeAnalysis({ filteredNoise: 4 })).find((a) => a.kind === 'gyro-slider')
    expect(slider).toMatchObject({ direction: 'more', from: 120, to: 110 })
  })

  it('unhandled resonance blocks reducing filters and adds a notch', () => {
    const advice = adviseFilters(fakeLog({}), fakeAnalysis({ filteredNoise: 0.5, resonances: [res(320, 5)] }))
    expect(advice.find((a) => a.kind === 'gyro-slider')).toMatchObject({ direction: 'keep', blockedByResonance: true })
    expect(advice.find((a) => a.kind === 'resonance')).toMatchObject({ handled: false, fix: 'notch-count', cli: ['set dyn_notch_count = 2'] })
  })

  it('resonance below the notch range lowers dyn_notch_min_hz', () => {
    const r = adviseFilters(fakeLog({}), fakeAnalysis({ resonances: [res(90, 6)] })).find((a) => a.kind === 'resonance')
    expect(r).toMatchObject({ fix: 'notch-min', cli: ['set dyn_notch_min_hz = 70'] })
  })

  it('handled resonance needs no change', () => {
    const r = adviseFilters(fakeLog({}), fakeAnalysis({ resonances: [res(320, 1)] })).find((a) => a.kind === 'resonance')
    expect(r).toMatchObject({ handled: true, cli: [] })
  })

  it('RPM checks', () => {
    expect(kinds(adviseFilters(fakeLog({ dshot_bidir: 0 }), fakeAnalysis({ rpmTelemetryMatches: null })))).toContain('rpm-off')
    expect(kinds(adviseFilters(fakeLog({}), fakeAnalysis({ rpmTelemetryMatches: false })))).toContain('rpm-mismatch')
    expect(kinds(adviseFilters(fakeLog({ dynamic_idle_min_rpm: 0 }), fakeAnalysis({})))).toContain('dyn-idle-off')
    expect(adviseFilters(fakeLog({ dynamic_idle_min_rpm: 0 }), fakeAnalysis({}), { propInch: 10 }).find((a) => a.kind === 'dyn-idle-off')).toMatchObject({ cli: ['set dyn_idle_min_rpm = 20'], value: 20, propInch: 10 })
  })

  it('short logs are flagged', () => {
    expect(kinds(adviseFilters(fakeLog({}, 8), fakeAnalysis({})))).toContain('short-log')
  })

  it('slider CLI scales the Betaflight defaults', () => {
    expect(gyroSliderCli(110)).toEqual([
      'set simplified_gyro_filter_multiplier = 110', 'set gyro_lpf1_static_hz = 275',
      'set gyro_lpf1_dyn_min_hz = 275', 'set gyro_lpf1_dyn_max_hz = 550', 'set gyro_lpf2_static_hz = 550',
    ])
  })
})

describe.skipIf(!existsSync(LOG))('3.5" log', () => {
  const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
  const analysis = analyseFilters(log)

  it('measures the filters and finds the ~320 Hz line', () => {
    expect(analysis.rawNoise).toBeGreaterThan(5)
    expect(analysis.filteredNoise).toBeLessThan(1)
    expect(analysis.reductionDb).toBeGreaterThan(20)
    expect(analysis.rpmTelemetryMatches).toBe(true)
    expect(analysis.motorShare).toBeGreaterThan(0.5)
    expect(analysis.resonances[0].hz).toBeGreaterThan(300)
    expect(analysis.resonances[0].hz).toBeLessThan(345)
  })

  it('suggests a second notch and dynamic idle, keeps the gyro slider', () => {
    const advice = adviseFilters(log, analysis)
    expect(kinds(advice)).toEqual(expect.arrayContaining(['rpm-ok', 'dyn-idle-off', 'resonance', 'gyro-slider']))
    expect(advice.find((a) => a.kind === 'gyro-slider')).toMatchObject({ direction: 'keep', blockedByResonance: true })
    expect(cliScript(advice)).toEqual(['set dyn_idle_min_rpm = 30', 'set dyn_notch_count = 2', 'save'])
  })
})

// Cases found on other pilots' public logs (empty arm/disarm, Betaflight 3.x, 250 Hz and 1 kHz logging).
describe('filter advice only where the log can show it', () => {
  const withLog = (over: Partial<FlightLog>) => ({ ...fakeLog({}), ...over }) as FlightLog
  it('an empty flight gets only the «too little data» note', () => {
    expect(kinds(adviseFilters(fakeLog({}, 0.7), fakeAnalysis({ filteredNoise: 0, throttleBinsChecked: 0 })))).toEqual(['short-log'])
  })
  it('no raw gyro: says so, no slider built on nothing', () => {
    expect(kinds(adviseFilters(withLog({ columns: {} }), fakeAnalysis({ filteredNoise: 0.5 })))).toEqual(['rpm-ok', 'no-raw'])
  })
  it('250 Hz log: no filter advice', () => {
    const advice = adviseFilters(withLog({ sampleRateHz: 250 }), fakeAnalysis({ filteredNoise: 0.3 }))
    expect(advice.at(-1)).toMatchObject({ kind: 'low-rate', loosenOnly: false, rateHz: 250 })
    expect(kinds(advice)).not.toContain('gyro-slider')
  })
  it('1 kHz log: no weakening the filter, but other advice stays', () => {
    const advice = adviseFilters(withLog({ sampleRateHz: 1000 }), fakeAnalysis({ filteredNoise: 0.5 }))
    expect(advice.find((a) => a.kind === 'low-rate')).toMatchObject({ loosenOnly: true })
    expect(advice.find((a) => a.kind === 'gyro-slider')).toMatchObject({ direction: 'keep', cli: [] })
  })
  it('a wing (one motor): no quad advice at all', () => {
    const wing = { ...fakeLog({}), fieldNames: ['time', 'motor[0]', 'servo[3]'] } as unknown as FlightLog
    expect(adviseFilters(wing, fakeAnalysis({ filteredNoise: 0.5 }))).toEqual([{ kind: 'not-multirotor', severity: 'warn', motors: 1 }])
  })
  it('firmware without the filter slider (before 4.3): no slider CLI, no RPM advice without bidir support', () => {
    const advice = adviseFilters(fakeLog({ simplified_gyro_filter_multiplier: undefined, dshot_bidir: undefined }), fakeAnalysis({ filteredNoise: 0.5 }))
    expect(kinds(advice)).toEqual([])
  })

  it('says a bench recording did not fly, and puts a shaking quad down to mechanics first', () => {
    const bench = { ...fakeLog({}, 120), frames: 4000, columns: { 'rcCommand[3]': new Float32Array(4000).fill(1000), 'gyroUnfilt[0]': new Float32Array(1) } } as unknown as FlightLog
    expect(kinds(adviseFilters(bench, fakeAnalysis({})))).toEqual(['no-flight'])
    expect(kinds(adviseFilters(fakeLog({}), fakeAnalysis({ rawNoise: 216, motorShare: 0.5 })))[0]).toBe('mechanical')
    expect(kinds(adviseFilters(fakeLog({}), fakeAnalysis({ rawNoise: 25, motorShare: 0.5 })))).not.toContain('mechanical')
  })
})
