// Blackbox setup page: what the FC records (blackbox_disable_* and blackbox_sample_rate), what each data group is
// for in this app, whether the logging rate suits analysis and the hardware, and the CLI to change it.
//
// Betaflight source: blackbox_fielddefs.h flightLogFieldSelect_e — the bit order of fields_disabled_mask changed
// in 2025.12 (ATTITUDE inserted after GYRO, SERVO added), MSP API 1.47. 4.5 (API 1.46) has the old order.
// blackbox_sample_rate is 1/2^n of the PID loop (BLACKBOX_RATE_ONE … _16TH).
import type { FlightLog } from './blackbox'
import type { FcInfo } from './fc'

export const BB_FIELDS = ['gyro', 'gyrounfilt', 'motors', 'rpm', 'pids', 'setpoint', 'rc', 'attitude', 'bat', 'alt', 'gps', 'acc', 'debug', 'rssi', 'servos'] as const
export type BbField = (typeof BB_FIELDS)[number]
/** What the app (or the pilot) uses a data group for. */
export type BbUse = 'filters' | 'pid' | 'propwash' | 'replay' | 'hover' | 'battery' | 'gps' | 'special'

export interface FieldInfo {
  /** CLI name: blackbox_disable_<cli>. */
  cli: string
  uses: BbUse[]
  /** On in the «Basic» set. */
  basic: boolean
  /** The CLI variable exists only in some builds (USE_BARO, USE_GPS, USE_SERVOS, DShot telemetry). */
  maybeMissing?: boolean
  /** A main-frame field name that is in the log when the group is recorded. */
  logField?: string
}

export const FIELD_INFO: Record<BbField, FieldInfo> = {
  gyro: { cli: 'gyro', uses: ['filters', 'pid', 'propwash'], basic: true, logField: 'gyroADC[0]' },
  gyrounfilt: { cli: 'gyrounfilt', uses: ['filters'], basic: true, logField: 'gyroUnfilt[0]' },
  motors: { cli: 'motors', uses: ['filters', 'pid', 'propwash'], basic: true, logField: 'motor[0]' },
  rpm: { cli: 'rpm', uses: ['filters'], basic: true, maybeMissing: true, logField: 'eRPM[0]' },
  pids: { cli: 'pids', uses: ['pid', 'filters'], basic: true, logField: 'axisP[0]' },
  setpoint: { cli: 'setpoint', uses: ['pid', 'propwash'], basic: true, logField: 'setpoint[0]' },
  rc: { cli: 'rc', uses: ['filters', 'propwash', 'replay', 'hover'], basic: true, logField: 'rcCommand[0]' },
  attitude: { cli: 'attitude', uses: ['replay', 'hover'], basic: true, logField: 'imuQuaternion[0]' },
  bat: { cli: 'bat', uses: ['battery'], basic: true, logField: 'vbatLatest' },
  alt: { cli: 'alt', uses: ['hover'], basic: true, maybeMissing: true, logField: 'baroAlt' },
  gps: { cli: 'gps', uses: ['gps'], basic: true, maybeMissing: true },
  acc: { cli: 'acc', uses: ['special'], basic: false, logField: 'accSmooth[0]' },
  debug: { cli: 'debug', uses: ['special'], basic: false, logField: 'debug[0]' },
  rssi: { cli: 'rssi', uses: ['special'], basic: false, logField: 'rssi' },
  servos: { cli: 'servos', uses: ['special'], basic: false, maybeMissing: true, logField: 'servo[0]' },
}

/** Bit of each group in fields_disabled_mask; null where that firmware has no such group. */
type Layout = Partial<Record<BbField, number>>
const LAYOUT_45: Layout = { pids: 0, rc: 1, setpoint: 2, bat: 3, alt: 5, rssi: 6, gyro: 7, acc: 8, debug: 9, motors: 10, gps: 11, rpm: 12, gyrounfilt: 13 }
const LAYOUT_2025: Layout = { pids: 0, rc: 1, setpoint: 2, bat: 3, alt: 5, rssi: 6, gyro: 7, attitude: 8, acc: 9, debug: 10, motors: 11, gps: 12, rpm: 13, gyrounfilt: 14, servos: 15 }

