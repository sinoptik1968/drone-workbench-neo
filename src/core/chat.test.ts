import { describe, expect, it } from 'vitest'
import { parseSetLines } from './cli'
import { parseCommand, tooBigStep, type ChatContext } from './chat'

const ctx: ChatContext = {
  rates: { type: 'ACTUAL', roll: { center: 200, max: 670, expo: 0.54 }, pitch: { center: 200, max: 670, expo: 0.54 }, yaw: { center: 200, max: 670, expo: 0.54 } },
  pid: { roll: { p: 45, i: 80, d: 40 }, pitch: { p: 47, i: 84, d: 46 }, yaw: { p: 45, i: 80, d: 0 } },
  sliders: { mode: 'OFF', pi: 100, d: 100 },
}

describe('offline chat commands', () => {
  it('makes yaw smoother: more expo, lower centre, only yaw', () => {
    const r = parseCommand('Сделай яв плавнее', ctx)
    expect(r.kind).toBe('change')
    if (r.kind !== 'change') return
    expect(r.cli).toEqual(['set yaw_rc_rate = 18', 'set yaw_expo = 64', 'save'])
    expect(r.from).toEqual({ yaw_rc_rate: 20, yaw_expo: 54 })
    expect(() => parseSetLines(r.cli)).not.toThrow()
  })

  it('lowers the roll max rate by the asked percent, capped at 25%', () => {
    const r = parseCommand('уменьши рейт ролла на 10%', ctx)
    expect(r.kind === 'change' && r.cli).toEqual(['set roll_srate = 60', 'save'])
    const big = parseCommand('уменьши рейт ролла на 50%', ctx)
    expect(big.kind === 'change' && big.cli[0]).toBe('set roll_srate = 50')
    expect(big.kind === 'change' && big.limited).toBe(true)
  })

  it('understands Ukrainian and English, and «to 600»', () => {
    expect(parseCommand('зменш рейт пітча до 600', ctx)).toMatchObject({ kind: 'change', cli: ['set pitch_srate = 60', 'save'] })
    expect(parseCommand('raise yaw expo', ctx)).toMatchObject({ kind: 'change', cli: ['set yaw_expo = 64', 'save'] })
  })

  it('changes P per axis without sliders, sliders when they are on, and leaves yaw PID and plain D alone', () => {
    expect(parseCommand('увеличь P на ролле', ctx)).toMatchObject({ cli: ['set p_roll = 50', 'save'] })
    expect(parseCommand('увеличь D', ctx)).toMatchObject({ kind: 'say', key: 'dDirect' })
    expect(parseCommand('увеличь P яв', ctx)).toMatchObject({ kind: 'say', key: 'yawPid' })
    const on = { ...ctx, sliders: { mode: 'RP' as const, pi: 100, d: 100 } }
    expect(parseCommand('увеличь D', on)).toMatchObject({ cli: ['set simplified_d_gain = 110', 'simplified_tuning apply', 'save'] })
  })

  it('answers help, next, undo, and admits what it does not know', () => {
    expect(parseCommand('что умеешь?', ctx)).toMatchObject({ key: 'help' })
    expect(parseCommand('что дальше?', ctx)).toMatchObject({ key: 'next' })
    expect(parseCommand('отмени последнее', ctx)).toMatchObject({ key: 'undo' })
    expect(parseCommand('привет', ctx)).toMatchObject({ key: 'unknown' })
    expect(parseCommand('сделай яв плавнее', { ...ctx, rates: null })).toMatchObject({ key: 'noRates' })
    expect(parseCommand('сделай яв плавнее', { ...ctx, rates: { ...ctx.rates!, type: 'BETAFLIGHT' } })).toMatchObject({ key: 'notActual' })
  })

  it('stops AI proposals that move a value more than 25%', () => {
    expect(tooBigStep([{ name: 'yaw_srate', value: 40 }], { yaw_srate: 67 })).toBe('yaw_srate')
    expect(tooBigStep([{ name: 'yaw_srate', value: 55 }], { yaw_srate: 67 })).toBeNull()
    expect(tooBigStep([{ name: 'dyn_idle_min_rpm', value: 30 }], { dyn_idle_min_rpm: 0 })).toBeNull()
  })
})
