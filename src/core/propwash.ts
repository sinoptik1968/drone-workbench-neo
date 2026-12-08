// Propwash: the shake after the throttle is cut, when the quad drops into its own turbulent air. Found as
// a throttle drop followed by fast gyro wobble (above ~15 Hz, where stick moves do not reach) on roll and
// pitch, compared with the same wobble in the calm parts of this flight.
import { isDamaged, type FlightLog } from './blackbox'
import { cellsFromVoltage } from './passport'

export type PropwashLevel = 'strong' | 'noticeable' | 'mild'

export interface PropwashEvent {
  timeS: number
  /** Throttle before and after the drop, percent. */
  fromPct: number
  toPct: number
  /** Gyro wobble in the half second after the drop, °/s RMS. */
  wobbleDps: number
  /** wobbleDps relative to the calm flight. */
  ratio: number
  level: PropwashLevel
}

export interface PropwashReport {
  events: PropwashEvent[]
  /** Typical wobble in calm flight (median of half-second pieces with throttle up), °/s. */
  calmDps: number
  /** Mean wobble after throttle drops, °/s: the one number to compare flights by. */
  afterDropDps: number
}

const DROP_PCT = 10
const LOOK_BACK_S = 0.4
const AFTER_S = 0.5
const STRONG = 2
const NOTICEABLE = 1.5

export function findPropwash(log: FlightLog): PropwashReport | null {
  if (isDamaged(log)) return null
  const c = log.columns, n = log.frames, fs = log.sampleRateHz
  const thrRaw = c['rcCommand[3]'], g0 = c['gyroADC[0]'], g1 = c['gyroADC[1]']
  if (!thrRaw || !g0 || !g1 || !(fs > 0) || n < fs * 3) return null
  const thr = (i: number) => (thrRaw[i] - 1000) / 10

  // Wobble: gyro minus its 30 ms moving average keeps the fast part only.
  const win = Math.max(2, Math.round(0.03 * fs))
  const fast = [g0, g1].map((g) => {
    const out = new Float32Array(n)
    let sum = 0
    for (let i = 0; i < n; i++) { sum += g[i]; if (i >= win) sum -= g[i - win]; out[i] = g[i] - sum / Math.min(i + 1, win) }
    return out
  })
  const rms = (a: number, b: number) => {
    a = Math.max(0, Math.round(a)); b = Math.min(n, Math.round(b))
    let s = 0
    for (let i = a; i < b; i++) s += fast[0][i] ** 2 + fast[1][i] ** 2
    return Math.sqrt(s / Math.max(1, b - a) / 2)
  }

  const half = Math.round(fs / 2), calm: number[] = []
  // Only pieces in the air (throttle above 15%): wobble on the ground says nothing about flight.
  for (let i = 0; i + half < n; i += half) if (thr(i) > 15) calm.push(rms(i, i + half))
  if (calm.length < 6) return null
  calm.sort((a, b) => a - b)
  const calmDps = calm[Math.floor(calm.length / 2)]

  const back = Math.round(LOOK_BACK_S * fs), after = Math.round(AFTER_S * fs), step = Math.max(1, Math.round(0.01 * fs))
  // The last seconds are landing or a crash, not propwash.
  const end = n - Math.round(2 * fs)
  const events: PropwashEvent[] = []
  for (let i = back; i < end; i += step) {
    let top = 0
    for (let j = i - back; j < i; j += 5) top = Math.max(top, thr(j))
    const now = thr(i)
    if (top - now < DROP_PCT || thr(i + Math.round(0.1 * fs)) > now + 3 || now < 2) continue
    const wobbleDps = rms(i + Math.round(0.05 * fs), i + after)
    const ratio = wobbleDps / Math.max(0.1, calmDps)
    events.push({ timeS: log.columns.time[i] / 1e6, fromPct: Math.round(top), toPct: Math.round(now), wobbleDps, ratio, level: ratio >= STRONG ? 'strong' : ratio >= NOTICEABLE ? 'noticeable' : 'mild' })
    i += Math.round(1.5 * fs)
  }
  const afterDropDps = events.length ? events.reduce((s, e) => s + e.wobbleDps, 0) / events.length : 0
  return { events, calmDps, afterDropDps }
}

