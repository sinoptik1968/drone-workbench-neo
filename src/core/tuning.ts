// Finer PID settings measured from a flight: bounce-back after flips and rolls (I-term relax), the nose
// dipping when the throttle is punched (anti-gravity) and wobble that only appears at high throttle (TPA).
// Each check needs enough events in the log; with too few it stays silent.
import { isDamaged, type FlightLog } from './blackbox'

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0 }

/** Gyro minus setpoint smoothed over ~5 ms, minus the same over ~25 ms: the 20–90 Hz part where PID loops ring. */
function band(log: FlightLog, axis: number): Float32Array | null {
  const g = log.columns[`gyroADC[${axis}]`], fs = log.sampleRateHz, n = log.frames
  if (!g || !(fs > 0)) return null
  const ma = (w: number) => {
    const out = new Float32Array(n)
    let s = 0
    for (let i = 0; i < n; i++) { s += g[i]; if (i >= w) s -= g[i - w]; out[i] = s / Math.min(i + 1, w) }
    return out
  }
  const short = ma(Math.max(1, Math.round(0.005 * fs))), long = ma(Math.max(2, Math.round(0.025 * fs)))
  // The short average lags by half its window; compare samples of equal delay.
  const shift = Math.round((0.025 - 0.005) * fs / 2)
  const out = new Float32Array(n)
  for (let i = shift; i < n; i++) out[i - shift] = short[i - shift] - long[i]
  return out
}

export interface BounceStat {
  /** Fast moves that ended with the sticks back at centre. */
  events: number
  /** Median rotation the wrong way after the stop, °/s. */
  bounceDps: number
  /** Median peak rate of those moves, °/s. */
  rateDps: number
}

/** A flip or roll: the setpoint above FLIP_DPS that comes back under STOP_DPS. */
export const FLIP_DPS = 400
const STOP_DPS = 30
const BOUNCE_S = 0.25

/** Bounce-back on roll and pitch: after a fast move stops, how far the quad turns back the other way. */
export function bounceBack(log: FlightLog): BounceStat | null {
  const fs = log.sampleRateHz, n = log.frames
  if (!(fs > 0)) return null
  const bounces: number[] = [], rates: number[] = []
  for (const axis of [0, 1]) {
    const sp = log.columns[`setpoint[${axis}]`], g = log.columns[`gyroADC[${axis}]`]
    if (!sp || !g) continue
    let i = 0
    while (i < n) {
      if (Math.abs(sp[i]) < FLIP_DPS) { i++; continue }
      const sign = Math.sign(sp[i])
      let peak = 0, j = i
      while (j < n && Math.abs(sp[j]) >= STOP_DPS && Math.sign(sp[j]) === sign) { peak = Math.max(peak, Math.abs(sp[j])); j++ }
      const end = Math.min(n, j + Math.round(BOUNCE_S * fs))
      // Sticks must stay centred after the stop, or the «bounce» is the pilot's next move.
      let calm = j < n
      for (let k = j; k < end && calm; k++) if (Math.abs(sp[k]) > STOP_DPS * 2) calm = false
      if (calm && end - j > fs * 0.1) {
        let back = 0
        for (let k = j; k < end; k++) back = Math.max(back, -sign * g[k])
        bounces.push(back); rates.push(peak)
      }
      i = end
    }
  }
  return bounces.length ? { events: bounces.length, bounceDps: median(bounces), rateDps: median(rates) } : null
}

export interface PunchStat {
  events: number
  /** Roll/pitch tracking error in the 0.3 s after a punch, °/s RMS (median over punches). */
  errorDps: number
  /** The same error in steady flight, °/s RMS. */
  calmDps: number
}

/** A punch: throttle up by at least this many percent within PUNCH_S. */
const PUNCH_PCT = 30
const PUNCH_S = 0.15
const AFTER_PUNCH_S = 0.3

