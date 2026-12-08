import { useEffect, useMemo, useState } from 'react'
import { readHeader } from '../core/blackbox'
import { logDate, type GarageDrone } from '../core/dataFolder'
import { compareSettings, comparePassports, type Group, type Row } from '../core/garage'
import { GROUPS as PASSPORT_GROUPS, type Passport } from '../core/passport'
import { useDrone } from '../drone'
import { folder, forgetDrone } from '../history'
import { fill, locale, useI18n, type Key } from '../i18n'
import { Glass } from './Glass'
import { PassportCard } from './PassportCard'

/** Settings of a drone from its newest log; null while reading, 'none' without a readable log. */
type Header = { cfg: Record<string, unknown>; log: string } | 'none'

/** 2026.6.2 → 2026.6: patch releases keep the same settings. */
const release = (fw: string) => /^\d+\.\d+/.exec(fw)?.[0] ?? fw

const GROUPS: Group[] = ['build', 'firmware', 'pid', 'rates', 'filters', 'motors', 'other']

function buildLine(p: Passport | undefined, t: (k: Key) => string): string {
  if (!p) return ''
  return [
    p.frameInch ? `${p.frameInch}"` : '',
    p.propInch ? `${t('pass.g.props')} ${p.propInch}${p.propPitch ? `×${p.propPitch}` : ''}${p.propBlades ? `×${p.propBlades}` : ''}` : '',
    [p.motorSize, p.motorKv ? `${p.motorKv} KV` : '', p.motorBrand].filter(Boolean).join(' '),
    [p.cells ? `${p.cells}S` : '', p.batteryMah ? `${p.batteryMah} ${t('pass.mah')}` : ''].filter(Boolean).join(' '),
  ].filter(Boolean).join(' · ')
}

/**
 * «My drones»: every drone kept in the data folder, readable without connecting it — passport, firmware,
 * logs to open, and two drones' settings side by side. Reads only; nothing here writes to a drone.
 */