export type FlyingStyle = 'cine' | 'free' | 'race'

/** One step of the fix, in order, with the log's current values where the log has them. */
export interface PropwashStep {
  id: 'technique' | 'filters' | 'dynIdle' | 'dmax' | 'd' | 'smooth' | 'latency'
  values: Record<string, number | string>
  /** Text variant when it differs from the id (pw.step.<text>.t/.b). */
  text?: string
  /** One small change the app can write (after the pilot confirms), with the values it replaces. */
  cli?: string[]
  from?: Record<string, number | string>
}

/** Dynamic idle for the first try: the low end of Betaflight's 3000–4000 rpm for 5". */
export const DYN_IDLE_START = 30

/** What the drone passport tells the advice about the build; absent when there is no passport or it is off. */
export interface Build { propInch?: number }

/**
 * Dynamic idle start (×100 rpm) for this prop size: 3000 rpm at 5", other sizes at the same blade-tip speed.
 * Checked against Chris Rosser's AOS presets (65 mm 100, 2" 80, 3" 50–60, 3.5" 45–50, 4" 40–45, 5" 30,
 * 7"–10" 20): big props do not go below 2000 rpm, whoops sit at 10000. Without a size: the 5" value.
 */
export const DYN_IDLE_RANGE: [number, number] = [20, 100]
/**
 * A 1S quad is a tiny whoop or a toothpick: 65–75 mm frames with 31–40 mm props. Read from the pack voltage the
 * FC measured at power-up (vbatref), else the first logged voltage.
 */
export function isOneCell(log: Pick<FlightLog, 'sysConfig' | 'columns'>): boolean {
  const ref = Number(log.sysConfig.vbatref) / 100
  const first = log.columns.vbatLatest?.[0]
  const v = ref > 0 ? ref : first !== undefined ? first / 100 : NaN
  return cellsFromVoltage(v) === 1
}
/** Prop size assumed for a 1S quad without a passport: 40 mm, the 75 mm whoop (Meteor75, Air75). */
export const ONE_CELL_PROP_INCH = 1.6

export function dynIdleStart(build?: Build | null, log?: Pick<FlightLog, 'sysConfig' | 'columns'> | null): number {
  const d = build?.propInch || (log && isOneCell(log) ? ONE_CELL_PROP_INCH : undefined)
  if (!d || !(d > 0)) return DYN_IDLE_START
  return Math.min(DYN_IDLE_RANGE[1], Math.max(DYN_IDLE_RANGE[0], Math.round((DYN_IDLE_START * 5) / d)))
}
/** D max this much above D: inside Betaflight's 20–40% and the app's 25% limit per write. */
const DMAX_RATIO = 1.25

/**
 * Is dynamic D (D max) doing nothing? The log's 4th PID value is D min on Betaflight 4.x (where D is the
 * maximum) and D max since 2025.12 (where D is the base).
 */
function dynamicDOff(log: FlightLog, pid: number[] | undefined): boolean {
  if (!pid || pid.length < 5) return false
  const fw = /Betaflight (\d+)\./.exec(String(log.sysConfig['Firmware revision'] ?? ''))
  const v4 = !fw || Number(fw[1]) < 2025
  return v4 ? pid[3] <= 0 || pid[3] >= pid[2] : pid[3] <= pid[2]
}

