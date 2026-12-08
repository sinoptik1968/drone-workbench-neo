import { useEffect, useState } from 'react'
import { ApplyPanel } from '../components/ApplyPanel'
import { SliderPanel } from '../components/SliderPanel'
import { Glass } from '../components/Glass'
import { NAMES } from '../core/dataFolder'
import { downloadText, useDrone } from '../drone'
import { afterFolderChange, folder, LOCAL_KEPT, useBackups, type Backup } from '../history'
import { fill, useI18n, type Key, locale } from '../i18n'

const STATUS_COLOR: Record<string, string> = { saved: '#3ef2c8', manual: '#5aa9ff', failed: '#ffd27a', pending: '#ff5a5a', old: '#8aa0b4' }

type Overview = Awaited<ReturnType<NonNullable<typeof folder>['overview']>>

function useOverview(): { root: string; drones: Overview } {
  const [state, setState] = useState<{ root: string; drones: Overview }>({ root: '', drones: [] })
  useEffect(() => {
    if (!folder) return
    let live = true
    const files = (window as unknown as { dwFiles: { root(): Promise<string> } }).dwFiles
    const update = () => { void Promise.all([files.root(), folder!.overview()]).then(([root, drones]) => { if (live) setState({ root, drones }) }) }
    update()
    window.addEventListener('dw-backups', update)
    return () => { live = false; window.removeEventListener('dw-backups', update) }
  }, [])
  return state
}

