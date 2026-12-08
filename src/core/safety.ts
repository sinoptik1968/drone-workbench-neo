// Autopilot safety: what the quad does when the radio link is lost (failsafe), which switches hold height or
// bring it home, and battery sag compensation. Read over MSP (no CLI, no reboot); changes go through ApplyPanel.
//
// Betaflight source (master, 2026): failsafe_procedure AUTO-LAND / DROP / GPS-RESCUE, default DROP;
// AUTO-LAND levels the quad and holds `failsafe_throttle` (a throttle *channel* value, 1000–2000 µs, which then
// goes through min_check and the throttle curve like the stick) for `failsafe_landing_time` seconds, then disarms.
// MSP_FAILSAFE_CONFIG: delay u8, landing_time u8, throttle u16, switch_mode u8, throttle_low_delay u16, procedure u8.
// MSP_MODE_RANGES: per slot permanentId, aux channel index, start step, end step (µs = 900 + 25·step).
import type { MspClient } from './msp'
import { MSP } from './msp'

export const PROCEDURES = ['AUTO-LAND', 'DROP', 'GPS-RESCUE'] as const
export type Procedure = (typeof PROCEDURES)[number]

export interface Failsafe { delay: number; landingTime: number; throttle: number; procedure: Procedure }

export function parseFailsafe(p: Uint8Array): Failsafe | null {
  if (p.length < 9) return null
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
  return { delay: p[0], landingTime: p[1], throttle: v.getUint16(2, true), procedure: PROCEDURES[p[8]] ?? 'DROP' }
}

/** Modes the autopilot pages care about, by Betaflight's permanent box id. */
export const MODES = { 0: 'ARM', 1: 'ANGLE', 2: 'HORIZON', 3: 'ALTHOLD', 11: 'POS HOLD', 27: 'FAILSAFE', 28: 'AIR MODE', 46: 'GPS RESCUE' } as const
export type ModeName = (typeof MODES)[keyof typeof MODES]

export interface ModeRange { mode: ModeName; aux: number; fromUs: number; toUs: number }

export function parseModeRanges(p: Uint8Array): ModeRange[] {
  const out: ModeRange[] = []
  for (let o = 0; o + 3 < p.length; o += 4) {
    const mode = MODES[p[o] as keyof typeof MODES]
    if (!mode || p[o + 2] >= p[o + 3]) continue
    out.push({ mode, aux: p[o + 1] + 1, fromUs: 900 + 25 * p[o + 2], toUs: 900 + 25 * p[o + 3] })
  }
  return out
}

/** MSP_STATUS bytes 4..5: sensors present. */
export function sensorsFromStatus(p: Uint8Array): { baro: boolean; mag: boolean; gps: boolean } | null {
  if (p.length < 6) return null
  const s = p[4] | (p[5] << 8)
  return { baro: !!(s & 2), mag: !!(s & 4), gps: !!(s & 8) }
}

export interface SafetyInfo {
  failsafe: Failsafe | null
  modes: ModeRange[]
  sensors: { baro: boolean; mag: boolean; gps: boolean } | null
  /** Enabled features bit mask (MSP_FEATURE_CONFIG; Air Mode is bit 22). */
  features: number | null
  /** `small_angle`: the most tilt (degrees) the quad may have to arm (MSP_ARMING_CONFIG byte 2). */
  smallAngle: number | null
}

export async function readSafety(client: MspClient): Promise<SafetyInfo> {
  const ask = async (cmd: number) => { try { return await client.request(cmd) } catch { return null } }
  const fs = await ask(MSP.FAILSAFE_CONFIG), modes = await ask(MSP.MODE_RANGES), status = await ask(MSP.STATUS)
  const feat = await ask(MSP.FEATURE_CONFIG), arming = await ask(MSP.ARMING_CONFIG)
  return {
    failsafe: fs ? parseFailsafe(fs) : null, modes: modes ? parseModeRanges(modes) : [], sensors: status ? sensorsFromStatus(status) : null,
    features: feat && feat.length >= 4 ? new DataView(feat.buffer, feat.byteOffset, 4).getUint32(0, true) : null,
    smallAngle: arming && arming.length >= 3 ? arming[2] : null,
  }
}

