import { describe, expect, it } from 'vitest'
import type { Backup } from './dataFolder'
import type { FcInfo } from './fc'
import { comboWarning, fcValue, mergeScripts, undoLines, writtenStatus } from './written'

const write = (date: string, before: Record<string, number>, after: Record<string, number>, status: Backup['status'] = 'saved'): Backup =>
  ({ uid: 'V4', board: 'SPEEDYBEEF405V4', date, text: '', status, before, after })
const d85 = [{ name: 'simplified_pitch_d_gain', value: 85 }]

describe('already written?', () => {
  it('his V4: written 100 → 85 after this log was recorded with 100', () => {
    const r = writtenStatus(d85, () => 100, [write('2026-11-26T15:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 })])
    expect(r).toMatchObject({ by: 'log', date: '2026-11-26T15:00:00Z', before: { simplified_pitch_d_gain: 100 }, after: { simplified_pitch_d_gain: 85 } })
  })

  it('not written: no entry, a failed write, or a write from other values', () => {
    expect(writtenStatus(d85, () => 100, [])).toBeNull()
    expect(writtenStatus(d85, () => 100, [write('2026-11-26T15:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 }, 'failed')])).toBeNull()
    // A newer log flew with 90 (someone changed it): the old 100 → 85 write is not this advice.
    expect(writtenStatus(d85, () => 90, [write('2026-11-20T10:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 })])).toBeNull()
  })

  it('undone later: no longer written', () => {
    const h = [write('2026-11-26T15:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 }),
      write('2026-11-26T15:10:00Z', { simplified_pitch_d_gain: 85 }, { simplified_pitch_d_gain: 100 })]
    expect(writtenStatus(d85, () => 100, h)).toBeNull()
  })

  it('the drone on the cable decides for what it can tell', () => {
    const fc = { sliders: { mode: 'RP', master: 100, pitchD: 85, i: 100, d: 120, pi: 100, dMax: 100, ff: 100, pitchPi: 100, gyroFilter: true, dtermFilter: true }, pid: null } as unknown as FcInfo
    expect(fcValue(fc, 'simplified_pitch_d_gain')).toBe(85)
    expect(writtenStatus(d85, () => 100, [], fc)).toEqual({ by: 'fc' })
    // The change log says written, the drone says otherwise (changed in the Configurator): not written.
    const other = { ...fc, sliders: { ...fc.sliders!, pitchD: 100 } } as FcInfo
    expect(writtenStatus(d85, () => 100, [write('2026-11-26T15:00:00Z', { simplified_pitch_d_gain: 100 }, { simplified_pitch_d_gain: 85 })], other)).toBeNull()
  })

  it('merges ticked advice into one write: each setting once, apply and save last', () => {
    expect(mergeScripts([
      ['set simplified_pitch_d_gain = 85', 'simplified_tuning apply', 'save'],
      ['set dyn_idle_min_rpm = 30', 'save'],
      ['set simplified_pitch_d_gain = 90', 'save'],
    ])).toEqual(['set simplified_pitch_d_gain = 85', 'set dyn_idle_min_rpm = 30', 'simplified_tuning apply', 'save'])
    expect(mergeScripts([['save']])).toEqual([])
  })
})

describe('several at once, and taking one back', () => {
  const idle = { cli: ['set dyn_idle_min_rpm = 30', 'save'], from: { dyn_idle_min_rpm: 0 } }
  const gyro = { cli: ['set simplified_gyro_filter_multiplier = 110', 'simplified_tuning apply', 'save'], from: { simplified_gyro_filter_multiplier: 100 } }
  const dUp = { cli: ['set simplified_d_gain = 110', 'simplified_tuning apply', 'save'], from: { simplified_d_gain: 100 } }
  const dDown = { cli: ['set simplified_pitch_d_gain = 85', 'simplified_tuning apply', 'save'], from: { simplified_pitch_d_gain: 100 } }
  it('his 3.5: idle + weaker gyro filter is «many», not a heat clash', () => {
    expect(comboWarning([idle])).toBeNull()
    expect(comboWarning([idle, gyro])).toMatchObject({ kind: 'many', heat: [1] })
  })
  it('weaker filter + more D: both warm the motors', () => {
    expect(comboWarning([gyro, dUp])).toMatchObject({ kind: 'heat', heat: [0, 1] })
    expect(comboWarning([gyro, dDown])!.kind).toBe('many')
  })
  it('undo puts the old values back, sliders applied again', () => {
    expect(undoLines({ by: 'log', date: 'x', before: { simplified_gyro_filter_multiplier: 100 }, after: { simplified_gyro_filter_multiplier: 110 } }))
      .toEqual(['set simplified_gyro_filter_multiplier = 100', 'simplified_tuning apply', 'save'])
    expect(undoLines({ by: 'log', date: 'x', before: { dyn_idle_min_rpm: 0 }, after: { dyn_idle_min_rpm: 30 } })).toEqual(['set dyn_idle_min_rpm = 0', 'save'])
  })
})
