// Battery: what the flight controller is set to for the pack, the voltage and current calibration, and what the
// log shows about the pack (sag under load, internal resistance). Read over MSP without the CLI; changes go
// through ApplyPanel. mAh used is not taken from the log: the log usually ends before the flight does.
//
// Betaflight (master, 2026): MSP_BATTERY_CONFIG 32, MSP_CURRENT_METER_CONFIG 40, MSP_VOLTAGE_METER_CONFIG 56,
// MSP_BATTERY_STATE 130. Voltage reads proportional to vbat_scale; current reads inversely to ibata_scale
// (centiamps = millivolts · 10000 / scale).
import type { FlightLog } from './blackbox'
import { MSP, type MspClient } from './msp'
import { cellsFromVoltage } from './passport'

export const CHEMISTRIES = ['lipo', 'lihv', 'liion'] as const
export type Chemistry = (typeof CHEMISTRIES)[number]

/** Cell voltages in 0.01 V, as the CLI takes them. */
export interface Thresholds { min: number; warning: number; max: number }

/**
 * Per battery type. LiPo: Betaflight's defaults. LiHV: full at 4.35 V, so the cell count is only found right
 * with max above that (at 4.30 a full 4S LiHV pack reads as 5S). Li-ion (18650/21700): sags far lower under
 * load and is fine down to 2.8 V; LiPo limits would beep through every punch.
 */
export const THRESHOLDS: Record<Chemistry, Thresholds> = {
  lipo: { min: 330, warning: 350, max: 430 },
  lihv: { min: 330, warning: 350, max: 445 },
  liion: { min: 280, warning: 300, max: 430 },
}

const CLI_NAME: Record<keyof Thresholds, string> = { min: 'vbat_min_cell_voltage', warning: 'vbat_warning_cell_voltage', max: 'vbat_max_cell_voltage' }

export interface BatteryConfig extends Thresholds {
  capacity: number
  /** 0 none, 1 ADC (the FC's own sensor), 2 virtual, 3 ESC telemetry, 4 MSP. */
  currentSource: number
  voltageSource: number
}

export function parseBatteryConfig(p: Uint8Array): BatteryConfig | null {
  if (p.length < 13) return null
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
  return { capacity: v.getUint16(3, true), voltageSource: p[5], currentSource: p[6], min: v.getUint16(7, true), max: v.getUint16(9, true), warning: v.getUint16(11, true) }
}

/** vbat_scale of the battery voltage meter (the first ADC meter). */
export function parseVoltageScale(p: Uint8Array): number | null {
  // count, then per meter: length, id, type, vbatscale, divval, divmultiplier
  return p.length >= 5 && p[0] > 0 && p[1] >= 3 ? p[4] : null
}

/** Scale and offset of the FC's current sensor (ADC) and of the virtual one. */
export function parseCurrentScales(p: Uint8Array): { adc: number | null; virtual: number | null } {
  const out = { adc: null as number | null, virtual: null as number | null }
  if (p.length < 1) return out
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
  let o = 1
  for (let k = 0; k < p[0] && o + 1 < p.length; k++) {
    const len = p[o]
    if (len >= 6 && o + 1 + len <= p.length) {
      const type = p[o + 2], scale = v.getInt16(o + 3, true)
      if (type === 1) out.adc = scale
      if (type === 2) out.virtual = scale
    }
    o += 1 + len
  }
  return out
}

/** What the FC measures right now: detected cells, voltage (V), current (A), mAh since power-up. */
export interface BatteryState { cells: number; volts: number; amps: number; mah: number }

export function parseBatteryState(p: Uint8Array): BatteryState | null {
  if (p.length < 9) return null
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
  const volts = p.length >= 11 ? v.getUint16(9, true) / 100 : p[3] / 10
  return { cells: p[0], mah: v.getUint16(4, true), amps: v.getInt16(6, true) / 100, volts }
}

/** Lines that set the cell thresholds for this battery type; only what differs from now. */
export function thresholdPlan(now: Thresholds, chemistry: Chemistry): { cli: string[]; from: Record<string, number> } {
  const want = THRESHOLDS[chemistry]
  const cli: string[] = [], from: Record<string, number> = {}
  // Max first: Betaflight keeps warning above min, and max above both.
  for (const k of ['max', 'min', 'warning'] as const) {
    if (now[k] !== want[k]) { cli.push(`set ${CLI_NAME[k]} = ${want[k]}`); from[CLI_NAME[k]] = now[k] }
  }
  return { cli: cli.length ? [...cli, 'save'] : [], from }
}

