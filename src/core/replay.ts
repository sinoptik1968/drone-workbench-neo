// Flight replay: what the quad was doing at a moment of the log — attitude, motors, sticks, battery.
// Attitude comes from the firmware's own estimate (imuQuaternion, Betaflight 4.5+); older logs fall back to
// integrating the gyro, which drifts but still shows flips and rolls.
import type { FlightLog } from './blackbox'

/** Rotation from the quad's body frame (x forward, y left, z up) to the world, as a 3×3 row-major matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number]

export interface ReplayFrame {
  timeS: number
  attitude: Mat3
  /** Motor outputs 0..1 in Betaflight order: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left. */
  motors: number[]
  /** Sticks −1..1 (throttle 0..1). */
  sticks: { roll: number; pitch: number; yaw: number; throttle: number }
  volts: number | null
  amps: number | null
  /** Height above the arming point, metres (barometer or GPS); null when the log has none. */
  heightM: number | null
  /** The attitude in the world: east, north, up — turned by the GPS course when the log has one. */
  worldAttitude: Mat3
  /** Metres east and north of the first GPS fix; null without GPS. */
  position: [number, number] | null
  /** GPS ground speed, km/h; null without GPS. */
  speedKmh: number | null
  /** Where a chase camera behind the quad points (radians, world): the heading, followed with a short lag. */
  chaseYaw: number
}

/** Where the height comes from: both are heights above the point where the quad was armed. */
export type HeightSource = 'baro' | 'gps'

const Q_SCALE = 0x7fff

function matFromQuat(w: number, x: number, y: number, z: number): Mat3 {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]
}

/** Attitude for every frame from integrated gyro rates (deg/s about body x, y, z). */
function integrateGyro(log: FlightLog): Float32Array {
  const c = log.columns, n = log.frames
  const out = new Float32Array(n * 4)
  let w = 1, x = 0, y = 0, z = 0
  for (let i = 0; i < n; i++) {
    out.set([w, x, y, z], i * 4)
    const dt = i + 1 < n ? (c.time[i + 1] - c.time[i]) / 1e6 : 0
    if (!(dt > 0 && dt < 0.1)) continue
    const r = (k: number) => ((c[`gyroADC[${k}]`]?.[i] ?? 0) * Math.PI) / 180
    const gx = r(0), gy = r(1), gz = r(2)
    // q' = q · (0, ω) / 2, body-frame rates.
    const nw = w + 0.5 * dt * (-x * gx - y * gy - z * gz)
    const nx = x + 0.5 * dt * (w * gx + y * gz - z * gy)
    const ny = y + 0.5 * dt * (w * gy - x * gz + z * gx)
    const nz = z + 0.5 * dt * (w * gz + x * gy - y * gx)
    const len = Math.hypot(nw, nx, ny, nz) || 1
    w = nw / len; x = nx / len; y = ny / len; z = nz / len
  }
  return out
}

/** The shake is a fraction of a degree in reality: it is shown this many times larger. */
export const SHAKE_GAIN = 8
const SHAKE_MAX_DEG = 10

const matMul = (a: Mat3, b: Mat3): Mat3 => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
]

/**
 * The fast part of the motion (propwash, oscillations), which the firmware's smoothed attitude hides: gyro above
 * ~8 Hz, integrated to small angles that fade back to zero, in degrees about body x, y, z, ×SHAKE_GAIN.
 */
function shakeAngles(log: FlightLog): Float32Array | null {
  const c = log.columns, n = log.frames, fs = log.sampleRateHz
  const g = [0, 1, 2].map((k) => c[`gyroADC[${k}]`])
  if (!g[0] || !(fs > 0)) return null
  const slow = 1 - Math.exp((-2 * Math.PI * 8) / fs), leak = Math.exp((-2 * Math.PI * 3) / fs)
  const out = new Float32Array(n * 3)
  const avg = [0, 0, 0], angle = [0, 0, 0]
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = g[k]?.[i] ?? 0
      avg[k] += (v - avg[k]) * slow
      angle[k] = angle[k] * leak + (v - avg[k]) / fs
      out[i * 3 + k] = Math.max(-SHAKE_MAX_DEG, Math.min(SHAKE_MAX_DEG, angle[k] * SHAKE_GAIN))
    }
  }
  return out
}


