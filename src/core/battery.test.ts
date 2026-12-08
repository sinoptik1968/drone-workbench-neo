import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { batteryFromLog, currentScale, parseBatteryConfig, parseBatteryState, parseCurrentScales, parseVoltageScale, thresholdPlan, THRESHOLDS, voltageScale } from './battery'
import { parseSetLines } from './cli'
import { clean } from './passport'

const u16 = (n: number) => [n & 255, (n >> 8) & 255]

describe('battery', () => {
  it('reads the battery settings, meters and state as Betaflight sends them', () => {
    // min 3.3, max 4.3, warn 3.5 (0.1 V); capacity 1300; voltage source ADC, current source ADC; 330 / 430 / 350
    expect(parseBatteryConfig(Uint8Array.from([33, 43, 35, ...u16(1300), 1, 1, ...u16(330), ...u16(430), ...u16(350)])))
      .toEqual({ capacity: 1300, voltageSource: 1, currentSource: 1, min: 330, max: 430, warning: 350 })
    // one meter: length 5, id 10, type 0, scale 110, divval 10, mult 1
    expect(parseVoltageScale(Uint8Array.from([1, 5, 10, 0, 110, 10, 1]))).toBe(110)
    // two meters: ADC scale 400 offset 0; virtual scale 0 offset 0
    expect(parseCurrentScales(Uint8Array.from([2, 6, 10, 1, ...u16(400), 0, 0, 6, 80, 2, 0, 0, 0, 0]))).toEqual({ adc: 400, virtual: 0 })
    // 6S detected, capacity 1300, 25.2 V, 120 mAh, 3.45 A, state 0, 25.17 V
    expect(parseBatteryState(Uint8Array.from([6, ...u16(1300), 252, ...u16(120), ...u16(345), 0, ...u16(2517)]))).toEqual({ cells: 6, mah: 120, amps: 3.45, volts: 25.17 })
  })

  it('sets the cell limits for the battery type, only what differs, in writable lines', () => {
    const lipo = { min: 330, warning: 350, max: 430 }
    expect(thresholdPlan(lipo, 'lipo').cli).toEqual([])
    const liion = thresholdPlan(lipo, 'liion')
    expect(liion.cli).toEqual(['set vbat_min_cell_voltage = 280', 'set vbat_warning_cell_voltage = 300', 'save'])
    expect(parseSetLines(liion.cli)).toHaveLength(2)
    expect(thresholdPlan(lipo, 'lihv').cli).toEqual(['set vbat_max_cell_voltage = 445', 'save'])
    for (const t of Object.values(THRESHOLDS)) expect(t.min < t.warning && t.warning < t.max).toBe(true)
  })

  it('calibrates voltage and current the right way round, and refuses typos', () => {
    // FC reads 16.40 V, multimeter 16.80 V: the FC reads low, the scale goes up.
    expect(voltageScale(110, 16.4, 16.8)).toBe(113)
    expect(voltageScale(110, 16.4, 1.68)).toBeNull()
    // FC counted 900 mAh, charger put back 1000: the ADC scale goes down (reading ∝ 1/scale).
    expect(currentScale(400, 900, 1000)).toBe(360)
    // Virtual meter reads in proportion to its scale: up.
    expect(currentScale(200, 900, 1000, 'virtual')).toBe(222)
    expect(currentScale(400, 300, 1000)).toBeNull()
    expect(parseSetLines(['set vbat_scale = 113', 'set ibata_scale = 360'])).toHaveLength(2)
  })

  it('reads the start of the flight from the log: start, lowest and end cell voltage', () => {
    const n = 3000, v = new Float32Array(n), a = new Float32Array(n)
    for (let i = 0; i < n; i++) { v[i] = 1660 - i * 0.03 - (i % 500 < 50 ? 90 : 0); a[i] = i % 500 < 50 ? 4000 : 800 }
    const log = { frames: n, durationS: 30, sampleRateHz: 100, sysConfig: { vbatref: 1668 }, columns: { vbatLatest: v, amperageLatest: a } } as unknown as FlightLog
    const b = batteryFromLog(log)!
    expect(b).toMatchObject({ cells: 4, startCell: 4.17, maxAmps: 40, seconds: 30 })
    expect(b.lowCell).toBeLessThan(3.95)
    expect(b.endCell).toBeLessThan(b.startCell)
  })

  it('keeps the battery type in the passport only when it is a known one', () => {
    expect(clean({ chemistry: 'liion', cells: '6' })).toEqual({ chemistry: 'liion', cells: 6 })
    expect(clean({ chemistry: 'nimh' })).toEqual({})
  })
})
