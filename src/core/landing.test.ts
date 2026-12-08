import { describe, expect, it } from 'vitest'
import type { FlightLog } from './blackbox'
import { analyzeLanding, disarmAdvice, FEATURE_AIRMODE, landingSettings } from './landing'

const FS = 1000, G = 2048, LOW = 158, HIGH = 2047

interface Phase {
  s: number
  /** Load in g (smoothly reached), vibration amplitude in g at 80 Hz. */
  g: number
  vib?: number
  thr: number
  motor: number
  /** Barometer, cm, reached by the end of the phase. */
  baro?: number
  /** Short spikes of the load (ground contacts) at these seconds into the phase. */
  hits?: { at: number; g: number }[]
}

/** A log built from phases: accelerometer on Z, sticks centred, motors as a share of the range. */
function synthetic(phases: Phase[], header: Record<string, unknown> = {}): FlightLog {
  const n = Math.round(phases.reduce((a, p) => a + p.s, 0) * FS)
  const col = () => new Float32Array(n)
  const time = col(), az = col(), zero = col(), thr = col(), baro = col(), m = col()
  let i = 0, load = 1, height = 0
  for (const p of phases) {
    const len = Math.round(p.s * FS), b0 = height
    for (let k = 0; k < len; k++, i++) {
      const t = k / FS
      load += (p.g - load) * 0.05 // reaches the phase load in about 0.1 s, without a jump
      let g = load + (p.vib ?? 0.004) * Math.sin(2 * Math.PI * 80 * (i / FS))
      for (const h of p.hits ?? []) { const d = t - h.at; if (d >= 0 && d < 0.03) g += h.g * Math.sin(Math.PI * d / 0.03) }
      time[i] = i * 1000; az[i] = g * G; thr[i] = p.thr
      m[i] = LOW + p.motor * (HIGH - LOW)
      height = p.baro === undefined ? height : b0 + (p.baro - b0) * (k + 1) / len
      baro[i] = height
    }
  }
  return {
    index: 0, sysConfig: { acc_1G: G, motorOutput: [LOW, HIGH], airmode_activate_throttle: 25, ...header }, fieldNames: [], frames: n,
    columns: { time, 'accSmooth[0]': zero, 'accSmooth[1]': zero, 'accSmooth[2]': az, 'rcCommand[0]': zero, 'rcCommand[1]': zero, 'rcCommand[2]': zero, 'rcCommand[3]': thr, 'gyroADC[0]': zero, 'gyroADC[1]': zero, 'gyroADC[2]': zero, 'motor[0]': m, 'motor[1]': m, 'motor[2]': m, 'motor[3]': m, baroAlt: baro },
    durationS: n / FS, sampleRateHz: FS, levelModeShare: null,
  }
}

const ground = (s: number): Phase => ({ s, g: 1, thr: 1000, motor: 0.03 })
const hover = (s: number, baro: number): Phase => ({ s, g: 1, vib: 0.05, thr: 1400, motor: 0.4, baro })
// A throttle chop in the air: the quad falls (about 0.2 g), props at idle shake the board.
const chop = (s: number): Phase => ({ s, g: 0.2, vib: 0.1, thr: 1000, motor: 0.05 })

describe('landing analysis', () => {
  const flight = synthetic([
    ground(1), hover(3, 300), chop(1), hover(2, 300),
    // Descend with the throttle down, touch the ground, hop once, lie still.
    { s: 0.5, g: 0.3, vib: 0.1, thr: 1000, motor: 0.05, baro: 0 },
    { s: 0.6, g: 1, vib: 0.02, thr: 1000, motor: 0.35, hits: [{ at: 0, g: 3 }, { at: 0.3, g: 1.5 }] },
    ground(1.5),
  ])

  it('finds the touchdown, its strength and the hop', () => {
    const a = analyzeLanding(flight)
    expect(a.verdict).toBe('ok')
    expect(a.flew).toBe(true)
    expect(a.endsInAir).toBe(false)
    expect(a.touchdowns).toHaveLength(1)
    const td = a.touchdowns[0]
    expect(td.t).toBeGreaterThan(7.4) // 1 + 3 + 1 + 2 + 0.5 s
    expect(td.t).toBeLessThan(7.7)
    expect(td.bounces).toBe(1)
    expect(td.throttle).toBe(0)
    expect(td.lowJerk).toBeGreaterThan(250)
    expect(td.motorPeak).toBeGreaterThanOrEqual(34)
  })

  it('measures the throttle chop in the air and advises a threshold above it', () => {
    const a = analyzeLanding(flight)
    // 80 Hz × 0.1 g shake: about 2π·80·0.1 ≈ 50 g/s.
    expect(a.airJerk).toBeGreaterThan(40)
    expect(a.airJerk).toBeLessThan(80)
    expect(a.airSeconds).toBeGreaterThanOrEqual(1)
    const d = disarmAdvice(a)
    expect(d.confident).toBe(true)
    expect(d.value! * 10).toBeGreaterThan(a.airJerk! * 1.4)
    expect(d.wouldDisarm).toBe(1)
    expect(d.lowTouchdowns).toBe(1)
  })

  it('sees no flight in a bench run with the props off', () => {
    const bench = synthetic([ground(1), { s: 3, g: 1, vib: 0.02, thr: 1600, motor: 0.6 }, ground(1)])
    const a = analyzeLanding(bench)
    expect(a.flew).toBe(false)
    expect(a.touchdowns).toHaveLength(0)
    expect(a.airJerk).toBeNull()
    expect(disarmAdvice(a).value).toBeNull()
  })

  it('says when the recording stops in the air (memory full)', () => {
    const a = analyzeLanding(synthetic([ground(1), hover(4, 400), chop(0.5)]))
    expect(a.flew).toBe(true)
    expect(a.endsInAir).toBe(true)
    expect(a.touchdowns).toHaveLength(0)
    const d = disarmAdvice(a)
    expect(d.confident).toBe(false) // half a second of falling: only the least safe value
    expect(d.value).not.toBeNull()
  })

  it('needs the accelerometer in the log', () => {
    const log = synthetic([ground(2)])
    delete log.columns['accSmooth[2]']
    expect(analyzeLanding(log).verdict).toBe('no-acc')
  })

  it('reads Air Mode and the landing settings from the header', () => {
    const s = landingSettings(synthetic([ground(1)], { features: FEATURE_AIRMODE | 8, ez_landing_threshold: 25, ez_landing_limit: 15, ez_landing_speed: 50, landing_disarm_threshold: 0 }))
    expect(s).toEqual({ airmodeFeature: true, ezThreshold: 25, ezLimit: 15, ezSpeed: 50, disarm: 0 })
    expect(landingSettings(synthetic([ground(1)])).airmodeFeature).toBeNull()
  })
})
