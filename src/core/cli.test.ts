import { describe, expect, it, vi } from 'vitest'
import { APPLY_TOUCHES, applySettings, parseSetLines, readBackup, usesSimplifiedApply, type ApplyStep } from './cli'
import { eraseFlash } from './fc'
import { encodeRequest, MspClient, type Transport } from './msp'

/** Simulated Betaflight CLI: echoes input, prints a prompt, keeps variables, records save/exit. */
class FakeCli implements Transport {
  listener: (c: Uint8Array) => void = () => {}
  vars: Record<string, number | string> = { dyn_notch_count: 1, dyn_idle_min_rpm: 0, dyn_notch_min_hz: 100, simplified_pids_mode: 'OFF' }
  stored = { ...this.vars }
  saved = false
  exited = false
  refuse = new Set<string>()
  /** A busy FC: the first «#» goes unanswered. */
  missFirstHash = false
  /** Never answers anything (a stuck FC). */
  dead = false
  private line = ''
  onData(l: (c: Uint8Array) => void) { this.listener = l }
  private out(s: string) { const b = new TextEncoder().encode(s); queueMicrotask(() => { for (let i = 0; i < b.length; i += 40) this.listener(b.subarray(i, i + 40)) }) }
  async write(data: Uint8Array) {
    const s = new TextDecoder().decode(data)
    if (this.dead) { if (s.includes('exit')) this.exited = true; if (s.includes('save')) this.saved = true; return }
    if (s === '#') {
      if (this.missFirstHash) { this.missFirstHash = false; return }
      this.out("\r\nEntering CLI Mode, type 'exit' to return, or 'help'\r\n# "); return
    }
    this.line += s
    if (!this.line.endsWith('\n')) return
    const cmd = this.line.trim(); this.line = ''
    let reply = ''
    if (cmd === 'diff all') reply = '# version\r\n# Betaflight / STM32F405 (S405) 2026.6.1\r\nboard_name SPEEDYBEEF405MINI\r\nset dyn_notch_count = 1'
    else if (cmd === 'get simplified_pids_mode') reply = `simplified_pids_mode = ${this.vars.simplified_pids_mode}\r\nAllowed values: OFF, RP, RPY\r\n`
    else if (cmd.startsWith('get ')) { const n = cmd.slice(4); reply = `${n} = ${this.vars[n]}\r\nAllowed range: 0 - 1000\r\n` }
    else if (cmd === 'simplified_tuning apply') {
      // Same shape as Betaflight: every gain of every axis = default × sliders / 100 (filters untouched here).
      if (this.vars.simplified_pids_mode !== 'OFF') {
        const pi = Number(this.vars.simplified_pi_gain ?? 100) / 100, d = Number(this.vars.simplified_d_gain ?? 100) / 100
        Object.assign(this.vars, {
          p_roll: Math.round(45 * pi), i_roll: Math.round(80 * pi), d_roll: Math.round(30 * d), f_roll: 120, d_max_roll: Math.round(40 * d),
          p_pitch: Math.round(47 * pi), i_pitch: Math.round(84 * pi), d_pitch: Math.round(34 * d), f_pitch: 125, d_max_pitch: Math.round(46 * d),
          p_yaw: Math.round(45 * pi), i_yaw: Math.round(80 * pi), d_yaw: 0, f_yaw: 120, d_max_yaw: 0,
        })
      }
      reply = 'Applied simplified tuning.'
    }
    else if (cmd.startsWith('set ')) {
      const [, n, v] = /^set (\S+) = (\S+)$/.exec(cmd)!
      if (this.refuse.has(n)) reply = 'Invalid value'
      else { this.vars[n] = /^-?\d+$/.test(v) ? Number(v) : v; reply = `${n} set to ${v}` }
    } else if (cmd === 'save') { this.saved = true; this.stored = { ...this.vars }; this.out('\r\nSaving\r\nRebooting'); return }
    else if (cmd === 'exit') { this.exited = true; this.vars = { ...this.stored }; this.out('\r\nLeaving CLI mode, unsaved changes lost.\r\nRebooting'); return }
    this.out(`${cmd}\r\n${reply}\r\n# `)
  }
}

