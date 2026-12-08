// Drone passport: what the flight controller cannot tell about the build (frame, props, motors, battery,
// weights). A few values can be filled in from the FC or the log; the pilot can always override them.
import type { FlightLog } from './blackbox'
import type { FcInfo } from './fc'
import { spokenNumber } from './passportText'

export interface Passport {
  frameInch?: number
  frameModel?: string
  /** FPV camera uptilt, degrees above the frame's horizontal (0 = level, 25–35 freestyle, 40–60 fast). */
  cameraAngle?: number
  propInch?: number
  propPitch?: number
  propBlades?: number
  propModel?: string
  motorSize?: string
  motorKv?: number
  motorBrand?: string
  motorPoles?: number
  cells?: number
  /** LiPo, LiHV (4.35 V full) or Li-ion (18650/21700): sets the safe cell voltages. */
  chemistry?: 'lipo' | 'lihv' | 'liion'
  batteryMah?: number
  /** Grams: the bare frame, the ready drone without the battery, the battery. */
  weightFrame?: number
  weightDry?: number
  weightBattery?: number
  notes?: string
}

export type PassportKey = keyof Passport

/** One form field: a number in [min, max] (step), or free text. */
export interface Field { key: PassportKey; kind: 'num' | 'text' | 'choice'; min?: number; max?: number; step?: number; unit?: string; options?: readonly string[] }

export const GROUPS: { id: string; fields: Field[] }[] = [
  { id: 'frame', fields: [
    { key: 'frameInch', kind: 'num', min: 1, max: 15, step: 0.5, unit: '"' },
    { key: 'frameModel', kind: 'text' },
    { key: 'cameraAngle', kind: 'num', min: 0, max: 90, step: 1, unit: '°' },
  ] },
  { id: 'props', fields: [
    { key: 'propInch', kind: 'num', min: 1, max: 15, step: 0.1, unit: '"' },
    { key: 'propPitch', kind: 'num', min: 0.5, max: 10, step: 0.1, unit: '"' },
    { key: 'propBlades', kind: 'num', min: 2, max: 6, step: 1 },
    { key: 'propModel', kind: 'text' },
  ] },
  { id: 'motors', fields: [
    { key: 'motorSize', kind: 'text' },
    { key: 'motorKv', kind: 'num', min: 100, max: 30000, step: 1 },
    { key: 'motorBrand', kind: 'text' },
    { key: 'motorPoles', kind: 'num', min: 4, max: 24, step: 2 },
  ] },
  { id: 'battery', fields: [
    { key: 'cells', kind: 'num', min: 1, max: 12, step: 1, unit: 'S' },
    { key: 'chemistry', kind: 'choice', options: ['lipo', 'lihv', 'liion'] },
    { key: 'batteryMah', kind: 'num', min: 100, max: 30000, step: 10 },
  ] },
  { id: 'weight', fields: [
    { key: 'weightFrame', kind: 'num', min: 1, max: 20000, step: 1 },
    { key: 'weightDry', kind: 'num', min: 1, max: 20000, step: 1 },
    { key: 'weightBattery', kind: 'num', min: 1, max: 20000, step: 1 },
  ] },
]

const FIELDS = new Map(GROUPS.flatMap((g) => g.fields).map((f) => [f.key, f]))

/** Keeps only known fields with sane values; empty or out-of-range input is dropped, not guessed. */
export function clean(input: Record<string, unknown>): Passport {
  const out: Record<string, number | string> = {}
  for (const [key, raw] of Object.entries(input)) {
    const f = FIELDS.get(key as PassportKey)
    if (key === 'notes' && typeof raw === 'string' && raw.trim()) { out.notes = raw.trim(); continue }
    if (!f || raw === undefined || raw === null || String(raw).trim() === '') continue
    if (f.kind === 'text') { out[key] = String(raw).trim(); continue }
    if (f.kind === 'choice') { if (f.options?.includes(String(raw))) out[key] = String(raw); continue }
    const typed = Number(String(raw).trim().replace(',', '.'))
    const v = Number.isFinite(typed) ? typed : spokenNumber(String(raw)) ?? NaN
    if (Number.isFinite(v) && v >= f.min! && v <= f.max!) out[key] = v
  }
  return out as Passport
}

/** Take-off weight with the battery, when both parts are known. */
export const takeOffWeight = (p: Passport) => (p.weightDry && p.weightBattery ? p.weightDry + p.weightBattery : null)

/** Values the app can read itself, and where from. Battery voltage over USB is meaningless, so cells come from the log. */
export function autoFill(info: FcInfo | null, log: FlightLog | null): Partial<Record<PassportKey, { value: number; from: 'fc' | 'log' }>> {
  const out: Partial<Record<PassportKey, { value: number; from: 'fc' | 'log' }>> = {}
  const poles = info?.motors?.poles || Number(log?.sysConfig.motor_poles) || 0
  if (poles >= 4) out.motorPoles = { value: poles, from: info?.motors?.poles ? 'fc' : 'log' }
  const cells = log ? cellsFromVoltage(Number(log.sysConfig.vbatref) / 100) : null
  if (cells) out.cells = { value: cells, from: 'log' }
  return out
}

/**
 * Cell count from the battery voltage at arming (vbatref). Dividing by a full cell (4.35 V incl. HV) and
 * rounding up is right while a cell is above ~3.6 V, which holds for a battery that is just plugged in.
 */
export function cellsFromVoltage(volts: number): number | null {
  if (!Number.isFinite(volts) || volts < 3) return null
  const cells = Math.ceil(volts / 4.35)
  return cells <= 12 ? cells : null
}