/** A calibration this far off means a typo or a wrong reading, not a sensor to correct. */
export const VOLT_LIMITS: [number, number] = [0.8, 1.25]
export const CURRENT_LIMITS: [number, number] = [0.5, 2]

/** vbat_scale that makes the FC read what the multimeter reads (null: out of range, check the numbers). */
export function voltageScale(scale: number, fcVolts: number, realVolts: number): number | null {
  if (!(scale > 0 && fcVolts > 1 && realVolts > 1)) return null
  const k = realVolts / fcVolts
  if (k < VOLT_LIMITS[0] || k > VOLT_LIMITS[1]) return null
  const next = Math.round(scale * k)
  return next >= 10 && next <= 255 ? next : null
}

/**
 * Current scale that makes the FC's mAh match what the charger put back. With the FC's own sensor (ADC) it counts
 * too little when the scale is too high, so the scale moves by the FC's count over the charger's.
 */
export function currentScale(scale: number, fcMah: number, chargerMah: number, sensor: 'adc' | 'virtual' = 'adc'): number | null {
  if (!(scale > 0 && fcMah > 50 && chargerMah > 50)) return null
  // The virtual meter (no sensor, worked out from throttle) reads in proportion to its scale: the other way round.
  const k = sensor === 'adc' ? fcMah / chargerMah : chargerMah / fcMah
  if (k < CURRENT_LIMITS[0] || k > CURRENT_LIMITS[1]) return null
  const next = Math.round(scale * k)
  return next >= 10 && next <= 16000 ? next : null
}

export interface BatteryFromLog {
  cells: number | null
  /** Per cell, V: at arming, the lowest in the recording (1st percentile), at the end of the recording. */
  startCell: number
  lowCell: number
  endCell: number
  /** Highest current in the recording, A (null without a current sensor). */
  maxAmps: number | null
  seconds: number
}

const percentile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] }

/**
 * The pack as the log saw it. The recording often ends before the landing, so this is the start of the flight,
 * not how much was used. Betaflight smooths the battery voltage before logging it (vbat_lpf_period), so short
 * sags look shallower than they are; that is also why no internal resistance is worked out from the log.
 */
export function batteryFromLog(log: FlightLog, cellsHint?: number | null): BatteryFromLog | null {
  const v = log.columns.vbatLatest, a = log.columns.amperageLatest
  if (!v || log.frames < 100 || log.durationS < 10) return null
  const startPack = Number(log.sysConfig.vbatref) / 100 || v[0] / 100
  const cells = cellsHint ?? cellsFromVoltage(startPack)
  if (!cells) return null
  const step = Math.max(1, Math.round(log.sampleRateHz / 100))
  const volts: number[] = [], amps: number[] = []
  for (let i = 0; i < log.frames; i += step) { volts.push(v[i] / 100); if (a) amps.push(a[i] / 100) }
  const tail = volts.slice(-Math.max(1, Math.round(volts.length * 0.02)))
  const cell = (x: number) => Math.round((x / cells) * 100) / 100
  return {
    cells,
    startCell: cell(startPack),
    lowCell: cell(percentile(volts, 0.01)),
    endCell: cell(tail.reduce((x, y) => x + y, 0) / tail.length),
    maxAmps: a && amps.some((x) => x > 1) ? Math.round(Math.max(...amps)) : null,
    seconds: Math.round(log.durationS),
  }
}

export interface BatteryInfo {
  config: BatteryConfig | null
  vbatScale: number | null
  currentScales: { adc: number | null; virtual: number | null }
  state: BatteryState | null
}

/** Everything the Battery card shows, read over MSP (read-only commands). */
export async function readBattery(client: MspClient): Promise<BatteryInfo> {
  const ask = async (cmd: number) => { try { return await client.request(cmd) } catch { return null } }
  const cfg = await ask(MSP.BATTERY_CONFIG), volt = await ask(MSP.VOLTAGE_METER_CONFIG), cur = await ask(MSP.CURRENT_METER_CONFIG), st = await ask(MSP.BATTERY_STATE)
  return {
    config: cfg ? parseBatteryConfig(cfg) : null,
    vbatScale: volt ? parseVoltageScale(volt) : null,
    currentScales: cur ? parseCurrentScales(cur) : { adc: null, virtual: null },
    state: st ? parseBatteryState(st) : null,
  }
}

/** Live voltage and current while the card is open (the battery must be plugged in). */
export async function readBatteryState(client: MspClient): Promise<BatteryState | null> {
  try { return parseBatteryState(await client.request(MSP.BATTERY_STATE, undefined, 1000, 0)) } catch { return null }
}
