import { useEffect, useRef, useState } from 'react'
import type { ThrottleSpectrum } from '../core/spectrum'

const STOPS: [number, number, number][] = [
  [10, 15, 20], [13, 42, 51], [17, 112, 106], [62, 242, 200], [255, 210, 122], [255, 159, 28], [255, 244, 220],
]

function color(t: number): [number, number, number] {
  t = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0
  const s = t * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(s)), f = s - i
  return STOPS[i].map((a, k) => Math.round(a + (STOPS[i + 1][k] - a) * f)) as [number, number, number]
}

function percentile(values: number[], p: number): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0
}

/**
 * Average motor frequency per throttle band jumps where the band holds only a few moments of flight (a short
 * punch-out, a sagging battery). The line shows the trend: a moving average over neighbouring bands, never
 * falling as throttle rises.
 */
export function smoothMotorHz(motorHz: number[]): number[] {
  const avg = motorHz.map((v, b) => {
    if (!Number.isFinite(v)) return NaN
    const near = motorHz.slice(Math.max(0, b - 2), b + 3).filter(Number.isFinite)
    return near.reduce((a, x) => a + x, 0) / near.length
  })
  let top = -Infinity
  return avg.map((v) => (Number.isFinite(v) ? (top = Math.max(top, v)) : NaN))
}

/**
 * The motor line as a smooth curve: a quadratic in throttle fitted to the per-band averages, each band weighted by
 * how much of the flight it holds, so a band with a single short moment cannot bend it. Null with too few bands.
 */
export function motorCurve(throttle: number[], motorHz: number[], weight: number[]): { from: number; to: number; at: (thr: number) => number } | null {
  const pts = throttle.map((t, b) => [t, motorHz[b], weight[b]]).filter(([, hz, w]) => Number.isFinite(hz) && w > 0)
  if (pts.length < 2) return null
  const deg = pts.length >= 4 ? 2 : 1, size = deg + 1
  // Normal equations of the weighted least squares, solved by Gaussian elimination.
  const A = Array.from({ length: size }, () => new Array(size + 1).fill(0))
  for (const [t, hz, w] of pts) {
    const x = t / 100
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) A[r][c] += w * x ** (r + c)
      A[r][size] += w * hz * x ** r
    }
  }
  for (let c = 0; c < size; c++) {
    const p = A.slice(c).reduce((best, row, i) => (Math.abs(row[c]) > Math.abs(A[best][c]) ? c + i : best), c)
    ;[A[c], A[p]] = [A[p], A[c]]
    if (Math.abs(A[c][c]) < 1e-12) return null
    for (let r = 0; r < size; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let k = c; k <= size; k++) A[r][k] -= f * A[c][k]
    }
  }
  const coef = A.map((row, i) => row[size] / row[i])
  const at = (thr: number) => coef.reduce((s, k, i) => s + k * (thr / 100) ** i, 0)
  return { from: Math.min(...pts.map((p) => p[0])), to: Math.max(...pts.map((p) => p[0])), at }
}

/**
 * Neon colours of the motor line: for each colour of the heat map (STOPS, quiet → loud) its opposite on the colour
 * wheel at full strength — dark → icy white, teal → orange-red, green → pink, orange → blue, cream → violet — so
 * the line always stands out from what it lies on.
 */
const NEON: [number, number, number][] = [
  [225, 240, 255], [255, 110, 60], [255, 60, 90], [255, 50, 160], [70, 150, 255], [40, 120, 255], [130, 90, 255],
]

function neon(t: number): [number, number, number] {
  t = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0
  const s = t * (NEON.length - 1), i = Math.min(NEON.length - 2, Math.floor(s)), f = s - i
  return NEON[i].map((a, k) => Math.round(a + (NEON[i + 1][k] - a) * f)) as [number, number, number]
}

/** Moving average along the line, so the colour flows instead of flickering band to band. */
function smoothAlong(v: number[], half: number): number[] {
  return v.map((_, i) => {
    let sum = 0, n = 0
    for (let j = Math.max(0, i - half); j <= Math.min(v.length - 1, i + half); j++) if (Number.isFinite(v[j])) { sum += v[j]; n++ }
    return n ? sum / n : NaN
  })
}

