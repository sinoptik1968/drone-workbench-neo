import type { FlightLog } from '../core/blackbox'
import type { Delta, Verdict } from '../core/compare'
import { compareSettings } from '../core/garage'
import { fill, useI18n } from '../i18n'

const MARK: Record<Verdict, { sign: string; color: string }> = {
  better: { sign: '▼', color: '#3ef2c8' },
  worse: { sign: '▲', color: '#ff7a7a' },
  same: { sign: '=', color: '#7f95a8' },
}

export function VerdictCell({ v }: { v: Verdict }) {
  const { t } = useI18n()
  return <td style={{ color: MARK[v].color }}>{MARK[v].sign} {t(`cmp.${v}`)}</td>
}

/** One row of a before/after table. */
export function DeltaRow({ label, d, digits = 1, unit = '' }: { label: string; d: Delta; digits?: number; unit?: string }) {
  return (
    <tr>
      <td>{label}</td>
      <td>{d.before.toFixed(digits)}{unit}</td>
      <td>{d.after.toFixed(digits)}{unit}</td>
      <VerdictCell v={d.verdict} />
    </tr>
  )
}

/** More changes than this between two flights and nobody can tell which one helped. */
const MANY_CHANGES = 3

/**
 * What changed in the settings between the two logs (from their headers). With nothing changed, the difference
 * comes from the flight itself — style, battery, props — and the pilot should know that before judging it.
 */
export function SettingsChanged({ before, after }: { before: FlightLog; after: FlightLog }) {
  const { t } = useI18n()
  const changed = compareSettings(before.sysConfig, after.sysConfig).filter((r) => !r.same && r.name !== 'board')
  if (!changed.length) return <div className="warn-line">{t('cmp.sameSettings')}</div>
  return (
    <div className="cmp-changed">
      <span className="note small">{fill(t('cmp.changed'), { n: changed.length })}</span>
      <div className="chips">
        {changed.slice(0, 14).map((r) => <span key={r.name} className="chip static">{r.name === 'firmwareVersion' ? 'Betaflight' : r.name}: {r.a} → {r.b}</span>)}
        {changed.length > 14 && <span className="chip static">+{changed.length - 14}</span>}
      </div>
      {changed.length > MANY_CHANGES && <div className="warn-line">{fill(t('cmp.tooMany'), { n: changed.length })}</div>}
    </div>
  )
}
