import { useEffect, useRef, useState } from 'react'
import type { HeightSource, Mat3, ReplayFrame } from '../core/replay'

// Body frame: x forward, y left, z up. World: x east, y north, z up, metres. Betaflight motor order for a quad X:
// 1 rear-right, 2 front-right, 3 rear-left, 4 front-left.
const ARM = 0.78, PROP = 0.6
const MOTORS: [number, number][] = [[-ARM, -ARM], [ARM, -ARM], [-ARM, ARM], [ARM, ARM]]
// Props-in spin, seen from above: +1 counter-clockwise. «Props out» (motor direction reversed) turns every one
// the other way. Blackbox logs do not record it, so the pilot picks it on the page.
const SPIN = [-1, 1, 1, -1]
const FRONT = '255,159,28', REAR = '62,242,200'
const MONO = 'ui-monospace, Menlo, monospace'

type V3 = [number, number, number]
const mul = (m: Mat3, [x, y, z]: V3): V3 => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

/** The attitude without heading: roll and pitch read the same at any yaw. */
export function levelHeading(m: Mat3): { m: Mat3; headingDeg: number; rollDeg: number; pitchDeg: number } {
  const psi = Math.atan2(m[3], m[0])
  const c = Math.cos(-psi), s = Math.sin(-psi)
  const r: Mat3 = [c * m[0] - s * m[3], c * m[1] - s * m[4], c * m[2] - s * m[5], s * m[0] + c * m[3], s * m[1] + c * m[4], s * m[2] + c * m[5], m[6], m[7], m[8]]
  const deg = 180 / Math.PI
  return { m: r, headingDeg: ((-psi * deg) % 360 + 360) % 360, rollDeg: Math.atan2(r[7], r[8]) * deg, pitchDeg: Math.asin(Math.max(-1, Math.min(1, r[6]))) * deg }
}

/** What the replay is looked at from: the pilot's goggles, a camera following behind, or above the GPS path. */
export type ViewMode = 'goggles' | 'chase' | 'world'

export interface HeightInfo { source: HeightSource; range: [number, number] }

export interface QuadLabels {
  roll: string; pitch: string; heading: string; height: string; side: string; metres: string; camera: string
  speed: string; noCamera: string; noHeight: string; home: string
  source: Record<HeightSource, string>
}

/** A pinhole camera: position, right/up/forward unit vectors (world), focal length and screen centre in pixels. */
interface Cam { C: V3; r: V3; u: V3; f: V3; focal: number; cx: number; cy: number }
const NEAR = 0.05

function camLookingAt(C: V3, target: V3, focal: number, cx: number, cy: number): Cam {
  const f = norm(sub(target, C))
  const r = norm(cross(f, [0, 0, 1]))
  return { C, f, r, u: cross(r, f), focal, cx, cy }
}
const depthOf = (cam: Cam, p: V3) => dot(sub(p, cam.C), cam.f)
function proj(cam: Cam, p: V3): [number, number, number] {
  const d = sub(p, cam.C), z = dot(d, cam.f)
  return [cam.cx + (dot(d, cam.r) / z) * cam.focal, cam.cy - (dot(d, cam.u) / z) * cam.focal, z]
}
/** The segment a–b cut to the part in front of the camera; null when it is all behind. */
function clipSeg(cam: Cam, a: V3, b: V3): [V3, V3] | null {
  const za = depthOf(cam, a), zb = depthOf(cam, b)
  if (za < NEAR && zb < NEAR) return null
  const cut = (p: V3, q: V3, zp: number, zq: number): V3 => add(p, scale(sub(q, p), (NEAR - zp) / (zq - zp)))
  return [za < NEAR ? cut(a, b, za, zb) : a, zb < NEAR ? cut(b, a, zb, za) : b]
}

/**
 * Sky and ground: the horizon is the line of screen points whose ray is level. With the world's up in camera
 * terms (a, b, c), a ray through (x, y) from the centre points down where a·x + b·y + c·focal < 0.
 */
