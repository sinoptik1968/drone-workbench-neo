import { useEffect, useRef } from 'react'

/**
 * The neon quad at the top of the sidebar: a see-through outline with «neo» on it and four balls, flying an endless
 * freestyle loop. Near is yellow and bright, far is blue and dim. Decoration only: it shows no data.
 *
 * Drawing units: the quad's own axes are x = pitch, y = roll (nose at −y), z = yaw; screen y points down, z to the viewer.
 */
type V3 = [number, number, number]
type M3 = [V3, V3, V3]
type P4 = [number, number, number, number] // screen x, y, perspective scale, depth

const TAU = Math.PI * 2
export const LOOP_S = 26
const HALF_S = LOOP_S / 2, FRAMES = 2600, SUB = 4
const ARM = 196, HALF_W = 88, HALF_H = 124, CORNER = 34
const CAMERA = 1150, TILT = (32 * Math.PI) / 180
/** Half of the scene's side, in drawing units: the balls reach 370, the rest is room for their glow. */
const REACH = 425

const mul = (a: M3, b: M3): M3 => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j])) as M3
const rot = (m: M3, p: V3): V3 => m.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2]) as V3
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

function axisTurn(v: V3): M3 {
  const a = Math.hypot(...v)
  if (a < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const [x, y, z] = [v[0] / a, v[1] / a, v[2] / a], c = Math.cos(a), s = Math.sin(a), d = 1 - c
  return [[c + x * x * d, x * y * d - z * s, x * z * d + y * s], [y * x * d + z * s, c + y * y * d, y * z * d - x * s], [z * x * d - y * s, z * y * d + x * s, c + z * z * d]]
}
function turnOf(r: M3): V3 {
  const a = Math.acos(Math.max(-1, Math.min(1, (r[0][0] + r[1][1] + r[2][2] - 1) / 2)))
  if (a < 1e-9) return [0, 0, 0]
  const k = a / (2 * Math.sin(a))
  return [(r[2][1] - r[1][2]) * k, (r[0][2] - r[2][0]) * k, (r[1][0] - r[0][1]) * k]
}

/** The tricks: centre and length in seconds, axis, turns. They overlap, so the motion never stops. */
const H = Math.SQRT1_2
const THERE: [number, number, V3, number][] = [
  [1.0, 2.9, [0, 1, 0], 1], // roll
  [3.0, 3.0, [1, 0, 0], 1], // power loop
  [5.0, 2.9, [0, 0, 1], 1], // yaw spin
  [6.7, 2.2, [0, 1, 0], 0.5], [7.8, 2.2, [1, 0, 0], 0.5], // split-S
  [8.9, 2.2, [0, 0, 1], 0.5],
  [10.1, 2.6, [H, H, 0], 1], // diagonal flip
  [12.0, 2.6, [H, -H, 0], 1], // the other diagonal
]
/** The second half repeats every trick the opposite way. */
const TRICKS = THERE.concat(THERE.map(([c, len, axis, turns]): [number, number, V3, number] => [c + HALF_S, len, axis, -turns]))
/** Signed time from `c`, the short way round the loop. */
const away = (t: number, c: number) => ((((t - c + LOOP_S / 2) % LOOP_S) + LOOP_S) % LOOP_S) - LOOP_S / 2

function shiftAt(t: number): V3 {
  let y = 0, z = 0
  for (const way of [1, -1]) {
    const from = way > 0 ? 0 : HALF_S
    let u = away(t, from + 3) / 3
    if (Math.abs(u) < 0.5) { const q = TAU * (u + 0.5); y -= 34 * (1 - Math.cos(q)); z -= way * 60 * Math.sin(q) }
    u = away(t, from + 7.6) / 3.4
    if (Math.abs(u) < 0.5) y += 30 * (1 + Math.cos(TAU * u))
  }
  return [14 * Math.sin((TAU * t) / HALF_S), y, z]
}

/** How much the viewer sees the top (+) or the underside (−). */
const facing = (m: M3, o: V3) => m[0][2] * (-o[0] / CAMERA) + m[1][2] * (-o[1] / CAMERA) + m[2][2] * (1 - o[2] / CAMERA)

interface Pose { m: M3; o: V3; n: number; up: 1 | -1 }

/** Every pose of the loop; the small closing error of the tricks is spread over it, so the end meets the start. */
export function flightLoop(): Pose[] {
  const dt = LOOP_S / (FRAMES * SUB), raw: M3[] = []
  let r: M3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let i = 0; i < FRAMES * SUB; i++) {
    if (i % SUB === 0) raw.push(r)
    const w: V3 = [0, 0, 0]
    for (const [c, len, axis, turns] of TRICKS) {
      const d = away((i + 0.5) * dt, c)
      if (Math.abs(d) >= len / 2) continue
      const b = ((1 + Math.cos((TAU * d) / len)) / len) * TAU * turns * dt
      for (let j = 0; j < 3; j++) w[j] += axis[j] * b
    }
    r = mul(r, axisTurn(w))
  }
  const err = turnOf(r), tilt = axisTurn([TILT, 0, 0])
  const poses = raw.map((m, i): Pose => {
    const full = mul(tilt, mul(axisTurn(err.map((x) => (-x * i) / FRAMES) as V3), m)), o = shiftAt((i * LOOP_S) / FRAMES)
    return { m: full, o, n: facing(full, o), up: 1 }
  })
  // The word is turned the readable way up once for each time a side shows, and never while it is in view.
  const first = poses.findIndex((p, i) => p.n * poses[(i + FRAMES - 1) % FRAMES].n < 0)
  let run: Pose[] = []
  const close = () => { const s = run.reduce((a, p) => a + p.m[1][1] * Math.abs(p.n), 0); for (const p of run) p.up = s >= 0 ? 1 : -1; run = [] }
  for (let k = 0; k < FRAMES; k++) {
    const p = poses[(Math.max(0, first) + k) % FRAMES]
    if (run.length && p.n * run[run.length - 1].n < 0) close()
    run.push(p)
  }
  close()
  return poses
}