/** CLI that turns dynamic D on for one axis, keeping today's D where it acts. */
function dynamicDOn(log: FlightLog, axis: 'roll' | 'pitch', pid: number[]): { cli: string[]; from: Record<string, number> } | null {
  const fw = /Betaflight (\d+)\./.exec(String(log.sysConfig['Firmware revision'] ?? ''))
  const v4 = !fw || Number(fw[1]) < 2025
  const d = pid[2]
  if (!(d > 0)) return null
  // 4.x: D is the maximum; D min below it lets D rest lower in calm flight.
  if (v4) return { cli: [`set d_min_${axis} = ${Math.round(d / DMAX_RATIO)}`], from: { [`d_min_${axis}`]: pid[3] } }
  const max = Math.floor(d * DMAX_RATIO)
  // The write guard allows 25% from the value on the FC; a D max far below D cannot get there in one step.
  if (pid[3] > 0 && max > Math.floor(pid[3] * DMAX_RATIO)) return null
  return { cli: [`set d_max_${axis} = ${max}`], from: { [`d_max_${axis}`]: pid[3] } }
}

const num = (v: unknown) => (v === undefined || v === null || v === '' ? NaN : Number(v))

export function propwashSteps(log: FlightLog, style: FlyingStyle, build?: Build | null): PropwashStep[] {
  const c = log.sysConfig
  const roll = c.rollPID as number[] | undefined, pitch = c.pitchPID as number[] | undefined
  const gyroMul = num(c.simplified_gyro_filter_multiplier), dtermMul = num(c.simplified_dterm_filter_multiplier)
  const dynIdle = num(c.dynamic_idle_min_rpm ?? c.dyn_idle_min_rpm)
  // rollPID is [P, I, D, D max, FF] on current Betaflight: D max at or below D means it does nothing.
  const dMaxOff = dynamicDOff(log, roll)
  const steps: PropwashStep[] = [{ id: 'technique', values: {} }]
  if (style === 'cine') { const relax = num(c.iterm_relax_cutoff); steps.push({ id: 'smooth', values: { relax: Number.isFinite(relax) ? relax : '—' } }) }
  if (Number.isFinite(dynIdle) && dynIdle === 0 && log.fieldNames.some((f) => f.startsWith('eRPM['))) {
    const v = dynIdleStart(build, log)
    const size = build?.propInch || (isOneCell(log) ? ONE_CELL_PROP_INCH : undefined)
    steps.push({ id: 'dynIdle', ...(build?.propInch ? { text: 'dynIdleSize' } : size ? { text: 'dynIdleWhoop' } : {}), values: { v, rpm: v * 100, size: size ?? 5 }, cli: [`set dyn_idle_min_rpm = ${v}`, 'save'], from: { dyn_idle_min_rpm: 0 } })
  }
  if ((Number.isFinite(gyroMul) && gyroMul < 100) || (Number.isFinite(dtermMul) && dtermMul < 100)) {
    steps.push({ id: style === 'race' ? 'latency' : 'filters', values: { gyro: Number.isFinite(gyroMul) ? gyroMul : '—', dterm: Number.isFinite(dtermMul) ? dtermMul : '—' } })
  } else if (style === 'race') steps.push({ id: 'latency', values: { gyro: Number.isFinite(gyroMul) ? gyroMul : '—', dterm: Number.isFinite(dtermMul) ? dtermMul : '—' } })
  if (style !== 'race' && dMaxOff) {
    const axes = ([['roll', roll], ['pitch', pitch]] as const).flatMap(([a, pid]) => (pid && dynamicDOff(log, pid) ? [dynamicDOn(log, a, pid)] : []))
    const ok = axes.length > 0 && axes.every(Boolean)
    steps.push(ok
      ? { id: 'dmax', values: {}, cli: [...axes.flatMap((x) => x!.cli), 'save'], from: Object.assign({}, ...axes.map((x) => x!.from)) }
      : { id: 'dmax', values: {} })
  }
  const dWithMax = (pid?: number[]) => (pid ? (pid.length >= 5 && pid[3] > pid[2] ? `${pid[2]}–${pid[3]}` : String(pid[2])) : '—')
  steps.push({ id: 'd', values: { roll: dWithMax(roll), pitch: dWithMax(pitch), slider: num(c.simplified_d_gain) || '—' } })
  return steps
}