function drawSkyGround(ctx: CanvasRenderingContext2D, cam: Cam, W: number, H: number, dpr: number, tint: [number, number, number] = [62, 242, 200]) {
  const a = cam.r[2], b = cam.u[2], c = cam.f[2]
  const down = (x: number, y: number) => a * (x - cam.cx) + b * (cam.cy - y) + c * cam.focal
  // Clip the screen rectangle to the ground half-plane (Sutherland–Hodgman on one edge).
  const rect: [number, number][] = [[0, 0], [W, 0], [W, H], [0, H]]
  const ground: [number, number][] = []
  for (let i = 0; i < 4; i++) {
    const p = rect[i], q = rect[(i + 1) % 4], dp = down(...p), dq = down(...q)
    if (dp < 0) ground.push(p)
    if ((dp < 0) !== (dq < 0)) { const t = dp / (dp - dq); ground.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]) }
  }
  const sky = ctx.createLinearGradient(0, 0, 0, H)
  sky.addColorStop(0, 'rgba(40,70,120,.22)'); sky.addColorStop(1, 'rgba(90,169,255,.10)')
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H)
  if (ground.length >= 3) {
    ctx.beginPath(); ground.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath()
    const mix = (i: number) => Math.round([8, 16, 20][i] * 0.8 + tint[i] * 0.16)
    ctx.fillStyle = `rgba(${mix(0)},${mix(1)},${mix(2)},.94)`; ctx.fill()
    // The horizon line itself: the edge points of the ground polygon that lie on it.
    const onLine = ground.filter((p) => Math.abs(down(...p)) < 1e-6 * cam.focal + 1e-3)
    if (onLine.length >= 2) {
      ctx.strokeStyle = 'rgba(120,200,255,.55)'; ctx.lineWidth = 1.5 * dpr
      ctx.beginPath(); ctx.moveTo(onLine[0][0], onLine[0][1]); ctx.lineTo(onLine[1][0], onLine[1][1]); ctx.stroke()
    }
  }
}

/** Ease from 0 (x ≤ a) to 1 (x ≥ b). */
const smooth01 = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * Colour of the ground for a height above take-off: warm near the ground, through teal, to blue and violet high
 * up — on a log scale, so the first metres change it as much as the next hundreds.
 */
const HEIGHT_STOPS: [number, [number, number, number]][] = [[0, [255, 110, 70]], [5, [255, 190, 80]], [25, [62, 242, 200]], [120, [90, 169, 255]], [600, [150, 110, 255]]]
export function heightColor(h: number): [number, number, number] {
  const x = Math.log10(1 + Math.max(0, h))
  const xs = HEIGHT_STOPS.map(([m]) => Math.log10(1 + m))
  if (x <= xs[0]) return HEIGHT_STOPS[0][1]
  for (let k = 1; k < xs.length; k++) {
    if (x <= xs[k]) {
      const t = (x - xs[k - 1]) / (xs[k] - xs[k - 1]), a = HEIGHT_STOPS[k - 1][1], b = HEIGHT_STOPS[k][1]
      return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as [number, number, number]
    }
  }
  return HEIGHT_STOPS[HEIGHT_STOPS.length - 1][1]
}
const rgbText = (c: [number, number, number]) => `${c[0]},${c[1]},${c[2]}`

/** Grid cell sizes, metres: each level five times the last. */
const GRID_LEVELS = [1, 5, 25, 125, 625, 3125]

/**
 * Ground grid on z = 0 around `centre`, at every scale at once: each level fades in as its cells grow on screen
 * and out as they shrink, so climbing shrinks the cells smoothly with no jump to a new size. `refDist` is how far
 * the ground is from the camera (its height, or the orbit distance). Lines are drawn in a few alpha buckets, so a
 * frame costs a handful of strokes.
 */
