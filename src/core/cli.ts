// Betaflight CLI over the same serial link: backup (diff all), read, set, verify, save.
// Only variables from ALLOWED with integer values in range (or listed words) can be changed.
import type { Transport } from './msp'

/** CLI values are integers, except lookup settings such as `simplified_pids_mode = RPY`. */
export type Value = number | string
export interface Change { name: string; value: Value }

/** Lookup settings this app may write, with the only words accepted. */
export const ENUMS: Record<string, string[]> = { simplified_pids_mode: ['OFF', 'RP', 'RPY'], rates_type: ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICK'], iterm_relax: ['OFF', 'RP', 'RPY'], feedforward_averaging: ['OFF', '2_POINT', '3_POINT', '4_POINT'], failsafe_procedure: ['AUTO-LAND', 'DROP', 'GPS-RESCUE'], blackbox_sample_rate: ['1/1', '1/2', '1/4', '1/8', '1/16'], throttle_limit_type: ['OFF', 'SCALE', 'CLIP'],
  // Old firmware (4.4 and older): unfiltered gyro for the filter checks, recorded in the debug channels.
  debug_mode: ['NONE', 'GYRO_SCALED'],
  // Blackbox page: which data groups are recorded (ON = not recorded).
  ...Object.fromEntries(['pids', 'rc', 'setpoint', 'bat', 'alt', 'rssi', 'gyro', 'gyrounfilt', 'attitude', 'acc', 'debug', 'motors', 'servos', 'rpm', 'gps'].map((f) => [`blackbox_disable_${f}`, ['OFF', 'ON']])),
}

/** Variables this app may change, with sane bounds (tighter than Betaflight's own limits). */
export const ALLOWED: Record<string, [number, number]> = {
  dyn_idle_min_rpm: [0, 100],
  dyn_notch_count: [1, 5],
  dyn_notch_min_hz: [60, 250],
  dyn_notch_max_hz: [200, 1000],
  dyn_notch_q: [100, 1000],
  // RPM filter harmonics: one per prop blade line, up to Betaflight's 3.
  rpm_filter_harmonics: [1, 3],
  simplified_gyro_filter_multiplier: [10, 200],
  gyro_lpf1_static_hz: [0, 1000],
  gyro_lpf1_dyn_min_hz: [0, 1000],
  gyro_lpf1_dyn_max_hz: [0, 1000],
  gyro_lpf2_static_hz: [0, 1000],
  // D-term filter slider and the lowpass values it sets; RPM filter floor (Filters page details).
  simplified_dterm_filter_multiplier: [10, 200],
  dterm_lpf1_static_hz: [0, 1000],
  dterm_lpf1_dyn_min_hz: [0, 1000],
  dterm_lpf1_dyn_max_hz: [0, 1000],
  dterm_lpf2_static_hz: [0, 1000],
  rpm_filter_min_hz: [30, 200],
  p_roll: [5, 250],
  p_pitch: [5, 250],
  d_roll: [0, 250],
  d_pitch: [0, 250],
  d_max_roll: [0, 250],
  d_max_pitch: [0, 250],
  // Betaflight 4.x dynamic D: the resting D below d_roll / d_pitch.
  d_min_roll: [0, 250],
  d_min_pitch: [0, 250],
  // Betaflight simplified tuning sliders, in percent (100 = default); applied with `simplified_tuning apply`.
  simplified_pi_gain: [30, 200],
  simplified_d_gain: [30, 200],
  // Pitch relative to roll (shake step on the PID page).
  simplified_pitch_pi_gain: [30, 200],
  simplified_pitch_d_gain: [30, 200],
  // Finer PID settings (PID page): I-term relax cutoff, anti-gravity, TPA.
  iterm_relax_cutoff: [5, 50],
  anti_gravity_gain: [0, 250],
  tpa_rate: [0, 100],
  tpa_breakpoint: [1100, 1900],
  // Feedforward smoothness (PID page, sticks card).
  feedforward_smooth_factor: [0, 95],
  feedforward_jitter_factor: [0, 20],
  // Altitude hold (Betaflight 2025.12+): hover throttle and the throttle curve that puts it at the stick centre.
  ap_hover_throttle: [1100, 1700],
  thr_mid: [10, 90],
  thr_hover: [10, 80],
  // Throttle curve on the Rates page: expo around the hover point and the throttle limit.
  thr_expo: [0, 100],
  throttle_limit_percent: [25, 100],
  // Failsafe landing throttle (channel µs) and battery sag compensation (%).
  failsafe_throttle: [1000, 1700],
  vbat_sag_compensation: [0, 150],
  // Battery (Battery card): cell thresholds per battery type, voltage and current calibration.
  vbat_min_cell_voltage: [250, 400],
  vbat_warning_cell_voltage: [270, 420],
  vbat_max_cell_voltage: [410, 460],
  vbat_scale: [10, 255],
  ibata_scale: [10, 16000],
  ibatv_scale: [1, 16000],
  alt_hold_climb_rate: [10, 100],
  // Landing (Autopilot → Landing): disarm on touchdown (×10 g/s, 0 = off) and the EZ Landing motor cap (%).
  landing_disarm_threshold: [0, 250],
  ez_landing_limit: [5, 75],
  alt_hold_deadband: [5, 50],
  // Rates of the active rate profile (flight styles). They change the feel of the sticks, not stability.
  ...Object.fromEntries(['roll', 'pitch', 'yaw'].flatMap((a) => [[`${a}_rc_rate`, [1, 255]], [`${a}_srate`, [0, 255]], [`${a}_expo`, [0, 100]]])),
}

