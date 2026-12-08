// Blackbox logs: bytes in, column arrays out, read by our own reader (core/bbl).
import { decodeFrames, logStarts, readHeader as readLogHeader, type FrameType } from './bbl/decode'
import { settingsOf } from './bbl/settings'

export const DEFAULT_FIELDS = [
  'time', 'rcCommand[3]',
  'setpoint[0]', 'setpoint[1]', 'setpoint[2]', 'setpoint[3]',
  'gyroADC[0]', 'gyroADC[1]', 'gyroADC[2]',
  'gyroUnfilt[0]', 'gyroUnfilt[1]', 'gyroUnfilt[2]',
  'axisP[0]', 'axisP[1]', 'axisP[2]', 'axisD[0]', 'axisD[1]',
  'axisF[0]', 'axisF[1]', 'axisF[2]',
  'motor[0]', 'motor[1]', 'motor[2]', 'motor[3]',
  'eRPM[0]', 'eRPM[1]', 'eRPM[2]', 'eRPM[3]',
  // Flight replay: sticks, attitude (BF 4.5+), battery.
  'rcCommand[0]', 'rcCommand[1]', 'rcCommand[2]',
  'imuQuaternion[0]', 'imuQuaternion[1]', 'imuQuaternion[2]',
  'vbatLatest', 'amperageLatest',
  // Hover throttle for altitude hold; height in the replay (barometer, else GPS from the G frames).
  'baroAlt',
  // Landing: touchdown strength (jerk) the way Betaflight's disarm on landing measures it.
  'accSmooth[0]', 'accSmooth[1]', 'accSmooth[2]',
]

export interface FlightLog {
  index: number
  sysConfig: Record<string, unknown>
  fieldNames: string[]
  frames: number
  /** Column arrays keyed by field name; `time` is in microseconds from the first frame. */
  columns: Record<string, Float32Array>
  durationS: number
  sampleRateHz: number
  /** Share of armed-and-flying frames spent in self-levelling modes (ANGLE/HORIZON), 0..1; null if unknown. */
  levelModeShare: number | null
  /** Share of I/P frames the parser threw away as corrupt, 0..1 (missing in hand-made test logs). */
  corruptShare?: number
  /** GPS fixes (Betaflight G frames), when the quad logs a GPS. */
  gps?: GpsFixes
}

/**
 * GPS fixes as logged, in time order. Coordinates stay inside the app: they are turned into metres from the
 * first fix for the replay and never shown or sent anywhere as latitude and longitude.
 */
export interface GpsFixes {
  /** Microseconds, on the same clock as `columns.time`. */
  time: Float64Array
  /** Degrees × 10⁷ (Float64: Float32 would lose metres). */
  lat: Float64Array
  lon: Float64Array
  /** Metres above sea level (logged in decimetres). */
  alt: Float32Array
  /** Ground speed, m/s (logged in cm/s). */
  speed: Float32Array
  /** Course over ground, degrees clockwise from north (logged in tenths). */
  course: Float32Array
  sats: Float32Array
}

/**
 * Corrupt frames above this share make a log damaged. Healthy logs (3"–10", own and public) have well under
 * 1 %; an old SD card that could not keep up with 4 kHz logging lost 57–63 % (a 10" quad, Nov 2026). The
 * parser then still returns the few frames it could read, and they look like broadband noise: no advice.
 */
export const DAMAGED_SHARE = 0.05
export const isDamaged = (log: Pick<FlightLog, 'corruptShare'>) => (log.corruptShare ?? 0) > DAMAGED_SHARE

function logOffsets(bytes: Uint8Array): number[] {
  return logStarts(bytes)
}

/**
 * Raw (unfiltered) gyro is in the log: the field can be there and hold only zeros on older firmware that logs
 * it only with debug_mode GYRO_SCALED.
 */
export function hasRawGyro(log: Pick<FlightLog, 'columns' | 'frames'>): boolean {
  const g = log.columns['gyroUnfilt[0]']
  if (!g) return false
  const n = Math.min(g.length, log.frames || g.length)
  if (n < 1000) return true
  for (let i = 0; i < n; i += 97) if (g[i] !== 0) return true
  return false
}

/** Betaflight's debug_mode number of GYRO_SCALED (unfiltered gyro in debug[0..2]) in 4.0–4.5. */
export const DEBUG_GYRO_SCALED = 6

/** Betaflight 4.x version of a log (major 4), else null: the debug mode numbers are known there. */
function betaflight4(settings: Record<string, unknown>): number | null {
  const m = /^4\.(\d+)/.exec(String(settings.firmwareVersion ?? ''))
  return m ? Number(m[1]) : null
}

/** The log has no gyroUnfilt field but carries the same data in debug[0..2] (debug_mode GYRO_SCALED). */
export function gyroScaledInDebug(settings: Record<string, unknown>, index: Record<string, number>): boolean {
  return !('gyroUnfilt[0]' in index) && betaflight4(settings) !== null && Number(settings.debug_mode) === DEBUG_GYRO_SCALED
    && ['debug[0]', 'debug[1]', 'debug[2]'].every((n) => n in index)
}