/** Layout by MSP API version («1.48»): 1.47+ = 2025.12 order, 1.46 = 4.5; older is not decoded. */
export function layoutForApi(api: string): Layout | null {
  const [maj, min] = api.split('.').map(Number)
  if (!(maj >= 1)) return null
  if (maj > 1 || min >= 47) return LAYOUT_2025
  return min === 46 ? LAYOUT_45 : null
}

/** Layout by firmware version in the log header («2026.6.2», «4.5.1»). */
export function layoutForFirmware(version: string): Layout | null {
  const m = /^(\d+)\.(\d+)/.exec(version)
  if (!m) return null
  const [maj, min] = [Number(m[1]), Number(m[2])]
  if (maj >= 2025) return maj > 2025 || min >= 12 ? LAYOUT_2025 : null
  return maj === 4 && min === 5 ? LAYOUT_45 : null
}

/** Recorded (true) or not (false) per group; groups the firmware lacks are left out. */
export type FieldState = Partial<Record<BbField, boolean>>

export function fieldsFromMask(mask: number, layout: Layout): FieldState {
  const out: FieldState = {}
  for (const f of BB_FIELDS) { const bit = layout[f]; if (bit !== undefined) out[f] = !((mask >>> bit) & 1) }
  return out
}

/** What a log recorded: from its header mask when the firmware is known, else from its field names. */
export function fieldsFromLog(log: FlightLog): FieldState {
  const c = log.sysConfig
  const layout = layoutForFirmware(String(c.firmwareVersion ?? ''))
  if (layout && typeof c.fields_disabled_mask === 'number') return fieldsFromMask(c.fields_disabled_mask, layout)
  const names = new Set(log.fieldNames ?? [])
  const out: FieldState = {}
  for (const f of BB_FIELDS) { const n = FIELD_INFO[f].logField; if (n) out[f] = names.has(n) }
  return out
}

export const SAMPLE_RATES = ['1/1', '1/2', '1/4', '1/8', '1/16'] as const

/** Logging rate (Hz) for a PID loop rate and blackbox_sample_rate index. */
export const logRateHz = (pidHz: number, idx: number) => Math.round(pidHz / 2 ** idx)

/**
 * Rates for analysis: below 1 kHz the spectrum stops at 500 Hz and the motor noise of small quads is out of view;
 * 2 kHz shows everything up to 1 kHz. Above 2 kHz an F4 with an SD card (SPI) often cannot keep up — the log
 * comes out damaged (Nov 2026: a 10" on an F405 lost 60 % at 4 kHz); F7/H7 manage 4 kHz with a good card.
 */
export const MIN_HZ = 1000
export const GOOD_HZ = 2000
export const isF4 = (target: string) => /F4\d\d/i.test(target)
export const maxSafeHz = (target: string) => (!target || isF4(target) ? GOOD_HZ : 4000)

export type RateVerdict = 'low' | 'ok' | 'risky'

export function rateVerdict(hz: number, target: string): RateVerdict {
  if (hz < MIN_HZ * 0.95) return 'low'
  return hz > maxSafeHz(target) * 1.05 ? 'risky' : 'ok'
}

/** The recommended index: the highest rate not above 2 kHz (nor the hardware's limit), at least 1 kHz. */
export function recommendedRate(pidHz: number, target: string): number {
  const cap = Math.min(GOOD_HZ, maxSafeHz(target)) * 1.05
  for (let i = 0; i < SAMPLE_RATES.length; i++) if (logRateHz(pidHz, i) <= cap) return i
  return SAMPLE_RATES.length - 1
}

/** Bytes per logged frame with everything on (measured: 6.8 MB in 95 s at 2 kHz, Betaflight 2026.6). */
export const BYTES_PER_FRAME = 36
/** Minutes of recording that fit in `freeBytes` at `hz`. */
export const minutesLeft = (freeBytes: number, hz: number) => (hz > 0 ? freeBytes / (hz * BYTES_PER_FRAME) / 60 : 0)