/** «Мої дрони»: one row per drone folder with its ★ reference and the «keep only the reference» clean-up. */
function DronesCard() {
  const { t, lang } = useI18n()
  const { root, drones } = useOverview()
  const [cleaning, setCleaning] = useState<string | null>(null)
  const date = (iso: string) => new Date(iso).toLocaleString(locale(lang), { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <Glass className="card" hint={fill(t('data.layout'), { copies: NAMES.copies, logs: NAMES.logs, ref: NAMES.reference })}>
      <h3>{t('data.title')}</h3>
      <p className="note">{fill(t('data.where'), { path: root || '~/Drone Workbench' })}</p>
      <div className="actions"><button className="chip" onClick={() => void folder!.open()}>{t('data.openRoot')}</button></div>
      {!drones.length && <p className="note">{t('data.none')}</p>}
      {drones.map((d) => (
        <div key={d.meta.uid} className="hist">
          <div className="hist-head">
            <i style={{ background: d.reference ? '#ffd27a' : '#8aa0b4', boxShadow: d.reference ? '0 0 10px #ffd27a' : 'none' }} />
            <b>{d.meta.name}</b>
            <span>{fill(t('data.counts'), { copies: d.copies, logs: d.logs })}</span>
          </div>
          <p className="note small">{d.reference ? fill(t('data.ref'), { date: date(d.reference.date), note: d.reference.note || '—' }) : t('data.noRef')}</p>
          <div className="actions">
            <button className="chip" onClick={() => void folder!.open(d.meta.uid)}>{t('data.openDrone')}</button>
            {(d.copies > 0 || d.logs > 0) && cleaning !== d.meta.uid && <button className="chip danger" onClick={() => setCleaning(d.meta.uid)}>{t('data.cleanup')}</button>}
          </div>
          {cleaning === d.meta.uid && (
            <div className="confirm">
              <b>{t('data.cleanupConfirm')}</b>
              <p>{fill(t('data.cleanupWhat'), { copies: d.copies, logs: d.logs })} {d.reference ? t('data.cleanupKeeps') : t('data.cleanupNoRef')}</p>
              <div className="actions">
                <button className="btn danger" onClick={() => { setCleaning(null); void afterFolderChange(folder!.cleanup(d.meta.uid)) }}>{t('data.cleanupYes')}</button>
                <button className="chip" onClick={() => setCleaning(null)}>{t('drone.cancel')}</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </Glass>
  )
}

/** Marks a settings copy as the drone's ★ reference, with a note on what it is. */
function MakeReference({ b, onDone }: { b: Backup; onDone: () => void }) {
  const { t } = useI18n()
  const [note, setNote] = useState('')
  return (
    <div className="confirm">
      <b>{t('data.makeRefTitle')}</b>
      <p>{t('data.makeRefText')}</p>
      <textarea className="note-input" rows={2} value={note} placeholder={t('data.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
      <div className="actions">
        <button className="btn" onClick={() => { void afterFolderChange(folder!.setReference(b, note.trim())).then(onDone) }}>{t('data.makeRefYes')}</button>
        <button className="chip" onClick={onDone}>{t('drone.cancel')}</button>
      </div>
    </div>
  )
}

/**
 * Puts back every value the write changed, exactly as read before it, including gains and filters that
 * `simplified_tuning apply` recomputed. No apply: re-running the sliders would not reproduce hand-set numbers.
 */
function undoScript(b: Backup): string[] {
  if (!b.changes?.length || !b.before || !b.after) return []
  const names = Object.keys(b.after).filter((n) => b.before![n] !== undefined)
  return names.length ? [...names.map((n) => `set ${n} = ${b.before![n]}`), 'save'] : []
}

/**
 * Per drone, only the newest write that is still in effect can be undone (older values may have been
 * overwritten since). Undos are walked like a stack: once an entry is undone, the one before it is next.
 */
function undoableIds(all: Backup[]): Set<string> {
  const out = new Set<string>()
  const done = new Set<string>()
  const undone = new Set<string>()
  for (const b of all) {
    if (b.status !== 'saved' || !b.id || done.has(b.uid)) continue
    if (b.undoOf) { undone.add(b.undoOf); continue }
    if (undone.has(b.id) || !b.changes?.length) continue
    out.add(b.id); done.add(b.uid)
  }
  return out
}

const fileName = (b: Backup) => `${b.board || 'fc'}-${b.date.slice(0, 16).replace(/[:T]/g, '-')}.txt`

export function Write() {
  const { t, lang } = useI18n()
  const drone = useDrone()
  const all = useBackups()
  const [onlyThis, setOnlyThis] = useState(true)
  // The script is fixed on click: once the undo is saved the entry is no longer undoable, but its result stays on screen.
  const [undoing, setUndoing] = useState<{ key: string; cli: string[] } | null>(null)
  const [snap, setSnap] = useState<'idle' | 'running' | 'done' | 'reconnect' | 'failed'>('idle')
  const [snapError, setSnapError] = useState('')
  const [makingRef, setMakingRef] = useState<string | null>(null)
  const { drones } = useOverview()
  const refIds = new Set(drones.map((d) => d.reference?.sourceId).filter(Boolean))

  const info = drone.info
  const list = info && onlyThis ? all.filter((b) => b.uid === info.uid) : all
  const undoable = undoableIds(all)

  const takeSnapshot = async () => {
    setSnap('running'); setSnapError('')
    try {
      const r = await drone.snapshot()
      setSnap(r.reconnected ? 'done' : 'reconnect')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setSnapError(msg === 'armed' ? t('drone.armed') : msg === 'CLI timeout' ? t('apply.timeout') : msg)
      setSnap('failed')
    }
  }

  const date = (iso: string) => new Date(iso).toLocaleString(locale(lang), { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.write')}</h1><span className="sub">{t('write.subtitle')}</span></div>
      <div className="grid">
        <Glass className="card" hint={t('write.restoreFull')}>
          <h3>{t('write.snapTitle')}</h3>
          <p className="note">{t('write.snapText')}</p>
          {!info && <p className="note">{t('apply.connectFirst')}</p>}
          <div className="actions">
            <button className="btn" disabled={!info || snap === 'running' || drone.rebooting} onClick={takeSnapshot}>
              {snap === 'running' ? t('write.snapRunning') : t('write.snapButton')}
            </button>
          </div>
          {snap === 'done' && <div className="ok-line">{t('write.snapDone')}</div>}
          {snap === 'reconnect' && <div className="ok-line">{t('write.snapReconnect')}</div>}
          {snap === 'failed' && <p className="error">{snapError}</p>}
        </Glass>

        {info?.sliders && <SliderPanel />}

        {folder && <DronesCard />}

        <Glass className="card" hint={folder ? t('data.historyNote') : fill(t('write.kept'), { n: LOCAL_KEPT })}>
          <h3>{t('write.historyTitle')}
            {info && (
              <div className="chips">
                <button className={`chip ${onlyThis ? 'on' : ''}`} onClick={() => setOnlyThis(true)}>{t('write.thisDrone')}</button>
                <button className={`chip ${onlyThis ? '' : 'on'}`} onClick={() => setOnlyThis(false)}>{t('write.allDrones')}</button>
              </div>
            )}
          </h3>
          {!list.length && <p className="note">{t('write.empty')}</p>}
          {list.map((b, i) => {
            const status = b.status ?? 'old'
            const undo = b.id && undoable.has(b.id) ? undoScript(b) : []
            const key = b.id ?? `${b.date}-${i}`
            return (
              <div key={key} className="hist">
                <div className="hist-head">
                  <i style={{ background: STATUS_COLOR[status], boxShadow: `0 0 10px ${STATUS_COLOR[status]}` }} />
                  <b>{date(b.date)}</b>
                  <span>{b.board}{b.firmware ? ` · BF ${b.firmware}` : ''}</span>
                  <span className="tag" style={{ color: STATUS_COLOR[status] }}>{b.id && refIds.has(b.id) ? '★ ' : ''}{t(`write.status.${status}` as Key)}{b.undoOf ? ` · ${t('write.wasUndo')}` : ''}</span>
                </div>
                {!!b.changes?.length && (
                  <table className="diff">
                    <thead><tr><th>{t('apply.param')}</th><th>{t('apply.was')}</th><th>{t(status === 'saved' ? 'apply.now' : 'apply.new')}</th></tr></thead>
                    <tbody>
                      {(status === 'saved' && b.after ? Object.keys(b.after) : b.changes.map((c) => c.name)).map((n) => (
                        <tr key={n}><td>{n}</td><td>{b.before?.[n] ?? '—'}</td><td>{b.after?.[n] ?? b.changes!.find((c) => c.name === n)?.value ?? '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {status === 'pending' && <div className="warn-line">{t('write.pendingHint')}</div>}
                <div className="actions">
                  {b.text && <button className="chip" onClick={() => downloadText(fileName(b), b.text)}>{t('write.download')}</button>}
                  {folder && b.file && b.text && b.status !== 'failed' && makingRef !== key && <button className="chip" onClick={() => setMakingRef(key)}>{t('data.makeRef')}</button>}
                  {undo.length > 0 && undoing?.key !== key && <button className="chip" onClick={() => setUndoing({ key, cli: undo })}>{t('write.undo')}</button>}
                  {undoing?.key === key && <button className="chip" onClick={() => setUndoing(null)}>{t('sl.close')}</button>}
                </div>
                {makingRef === key && <MakeReference b={b} onDone={() => setMakingRef(null)} />}
                {undoing?.key === key && (
                  <ApplyPanel cli={undoing.cli} uid={b.uid} current={b.after} currentTitle={t('write.nowOnDrone')} undoOf={b.id} label={t('write.undoGo')} />
                )}
              </div>
            )
          })}
        </Glass>
      </div>
    </div>
  )
}
