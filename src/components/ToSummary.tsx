// Advice on the explaining pages (PID, filters, flight): the tick when it is written, else a way to «Summary»,
// the one place where advice from a log is written — so nothing gets written twice from two pages.
import type { FlightLog } from '../core/blackbox'
import type { Value } from '../core/cli'
import { useI18n } from '../i18n'
import { useWritten } from './ApplyPanel'

/** Ticks this advice in «Summary» when it opens (one hand-over). */
let picked: string | null = null
export const takePicked = () => { const p = picked; picked = null; return p }
export const scriptKey = (cli: string[]) => cli.filter((l) => l !== 'save').join('|')

export function openSummary(cli?: string[]) {
  picked = cli ? scriptKey(cli) : null
  window.dispatchEvent(new CustomEvent('dw-open', { detail: 'summary' }))
}

export function WrittenTick({ cli, log, current }: { cli: string[]; log: FlightLog | null; current?: Record<string, Value> }) {
  const { t } = useI18n()
  const done = useWritten(cli, log, current)
  if (!done) return null
  return <span className="tag-ok">{done.by === 'fc' ? `✓ ${t('apply.onDrone')}` : t('sum.writtenTag')}</span>
}

export function ToSummary({ cli, log, current }: { cli: string[]; log: FlightLog | null; current?: Record<string, Value> }) {
  const { t } = useI18n()
  const done = useWritten(cli, log, current)
  if (!cli.some((l) => l.startsWith('set '))) return null
  if (done) return <p className="ok-line">✓ {done.by === 'fc' ? t('apply.onDrone') : t('sum.writtenTag').replace('✓ ', '')}</p>
  return <button className="chip" title={t('sum.toSummaryHint')} onClick={() => openSummary(cli)}>{t('sum.toSummary')} →</button>
}
