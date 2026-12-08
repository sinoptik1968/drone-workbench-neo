// What the passport adds to the log analysis: where the motor noise should be, whether the log agrees with
// the passport (KV, poles, cells) and whether the RPM / notch filters fit this build. Every check needs only
// its own fields; with an empty passport the list is empty and the analysis is unchanged.
import type { FlightLog } from './blackbox'
import type { Passport } from './passport'
import { cellsFromVoltage } from './passport'
import { erpmToHz } from './spectrum'

/** Loaded props cut the no-load speed KV × V; a 3–7" quad at full throttle usually reaches 70–90 % of it. */
export const LOADED_LOW = 0.7
export const LOADED_HIGH = 0.9
/** Faster than KV × V means the KV or the pole count is wrong (a little margin for telemetry noise). */
export const CEILING_MARGIN = 1.05
/** A log with this much throttle (percent) shows the top speed. */
export const FULL_THROTTLE = 90

export type PassportNote =
  /** Expected motor noise lines: fundamental at hover/top speed and the blade-pass line. */
  | { kind: 'motor-lines'; severity: 'info'; topHz: number; topLoadedHz: [number, number]; measuredHz: number | null; blades: number | null }
  | { kind: 'too-fast'; severity: 'warn'; measuredHz: number; ceilingHz: number }
  | { kind: 'too-slow'; severity: 'warn'; measuredHz: number; ceilingHz: number }
  | { kind: 'kv-ok'; severity: 'ok'; ratio: number }
  | { kind: 'kv-low'; severity: 'info'; ratio: number }
  | { kind: 'poles-mismatch'; severity: 'warn'; passport: number; log: number }
  | { kind: 'cells-mismatch'; severity: 'info'; passport: number; log: number }
  | { kind: 'harmonics-low'; severity: 'suggest'; blades: number; harmonics: number; cli: string[] }
  | { kind: 'notch-range'; severity: 'suggest'; maxHz: number; needHz: number; cli: string[] }
  /** Quiet hint: which fields would unlock more checks. Never a demand. */
  | { kind: 'more'; severity: 'info'; fields: ('motorKv' | 'cells' | 'propBlades' | 'motorPoles')[] }

const num = (v: unknown) => (v === undefined || v === null || v === '' ? NaN : Number(v))

/** 99th percentile of the motors' mean mechanical speed, Hz, and the share of frames near full throttle. */
function measuredMotors(log: FlightLog): { topHz: number; fullThrottle: boolean } | null {
  const erpm = [0, 1, 2, 3].map((i) => log.columns[`eRPM[${i}]`]).filter(Boolean)
  const thr = log.columns['rcCommand[3]']
  const poles = num(log.sysConfig.motor_poles)
  if (erpm.length < 4 || !Number.isFinite(poles) || poles < 2) return null
  const speeds: number[] = []
  let full = 0
  for (let i = 0; i < log.frames; i += 8) {
    const mean = (erpm[0][i] + erpm[1][i] + erpm[2][i] + erpm[3][i]) / 4
    if (mean > 0) speeds.push(erpmToHz(mean, poles))
    if (thr && (thr[i] - 1000) / 10 >= FULL_THROTTLE) full++
  }
  if (speeds.length < 100) return null
  speeds.sort((a, b) => a - b)
  // Full throttle must last a moment (≥ 0.3 s), not one spike.
  return { topHz: speeds[Math.floor(0.99 * (speeds.length - 1))], fullThrottle: full * 8 >= log.sampleRateHz * 0.3 }
}

export function passportNotes(p: Passport, log: FlightLog): PassportNote[] {
  const out: PassportNote[] = []
  const c = log.sysConfig
  const logPoles = num(c.motor_poles)
  const logVolts = num(c.vbatref) / 100
  const logCells = cellsFromVoltage(logVolts)
  const bidir = num(c.dshot_bidir) === 1
  const missing: ('motorKv' | 'cells' | 'propBlades' | 'motorPoles')[] = []

  if (p.motorPoles && Number.isFinite(logPoles) && p.motorPoles !== logPoles) out.push({ kind: 'poles-mismatch', severity: 'warn', passport: p.motorPoles, log: logPoles })
  if (p.cells && logCells && p.cells !== logCells) out.push({ kind: 'cells-mismatch', severity: 'info', passport: p.cells, log: logCells })

  // Voltage for the top speed: the log's voltage at arming if it is a real battery, else a full pack.
  const cells = p.cells ?? logCells
  const volts = logCells && (!p.cells || p.cells === logCells) ? logVolts : cells ? cells * 4.2 : NaN
  const measured = measuredMotors(log)

  if (p.motorKv && Number.isFinite(volts)) {
    const ceiling = (p.motorKv * volts) / 60
    out.push({
      kind: 'motor-lines', severity: 'info', topHz: Math.round(ceiling),
      topLoadedHz: [Math.round(ceiling * LOADED_LOW), Math.round(ceiling * LOADED_HIGH)],
      measuredHz: measured ? Math.round(measured.topHz) : null, blades: p.propBlades ?? null,
    })
    if (measured) {
      const ratio = measured.topHz / ceiling
      if (ratio > CEILING_MARGIN) out.push({ kind: 'too-fast', severity: 'warn', measuredHz: Math.round(measured.topHz), ceilingHz: Math.round(ceiling) })
      else if (measured.fullThrottle && ratio < LOADED_LOW - 0.15) out.push({ kind: 'too-slow', severity: 'warn', measuredHz: Math.round(measured.topHz), ceilingHz: Math.round(ceiling) })
      else if (measured.fullThrottle && ratio < LOADED_LOW) out.push({ kind: 'kv-low', severity: 'info', ratio })
      else if (measured.fullThrottle) out.push({ kind: 'kv-ok', severity: 'ok', ratio })
    }
  } else {
    if (!p.motorKv) missing.push('motorKv')
    if (!cells) missing.push('cells')
  }

  // RPM filter: each prop blade adds a line at blades × motor speed; the filter should cover that harmonic.
  const harmonics = num(c.rpm_filter_harmonics)
  if (bidir && p.propBlades && Number.isFinite(harmonics) && harmonics > 0 && harmonics < Math.min(p.propBlades, 3)) {
    const want = Math.min(p.propBlades, 3)
    out.push({ kind: 'harmonics-low', severity: 'suggest', blades: p.propBlades, harmonics, cli: [`set rpm_filter_harmonics = ${want}`] })
  }
  if (!p.propBlades) missing.push('propBlades')

  // Without RPM telemetry the dynamic notch has to find the motor line itself, up to full speed.
  if (!bidir && p.motorKv && Number.isFinite(volts)) {
    const need = Math.round(((p.motorKv * volts) / 60) * LOADED_HIGH)
    const maxHz = num(c.dyn_notch_max_hz)
    if (Number.isFinite(maxHz) && maxHz < need) {
      const to = Math.min(1000, Math.ceil(need / 50) * 50)
      out.push({ kind: 'notch-range', severity: 'suggest', maxHz, needHz: need, cli: [`set dyn_notch_max_hz = ${to}`] })
    }
  }
  if (!p.motorPoles && !Number.isFinite(logPoles)) missing.push('motorPoles')

  if (missing.length) out.push({ kind: 'more', severity: 'info', fields: missing })
  return out
}