function drawGrid(ctx: CanvasRenderingContext2D, cam: Cam, centre: [number, number], refDist: number, extent: number, dpr: number, rgb = '62,242,200', strength = 1, fadeDist = extent * 1.1) {
  const BUCKETS = 8
  const paths = Array.from({ length: BUCKETS }, () => new Path2D())
  const fadeAt = (p: V3) => 1 - Math.min(1, Math.hypot(p[0] - cam.C[0], p[1] - cam.C[1], p[2] - cam.C[2]) / fadeDist)
  const line = (a: V3, b: V3, alpha: number, reach: number) => {
    const seg = clipSeg(cam, a, b)
    if (!seg) return
    // Split into pieces so the far end and the edge of the level fade instead of stopping.
    const N = 8
    for (let s = 0; s < N; s++) {
      const p = add(seg[0], scale(sub(seg[1], seg[0]), s / N)), q = add(seg[0], scale(sub(seg[1], seg[0]), (s + 1) / N))
      const m = scale(add(p, q), 0.5)
      const edge = 1 - smooth01(0.6, 1, Math.hypot(m[0] - centre[0], m[1] - centre[1]) / reach)
      const k = Math.min(BUCKETS - 1, Math.floor(fadeAt(m) * edge * alpha * BUCKETS))
      if (k <= 0) continue
      const pp = proj(cam, p), qq = proj(cam, q)
      paths[k].moveTo(pp[0], pp[1]); paths[k].lineTo(qq[0], qq[1])
    }
  }
  for (const cell of GRID_LEVELS) {
    // How big a cell looks straight below, in pixels: under ~8 px the level is gone, from ~40 px it is full.
    const px = (cam.focal * cell) / Math.max(0.5, refDist)
    const alpha = smooth01(8, 40, px)
    if (alpha < 0.04) continue
    const reach = Math.min(extent, cell * 18)
    const x0 = Math.floor((centre[0] - reach) / cell) * cell, y0 = Math.floor((centre[1] - reach) / cell) * cell
    const n = Math.ceil((2 * reach) / cell)
    for (let k = 0; k <= n; k++) {
      const x = x0 + k * cell, y = y0 + k * cell
      line([x, y0, 0], [x, y0 + n * cell, 0], alpha, reach)
      line([x0, y, 0], [x0 + n * cell, y, 0], alpha, reach)
    }
  }
  ctx.lineWidth = dpr
  paths.forEach((p, k) => { if (k) { ctx.strokeStyle = `rgba(${rgb},${((k / BUCKETS) * 0.38 * strength).toFixed(3)})`; ctx.stroke(p) } })
}

/** A ring of `radius` metres on the ground around the quad's shadow: a real-size yardstick for the height. */
function drawRing(ctx: CanvasRenderingContext2D, cam: Cam, centre: [number, number], radius: number, dpr: number) {
  const pts: V3[] = Array.from({ length: 49 }, (_, k) => { const a = (k / 48) * Math.PI * 2; return [centre[0] + radius * Math.cos(a), centre[1] + radius * Math.sin(a), 0] })
  ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 1.3 * dpr; ctx.setLineDash([5 * dpr, 4 * dpr])
  ctx.beginPath()
  for (let k = 1; k < pts.length; k++) {
    const seg = clipSeg(cam, pts[k - 1], pts[k]); if (!seg) continue
    const p = proj(cam, seg[0]), q = proj(cam, seg[1])
    ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1])
  }
  ctx.stroke(); ctx.setLineDash([])
}

