import { describe, expect, it } from 'vitest'
import { decodeFrames, logStarts, readHeader, START_MARKER } from './decode'
import { settingsOf } from './settings'

// A writer that packs values the way the Betaflight firmware does (blackbox_encoding.c), to build test logs.
class Writer {
  bytes: number[] = []
  byte(b: number) { this.bytes.push(b & 0xff) }
  text(s: string) { for (const c of s) this.byte(c.charCodeAt(0)) }
  uvb(v: number) { v >>>= 0; while (v > 127) { this.byte(v | 0x80); v >>>= 7 } this.byte(v) }
  svb(v: number) { this.uvb((v << 1) ^ (v >> 31)) }
  tag2_3s32(v: number[]) {
    let sel = 0
    for (const x of v) {
      if (x >= 32 || x < -32) { sel = 3; break }
      if (x >= 8 || x < -8) sel = Math.max(sel, 2); else if (x >= 2 || x < -2) sel = Math.max(sel, 1)
    }
    if (sel === 0) this.byte((sel << 6) | ((v[0] & 3) << 4) | ((v[1] & 3) << 2) | (v[2] & 3))
    else if (sel === 1) { this.byte((sel << 6) | (v[0] & 0x0f)); this.byte((v[1] << 4) | (v[2] & 0x0f)) }
    else if (sel === 2) { this.byte((sel << 6) | (v[0] & 0x3f)); this.byte(v[1]); this.byte(v[2]) }
    else this.sized(sel, v)
  }
  tag2_3sVariable(v: number[]) {
    let sel = 0
    if (v[0] >= 256 || v[0] < -256 || v[1] >= 128 || v[1] < -128 || v[2] >= 128 || v[2] < -128) sel = 3
    else if (v[0] >= 16 || v[0] < -16 || v[1] >= 16 || v[1] < -16 || v[2] >= 8 || v[2] < -8) sel = 2
    else if (v[0] >= 2 || v[0] < -2 || v[1] >= 2 || v[1] < -2 || v[2] >= 2 || v[2] < -2) sel = 1
    if (sel === 0) this.byte(((v[0] & 3) << 4) | ((v[1] & 3) << 2) | (v[2] & 3))
    else if (sel === 1) { this.byte((1 << 6) | ((v[0] & 0x1f) << 1) | ((v[1] & 0x1f) >> 4)); this.byte(((v[1] & 0x0f) << 4) | (v[2] & 0x0f)) }
    else if (sel === 2) { this.byte((2 << 6) | ((v[0] & 0xff) >> 2)); this.byte(((v[0] & 3) << 6) | ((v[1] & 0x7f) >> 1)); this.byte(((v[1] & 1) << 7) | (v[2] & 0x7f)) }
    else this.sized(3, v)
  }
  private sized(sel: number, v: number[]) {
    let s2 = 0
    for (let x = 2; x >= 0; x--) {
      s2 <<= 2
      const a = v[x]
      s2 |= a < 128 && a >= -128 ? 0 : a < 32768 && a >= -32768 ? 1 : a < 8388608 && a >= -8388608 ? 2 : 3
    }
    this.byte((sel << 6) | s2)
    for (let x = 0; x < 3; x++, s2 >>= 2) for (let k = 0; k <= (s2 & 3); k++) this.byte(v[x] >> (8 * k))
  }
  tag8_4s16(v: number[]) {
    let sel = 0
    for (let x = 3; x >= 0; x--) { sel <<= 2; const a = v[x]; sel |= a === 0 ? 0 : a < 8 && a >= -8 ? 1 : a < 128 && a >= -128 ? 2 : 3 }
    this.byte(sel)
    let half = false, buf = 0
    for (let x = 0; x < 4; x++, sel >>= 2) {
      const a = v[x]
      switch (sel & 3) {
        case 1: if (!half) { buf = a << 4; half = true } else { this.byte(buf | (a & 0x0f)); half = false } break
        case 2: if (!half) this.byte(a); else { this.byte(buf | ((a >> 4) & 0x0f)); buf = a << 4 } break
        case 3: if (!half) { this.byte(a >> 8); this.byte(a) } else { this.byte(buf | ((a >> 12) & 0x0f)); this.byte(a >> 4); buf = a << 4 } break
      }
    }
    if (half) this.byte(buf)
  }
  tag8_8svb(v: number[]) {
    if (v.length === 1) return this.svb(v[0])
    let h = 0
    for (let i = v.length - 1; i >= 0; i--) { h <<= 1; if (v[i] !== 0) h |= 1 }
    this.byte(h)
    for (const x of v) if (x !== 0) this.svb(x)
  }
}