interface Props {
  spec: ThrottleSpectrum
  maxHz: number
  xLabel: string
  yLabel: string
  /** Names written at the top end of the motor line and of its 2nd harmonic. */
  lineLabels?: [string, string]
  /** Light graphics: a weaker glow. */
  lite?: boolean
}

/** Heat map: frequency (x) by throttle (y), with the motor RPM line overlaid. */
export function Spectrogram({ spec, maxHz, xLabel, yLabel, lineLabels, lite = false }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)

  const [size, setSize] = useState(0)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new ResizeObserver(() => setSize(canvas.clientWidth * 10000 + canvas.clientHeight))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !canvas.clientWidth) return
    const dpr = window.devicePixelRatio || 1
    const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr)
    canvas.width = W; canvas.height = H
    const ctx = canvas.getContext('2d')!
    const pad = { l: 46 * dpr, r: 12 * dpr, t: 10 * dpr, b: 34 * dpr }
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b
    const kMax = spec.freqs.findIndex((f) => f > maxHz)
    const cols = kMax > 0 ? kMax : spec.freqs.length
    const all = spec.db.flatMap((row) => Array.from(row.subarray(0, cols)))
    // A flat spectrum (a channel the log did not record, all zeros) would make the scale 0/0.
    const lo = percentile(all, 0.08), hi = Math.max(percentile(all, 0.997), lo + 1e-6)
    const rows = spec.db.length

    // Paint into a cols×rows image, then let the browser smooth it while scaling.
    const img = new ImageData(cols, rows)
    for (let b = 0; b < rows; b++) {
      for (let k = 0; k < cols; k++) {
        const v = spec.db[b][k]
        const o = ((rows - 1 - b) * cols + k) * 4
        const [r, g, bl] = Number.isFinite(v) ? color((v - lo) / (hi - lo)) : [10, 15, 20]
        img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = bl; img.data[o + 3] = 255
      }
    }
    const tmp = document.createElement('canvas')
    tmp.width = cols; tmp.height = rows
    tmp.getContext('2d')!.putImageData(img, 0, 0)
    ctx.clearRect(0, 0, W, H)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(tmp, pad.l, pad.t, pw, ph)

    const fx = (hz: number) => pad.l + (hz / spec.freqs[cols - 1]) * pw
    const fy = (thr: number) => pad.t + ph - (thr / 100) * ph

    // Motor RPM line (fundamental and 2nd harmonic): thin neon lines in the colour opposite to the heat map under
    // them, flowing smoothly along the line (the heat map value is averaged along it before picking the colour).
    const curve = motorCurve(spec.throttle, spec.motorHz, spec.windows)
    /** The heat map value 0..1 under a frequency and throttle, on the heat map's own scale. */
    const loudAt = (hz: number, thr: number) => {
      const b = Math.min(rows - 1, Math.max(0, Math.round((thr / 100) * rows - 0.5)))
      const k = Math.min(cols - 1, Math.max(0, Math.round((hz / spec.freqs[cols - 1]) * (cols - 1))))
      return (spec.db[b][k] - lo) / (hi - lo)
    }
    const glow = (lite ? 4 : 9) * dpr
    const ends: [number, number, string, number][] = []
    for (const mult of [1, 2] as const) {
      if (!curve) break
      const pts: [number, number][] = [], loud: number[] = []
      let top = -Infinity
      for (let s = 0; s <= 120; s++) {
        const thr = curve.from + ((curve.to - curve.from) * s) / 120
        top = Math.max(top, curve.at(thr)) // motors never slow down as throttle rises
        const hz = top * mult
        if (Number.isFinite(hz) && hz > 0 && hz <= spec.freqs[cols - 1]) { pts.push([fx(hz), fy(thr)]); loud.push(loudAt(hz, thr)) }
      }
      if (pts.length < 2) continue
      const tone = smoothAlong(loud, 4).map(neon)
      const rgb = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`
      ctx.save()
      ctx.lineCap = 'round'
      if (mult === 1) {
        // Two passes: a soft halo of the same colour, then the thin bright core. Each piece fades from the colour
        // at its start to the colour at its end, so there are no steps.
        for (const pass of ['halo', 'core'] as const) {
          ctx.lineWidth = (pass === 'halo' ? 2.2 : 1.3) * dpr
          for (let i = 1; i < pts.length; i++) {
            const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
            const g = ctx.createLinearGradient(x0, y0, x1, y1)
            const c0 = tone[i - 1], c1 = tone[i]
            if (pass === 'halo') {
              g.addColorStop(0, rgb(c0, 0.55)); g.addColorStop(1, rgb(c1, 0.55))
              ctx.shadowColor = rgb(c1, 0.9); ctx.shadowBlur = glow
            } else {
              // The core is the same colour washed towards white, like the hot middle of a neon tube.
              const w = (c: [number, number, number]) => c.map((v) => Math.round(v + (255 - v) * 0.45)) as [number, number, number]
              g.addColorStop(0, rgb(w(c0), 1)); g.addColorStop(1, rgb(w(c1), 1))
              ctx.shadowBlur = 0
            }
            ctx.strokeStyle = g
            ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke()
          }
        }
      } else {
        // Glowing beads every few pixels along the curve.
        const step = 6 * dpr
        let next = 0 // distance into the current piece where the next bead goes
        for (let i = 1; i < pts.length; i++) {
          const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], len = Math.hypot(x1 - x0, y1 - y0)
          for (; next <= len; next += step) {
            const f = next / (len || 1), x = x0 + (x1 - x0) * f, y = y0 + (y1 - y0) * f
            const c = tone[i - 1].map((v, k) => Math.round(v + (tone[i][k] - v) * f)) as [number, number, number]
            ctx.shadowColor = rgb(c, 0.9); ctx.shadowBlur = glow * 0.7
            ctx.fillStyle = rgb(c.map((v) => Math.round(v + (255 - v) * 0.35)) as [number, number, number], 1)
            ctx.beginPath(); ctx.arc(x, y, 1.3 * dpr, 0, Math.PI * 2); ctx.fill()
          }
          next -= len
        }
      }
      ctx.restore()
      if (lineLabels) ends.push([...pts[pts.length - 1], lineLabels[mult - 1], mult === 1 ? 0.9 : 0.6])
    }
    // Labels: small tags in the style of the app's chips.
    ctx.font = `${10 * dpr}px ui-monospace, Menlo, monospace`
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
    for (const [x, y, text, alpha] of ends) {
      const w = ctx.measureText(text).width + 12 * dpr, h = 18 * dpr
      const left = Math.min(x + 6 * dpr, pad.l + pw - w), top = Math.max(pad.t, y - h - 4 * dpr)
      ctx.beginPath(); ctx.roundRect(left, top, w, h, 5 * dpr)
      ctx.fillStyle = 'rgba(10,15,20,.78)'; ctx.fill()
      ctx.strokeStyle = `rgba(255,244,220,${alpha * 0.4})`; ctx.lineWidth = dpr; ctx.stroke()
      ctx.fillStyle = `rgba(255,244,220,${Math.max(alpha, 0.75)})`; ctx.fillText(text, left + 6 * dpr, top + h / 2)
    }
    ctx.textBaseline = 'alphabetic'

    // Axes
    ctx.fillStyle = '#7f95a8'
    ctx.font = `${11 * dpr}px ui-monospace, Menlo, monospace`
    ctx.textAlign = 'center'
    const step = maxHz > 800 ? 250 : 100
    for (let hz = 0; hz <= spec.freqs[cols - 1]; hz += step) ctx.fillText(String(hz), fx(hz), H - 18 * dpr)
    ctx.fillText(xLabel, pad.l + pw / 2, H - 3 * dpr)
    ctx.textAlign = 'right'
    for (let thr = 0; thr <= 100; thr += 25) ctx.fillText(String(thr), pad.l - 8 * dpr, fy(thr) + 4 * dpr)
    ctx.save()
    ctx.translate(12 * dpr, pad.t + ph / 2)
    ctx.rotate(-Math.PI / 2)
    ctx.textAlign = 'center'
    ctx.fillText(yLabel, 0, 0)
    ctx.restore()
  }, [spec, maxHz, xLabel, yLabel, size, lite])

  return <canvas ref={ref} role="img" aria-label={`${yLabel} / ${xLabel}`} />
}