describe('parseSetLines', () => {
  it('accepts advice lines and drops save', () => {
    expect(parseSetLines(['set dyn_notch_count = 2', 'set dyn_idle_min_rpm = 30', 'save'])).toEqual([
      { name: 'dyn_notch_count', value: 2 }, { name: 'dyn_idle_min_rpm', value: 30 },
    ])
  })

  it('rejects anything outside the allow-list', () => {
    expect(() => parseSetLines(['set i_roll = 80'])).toThrow()
    expect(() => parseSetLines(['set motor_poles = 12'])).toThrow()
    expect(() => parseSetLines(['defaults'])).toThrow()
    expect(() => parseSetLines(['set dyn_notch_count = 2; save'])).toThrow()
    expect(() => parseSetLines(['set dyn_notch_count = 9'])).toThrow()
    expect(() => parseSetLines(['set dyn_notch_count = 2', 'set dyn_notch_count = 3'])).toThrow()
  })
})

describe('applySettings', () => {
  it('backs up, sets, verifies and saves', async () => {
    const fc = new FakeCli(), steps: ApplyStep[] = []
    let backup = ''
    const r = await applySettings(fc, parseSetLines(['set dyn_notch_count = 2', 'set dyn_idle_min_rpm = 30']), (s) => steps.push(s), (b) => { backup = b })
    expect(steps).toEqual(['cli', 'backup', 'read', 'write', 'verify', 'save'])
    expect(backup).toContain('board_name SPEEDYBEEF405MINI')
    expect(r.before).toEqual({ dyn_notch_count: 1, dyn_idle_min_rpm: 0 })
    expect(r.after).toEqual({ dyn_notch_count: 2, dyn_idle_min_rpm: 30 })
    expect(fc.saved).toBe(true)
    expect(fc.stored.dyn_notch_count).toBe(2)
  })

  it('leaves without saving when the FC refuses a value', async () => {
    const fc = new FakeCli()
    fc.refuse.add('dyn_idle_min_rpm')
    await expect(applySettings(fc, parseSetLines(['set dyn_notch_count = 2', 'set dyn_idle_min_rpm = 30']), () => {}, () => {})).rejects.toThrow(/refused/)
    expect(fc.saved).toBe(false)
    expect(fc.exited).toBe(true)
    expect(fc.stored.dyn_notch_count).toBe(1)
  })

  it('waits for a busy FC: asks for the command line twice, and a dead one ends before save, nothing written', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const busy = new FakeCli()
      busy.missFirstHash = true
      const ok = applySettings(busy, parseSetLines(['set dyn_notch_count = 2']), () => {}, () => {})
      await vi.advanceTimersByTimeAsync(4100)
      await ok
      expect(busy.saved).toBe(true)
      expect(busy.vars.dyn_notch_count).toBe(2)

      const dead = new FakeCli()
      dead.dead = true
      const steps: ApplyStep[] = []
      const fail = applySettings(dead, parseSetLines(['set dyn_notch_count = 2']), (s) => steps.push(s), () => {})
      const caught = fail.catch((e: Error) => e)
      await vi.advanceTimersByTimeAsync(13000)
      expect((await caught as Error).message).toBe('CLI timeout')
      expect(dead.saved).toBe(false)
      expect(steps).toEqual(['cli'])
    } finally { vi.useRealTimers() }
  })
})

