import { describe, expect, it } from 'vitest'
import { downloadFlash, eraseFlash, readInfo } from './fc'
import { encodeRequest, MSP, MspClient, MspParser, type Transport } from './msp'

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16))

// Replies recorded from the real 3.5" (SpeedyBee F405 Mini, BF 2026.6.1) on 30.10.2026.
const RECORDED: Record<number, string> = {
  1: '000130', 2: '4254464c', 3: '1a060108323032362e362e31',
  4: '46343035000002410953544d33324634303511535045454459424545463430354d494e4904535042450000000000000000000000000000000000000000000000000000000000000000fe01401f000000000101',
  5: '536570202034203230323630393a34313a303736646263343231011015402640174020402240254027202b20',
  160: '3c0034000a51343033393530', 101: 'f80000002300020000000024000000001e84001004003800040300',
  70: '03800000000000800000008000', 79: '0000000000000000000000', 80: '0101010180000000000000',
  131: '0000d007e803040e0100', 112: '44872944872e3e7d00324b4b280000',
}

function reply(cmd: number, payload: Uint8Array, error = false): Uint8Array {
  const jumbo = payload.length >= 255
  const header = jumbo ? [0x24, 0x4d, error ? 0x21 : 0x3e, 255, cmd, payload.length & 255, payload.length >> 8] : [0x24, 0x4d, error ? 0x21 : 0x3e, payload.length, cmd]
  const out = new Uint8Array(header.length + payload.length + 1)
  out.set(header); out.set(payload, header.length)
  let ck = 0
  for (let k = 3; k < out.length - 1; k++) ck ^= out[k]
  out[out.length - 1] = ck
  return out
}

/** Simulated FC: answers recorded replies and serves flash reads from a buffer, delivering bytes in small chunks. */
class FakeFc implements Transport {
  listener: (c: Uint8Array) => void = () => {}
  flash: Uint8Array
  writes: Uint8Array[] = []
  dropNext = 0
  /** Lossy USB link: a seeded share of replies lose one 61-byte piece, some arrive late. */
  lossy: { rng: () => number; lose: number; late: number } | null = null
  simulateFlash: boolean
  /** Erase like a slow chip: the FC answers the erase command only after the erase (here: never in time). */
  slowErase = false
  /** Without a size the recorded DATAFLASH_SUMMARY is returned. */
  constructor(flashSize?: number) {
    this.simulateFlash = flashSize !== undefined
    this.flash = Uint8Array.from({ length: flashSize ?? 0 }, (_, i) => (i * 7 + 3) & 255)
  }
  onData(l: (c: Uint8Array) => void) { this.listener = l }
  async write(data: Uint8Array) {
    this.writes.push(data)
    const cmd = data[4], payload = data.subarray(5, 5 + data[3])
    let out: Uint8Array
    if (cmd === 72) {
      this.flash = new Uint8Array(0)
      if (!this.slowErase) this.send(reply(cmd, new Uint8Array()))
      return
    }
    if (cmd === MSP.DATAFLASH_SUMMARY && this.simulateFlash) {
      out = new Uint8Array(13); out[0] = 3
      new DataView(out.buffer).setUint32(5, 8 << 20, true); new DataView(out.buffer).setUint32(9, this.flash.length, true)
    } else if (cmd === MSP.DATAFLASH_READ) {
      const v = new DataView(payload.buffer, payload.byteOffset)
      const addr = v.getUint32(0, true), size = Math.min(v.getUint16(4, true), this.flash.length - addr)
      out = new Uint8Array(7 + size)
      new DataView(out.buffer).setUint32(0, addr, true); new DataView(out.buffer).setUint16(4, size, true)
      out.set(this.flash.subarray(addr, addr + size), 7)
    } else if (RECORDED[cmd]) out = hex(RECORDED[cmd])
    else { this.send(reply(cmd, new Uint8Array(), true)); return }
    if (this.dropNext > 0) { this.dropNext--; return }
    this.send(reply(cmd, out))
  }
  private send(frame: Uint8Array) {
    const pieces: Uint8Array[] = []
    for (let i = 0; i < frame.length; i += 61) pieces.push(frame.subarray(i, i + 61))
    const l = this.lossy
    if (l && l.rng() < l.lose) pieces.splice(Math.floor(l.rng() * pieces.length), 1)
    const deliver = () => pieces.forEach((c) => this.listener(c))
    if (l && l.rng() < l.late) setTimeout(deliver, 450 + l.rng() * 900)
    else queueMicrotask(deliver)
  }
}

