// Throttle curve editor (Rates page): stick centre (thr_mid), hover point (thr_hover, Betaflight 2025.12+),
// throttle expo (thr_expo) and the throttle limit (throttle_limit_type / _percent), as Betaflight Configurator
// shows them. All values are CLI percent. The curve follows Betaflight rc.c: the new Bézier through
// (thr_mid, thr_hover), or on older firmware without thr_hover the old cubic around thr_mid.
import type { FlightLog } from './blackbox'
import { throttleCurve } from './safety'

export const LIMIT_TYPES = ['OFF', 'SCALE', 'CLIP'] as const
export type LimitType = (typeof LIMIT_TYPES)[number]

export interface ThrottleSettings {
  mid: number
  expo: number
  /** Null on firmware without thr_hover (MSP API before 1.47, logs without the header). */
  hover: number | null
  limitType: LimitType
  limitPct: number
}

/** Ranges the editor offers (CLI percent); Betaflight allows a little more, these stay flyable. */
export const THR_RANGES = { mid: [10, 90], hover: [10, 80], expo: [0, 100], limitPct: [25, 100] } as const

export const THR_DEFAULTS: ThrottleSettings = { mid: 50, expo: 0, hover: 50, limitType: 'OFF', limitPct: 100 }

/** MSP_RC_TUNING (111): thrMid8 at byte 6, thrExpo8 at 7, throttle limit at 14–15 (1.41+), thrHover8 at 23 (1.47+). */
export function parseThrottle(p: Uint8Array): ThrottleSettings | null {
  if (p.length < 8) return null
  return {
    mid: p[6],
    expo: p[7],
    hover: p.length > 23 ? p[23] : null,
    limitType: p.length > 15 ? LIMIT_TYPES[p[14]] ?? 'OFF' : 'OFF',
    limitPct: p.length > 15 ? p[15] : 100,
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Throttle settings recorded in the log header; null when the header has no throttle mid. */
export function throttleFromLog(log: FlightLog): ThrottleSettings | null {
  const c = log.sysConfig
  const mid = num(c.thrMid ?? c.thr_mid)
  if (mid === null) return null
  const type = num(c.throttle_limit_type)
  return {
    mid,
    expo: num(c.thrExpo ?? c.thr_expo) ?? 0,
    hover: num(c.thr_hover),
    limitType: type === null ? 'OFF' : LIMIT_TYPES[type] ?? 'OFF',
    limitPct: num(c.throttle_limit_percent) ?? 100,
  }
}

/** Betaflight before 2025.12 (rc.c): y = mid + t·(1 − e + e·t²/r²), t = x − mid, r = the half the stick is in. */
function oldCurve(mid: number, expo: number): (x: number) => number {
  const m = mid / 100, e = expo / 100
  return (x) => {
    const t = Math.min(1, Math.max(0, x)) - m
    const r = t > 0 ? 1 - m : t < 0 ? m : 1
    return m + t * (1 - e + (e * t * t) / (r * r))
  }
}

/** Throttle output 0..1 for a stick position 0..1, with the throttle limit applied. */
export function throttleAt(s: ThrottleSettings, stick: number): number {
  const base = s.hover === null ? oldCurve(s.mid, s.expo)(stick) : throttleCurve(s.mid, s.hover, s.expo)(stick)
  const lim = s.limitPct / 100
  const y = s.limitType === 'SCALE' ? base * lim : s.limitType === 'CLIP' ? Math.min(base, lim) : base
  return Math.min(1, Math.max(0, y))
}

/** `set` lines from the current throttle settings to the edited ones; only what differs. */
export function throttleCli(now: ThrottleSettings | null, edit: ThrottleSettings): string[] {
  const out: string[] = []
  const add = (name: string, have: number | string | null | undefined, want: number | string | null) => {
    if (want === null || have === want) return
    out.push(`set ${name} = ${want}`)
  }
  add('thr_mid', now?.mid, edit.mid)
  // Firmware without thr_hover would reject it: only written when the drone (or log) has it.
  if (now?.hover !== null) add('thr_hover', now?.hover, edit.hover)
  add('thr_expo', now?.expo, edit.expo)
  add('throttle_limit_type', now?.limitType, edit.limitType)
  // The percent means nothing with the limit off: left as it is.
  if (edit.limitType !== 'OFF') add('throttle_limit_percent', now?.limitPct, edit.limitPct)
  return out.length ? [...out, 'save'] : []
}
