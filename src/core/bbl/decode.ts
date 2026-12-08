// Our own Blackbox log reader, written from the format description (Blackbox-Internals.md, betaflight.com docs)
// and from how the Betaflight firmware writes the log (src/main/blackbox/blackbox_encoding.c, blackbox.c),
// not from any other decoder.
//
// A file holds one or more recordings. Each starts with the product line, then `H name:value` header lines that
// describe the frame types (field names, predictors, encodings), then frames: a type letter and its fields.
// Main frames: I (stands alone) and P (differences from the frames before). S slow, G GPS, H GPS home, E events.

export const START_MARKER = 'H Product:Blackbox flight data recorder by Nicholas Sherlock\n'
const MARKER_BYTES = new TextEncoder().encode(START_MARKER)

export type FrameType = 'I' | 'P' | 'S' | 'G' | 'H'

export interface FrameDef {
  names: string[]
  signed: boolean[]
  predictor: number[]
  encoding: number[]
  index: Record<string, number>
}

export interface Header {
  /** Header lines as written, name → value text. */
  lines: Record<string, string>
  /** Header lines in order (a name can repeat in old logs; the last one wins in `lines`). */
  order: [string, string][]
  defs: Partial<Record<FrameType, FrameDef>>
  dataVersion: number
  iInterval: number
  /** P frames are logged for `pNum` out of every `pDenom` loop iterations. */
  pNum: number
  pDenom: number
  minthrottle: number
  minmotor: number
  vbatref: number
  /** Byte offset where the frames start. */
  dataStart: number
}

/** Byte offsets of every recording's start marker, then the file length. */
export function logStarts(bytes: Uint8Array): number[] {
  const out: number[] = []
  const first = MARKER_BYTES[0], len = MARKER_BYTES.length
  outer: for (let i = 0; i + len <= bytes.length; i++) {
    if (bytes[i] !== first) continue
    for (let k = 1; k < len; k++) if (bytes[i + k] !== MARKER_BYTES[k]) continue outer
    out.push(i)
    i += len - 1
  }
  out.push(bytes.length)
  return out
}

const latin1 = (bytes: Uint8Array, from: number, to: number) => {
  let s = ''
  for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i])
  return s
}

const list = (v: string | undefined) => (v === undefined || v === '' ? [] : v.split(','))

/** Reads the header lines of the recording that starts at `start` (they end where a line does not begin with `H `). */
export function readHeader(bytes: Uint8Array, start: number, end: number): Header {
  const lines: Record<string, string> = {}
  const order: [string, string][] = []
  let pos = start
  while (pos < end && bytes[pos] === 0x48 /* H */ && bytes[pos + 1] === 0x20) {
    let eol = pos, binary = false
    while (eol < end && bytes[eol] !== 0x0a) {
      const c = bytes[eol]
      if (c < 0x20 && c !== 0x09 && c !== 0x0d) binary = true
      eol++
    }
    // A header line cut off by the recorder runs straight into frame bytes: the header ends there and the
    // frames are read from this line's start (they would be swallowed up to the next newline otherwise).
    if (binary) break
    const text = latin1(bytes, pos + 2, eol)
    const colon = text.indexOf(':')
    if (colon > 0) {
      const name = text.slice(0, colon), value = text.slice(colon + 1)
      lines[name] = value
      order.push([name, value])
    }
    pos = eol + 1
  }
  const defs: Header['defs'] = {}
  for (const t of ['I', 'P', 'S', 'G', 'H'] as FrameType[]) {
    // P frames use the I frame's names (and signedness) when they have no names of their own.
    const names = list(lines[`Field ${t} name`] ?? (t === 'P' ? lines['Field I name'] : undefined))
    if (!names.length) continue
    const signedText = list(lines[`Field ${t} signed`] ?? (t === 'P' ? lines['Field I signed'] : undefined))
    const nums = (key: string) => list(lines[`Field ${t} ${key}`]).map((x) => Number(x))
    const index: Record<string, number> = {}
    names.forEach((n, i) => { index[n] = i })
    defs[t] = {
      names,
      signed: names.map((_, i) => signedText[i] === '1'),
      predictor: names.map((_, i) => nums('predictor')[i] ?? 0),
      encoding: names.map((_, i) => nums('encoding')[i] ?? 0),
      index,
    }
  }
  const num = (name: string, fallback: number) => {
    const v = Number.parseInt(lines[name] ?? '', 10)
    return Number.isFinite(v) ? v : fallback
  }
  // "P interval" is a fraction "1/2" in older logs, a plain count of loop iterations in newer Betaflight.
  let pNum = 1, pDenom = 1
  const p = lines['P interval']
  if (p !== undefined) {
    const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(p)
    if (m) { pNum = Number(m[1]); pDenom = Number(m[2]) } else { const d = Number.parseInt(p, 10); if (d > 0) pDenom = d }
  }
  const motorOutput = list(lines.motorOutput).map((x) => Number.parseInt(x, 10))
  return {
    lines, order, defs,
    dataVersion: num('Data version', 1),
    iInterval: Math.max(1, num('I interval', 32)),
    pNum: Math.max(1, pNum),
    pDenom: Math.max(1, pDenom),
    minthrottle: num('minthrottle', 1150),
    minmotor: Number.isFinite(motorOutput[0]) ? motorOutput[0] : num('minthrottle', 1150),
    vbatref: num('vbatref', 0),
    dataStart: pos,
  }
}