/**
 * Height per frame, metres above the arming point, and where it came from; null when the log has none.
 * The accelerometer is not used: integrated twice it matched the barometer poorly on our own logs
 * (correlation 0.2–0.35, Nov 2026) and a whoop's vibration bends it (0.88 g in a hover).
 */
/** Fastest believable climb or fall, m/s: racing quads punch out at 30–40 m/s; more is a sensor glitch. */
export const MAX_CLIMB = 50

export function heightTrack(log: FlightLog): { source: HeightSource; h: Float32Array } | null {
  const c = log.columns, n = log.frames, t = c.time
  if (n < 2 || !t) return null
  // Light smoothing, and no faster than MAX_CLIMB: a barometer glitches when the quad falls or crashes
  // (a public log jumped 140 m → 1443 m in a quarter of a second); those jumps are held, not drawn.
  const smooth = (col: Float32Array, scale: number, tau: number) => {
    const h = new Float32Array(n)
    let held = col[0] * scale, y = held
    for (let i = 0; i < n; i++) {
      const dt = i ? Math.max(0, (t[i] - t[i - 1]) / 1e6) : 0
      const v = col[i] * scale
      if (Number.isFinite(v)) held += Math.max(-MAX_CLIMB * dt, Math.min(MAX_CLIMB * dt, v - held))
      y += (held - y) * (1 - Math.exp(-dt / tau))
      h[i] = y - col[0] * scale
    }
    return h
  }
  const moved = (h: Float32Array) => { let lo = Infinity, hi = -Infinity; for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v) } return hi - lo >= 0.5 }
  // Barometer: centimetres, zeroed by Betaflight at arming; it steps at its own rate, so a light smoothing.
  if (c.baroAlt) { const h = smooth(c.baroAlt, 0.01, 0.15); if (moved(h)) return { source: 'baro', h } }
  // GPS altitude (metres, from the G frames), from the first good fix, put on the frame clock.
  const w = gpsWorld(log)
  if (w) {
    const col = new Float32Array(n)
    let k = 0
    for (let i = 0; i < n; i++) {
      while (k < w.t.length - 2 && w.t[k + 1] < t[i]) k++
      const a = Math.max(0, Math.min(1, (t[i] - w.t[k]) / Math.max(1, w.t[k + 1] - w.t[k])))
      col[i] = w.u.length > 1 ? w.u[k] + (w.u[Math.min(k + 1, w.u.length - 1)] - w.u[k]) * a : w.u[0]
    }
    const h = smooth(col, 1, 0.3)
    if (moved(h)) return { source: 'gps', h }
  }
  return null
}

/** GPS fixes this far from the first good one, metres east and north, plus height and ground speed. */
export interface GpsWorld { t: Float64Array; e: Float32Array; n: Float32Array; u: Float32Array; speed: Float32Array; course: Float32Array }

/**
 * The GPS track in metres from the first fix with 5+ satellites (an equirectangular projection: exact enough over
 * the few kilometres of a flight). Null without enough good fixes.
 */
export function gpsWorld(log: FlightLog): GpsWorld | null {
  const g = log.gps
  if (!g) return null
  const ok: number[] = []
  for (let k = 0; k < g.time.length; k++) if (g.lat[k] !== 0 && g.lon[k] !== 0 && g.sats[k] >= 5 && Number.isFinite(g.alt[k])) ok.push(k)
  if (ok.length < 10) return null
  const k0 = ok[0], R = 6371000, d2r = Math.PI / 180
  const cosLat = Math.cos(g.lat[k0] * 1e-7 * d2r)
  const pick = (f: (k: number) => number) => Float32Array.from(ok, f)
  return {
    t: Float64Array.from(ok, (k) => g.time[k]),
    e: pick((k) => (g.lon[k] - g.lon[k0]) * 1e-7 * d2r * R * cosLat),
    n: pick((k) => (g.lat[k] - g.lat[k0]) * 1e-7 * d2r * R),
    u: pick((k) => g.alt[k] - g.alt[k0]),
    speed: pick((k) => g.speed[k]),
    course: pick((k) => g.course[k]),
  }
}

/** Rotation about the world vertical by `a` radians, applied on the left of a body→world matrix. */
export const yawed = (m: Mat3, a: number): Mat3 => {
  const c = Math.cos(a), s = Math.sin(a)
  return [c * m[0] - s * m[3], c * m[1] - s * m[4], c * m[2] - s * m[5], s * m[0] + c * m[3], s * m[1] + c * m[4], s * m[2] + c * m[5], m[6], m[7], m[8]]
}
const headingOf = (m: Mat3) => Math.atan2(m[3], m[0])

