// Landing: Air Mode, EZ Landing and disarm on landing (Betaflight 4.5+ / 2025.12+), checked against the log.
//
// Betaflight source (2026.6.2):
// - Disarm on landing (flight/pid.c disarmOnImpact): after the throttle was raised past
//   `airmode_start_throttle_percent`, with all sticks within 5% of centre and the throttle under 5% (or in
//   ALTHOLD / GPS rescue, then ×1.5 more sensitive below `ap_landing_altitude_m`), the quad disarms when the
//   jerk — how fast the accelerometer reading changes, in g per second — exceeds `landing_disarm_threshold` × 10.
//   0 = off. The code comment suggests about 10, high enough that a throttle chop in the air does not disarm.
// - Jerk (sensors/acceleration.c): the difference of two filtered accelerometer readings times the
//   accelerometer rate, divided by acc_1G. The log's accSmooth is that filtered reading.
// - EZ Landing (flight/mixer.c): with Air Mode on, near-centred sticks and low throttle, it caps how far the
//   mixer may raise motors to keep the quad level: `ez_landing_limit` % (default 15), growing back to full as the
//   sticks move (full at 2 × `ez_landing_threshold` % deflection, default 25 → 50%) or with GPS speed
//   (`ez_landing_speed`, 0.2 m/s units). Without Air Mode it does nothing.
// - Air Mode: `feature AIRMODE` (bit 22) or the AIR MODE switch (box id 28).
import type { FlightLog } from './blackbox'

export const FEATURE_AIRMODE = 1 << 22

/** Block length for the analysis: 10 ms. */
const BLOCK_S = 0.01
/** Quad lying still: accelerometer within this of 1 g… */
const REST_G = 0.12
/** …no rotation above this (°/s)… */
const REST_DPS = 35
/** …and motors near idle (share of the motor range). */
const REST_MOTOR = 0.14
/** Still for this long (s) counts as being on the ground; less is enough when the log ends (disarm). */
const REST_MIN_S = 0.4
const REST_END_S = 0.12
/** Flying: the load differs from 1 g by this much… */
const FLY_G = 0.3
/** …for at least this many blocks in a row (50 ms). */
const FLY_BLOCKS = 5
/** …or the barometer moved this much (cm) since the quad last lay still. */
const FLY_BARO_CM = 150
/** The touchdown is looked for this long (s) before the quad comes to rest. */
const TOUCH_WINDOW_S = 1.5
/** A hop counts when its contact is at least this share of the first one's strength. */
const CONTACT_SHARE = 0.35
/** Separate ground contacts are at least this far apart (s). */
const CONTACT_GAP_S = 0.1
/** Margin over the strongest in-air jerk when advising a disarm threshold. */
export const AIR_MARGIN = 1.5
/** Less in-air low-throttle time than this (s) is too little to advise a threshold. */
export const AIR_MIN_S = 1

export interface Touchdown {
  /** Seconds from the start of the log. */
  t: number
  /** Strongest jerk of the touchdown, g/s. */
  jerk: number
  /** Strongest jerk while the sticks were where disarm on landing works (null: never at the touchdown). */
  lowJerk: number | null
  /** Throttle (rcCommand, % of 1000–2000) at the first contact. */
  throttle: number
  /** Extra ground contacts after the first one: the quad hopped. */
  bounces: number
  /** Highest motor output after the first contact, % of the motor range (null without motor data). */
  motorPeak: number | null
}