/**
 * Everything `simplified_tuning apply` may rewrite: the PIDs of all three axes, and the gyro and D-term
 * lowpass filters when their own sliders are on (Betaflight simplified_tuning.c).
 */
export const APPLY_TOUCHES = [
  ...['roll', 'pitch', 'yaw'].flatMap((axis) => ['p', 'i', 'd', 'f', 'd_max'].map((k) => `${k}_${axis}`)),
  'gyro_lpf1_static_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz', 'gyro_lpf2_static_hz',
  'dterm_lpf1_static_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz', 'dterm_lpf2_static_hz',
]

/** Undo may put back any value this app saw change, as read from the same FC (Betaflight's own limits). */
const RESTORABLE: Record<string, [number, number]> = {
  ...ALLOWED,
  ...Object.fromEntries(APPLY_TOUCHES.map((n) => [n, [0, 2000] as [number, number]])),
  simplified_pi_gain: [0, 200],
  simplified_d_gain: [0, 200],
}

/** PID gains may move at most this much from the value read on the FC in one write. */
export const MAX_PID_CHANGE = 0.25
const isPidGain = (name: string) => /^((p|d|d_max)_(roll|pitch)|simplified_(pitch_)?(pi|d)_gain)$/.test(name)

/** Recomputes P/I/D/D max from the slider values on the FC (Betaflight 4.3+). */
export const SIMPLIFIED_APPLY = 'simplified_tuning apply'
export const usesSimplifiedApply = (lines: string[]) => lines.some((l) => l.trim() === SIMPLIFIED_APPLY)

const toValue = (text: string): Value => (/^-?\d+$/.test(text) ? Number(text) : text)

/**
 * Parses `set name = value` lines (as produced by the advice); anything else is rejected.
 * `restore` widens the list to values an undo puts back (see RESTORABLE).
 */
export function parseSetLines(lines: string[], opts: { restore?: boolean } = {}): Change[] {
  const out: Change[] = []
  for (const line of lines) {
    if (line.trim() === 'save' || line.trim() === SIMPLIFIED_APPLY) continue
    // Words (RPY), numbers, and the ratio form of blackbox_sample_rate (1/2).
    const m = /^set ([a-z0-9_]+) = (-?\d+|1\/\d+|[A-Z0-9_]*[A-Z][A-Z0-9_-]*)$/.exec(line.trim())
    if (!m) throw new Error(`Unsupported command: ${line}`)
    out.push({ name: m[1], value: toValue(m[2]) })
  }
  validate(out, opts.restore ? RESTORABLE : ALLOWED)
  return out
}

