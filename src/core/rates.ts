// Rates editor: the pilot moves the numbers himself, in Betaflight's own CLI units, for ACTUAL or BETAFLIGHT
// rates. Curves follow Betaflight's rc.c (applyActualRates / applyBetaflightRates) and are capped at the
// default rate_limit of 1998 °/s. Switching the type converts every axis to the closest curve of the new type.
import { actualRate, type Rates } from './styles'

export const EDIT_TYPES = ['ACTUAL', 'BETAFLIGHT'] as const
export type EditType = (typeof EDIT_TYPES)[number]
export const AXES = ['roll', 'pitch', 'yaw'] as const
export type RateAxis = (typeof AXES)[number]

/** One axis as the CLI stores it: `<axis>_rc_rate`, `<axis>_srate`, `<axis>_expo`. */
export interface RawAxis { rc: number; srate: number; expo: number }
export type RawRates = Record<RateAxis, RawAxis>

export const RATE_LIMIT = 1998
const RC_RATE_INCREMENTAL = 14.54

/** CLI ranges per type: Betaflight Configurator's limits (super rate up to 1.00, ACTUAL up to 2000 °/s). */
export const RANGES: Record<EditType, Record<keyof RawAxis, [number, number]>> = {
  ACTUAL: { rc: [1, 200], srate: [0, 200], expo: [0, 100] },
  BETAFLIGHT: { rc: [1, 255], srate: [0, 100], expo: [0, 100] },
}

/** Betaflight defaults for each type (Configurator's reset values). */
export const DEFAULTS: Record<EditType, RawRates> = {
  ACTUAL: { roll: { rc: 7, srate: 67, expo: 0 }, pitch: { rc: 7, srate: 67, expo: 0 }, yaw: { rc: 7, srate: 67, expo: 0 } },
  BETAFLIGHT: { roll: { rc: 100, srate: 70, expo: 0 }, pitch: { rc: 100, srate: 70, expo: 0 }, yaw: { rc: 100, srate: 70, expo: 0 } },
}

function betaflightRate(a: RawAxis, stick: number): number {
  const abs = Math.abs(stick)
  const expo = a.expo / 100
  const cmd = expo ? stick * abs ** 3 * expo + stick * (1 - expo) : stick
  let rcRate = a.rc / 100
  if (rcRate > 2) rcRate += RC_RATE_INCREMENTAL * (rcRate - 2)
  let rate = 200 * rcRate * cmd
  if (a.srate) rate *= 1 / Math.min(1, Math.max(0.01, 1 - abs * (a.srate / 100)))
  return rate
}

/** °/s for a stick deflection 0..1. */
export function rateAt(type: EditType, a: RawAxis, stick: number): number {
  const v = type === 'ACTUAL' ? actualRate({ center: a.rc * 10, max: a.srate * 10, expo: a.expo / 100 }, stick) : betaflightRate(a, stick)
  return Math.min(RATE_LIMIT, v)
}

export const maxRate = (type: EditType, a: RawAxis) => Math.round(rateAt(type, a, 1))

const SAMPLES = Array.from({ length: 21 }, (_, i) => i / 20)
// The full-stick rate is what a pilot feels most: it weighs as much as the rest of the curve together.
const error = (type: EditType, a: RawAxis, want: number[]) => SAMPLES.reduce((s, x, i) => s + (i === SAMPLES.length - 1 ? 20 : 1) * (rateAt(type, a, x) - want[i]) ** 2, 0)
const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, Math.round(v)))

/** The axis of type `to` whose curve is closest to `a` of type `from`. */
export function convertAxis(from: EditType, a: RawAxis, to: EditType): RawAxis {
  if (from === to) return { ...a }
  const want = SAMPLES.map((x) => rateAt(from, a, x))
  const r = RANGES[to]
  let best: RawAxis = DEFAULTS[to].roll, bestErr = Infinity
  const consider = (c: RawAxis) => { const e = error(to, c, want); if (e < bestErr) { bestErr = e; best = c } }
  if (to === 'ACTUAL') {
    // Centre sensitivity and full-stick rate are read off the curve; only expo is searched.
    const center = clamp((rateAt(from, a, 0.01) / 0.01) / 10, r.rc), max = clamp(want[want.length - 1] / 10, r.srate)
    for (let expo = 0; expo <= 100; expo++) consider({ rc: center, srate: max, expo })
  } else {
    // Super rate follows from rc rate and the full-stick rate, so the search is over rc rate and expo.
    for (let rc = r.rc[0]; rc <= r.rc[1]; rc++) {
      for (let expo = 0; expo <= 100; expo += 5) {
        const full = 200 * (rc / 100 > 2 ? rc / 100 + RC_RATE_INCREMENTAL * (rc / 100 - 2) : rc / 100)
        consider({ rc, srate: clamp(100 * (1 - full / Math.max(1, want[want.length - 1])), r.srate), expo })
      }
    }
    const coarse = best
    for (let expo = Math.max(0, coarse.expo - 5); expo <= Math.min(100, coarse.expo + 5); expo++) {
      for (let srate = Math.max(0, coarse.srate - 3); srate <= Math.min(100, coarse.srate + 3); srate++) consider({ ...coarse, srate, expo })
    }
  }
  return best
}

export const convert = (from: EditType, rates: RawRates, to: EditType): RawRates =>
  ({ roll: convertAxis(from, rates.roll, to), pitch: convertAxis(from, rates.pitch, to), yaw: convertAxis(from, rates.yaw, to) })

/** Raw CLI numbers from rates read over MSP or from the log (styles.ts keeps them ×10 / ÷100). */
export const rawOf = (r: Rates): RawRates => Object.fromEntries(AXES.map((a) => [a, {
  rc: Math.round(r[a].center / 10), srate: Math.round(r[a].max / 10), expo: Math.round(r[a].expo * 100),
}])) as RawRates

export const isEditType = (t: string): t is EditType => (EDIT_TYPES as readonly string[]).includes(t)

/** `set` lines from the current rates to the edited ones; only what differs. */
export function editCli(nowType: string, now: RawRates | null, type: EditType, edit: RawRates): string[] {
  const out: string[] = []
  const sameType = nowType === type
  if (!sameType) out.push(`set rates_type = ${type}`)
  for (const a of AXES) {
    for (const [k, name] of [['rc', 'rc_rate'], ['srate', 'srate'], ['expo', 'expo']] as const) {
      if (sameType && now && now[a][k] === edit[a][k]) continue
      out.push(`set ${a}_${name} = ${edit[a][k]}`)
    }
  }
  return out.length ? [...out, 'save'] : []
}