export interface LandingAnalysis {
  verdict: 'ok' | 'no-acc' | 'no-sticks'
  touchdowns: Touchdown[]
  /** Strongest jerk in the air with the sticks where disarm on landing works, g/s (null: no such moment). */
  airJerk: number | null
  /** Seconds of that kind of flying in the log. */
  airSeconds: number
  /** Typical strongest jerk lying armed on the ground (motor idle shake), g/s. */
  groundJerk: number | null
  /** The quad left the ground at least once (props on, real flight — not a bench run). */
  flew: boolean
  /** The recording stopped in the air (memory full, or a crash): the landing is not in this log. */
  endsInAir: boolean
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function analyzeLanding(log: FlightLog): LandingAnalysis {
  const c = log.columns, n = log.frames, fs = log.sampleRateHz
  const empty = (verdict: LandingAnalysis['verdict']): LandingAnalysis => ({ verdict, touchdowns: [], airJerk: null, airSeconds: 0, groundJerk: null, flew: false, endsInAir: false })
  const acc = [0, 1, 2].map((a) => c[`accSmooth[${a}]`])
  if (!acc[0] || !acc[1] || !acc[2] || !c.time || !(fs > 0) || n < fs) return empty('no-acc')
  const rc = [0, 1, 2, 3].map((a) => c[`rcCommand[${a}]`])
  if (rc.some((x) => !x)) return empty('no-sticks')
  const gyro = [0, 1, 2].map((a) => c[`gyroADC[${a}]`])
  const motors = [0, 1, 2, 3].map((m) => c[`motor[${m}]`]).filter(Boolean)
  const s = log.sysConfig
  const g1 = num(s.acc_1G) ?? 2048
  const out = Array.isArray(s.motorOutput) ? (s.motorOutput as unknown[]).map(num) : []
  const mLow = out[0] ?? 0, mHigh = out[1] ?? 2047
  const raiseAt = 1000 + 10 * (num(s.airmode_activate_throttle) ?? 25)
  const t = c.time

  // Jerk over about 1 ms, as the accelerometer updates on most boards.
  const w = Math.max(1, Math.round(fs / 1000))
  const B = Math.max(1, Math.round(fs * BLOCK_S)), nb = Math.floor(n / B)
  const bJerk = new Float32Array(nb), bAcc = new Float32Array(nb), bGyro = new Float32Array(nb), bMotor = new Float32Array(nb), bThr = new Float32Array(nb)
  const bLow = new Uint8Array(nb), bRaised = new Uint8Array(nb)
  let raised = false
  for (let b = 0; b < nb; b++) {
    let jm = 0, as = 0, gm = 0, mm = 0
    for (let i = b * B; i < (b + 1) * B; i++) {
      if (i >= w) {
        const dt = (t[i] - t[i - w]) / 1e6
        if (dt > 0) jm = Math.max(jm, Math.hypot(acc[0][i] - acc[0][i - w], acc[1][i] - acc[1][i - w], acc[2][i] - acc[2][i - w]) / dt / g1)
      }
      as += Math.hypot(acc[0][i], acc[1][i], acc[2][i]) / g1
      if (gyro[0]) gm = Math.max(gm, Math.hypot(gyro[0][i], gyro[1]?.[i] ?? 0, gyro[2]?.[i] ?? 0))
      for (const m of motors) mm = Math.max(mm, m[i])
    }
    const i0 = b * B
    if (rc[3][i0] >= raiseAt) raised = true
    bJerk[b] = jm; bAcc[b] = as / B; bGyro[b] = gm
    bMotor[b] = motors.length ? (mm - mLow) / (mHigh - mLow) : 0
    bThr[b] = (rc[3][i0] - 1000) / 1000
    bLow[b] = bThr[b] < 0.05 && Math.abs(rc[0][i0]) < 25 && Math.abs(rc[1][i0]) < 25 && Math.abs(rc[2][i0]) < 25 ? 1 : 0
    bRaised[b] = raised ? 1 : 0
  }

  // On the ground: still, level-ish load of 1 g, throttle down and motors near idle, over ±0.15 s.
  const h = Math.round(0.15 / BLOCK_S)
  const rest = new Uint8Array(nb)
  for (let b = 0; b < nb; b++) {
    let a = 0, k = 0, g = 0, m = 0, thr = 0
    for (let j = Math.max(0, b - h); j <= Math.min(nb - 1, b + h); j++) { a += bAcc[j]; k++; g = Math.max(g, bGyro[j]); m = Math.max(m, bMotor[j]); thr = Math.max(thr, bThr[j]) }
    rest[b] = Math.abs(a / k - 1) < REST_G && g < REST_DPS && thr < 0.1 && (!motors.length || m < REST_MOTOR) ? 1 : 0
  }

  // Flying: the load leaves 1 g for a while (climb, fall, turns). A quad on the bench, props off, never does.
  const air = new Uint8Array(nb)
  for (let b = 0, run = 0; b < nb; b++) {
    run = Math.abs(bAcc[b] - 1) > FLY_G ? run + 1 : 0
    if (run >= FLY_BLOCKS) for (let j = b - run + 1; j <= b; j++) air[j] = 1
  }
  // Steady hover keeps 1 g: there the barometer shows the climb (props off on the bench, it stays put).
  // The barometer is noisy (prop wash): its half-second average.
  const baro = c.baroAlt
  const bBaro = new Float32Array(nb)
  if (baro) {
    const pre = new Float64Array(nb + 1)
    for (let b = 0; b < nb; b++) pre[b + 1] = pre[b] + baro[b * B]
    const half = Math.round(0.25 / BLOCK_S)
    for (let b = 0; b < nb; b++) { const lo = Math.max(0, b - half), hi = Math.min(nb, b + half + 1); bBaro[b] = (pre[hi] - pre[lo]) / (hi - lo) }
  }
  let flew = false
  const flewBefore = new Uint8Array(nb) // flew since the quad last lay still
  for (let b = 0, f = false, lo = Infinity, hi = -Infinity; b < nb; b++) {
    if (baro) { lo = Math.min(lo, bBaro[b]); hi = Math.max(hi, bBaro[b]) }
    if (air[b] || hi - lo > FLY_BARO_CM) { f = true; flew = true }
    flewBefore[b] = f ? 1 : 0
    if (rest[b] && b + 1 < nb && !rest[b + 1]) { f = false; lo = Infinity; hi = -Infinity }
  }

  const touchdowns: Touchdown[] = []
  const busy = new Uint8Array(nb) // touchdown and ground time, left out of the in-air numbers
  const restJerk: number[] = []
  for (let b = 0; b < nb;) {
    if (!rest[b]) { b++; continue }
    let e = b
    while (e < nb && rest[e]) e++
    const len = (e - b) * BLOCK_S
    for (let j = b; j < e; j++) { busy[j] = 1; if (bRaised[j]) restJerk.push(bJerk[j]) }
    // A landing: the quad had flown (throttle raised) and now lies still long enough, or the log ends (disarm).
    if (bRaised[b] && flewBefore[b] && (len >= REST_MIN_S || (e >= nb - 1 && len >= REST_END_S))) {
      const from = Math.max(0, b - Math.round(TOUCH_WINDOW_S / BLOCK_S)), to = Math.min(nb, b + h)
      let peak = 0
      for (let j = from; j < to; j++) peak = Math.max(peak, bJerk[j])
      // Ground noise right after: contacts must stand out of it.
      let noise = 0
      for (let j = b; j < e; j++) noise = Math.max(noise, bJerk[j])
      const floor = Math.max(peak * CONTACT_SHARE, noise * 1.5)
      const gap = Math.round(CONTACT_GAP_S / BLOCK_S)
      const contacts: number[] = []
      for (let j = from; j < to; j++) {
        if (bJerk[j] < floor) continue
        if (contacts.length && j - contacts[contacts.length - 1] < gap) {
          if (bJerk[j] > bJerk[contacts[contacts.length - 1]]) contacts[contacts.length - 1] = j
          continue
        }
        contacts.push(j)
      }
      if (contacts.length && peak > noise * 1.5) {
        const first = contacts[0]
        let lowJerk: number | null = null, motorPeak = 0
        for (let j = first; j < to; j++) {
          if (bLow[j]) lowJerk = Math.max(lowJerk ?? 0, bJerk[j])
          motorPeak = Math.max(motorPeak, bMotor[j])
        }
        touchdowns.push({
          t: Math.round(t[first * B] / 1e5) / 10,
          jerk: Math.round(peak),
          lowJerk: lowJerk === null ? null : Math.round(lowJerk),
          throttle: Math.round(Math.max(0, bThr[first]) * 100),
          bounces: contacts.length - 1,
          motorPeak: motors.length ? Math.round(motorPeak * 100) : null,
        })
        for (let j = Math.max(0, first - Math.round(0.3 / BLOCK_S)); j < b; j++) busy[j] = 1
      }
    }
    b = e
  }

  let airJerk: number | null = null, airBlocks = 0
  for (let b = 0; b < nb; b++) {
    if (!bLow[b] || !bRaised[b] || busy[b] || !flewBefore[b]) continue
    airBlocks++
    airJerk = Math.max(airJerk ?? 0, bJerk[b])
  }
  restJerk.sort((a, z) => a - z)
  return {
    verdict: 'ok',
    touchdowns,
    airJerk: airJerk === null ? null : Math.round(airJerk),
    airSeconds: Math.round(airBlocks * BLOCK_S * 10) / 10,
    groundJerk: restJerk.length ? Math.round(restJerk[Math.floor(restJerk.length * 0.95)]) : null,
    flew,
    endsInAir: flew && !rest[nb - 1],
  }
}

export interface DisarmAdvice {
  /** Advised `landing_disarm_threshold` (null: no in-air low-throttle moment in the log). */
  value: number | null
  /** Enough in-air low-throttle time to trust it; otherwise it is only the least safe value. */
  confident: boolean
  /** Touchdowns with the sticks where it works that this value would disarm, out of those. */
  wouldDisarm: number
  lowTouchdowns: number
}

/** A threshold safely above every in-air throttle chop in the log; how many landings it would catch. */
export function disarmAdvice(a: LandingAnalysis): DisarmAdvice {
  const value = a.airJerk !== null ? Math.min(250, Math.max(5, Math.ceil((a.airJerk * AIR_MARGIN) / 10))) : null
  const low = a.touchdowns.filter((x) => x.lowJerk !== null)
  return { value, confident: value !== null && a.airSeconds >= AIR_MIN_S, wouldDisarm: value === null ? 0 : low.filter((x) => x.lowJerk! > value * 10).length, lowTouchdowns: low.length }
}

/** Landing settings recorded in the log header (null where this firmware has none). */
export function landingSettings(log: FlightLog) {
  const c = log.sysConfig
  const features = num(c.features)
  return {
    airmodeFeature: features === null ? null : (features & FEATURE_AIRMODE) !== 0,
    ezThreshold: num(c.ez_landing_threshold),
    ezLimit: num(c.ez_landing_limit),
    ezSpeed: num(c.ez_landing_speed),
    disarm: num(c.landing_disarm_threshold),
  }
}
