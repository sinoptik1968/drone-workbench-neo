// Old firmware (Betaflight 4.4 and older) has no gyroUnfilt field: with debug_mode GYRO_SCALED the unfiltered gyro
// is read from debug[0..2]; without it «Мастер» offers that one setting.
import { describe, expect, it } from 'vitest'
import { hasRawGyro, parseLog, rawGyroOffer } from './blackbox'
import { parseSetLines } from './cli'

function uvb(out: number[], v: number) { v >>>= 0; while (v > 127) { out.push((v | 0x80) & 0xff); v >>>= 7 } out.push(v) }
const svb = (out: number[], v: number) => uvb(out, (v << 1) ^ (v >> 31))

/** A log of I frames only: loopIteration, time, then signed fields. */
function makeLog(firmware: string, debugMode: number, fields: string[], value: (field: number, frame: number) => number): Uint8Array {
  const names = ['loopIteration', 'time', ...fields]
  const head = [
    'Product:Blackbox flight data recorder by Nicholas Sherlock', 'Data version:2', 'I interval:1', 'P interval:1',
    `Field I name:${names.join(',')}`, `Field I signed:${names.map((_, i) => (i < 2 ? 0 : 1)).join(',')}`,
    `Field I predictor:${names.map(() => 0).join(',')}`, `Field I encoding:${names.map((_, i) => (i < 2 ? 1 : 0)).join(',')}`,
    `Field P predictor:${names.map((_, i) => (i === 0 ? 6 : 1)).join(',')}`, `Field P encoding:${names.map((_, i) => (i === 0 ? 9 : 0)).join(',')}`,
    `Firmware revision:${firmware} (abc) STM32F405`, 'Board information:GEPR GEPRCF405', `debug_mode:${debugMode}`,
  ].map((l) => `H ${l}\n`).join('')
  const out = Array.from(new TextEncoder().encode(head))
  for (let f = 0; f < 2000; f++) {
    out.push(0x49)
    uvb(out, f); uvb(out, 1000 + f * 500)
    fields.forEach((_, k) => svb(out, value(k, f)))
  }
  return Uint8Array.from(out)
}

const GYRO = ['gyroADC[0]', 'gyroADC[1]', 'gyroADC[2]']
const DEBUG = ['debug[0]', 'debug[1]', 'debug[2]', 'debug[3]']
const wave = (k: number, f: number) => Math.round(40 * Math.sin(f / (7 + k))) + k

describe('unfiltered gyro on old firmware', () => {
  it('reads GYRO_SCALED debug channels as gyroUnfilt on 4.4', () => {
    const log = parseLog(makeLog('Betaflight 4.4.3', 6, [...GYRO, ...DEBUG], (k, f) => (k < 3 ? 0 : wave(k - 3, f) * 2)), 0)
    expect(log.frames).toBe(2000)
    expect(Array.from(log.columns['gyroUnfilt[0]'].slice(0, 50))).toEqual(Array.from({ length: 50 }, (_, f) => wave(0, f) * 2))
    expect(Array.from(log.columns['gyroUnfilt[2]'].slice(0, 5))).toEqual(Array.from({ length: 5 }, (_, f) => wave(2, f) * 2))
    expect(hasRawGyro(log)).toBe(true)
    expect(rawGyroOffer(log)).toBeNull()
  })

  it('offers debug_mode = GYRO_SCALED when a 4.4 log has no debug mode', () => {
    const log = parseLog(makeLog('Betaflight 4.4.3', 0, GYRO, wave), 0)
    expect(log.columns['gyroUnfilt[0]']).toBeUndefined()
    expect(rawGyroOffer(log)).toEqual({ from: 'NONE', cli: ['set debug_mode = GYRO_SCALED', 'save'] })
    expect(parseSetLines(rawGyroOffer(log)!.cli)).toEqual([{ name: 'debug_mode', value: 'GYRO_SCALED' }])
  })

  it('does not replace a debug mode the pilot chose, and leaves 4.5+ and 3.x alone', () => {
    expect(rawGyroOffer(parseLog(makeLog('Betaflight 4.4.3', 46, [...GYRO, ...DEBUG], wave), 0))).toBeNull()
    expect(rawGyroOffer(parseLog(makeLog('Betaflight 4.5.1', 0, GYRO, wave), 0))).toBeNull()
    expect(rawGyroOffer(parseLog(makeLog('Betaflight 3.5.7', 0, GYRO, wave), 0))).toBeNull()
    // Debug mode numbers before 4.0 are not GYRO_SCALED's: nothing is read from them.
    expect(parseLog(makeLog('Betaflight 3.5.7', 6, [...GYRO, ...DEBUG], wave), 0).columns['gyroUnfilt[0]']).toBeUndefined()
  })

  it('a real gyroUnfilt field wins over the debug channels', () => {
    const log = parseLog(makeLog('Betaflight 4.5.1', 6, [...GYRO, 'gyroUnfilt[0]', 'gyroUnfilt[1]', 'gyroUnfilt[2]', ...DEBUG], (k) => (k >= 3 && k < 6 ? 11 : 99)), 0)
    expect(log.columns['gyroUnfilt[0]'][10]).toBe(11)
  })

  it('writes only NONE or GYRO_SCALED to debug_mode', () => {
    expect(() => parseSetLines(['set debug_mode = RPM_FILTER'])).toThrow()
    expect(parseSetLines(['set debug_mode = NONE'], { restore: true })).toEqual([{ name: 'debug_mode', value: 'NONE' }])
  })
})