describe('MSP framing', () => {
  it('encodes a request with checksum', () => {
    expect(Array.from(encodeRequest(MSP.API_VERSION))).toEqual([0x24, 0x4d, 0x3c, 0, 1, 1])
  })

  it('refuses commands outside the read-only list', () => {
    expect(() => encodeRequest(68)).toThrow() // MSP_REBOOT
    expect(() => encodeRequest(72)).toThrow() // MSP_DATAFLASH_ERASE
    expect(() => encodeRequest(202)).toThrow() // MSP_SET_PID
  })

  it('parses split, jumbo and garbage-prefixed frames', () => {
    const parser = new MspParser()
    const big = Uint8Array.from({ length: 2055 }, (_, i) => i & 255)
    const stream = new Uint8Array([1, 2, 3, ...reply(71, big), ...reply(1, hex('000130'))])
    const frames = []
    for (let i = 0; i < stream.length; i += 100) frames.push(...parser.feed(stream.subarray(i, i + 100)))
    expect(frames.map((f) => f.cmd)).toEqual([71, 1])
    expect(frames[0].payload).toEqual(big)
  })

  it('does not wait for a fake 64 KB frame inside log data', () => {
    const fake = new Uint8Array([0x24, 0x4d, 0x3e, 255, 71, 0xff, 0xff, 9, 9, 9])
    expect(new MspParser().feed(new Uint8Array([...fake, ...reply(1, hex('000130'))])).map((f) => f.cmd)).toEqual([1])
  })

  it('skips frames with a bad checksum', () => {
    const bad = reply(1, hex('000130')); bad[bad.length - 1] ^= 0xff
    expect(new MspParser().feed(new Uint8Array([...bad, ...reply(2, hex('4254464c'))])).map((f) => f.cmd)).toEqual([2])
  })
})

describe('flight controller queries', () => {
  it('reads identity and config from recorded replies', async () => {
    const info = await readInfo(new MspClient(new FakeFc()))
    expect(info).toMatchObject({
      api: '1.48', variant: 'BTFL', firmware: '2026.6.1', boardId: 'F405', boardName: 'SPEEDYBEEF405MINI', manufacturer: 'SPBE',
      gitRevision: '6dbc421', uid: '3C0034000A51343033393530', pidLoopHz: 4032, armed: false,
      motors: { count: 4, poles: 14, dshotTelemetry: true },
      pid: { roll: { p: 68, i: 135, d: 41 }, pitch: { p: 68, i: 135, d: 46 }, yaw: { p: 62, i: 125, d: 0 } },
      blackbox: { device: 'flash', rate: '1/1' },
      flash: { supported: true, ready: true, totalBytes: 8388608, usedBytes: 8388608 },
    })
  })

  it('erases flash even when the FC answers the erase command late', async () => {
    for (const slow of [false, true]) {
      const fc = new FakeFc(4096)
      fc.slowErase = slow
      const waits: number[] = []
      await eraseFlash(new MspClient(fc), (s) => waits.push(s), 10, 60)
      expect(fc.flash.length).toBe(0)
      expect(waits.length).toBeGreaterThan(0)
    }
  })

  it('downloads flash exactly and never sends erase', async () => {
    const fc = new FakeFc(10_000)
    const progress: number[] = []
    const data = await downloadFlash(new MspClient(fc), (d) => progress.push(d))
    expect(data).toEqual(fc.flash)
    expect(progress.at(-1)).toBe(10_000)
    expect(fc.writes.every((w) => w[4] !== 72)).toBe(true)
  })

  it('retries a lost reply without corrupting the data', async () => {
    const fc = new FakeFc(6000)
    fc.dropNext = 1
    const client = new MspClient(fc)
    const data = await downloadFlash(client, () => {})
    expect(data).toEqual(fc.flash)
  }, 10_000)

  it('finishes over a lossy, slow link with «$M>» inside the log data', async () => {
    let seed = 7
    const rng = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    const fc = new FakeFc(60_000)
    // Fake jumbo headers in the flash, as real Blackbox bytes can contain.
    for (let a = 100; a < fc.flash.length - 8; a += 1500) fc.flash.set([0x24, 0x4d, 0x3e, 255, 71, 0xff, 0xff], a)
    fc.lossy = { rng, lose: 0.2, late: 0.15 }
    const data = await downloadFlash(new MspClient(fc), () => {})
    expect(data).toEqual(fc.flash)
  }, 60_000)
})
