// The chat page without internet: a short typed or dictated command («сделай яв плавнее», «уменьши рейт
// ролла на 15%») becomes the same `set` lines the advice uses, with the values before and after. Nothing is
// written here: the page shows the change and the usual ApplyPanel writes it after the pilot confirms.
import { ALLOWED, SIMPLIFIED_APPLY, type Value } from './cli'
import type { Pid, Sliders } from './fc'
import { toCli, type AxisRate, type Rates } from './styles'

export type Axis = 'roll' | 'pitch' | 'yaw'
const AXES: Axis[] = ['roll', 'pitch', 'yaw']

/** What the drone has now: read over USB, or from the log header when no drone is connected. */
export interface ChatContext {
  rates: Rates | null
  pid: Record<Axis, Pid> | null
  sliders: Pick<Sliders, 'mode' | 'pi' | 'd'> | null
}

/** One value that changes, for the «was → becomes» lines of the answer. */
export interface Row { axis: Axis | 'rp'; what: 'max' | 'center' | 'expo' | 'p' | 'd' | 'piSlider' | 'dSlider'; from: number; to: number }

export type Reply =
  | { kind: 'change'; intent: string; rows: Row[]; cli: string[]; from: Record<string, Value>; limited: boolean }
  | { kind: 'say'; key: 'help' | 'next' | 'undo' | 'unknown' | 'noRates' | 'notActual' | 'noPid' | 'yawPid' | 'dDirect' | 'noAxisChange' }

/** Rates and gains move at most this much per write, like PID advice (cli MAX_PID_CHANGE). */
export const MAX_STEP = 0.25
const DEFAULT_STEP = 0.1
const EXPO_STEP = 0.1

// Cyrillic has no \b in JS regexes: a word starts where no letter precedes.
const W = '(?<![a-zа-яёіїєґʼ\'])'
const has = (s: string, re: string) => new RegExp(re, 'u').test(s)

const AXIS_RE: Record<Axis, string> = {
  roll: `${W}(ролл|рол|крен|roll)`,
  pitch: `${W}(пич|питч|пітч|піч|тангаж|pitch)`,
  yaw: `${W}(яв|яу|йоу|ёу|рыск|риск|нишпор|yaw)`,
}
const DOWN = `уменьш|меньш|сниз|пониз|убав|медлен|ниже|зменш|менш|знизь|повільн|lower|reduc|decreas|less|slower`
const UP = `увелич|больш|подним|подыми|повыс|добав|быстр|выше|збільш|більш|підні|підвищ|швидш|increas|raise|more|faster|higher`
const SMOOTH = `плавн|мягч|мягк|спокойн|м[ʼ']?як|спокійн|smooth|soft`
const SHARP = `резч|резк|остр|агрессив|різк|гостр|sharp|aggress|crisp`

export function parseCommand(input: string, ctx: ChatContext): Reply {
  const s = input.toLowerCase().replace(/ё/g, 'е')
  if (has(s, `помощ|помог|умеешь|help|вмієш|допомо|что ты можешь|що ти можеш`)) return { kind: 'say', key: 'help' }
  if (has(s, `отмен|откат|undo|скасу|${W}верни|${W}поверни`)) return { kind: 'say', key: 'undo' }
  if (has(s, `дальше|следующ|что делать|что менять|next|далі|наступн|що робити|що міняти`)) return { kind: 'say', key: 'next' }

  const axes = AXES.filter((a) => has(s, AXIS_RE[a]))
  const down = has(s, DOWN), up = has(s, UP), smooth = has(s, SMOOTH), sharp = has(s, SHARP)
  const pct = /(\d+(?:[.,]\d+)?)\s*(%|процент|відсот|percent)/.exec(s)
  const to = /(?:^|\s)(?:до|to)\s+(\d+(?:[.,]\d+)?)/.exec(s)
  const step = pct ? Number(pct[1].replace(',', '.')) / 100 : DEFAULT_STEP
  const absolute = !pct && to ? Number(to[1].replace(',', '.')) : null

  const isP = has(s, `${W}(p|п|пэ|пе|пи)(?![a-zа-яіїє])|пропорц|proportional`)
  const isD = has(s, `${W}(d|д|дэ|де|ди)(?![a-zа-яіїє])|демпф|дамп|damp`)
  if ((isP || isD) && (up || down)) return pidChange(ctx, axes, isD ? 'd' : 'p', up ? 1 : -1, step)

  const isExpo = has(s, `экспо|експо|expo`)
  const isCenter = has(s, `центр|center|чувств|чутлив`)
  const isRate = has(s, `рейт|rate|скорост|швидк|макс|max|вращ|оберт|крут`)
  if (smooth || sharp) return rateChange(ctx, axes, smooth ? 'smooth' : 'sharp', 0, null)
  if ((up || down || absolute !== null) && (isExpo || isCenter || isRate || axes.length)) {
    const what = isExpo ? 'expo' : isCenter ? 'center' : 'max'
    return rateChange(ctx, axes, what, up ? 1 : down ? -1 : 0, absolute, step)
  }
  return { kind: 'say', key: 'unknown' }
}

