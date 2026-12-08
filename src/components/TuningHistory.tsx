// «История настройки»: the drone's flights from its journal on one chart — shake, motor jitter or noise after the
// filters — with the writes to the drone marked between the flights. In the standalone app the older flights of
// the drone's folder can be added in one go.
import { useEffect, useMemo, useState } from 'react'
import { parseLog, summarizeLogs, type FlightLog } from '../core/blackbox'
import { logMatchesFc, uidFromLog } from '../core/cardImport'
import type { GarageDrone } from '../core/dataFolder'
import { HEAT_HOT, HEAT_WARM } from '../core/heat'
import { entryOf, type JournalEntry } from '../core/journal'
import { SHAKE_DPS } from '../core/shake'
import { useDrone } from '../drone'
import { folder, useBackups } from '../history'
import { fill, locale, useI18n, type Key } from '../i18n'
import { addToJournal, droneKey, useJournal } from '../settings'
import { Glass } from './Glass'

type Series = 'shake' | 'motor' | 'filtered'
const VALUE: Record<Series, (e: JournalEntry) => number | null> = { shake: (e) => e.m.shake, motor: (e) => e.m.motor, filtered: (e) => e.m.filtered }
const UNIT: Record<Series, string> = { shake: '°/с', motor: '%', filtered: '°/с' }
/** Reference lines: where it stops mattering (shake) and the heat bands (motors). */
const MARKS: Record<Series, number[]> = { shake: [SHAKE_DPS], motor: [HEAT_WARM, HEAT_HOT], filtered: [] }
const COLOR: Record<Series, string> = { shake: '#ff9f1c', motor: '#ff7a4a', filtered: '#3ef2c8' }

const W = 640, H = 220, L = 44, R = 14, T = 14, B = 30

export function TuningHistory({ log }: { log: FlightLog }) {
  const { t, lang } = useI18n()
  const { journal } = useJournal(log)
  const info = useDrone().info
  const match = info ? logMatchesFc(log.sysConfig, info) : null
  const uid = uidFromLog(log.sysConfig.DeviceUID) ?? (match === 'same-chip' || match === 'no-chip-same-board' ? info!.uid : null)
  const writes = useBackups(uid ?? '-').filter((b) => b.status === 'saved' && b.after && b.before)
  const [series, setSeries] = useState<Series>('shake')
  const [drone, setDrone] = useState<GarageDrone | null>(null)
  const [busy, setBusy] = useState('')

  // The drone's folder, for adding its older flights.
  useEffect(() => {
    if (!folder || !uid) return
    let live = true
    void folder.garage().then((d) => { if (live) setDrone(d.find((x) => x.meta.uid === uid) ?? null) }, () => undefined)
    return () => { live = false }
  }, [uid])
  const missing = useMemo(() => (drone ? drone.logs.filter((n) => !journal.some((e) => e.name === n)) : []), [drone, journal])

  const fillFromFolder = async () => {
    if (!folder || !drone) return
    const key = droneKey(log), out: JournalEntry[] = []
    for (let k = 0; k < missing.length; k++) {
      setBusy(fill(t('hist.reading'), { n: k + 1, of: missing.length }))
      await new Promise((r) => setTimeout(r, 20))
      try {
        const bytes = await folder.readLog(drone.dir, missing[k])
        if (!bytes) continue
        const flight = summarizeLogs(bytes).filter((l) => l.flew).sort((a, b) => b.airborneS - a.airborneS)[0]
        if (!flight) continue
        const e = entryOf(parseLog(bytes, flight.index), missing[k])
        if (e) out.push(e)
      } catch { /* a damaged file: skip it */ }
    }
    addToJournal(key, out)
    setBusy('')
  }

  const points = journal.map((e, i) => ({ e, i, v: VALUE[series](e) })).filter((p): p is { e: JournalEntry; i: number; v: number } => p.v !== null)
  const marks = MARKS[series]
  const top = Math.max(...points.map((p) => p.v), ...marks.map((m) => m * 1.25), 0.1) * 1.1
  const n = journal.length
  const x = (i: number) => (n <= 1 ? L + (W - L - R) / 2 : L + (i / (n - 1)) * (W - L - R))
  const y = (v: number) => T + (1 - v / top) * (H - T - B)
  const day = (iso: string) => new Date(iso).toLocaleDateString(locale(lang), { day: '2-digit', month: '2-digit' })
  // A write sits between the last flight before it and the first after it.
  const writeAt = (date: string) => { const k = journal.findIndex((e) => e.date > date); return k < 0 ? null : k === 0 ? x(0) - 10 : (x(k - 1) + x(k)) / 2 }
  const every = Math.max(1, Math.ceil(n / 8))
  const first = points[0], last = points[points.length - 1]

  return (
    <Glass className="card history">
      <h3>{t('hist.title')}</h3>
      {n < 2 ? <p className="note">{t('hist.empty')}</p> : (
        <>
          <div className="actions">
            {(['shake', 'motor', 'filtered'] as Series[]).map((s) => (
              <button key={s} className={`chip ${series === s ? 'on' : ''}`} aria-pressed={series === s} onClick={() => setSeries(s)}>{t(`hist.s.${s}` as Key)}</button>
            ))}
          </div>
          <svg className="hist-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t(`hist.s.${series}` as Key)}>
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line x1={L} x2={W - R} y1={y(top * f)} y2={y(top * f)} stroke="currentColor" strokeOpacity=".1" />
                <text x={L - 6} y={y(top * f) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity=".6">{(top * f).toFixed(top < 5 ? 1 : 0)}</text>
              </g>
            ))}
            {marks.map((m) => <line key={m} x1={L} x2={W - R} y1={y(m)} y2={y(m)} stroke={series === 'motor' && m === HEAT_HOT ? '#ff7a4a' : '#3ef2c8'} strokeDasharray="4 4" strokeOpacity=".7" />)}
            {writes.map((w) => {
              const wx = writeAt(w.date)
              if (wx === null) return null
              return (
                <g key={w.id ?? w.date}>
                  <title>{`${day(w.date)}: ${Object.keys(w.after!).map((k) => `${k} ${w.before![k]} → ${w.after![k]}`).join(', ')}`}</title>
                  <line x1={wx} x2={wx} y1={T} y2={H - B} stroke="#be96ff" strokeDasharray="3 3" />
                  <circle cx={wx} cy={T + 4} r="4" fill="#be96ff" />
                </g>
              )
            })}
            <polyline fill="none" stroke={COLOR[series]} strokeWidth="2.5" points={points.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} />
            {points.map((p) => (
              <circle key={p.e.id} cx={x(p.i)} cy={y(p.v)} r={p.e.id === journal[n - 1].id ? 5 : 3.5} fill={COLOR[series]}>
                <title>{`${day(p.e.date)} · ${p.v} ${UNIT[series]} · ${p.e.name}`}</title>
              </circle>
            ))}
            {journal.map((e, i) => (i % every === 0 || i === n - 1) && (
              <text key={e.id} x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="currentColor" opacity=".6">{day(e.date)}</text>
            ))}
          </svg>
          <p className="note">{fill(t('hist.legend'), { flights: n, writes: writes.length })}
            {first && last && first !== last && ` ${fill(t('hist.change'), { from: first.v, to: last.v, unit: UNIT[series] })}`}</p>
        </>
      )}
      {folder && missing.length > 0 && (
        busy ? <p className="note">{busy}</p> : <button className="chip" onClick={() => void fillFromFolder()}>{fill(t('hist.fill'), { n: missing.length })}</button>
      )}
    </Glass>
  )
}

