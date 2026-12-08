import { useEffect, useRef, useState } from 'react'
import { RESPONSE_MS, type StepResult } from '../core/stepResponse'

// Yaw is violet: a grey one was lost next to the white reference curve.
export const AXIS_COLORS = ['#3ef2c8', '#ff9f1c', '#c38bff']
const IDEAL_DT_MS = 0.5

/**
 * Step responses on one chart, with the ideal level (1.0) and an ideal reference curve marked.
 * `shown` picks the axes; `spanMs` is the visible time range (zoom). A zoomed chart is dragged sideways
 * with the mouse or scrolled with a two-finger swipe.
 */
export function StepChart({ results, baseline = [], ideal, shown = [true, true, true], spanMs = RESPONSE_MS, xLabel }: {
  results: StepResult[]; baseline?: StepResult[]; ideal?: number[]; shown?: boolean[]; spanMs?: number; xLabel: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState(0)
  const [fromMs, setFromMs] = useState(0)
  const drag = useRef<{ x: number; fromMs: number } | null>(null)
  const maxFrom = RESPONSE_MS - spanMs
  const from = Math.max(0, Math.min(maxFrom, fromMs))
  const msPerPx = () => spanMs / Math.max(1, (ref.current?.clientWidth ?? 1) - 52)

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
    const pad = { l: 40 * dpr, r: 12 * dpr, t: 12 * dpr, b: 34 * dpr }
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b
    const yMax = 1.6
    const gridMs = spanMs > 300 ? 100 : spanMs > 150 ? 50 : 25
    const fx = (ms: number) => pad.l + ((ms - from) / spanMs) * pw
    const fy = (v: number) => pad.t + ph - (Math.max(0, Math.min(yMax, v)) / yMax) * ph
    const curve = (step: ArrayLike<number>, dtMs: number) => {
      ctx.beginPath()
      const first = Math.max(0, Math.floor(from / dtMs)), last = Math.min(step.length - 1, Math.ceil((from + spanMs) / dtMs))
      for (let i = first; i <= last; i++) { const x = fx(i * dtMs), y = fy(step[i]); if (i > first) ctx.lineTo(x, y); else ctx.moveTo(x, y) }
      ctx.stroke()
    }
    ctx.clearRect(0, 0, W, H)
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'

    ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = dpr
    for (let ms = Math.ceil(from / gridMs) * gridMs; ms <= from + spanMs; ms += gridMs) { ctx.beginPath(); ctx.moveTo(fx(ms), pad.t); ctx.lineTo(fx(ms), pad.t + ph); ctx.stroke() }
    for (let v = 0; v <= yMax; v += 0.5) { ctx.beginPath(); ctx.moveTo(pad.l, fy(v)); ctx.lineTo(pad.l + pw, fy(v)); ctx.stroke() }
    ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.strokeStyle = 'rgba(255,255,255,.35)'
    ctx.beginPath(); ctx.moveTo(pad.l, fy(1)); ctx.lineTo(pad.l + pw, fy(1)); ctx.stroke(); ctx.setLineDash([])

    ctx.save()
    ctx.beginPath(); ctx.rect(pad.l, 0, pw, H); ctx.clip()

    // Reference: what a good response looks like.
    if (ideal) {
      ctx.save()
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.8 * dpr
      ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 6 * dpr
      curve(ideal, IDEAL_DT_MS)
      ctx.restore()
    }

    // Previous flight: thin, faded, same colour per axis.
    for (const r of baseline) {
      if (!r.windows || !shown[r.axis]) continue
      ctx.save()
      ctx.globalAlpha = 0.35
      ctx.strokeStyle = AXIS_COLORS[r.axis]; ctx.lineWidth = 1.2 * dpr
      curve(r.step, r.dtMs)
      ctx.restore()
    }

    // An unreliable estimate is drawn fainter, but still as a solid line.
    for (const r of results) {
      if (!r.windows || !shown[r.axis]) continue
      const color = AXIS_COLORS[r.axis]
      const unreliable = r.issues.length > 0
      ctx.save()
      ctx.globalAlpha = unreliable ? 0.6 : 1
      ctx.shadowColor = color; ctx.shadowBlur = unreliable ? 4 * dpr : 10 * dpr
      ctx.strokeStyle = color; ctx.lineWidth = 2.4 * dpr
      curve(r.step, r.dtMs)
      ctx.restore()
    }
    ctx.restore()

    ctx.fillStyle = '#7f95a8'; ctx.font = `${11 * dpr}px ui-monospace, Menlo, monospace`
    ctx.textAlign = 'center'
    for (let ms = Math.ceil(from / gridMs) * gridMs; ms <= from + spanMs; ms += gridMs) ctx.fillText(String(ms), fx(ms), H - 18 * dpr)
    ctx.fillText(xLabel, pad.l + pw / 2, H - 3 * dpr)
    ctx.textAlign = 'right'
    for (let v = 0; v <= yMax; v += 0.5) ctx.fillText(v.toFixed(1), pad.l - 6 * dpr, fy(v) + 4 * dpr)
  }, [results, baseline, ideal, shown, spanMs, from, xLabel, size])

  const pannable = maxFrom > 0
  return (
    <canvas ref={ref} role="img" aria-label={xLabel} style={{ cursor: pannable ? (drag.current ? 'grabbing' : 'grab') : undefined, touchAction: 'pan-y' }}
      onPointerDown={(e) => { if (!pannable) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, fromMs: from } }}
      onPointerMove={(e) => { if (drag.current) setFromMs(drag.current.fromMs - (e.clientX - drag.current.x) * msPerPx()) }}
      onPointerUp={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
      onContextMenu={(e) => { if (pannable) e.preventDefault() }}
      onWheel={(e) => { if (pannable && Math.abs(e.deltaX) > Math.abs(e.deltaY)) setFromMs(from + e.deltaX * msPerPx()) }} />
  )
}

export { IDEAL_DT_MS }