export function validate(changes: Change[], table: Record<string, [number, number]> = ALLOWED) {
  const seen = new Set<string>()
  for (const c of changes) {
    const words = ENUMS[c.name]
    if (words) {
      if (typeof c.value !== 'string' || !words.includes(c.value)) throw new Error(`${c.name} = ${c.value} is not allowed`)
    } else {
      const range = table[c.name]
      if (!range) throw new Error(`${c.name} is not allowed`)
      if (typeof c.value !== 'number' || !Number.isInteger(c.value) || c.value < range[0] || c.value > range[1]) throw new Error(`${c.name} = ${c.value} is out of range`)
    }
    if (seen.has(c.name)) throw new Error(`${c.name} appears twice`)
    seen.add(c.name)
  }
}

const PROMPT = '\r\n# '
/** Waits for the CLI prompt; every timeout happens before `save`, so a slow FC never ends with half a write. */
export const ENTER_MS = 4000
export const ENTER_RETRY_MS = 8000
/** The full settings copy: a big config over a slow USB-serial link takes several seconds. */
export const DIFF_MS = 45000
const enc = new TextEncoder()

export class CliSession {
  private text = ''
  private waiter: (() => void) | null = null
  private transport: Transport
  /** Every command sent, for tests and the change log. */
  readonly sent: string[] = []

  private constructor(transport: Transport) {
    this.transport = transport
    transport.onData((chunk) => {
      this.text += new TextDecoder().decode(chunk)
      this.waiter?.()
    })
  }

  /** Takes over the transport (MSP stops working until the FC reboots). */
  static async enter(transport: Transport): Promise<CliSession> {
    const s = new CliSession(transport)
    const prompt = (t: string) => t.includes(PROMPT) || t.endsWith('# ')
    await transport.write(enc.encode('#'))
    // A busy FC (SD card logging, a slow USB hub) can miss or delay the first «#»: ask once more, wait longer.
    try { await s.until(prompt, ENTER_MS) } catch {
      await transport.write(enc.encode('#'))
      await s.until(prompt, ENTER_RETRY_MS)
    }
    s.text = ''
    return s
  }

  private until(done: (t: string) => boolean, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new Error('CLI timeout')) }, timeoutMs)
      const check = () => { if (done(this.text)) { clearTimeout(timer); this.waiter = null; resolve() } }
      this.waiter = check
      check()
    })
  }

  /** Runs one command and returns its output without the echo and the prompt. */
  async run(command: string, timeoutMs = 5000): Promise<string> {
    this.text = ''
    this.sent.push(command)
    await this.transport.write(enc.encode(command + '\n'))
    await this.until((t) => t.endsWith(PROMPT), timeoutMs)
    let out = this.text.slice(0, -PROMPT.length)
    if (out.startsWith(command)) out = out.slice(command.length)
    return out.replace(/^\r?\n/, '')
  }

  async get(name: string): Promise<number> {
    const m = /^-?\d+$/.exec(await this.getText(name))
    if (!m) throw new Error(`Cannot read ${name}`)
    return Number(m[0])
  }

  /** Raw value, also for lookup settings such as `simplified_pids_mode = RP`. */
  async getText(name: string): Promise<string> {
    const out = await this.run(`get ${name}`)
    const m = new RegExp(`^${name} = (\\S+)`, 'm').exec(out)
    if (!m) throw new Error(`Cannot read ${name}`)
    return m[1]
  }

  async set(name: string, value: Value): Promise<void> {
    const out = await this.run(`set ${name} = ${value}`)
    if (/invalid|error/i.test(out) || !out.includes('set to')) throw new Error(`FC refused ${name} = ${value}: ${out.trim()}`)
  }

  /** Saves to EEPROM; the FC reboots and the port disconnects. */
  async save(): Promise<void> {
    this.sent.push('save')
    await this.transport.write(enc.encode('save\n'))
    await this.until((t) => /saving/i.test(t), 4000).catch(() => undefined)
  }

  /** Leaves without saving; the FC reboots and every change in this session is dropped. */
  async exit(): Promise<void> {
    this.sent.push('exit')
    await this.transport.write(enc.encode('exit\n'))
  }
}