const clampStep = (step: number) => Math.min(MAX_STEP, Math.max(0.01, step))

/** New value `from` moved by `dir` × `step`, or towards `absolute` but never more than MAX_STEP. */
function move(from: number, dir: number, step: number, absolute: number | null): { to: number; limited: boolean } {
  if (absolute !== null) {
    const lo = from * (1 - MAX_STEP), hi = from * (1 + MAX_STEP)
    const to = Math.min(hi, Math.max(lo, absolute))
    return { to, limited: to !== absolute }
  }
  return { to: from * (1 + dir * clampStep(step)), limited: step > MAX_STEP }
}

function rateChange(ctx: ChatContext, axesAsked: Axis[], what: 'max' | 'center' | 'expo' | 'smooth' | 'sharp', dir: number, absolute: number | null, step = DEFAULT_STEP): Reply {
  const r = ctx.rates
  if (!r) return { kind: 'say', key: 'noRates' }
  if (r.type !== 'ACTUAL') return { kind: 'say', key: 'notActual' }
  if (what !== 'smooth' && what !== 'sharp' && dir === 0 && absolute === null) return { kind: 'say', key: 'unknown' }
  // No axis named: the feel of the whole quad.
  const axes = axesAsked.length ? axesAsked : AXES
  const rows: Row[] = [], cli: string[] = [], from: Record<string, Value> = {}
  let limited = false
  for (const a of axes) {
    const now = r[a], next: AxisRate = { ...now }
    if (what === 'smooth' || what === 'sharp') {
      // Smoother: softer around the centre (more expo, lower centre rate); the flip rate stays.
      const d = what === 'smooth' ? 1 : -1
      next.expo = Math.min(1, Math.max(0, now.expo + d * EXPO_STEP))
      next.center = Math.max(10, now.center * (1 - d * DEFAULT_STEP))
    } else if (what === 'expo') {
      const want = absolute !== null ? (absolute > 1 ? absolute / 100 : absolute) : now.expo + dir * EXPO_STEP
      next.expo = Math.min(1, Math.max(0, Math.min(now.expo + 0.25, Math.max(now.expo - 0.25, want))))
      limited ||= next.expo !== Math.min(1, Math.max(0, want))
    } else {
      const m = move(now[what], dir, step, absolute)
      next[what] = Math.max(10, m.to)
      limited ||= m.limited
    }
    // ACTUAL rates: the max rate is never below the centre rate.
    if (next.max < next.center) { if (what === 'max') next.center = next.max; else next.max = next.center }
    const a0 = toCli(now), a1 = toCli(next)
    const set = (name: string, f: number, t: number, row: Row['what'], scale: number) => {
      if (f === t) return
      const [lo, hi] = ALLOWED[name]
      const v = Math.min(hi, Math.max(lo, t))
      cli.push(`set ${name} = ${v}`); from[name] = f
      rows.push({ axis: a, what: row, from: f * scale, to: v * scale })
    }
    set(`${a}_rc_rate`, a0.rc, a1.rc, 'center', 10)
    set(`${a}_srate`, a0.srate, a1.srate, 'max', 10)
    set(`${a}_expo`, a0.expo, a1.expo, 'expo', 0.01)
  }
  if (!cli.length) return { kind: 'say', key: 'noAxisChange' }
  return { kind: 'change', intent: what, rows, cli: [...cli, 'save'], from, limited }
}

