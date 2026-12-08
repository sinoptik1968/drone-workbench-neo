// MSP v1 framing (with jumbo frames) and a request/response client. Only read commands are allowed.

export const MSP = {
  API_VERSION: 1,
  FC_VARIANT: 2,
  FC_VERSION: 3,
  BOARD_INFO: 4,
  BUILD_INFO: 5,
  BATTERY_CONFIG: 32,
  MODE_RANGES: 34,
  FEATURE_CONFIG: 36,
  CURRENT_METER_CONFIG: 40,
  VOLTAGE_METER_CONFIG: 56,
  ARMING_CONFIG: 61,
  DATAFLASH_SUMMARY: 70,
  FAILSAFE_CONFIG: 75,
  DATAFLASH_READ: 71,
  SDCARD_SUMMARY: 79,
  BLACKBOX_CONFIG: 80,
  ADVANCED_CONFIG: 90,
  FILTER_CONFIG: 92,
  PID_ADVANCED: 94,
  STATUS: 101,
  RC_TUNING: 111,
  PID: 112,
  BATTERY_STATE: 130,
  MOTOR_CONFIG: 131,
  SIMPLIFIED_TUNING: 140,
  UID: 160,
} as const

const READ_ONLY = new Set<number>(Object.values(MSP))

/** Commands that change the FC. Only reachable through MspClient.write, used by dedicated helpers. */
export const MSP_WRITE = { DATAFLASH_ERASE: 72, SET_REBOOT: 68 } as const
const WRITE = new Set<number>(Object.values(MSP_WRITE))

export interface MspFrame { cmd: number; payload: Uint8Array; error: boolean }

export function encodeRequest(cmd: number, payload: Uint8Array = new Uint8Array(), allowWrite = false): Uint8Array {
  if (!READ_ONLY.has(cmd) && !(allowWrite && WRITE.has(cmd))) throw new Error(`MSP ${cmd} is not an allowed read command`)
  if (payload.length > 254) throw new Error('request payload too long')
  const out = new Uint8Array(payload.length + 6)
  out.set([0x24, 0x4d, 0x3c, payload.length, cmd])
  out.set(payload, 5)
  let ck = payload.length ^ cmd
  for (const b of payload) ck ^= b
  out[out.length - 1] = ck
  return out
}

const MAX_REPLY = 8192

/** Incremental parser for FC replies ($M> / $M!), including v1 jumbo frames (size byte 255 + u16 length). */
export class MspParser {
  private buf = new Uint8Array(0)

  feed(chunk: Uint8Array): MspFrame[] {
    const merged = new Uint8Array(this.buf.length + chunk.length)
    merged.set(this.buf); merged.set(chunk, this.buf.length)
    let b = merged
    const frames: MspFrame[] = []
    for (;;) {
      let i = 0
      while (i + 1 < b.length && !(b[i] === 0x24 && b[i + 1] === 0x4d)) i++
      b = b.subarray(i)
      if (b.length < 5) break
      if (b[2] !== 0x3e && b[2] !== 0x21) { b = b.subarray(1); continue }
      let size = b[3]
      let header = 5
      if (size === 255) {
        if (b.length < 7) break
        size = b[5] | (b[6] << 8)
        header = 7
        // «$M>» inside log data after lost bytes can claim up to 64 KB; waiting for it would swallow every
        // following reply. Real replies are at most a Blackbox block.
        if (size > MAX_REPLY) { b = b.subarray(1); continue }
      }
      const total = header + size + 1
      if (b.length < total) break
      let ck = 0
      for (let k = 3; k < total - 1; k++) ck ^= b[k]
      if (ck !== b[total - 1]) { b = b.subarray(1); continue }
      frames.push({ cmd: b[4], payload: b.slice(header, header + size), error: b[2] === 0x21 })
      b = b.subarray(total)
    }
    this.buf = b.slice()
    return frames
  }
}

export interface Transport {
  write(data: Uint8Array): Promise<void>
  /** Registers the single data listener. */
  onData(listener: (chunk: Uint8Array) => void): void
}

export class MspError extends Error {}

/** Serialises requests: one outstanding command at a time, matched by command code. */
export class MspClient {
  private parser = new MspParser()
  private pending: { cmd: number; accept?: (p: Uint8Array) => boolean; resolve: (p: Uint8Array) => void; reject: (e: Error) => void } | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private transport: Transport

  constructor(transport: Transport) {
    this.transport = transport
    transport.onData((chunk) => {
      for (const frame of this.parser.feed(chunk)) {
        const p = this.pending
        if (!p || frame.cmd !== p.cmd) continue
        // A late reply to an earlier (timed-out) attempt can arrive first; skip it.
        if (!frame.error && p.accept && !p.accept(frame.payload)) continue
        this.pending = null
        if (frame.error) p.reject(new MspError(`FC rejected MSP ${frame.cmd}`))
        else p.resolve(frame.payload)
      }
    })
  }

  request(cmd: number, payload?: Uint8Array, timeoutMs = 1500, retries = 2, accept?: (p: Uint8Array) => boolean): Promise<Uint8Array> {
    const run = async () => {
      let lastError: Error = new MspError('no reply')
      for (let attempt = 0; attempt <= retries; attempt++) {
        try { return await this.once(cmd, payload, timeoutMs, accept) } catch (e) {
          lastError = e as Error
          if (e instanceof MspError && !(e.message.startsWith('timeout'))) throw e
        }
      }
      throw lastError
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  /** Sends one state-changing command from MSP_WRITE, without retries (a retry could repeat the action). */
  write(cmd: (typeof MSP_WRITE)[keyof typeof MSP_WRITE], payload?: Uint8Array, timeoutMs = 3000): Promise<Uint8Array> {
    const run = () => this.once(cmd, payload, timeoutMs, undefined, true)
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  private once(cmd: number, payload: Uint8Array | undefined, timeoutMs: number, accept?: (p: Uint8Array) => boolean, allowWrite = false): Promise<Uint8Array> {
    const packet = encodeRequest(cmd, payload, allowWrite)
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending = null; reject(new MspError(`timeout waiting for MSP ${cmd}`)) }, timeoutMs)
      this.pending = {
        cmd,
        accept,
        resolve: (p) => { clearTimeout(timer); resolve(p) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      }
      this.transport.write(packet).catch((e) => { clearTimeout(timer); this.pending = null; reject(e) })
    })
  }
}
