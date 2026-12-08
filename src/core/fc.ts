// Read-only queries of a Betaflight flight controller over MSP.
import { MSP, MSP_WRITE, MspError, type MspClient } from './msp'
import { parseRcTuning, type Rates } from './styles'
import { parseThrottle, type ThrottleSettings } from './throttle'

export interface FcInfo {
  api: string
  variant: string
  firmware: string
  boardId: string
  boardName: string
  manufacturer: string
  buildDate: string
  gitRevision: string
  uid: string
  pidLoopHz: number
  armed: boolean
  motors: { count: number; poles: number; dshotTelemetry: boolean } | null
  /** Sensors the FC detected (MSP_STATUS bytes 4..5). */
  sensors?: { baro: boolean; mag: boolean; gps: boolean } | null
  pid: { roll: Pid; pitch: Pid; yaw: Pid } | null
  /**
   * `sampleRate`: blackbox_sample_rate as its index (0 = 1/1 … 4 = 1/16); `disabledMask`: blackbox_disable_*
   * bits (MSP API 1.45+), whose order depends on the firmware (see blackboxSetup.ts).
   */
  blackbox: { device: 'none' | 'flash' | 'sdcard' | 'serial' | 'unknown'; rate: string; sampleRate?: number; disabledMask?: number | null } | null
  /** MCU of the build (STM32F405, STM32H743 …), empty when the board does not say. */
  target?: string
  flash: { supported: boolean; ready: boolean; totalBytes: number; usedBytes: number } | null
  sdcard: { supported: boolean; state: number; totalKb: number; freeKb: number } | null
  /** Betaflight 4.3+ simplified tuning; null on firmware without it. */
  sliders: Sliders | null
  /** Rates of the active rate profile. */
  rates: Rates | null
  /** Throttle curve of the active rate profile (thr_mid, thr_hover, thr_expo, throttle limit). */
  throttle: ThrottleSettings | null
}

export interface Sliders {
  mode: 'OFF' | 'RP' | 'RPY'
  master: number
  pitchD: number
  i: number
  d: number
  pi: number
  dMax: number
  ff: number
  pitchPi: number
  /** Gyro / D-term lowpass sliders: when on, `simplified_tuning apply` also rewrites those filters. */
  gyroFilter: boolean
  dtermFilter: boolean
}

/** MSP_SIMPLIFIED_TUNING: 9 PID slider bytes + 8 reserved, D-term block (18 bytes), gyro block. */
export function parseSliders(p: Uint8Array): Sliders | null {
  if (p.length < 37) return null
  const mode = (['OFF', 'RP', 'RPY'] as const)[p[0]]
  if (!mode) return null
  return { mode, master: p[1], pitchD: p[2], i: p[3], d: p[4], pi: p[5], dMax: p[6], ff: p[7], pitchPi: p[8], dtermFilter: !!p[17], gyroFilter: !!p[35] }
}

export interface Pid { p: number; i: number; d: number }

const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0+$/, '')
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

async function optional(client: MspClient, cmd: number): Promise<Uint8Array | null> {
  try { return await client.request(cmd) } catch (e) { if (e instanceof MspError) return null; throw e }
}

export function parseBoardInfo(p: Uint8Array) {
  const boardId = text(p.subarray(0, 4))
  // u16 hw revision, u8 type, u8 capabilities, u8 len + target name, u8 len + board name, u8 len + manufacturer id
  let o = 8
  const target = text(p.subarray(o + 1, o + 1 + p[o])); o += 1 + p[o]
  const boardName = o < p.length ? text(p.subarray(o + 1, o + 1 + p[o])) : target
  o = o < p.length ? o + 1 + p[o] : o
  const manufacturer = o < p.length ? text(p.subarray(o + 1, o + 1 + p[o])) : ''
  return { boardId, boardName: boardName || target, manufacturer, target }
}

export function parseDataflashSummary(p: Uint8Array) {
  const v = view(p)
  return { ready: !!(p[0] & 1), supported: !!(p[0] & 2), totalBytes: v.getUint32(5, true), usedBytes: v.getUint32(9, true) }
}