function pidChange(ctx: ChatContext, axesAsked: Axis[], term: 'p' | 'd', dir: number, step: number): Reply {
  const s = ctx.sliders
  // With simplified tuning on, the Configurator derives P and D from sliders that act on roll and pitch together.
  if (s && s.mode !== 'OFF') {
    const name = term === 'p' ? 'simplified_pi_gain' : 'simplified_d_gain'
    const now = term === 'p' ? s.pi : s.d
    const [lo, hi] = ALLOWED[name]
    // Sliders move in steps of 5 in the Configurator.
    const to = Math.min(hi, Math.max(lo, Math.round((now * (1 + dir * clampStep(step))) / 5) * 5))
    const v = to === now ? Math.min(hi, Math.max(lo, now + dir * 5)) : to
    if (v === now) return { kind: 'say', key: 'noAxisChange' }
    return { kind: 'change', intent: `${term}Slider`, rows: [{ axis: 'rp', what: term === 'p' ? 'piSlider' : 'dSlider', from: now, to: v }], cli: [`set ${name} = ${v}`, SIMPLIFIED_APPLY, 'save'], from: { [name]: now }, limited: step > MAX_STEP }
  }
  if (term === 'd') return { kind: 'say', key: 'dDirect' }
  if (axesAsked.length === 1 && axesAsked[0] === 'yaw') return { kind: 'say', key: 'yawPid' }
  if (!ctx.pid) return { kind: 'say', key: 'noPid' }
  const axes = (axesAsked.length ? axesAsked : AXES).filter((a): a is 'roll' | 'pitch' => a !== 'yaw')
  const rows: Row[] = [], cli: string[] = [], from: Record<string, Value> = {}
  for (const a of axes) {
    const now = ctx.pid[a].p
    const [lo, hi] = ALLOWED[`p_${a}`]
    let v = Math.min(hi, Math.max(lo, Math.round(now * (1 + dir * clampStep(step)))))
    if (v === now) v = Math.min(hi, Math.max(lo, now + dir))
    if (v === now) continue
    cli.push(`set p_${a} = ${v}`); from[`p_${a}`] = now
    rows.push({ axis: a, what: 'p', from: now, to: v })
  }
  if (!cli.length) return { kind: 'say', key: 'noAxisChange' }
  return { kind: 'change', intent: 'p', rows, cli: [...cli, 'save'], from, limited: step > MAX_STEP }
}

/** Values the page knows, by CLI name: the «was» column for answers from the AI. */
export function knownValues(ctx: ChatContext): Record<string, Value> {
  const out: Record<string, Value> = {}
  if (ctx.rates) {
    out.rates_type = ctx.rates.type
    for (const a of AXES) {
      const c = toCli(ctx.rates[a])
      out[`${a}_rc_rate`] = c.rc; out[`${a}_srate`] = c.srate; out[`${a}_expo`] = c.expo
    }
  }
  if (ctx.pid) for (const a of AXES) { out[`p_${a}`] = ctx.pid[a].p; out[`i_${a}`] = ctx.pid[a].i; out[`d_${a}`] = ctx.pid[a].d }
  if (ctx.sliders) { out.simplified_pids_mode = ctx.sliders.mode; out.simplified_pi_gain = ctx.sliders.pi; out.simplified_d_gain = ctx.sliders.d }
  return out
}

/**
 * An AI proposal keeps to the same steps as the app's own advice: a known number moves at most 25%
 * (or 10 units for small values such as expo), and the slider apply line only follows a slider change.
 * Returns the offending variable, or null when the proposal may go to the ApplyPanel.
 */
export function tooBigStep(changes: { name: string; value: Value }[], known: Record<string, Value>): string | null {
  for (const c of changes) {
    const now = known[c.name]
    if (typeof now !== 'number' || typeof c.value !== 'number' || now === 0) continue
    if (Math.abs(c.value - now) > Math.max(MAX_STEP * Math.abs(now), 10)) return c.name
  }
  return null
}