/** Byte reader over one recording. Reads past `end` return 0 and set `eof`. */
class Reader {
  pos: number
  eof = false
  private readonly bytes: Uint8Array
  readonly end: number
  constructor(bytes: Uint8Array, start: number, end: number) { this.bytes = bytes; this.pos = start; this.end = end }
  byte(): number {
    if (this.pos >= this.end) { this.eof = true; return 0 }
    return this.bytes[this.pos++]
  }
  peek(): number { return this.pos < this.end ? this.bytes[this.pos] : -1 }
  unsignedVB(): number {
    let result = 0
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte()
      result += (b & 0x7f) * 2 ** shift
      if (!(b & 0x80)) return result >>> 0
      if (this.eof) return 0
    }
    return 0 // more than five bytes: corrupt
  }
  signedVB(): number {
    const u = this.unsignedVB()
    return (u >>> 1) ^ -(u & 1)
  }
  /** Sign-extend the low `bits` of `v`. */
  static signExtend(v: number, bits: number): number {
    const shift = 32 - bits
    return (v << shift) >> shift
  }
  tag2_3s32(out: number[]): void {
    const lead = this.byte()
    switch (lead >> 6) {
      case 0: // 2 bits each
        out.push(Reader.signExtend(lead >> 4, 2), Reader.signExtend(lead >> 2, 2), Reader.signExtend(lead, 2))
        break
      case 1: { // 4 bits each
        const b = this.byte()
        out.push(Reader.signExtend(lead, 4), Reader.signExtend(b >> 4, 4), Reader.signExtend(b, 4))
        break
      }
      case 2: // 6 bits each
        out.push(Reader.signExtend(lead, 6), Reader.signExtend(this.byte(), 6), Reader.signExtend(this.byte(), 6))
        break
      default: { // 1–4 bytes each, sizes in the low 6 bits of the lead byte
        let sizes = lead
        for (let k = 0; k < 3; k++, sizes >>= 2) out.push(this.sizedInt((sizes & 3) + 1))
      }
    }
  }
  tag2_3sVariable(out: number[]): void {
    const lead = this.byte()
    switch (lead >> 6) {
      case 0:
        out.push(Reader.signExtend(lead >> 4, 2), Reader.signExtend(lead >> 2, 2), Reader.signExtend(lead, 2))
        break
      case 1: { // 5, 5, 4 bits: ss11 1112 2222 3333
        const b = this.byte()
        out.push(Reader.signExtend(lead >> 1, 5), Reader.signExtend(((lead & 1) << 4) | (b >> 4), 5), Reader.signExtend(b, 4))
        break
      }
      case 2: { // 8, 7, 7 bits: ss11 1111 1122 2222 2333 3333
        const b1 = this.byte(), b2 = this.byte()
        out.push(Reader.signExtend(((lead & 0x3f) << 2) | (b1 >> 6), 8), Reader.signExtend(((b1 & 0x3f) << 1) | (b2 >> 7), 7), Reader.signExtend(b2, 7))
        break
      }
      default: {
        let sizes = lead
        for (let k = 0; k < 3; k++, sizes >>= 2) out.push(this.sizedInt((sizes & 3) + 1))
      }
    }
  }
  /** Little-endian signed integer of 1–4 bytes. */
  private sizedInt(n: number): number {
    let v = 0
    for (let k = 0; k < n; k++) v |= this.byte() << (8 * k)
    return n === 4 ? v | 0 : Reader.signExtend(v, 8 * n)
  }
  tag8_4s16(out: number[], version: number): void {
    const selector = this.byte()
    // Nibble stream: values start on the high nibble of a byte.
    let buffer = 0, half = false
    const nibble = () => {
      if (half) { half = false; return buffer & 0x0f }
      buffer = this.byte(); half = true
      return buffer >> 4
    }
    for (let k = 0, sel = selector; k < 4; k++, sel >>= 2) {
      switch (sel & 3) {
        case 0: out.push(0); break
        case 1: out.push(Reader.signExtend(nibble(), 4)); break
        case 2: out.push(Reader.signExtend((nibble() << 4) | nibble(), 8)); break
        default: out.push(Reader.signExtend((nibble() << 12) | (nibble() << 8) | (nibble() << 4) | nibble(), 16))
      }
    }
    void version
  }
  tag8_8svb(out: number[], count: number): void {
    if (count === 1) { out.push(this.signedVB()); return }
    const header = this.byte()
    for (let k = 0; k < count; k++) out.push(header & (1 << k) ? this.signedVB() : 0)
  }
  /** Bytes until a zero byte (or `max`), as text. */
  string(max: number): string {
    let s = ''
    for (let k = 0; k < max; k++) {
      const b = this.byte()
      if (b === 0 || this.eof) break
      s += String.fromCharCode(b)
    }
    return s
  }
}

