// «Было → стало»: the first flight after a write, against the newest flight with the old values, from the flight
// journal of this drone. Better — go on; worse — one button puts the old values back.
import { useMemo } from 'react'
import type { FlightLog } from '../core/blackbox'
import { logMatchesFc, uidFromLog } from '../core/cardImport'
import { findCheck, judge, type CheckRow } from '../core/journal'
import { useDrone } from '../drone'
import { useBackups } from '../history'
import { fill, locale, useI18n, type Key } from '../i18n'
import { useJournal } from '../settings'
import { UndoWritten } from './ApplyPanel'
import { Glass } from './Glass'

const UNIT: Record<CheckRow['key'], string> = { shake: ' °/с', filtered: ' °/с', motor: ' %', dterm: '', overshoot0: ' %', overshoot1: ' %' }
const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1))

export function AfterWrite({ log }: { log: FlightLog }) {
  const { t, lang } = useI18n()
  const { entry, journal } = useJournal(log)
  const info = useDrone().info
  const match = info ? logMatchesFc(log.sysConfig, info) : null
  const sameDrone = match === 'same-chip' || match === 'no-chip-same-board'
  const history = useBackups(uidFromLog(log.sysConfig.DeviceUID) ?? (sameDrone ? info!.uid : '-'))
  const check = useMemo(() => (entry ? findCheck(entry, journal, history) : null), [entry, journal, history])
  if (!check || !entry) return null

  const w = check.write
  const when = new Date(w.date).toLocaleString(locale(lang), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const what = check.names.map((n) => `${n} ${w.before![n]} → ${w.after![n]}`).join(', ')
  const pick = (r: Record<string, unknown>) => Object.fromEntries(check.names.map((n) => [n, r[n]])) as Record<string, number | string>

  if (!check.before) {
    return (
      <Glass className="card after-write">
        <h3>{fill(t('aw.title'), { when })}</h3>
        <p className="note">{what}</p>
        <p className="note">{t('aw.noBefore')}</p>
      </Glass>
    )
  }
  const j = judge(check.before.m, entry.m)
  return (
    <Glass className={`card after-write ${j.verdict}`}>
      <h3>{t(`aw.${j.verdict}` as Key)}</h3>
      <p className="note">{fill(t('aw.sub'), { when, what })}</p>
      {j.rows.length > 0 && (
        <table className="diff aw-table">
          <thead><tr><th>{t('aw.col.what')}</th><th>{t('aw.col.before')}</th><th>{t('aw.col.after')}</th><th /></tr></thead>
          <tbody>{j.rows.map((r) => (
            <tr key={r.key} className={`aw-${r.verdict}`}>
              <td>{t(`aw.row.${r.key}` as Key)}</td><td>{fmt(r.before)}{UNIT[r.key]}</td><td>{fmt(r.after)}{UNIT[r.key]}</td>
              <td>{t(`aw.v.${r.verdict}` as Key)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <p className={j.verdict === 'better' ? 'ok-line' : j.verdict === 'worse' ? 'warn-line' : 'note'}>{t(`aw.${j.verdict}Hint` as Key)}</p>
      {j.verdict === 'worse' && <UndoWritten written={{ by: 'log', date: w.date, before: pick(w.before!), after: pick(w.after!) }} log={log} />}
    </Glass>
  )
}