/** How well roll and pitch hold when the throttle is punched, against calm flight. */
export function punchHold(log: FlightLog): PunchStat | null {
  const c = log.columns, fs = log.sampleRateHz, n = log.frames
  const thr = c['rcCommand[3]'], s0 = c['setpoint[0]'], s1 = c['setpoint[1]'], g0 = c['gyroADC[0]'], g1 = c['gyroADC[1]']
  if (!thr || !s0 || !s1 || !g0 || !g1 || !(fs > 0) || n < fs * 3) return null
  const err = (a: number, b: number) => {
    let s = 0
    for (let i = a; i < b; i++) s += (s0[i] - g0[i]) ** 2 + (s1[i] - g1[i]) ** 2
    return Math.sqrt(s / Math.max(1, b - a) / 2)
  }
  const look = Math.round(PUNCH_S * fs), after = Math.round(AFTER_PUNCH_S * fs)
  const punches: number[] = []
  for (let i = look; i + after < n; i++) {
    if ((thr[i] - thr[i - look]) / 10 < PUNCH_PCT) continue
    const from = i - look
    // With the sticks moving, the error is the pilot's turn, not the punch.
    let centred = true
    for (let k = from; k < from + look + after && centred; k++) centred = Math.abs(s0[k]) < 100 && Math.abs(s1[k]) < 100
    if (!centred) continue
    punches.push(err(from, from + look + after))
    i += look + after
  }
  // Calm: third-second pieces with the sticks near centre and the throttle steady and in the air.
  const calm: number[] = []
  for (let i = 0; i + after < n; i += after) {
    let ok = (thr[i] - 1000) / 10 > 15
    for (let k = i; k < i + after && ok; k += 4) ok = Math.abs(s0[k]) < 100 && Math.abs(s1[k]) < 100 && Math.abs(thr[k] - thr[i]) < 50
    if (ok) calm.push(err(i, i + after))
  }
  if (!punches.length || calm.length < 6) return null
  return { events: punches.length, errorDps: median(punches), calmDps: median(calm) }
}

export interface HighThrottleStat {
  /** Seconds flown above HIGH_PCT throttle. */
  highS: number
  /** 20–90 Hz roll/pitch wobble at high throttle and at cruise, °/s RMS. */
  highDps: number
  cruiseDps: number
}

export const HIGH_PCT = 70
const CRUISE = [25, 55]

/** Wobble at high throttle against cruise: where TPA should take some P and D away. */
export function highThrottleWobble(log: FlightLog): HighThrottleStat | null {
  const thr = log.columns['rcCommand[3]'], fs = log.sampleRateHz, n = log.frames
  const b0 = band(log, 0), b1 = band(log, 1)
  if (!thr || !b0 || !b1) return null
  let hs = 0, hn = 0, cs = 0, cn = 0
  for (let i = 0; i < n; i++) {
    const t = (thr[i] - 1000) / 10, e = b0[i] ** 2 + b1[i] ** 2
    if (t >= HIGH_PCT) { hs += e; hn++ } else if (t >= CRUISE[0] && t <= CRUISE[1]) { cs += e; cn++ }
  }
  if (!hn || !cn) return null
  return { highS: hn / fs, highDps: Math.sqrt(hs / hn / 2), cruiseDps: Math.sqrt(cs / cn / 2) }
}

export type TuneCheck = 'relax' | 'antiGravity' | 'tpa'
export interface TuneStep {
  check: TuneCheck
  /** Too few events to judge, fine, or worth a change. */
  verdict: 'need-data' | 'ok' | 'suggest' | 'note'
  /** Numbers for the text. */
  p: Record<string, number | string>
  cli?: string[]
  from?: Record<string, number | string>
}

/** At least this many events before a verdict: one flip or punch can be a gust. */
export const MIN_EVENTS = 3
/** Bounce-back beyond this share of the move's rate is visible on video (a «wobble» at the end of a flip). */
export const BOUNCE_SHARE = 0.08
/** After a punch roll/pitch should stay within this many °/s RMS and this multiple of calm flight. */
export const PUNCH_ERROR_DPS = 20
export const PUNCH_RATIO = 3
/** High-throttle wobble: this much (°/s RMS, 20–90 Hz) and this multiple of cruise, over at least HIGH_MIN_S. */
export const HIGH_WOBBLE_DPS = 8
export const HIGH_RATIO = 2
export const HIGH_MIN_S = 2
/** Lowest relax cutoff this app suggests by default: below it a freestyle quad feels loose on long arcs. */
const RELAX_CUTOFF_MIN = 10
/** Anti-gravity above this rarely helps: then I or P is too low. Betaflight 4.3+ default is 80. */
const AG_MAX = 150

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const RELAX_WORDS = ['OFF', 'RP', 'RPY', 'RP_INC', 'RPY_INC']