// Encodings (firmware blackbox_fielddefs.h).
const SIGNED_VB = 0, UNSIGNED_VB = 1, NEG_14BIT = 3, TAG8_8SVB = 6, TAG2_3S32 = 7, TAG8_4S16 = 8, NULL = 9, TAG2_3SVARIABLE = 10
// Predictors.
const P_ZERO = 0, P_PREVIOUS = 1, P_STRAIGHT_LINE = 2, P_AVERAGE_2 = 3, P_MINTHROTTLE = 4, P_MOTOR_0 = 5, P_INC = 6,
  P_HOME_COORD = 7, P_1500 = 8, P_VBATREF = 9, P_LAST_MAIN_TIME = 10, P_MINMOTOR = 11

/** Raw (before prediction) values of every field of a frame, in order, following the grouped encodings. */
function readRaw(r: Reader, def: FrameDef, version: number): number[] {
  const out: number[] = []
  const enc = def.encoding, n = enc.length
  for (let i = 0; i < n;) {
    const e = enc[i]
    // Grouped encodings cover the next fields with the same encoding: 8, 3 and 4 at most.
    const group = (max: number) => { let k = 0; while (k < max && i + k < n && enc[i + k] === e) k++; return k }
    switch (e) {
      case SIGNED_VB: out.push(r.signedVB()); i++; break
      case UNSIGNED_VB: out.push(r.unsignedVB()); i++; break
      case NEG_14BIT: out.push(-Reader.signExtend(r.unsignedVB(), 14)); i++; break
      case NULL: out.push(0); i++; break
      case TAG8_8SVB: { const k = group(8); r.tag8_8svb(out, k); i += k; break }
      case TAG2_3S32: { r.tag2_3s32(out); i += 3; break }
      case TAG2_3SVARIABLE: { r.tag2_3sVariable(out); i += 3; break }
      case TAG8_4S16: { r.tag8_4s16(out, version); i += 4; break }
      default: throw new Error(`unknown encoding ${e}`)
    }
  }
  out.length = n
  return out
}

export interface FrameEvent {
  type: number
  /** Decoded payload: sync beep time, flight mode flags, disarm reason, resume iteration/time, … */
  data: Record<string, number>
}

export interface DecodeStats {
  /** Frames per type: valid ones and ones thrown away as damaged. */
  frames: Partial<Record<FrameType | 'E', { valid: number; corrupt: number }>>
  /** P frames passed over after damage, waiting for the next I frame (lost, but not damaged themselves). */
  skipped: number
  /** The recording ended with the firmware's end-of-log event. */
  endMarker: boolean
}

export interface DecodeCallbacks {
  /** A main (I/P), slow (S), GPS (G) or home (H) frame with its final values; `valid` false for a damaged one. */
  frame?: (type: FrameType, values: number[], valid: boolean) => void
  event?: (e: FrameEvent) => void
}