export interface ApplyResult {
  backup: string
  /** Values before and after for every change, plus anything `simplified_tuning apply` moved. */
  before: Record<string, Value>
  after: Record<string, Value>
}

export type ApplyStep = 'cli' | 'backup' | 'read' | 'write' | 'verify' | 'save'

async function diffAll(cli: CliSession): Promise<string> {
  const backup = await cli.run('diff all', DIFF_MS)
  if (!/# version|# Betaflight/i.test(backup) && !backup.includes('board_name')) throw new Error('Backup looks incomplete')
  return backup
}

/** Copy of all settings without changing anything; leaves with `exit`, so the FC reboots. */
export async function readBackup(transport: Transport): Promise<string> {
  const cli = await CliSession.enter(transport)
  try {
    return await diffAll(cli)
  } finally {
    await cli.exit().catch(() => undefined)
  }
}

export interface ApplyOptions {
  /** Run `simplified_tuning apply` after the sets (slider changes). */
  simplifiedApply?: boolean
  /** Undo: values come from this FC's own earlier state, so the 25% step limit does not apply. */
  restore?: boolean
}

/**
 * Backup → read current values → set → read back → save. Any failure before save sends `exit`,
 * so nothing is stored on the FC. `onBackup` runs before the first change so the copy is kept even if the FC drops.
 */
export async function applySettings(
  transport: Transport,
  changes: Change[],
  onStep: (s: ApplyStep) => void,
  onBackup: (diff: string) => void,
  opts: ApplyOptions = {},
): Promise<ApplyResult> {
  validate(changes, opts.restore ? RESTORABLE : ALLOWED)
  if (!changes.length) throw new Error('nothing to apply')
  onStep('cli')
  const cli = await CliSession.enter(transport)
  try {
    onStep('backup')
    const backup = await diffAll(cli)
    onBackup(backup)
    onStep('read')
    const before: Record<string, Value> = {}
    for (const c of changes) before[c.name] = toValue(await cli.getText(c.name))
    // Turning the sliders on or off is an explicit switch: the full result table shows what moved.
    const modeSwitch = changes.some((c) => c.name === 'simplified_pids_mode')
    if (opts.simplifiedApply) {
      const mode = changes.find((c) => c.name === 'simplified_pids_mode')?.value ?? (await cli.getText('simplified_pids_mode'))
      if (mode === 'OFF') throw new Error('PID sliders are off on this FC')
    }
    const watched = opts.simplifiedApply ? APPLY_TOUCHES.filter((n) => !(n in before)) : []
    for (const n of watched) before[n] = await cli.get(n)
    const guard = (name: string, value: Value) => {
      const was = before[name]
      if (opts.restore || typeof was !== 'number' || typeof value !== 'number' || was <= 0) return
      if (Math.abs(value - was) / was > MAX_PID_CHANGE) throw new Error(`${name}: ${was} → ${value} is more than ${MAX_PID_CHANGE * 100}% at once`)
    }
    for (const c of changes) if (isPidGain(c.name)) guard(c.name, c.value)
    onStep('write')
    for (const c of changes) await cli.set(c.name, c.value)
    if (opts.simplifiedApply) {
      const out = await cli.run(SIMPLIFIED_APPLY)
      if (!/applied simplified tuning/i.test(out)) throw new Error(`FC did not apply sliders: ${out.trim()}`)
    }
    onStep('verify')
    const after: Record<string, Value> = {}
    for (const c of changes) {
      after[c.name] = toValue(await cli.getText(c.name))
      if (after[c.name] !== c.value) throw new Error(`${c.name}: expected ${c.value}, FC has ${after[c.name]}`)
    }
    for (const n of watched) {
      const v = await cli.get(n)
      if (v === before[n]) { delete before[n]; continue }
      after[n] = v
      // Gains and filters the sliders recomputed get the same 25% limit as a direct change.
      if (!modeSwitch) guard(n, v)
    }
    onStep('save')
    await cli.save()
    return { backup, before, after }
  } catch (e) {
    await cli.exit().catch(() => undefined)
    throw e
  }
}
