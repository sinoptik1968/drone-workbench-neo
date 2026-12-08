import { describe, expect, it } from 'vitest'
import { prepareRecording, type BbNow } from './blackboxSetup'
import { parseSetLines } from './cli'

const all = { gyro: true, gyrounfilt: true, motors: true, rpm: true, pids: true, setpoint: true, rc: true, attitude: true, bat: true, alt: false, gps: false, acc: false, debug: false, rssi: false }

describe('«Подготовить дрон к записи»', () => {
  it('nothing to do on a drone that already logs well (his V4: 8 kHz loop, 1/4 → 2 kHz)', () => {
    expect(prepareRecording({ pidHz: 8000, sampleRate: 2, fields: all, target: 'STM32F405' })).toEqual({ cli: [], reasons: [] })
  })

  it('raises a 1 kHz rate to 2 kHz and turns the analysis groups back on, in one valid write', () => {
    const now: BbNow = { pidHz: 8000, sampleRate: 3, fields: { ...all, gyrounfilt: false, motors: false }, target: 'STM32F405' }
    const r = prepareRecording(now, { rpm: 'yes' })
    expect(r.reasons).toEqual([{ kind: 'rate', verdict: 'low', nowHz: 1000, toHz: 2000 }, { kind: 'fields', fields: ['gyrounfilt', 'motors'] }])
    expect(r.cli).toEqual(['set blackbox_sample_rate = 1/4', 'set blackbox_disable_gyrounfilt = OFF', 'set blackbox_disable_motors = OFF', 'save'])
    expect(() => parseSetLines(r.cli)).not.toThrow()
  })

  it('an F4 logging every loop at 8 kHz is brought down; RPM is not asked for without bidirectional DShot', () => {
    const r = prepareRecording({ pidHz: 8000, sampleRate: 0, fields: { ...all, rpm: false }, target: 'STM32F405' }, { rpm: 'no' })
    expect(r.reasons).toEqual([{ kind: 'rate', verdict: 'risky', nowHz: 8000, toHz: 2000 }])
    expect(r.cli).toEqual(['set blackbox_sample_rate = 1/4', 'save'])
  })
})