/** What the FC records now: rate, PID loop, groups; null without blackbox info. */
export interface BbNow {
  pidHz: number
  sampleRate: number | null
  fields: FieldState | null
  target: string
}

export function nowFromFc(info: Pick<FcInfo, 'api' | 'pidLoopHz' | 'blackbox' | 'target'>): BbNow | null {
  if (!info.blackbox) return null
  const layout = layoutForApi(info.api)
  const mask = info.blackbox.disabledMask
  return {
    pidHz: info.pidLoopHz,
    sampleRate: info.blackbox.sampleRate ?? null,
    fields: layout && typeof mask === 'number' ? fieldsFromMask(mask, layout) : null,
    target: info.target ?? '',
  }
}

export function nowFromLog(log: FlightLog): BbNow {
  const c = log.sysConfig
  const loop = Number(c.looptime), denom = Number(c.pid_process_denom) || 1, p = Number(c.frameIntervalPDenom) || 1
  const pidHz = loop > 0 ? Math.round(1e6 / (loop * denom)) : Math.round(log.sampleRateHz * p)
  const idx = Math.round(Math.log2(p))
  const target = /STM32\w+|AT32\w+|APM32\w+/.exec(String(c['Firmware revision'] ?? ''))?.[0] ?? ''
  return { pidHz, sampleRate: 2 ** idx === p ? idx : null, fields: fieldsFromLog(log), target }
}

/** The groups a set turns on; the rest off. `all` turns on every group the FC has. */
export function presetFields(preset: 'basic' | 'all', have: FieldState, avail: Availability = {}): FieldState {
  const out: FieldState = {}
  // A group the drone does not have stays as it is; one that may be missing from the build stays on (see setupCli).
  for (const f of Object.keys(have) as BbField[]) {
    out[f] = avail[f] === 'no' ? have[f] : preset === 'all' || FIELD_INFO[f].basic || (!!FIELD_INFO[f].maybeMissing && !!have[f])
  }
  return out
}

/**
 * CLI from what the FC records to what is wanted; only differences. A group that may be missing from this build
 * is never switched off (the CLI would reject an unknown name), only switched on when the FC reported it off.
 */
export function setupCli(now: BbNow | null, want: { sampleRate: number | null; fields: FieldState }, avail: Availability = {}): string[] {
  const out: string[] = []
  if (want.sampleRate !== null && now?.sampleRate !== want.sampleRate) out.push(`set blackbox_sample_rate = ${SAMPLE_RATES[want.sampleRate]}`)
  for (const f of BB_FIELDS) {
    const w = want.fields[f], have = now?.fields?.[f]
    if (w === undefined || have === undefined || w === have) continue
    if (avail[f] === 'no') continue
    // Switched off only when the drone surely has it: otherwise the name may be missing from this build.
    if (!w && FIELD_INFO[f].maybeMissing && avail[f] !== 'yes') continue
    out.push(`set blackbox_disable_${FIELD_INFO[f].cli} = ${w ? 'OFF' : 'ON'}`)
  }
  return out.length ? [...out, 'save'] : []
}

/**
 * Whether the drone has what a group records: «no» when the sensor or the firmware part is not there (a whoop
 * without a barometer, DShot without RPM), so ticking it would record nothing. Groups that are always there are
 * «yes»; «unknown» when nothing tells.
 */
export type Avail = 'yes' | 'no' | 'unknown'
export type Availability = Partial<Record<BbField, Avail>>
const ALWAYS: BbField[] = ['gyro', 'gyrounfilt', 'motors', 'pids', 'setpoint', 'rc', 'attitude', 'bat', 'acc', 'debug', 'rssi']

/** From the connected drone: its detected sensors and bidirectional DShot. */
export function availabilityFromFc(info: Pick<FcInfo, 'sensors' | 'motors'>): Availability {
  const out: Availability = Object.fromEntries(ALWAYS.map((f) => [f, 'yes']))
  if (info.sensors) { out.alt = info.sensors.baro ? 'yes' : 'no'; out.gps = info.sensors.gps ? 'yes' : 'no' }
  if (info.motors) out.rpm = info.motors.dshotTelemetry ? 'yes' : 'no'
  return out
}

