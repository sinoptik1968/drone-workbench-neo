// Sticks to motors: how often the radio link sends stick positions, and whether feedforward turns that
// into spikes. Feedforward overshoot is judged on the PID page (pidAdvice ff-overshoot); here only its
// smoothness.
import { isDamaged, type FlightLog } from './blackbox'

/** Radio packets per second as Betaflight measured them (header), or null. */
export function linkHz(log: FlightLog): number | null {
  const c = log.sysConfig
  const smoothed = Number(c.rc_smoothing_rx_smoothed)
  if (smoothed > 0) return Math.round(smoothed)
  // Betaflight 4.3: average packet interval in microseconds.
  const us = Number(c.rc_smoothing_rx_average)
  return us > 0 ? Math.round(1e6 / us) : null
}

/**
 * Spikiness of feedforward on roll and pitch: the share of its RMS that is faster than ~30 Hz (feedforward
 * minus its 15 ms moving average) while the sticks move. Smooth stick input gives 0.0–0.2.
 */
export function ffSpikiness(log: FlightLog): number | null {
  const fs = log.sampleRateHz, n = log.frames
  if (!(fs > 0)) return null
  const w = Math.max(2, Math.round(0.015 * fs)), half = Math.floor(w / 2)
  let fast = 0, all = 0, count = 0
  for (const axis of [0, 1]) {
    const f = log.columns[`axisF[${axis}]`], sp = log.columns[`setpoint[${axis}]`]
    if (!f || !sp) continue
    let s = 0
    for (let i = 0; i < n; i++) {
      s += f[i]
      if (i >= w) s -= f[i - w]
      if (i < w) continue
      // The centred sample against the window's mean; only while the stick moves or feedforward acts.
      const j = i - half
      if (Math.abs(sp[j]) < 30 && Math.abs(f[j]) < 1) continue
      fast += (f[j] - s / w) ** 2; all += f[j] ** 2; count++
    }
  }
  return count > fs * 2 && all > 0 ? Math.round(Math.sqrt(fast / all) * 100) / 100 : null
}

export type StickCheck = 'link' | 'ffSpikes'
export interface StickStep {
  check: StickCheck
  verdict: 'ok' | 'suggest' | 'note' | 'info'
  variant: string
  p: Record<string, number | string>
  cli?: string[]
  from?: Record<string, number | string>
}

/** Below this many packets per second feedforward comes in steps and RC smoothing adds delay. */
export const SLOW_LINK_HZ = 100
/** Feedforward spikiness above which it is mostly link jitter, not stick movement. App heuristic. */
export const FF_SPIKY = 0.25
const SMOOTH_MAX = 75
const JITTER_MAX = 20

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const AVERAGING = ['OFF', '2_POINT', '3_POINT', '4_POINT']

export function stickSteps(log: FlightLog): StickStep[] {
  if (isDamaged(log)) return []
  const c = log.sysConfig
  const out: StickStep[] = []
  const hz = linkHz(log)
  if (hz !== null) {
    const cutoff = Array.isArray(c.rc_smoothing_active_cutoffs_ff_sp_thr) ? Number(c.rc_smoothing_active_cutoffs_ff_sp_thr[0]) : NaN
    const p = { hz, cutoff: Number.isFinite(cutoff) && cutoff > 0 ? cutoff : '—' }
    out.push(hz < SLOW_LINK_HZ ? { check: 'link', verdict: 'note', variant: 'slow', p } : { check: 'link', verdict: 'info', variant: 'ok', p })
  }

  const spikes = ffSpikiness(log)
  // Feedforward off (F = 0 on roll and pitch): nothing to smooth.
  const f = [c.rollPID, c.pitchPID].map((v) => (Array.isArray(v) ? Number(v[4]) : NaN))
  if (spikes === null || f.every((x) => x === 0)) return out
  const averaging = num(c.ff_averaging), smooth = num(c.ff_smooth_factor), jitter = num(c.ff_jitter_factor)
  const p = { spikes: Math.round(spikes * 100), averaging: averaging !== null ? AVERAGING[averaging] ?? averaging : '—', smooth: smooth ?? '—', jitter: jitter ?? '—' }
  if (spikes <= FF_SPIKY) out.push({ check: 'ffSpikes', verdict: 'ok', variant: 'ok', p })
  // One knob at a time, the most effective first: averaging, then smoothing, then the jitter reduction.
  else if (averaging === 0) out.push({ check: 'ffSpikes', verdict: 'suggest', variant: 'averaging', p, cli: ['set feedforward_averaging = 2_POINT', 'save'], from: { feedforward_averaging: 'OFF' } })
  else if (smooth !== null && smooth < SMOOTH_MAX) {
    const to = Math.min(SMOOTH_MAX, smooth + 10)
    out.push({ check: 'ffSpikes', verdict: 'suggest', variant: 'smooth', p: { ...p, to }, cli: [`set feedforward_smooth_factor = ${to}`, 'save'], from: { feedforward_smooth_factor: smooth } })
  } else if (jitter !== null && jitter < JITTER_MAX) {
    const to = Math.min(JITTER_MAX, jitter + 3)
    out.push({ check: 'ffSpikes', verdict: 'suggest', variant: 'jitter', p: { ...p, to }, cli: [`set feedforward_jitter_factor = ${to}`, 'save'], from: { feedforward_jitter_factor: jitter } })
  } else out.push({ check: 'ffSpikes', verdict: 'note', variant: 'max', p })
  return out
}
