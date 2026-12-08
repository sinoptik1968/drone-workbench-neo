// The tuning guide («Мастер»): the same checks as «Summary», laid out as steps a pilot walks through in order —
// shake first (a quad that shakes by itself cannot be judged on anything else), then filters, then the bounce
// after a flip, then the finer settings. Each step is done, waiting for the next flight, needs a flight of a
// certain kind, or has something to do now; the first step that is not done is where the guide opens.
import type { Summary, SummaryItem } from './summary'
import type { PidTargets } from './styles'

export type StepId = 'shake' | 'filters' | 'overshoot' | 'fine'
export const STEPS: StepId[] = ['shake', 'filters', 'overshoot', 'fine']

/** todo: something to write or check now; fly: needs a flight of a certain kind; ok: nothing to do. */
export type StepState = 'todo' | 'fly' | 'ok'

export interface GuideStep {
  id: StepId
  state: StepState
  /** What to do, most important first (fix, check, suggest). */
  todo: SummaryItem[]
  /** Why it could not be judged and what to fly for it. */
  fly: SummaryItem[]
  ok: SummaryItem[]
  /** The gauge: the step's own number against where it stops mattering (deg/s for shake, % for overshoot). */
  meter: { value: number; good: number; max: number; unit: string } | null
}

const isShake = (i: SummaryItem) => i.text.kind === 'pid' && (i.text.advice.kind === 'shake' || i.text.advice.kind === 'shake-accepted')

function stepOf(i: SummaryItem): StepId {
  if (isShake(i)) return 'shake'
  if (i.area === 'filters') return 'filters'
  if (i.area === 'pid') return 'overshoot'
  return 'fine'
}

export function buildGuide(sum: Summary, targets: PidTargets, shakeDps: number | null): GuideStep[] {
  const todo = [...(sum.next ? [sum.next] : []), ...sum.later]
  return STEPS.map((id) => {
    const mine = (l: SummaryItem[]) => l.filter((i) => stepOf(i) === id)
    const t = mine(todo), f = [...mine(sum.log), ...mine(sum.fly)], ok = mine(sum.ok)
    let meter: GuideStep['meter'] = null
    if (id === 'shake' && shakeDps !== null) meter = { value: shakeDps, good: 4, max: 20, unit: '°/с' }
    if (id === 'overshoot') {
      const pcts = [...t, ...ok].map((i) => (i.text.kind === 'pid' && 'overshootPct' in i.text.advice ? i.text.advice.overshootPct : NaN)).filter(Number.isFinite)
      if (pcts.length) meter = { value: Math.max(...pcts), good: targets.overshootModerate, max: Math.max(40, targets.overshootHigh * 1.6), unit: '%' }
    }
    const state: StepState = t.length ? 'todo' : f.length ? 'fly' : 'ok'
    return { id, state, todo: t, fly: f, ok, meter }
  })
}

/** Where the guide opens: the first step with something to do, else the first that needs a flight, else the end. */
export function currentStep(steps: GuideStep[]): number {
  const todo = steps.findIndex((s) => s.state === 'todo')
  if (todo >= 0) return todo
  const fly = steps.findIndex((s) => s.state === 'fly')
  return fly >= 0 ? fly : steps.length
}

/** Axes whose stick response could not be judged (too few sharp moves): the next flight needs them there. */
export function unreliableAxes(sum: Summary): number[] {
  const axes = sum.log.flatMap((i) => (i.text.kind === 'pid' && i.text.advice.kind === 'unreliable' ? [i.text.advice.axis] : []))
  return [...new Set(axes)].sort((a, b) => a - b)
}