const TYPES = new Set([0x49, 0x50, 0x53, 0x47, 0x48, 0x45]) // I P S G H E

/** Iterations between two logged main frames are skipped by the logging rate (header "P interval"). */
function loggedIteration(h: Header, iteration: number): boolean {
  const k = iteration % h.iInterval
  return k === 0 || (k + h.pNum - 1) % h.pDenom < h.pNum
}

/** Unreasonable forward jumps of a main frame (beyond them it is damaged). */
const MAX_ITERATION_JUMP = 5000
/** No frame the firmware writes is this long; a longer one is damage that happened to decode. */
const MAX_FRAME_BYTES = 256
const MAX_TIME_JUMP_US = 10_000_000

/**
 * Decodes the frames of one recording. Damaged frames are found the way the format intends: after a frame the
 * next byte must start a frame (or the data must end); main frames must not run backwards or jump far ahead.
 */
export function decodeFrames(bytes: Uint8Array, h: Header, end: number, cb: DecodeCallbacks = {}): DecodeStats {
  const r = new Reader(bytes, h.dataStart, end)
  const stats: DecodeStats = { frames: {}, skipped: 0, endMarker: false }
  const count = (t: FrameType | 'E', valid: boolean) => {
    const s = (stats.frames[t] ??= { valid: 0, corrupt: 0 })
    if (valid) s.valid++; else s.corrupt++
  }
  const I = h.defs.I, P = h.defs.P ?? h.defs.I
  const iIter = I?.index.loopIteration ?? -1, iTime = I?.index.time ?? -1
  const motor0 = I?.index['motor[0]'] ?? -1
  // Main frame history: the last two valid main frames (P frames are predicted from them).
  let prev: number[] | null = null, prev2: number[] | null = null
  let mainValid = false // false after damage until the next good I frame
  let lastMainTime = 0
  let lastIteration = -1, lastTime = -1
  let gpsHome: number[] | null = null, gpsPrev: number[] | null = null
  const homeIndex = h.defs.H ? [h.defs.H.index['GPS_home[0]'] ?? 0, h.defs.H.index['GPS_home[1]'] ?? 1] : [0, 1]

  const finalize = (def: FrameDef, raw: number[], type: FrameType, history: [number[] | null, number[] | null], skipped: number) => {
    const out = new Array<number>(raw.length)
    const [p1, p2] = history
    for (let i = 0; i < raw.length; i++) {
      let pred = 0
      switch (def.predictor[i]) {
        case P_ZERO: break
        case P_PREVIOUS: pred = p1 ? p1[i] : 0; break
        case P_STRAIGHT_LINE: pred = p1 && p2 ? 2 * p1[i] - p2[i] : p1 ? p1[i] : 0; break
        case P_AVERAGE_2: pred = p1 && p2 ? Math.trunc((p1[i] + p2[i]) / 2) : p1 ? p1[i] : 0; break
        case P_MINTHROTTLE: pred = h.minthrottle; break
        case P_MOTOR_0: pred = motor0 >= 0 && motor0 < i ? out[motor0] : 0; break
        case P_INC: pred = (p1 ? p1[i] : 0) + 1 + skipped; break
        case P_HOME_COORD: {
          const k = /\[1\]$/.test(def.names[i]) ? 1 : 0
          pred = gpsHome ? gpsHome[homeIndex[k]] : 0
          break
        }
        case P_1500: pred = 1500; break
        case P_VBATREF: pred = h.vbatref; break
        case P_LAST_MAIN_TIME: pred = lastMainTime; break
        case P_MINMOTOR: pred = h.minmotor; break
        default: throw new Error(`unknown predictor ${def.predictor[i]}`)
      }
      const v = raw[i] + pred
      // Signed fields are 32-bit integers on the flight controller. Unsigned ones (time, throttle, motors) wrap
      // only past 2^32; a negative result is damage and stays visibly negative rather than becoming ~4·10^9.
      out[i] = def.signed[i] ? v | 0 : v >= 4294967296 ? v - 4294967296 : v
    }
    void type
    return out
  }

  /** After a frame: the next byte must begin a frame, or the data must end. */
  const nextIsFrame = () => { const b = r.peek(); return b === -1 || TYPES.has(b) }

  while (r.pos < end) {
    const start = r.pos
    const t = r.byte()
    try {
      if (t === 0x45) { // E: event
        const type = r.byte()
        const data: Record<string, number> = {}
        let ok = true
        switch (type) {
          case 0: data.time = r.unsignedVB(); break
          case 13: {
            const fn = r.byte()
            data.function = fn
            if (fn & 128) { const v = new DataView(new ArrayBuffer(4)); for (let k = 0; k < 4; k++) v.setUint8(k, r.byte()); data.value = v.getFloat32(0, true) } else data.value = r.signedVB()
            break
          }
          case 14: data.iteration = r.unsignedVB(); data.time = r.unsignedVB(); break
          case 15: data.reason = r.unsignedVB(); break
          case 30: data.flags = r.unsignedVB(); data.lastFlags = r.unsignedVB(); break
          case 255: {
            const text = r.string(12)
            if (text === 'End of log') { stats.endMarker = true; count('E', true); cb.event?.({ type, data }); return stats }
            ok = false
            break
          }
          default: ok = false
        }
        if (ok && !r.eof && nextIsFrame()) {
          count('E', true)
          if (type === 14) { lastIteration = data.iteration; lastTime = data.time }
          cb.event?.({ type, data })
        } else { count('E', false); r.pos = start + 1 }
        continue
      }
      if (t === 0x49 || t === 0x50) { // I / P: main frames
        const isI = t === 0x49, def = isI ? I : P
        if (!def || (!isI && (!mainValid || !prev))) {
          // A P frame with nothing to predict from (after damage, until the next I frame): skip its bytes if they
          // decode. It is lost, but not itself damaged, so it is counted apart from the damaged ones.
          if (def) readRaw(r, def, h.dataVersion)
          if (def && nextIsFrame()) stats.skipped++
          else { count(isI ? 'I' : 'P', false); r.pos = start + 1 }
          continue
        }
        let skipped = 0
        if (!isI && prev && iIter >= 0) {
          let it = prev[iIter] + 1
          while (!loggedIteration(h, it) && skipped < h.iInterval) { skipped++; it++ }
        }
        const raw = readRaw(r, def, h.dataVersion)
        const values = finalize(def, raw, t === 0x49 ? 'I' : 'P', isI ? [null, null] : [prev, prev2], skipped)
        let valid = !r.eof && r.pos - start <= MAX_FRAME_BYTES && nextIsFrame()
        if (valid && iIter >= 0 && iTime >= 0) {
          const it = values[iIter], tm = values[iTime]
          if (lastIteration >= 0 && (it < lastIteration || it > lastIteration + MAX_ITERATION_JUMP)) valid = false
          if (lastTime >= 0 && (tm < lastTime || tm > lastTime + MAX_TIME_JUMP_US)) valid = false
        }
        if (valid) {
          if (isI) { prev2 = values; prev = values } else { prev2 = prev; prev = values }
          mainValid = true
          if (iIter >= 0) lastIteration = values[iIter]
          if (iTime >= 0) { lastTime = values[iTime]; lastMainTime = values[iTime] }
          count(isI ? 'I' : 'P', true)
          cb.frame?.(isI ? 'I' : 'P', values, true)
        } else {
          mainValid = false
          count(isI ? 'I' : 'P', false)
          cb.frame?.(isI ? 'I' : 'P', values, false)
          r.pos = start + 1
        }
        continue
      }
      if (t === 0x53 || t === 0x47 || t === 0x48) { // S slow, G GPS, H GPS home
        const type: FrameType = t === 0x53 ? 'S' : t === 0x47 ? 'G' : 'H'
        const def = h.defs[type]
        if (!def) { count(type, false); r.pos = start + 1; continue }
        const raw = readRaw(r, def, h.dataVersion)
        const values = finalize(def, raw, type, type === 'G' ? [gpsPrev, null] : [null, null], 0)
        const valid = !r.eof && r.pos - start <= MAX_FRAME_BYTES && nextIsFrame()
        if (valid) {
          if (type === 'H') gpsHome = values
          if (type === 'G') gpsPrev = values
          count(type, true)
          cb.frame?.(type, values, true)
        } else { count(type, false); r.pos = start + 1 }
        continue
      }
      // Not a frame start: resynchronise on the next byte.
    } catch {
      r.pos = start + 1
    }
  }
  return stats
}