const bezier = (x: number, x0: number, x1: number, x2: number, y0: number, y1: number, y2: number) => {
  // Solve x(t) = x for t on a quadratic Bézier, then return y(t).
  const a = x0 - 2 * x1 + x2, b = 2 * (x1 - x0), c = x0 - x
  const t = Math.abs(a) < 1e-9 ? -c / b : (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a)
  return (1 - t) ** 2 * y0 + 2 * (1 - t) * t * y1 + t * t * y2
}

/**
 * Betaflight's throttle curve (rc.c initRcProcessing, 2025.12+): stick 0..1 → throttle 0..1 through the hover
 * point (thr_mid, thr_hover). Older firmware has no thr_hover; with thr_expo 0 its curve is the straight line.
 */
export function throttleCurve(thrMid: number, thrHover: number, thrExpo: number): (x: number) => number {
  const mid = thrMid / 100, hover = thrHover / 100, expo = thrExpo / 100
  const cp1x = mid * 0.5, cp1y = hover * 0.5 * (1 + expo)
  const cp2x = (1 + mid) * 0.5, cp2y = 1 + (hover - 1) * 0.5 * (1 + expo)
  // The firmware keeps a 12-point table and interpolates between its points.
  const table = Array.from({ length: 12 }, (_, i) => {
    const x = i / 11
    return x <= mid ? bezier(x, 0, cp1x, mid, 0, cp1y, hover) : bezier(x, mid, cp2x, 1, hover, cp2y, 1)
  })
  return (x) => {
    const s = Math.min(1, Math.max(0, x)) * 11, i = Math.min(Math.floor(s), 10)
    return table[i] + (s - i) * (table[i + 1] - table[i])
  }
}

/** Default min_check: below it the throttle channel counts as zero. */
export const MIN_CHECK = 1050
/** Landing throttle sits this far (of the full range) under hover, so the quad sinks slowly instead of holding. */
export const LANDING_BELOW = 0.04

/**
 * The throttle channel value (µs) for failsafe landing: the stick position that the throttle curve turns into a
 * little less than the hover throttle. Null when the curve is unknown (older firmware with throttle expo).
 */
export function landingThrottle(hoverUs: number, curve: { thrMid: number | null; thrHover: number | null; thrExpo: number | null }): number | null {
  const thrMid = curve.thrMid ?? 50, thrExpo = curve.thrExpo ?? 0
  if (curve.thrHover === null && (thrMid !== 50 || thrExpo !== 0)) return null
  const f = curve.thrHover === null ? (x: number) => x : throttleCurve(thrMid, curve.thrHover, thrExpo)
  const want = Math.max(0.05, (hoverUs - 1000) / 1000 - LANDING_BELOW)
  let lo = 0, hi = 1
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (f(m) < want) lo = m; else hi = m }
  return Math.round((MIN_CHECK + lo * (2000 - MIN_CHECK)) / 5) * 5
}

export interface SafetyPlan { procedure: Procedure; throttle: number | null; cli: string[]; from: Record<string, string | number> }

/** Without GPS: land instead of dropping. With GPS and a rescue configured the pilot decides (it needs setup). */
export function failsafePlan(now: Failsafe, landing: number | null): SafetyPlan {
  const cli: string[] = [], from: Record<string, string | number> = {}
  if (now.procedure === 'DROP') { cli.push('set failsafe_procedure = AUTO-LAND'); from.failsafe_procedure = now.procedure }
  const procedure = now.procedure === 'DROP' ? 'AUTO-LAND' : now.procedure
  if (procedure === 'AUTO-LAND' && landing !== null && Math.abs(landing - now.throttle) >= 10) {
    cli.push(`set failsafe_throttle = ${landing}`); from.failsafe_throttle = now.throttle
  }
  return { procedure, throttle: landing, cli: cli.length ? [...cli, 'save'] : [], from }
}

export const SAG_FULL = 100

/** Battery sag compensation: off (0) on most quads; 100 keeps hover throttle the same from a full to an empty pack. */
export function sagPlan(now: number | null): string[] {
  return now !== null && now < SAG_FULL ? [`set vbat_sag_compensation = ${SAG_FULL}`, 'save'] : []
}