/** From a log: its header says what the firmware has, its fields what was recorded. */
export function availabilityFromLog(log: FlightLog): Availability {
  const c = log.sysConfig, names = new Set(log.fieldNames ?? []), on = fieldsFromLog(log)
  const out: Availability = Object.fromEntries(ALWAYS.map((f) => [f, 'yes']))
  // Firmware built without a barometer writes no baro_hardware line; with one recorded, baroAlt is in the log.
  if (names.has('baroAlt')) out.alt = 'yes'
  else if (!('baro_hardware' in c) || on.alt === true) out.alt = 'no'
  if (log.gps?.time.length) out.gps = 'yes'
  else if (!('gps_provider' in c)) out.gps = 'no'
  if ('dshot_bidir' in c) out.rpm = Number(c.dshot_bidir) ? 'yes' : 'no'
  if (names.has('servo[0]')) out.servos = 'yes'
  else if (on.servos === true) out.servos = 'no'
  return out
}

/** Which uses are covered by the recorded groups: a use is missing when any group it needs is off. */
export function missingUses(fields: FieldState, avail: Availability = {}): BbUse[] {
  const need: Record<Exclude<BbUse, 'special' | 'gps'>, BbField[]> = {
    filters: ['gyro', 'gyrounfilt', 'motors', 'rc'],
    pid: ['gyro', 'setpoint', 'pids'],
    propwash: ['gyro', 'setpoint', 'motors', 'rc'],
    replay: ['attitude', 'rc'],
    hover: ['alt', 'rc', 'attitude'],
    battery: ['bat'],
  }
  // A use that needs something the drone does not have cannot be helped by a tick.
  return (Object.keys(need) as (keyof typeof need)[]).filter((u) => !need[u].some((f) => avail[f] === 'no') && need[u].some((f) => fields[f] === false))
}

/** Groups the analysis needs (filters, PID, propwash, replay): the beginner's «prepare» turns these on. */
export const ANALYSIS_FIELDS: BbField[] = ['gyro', 'gyrounfilt', 'motors', 'rpm', 'pids', 'setpoint', 'rc', 'attitude']

export type PrepareReason = { kind: 'rate'; verdict: 'low' | 'risky'; nowHz: number; toHz: number } | { kind: 'fields'; fields: BbField[] }

/**
 * «Подготовить дрон к записи»: what to change on the connected drone so its next log gives the full analysis —
 * a logging rate in the good range and the analysis groups on. Empty `cli` when nothing is needed.
 */
export function prepareRecording(now: BbNow, avail: Availability = {}): { cli: string[]; reasons: PrepareReason[] } {
  const reasons: PrepareReason[] = []
  let sampleRate: number | null = null
  if (now.sampleRate !== null && now.pidHz > 0) {
    // Below 2 kHz the filter advice is held back (noise above half the rate is not seen): aim for the recommended rate.
    const hz = logRateHz(now.pidHz, now.sampleRate), rec = recommendedRate(now.pidHz, now.target), toHz = logRateHz(now.pidHz, rec)
    const v = rateVerdict(hz, now.target) === 'risky' ? 'risky' : hz < GOOD_HZ * 0.95 && toHz > hz ? 'low' : null
    if (v && rec !== now.sampleRate) { sampleRate = rec; reasons.push({ kind: 'rate', verdict: v, nowHz: hz, toHz }) }
  }
  const fields: FieldState = { ...(now.fields ?? {}) }
  const off = ANALYSIS_FIELDS.filter((f) => now.fields?.[f] === false && avail[f] !== 'no')
  for (const f of off) fields[f] = true
  if (off.length) reasons.push({ kind: 'fields', fields: off })
  const cli = setupCli(now, { sampleRate, fields }, avail)
  return { cli: cli.length ? [...cli.filter((l) => l !== 'save'), 'save'] : [], reasons }
}
