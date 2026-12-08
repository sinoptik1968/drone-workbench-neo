import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import type { FcInfo } from './fc'
import { autoFill, cellsFromVoltage, clean, takeOffWeight } from './passport'

describe('passport', () => {
  it('keeps sane values, drops empty or impossible ones, accepts a decimal comma', () => {
    expect(clean({ frameInch: '3,5', motorKv: '2850', propBlades: '', cells: 40, motorBrand: '  T-Motor ', junk: 1, notes: ' ' }))
      .toEqual({ frameInch: 3.5, motorKv: 2850, motorBrand: 'T-Motor' })
  })

  it('a number said into one field counts too', () => {
    expect(clean({ frameInch: 'три с половиной', motorKv: '2850 кв', cells: 'четыре', batteryMah: 'много' })).toEqual({ frameInch: 3.5, motorKv: 2850, cells: 4 })
  })

  it('take-off weight needs both the drone and the battery', () => {
    expect(takeOffWeight({ weightDry: 180, weightBattery: 95 })).toBe(275)
    expect(takeOffWeight({ weightDry: 180 })).toBeNull()
  })

  it('cells from the voltage at arming', () => {
    expect(cellsFromVoltage(16.69)).toBe(4)
    expect(cellsFromVoltage(12.6)).toBe(3)
    expect(cellsFromVoltage(25.2)).toBe(6)
    expect(cellsFromVoltage(22.2)).toBe(6)
    expect(cellsFromVoltage(4.2)).toBe(1)
    expect(cellsFromVoltage(0.5)).toBeNull()
  })

  it('poles from the FC first, cells from the log', () => {
    const info = { motors: { count: 4, poles: 14, dshotTelemetry: true } } as FcInfo
    const log = { sysConfig: { motor_poles: 12, vbatref: 1669 } } as unknown as FlightLog
    expect(autoFill(info, log)).toEqual({ motorPoles: { value: 14, from: 'fc' }, cells: { value: 4, from: 'log' } })
    expect(autoFill(null, log)).toEqual({ motorPoles: { value: 12, from: 'log' }, cells: { value: 4, from: 'log' } })
    expect(autoFill(null, null)).toEqual({})
  })
})
