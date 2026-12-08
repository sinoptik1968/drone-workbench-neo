import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseLog, type FlightLog } from './blackbox'
import { passportNotes } from './passportCheck'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-31.bbl', import.meta.url)

/** A synthetic log: 4 motors at `hz` mechanical Hz (14 poles), throttle `thr` percent. */
function fake(hz: number, thr: number, sys: Record<string, unknown> = {}): FlightLog {
  const n = 4000
  const erpm = new Float32Array(n).fill((hz * 60 * 7) / 100)
  const t = new Float32Array(n).fill(1000 + thr * 10)
  return {
    index: 0, fieldNames: [], frames: n, durationS: 1, sampleRateHz: 4000, levelModeShare: 0,
    sysConfig: { motor_poles: 14, vbatref: 1680, dshot_bidir: 1, rpm_filter_harmonics: 3, dyn_notch_max_hz: 600, ...sys },
    columns: { 'rcCommand[3]': t, 'eRPM[0]': erpm, 'eRPM[1]': erpm, 'eRPM[2]': erpm, 'eRPM[3]': erpm },
  }
}
const kinds = (p: Parameters<typeof passportNotes>[0], log: FlightLog) => passportNotes(p, log).map((n) => n.kind)

describe('passport in the analysis', () => {
  it('an empty passport adds only a quiet hint and never a warning', () => {
    const notes = passportNotes({}, fake(500, 30))
    expect(notes.map((n) => n.kind)).toEqual(['more'])
    expect(notes.every((n) => n.severity === 'info')).toBe(true)
  })

  it('expected motor lines from KV and the voltage in the log', () => {
    const [lines] = passportNotes({ motorKv: 2850, cells: 4, propBlades: 3 }, fake(500, 30))
    // 2850 KV × 16.8 V / 60 = 798 Hz without props; 70–90 % with props
    expect(lines).toMatchObject({ kind: 'motor-lines', topHz: 798, topLoadedHz: [559, 718], measuredHz: 500, blades: 3 })
  })

  it('faster than KV allows: the KV or the poles are wrong', () => {
    expect(kinds({ motorKv: 1700, cells: 4 }, fake(600, 30))).toContain('too-fast')
  })

  it('at full throttle the speed is judged; at hover it is not', () => {
    expect(kinds({ motorKv: 2850, cells: 4 }, fake(650, 100))).toContain('kv-ok')
    expect(kinds({ motorKv: 2850, cells: 4 }, fake(500, 100))).toContain('kv-low')
    expect(kinds({ motorKv: 2850, cells: 4 }, fake(300, 100))).toContain('too-slow')
    expect(kinds({ motorKv: 2850, cells: 4 }, fake(300, 30))).toEqual(['motor-lines', 'more'])
  })

  it('poles and cells are checked against the log', () => {
    const k = kinds({ motorPoles: 12, cells: 6 }, fake(500, 30))
    expect(k).toContain('poles-mismatch')
    expect(k).toContain('cells-mismatch')
  })

  it('suggests more RPM harmonics for tri-blades and a wider notch without telemetry', () => {
    const tri = passportNotes({ propBlades: 3 }, fake(500, 30, { rpm_filter_harmonics: 2 })).find((n) => n.kind === 'harmonics-low')
    expect(tri).toMatchObject({ cli: ['set rpm_filter_harmonics = 3'] })
    const notch = passportNotes({ motorKv: 2850, cells: 4 }, fake(500, 30, { dshot_bidir: 0 })).find((n) => n.kind === 'notch-range')
    expect(notch).toMatchObject({ maxHz: 600, needHz: 718, cli: ['set dyn_notch_max_hz = 750'] })
  })

  it.skipIf(!existsSync(LOG))('the 3.5" hover log with the pilot\'s numbers so far', () => {
    const log = parseLog(new Uint8Array(readFileSync(LOG)), 0)
    const notes = passportNotes({ motorPoles: 14, cells: 4 }, log)
    expect(notes.filter((n) => n.severity === 'warn')).toEqual([])
  })
})