export function Garage({ onOpen }: { onOpen: (log: { name: string; bytes: Uint8Array }) => void }) {
  const { t, lang } = useI18n()
  const k = (s: string) => t(s as Key)
  const info = useDrone().info
  const [drones, setDrones] = useState<GarageDrone[] | null>(null)
  const [headers, setHeaders] = useState<Record<string, Header>>({})
  const [picked, setPicked] = useState<string[]>([])
  const [passportOf, setPassportOf] = useState<string | null>(null)
  const [logsOf, setLogsOf] = useState<string | null>(null)
  const [showSame, setShowSame] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)

  useEffect(() => {
    if (!folder) return
    let live = true
    // Most recently flown first; drones without logs last.
    const newest = (d: GarageDrone) => (d.logs[0] ? logDate(d.logs[0])?.getTime() ?? 0 : -1)
    const update = () => { void folder!.garage().then((d) => { if (live) setDrones([...d].sort((a, b) => newest(b) - newest(a))) }, (e) => setError(String(e))) }
    update()
    window.addEventListener('dw-backups', update)
    window.addEventListener('dw-settings', update)
    return () => { live = false; window.removeEventListener('dw-backups', update); window.removeEventListener('dw-settings', update) }
  }, [])

  // Settings from each drone's newest log header, read once per log.
  useEffect(() => {
    if (!drones) return
    let live = true
    void (async () => {
      for (const d of drones) {
        const name = d.logs[0]
        const have = headers[d.dir]
        if (have && (have === 'none' ? !name : have.log === name)) continue
        let h: Header = 'none'
        if (name) {
          try {
            const bytes = await folder!.readLog(d.dir, name)
            const cfg = bytes ? readHeader(bytes) : null
            if (cfg) h = { cfg, log: name }
          } catch { /* unreadable log: shown without settings */ }
        }
        if (!live) return
        setHeaders((x) => ({ ...x, [d.dir]: h }))
      }
    })()
    return () => { live = false }
  }, [drones]) // eslint-disable-line react-hooks/exhaustive-deps

  const when = (d: Date | string | null) => {
    if (!d) return ''
    const date = typeof d === 'string' ? new Date(d) : d
    return date.toLocaleString(locale(lang), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  const open = async (d: GarageDrone, name: string) => {
    setError('')
    try {
      const bytes = await folder!.readLog(d.dir, name)
      if (bytes) onOpen({ name, bytes }); else setError(fill(t('garage.noFile'), { name }))
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  /** Only after «Yes»: the folder goes to the Trash, the drone counts as a friend's from now on. */
  const remove = async (d: GarageDrone) => {
    setError('')
    try {
      await forgetDrone(d.meta.uid)
      setRemoving(null); setPicked((p) => p.filter((x) => x !== d.dir))
      if (passportOf === d.dir) setPassportOf(null)
      setDrones((list) => list?.filter((x) => x.dir !== d.dir) ?? null)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const toggle = (dir: string) => setPicked((p) => (p.includes(dir) ? p.filter((x) => x !== dir) : [...p, dir].slice(-2)))

  const pair = picked.length === 2 && drones ? picked.map((dir) => drones.find((d) => d.dir === dir)).filter(Boolean) as GarageDrone[] : null
  const rows = useMemo<Row[]>(() => {
    if (!pair) return []
    const [a, b] = pair
    const ha = headers[a.dir], hb = headers[b.dir]
    const cfg = (h: Header | undefined) => (h && h !== 'none' ? h.cfg : null)
    return [...comparePassports(a.meta.passport ?? {}, b.meta.passport ?? {}), ...compareSettings(cfg(ha), cfg(hb))]
  }, [pair?.[0]?.dir, pair?.[1]?.dir, headers, drones]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!folder) return null
  const rowName = (r: Row) => {
    if (r.group === 'build') {
      const g = PASSPORT_GROUPS.find((x) => x.fields.some((f) => f.key === r.name))
      return g ? `${k(`pass.g.${g.id}`)} · ${k(`pass.f.${r.name}`)}` : k(`pass.f.${r.name}`)
    }
    if (r.name === 'board') return t('garage.board')
    if (r.name === 'firmwareVersion') return t('garage.fw')
    if (r.name === 'pid_loop') return 'PID loop'
    return r.name
  }
  const valueText = (r: Row, v: string) => (r.name === 'chemistry' && v !== '—' ? k(`bat.chem.${v}`) : v)
  const editing = drones?.find((d) => d.dir === passportOf)

  return (
    <>
      <Glass className="card garage" hint={t('garage.sub')}>
        <h3>{t('garage.title')}{drones && <span className="note small">{fill(t('garage.count'), { n: drones.length })}</span>}</h3>
        {!drones && <p className="note">{t('garage.reading')}</p>}
        {drones && !drones.length && <p className="note">{t('garage.empty')}</p>}
        <div className="garage-grid">
          {drones?.map((d) => {
            const h = headers[d.dir]
            const fw = h && h !== 'none' ? String(h.cfg.firmwareVersion ?? '') : d.firmware ?? ''
            const last = d.logs[0] ? logDate(d.logs[0]) : null
            const writtenAfter = d.lastWrite && last && new Date(d.lastWrite).getTime() > last.getTime() + 60000
            const build = buildLine(d.meta.passport, t)
            const on = picked.includes(d.dir)
            return (
              <div key={d.dir} className={`garage-drone ${on ? 'on' : ''}`}>
                <div className="garage-head">
                  <b>{d.meta.name}</b>
                  {info?.uid === d.meta.uid && <span className="chip on">{t('garage.connected')}</span>}
                </div>
                <div className="kv small"><span>{t('garage.board')}</span><b>{d.meta.board}</b></div>
                <div className="kv small"><span>{t('garage.fw')}</span><b>{fw ? `Betaflight ${fw}` : h === undefined && d.logs.length ? '…' : '—'}</b></div>
                <div className="kv small"><span>{t('garage.build')}</span><b>{build || t('garage.noPassport')}</b></div>
                <div className="kv small"><span>{t('garage.logs')}</span><b>{d.logs.length ? fill(t('garage.logsN'), { n: d.logs.length, date: when(last) || d.logs[0] }) : t('garage.noLogs')}</b></div>
                {(d.copies > 0 || d.reference) && (
                  <div className="kv small"><span>{t('garage.copies')}</span><b>{d.copies}{d.reference ? ` · ${t('garage.ref')}` : ''}</b></div>
                )}
                {writtenAfter && <div className="warn-line small">{fill(t('garage.writtenAfter'), { date: when(d.lastWrite) })}</div>}
                <div className="chips garage-actions">
                  {d.logs.length > 0 && <button className="chip" onClick={() => void open(d, d.logs[0])}>{t('garage.openLast')}</button>}
                  {d.logs.length > 1 && <button className="chip" onClick={() => setLogsOf(logsOf === d.dir ? null : d.dir)}>{logsOf === d.dir ? t('garage.hideLogs') : fill(t('garage.allLogs'), { n: d.logs.length })}</button>}
                  <button className={`chip ${passportOf === d.dir ? 'on' : ''}`} onClick={() => setPassportOf(passportOf === d.dir ? null : d.dir)}>{t('garage.passport')}</button>
                  <button className="chip" onClick={() => void folder!.open(d.meta.uid)}>{t('garage.folder')}</button>
                  <button className={`chip ${on ? 'on' : ''}`} onClick={() => toggle(d.dir)}>{on ? '✓ ' : ''}{t('garage.compare')}</button>
                  <button className="chip danger" onClick={() => setRemoving(d.dir)}>{t('garage.remove')}</button>
                </div>
                {removing === d.dir && (
                  <div className="confirm">
                    <p>{fill(t('garage.removeAsk'), { dir: d.dir })}</p>
                    <div className="actions">
                      <button className="btn danger" onClick={() => void remove(d)}>{t('garage.removeYes')}</button>
                      <button className="chip" onClick={() => setRemoving(null)}>{t('pass.cancel')}</button>
                    </div>
                  </div>
                )}
                {logsOf === d.dir && (
                  <div className="garage-logs">
                    {d.logs.map((name) => (
                      <button key={name} className="chip" title={name} onClick={() => void open(d, name)}>{when(logDate(name)) || name}</button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {picked.length === 1 && <p className="note small">{t('garage.pickTwo')}</p>}
        {error && <p className="error">{error}</p>}
      </Glass>

      {editing && <PassportCard drone={{ uid: editing.meta.uid, board: editing.meta.board }} info={info?.uid === editing.meta.uid ? info : null} log={null} />}

      {pair && (() => {
        const [a, b] = pair
        const ha = headers[a.dir], hb = headers[b.dir]
        const diff = rows.filter((r) => !r.same)
        const shown = showSame ? rows : diff
        const src = (h: Header | undefined) => (h && h !== 'none' ? when(logDate(h.log)) || h.log : '')
        const fwA = ha && ha !== 'none' ? String(ha.cfg.firmwareVersion ?? '') : '', fwB = hb && hb !== 'none' ? String(hb.cfg.firmwareVersion ?? '') : ''
        return (
          <Glass className="card garage-compare" hint={rows.some((r) => r.group === 'pid' && !r.same) && t('garage.pidNote')}>
            <h3>{t('garage.cmp.title')}
              <button className={`chip ${showSame ? 'on' : ''}`} onClick={() => setShowSame(!showSame)}>{showSame ? '✓ ' : ''}{t('garage.cmp.showSame')}</button>
            </h3>
            {(ha === undefined || hb === undefined) && <p className="note">{t('garage.reading')}</p>}
            {([[a, ha], [b, hb]] as const).map(([d, h]) => (h === 'none' ? <div key={d.dir} className="warn-line">{fill(t('garage.cmp.noLog'), { name: d.meta.name })}</div> : null))}
            {src(ha) && src(hb) && <p className="note small">{fill(t('garage.cmp.source'), { a: a.meta.name, da: src(ha), b: b.meta.name, db: src(hb) })}</p>}
            {fwA && fwB && release(fwA) !== release(fwB) && <div className="warn-line">{t('garage.cmp.fwDiff')}</div>}
            <table className="diff garage-table">
              <thead><tr><th>{t('garage.cmp.setting')}</th><th>{a.meta.name}</th><th>{b.meta.name}</th></tr></thead>
              <tbody>
                {GROUPS.flatMap((g) => {
                  const list = shown.filter((r) => r.group === g)
                  if (!list.length) return []
                  return [
                    <tr key={g} className="garage-group"><td colSpan={3}>{k(`garage.g.${g}`)}</td></tr>,
                    ...list.map((r) => (
                      <tr key={`${g}.${r.name}`} className={r.same ? 'same' : 'differs'}>
                        <td>{rowName(r)}</td><td>{valueText(r, r.a)}</td><td>{valueText(r, r.b)}</td>
                      </tr>
                    )),
                  ]
                })}
              </tbody>
            </table>
            {!diff.length && rows.length > 0 && <div className="ok-line">{t('garage.cmp.noDiff')}</div>}
            {!showSame && diff.length > 0 && rows.length > diff.length && <p className="note small">{fill(t('garage.cmp.same'), { n: rows.length - diff.length })}</p>}
          </Glass>
        )
      })()}
    </>
  )
}