/** I-term relax, anti-gravity and TPA, one verdict each. Betaflight 4.3+ only (older firmware scales them differently). */
export function tuneSteps(log: FlightLog, relaxMin = RELAX_CUTOFF_MIN): TuneStep[] {
  if (isDamaged(log)) return []
  const c = log.sysConfig
  const fw = /Betaflight (\d+)\.(\d+)/.exec(String(c['Firmware revision'] ?? ''))
  if (!fw || (Number(fw[1]) === 4 && Number(fw[2]) < 3) || Number(fw[1]) < 4) return []
  const out: TuneStep[] = []

  const relax = num(c.iterm_relax), cutoff = num(c.iterm_relax_cutoff)
  const b = bounceBack(log)
  if (!b || b.events < MIN_EVENTS) out.push({ check: 'relax', verdict: 'need-data', p: { n: b?.events ?? 0 } })
  else {
    const p = { n: b.events, bounce: Math.round(b.bounceDps), rate: Math.round(b.rateDps), pct: Math.round((b.bounceDps / b.rateDps) * 100) }
    if (b.bounceDps / b.rateDps < BOUNCE_SHARE) out.push({ check: 'relax', verdict: 'ok', p })
    else if (relax === 0) out.push({ check: 'relax', verdict: 'suggest', p: { ...p, what: 'on' }, cli: ['set iterm_relax = RP', 'save'], from: { iterm_relax: 'OFF' } })
    else if (cutoff !== null && cutoff > relaxMin) {
      const to = Math.max(relaxMin, cutoff - 5)
      out.push({ check: 'relax', verdict: 'suggest', p: { ...p, what: 'cutoff', from: cutoff, to }, cli: [`set iterm_relax_cutoff = ${to}`, 'save'], from: { iterm_relax_cutoff: cutoff } })
    } else out.push({ check: 'relax', verdict: 'note', p: { ...p, mode: relax !== null ? RELAX_WORDS[relax] ?? relax : '—', cutoff: cutoff ?? '—' } })
  }

  // Betaflight 4.3 still had the old anti-gravity scale (2000–15000, default 3500); 0–250 since 4.4.
  const oldAgScale = Number(fw[1]) === 4 && Number(fw[2]) < 4
  const ag = num(c.anti_gravity_gain)
  const h = oldAgScale ? null : punchHold(log)
  if (oldAgScale) { /* no anti-gravity verdict on the old scale */ }
  else if (!h || h.events < MIN_EVENTS) out.push({ check: 'antiGravity', verdict: 'need-data', p: { n: h?.events ?? 0 } })
  else {
    const p = { n: h.events, err: Math.round(h.errorDps), calm: Math.round(h.calmDps), x: Math.round((h.errorDps / Math.max(h.calmDps, 0.1)) * 10) / 10, gain: ag ?? '—' }
    if (h.errorDps < PUNCH_ERROR_DPS || h.errorDps < PUNCH_RATIO * h.calmDps) out.push({ check: 'antiGravity', verdict: 'ok', p })
    else if (ag !== null && ag < AG_MAX) {
      const to = Math.min(AG_MAX, Math.round((ag * 1.25) / 5) * 5)
      out.push({ check: 'antiGravity', verdict: 'suggest', p: { ...p, to }, cli: [`set anti_gravity_gain = ${to}`, 'save'], from: { anti_gravity_gain: ag } })
    } else out.push({ check: 'antiGravity', verdict: 'note', p })
  }

  const rate = num(c.tpa_rate), bp = num(c.tpa_breakpoint)
  const w = highThrottleWobble(log)
  if (!w || w.highS < HIGH_MIN_S) out.push({ check: 'tpa', verdict: 'need-data', p: { s: w ? Math.round(w.highS * 10) / 10 : 0, pct: HIGH_PCT } })
  else {
    const p = { s: Math.round(w.highS * 10) / 10, pct: HIGH_PCT, high: Math.round(w.highDps * 10) / 10, cruise: Math.round(w.cruiseDps * 10) / 10, rate: rate ?? '—', bp: bp ?? '—' }
    if (w.highDps < HIGH_WOBBLE_DPS || w.highDps < HIGH_RATIO * w.cruiseDps) out.push({ check: 'tpa', verdict: 'ok', p })
    else if (rate !== null && rate < 80) out.push({ check: 'tpa', verdict: 'suggest', p: { ...p, what: 'rate', to: rate + 10 }, cli: [`set tpa_rate = ${rate + 10}`, 'save'], from: { tpa_rate: rate } })
    else if (bp !== null && bp > 1250) out.push({ check: 'tpa', verdict: 'suggest', p: { ...p, what: 'bp', to: bp - 100 }, cli: [`set tpa_breakpoint = ${bp - 100}`, 'save'], from: { tpa_breakpoint: bp } })
    else out.push({ check: 'tpa', verdict: 'note', p })
  }
  return out
}