describe('PID safety', () => {
  it('refuses a PID jump bigger than 25% of the value on the FC', async () => {
    const fc = new FakeCli()
    fc.vars.d_roll = 40
    await expect(applySettings(fc, parseSetLines(['set d_roll = 60']), () => {}, () => {})).rejects.toThrow(/more than 25%/)
    expect(fc.saved).toBe(false)
    expect(fc.exited).toBe(true)
  })

  it('allows a 10% step', async () => {
    const fc = new FakeCli()
    fc.vars.d_roll = 41; fc.stored.d_roll = 41
    const r = await applySettings(fc, parseSetLines(['set d_roll = 45']), () => {}, () => {})
    expect(r.after.d_roll).toBe(45)
    expect(fc.saved).toBe(true)
  })

  it('still refuses gains outside the allow-list (yaw, I, F)', () => {
    expect(() => parseSetLines(['set i_roll = 100'])).toThrow()
    expect(() => parseSetLines(['set p_yaw = 50'])).toThrow()
    expect(() => parseSetLines(['set f_roll = 100'])).toThrow()
  })
})

describe('eraseFlash', () => {
  it('is not reachable through a plain request', () => {
    expect(() => encodeRequest(72)).toThrow()
  })

  it('refuses while armed', async () => {
    const armed = new Uint8Array(11); armed[6] = 1
    const fc: Transport = {
      onData(l) { this.l = l }, l: (_: Uint8Array) => {},
      async write(d: Uint8Array) {
        const cmd = d[4]; const p = cmd === 101 ? armed : new Uint8Array()
        const f = new Uint8Array([0x24, 0x4d, 0x3e, p.length, cmd, ...p, 0]); let ck = 0
        for (let k = 3; k < f.length - 1; k++) ck ^= f[k]
        f[f.length - 1] = ck; queueMicrotask(() => this.l(f))
        if (cmd === 72) throw new Error('erase must not be sent')
      },
    } as Transport & { l: (c: Uint8Array) => void }
    await expect(eraseFlash(new MspClient(fc))).rejects.toThrow('armed')
  })
})

describe('Betaflight sliders', () => {
  // A drone whose numbers match its sliders at 100 (as after the Configurator applied them).
  const sliderFc = (mode = 'RPY') => {
    const fc = new FakeCli()
    for (const n of APPLY_TOUCHES) fc.vars[n] = n.includes('lpf') ? 250 : 1
    Object.assign(fc.vars, { simplified_d_gain: 100, simplified_pi_gain: 100, simplified_pids_mode: 'RPY' })
    fc.write(new TextEncoder().encode('simplified_tuning apply\n'))
    fc.vars.simplified_pids_mode = mode
    fc.stored = { ...fc.vars }
    return fc
  }
  const lines = ['set simplified_d_gain = 110', 'simplified_tuning apply', 'save']

  it('parses the apply line and remembers it', () => {
    expect(parseSetLines(lines)).toEqual([{ name: 'simplified_d_gain', value: 110 }])
    expect(usesSimplifiedApply(lines)).toBe(true)
    expect(usesSimplifiedApply(['set d_roll = 40'])).toBe(false)
  })

  it('sets the slider, applies it and reports the recomputed gains', async () => {
    const fc = sliderFc()
    const r = await applySettings(fc, parseSetLines(lines), () => {}, () => {}, { simplifiedApply: true })
    expect(r.after).toEqual({ simplified_d_gain: 110, d_roll: 33, d_max_roll: 44, d_pitch: 37, d_max_pitch: 51 })
    expect(r.before).toEqual({ simplified_d_gain: 100, d_roll: 30, d_max_roll: 40, d_pitch: 34, d_max_pitch: 46 })
    expect(fc.saved).toBe(true)
  })

  it('refuses when the sliders are off on the FC', async () => {
    const fc = sliderFc('OFF')
    await expect(applySettings(fc, parseSetLines(lines), () => {}, () => {}, { simplifiedApply: true })).rejects.toThrow(/sliders are off/)
    expect(fc.saved).toBe(false)
  })

  it('refuses when applying the sliders would jump a hand-tuned gain more than 25%', async () => {
    const fc = sliderFc()
    fc.vars.d_roll = 20; fc.stored.d_roll = 20 // set by hand earlier, far below what the slider gives
    await expect(applySettings(fc, parseSetLines(lines), () => {}, () => {}, { simplifiedApply: true })).rejects.toThrow(/d_roll: 20 → 33/)
    expect(fc.saved).toBe(false)
    expect(fc.exited).toBe(true)
    expect(fc.stored.d_roll).toBe(20)
  })
})

