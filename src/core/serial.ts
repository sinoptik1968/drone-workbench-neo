// Web Serial transport (Chrome / Edge / Electron). Safari and Firefox have no Web Serial.
import type { Transport } from './msp'

interface SerialPortLike {
  open(o: { baudRate: number; bufferSize?: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
  getInfo(): { usbVendorId?: number; usbProductId?: number }
  addEventListener(type: 'disconnect', cb: () => void): void
}

const serial = () => (navigator as unknown as { serial?: { requestPort(o?: object): Promise<SerialPortLike>; getPorts(): Promise<SerialPortLike[]> } }).serial

export const serialSupported = () => !!serial()

// STM32 virtual COM port; Betaflight boards enumerate with this vendor id.
const FILTERS = [{ usbVendorId: 0x0483 }, { usbVendorId: 0x2e3c }, { usbVendorId: 0x10c4 }, { usbVendorId: 0x1a86 }, { usbVendorId: 0x0403 }]

export class SerialConnection implements Transport {
  private port: SerialPortLike
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private listener: (c: Uint8Array) => void = () => {}
  private closed = false
  onDisconnect: () => void = () => {}

  private constructor(port: SerialPortLike) {
    this.port = port
  }

  /** Must be called from a user gesture (button click). */
  static async choose(): Promise<SerialConnection> {
    const s = serial()
    if (!s) throw new Error('Web Serial is not available in this browser')
    return SerialConnection.open(await s.requestPort({ filters: FILTERS }))
  }

  /** After a reboot the board re-enumerates; reopen an already permitted port with the same USB ids. */
  static async reconnect(ids: { usbVendorId?: number; usbProductId?: number }, timeoutMs = 20000): Promise<SerialConnection> {
    const s = serial()
    if (!s) throw new Error('Web Serial is not available in this browser')
    const deadline = Date.now() + timeoutMs
    await new Promise((r) => setTimeout(r, 1500))
    while (Date.now() < deadline) {
      for (const port of await s.getPorts()) {
        const info = port.getInfo()
        if (info.usbVendorId !== ids.usbVendorId || info.usbProductId !== ids.usbProductId) continue
        try { return await SerialConnection.open(port) } catch { /* not ready yet */ }
      }
      await new Promise((r) => setTimeout(r, 700))
    }
    throw new Error('reconnect timeout')
  }

  get ids() { return this.port.getInfo() }

  private static async open(port: SerialPortLike): Promise<SerialConnection> {
    // The default 255-byte receive buffer overruns on a 2 KB Blackbox block when the computer is busy.
    await port.open({ baudRate: 115200, bufferSize: 1 << 20 })
    const conn = new SerialConnection(port)
    port.addEventListener('disconnect', () => { conn.closed = true; conn.onDisconnect() })
    conn.writer = port.writable!.getWriter()
    conn.readLoop()
    return conn
  }

  private async readLoop() {
    // A slow computer can overrun the receive buffer (BufferOverrunError) or see a framing error: the stream
    // errors but the port stays open with a fresh readable, so reading carries on. Stopping here froze every
    // later reply until the drone was reconnected.
    while (!this.closed && this.port.readable) {
      this.reader = this.port.readable.getReader()
      try {
        for (;;) {
          const { value, done } = await this.reader.read()
          if (done) return
          if (value) this.listener(value)
        }
      } catch {
        // Lost bytes are re-asked by the MSP client; a vanished port ends the loop (readable becomes null).
      } finally {
        this.reader.releaseLock()
      }
    }
  }

  onData(listener: (chunk: Uint8Array) => void) { this.listener = listener }

  async write(data: Uint8Array) {
    if (this.closed || !this.writer) throw new Error('port closed')
    await this.writer.write(data)
  }

  async close() {
    if (this.closed) return
    this.closed = true
    try { await this.reader?.cancel() } catch { /* already gone */ }
    try { this.writer?.releaseLock() } catch { /* already released */ }
    try { await this.port.close() } catch { /* already closed */ }
  }
}