/** The quad at `P` (world), attitude `M`, `S` metres per body unit; parts sorted far to near. */
function drawQuad(ctx: CanvasRenderingContext2D, cam: Cam, P: V3, M: Mat3, S: number, frame: ReplayFrame, propsOut: boolean, dpr: number) {
  const body = (x: number, y: number, z = 0) => proj(cam, add(P, scale(mul(M, [x, y, z]), S)))
  const centre = body(0, 0)
  if (centre[2] < NEAR * 4) return
  // Line widths follow the drawn size: the reference is the old fixed view (5 units away, focal 1.2 × the side).
  const ppu = (cam.focal * S) / centre[2]
  const w = (px: number) => Math.max(0.6, Math.min(1.6, ppu / 110)) * px * dpr
  const spin = (k: number) => SPIN[k] * (propsOut ? -1 : 1)
  const parts: { z: number; draw: () => void }[] = []
  MOTORS.forEach(([mx, my], k) => {
    const tint = mx > 0 ? FRONT : REAR, out = frame.motors[k] ?? 0
    const c0 = body(0, 0), c1 = body(mx, my)
    parts.push({ z: (c0[2] + c1[2]) / 2 + 0.01 * S, draw: () => {
      ctx.strokeStyle = 'rgba(20,30,38,1)'; ctx.lineWidth = w(9); ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(c0[0], c0[1]); ctx.lineTo(c1[0], c1[1]); ctx.stroke()
      ctx.strokeStyle = `rgba(${tint},.55)`; ctx.lineWidth = w(2)
      ctx.beginPath(); ctx.moveTo(c0[0], c0[1]); ctx.lineTo(c1[0], c1[1]); ctx.stroke()
    } })
    parts.push({ z: c1[2] - 0.02 * S, draw: () => {
      // Prop disc, filled like a gauge (as in Betaflight's motor view): the share of the circle swept from the
      // arm's outer end, in the direction this prop turns, is the motor output.
      const from = Math.atan2(my, mx), sweep = spin(k) * out * Math.PI * 2
      const ring = (a0: number, a1: number, rad: number) => {
        const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 24)))
        for (let s = 0; s <= steps; s++) { const a = a0 + ((a1 - a0) * s) / steps; const p = body(mx + rad * Math.cos(a), my + rad * Math.sin(a), 0.08); ctx.lineTo(p[0], p[1]) }
      }
      ctx.beginPath(); ring(0, Math.PI * 2, PROP); ctx.closePath()
      ctx.fillStyle = `rgba(${tint},.07)`; ctx.fill()
      ctx.strokeStyle = `rgba(${tint},.4)`; ctx.lineWidth = w(1.2); ctx.stroke()
      if (out > 0.002) {
        const c = body(mx, my, 0.08)
        ctx.beginPath(); ctx.moveTo(c[0], c[1]); ring(from, from + sweep, PROP); ctx.closePath()
        ctx.fillStyle = `rgba(${tint},${0.25 + 0.3 * out})`; ctx.fill()
        ctx.save(); ctx.shadowColor = `rgb(${tint})`; ctx.shadowBlur = 10 * dpr
        ctx.beginPath(); ring(from, from + sweep, PROP)
        ctx.strokeStyle = 'rgba(255,244,220,.9)'; ctx.lineWidth = w(2.4); ctx.lineCap = 'round'; ctx.stroke()
        ctx.restore()
      }
      const hub = body(mx, my, 0.09)
      ctx.fillStyle = '#0d1418'; ctx.beginPath(); ctx.arc(hub[0], hub[1], w(5), 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = `rgb(${tint})`; ctx.lineWidth = w(1.5); ctx.stroke()
    } })
  })
  // Body plate with the camera at the front.
  const plate: [number, number][] = [[0.42, 0.2], [0.42, -0.2], [-0.42, -0.2], [-0.42, 0.2]]
  const top = plate.map(([x, y]) => body(x, y, 0.06))
  parts.push({ z: centre[2], draw: () => {
    ctx.beginPath(); top.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath()
    ctx.fillStyle = 'rgba(22,34,44,.96)'; ctx.fill()
    ctx.strokeStyle = 'rgba(90,169,255,.6)'; ctx.lineWidth = w(1.2); ctx.stroke()
    const camDot = body(0.5, 0, 0.1)
    ctx.fillStyle = `rgb(${FRONT})`; ctx.shadowColor = `rgb(${FRONT})`; ctx.shadowBlur = 10 * dpr
    ctx.beginPath(); ctx.arc(camDot[0], camDot[1], w(4.5), 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0
  } })
  parts.sort((a, b) => b.z - a.z).forEach((p) => p.draw())
}

/** A soft shadow on the ground under `P`, smaller and fainter the higher the quad. */
function drawShadow(ctx: CanvasRenderingContext2D, cam: Cam, P: V3, size: number) {
  const s = proj(cam, [P[0], P[1], 0])
  if (s[2] < NEAR) return
  const r = (cam.focal * size) / s[2], alpha = 0.45 / (1 + Math.max(0, P[2]) / (size * 3))
  const g = ctx.createRadialGradient(s[0], s[1], 0, s[0], s[1], r)
  g.addColorStop(0, `rgba(0,0,0,${alpha.toFixed(3)})`); g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(s[0], s[1], r, r * 0.35, 0, 0, Math.PI * 2); ctx.fill()
}

/** Diameter of the ring drawn on the ground around the quad's shadow, metres. */
export const RING_M = 10

/** Default camera angle when the passport has none: the middle of the usual freestyle range. */
export const DEFAULT_CAMERA_DEG = 25