describe('Betaflight sliders: everything apply touches', () => {
  const sliderFc = () => {
    const fc = new FakeCli()
    for (const n of APPLY_TOUCHES) fc.vars[n] = n.includes('lpf') ? 250 : 1
    Object.assign(fc.vars, { simplified_d_gain: 100, simplified_pi_gain: 100, simplified_pids_mode: 'RPY' })
    fc.write(new TextEncoder().encode('simplified_tuning apply\n'))
    fc.stored = { ...fc.vars }
    return fc
  }

  it('refuses when apply would silently rewrite a hand-set I or yaw gain', async () => {
    const fc = sliderFc()
    fc.vars.i_yaw = 40; fc.stored.i_yaw = 40 // tuned by hand; the sliders would put back 80
    await expect(applySettings(fc, parseSetLines(['set simplified_d_gain = 110', 'simplified_tuning apply']), () => {}, () => {}, { simplifiedApply: true }))
      .rejects.toThrow(/i_yaw: 40 → 80/)
    expect(fc.saved).toBe(false)
  })

  it('turning the sliders on is an explicit switch: big jumps allowed and all of them reported', async () => {
    const fc = new FakeCli()
    for (const n of APPLY_TOUCHES) fc.vars[n] = n.includes('lpf') ? 250 : 0
    Object.assign(fc.vars, { p_roll: 68, i_roll: 135, d_roll: 41, simplified_d_gain: 100, simplified_pi_gain: 100 })
    fc.stored = { ...fc.vars }
    const r = await applySettings(fc, parseSetLines(['set simplified_pids_mode = RPY', 'simplified_tuning apply', 'save']), () => {}, () => {}, { simplifiedApply: true })
    expect(r.before).toMatchObject({ simplified_pids_mode: 'OFF', p_roll: 68, i_roll: 135, d_roll: 41, p_yaw: 0 })
    expect(r.after).toMatchObject({ simplified_pids_mode: 'RPY', p_roll: 45, i_roll: 80, d_roll: 30, p_yaw: 45 })
    expect(r.after).not.toHaveProperty('gyro_lpf1_static_hz') // unchanged values are left out
    expect(fc.saved).toBe(true)
  })

  it('undo restores the exact numbers, beyond the 25% step, without re-applying the sliders', async () => {
    const fc = sliderFc()
    const undo = ['set simplified_pids_mode = OFF', 'set p_roll = 68', 'set i_roll = 135', 'save']
    expect(() => parseSetLines(undo)).toThrow(/i_roll is not allowed/)
    const r = await applySettings(fc, parseSetLines(undo, { restore: true }), () => {}, () => {}, { restore: true })
    expect(r.after).toEqual({ simplified_pids_mode: 'OFF', p_roll: 68, i_roll: 135 })
    expect(fc.stored).toMatchObject({ simplified_pids_mode: 'OFF', p_roll: 68, i_roll: 135 })
  })

  it('accepts only the listed words for the slider mode', () => {
    expect(parseSetLines(['set simplified_pids_mode = RP'])).toEqual([{ name: 'simplified_pids_mode', value: 'RP' }])
    expect(() => parseSetLines(['set simplified_pids_mode = ON'])).toThrow()
    expect(() => parseSetLines(['set dyn_notch_count = TWO'])).toThrow()
  })
})

describe('readBackup', () => {
  it('reads diff all and leaves without saving', async () => {
    const fc = new FakeCli()
    expect(await readBackup(fc)).toContain('board_name SPEEDYBEEF405MINI')
    expect(fc.exited).toBe(true)
    expect(fc.saved).toBe(false)
  })
})