export async function readInfo(client: MspClient): Promise<FcInfo> {
  const api = await client.request(MSP.API_VERSION)
  const variant = text(await client.request(MSP.FC_VARIANT))
  if (variant !== 'BTFL') throw new Error(`Not Betaflight (${variant})`)
  const version = await client.request(MSP.FC_VERSION)
  const board = parseBoardInfo(await client.request(MSP.BOARD_INFO))
  const build = await client.request(MSP.BUILD_INFO)
  const uid = await client.request(MSP.UID)
  const status = await optional(client, MSP.STATUS)
  const motor = await optional(client, MSP.MOTOR_CONFIG)
  const pid = await optional(client, MSP.PID)
  const bb = await optional(client, MSP.BLACKBOX_CONFIG)
  const flash = await optional(client, MSP.DATAFLASH_SUMMARY)
  const sd = await optional(client, MSP.SDCARD_SUMMARY)
  const sliders = await optional(client, MSP.SIMPLIFIED_TUNING)
  const rc = await optional(client, MSP.RC_TUNING)

  const cycleUs = status && status.length >= 2 ? view(status).getUint16(0, true) : 0
  // STATUS bytes 6..9: active box flags; bit 0 is ARM in Betaflight's box order.
  const armed = !!(status && status.length >= 10 && (view(status).getUint32(6, true) & 1))
  const devices = ['none', 'flash', 'sdcard', 'serial'] as const
  return {
    api: `${api[1]}.${api[2]}`,
    variant,
    // Newer firmware appends the full version string ("2026.6.1") after the three numbers.
    firmware: version.length > 4 && version[3] > 0 ? text(version.subarray(4, 4 + version[3])) : `${version[0]}.${version[1]}.${version[2]}`,
    ...board,
    buildDate: text(build.subarray(0, 19)),
    gitRevision: text(build.subarray(19, 26)),
    uid: Array.from(uid, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
    pidLoopHz: cycleUs ? Math.round(1e6 / cycleUs) : 0,
    armed,
    motors: motor && motor.length >= 9 ? { count: motor[6], poles: motor[7], dshotTelemetry: !!motor[8] } : null,
    sensors: status && status.length >= 6 ? { baro: !!(status[4] & 2), mag: !!(status[4] & 4), gps: !!(status[4] & 8) } : null,
    pid: pid && pid.length >= 9 ? {
      roll: { p: pid[0], i: pid[1], d: pid[2] },
      pitch: { p: pid[3], i: pid[4], d: pid[5] },
      yaw: { p: pid[6], i: pid[7], d: pid[8] },
    } : null,
    blackbox: bb && bb.length >= 4 ? {
      device: devices[bb[1]] ?? 'unknown', rate: `${bb[2]}/${bb[3]}`,
      ...(bb.length >= 7 ? { sampleRate: bb[6] } : {}),
      disabledMask: bb.length >= 11 ? view(bb).getUint32(7, true) : null,
    } : null,
    flash: flash && flash.length >= 13 ? parseDataflashSummary(flash) : null,
    sdcard: sd && sd.length >= 11 ? { supported: !!(sd[0] & 1), state: sd[1], freeKb: view(sd).getUint32(3, true), totalKb: view(sd).getUint32(7, true) } : null,
    sliders: sliders ? parseSliders(sliders) : null,
    rates: rc ? parseRcTuning(rc) : null,
    throttle: rc ? parseThrottle(rc) : null,
  }
}

export async function isArmed(client: MspClient): Promise<boolean> {
  const status = await client.request(MSP.STATUS)
  return status.length >= 10 && !!(view(status).getUint32(6, true) & 1)
}

/** Erases the whole onboard Blackbox flash and waits until the FC reports it empty. */
export async function eraseFlash(client: MspClient, onWait: (seconds: number) => void = () => {}, timeoutS = 180, ackMs = 3000): Promise<void> {
  if (await isArmed(client)) throw new Error('armed')
  try {
    await client.write(MSP_WRITE.DATAFLASH_ERASE, undefined, ackMs)
  } catch (e) {
    // Many flash chips erase before the FC answers the command: no reply in time means «busy erasing», not a
    // failure. The summary below tells when the flash is empty. A refusal from the FC is still an error.
    if (!(e instanceof MspError && e.message.startsWith('timeout'))) throw e
  }
  const started = Date.now()
  for (;;) {
    await new Promise((r) => setTimeout(r, 700))
    const seconds = (Date.now() - started) / 1000
    onWait(seconds)
    try {
      const s = parseDataflashSummary(await client.request(MSP.DATAFLASH_SUMMARY, undefined, 1500, 0))
      if (s.ready && s.usedBytes === 0) return
    } catch (e) {
      // The FC can be too busy erasing to answer; keep waiting.
      if (!(e instanceof MspError)) throw e
    }
    if (seconds > timeoutS) throw new Error('erase timeout')
  }
}

/** Where the Blackbox logs of this drone are and whether they can be fetched. */
export type BlackboxStorage =
  | { kind: 'flash'; usedBytes: number; totalBytes: number }
  /** SD card ready: the FC can show it to the computer as a flash drive. */
  | { kind: 'sdcard'; usedKb: number; totalKb: number }
  | { kind: 'sd-missing' } | { kind: 'sd-error' } | { kind: 'sd-busy' }
  /** Set to log to the onboard flash, but the chip does not answer (dead or not fitted). */
  | { kind: 'flash-dead' }
  /** External serial logger (OpenLager and the like). */
  | { kind: 'serial' }
  /** No working log memory found. */
  | { kind: 'none' }

/** MSP_SDCARD_SUMMARY states. */
export const SD_NOT_PRESENT = 0, SD_FATAL = 1, SD_READY = 4

export function blackboxStorage(info: Pick<FcInfo, 'blackbox' | 'flash' | 'sdcard'>): BlackboxStorage {
  const dev = info.blackbox?.device
  const f = info.flash, sd = info.sdcard
  const flashOk = !!f && f.supported && f.totalBytes > 0
  const sdCard = (): BlackboxStorage =>
    sd!.state === SD_READY ? { kind: 'sdcard', usedKb: Math.max(0, sd!.totalKb - sd!.freeKb), totalKb: sd!.totalKb }
      : sd!.state === SD_NOT_PRESENT ? { kind: 'sd-missing' } : sd!.state === SD_FATAL ? { kind: 'sd-error' } : { kind: 'sd-busy' }
  if (dev === 'serial') return { kind: 'serial' }
  if (dev === 'sdcard' && sd?.supported) return sdCard()
  if (flashOk) return { kind: 'flash', usedBytes: f!.usedBytes, totalBytes: f!.totalBytes }
  if (dev === 'flash') return { kind: 'flash-dead' }
  if (sd?.supported && sd.state === SD_READY) return sdCard()
  return { kind: 'none' }
}

export class StorageNotReady extends MspError {}

/**
 * Reboots the FC as a USB flash drive (mass storage), so the computer sees its SD card. Changes no setting;
 * the FC returns to normal after the USB cable is unplugged. UTC file times on macOS, as Betaflight
 * Configurator does. Returns false if this firmware has no flash-drive mode (the FC then reboots normally).
 */
export async function rebootToMassStorage(client: MspClient, api: string): Promise<boolean> {
  if (await isArmed(client)) throw new Error('armed')
  // MSC_UTC (3) since API 1.41 (Betaflight 4.1); plain MSC (2) before.
  const [major, minor] = api.split('.').map(Number)
  const reply = await client.write(MSP_WRITE.SET_REBOOT, new Uint8Array([major > 1 || minor >= 41 ? 3 : 2]))
  if (reply.length < 2) return false
  if (reply[1] === 0) throw new StorageNotReady('storage not ready')
  return true
}

export const FLASH_BLOCK = 2048
/** A block replies in tens of ms; a lost reply is re-asked quickly, then with more patience, so a slow computer or
 *  USB hub is not flooded with repeated 2 KB requests (each one answered) until nothing gets through. */
const FLASH_BLOCK_TIMEOUTS_MS = [400, 400, 800, 800, 1500, 1500, 3000, 3000, 3000]

/** Downloads the used part of onboard flash. Read-only; never erases. */
export async function downloadFlash(
  client: MspClient,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const { usedBytes } = parseDataflashSummary(await client.request(MSP.DATAFLASH_SUMMARY))
  const out = new Uint8Array(usedBytes)
  let address = 0
  while (address < usedBytes) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
    const size = Math.min(FLASH_BLOCK, usedBytes - address)
    const req = new Uint8Array(7)
    new DataView(req.buffer).setUint32(0, address, true)
    new DataView(req.buffer).setUint16(4, size, true)
    const expected = address
    const accept = (p: Uint8Array) => p.length >= 4 && view(p).getUint32(0, true) === expected
    let reply: Uint8Array | null = null
    for (let k = 0; !reply; k++) {
      try { reply = await client.request(MSP.DATAFLASH_READ, req, FLASH_BLOCK_TIMEOUTS_MS[k], 0, accept) } catch (e) {
        if (k + 1 >= FLASH_BLOCK_TIMEOUTS_MS.length || !(e instanceof MspError) || !e.message.startsWith('timeout')) throw e
      }
    }
    const v = view(reply)
    const got = v.getUint32(0, true), length = v.getUint16(4, true), compression = reply[6]
    if (got !== address || compression !== 0 || length === 0 || length > size) {
      throw new Error(`Unexpected flash reply at ${address}`)
    }
    out.set(reply.subarray(7, 7 + length), address)
    address += length
    onProgress(address, usedBytes)
  }
  return out
}