const rand = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }

/** A value of a size that exercises every branch of the encoders. */
function value(r: () => number): number {
  const scale = [1, 3, 9, 40, 200, 3000, 70000, 9e6, 2e9][Math.floor(r() * 9)]
  return Math.round((r() * 2 - 1) * scale) | 0
}

function header(lines: string[]): string {
  return START_MARKER + lines.map((l) => `H ${l}\n`).join('')
}

describe('own Blackbox reader', () => {
  it('unpacks every field encoding the firmware writes (random values, round trip)', () => {
    // I frames: loopIteration, time (unsigned VB), then 3 + 3 + 4 + 5 + 1 + 1 fields in the grouped encodings.
    const n = 2 + 3 + 3 + 4 + 5 + 1 + 1
    const names = ['loopIteration', 'time', ...Array.from({ length: n - 2 }, (_, i) => `f[${i}]`)]
    const enc = [1, 1, 7, 7, 7, 10, 10, 10, 8, 8, 8, 8, 6, 6, 6, 6, 6, 0, 3]
    const text = header([
      'Data version:2', 'I interval:1', 'P interval:1',
      `Field I name:${names.join(',')}`, `Field I signed:${names.map((_, i) => (i < 2 ? 0 : 1)).join(',')}`,
      `Field I predictor:${names.map(() => 0).join(',')}`, `Field I encoding:${enc.join(',')}`,
      `Field P predictor:${names.map((_, i) => (i === 0 ? 6 : 1)).join(',')}`, `Field P encoding:${names.map((_, i) => (i === 0 ? 9 : 0)).join(',')}`,
    ])
    const w = new Writer()
    w.text(text)
    const r = rand(7)
    const expected: number[][] = []
    for (let f = 0; f < 400; f++) {
      const v = names.map((_, i) => (i === 0 ? f : i === 1 ? 1000 + f * 125 : value(r)))
      v[18] = -Math.round(r() * 8000) // neg-14-bit: battery below the reference
      w.byte(0x49)
      w.uvb(v[0]); w.uvb(v[1])
      w.tag2_3s32(v.slice(2, 5)); w.tag2_3sVariable(v.slice(5, 8)); w.tag8_4s16(v.slice(8, 12).map((x) => Reader16(x)))
      w.tag8_8svb(v.slice(12, 17)); w.svb(v[17]); w.uvb((-v[18]) & 0x3fff)
      v.splice(8, 4, ...v.slice(8, 12).map(Reader16))
      v.splice(5, 3, ...packedVariable(v.slice(5, 8)))
      expected.push(v)
    }
    const bytes = Uint8Array.from(w.bytes)
    const h = readHeader(bytes, 0, bytes.length)
    const got: number[][] = []
    const stats = decodeFrames(bytes, h, bytes.length, { frame: (t, v, ok) => { if (t === 'I' && ok) got.push(v) } })
    expect(stats.frames.I).toEqual({ valid: 400, corrupt: 0 })
    const bad = got.flatMap((g, f) => g.map((x, i) => (x !== expected[f][i] ? `${f}:${i}:${expected[f][i]}->${x}` : '')).filter(Boolean))
    expect(bad.slice(0, 12)).toEqual([])
    expect(got).toEqual(expected)
  })

  it('predicts P frames from the frames before (previous, straight line, average, increment, skipped iterations)', () => {
    const text = header([
      'Data version:2', 'I interval:8', 'P interval:1/2', 'minthrottle:1070',
      'Field I name:loopIteration,time,gyro,motor[0],motor[1]', 'Field I signed:0,0,1,0,0',
      'Field I predictor:0,0,0,4,5', 'Field I encoding:1,1,0,1,0',
      'Field P predictor:6,2,3,1,1', 'Field P encoding:9,0,0,0,0',
    ])
    const w = new Writer()
    w.text(text)
    const rows: number[][] = []
    let prev: number[] | null = null, prev2: number[] | null = null
    for (let it = 0; it < 64; it++) {
      const k = it % 8
      const logged = k === 0 || (k + 1 - 1) % 2 < 1
      if (!logged) continue
      const v = [it, 5000 + it * 250 + (it % 3), Math.round(Math.sin(it) * 300), 1100 + it * 3, 1110 + it * 2]
      if (k === 0) {
        w.byte(0x49); w.uvb(v[0]); w.uvb(v[1]); w.svb(v[2]); w.uvb(v[3] - 1070); w.svb(v[4] - v[3])
      } else {
        w.byte(0x50)
        w.svb(v[1] - (2 * prev![1] - prev2![1]))
        w.svb(v[2] - Math.trunc((prev![2] + prev2![2]) / 2))
        w.svb(v[3] - prev![3]); w.svb(v[4] - prev![4])
      }
      prev2 = k === 0 ? v : prev; prev = v
      rows.push(v)
    }
    w.byte(0x45); w.byte(0xff); w.text('End of log'); w.byte(0)
    const bytes = Uint8Array.from(w.bytes)
    const got: number[][] = []
    const stats = decodeFrames(bytes, readHeader(bytes, 0, bytes.length), bytes.length, { frame: (_t, v, ok) => { if (ok) got.push(v) } })
    expect(got).toEqual(rows)
    expect(stats.endMarker).toBe(true)
  })

  it('throws damaged frames away and picks up again at the next I frame', () => {
    const text = header(['Data version:2', 'I interval:4', 'P interval:1', 'Field I name:loopIteration,time', 'Field I signed:0,0',
      'Field I predictor:0,0', 'Field I encoding:1,1', 'Field P predictor:6,2', 'Field P encoding:9,0'])
    const w = new Writer()
    w.text(text)
    for (let it = 0; it < 12; it++) {
      if (it % 4 === 0) { w.byte(0x49); w.uvb(it); w.uvb(1000 + it * 100) } else { w.byte(0x50); w.svb(0) }
      if (it === 5) w.byte(0x99) // a stray byte: frame 5 no longer ends where a frame starts
    }
    const bytes = Uint8Array.from(w.bytes)
    const its: number[] = []
    const stats = decodeFrames(bytes, readHeader(bytes, 0, bytes.length), bytes.length, { frame: (_t, v, ok) => { if (ok) its.push(v[0]) } })
    expect(its).toEqual([0, 1, 2, 3, 4, 8, 9, 10, 11])
    expect(stats.frames.P!.corrupt).toBeGreaterThan(0)
  })

  it('reads a frame type with a single field, and finds every recording in a file', () => {
    const one = header(['Data version:2', 'I interval:32', 'P interval:1/1', 'Field I name:loopIteration,time,gyroADC[0]', 'Field I signed:0,0,1',
      'Field I predictor:0,0,0', 'Field I encoding:1,1,0', 'Field P predictor:6,2,1', 'Field P encoding:9,0,0',
      'Field S name:flightModeFlags', 'Field S signed:0', 'Field S predictor:0', 'Field S encoding:1',
      'Firmware revision:Betaflight 4.5.1 (abc) STM32F7X2', 'rollPID:45,80,30', 'd_max:40,46,0', 'ff_weight:120,125,120', 'motor_idle:550'])
    const bytes = new TextEncoder().encode(one + one)
    const starts = logStarts(bytes)
    expect(starts).toEqual([0, one.length, bytes.length])
    const h = readHeader(bytes, 0, starts[1])
    expect(h.defs.S!.encoding).toEqual([1])
    expect(h.defs.S!.predictor).toEqual([0])
    expect(h.defs.I!.encoding).toEqual([1, 1, 0])
    const s = settingsOf(h)
    expect(s.firmwareVersion).toBe('4.5.1')
    expect(s.firmware).toBe('4.5')
    expect(s.rollPID).toEqual([45, 80, 30, 40, 120])
    expect(s.motor_idle).toBe(5.5)
    expect(s.frameIntervalPDenom).toBe(1)
  })
})

/**
 * What TAG2_3SVARIABLE keeps of three values. The firmware picks its 8-7-7-bit layout for values up to ±256 / ±128,
 * but 7 bits hold only ±64 (8 bits ±128): larger ones are cut to their low bits as written, so that is what a reader
 * must return.
 */
function packedVariable(v: number[]): number[] {
  const ext = (x: number, bits: number) => (x << (32 - bits)) >> (32 - bits)
  if (v[0] >= 256 || v[0] < -256 || v[1] >= 128 || v[1] < -128 || v[2] >= 128 || v[2] < -128) return v
  if (v[0] >= 16 || v[0] < -16 || v[1] >= 16 || v[1] < -16 || v[2] >= 8 || v[2] < -8) return [ext(v[0], 8), ext(v[1], 7), ext(v[2], 7)]
  return v
}

/** TAG8_4S16 carries 16-bit values: the writer keeps only the low 16 bits. */
function Reader16(x: number): number { return (x << 16) >> 16 }
