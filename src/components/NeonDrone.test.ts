import { describe, expect, it } from 'vitest'
import { flightLoop, LOOP_S } from './NeonDrone'

describe('the neon quad in the sidebar', () => {
  const poses = flightLoop()
  const step = (i: number) => {
    const a = poses[i].m, b = poses[(i + 1) % poses.length].m
    const trace = a.reduce((s, r, k) => s + r.reduce((q, v, j) => q + v * b[k][j], 0), 0)
    return (Math.acos(Math.min(1, (trace - 1) / 2)) * 180) / Math.PI / (LOOP_S / poses.length)
  }
  it('never stops and closes without a jump', () => {
    const speeds = poses.map((_, i) => step(i))
    expect(Math.min(...speeds)).toBeGreaterThan(60)
    expect(Math.max(...speeds)).toBeLessThan(320)
  })
  it('turns as much one way as the other', () => {
    // Turn about the screen's own axes, summed separately for each direction.
    const sum = [[0, 0], [0, 0], [0, 0]]
    poses.forEach((p, i) => {
      const a = p.m, b = poses[(i + 1) % poses.length].m
      const d = (r: number, c: number) => b[r].reduce((s, v, k) => s + v * a[c][k], 0)
      ;[d(2, 1) - d(1, 2), d(0, 2) - d(2, 0), d(1, 0) - d(0, 1)].forEach((v, k) => { sum[k][v > 0 ? 0 : 1] += Math.abs(v) / 2 / (2 * Math.PI) })
    })
    for (const [there, back] of sum) expect(Math.min(there, back) / Math.max(there, back)).toBeGreaterThan(0.75)
  })
  it('turns the word only when the plate is edge-on', () => {
    poses.forEach((p, i) => { const q = poses[(i + 1) % poses.length]; if (p.up !== q.up) expect(p.n * q.n).toBeLessThan(0) })
  })
})