/** The flight replay in 3D: goggles, chase or the GPS world, with the side view, height scale and angles. */
export function QuadView({ frame, propsOut, labels, height = null, cameraDeg = null, mode, track = null, headingFromGps = false, lite }: {
  frame: ReplayFrame; propsOut: boolean; labels: QuadLabels
  height?: HeightInfo | null
  /** Camera uptilt from the passport, degrees. */
  cameraDeg?: number | null
  mode: ViewMode
  /** The GPS path for the world view. */
  track?: { t: number; e: number; n: number; u: number }[] | null
  /** The heading was turned to the GPS course, so «heading» is a compass bearing. */
  headingFromGps?: boolean
  /** «Лёгкая графика»: one canvas pixel per screen point. */
  lite?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState(0)
  // World view: the direction the camera looks from (radians), turned by dragging.
  const [orbit, setOrbit] = useState(-Math.PI / 3)
  const drag = useRef<number | null>(null)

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
    const dpr = canvasScale(canvas.clientWidth, canvas.clientHeight, lite)
    const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr)
    // Resizing the canvas makes the browser drop and allocate its whole picture: only when the size really changed.
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, W, H)

    const M = frame.worldAttitude
    const { rollDeg, pitchDeg, headingDeg } = levelHeading(M)
    const h = height && frame.heightM !== null ? frame.heightM : null
    const pos = frame.position ?? [0, 0]
    // The quad's centre: on the ground at take-off (the props clear it), at the logged height in flight.
    const hover = h ?? 2
    const P: V3 = [pos[0], pos[1], Math.max(0.15, hover + 0.15)]
    const camDeg = cameraDeg ?? DEFAULT_CAMERA_DEG

    if (mode === 'goggles') {
      // The pilot's view: the camera rides on the quad, tilted up by the camera angle; the world turns around it.
      const a = (camDeg * Math.PI) / 180
      const f = norm(mul(M, [Math.cos(a), 0, Math.sin(a)]))
      const u = norm(mul(M, [-Math.sin(a), 0, Math.cos(a)]))
      const r = cross(f, u)
      // FPV lenses are wide: about 120° across.
      const cam: Cam = { C: P, f, u, r, focal: W / 2 / Math.tan((60 * Math.PI) / 180), cx: W / 2, cy: H / 2 }
      const tint = heightColor(hover)
      drawSkyGround(ctx, cam, W, H, dpr, tint)
      drawGrid(ctx, cam, [P[0], P[1]], P[2], Math.max(150, P[2] * 8), dpr, rgbText(tint), 1)
      drawRing(ctx, cam, [P[0], P[1]], RING_M / 2, dpr)
      // Crosshair: the middle of the goggles.
      ctx.strokeStyle = 'rgba(255,210,122,.75)'; ctx.lineWidth = 1.5 * dpr
      const c = 10 * dpr
      ctx.beginPath(); ctx.moveTo(W / 2 - 2.2 * c, H / 2); ctx.lineTo(W / 2 - c, H / 2); ctx.moveTo(W / 2 + c, H / 2); ctx.lineTo(W / 2 + 2.2 * c, H / 2)
      ctx.moveTo(W / 2, H / 2 - c * 0.6); ctx.lineTo(W / 2, H / 2 + c * 0.6); ctx.stroke()
    } else if (mode === 'chase') {
      // A camera following behind and a little above, turning after the quad with a short lag (chaseYaw).
      const back = 2.6, up = 1.7
      const dir: V3 = [Math.cos(frame.chaseYaw), Math.sin(frame.chaseYaw), 0]
      const C = add(P, [-dir[0] * back, -dir[1] * back, up])
      const cam = camLookingAt(C, add(P, [0, 0, 0.25]), Math.min(W, H) * 1.15, W / 2, H * 0.5)
      const tint = heightColor(hover)
      drawSkyGround(ctx, cam, W, H, dpr, tint)
      drawGrid(ctx, cam, [P[0], P[1]], C[2], Math.max(120, P[2] * 6), dpr, rgbText(tint), 1)
      drawRing(ctx, cam, [P[0], P[1]], RING_M / 2, dpr)
      drawShadow(ctx, cam, P, 0.6)
      drawQuad(ctx, cam, P, M, 0.42, frame, propsOut, dpr)
    } else {
      // Above the GPS path: the whole flight in its box, the camera orbiting its middle (drag to turn).
      const pts = track ?? []
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z1 = 1
      for (const p of pts) { x0 = Math.min(x0, p.e); x1 = Math.max(x1, p.e); y0 = Math.min(y0, p.n); y1 = Math.max(y1, p.n); z1 = Math.max(z1, p.u) }
      if (!pts.length) { x0 = y0 = -10; x1 = y1 = 10 }
      const span = Math.max(20, x1 - x0, y1 - y0, z1)
      const mid: V3 = [(x0 + x1) / 2, (y0 + y1) / 2, z1 / 2]
      const elev = (30 * Math.PI) / 180, focal = Math.min(W, H) * 1.25
      const camAt = (dist: number) => camLookingAt([mid[0] - Math.cos(orbit) * Math.cos(elev) * dist, mid[1] - Math.sin(orbit) * Math.cos(elev) * dist, mid[2] + Math.sin(elev) * dist], mid, focal, W / 2, H * 0.5)
      // Back the camera off until the whole box of the flight (ground to top) fits, with room for the overlays.
      const corners: V3[] = [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [0, z1].map((z): V3 => [x, y, z])))
      let dist = span * 1.5
      for (let it = 0; it < 4; it++) {
        const c = camAt(dist)
        let need = 0
        for (const p of corners) { const q = proj(c, p); if (q[2] <= NEAR) { need = 2; break } need = Math.max(need, Math.abs(q[0] - W / 2) / (W * 0.36), Math.abs(q[1] - H / 2) / (H * 0.34)) }
        dist *= Math.max(0.7, Math.min(2, need || 1))
      }
      const cam = camAt(dist)
      drawSkyGround(ctx, cam, W, H, dpr)
      drawGrid(ctx, cam, [mid[0], mid[1]], dist, span * 1.6, dpr, '62,242,200', 1, dist + span * 2)
      // The path: its shadow on the ground, posts down to it every few seconds, then the line coloured by height.
      if (pts.length > 1) {
        const line = (a: V3, b: V3, color: string, width: number) => {
          const s = clipSeg(cam, a, b); if (!s) return
          const pa = proj(cam, s[0]), pb = proj(cam, s[1])
          ctx.strokeStyle = color; ctx.lineWidth = width * dpr; ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke()
        }
        for (let k = 1; k < pts.length; k++) line([pts[k - 1].e, pts[k - 1].n, 0], [pts[k].e, pts[k].n, 0], 'rgba(0,0,0,.45)', 2)
        for (let k = 0; k < pts.length; k += 24) line([pts[k].e, pts[k].n, 0], [pts[k].e, pts[k].n, Math.max(0, pts[k].u)], 'rgba(90,169,255,.14)', 1)
        ctx.lineCap = 'round'
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1], b = pts[k], past = b.t <= frame.timeS
          const color = past ? `rgba(${rgbText(heightColor(b.u))},.95)` : 'rgba(127,149,168,.35)'
          line([a.e, a.n, Math.max(0, a.u)], [b.e, b.n, Math.max(0, b.u)], color, past ? 2.4 : 1.4)
        }
        // Home: the first fix.
        const home = proj(cam, [0, 0, 0])
        if (home[2] > NEAR) {
          ctx.fillStyle = '#ffd27a'; ctx.beginPath(); ctx.arc(home[0], home[1], 4 * dpr, 0, Math.PI * 2); ctx.fill()
          ctx.font = `${10 * dpr}px ${MONO}`; ctx.textAlign = 'left'; ctx.fillText(labels.home, home[0] + 7 * dpr, home[1] - 6 * dpr)
        }
      }
      // The quad, drawn large enough to see at this scale; its height post.
      const Pw: V3 = [pos[0], pos[1], Math.max(0, h ?? 0)]
      const s = span / 28
      drawShadow(ctx, cam, Pw, s * 1.2)
      drawQuad(ctx, cam, Pw, M, s, frame, propsOut, dpr)
    }

    // Angles (and speed with GPS).
    ctx.textAlign = 'left'; ctx.font = `${11 * dpr}px ${MONO}`; ctx.fillStyle = '#9fb3c4'
    // A narrow scene: the view buttons take the top-left too, so the text starts under them.
    const inset = canvas.clientWidth < 600 ? 40 : 0
    const row = (i: number, text: string) => ctx.fillText(text, 14 * dpr, (22 + inset + 16 * i) * dpr)
    const heading = headingFromGps ? (headingDeg + 90) % 360 : headingDeg
    row(0, `${labels.roll} ${Math.round(rollDeg)}°`); row(1, `${labels.pitch} ${Math.round(pitchDeg)}°`); row(2, `${labels.heading} ${Math.round(heading)}°`)
    if (frame.speedKmh !== null) row(3, labels.speed.replace('{v}', String(Math.round(frame.speedKmh))))

    // Height scale on the right: the record's lowest to highest, the take-off level marked, the quad now.
    if (height && frame.heightM !== null) {
      const [lo0, hi0] = height.range, lo = Math.min(0, lo0), hi = Math.max(lo + 1, hi0)
      const x = W - 30 * dpr, top = (92 + inset) * dpr, bottom = H - 70 * dpr
      const yOf = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top)
      // The same colours as the ground: the scale and the field under the quad agree.
      const bar = ctx.createLinearGradient(0, bottom, 0, top)
      for (let k = 0; k <= 8; k++) bar.addColorStop(k / 8, `rgba(${rgbText(heightColor(lo + ((hi - lo) * k) / 8))},.75)`)
      ctx.fillStyle = bar; ctx.fillRect(x - 2.5 * dpr, top, 5 * dpr, bottom - top)
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = dpr
      ctx.beginPath(); ctx.moveTo(x - 8 * dpr, yOf(0)); ctx.lineTo(x + 8 * dpr, yOf(0)); ctx.stroke()
      const y = yOf(frame.heightM)
      ctx.fillStyle = '#5aa9ff'; ctx.shadowColor = '#5aa9ff'; ctx.shadowBlur = 10 * dpr
      ctx.beginPath(); ctx.moveTo(x - 12 * dpr, y); ctx.lineTo(x - 4 * dpr, y - 5 * dpr); ctx.lineTo(x - 4 * dpr, y + 5 * dpr); ctx.closePath(); ctx.fill()
      ctx.shadowBlur = 0
      const hm = frame.heightM
      ctx.textAlign = 'right'; ctx.fillStyle = '#cfe3ff'; ctx.font = `${12 * dpr}px ${MONO}`
      ctx.fillText(`${hm >= 0 ? '' : '−'}${Math.abs(hm).toFixed(Math.abs(hm) < 10 ? 1 : 0)} ${labels.metres}`, x - 16 * dpr, y + 4 * dpr)
      ctx.fillStyle = '#7f95a8'; ctx.font = `${10 * dpr}px ${MONO}`
      ctx.fillText(labels.height, W - 14 * dpr, (64 + inset) * dpr); ctx.fillText(labels.source[height.source], W - 14 * dpr, (78 + inset) * dpr)
    } else if (mode !== 'world') {
      ctx.textAlign = 'right'; ctx.fillStyle = '#7f95a8'; ctx.font = `${10 * dpr}px ${MONO}`
      ctx.fillText(labels.noHeight, W - 14 * dpr, (64 + inset) * dpr)
    }

    // Side view, top left under the angles: the quad seen from its right side, nose to the right — pitch, loops and
    // flips read here at once. Body x (forward) and z (up) projected on the plane of its heading.
    {
      const m = levelHeading(M).m
      const bw = 150 * dpr, bh = 100 * dpr, bx = 12 * dpr, by = (92 + inset) * dpr, cx = bx + bw / 2 - 8 * dpr, cy = by + bh / 2 + 2 * dpr
      ctx.fillStyle = 'rgba(8,14,20,.6)'; ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = dpr
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 10 * dpr); ctx.fill(); ctx.stroke()
      ctx.strokeStyle = 'rgba(62,242,200,.25)'; ctx.setLineDash([3 * dpr, 4 * dpr])
      ctx.beginPath(); ctx.moveTo(bx + 8 * dpr, cy); ctx.lineTo(bx + bw - 8 * dpr, cy); ctx.stroke(); ctx.setLineDash([])
      const k = 38 * dpr
      const side = (x: number, z: number): [number, number] => [cx + (m[0] * x + m[2] * z) * k, cy - (m[6] * x + m[8] * z) * k]
      const line = (pts: [number, number][], color: string, wd: number) => {
        ctx.strokeStyle = color; ctx.lineWidth = wd * dpr; ctx.lineCap = 'round'
        ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke()
      }
      line([side(-ARM, 0), side(ARM, 0)], 'rgba(150,175,195,.9)', 3)
      line([side(-ARM - PROP, 0.14), side(-ARM + PROP, 0.14)], `rgba(${REAR},.8)`, 2)
      line([side(ARM - PROP, 0.14), side(ARM + PROP, 0.14)], `rgba(${FRONT},.9)`, 2)
      line([side(-ARM, 0), side(-ARM, 0.14)], 'rgba(150,175,195,.9)', 2)
      line([side(ARM, 0), side(ARM, 0.14)], 'rgba(150,175,195,.9)', 2)
      const cam = side(0.5, 0.08)
      ctx.textAlign = 'left'; ctx.font = `${10 * dpr}px ${MONO}`
      // Where the camera looks: the uptilt from the frame, turned with the quad; its angle to the horizon is what
      // the pilot sees — level in fast flight when the nose-down pitch matches the uptilt.
      const a = (camDeg * Math.PI) / 180, dx = Math.cos(a), dz = Math.sin(a)
      const ray = (t: number) => side(0.5 + Math.cos(a + t) * 1.1, 0.08 + Math.sin(a + t) * 1.1)
      const spread = (12 * Math.PI) / 180, e1 = ray(spread), e2 = ray(-spread)
      ctx.fillStyle = `rgba(${FRONT},.14)`; ctx.beginPath(); ctx.moveTo(cam[0], cam[1]); ctx.lineTo(e1[0], e1[1]); ctx.lineTo(e2[0], e2[1]); ctx.closePath(); ctx.fill()
      line([cam, ray(0)], `rgba(${FRONT},${cameraDeg === null ? '.4' : '.85'})`, 1.5)
      const look = Math.asin(Math.max(-1, Math.min(1, m[6] * dx + m[8] * dz))) * (180 / Math.PI)
      ctx.fillStyle = cameraDeg === null ? '#7f95a8' : '#ffd27a'
      const text = cameraDeg === null ? labels.noCamera.replace('{a}', String(camDeg)) : labels.camera.replace('{a}', String(camDeg)).replace('{e}', `${look >= 0 ? '+' : '−'}${Math.abs(Math.round(look))}`)
      ctx.fillText(text, bx + 8 * dpr, by + bh - 8 * dpr)
      ctx.fillStyle = `rgb(${FRONT})`; ctx.beginPath(); ctx.arc(cam[0], cam[1], 3.5 * dpr, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = '#7f95a8'
      ctx.fillText(labels.side, bx + 8 * dpr, by + 14 * dpr)
    }
  }, [frame, propsOut, labels, size, height, cameraDeg, mode, track, headingFromGps, orbit, lite])

  const onDown = (e: React.PointerEvent) => { if (mode === 'world') { drag.current = e.clientX; (e.target as Element).setPointerCapture?.(e.pointerId) } }
  const onMove = (e: React.PointerEvent) => {
    if (drag.current === null) return
    const dx = e.clientX - drag.current
    drag.current = e.clientX
    setOrbit((o) => o - dx * 0.01)
  }
  const onUp = () => { drag.current = null }

  return <canvas ref={ref} className={`quad-view ${mode === 'world' ? 'draggable' : ''}`} role="img" aria-label="3D"
    onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
}

/**
 * Canvas pixels per screen point. A Retina screen would want 2, four times the pixels of 1; the replay is redrawn
 * 60 times a second, so it is held to 1.5 (the lines stay sharp, the work drops by almost half) and to about
 * 1.6 million pixels on a big window. «Лёгкая графика»: 1.
 */
export const MAX_SCALE = 1.5, MAX_PIXELS = 1.6e6
export function canvasScale(width: number, height: number, lite = false): number {
  const screen = window.devicePixelRatio || 1
  if (lite) return Math.min(1, screen)
  const byPixels = Math.sqrt(MAX_PIXELS / Math.max(1, width * height))
  return Math.max(Math.min(1, screen), Math.min(screen, MAX_SCALE, byPixels))
}

/** One stick gimbal: x and y from −1..1. */
export function Stick({ x, y, label }: { x: number; y: number; label: string }) {
  return (
    <div className="stick">
      <div className="stick-box"><i style={{ left: `${50 + x * 45}%`, top: `${50 - y * 45}%` }} /></div>
      <small>{label}</small>
    </div>
  )
}