/** Ground speed above which the GPS course is taken as the direction the nose points (FPV flies nose first). */
const COURSE_SPEED = 8


export interface Replay {
  durationS: number
  /** True when the attitude is the firmware's estimate, false when integrated from the gyro. */
  measuredAttitude: boolean
  /** True when the gyro's fast shake is drawn on top of the firmware's estimate, enlarged ×SHAKE_GAIN. */
  shakeShown: boolean
  motorCount: number
  /** Where `heightM` comes from; null without height. */
  heightSource: HeightSource | null
  /** Lowest and highest height of the record, metres. */
  heightRange: [number, number] | null
  /** The flight path from GPS, metres east, north and up from the first fix, 4 points a second; null without GPS. */
  track: { t: number; e: number; n: number; u: number }[] | null
  /**
   * True when the quad's heading was turned to match the GPS course (Betaflight's own heading has an arbitrary
   * zero without a compass). `worldAttitude` and `position` then face the real directions.
   */
  headingFromGps: boolean
  frameAt(timeS: number): ReplayFrame
  /** Throttle 0..1 sampled evenly over the flight, for the timeline background. */
  throttleTrace(points: number): number[]
}

/** Null for a record with too few frames to replay (an empty arming). */
export function makeReplay(log: FlightLog): Replay | null {
  if (log.frames < 2 || !log.columns.time) return null
  const c = log.columns, n = log.frames
  const time = c.time
  const hasQuat = !!c['imuQuaternion[0]'] && !!c['imuQuaternion[1]'] && !!c['imuQuaternion[2]']
  const gyroQuat = hasQuat ? null : integrateGyro(log)
  // The gyro-integrated attitude already carries the shake; the firmware's estimate is too smooth for it.
  const shake = hasQuat ? shakeAngles(log) : null
  const motors = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => c[`motor[${k}]`]).filter(Boolean)
  const range = log.sysConfig.motorOutput as number[] | undefined
  const lo = Number(range?.[0] ?? 0), hi = Number(range?.[1] ?? 2047)
  const minThrottle = Number(log.sysConfig.minthrottle ?? 1000)
  const maxThrottle = Number(log.sysConfig.maxthrottle ?? 2000)
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
  const indexAt = (t: number) => {
    const us = t * 1e6
    let a = 0, b = n - 1
    while (a < b) { const m = (a + b) >> 1; if (time[m] < us) a = m + 1; else b = m }
    return a
  }

  const height = heightTrack(log)
  let hLo = Infinity, hHi = -Infinity
  if (height) for (const v of height.h) { hLo = Math.min(hLo, v); hHi = Math.max(hHi, v) }

  const attitudeAt = (i: number): Mat3 => {
    if (hasQuat) {
      const x = c['imuQuaternion[0]'][i] / Q_SCALE, y = c['imuQuaternion[1]'][i] / Q_SCALE, z = c['imuQuaternion[2]'][i] / Q_SCALE
      return matFromQuat(Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)), x, y, z)
    }
    const q = gyroQuat!.subarray(i * 4, i * 4 + 4)
    return matFromQuat(q[0], q[1], q[2], q[3])
  }

  // GPS: the path, and the turn that puts the quad's heading on the course it flies (nose first, above 8 m/s).
  const world = gpsWorld(log)
  let yawOffset = 0, headingFromGps = false
  if (world) {
    let sx = 0, sy = 0, cnt = 0, i = 0
    for (let k = 0; k < world.t.length; k++) {
      if (world.speed[k] < COURSE_SPEED) continue
      while (i < n - 1 && time[i] < world.t[k]) i++
      const d = ((90 - world.course[k]) * Math.PI) / 180 - headingOf(attitudeAt(i))
      sx += Math.cos(d); sy += Math.sin(d); cnt++
    }
    // Agreement of the turns found (1 = all the same); below 0.5 the course says little about the nose.
    if (cnt >= 20 && Math.hypot(sx, sy) / cnt >= 0.5) { yawOffset = Math.atan2(sy, sx); headingFromGps = true }
  }
  const worldAt = (us: number): { e: number; n: number; speed: number } | null => {
    if (!world) return null
    let a = 0, b = world.t.length - 1
    while (a < b) { const m = (a + b) >> 1; if (world.t[m] < us) a = m + 1; else b = m }
    const k1 = a, k0 = Math.max(0, k1 - 1)
    const f = world.t[k1] > world.t[k0] ? Math.max(0, Math.min(1, (us - world.t[k0]) / (world.t[k1] - world.t[k0]))) : 0
    return { e: world.e[k0] + (world.e[k1] - world.e[k0]) * f, n: world.n[k0] + (world.n[k1] - world.n[k0]) * f, speed: world.speed[k0] + (world.speed[k1] - world.speed[k0]) * f }
  }

  // Chase camera heading: the world heading unwrapped and followed with a 0.6 s lag, 50 times a second.
  const CHASE_HZ = 50, CHASE_TAU = 0.6
  const chase = new Float32Array(Math.max(1, Math.ceil(log.durationS * CHASE_HZ) + 1))
  {
    let prev = 0, unwrapped = 0, follow = 0, i = 0
    for (let k = 0; k < chase.length; k++) {
      while (i < n - 1 && time[i] < (k / CHASE_HZ) * 1e6) i++
      const h = headingOf(attitudeAt(i)) + yawOffset
      if (k === 0) { unwrapped = h; follow = h } else { let d = h - prev; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); unwrapped += d }
      prev = h
      follow += (unwrapped - follow) * (1 - Math.exp(-1 / CHASE_HZ / CHASE_TAU))
      chase[k] = follow
    }
  }
  const track = world ? Array.from({ length: Math.floor(log.durationS * 4) + 1 }, (_, k) => {
    const us = (k / 4) * 1e6, p = worldAt(us)!
    const i = indexAt(k / 4)
    return { t: k / 4, e: p.e, n: p.n, u: height ? height.h[i] : 0 }
  }) : null

  const throttleOf = (i: number) => {
    const raw = c['rcCommand[3]']?.[i]
    return raw === undefined ? 0 : clamp((raw - minThrottle) / Math.max(1, maxThrottle - minThrottle), 0, 1)
  }

  return {
    durationS: log.durationS,
    measuredAttitude: hasQuat,
    shakeShown: !!shake,
    motorCount: motors.length,
    heightSource: height?.source ?? null,
    heightRange: height ? [hLo, hHi] : null,
    track,
    headingFromGps,
    frameAt(timeS) {
      const i = indexAt(timeS)
      let attitude: Mat3
      if (hasQuat) {
        const x = c['imuQuaternion[0]'][i] / Q_SCALE, y = c['imuQuaternion[1]'][i] / Q_SCALE, z = c['imuQuaternion[2]'][i] / Q_SCALE
        attitude = matFromQuat(Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)), x, y, z)
        if (shake) {
          const h = (k: number) => (shake[i * 3 + k] * Math.PI) / 360
          const sx = h(0), sy = h(1), sz = h(2), sw = Math.sqrt(Math.max(0, 1 - sx * sx - sy * sy - sz * sz))
          attitude = matMul(attitude, matFromQuat(sw, sx, sy, sz))
        }
      } else {
        const q = gyroQuat!.subarray(i * 4, i * 4 + 4)
        attitude = matFromQuat(q[0], q[1], q[2], q[3])
      }
      const pos = worldAt(time[i])
      const rc = (k: number) => clamp((c[`rcCommand[${k}]`]?.[i] ?? 0) / 500, -1, 1)
      const volts = c.vbatLatest ? c.vbatLatest[i] / 100 : null
      const amps = c.amperageLatest ? c.amperageLatest[i] / 100 : null
      return {
        timeS: time[i] / 1e6,
        attitude,
        motors: motors.map((m) => clamp((m[i] - lo) / Math.max(1, hi - lo), 0, 1)),
        sticks: { roll: rc(0), pitch: rc(1), yaw: rc(2), throttle: throttleOf(i) },
        volts: volts && volts > 1 ? volts : null,
        amps: amps !== null && amps >= 0 ? amps : null,
        heightM: height ? height.h[i] : null,
        worldAttitude: yawed(attitude, yawOffset),
        position: pos ? [pos.e, pos.n] : null,
        speedKmh: pos ? pos.speed * 3.6 : null,
        chaseYaw: chase[Math.min(chase.length - 1, Math.max(0, Math.round(timeS * CHASE_HZ)))],
      }
    },
    throttleTrace(points) {
      return Array.from({ length: points }, (_, p) => throttleOf(indexAt((p / Math.max(1, points - 1)) * log.durationS)))
    },
  }
}
