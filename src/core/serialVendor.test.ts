import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const { serialAllowed } = createRequire(import.meta.url)('../../electron/serial-vendor.cjs') as {
  serialAllowed: (details: { deviceType: string; device?: Record<string, unknown> }) => boolean
}
const serial = (device?: Record<string, unknown>) => serialAllowed({ deviceType: 'serial', device })

describe('serial port permission', () => {
  it('reads the vendor from a Windows record', () => {
    // From serial.log of a Windows 10 computer, 0.39.0: this port was refused and shown as «port busy».
    expect(serial({ device_instance_id: 'USB\\VID_0483&PID_5740\\0X8000000', name: 'Betaflight - SPEEDYBEEF405MINI' })).toBe(true)
    expect(serial({ device_instance_id: 'USB\\VID_2E3C&PID_5740\\1' })).toBe(true)
    expect(serial({ device_instance_id: 'FTDIBUS\\VID_0403+PID_6001+A1\\0000' })).toBe(true)
  })
  it('reads the vendor from a macOS record', () => {
    expect(serial({ vendor_id: 0x0483 })).toBe(true)
  })
  it('refuses everything else', () => {
    expect(serial({ device_instance_id: 'USB\\VID_2341&PID_0043\\1' })).toBe(false)
    expect(serial({ device_instance_id: 'ACPI\\PNP0501\\1' })).toBe(false)
    expect(serial({ vendor_id: 0x2341 })).toBe(false)
    expect(serial()).toBe(false)
    expect(serialAllowed({ deviceType: 'hid', device: { vendor_id: 0x0483 } })).toBe(false)
  })
})