/**
 * Old firmware (Betaflight 4.0–4.4) recorded without unfiltered gyro and with no debug mode on: one setting,
 * `debug_mode = GYRO_SCALED`, makes the next log carry it. Null when that does not apply to this log.
 */
export function rawGyroOffer(log: Pick<FlightLog, 'sysConfig' | 'columns' | 'frames'>): { from: 'NONE'; cli: string[] } | null {
  const minor = betaflight4(log.sysConfig)
  if (minor === null || minor > 4 || hasRawGyro(log)) return null
  if (Number(log.sysConfig.debug_mode ?? 0) !== 0) return null
  return { from: 'NONE', cli: ['set debug_mode = GYRO_SCALED', 'save'] }
}

/** One recording on the flash: arming the quad on the bench writes one too, with no throttle. */
export interface LogSummary {
  index: number
  durationS: number
  /** Seconds with throttle above 15%: a recording without them is a bench arm, not a flight. */
  airborneS: number
  firmware: string
  flew: boolean
}

/** A recording with less time than this above 15 % throttle is a bench arm, not a flight. */
export const FLEW_S = 2

/** Seconds with the throttle above 15 %: zero for an arm on the bench, however long it ran. */
export function airborneSeconds(log: Pick<FlightLog, 'columns' | 'frames'> & { sampleRateHz?: number }): number {
  const thr = log.columns['rcCommand[3]'], time = log.columns.time
  let airborne = 0
  if (!thr) return 0
  if (time) for (let i = 1; i < log.frames; i++) { if (thr[i] > 1150) airborne += (time[i] - time[i - 1]) / 1e6 }
  else if (log.sampleRateHz && log.sampleRateHz > 0) for (let i = 0; i < log.frames; i++) { if (thr[i] > 1150) airborne += 1 / log.sampleRateHz }
  return airborne
}

export function summarizeLogs(bytes: Uint8Array): LogSummary[] {
  return Array.from({ length: countLogs(bytes) }, (_, index) => {
    try {
      const log = parseLog(bytes, index, ['time', 'rcCommand[3]'])
      const airborne = airborneSeconds(log)
      return { index, durationS: log.durationS, airborneS: airborne, firmware: String(log.sysConfig.firmwareVersion ?? ''), flew: airborne >= FLEW_S }
    } catch {
      return { index, durationS: 0, airborneS: 0, firmware: '', flew: false }
    }
  })
}

/** Motors in the log; a wing or a plane has fewer than four, and quad tuning advice does not apply to it. */
export const motorCount = (log: Pick<FlightLog, 'fieldNames'>) => (log.fieldNames ?? []).filter((n) => /^motor\[\d+\]$/.test(n)).length
export const isMultirotor = (log: Pick<FlightLog, 'fieldNames'>) => !log.fieldNames?.length || motorCount(log) >= 4

export function countLogs(bytes: Uint8Array): number {
  return logOffsets(bytes).length - 1
}

/** A recording's header, or an error when it has no main frame description (a damaged start). */
function headerAt(bytes: Uint8Array, start: number, end: number) {
  const h = readLogHeader(bytes, start, end)
  if (!h.defs.I) throw new Error('No main frame fields in the log header')
  return h
}

/** Settings of the last recording in the file, from its header only (no flight data is decoded). */
export function readHeader(bytes: Uint8Array): Record<string, unknown> | null {
  const offsets = logOffsets(bytes)
  for (let i = offsets.length - 2; i >= 0; i--) {
    try {
      return settingsOf(headerAt(bytes, offsets[i], offsets[i + 1]))
    } catch { /* a damaged recording: try the one before */ }
  }
  return null
}