/** Two colours only, by depth: blue far away, yellow near. */
const STOPS: [number, V3][] = [[-250, [24, 96, 255]], [-90, [52, 132, 255]], [-22, [176, 208, 255]], [22, [255, 240, 196]], [90, [255, 206, 60]], [250, [255, 190, 24]]]
function colour(z: number): V3 {
  if (z <= STOPS[0][0]) return STOPS[0][1]
  for (let i = 1; i < STOPS.length; i++) {
    const [a, p] = STOPS[i - 1], [b, q] = STOPS[i]
    if (z <= b) { const t = (z - a) / (b - a); return [0, 1, 2].map((k) => p[k] + (q[k] - p[k]) * t) as V3 }
  }
  return STOPS[STOPS.length - 1][1]
}
/** 0 far … 1 near, evenly all the way. */
const nearness = (z: number) => clamp01((z + 270) / 540)
const css = (c: V3, a = 1) => `rgba(${c.map((v) => Math.round(Math.max(0, Math.min(255, v)))).join()},${a.toFixed(3)})`

const deg = Math.PI / 180
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): [number, number][] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * deg; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] })
const O = 21, OC = Math.cos(18 * deg), OS = Math.sin(18 * deg)
/** «neo» as single thin tubes, x right, y up, centred. */
const WORD: [number, number][][] = [
  [[-75, -21], [-75, 0], [-75, 21]],
  [...arc(-57, 3, 18, 180, 0, 14), [-39, -9], [-39, -21]],
  [[-2 - O * OC, -O * OS], [-2, 0], ...arc(-2, 0, O, 18, 318, 26)],
  arc(54, 0, O, 0, 360, 30),
]
const OUTLINE: V3[] = (() => {
  const x = HALF_W - CORNER, y = HALF_H - CORNER
  const corners = [...arc(x, y, CORNER, 0, 90, 8), ...arc(-x, y, CORNER, 90, 180, 8), ...arc(-x, -y, CORNER, 180, 270, 8), ...arc(x, -y, CORNER, 270, 360, 8)]
  // Cut into short pieces: each piece has one colour, so the change from yellow to blue stays smooth.
  return corners.concat([corners[0]]).flatMap(([ax, ay], i, all): V3[] => {
    const next = all[i + 1]
    if (!next) return [[ax, ay, 0]]
    const n = Math.max(1, Math.round(Math.hypot(next[0] - ax, next[1] - ay) / 9))
    return Array.from({ length: n }, (_, k): V3 => [ax + ((next[0] - ax) * k) / n, ay + ((next[1] - ay) * k) / n, 0])
  })
})()
const BALLS: V3[] = [[-ARM, -ARM, 0], [ARM, ARM, 0], [ARM, -ARM, 0], [-ARM, ARM, 0]]

function drawBall(ctx: CanvasRenderingContext2D, [x, y, k, z]: P4, radius: number) {
  const r = radius * k, l = nearness(z), c = colour(z), bright = 0.42 + 0.66 * l
  const g = ctx.createRadialGradient(x - r * 0.28, y - r * 0.34, 0, x, y, r)
  for (let i = 0; i <= 8; i++) {
    const t = 1 - i / 8 // 1 at the highlight, 0 at the rim
    const f = 0.72 + 0.28 * Math.min(1, t * 2.2), w = (0.3 + 0.5 * l) * Math.max(0, t - 0.25) ** 1.5
    g.addColorStop(i / 8, css(c.map((v) => (v * f + (255 - v * f) * w) * bright) as V3))
  }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill()
}

