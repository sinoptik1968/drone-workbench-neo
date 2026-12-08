// Motor heat: how much the motor commands jitter in this flight (what turns into heat), and a warning before a
// step that lets more noise into the motors (weaker filters, more D, a higher master gain).
import { useMemo } from 'react'
import type { FlightLog } from '../core/blackbox'
import type { Value } from '../core/cli'
import { HEAT_HOT, HEAT_WARM, heatLevel, motorNoise } from '../core/heat'
import { heats } from '../core/written'
import { fill, useI18n, type Key } from '../i18n'

/** The motor state line: shown when the motors are warm or hot, or always with `always`. */
export function HeatLine({ log, always }: { log: FlightLog; always?: boolean }) {
  const { t } = useI18n()
  const pct = useMemo(() => motorNoise(log), [log])
  if (pct === null) return null
  const level = heatLevel(pct)
  if (level === 'cool' && !always) return null
  return (
    <div className={`heat-line heat-${level}`}>
      <span className="heat-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (pct / (HEAT_HOT * 1.5)) * 100)}%` }} /><b style={{ left: `${(HEAT_WARM / (HEAT_HOT * 1.5)) * 100}%` }} /><b style={{ left: `${(1 / 1.5) * 100}%` }} /></span>
      <span>{fill(t(`heat.${level}` as Key), { pct: pct.toFixed(1) })}</span>
    </div>
  )
}

/** Before writing a step that can warm the motors: what to check after the flight, stronger when already warm. */
export function HeatWarn({ log, cli, from }: { log: FlightLog; cli: string[]; from?: Record<string, Value> }) {
  const { t } = useI18n()
  const pct = useMemo(() => motorNoise(log), [log])
  if (!heats(cli, from)) return null
  const level = pct === null ? 'cool' : heatLevel(pct)
  return <div className={level === 'cool' ? 'note heat-warn' : 'warn-line heat-warn'}>{fill(t(`heat.step.${level}` as Key), { pct: pct?.toFixed(1) ?? '—' })}</div>
}