export function parseLog(bytes: Uint8Array, index: number, wanted: string[] = DEFAULT_FIELDS): FlightLog {
  const offsets = logOffsets(bytes)
  if (index < 0 || index >= offsets.length - 1) throw new Error(`log ${index} not found`)
  const header = headerAt(bytes, offsets[index], offsets[index + 1])
  const settings = settingsOf(header)
  const I = header.defs.I!
  const names: string[] = I.names
  // Betaflight 4.4 and older have no gyroUnfilt field: with debug_mode GYRO_SCALED the same unfiltered gyro
  // (deg/s, roll/pitch/yaw) is in debug[0..2]. Checked on 4.5 logs that carry both: identical.
  const fromDebug: Record<string, string> = gyroScaledInDebug(settings, I.index)
    ? { 'gyroUnfilt[0]': 'debug[0]', 'gyroUnfilt[1]': 'debug[1]', 'gyroUnfilt[2]': 'debug[2]' }
    : {}
  const picked = wanted.filter((n) => n in I.index || (n in fromDebug && fromDebug[n] in I.index))
  const sources = picked.map((n) => I.index[n] ?? I.index[fromDebug[n]])

  let capacity = 1 << 16
  let count = 0
  let buffers = picked.map(() => new Float32Array(capacity))
  let timeBase = NaN
  const timeIndex = picked.indexOf('time')
  // The firmware logs rcModeActivationMask here, so the bits follow the mode boxes:
  // BOXARM = 1 << 0, BOXANGLE = 1 << 1, BOXHORIZON = 1 << 2 (the same order as the explorer's name table).
  const armMask = 0b1
  const levelMask = 0b110
  const modeField = header.defs.S?.index.flightModeFlags
  let mode = -1, levelFrames = 0, knownFrames = 0
  // Betaflight 2025.12+: ALTHOLD = 1 << 4, POSHOLD = 1 << 9, GPSRESCUE = 1 << 10. While one of them flies,
  // the throttle stick is not what holds the quad up; `holdMode` marks those frames with 1.
  const year = Number(/(\d{4})\.\d+/.exec(String(settings.firmwareVersion ?? ''))?.[1] ?? 0)
  const holdMask = year >= 2025 ? (1 << 4) | (1 << 9) | (1 << 10) : 0
  let hold = new Float32Array(capacity)

  // GPS (G frames): time, sats, coordinates, altitude, speed, course.
  const G = header.defs.G?.index
  const gIdx = G && G['GPS_coord[0]'] !== undefined && G['GPS_coord[1]'] !== undefined
    ? { t: G.time, sats: G.GPS_numSat, lat: G['GPS_coord[0]'], lon: G['GPS_coord[1]'], alt: G.GPS_altitude, speed: G.GPS_speed, course: G.GPS_ground_course }
    : null
  const gps: number[][] = [[], [], [], [], [], [], []]

  const onFrame = (type: FrameType, frame: number[], valid: boolean) => {
    if (valid && type === 'S' && modeField !== undefined) { mode = frame[modeField]; return }
    if (type === 'G') {
      if (!valid || !gIdx || count === 0 || Number.isNaN(timeBase)) return
      const t = gIdx.t !== undefined ? frame[gIdx.t] - timeBase : buffers[timeIndex]?.[count - 1] ?? 0
      const at = (k: number | undefined, scale: number) => (k === undefined ? NaN : frame[k] * scale)
      ;[t, at(gIdx.lat, 1), at(gIdx.lon, 1), at(gIdx.alt, 0.1), at(gIdx.speed, 0.01), at(gIdx.course, 0.1), at(gIdx.sats, 1)].forEach((v, k) => gps[k].push(v))
      return
    }
    if (!valid || (type !== 'I' && type !== 'P')) return
    if (mode >= 0 && mode & armMask) { knownFrames++; if (mode & levelMask) levelFrames++ }
    if (count === capacity) {
      capacity *= 2
      buffers = buffers.map((b) => { const n = new Float32Array(capacity); n.set(b); return n })
      const h = new Float32Array(capacity); h.set(hold); hold = h
    }
    hold[count] = mode >= 0 && mode & holdMask ? 1 : 0
    for (let k = 0; k < sources.length; k++) {
      let v = frame[sources[k]]
      if (k === timeIndex) {
        if (Number.isNaN(timeBase)) timeBase = v
        v -= timeBase
      }
      buffers[k][count] = v
    }
    count++
  }
  const st = decodeFrames(bytes, header, offsets[index + 1], { frame: onFrame }).frames
  const validFrames = (st.I?.valid ?? 0) + (st.P?.valid ?? 0)
  const corruptFrames = (st.I?.corrupt ?? 0) + (st.P?.corrupt ?? 0)

  const columns: Record<string, Float32Array> = {}
  picked.forEach((n, k) => { columns[n] = buffers[k].slice(0, count) })
  if (holdMask) columns.holdMode = hold.slice(0, count)
  const time = columns.time
  const durationS = count > 1 ? time[count - 1] / 1e6 : 0
  return {
    index,
    sysConfig: settings,
    fieldNames: names,
    frames: count,
    columns,
    durationS,
    sampleRateHz: rateOf(count > 1 ? medianStep(time) : 0),
    levelModeShare: knownFrames ? levelFrames / knownFrames : null,
    corruptShare: validFrames + corruptFrames > 0 ? corruptFrames / (validFrames + corruptFrames) : 0,
    ...(gps[0].length ? {
      gps: {
        time: Float64Array.from(gps[0]), lat: Float64Array.from(gps[1]), lon: Float64Array.from(gps[2]),
        alt: Float32Array.from(gps[3]), speed: Float32Array.from(gps[4]), course: Float32Array.from(gps[5]), sats: Float32Array.from(gps[6]),
      },
    } : {}),
  }
}

/** Logging rate from the median frame step (µs); 0 for a damaged time column instead of Infinity. */
function rateOf(stepUs: number): number {
  const hz = 1e6 / stepUs
  return Number.isFinite(hz) && hz > 0 && hz <= 100_000 ? hz : 0
}

function medianStep(time: Float32Array): number {
  const n = Math.min(time.length - 1, 5000)
  const steps = new Float64Array(n)
  for (let i = 0; i < n; i++) steps[i] = time[i + 1] - time[i]
  steps.sort()
  return steps[n >> 1]
}
