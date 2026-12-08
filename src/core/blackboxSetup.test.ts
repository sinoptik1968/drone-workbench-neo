import { describe, expect, it } from 'vitest'
import { parseSetLines } from './cli'
import type { FlightLog } from './blackbox'
import { availabilityFromFc, availabilityFromLog,
  fieldsFromLog, fieldsFromMask, layoutForApi, layoutForFirmware, logRateHz, missingUses, nowFromFc, nowFromLog, presetFields,
  rateVerdict, recommendedRate, setupCli, type BbNow,
} from './blackboxSetup'

const fc = (mask: number | null, api = '1.48', sampleRate = 1) =>
  nowFromFc({ api, pidLoopHz: 4000, target: 'STM32F405', blackbox: { device: 'sdcard', rate: '1/2', sampleRate, disabledMask: mask } })!

describe('blackbox setup', () => {
  it('decodes fields_disabled_mask in the order of each firmware', () => {
    // 2025.12+: bit 8 is attitude; 4.5: bit 8 is acc.
    expect(fieldsFromMask(1 << 8, layoutForApi('1.48')!)).toMatchObject({ attitude: false, acc: true, gyro: true })
    expect(fieldsFromMask(1 << 8, layoutForApi('1.46')!)).toMatchObject({ acc: false, gyro: true })
    expect(fieldsFromMask(0, layoutForApi('1.46')!).attitude).toBeUndefined()
    expect(layoutForApi('1.45')).toBeNull()
    expect(layoutForFirmware('2026.6.2')).toBe(layoutForApi('1.47'))
    expect(layoutForFirmware('4.5.1')).toBe(layoutForApi('1.46'))
    expect(layoutForFirmware('4.4.3')).toBeNull()
  })

  it('reads the 10" quad: 4 kHz loop, 1/2 → 2 kHz, everything on', () => {
    const now = fc(0)
    expect(now.fields).toMatchObject({ gyro: true, gyrounfilt: true, rpm: true, attitude: true, servos: true })
    expect(logRateHz(now.pidHz, 1)).toBe(2000)
    expect(rateVerdict(2000, 'STM32F405')).toBe('ok')
    expect(rateVerdict(4000, 'STM32F405')).toBe('risky')
    expect(rateVerdict(4000, 'STM32H743')).toBe('ok')
    expect(rateVerdict(500, 'STM32H743')).toBe('low')
    expect(recommendedRate(4000, 'STM32F405')).toBe(1)
    expect(recommendedRate(8000, 'STM32F722')).toBe(2)
    expect(recommendedRate(2000, 'STM32F411')).toBe(0)
    expect(fc(null).fields).toBeNull()
  })

  it('reads a log header the same way', () => {
    const log = { sysConfig: { firmwareVersion: '2026.6.2', fields_disabled_mask: (1 << 6) | (1 << 9), looptime: 125, pid_process_denom: 2, frameIntervalPDenom: 2, 'Firmware revision': 'Betaflight 2026.6.2 (e0b7bb01b) STM32F405' }, fieldNames: [], sampleRateHz: 2000 } as unknown as FlightLog
    expect(fieldsFromLog(log)).toMatchObject({ rssi: false, acc: false, gyro: true })
    expect(nowFromLog(log)).toMatchObject({ pidHz: 4000, sampleRate: 1, target: 'STM32F405' })
    // Older firmware: from the field names.
    const old = { sysConfig: { firmwareVersion: '4.3.1' }, fieldNames: ['gyroADC[0]', 'motor[0]'] } as unknown as FlightLog
    expect(fieldsFromLog(old)).toMatchObject({ gyro: true, motors: true, gyrounfilt: false })
  })

  it('basic set: CLI switches off only always-present extras and passes the writer', () => {
    const now = fc(0)
    const want = presetFields('basic', now.fields!)
    const cli = setupCli(now, { sampleRate: 1, fields: want })
    expect(cli).toEqual(['set blackbox_disable_acc = ON', 'set blackbox_disable_debug = ON', 'set blackbox_disable_rssi = ON', 'save'])
    expect(() => parseSetLines(cli)).not.toThrow()
    expect(missingUses(want)).toEqual([])
  })

  it('never switches off a group that may be missing from the build; switches on what the FC reported off', () => {
    const now: BbNow = fc((1 << 14) | (1 << 13)) // gyrounfilt and rpm off
    const cli = setupCli(now, { sampleRate: 2, fields: { ...now.fields!, gyrounfilt: true, rpm: true, servos: false } })
    expect(cli).toEqual(['set blackbox_sample_rate = 1/4', 'set blackbox_disable_gyrounfilt = OFF', 'set blackbox_disable_rpm = OFF', 'save'])
    expect(missingUses(now.fields!)).toEqual(['filters'])
    expect(setupCli(now, { sampleRate: 1, fields: now.fields! })).toEqual([])
  })
})

describe('availability', () => {
  const base = { columns: {}, frames: 0, sampleRateHz: 800, gps: undefined } as unknown as FlightLog
  const whoop = { ...base, fieldNames: ['time', 'gyroADC[0]', 'motor[0]', 'eRPM[0]'], sysConfig: { firmwareVersion: '2025.12.5', fields_disabled_mask: 0, dshot_bidir: 1 } } as unknown as FlightLog
  it('a whoop without a barometer: baro, GPS and servos are «no», RPM «yes»', () => {
    const a = availabilityFromLog(whoop)
    expect([a.alt, a.gps, a.servos, a.rpm]).toEqual(['no', 'no', 'no', 'yes'])
  })
  it('a drone with a barometer recorded: «yes»; switching it off is written', () => {
    const ten = { ...whoop, fieldNames: [...whoop.fieldNames, 'baroAlt'], sysConfig: { ...whoop.sysConfig, baro_hardware: 0, gps_provider: 1 } } as unknown as FlightLog
    const a = availabilityFromLog(ten)
    expect(a.alt).toBe('yes')
    const now = nowFromLog(ten)
    expect(setupCli(now, { sampleRate: now.sampleRate, fields: { ...now.fields, alt: false } }, a)).toContain('set blackbox_disable_alt = ON')
  })
  it('a group the drone lacks is never written and does not count as missing', () => {
    const a = availabilityFromLog(whoop)
    const now = nowFromLog(whoop)
    expect(setupCli(now, { sampleRate: now.sampleRate, fields: { ...now.fields, alt: false } }, a)).toEqual([])
    expect(missingUses({ ...now.fields, alt: false }, a)).not.toContain('hover')
  })
  it('the FC reports its sensors', () => {
    const a = availabilityFromFc({ sensors: { baro: false, mag: false, gps: true }, motors: { count: 4, poles: 14, dshotTelemetry: true } })
    expect([a.alt, a.gps, a.rpm]).toEqual(['no', 'yes', 'yes'])
  })
})