/** One frame. `tubes` is a spare canvas of the same size: the neon is drawn there once and laid down blurred and sharp. */
function draw(ctx: CanvasRenderingContext2D, tubes: CanvasRenderingContext2D, { m, o, n, up }: Pose) {
  const W = ctx.canvas.width, Ht = ctx.canvas.height, s = Math.min(W, Ht) / (REACH * 2)
  const at = (p: V3): P4 => {
    const q = rot(m, p), z = q[2] + o[2], k = (CAMERA / (CAMERA - z)) * s
    return [W / 2 + (q[0] + o[0]) * k, Ht / 2 + (q[1] + o[1]) * k, k, z]
  }
  const lay = (blur: number) => { ctx.filter = blur ? `blur(${(blur * s).toFixed(2)}px)` : 'none'; ctx.drawImage(tubes.canvas, 0, 0); ctx.filter = 'none' }
  const wipe = () => tubes.clearRect(0, 0, W, Ht)
  ctx.clearRect(0, 0, W, Ht)

  // Glow round the balls.
  const balls = BALLS.map(at).sort((a, b) => a[3] - b[3])
  ctx.globalCompositeOperation = 'screen'
  for (const [x, y, k, z] of balls) {
    const l = nearness(z), r = (112 + 36 * l) * k, c = colour(z), a = 0.15 + 0.5 * l
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    for (let i = 0; i <= 6; i++) { const t = i / 6; g.addColorStop(t, css(c, a * (1 - t * t) ** 2)) }
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill()
  }

  // Soft rays from the body to the balls.
  wipe()
  for (const [bx, by] of BALLS) {
    for (let i = 1; i < 40; i++) {
      const t = 0.5 + (0.42 * i) / 39, f = (i / 39) ** 1.1, [x, y, k, z] = at([bx * t, by * t, 0])
      tubes.fillStyle = css(colour(z), f * (0.35 + 0.65 * nearness(z)) * 0.6)
      tubes.beginPath(); tubes.arc(x, y, (2.5 + 5 * f) * k, 0, TAU); tubes.fill()
    }
  }
  lay(14); lay(3)
  ctx.globalCompositeOperation = 'source-over'

  const middle = at([0, 0, 0])[3], camera = at([0, -84, 34])
  for (const b of balls) if (b[3] < middle) drawBall(ctx, b, 62)
  if (n < 0) drawBall(ctx, camera, 30)

  // The neon: outline, a little dimmer from below, and the word.
  wipe()
  const stroke = (points: V3[], width: number, core: number, alpha: number) => {
    const q = points.map(at)
    tubes.globalAlpha = alpha; tubes.lineCap = 'round'
    for (const inner of [false, true]) {
      for (let i = 1; i < q.length; i++) {
        const [a, b] = [q[i - 1], q[i]], c = colour(a[3] + b[3])
        tubes.strokeStyle = css(inner ? (c.map((v) => v * 0.35 + 255 * 0.65) as V3) : c)
        tubes.lineWidth = Math.max(inner ? 0.5 : 1, width * (inner ? core : 1) * ((a[2] + b[2]) / 2))
        tubes.beginPath(); tubes.moveTo(a[0], a[1]); tubes.lineTo(b[0], b[1]); tubes.stroke()
      }
    }
    tubes.globalAlpha = 1
  }
  stroke(OUTLINE, 9, 0.38, 0.82 + 0.18 * Math.max(-1, Math.min(1, n / 0.25)))
  // Seen from below the letters are swapped left to right, so they read normally instead of mirrored.
  const seen = clamp01((Math.abs(n) - 0.06) / 0.16), rx = n >= 0 ? up : -up
  if (seen > 0) for (const line of WORD) stroke(line.map(([x, y]): V3 => [rx * x * 0.92, 40 - up * y * 0.92, 0]), 5.5, 0.5, seen)
  ctx.globalCompositeOperation = 'screen'
  lay(26); lay(9)
  ctx.globalCompositeOperation = 'source-over'
  lay(0)

  if (n >= 0) drawBall(ctx, camera, 30)
  for (const b of balls) if (b[3] >= middle) drawBall(ctx, b, 62)
}

/** 30 frames a second: 60 cost a visible window half a core. `lite` («Лёгкая графика»): one canvas pixel per screen point. */
export function NeonDrone({ lite }: { lite: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext('2d'), tubes = document.createElement('canvas').getContext('2d')
    if (!canvas || !ctx || !tubes) return
    const poses = flightLoop(), start = performance.now()
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let request = 0, last = -Infinity
    const show = (now: number) => {
      const scale = lite ? 1 : Math.min(2, window.devicePixelRatio || 1)
      const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale)
      if (!w || !h) return
      if (canvas.width !== w || canvas.height !== h) { canvas.width = tubes.canvas.width = w; canvas.height = tubes.canvas.height = h }
      draw(ctx, tubes, poses[Math.floor(((now - start) / 1000 / LOOP_S) * FRAMES) % FRAMES])
    }
    const tick = (now: number) => {
      if (now - last >= 30) { last = now; show(Math.max(now, start)) }
      request = requestAnimationFrame(tick)
    }
    tubes.canvas.width = canvas.width; tubes.canvas.height = canvas.height
    if (still) show(start)
    else request = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(request)
  }, [lite])
  return <canvas ref={ref} className="neon-drone" aria-hidden="true" />
}
