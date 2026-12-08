import { useEffect, useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { measureHover } from '../core/hover'
import { failsafePlan, landingThrottle, readSafety, type ModeName, type SafetyInfo } from '../core/safety'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { Hover } from './Hover'
import { Landing } from './Landing'

const TABS = ['hover', 'safety', 'landing', 'cruise'] as const
type Tab = (typeof TABS)[number]

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Betaflight 2025.12 or newer has altitude hold (versions are years since 2025; 4.x is older). */
export const fwHasAltHold = (fw: string) => {
  const m = /^(\d+)\.(\d+)/.exec(fw)
  return !!m && (Number(m[1]) > 2025 || (Number(m[1]) === 2025 && Number(m[2]) >= 12))
}

/** Same quad? The log has no UID: board name in the header is the check available. */
const logIsFrom = (log: FlightLog, board: string) => {
  const b = String(log.sysConfig['Board information'] ?? log.sysConfig.boardInformation ?? '')
  return !b || b.toUpperCase().includes(board.toUpperCase())
}

function useSafety(): { safety: SafetyInfo | null; error: string } {
  const { client, info } = useDrone()
  const [safety, setSafety] = useState<SafetyInfo | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setSafety(null); setError('')
    if (!client || !info) return
    let live = true
    readSafety(client).then((s) => { if (live) setSafety(s) }, (e) => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [client, info])
  return { safety, error }
}

function Switches({ safety, modes }: { safety: SafetyInfo; modes: ModeName[] }) {
  const { t } = useI18n()
  return (
    <table className="diff hover-table">
      <tbody>
        {modes.map((m) => {
          const r = safety.modes.filter((x) => x.mode === m)
          return (
            <tr key={m}>
              <td>{m}</td>
              <td>{r.length ? r.map((x) => `AUX${x.aux} ${x.fromUs}–${x.toUs}`).join(', ') : '—'}</td>
              <td>{r.length ? '' : t('ap.noSwitch')}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function Safety({ log }: { log: FlightLog | null }) {
  const { t } = useI18n()
  const { info } = useDrone()
  const { safety, error } = useSafety()
  const k = (s: string) => t(s as Key)
  // Hover throttle: measured from this quad's log, else the hover setting recorded in it.
  const ownLog = log && info && logIsFrom(log, info.boardName) ? log : null
  const measured = useMemo(() => (ownLog ? measureHover(ownLog) : null), [ownLog])
  const c = ownLog?.sysConfig
  const hover = measured?.verdict === 'ok' ? { us: measured.throttle, from: 'measured' } : num(c?.ap_hover_throttle) ? { us: num(c?.ap_hover_throttle)!, from: 'setting' } : null
  const landing = hover && c ? landingThrottle(hover.us, { thrMid: num(c.thr_mid ?? c.thrMid), thrHover: num(c.thr_hover), thrExpo: num(c.thr_expo ?? c.thrExpo) }) : null

  if (!info) return <div className="grid"><Glass className="card"><p>{t('ap.connect')}</p></Glass>{bench(t)}</div>
  if (error) return <div className="grid"><Glass className="card"><p className="error">{error}</p></Glass></div>
  if (!safety) return <div className="grid"><Glass className="card"><p className="note">{t('ap.reading')}</p></Glass></div>
  const fs = safety.failsafe
  const plan = fs ? failsafePlan(fs, landing) : null

  return (
    <div className="grid">
      <Glass className="card summary-next">
        <h3>{fill(t('ap.fsTitle'), { board: info.boardName })}</h3>
        {!fs ? <p className="note">{t('ap.noFs')}</p> : (
          <>
            <div className="advice">
              <i style={{ background: fs.procedure === 'DROP' ? '#ff9f1c' : '#3ef2c8' }} />
              <div><b>{fill(t('ap.fsNow'), { p: fs.procedure })}</b><p>{k(`ap.proc.${fs.procedure}`)}</p></div>
            </div>
            <table className="diff hover-table">
              <tbody>
                <tr><td>failsafe_procedure</td><td>{fs.procedure}</td><td>{t('ap.s.proc')}</td></tr>
                <tr><td>failsafe_delay</td><td>{(fs.delay / 10).toFixed(1)} {t('ap.sec')}</td><td>{t('ap.s.delay')}</td></tr>
                <tr><td>failsafe_throttle</td><td>{fs.throttle}</td><td>{t('ap.s.throttle')}</td></tr>
                <tr><td>failsafe_landing_time</td><td>{fs.landingTime} {t('ap.sec')}</td><td>{t('ap.s.landing')}</td></tr>
              </tbody>
            </table>
            {safety.sensors && (
              <p className="note small">{fill(t('ap.sensors'), {
                baro: safety.sensors.baro ? t('ap.yes') : t('ap.no'), gps: safety.sensors.gps ? t('ap.yes') : t('ap.no'),
              })}</p>
            )}
            {safety.sensors?.gps && fs.procedure !== 'GPS-RESCUE' && <div className="warn-line">{t('ap.gpsHint')}</div>}
            {plan && plan.procedure === 'AUTO-LAND' && (
              <>
                {hover && landing !== null
                  ? <p>{fill(t(hover.from === 'measured' ? 'ap.landMeasured' : 'ap.landSetting'), { hover: hover.us, land: landing })}</p>
                  : <div className="warn-line">{t(ownLog ? 'ap.landUnknown' : 'ap.landNoLog')}</div>}
                {plan.cli.length > 0 ? (
                  <>
                    <pre className="cli">{plan.cli.filter((l) => l !== 'save').join('\n')}</pre>
                    <ApplyPanel cli={plan.cli} uid={info.uid} current={plan.from} currentTitle={t('style.now')} label={t('pw.apply')} />
                  </>
                ) : <div className="ok-line">{t('ap.fsOk')}</div>}
              </>
            )}
          </>
        )}
      </Glass>

      <Glass className="card">
        <h3>{t('ap.switches')}</h3>
        <Switches safety={safety} modes={['ARM', 'ANGLE', 'ALTHOLD', 'POS HOLD', 'GPS RESCUE', 'FAILSAFE']} />
        {!fwHasAltHold(info.firmware) && <p className="note small">{fill(t('ap.oldFw'), { fw: info.firmware })}</p>}
      </Glass>
      {bench(t)}
    </div>
  )
}

const bench = (t: (k: Key) => string) => (
  <Glass className="card">
    <h3>{t('ap.bench.t')}</h3>
    {(['1', '2', '3', '4', '5'] as const).map((k) => <p key={k}>{t(`ap.bench.${k}` as Key)}</p>)}
    <div className="warn-line">{t('ap.bench.warn')}</div>
  </Glass>
)

/** Landing tab: the log analysis works without the drone; Air Mode switch and small_angle need it. */
function LandingTab({ log, onOpen }: { log: FlightLog | null; onOpen: (page: 'filters') => void }) {
  const { info } = useDrone()
  const { safety } = useSafety()
  const own = log && (!info || logIsFrom(log, info.boardName)) ? log : null
  return <Landing log={own} safety={safety} connected={!!info} onOpen={onOpen} />
}

function Cruise() {
  const { t } = useI18n()
  const { info } = useDrone()
  const { safety } = useSafety()
  return (
    <div className="grid">
      <Glass className="card">
        <h3>{t('ap.cr.t')}</h3>
        <p>{t('ap.cr.what')}</p>
        {info && safety && <Switches safety={safety} modes={['ANGLE', 'ALTHOLD']} />}
        {info && !fwHasAltHold(info.firmware) && <div className="warn-line">{fill(t('ap.oldFw'), { fw: info.firmware })}</div>}
      </Glass>
      <Glass className="card">
        <h3>{t('ap.cr.radio')}</h3>
        {(['1', '2', '3', '4', '5', '6'] as const).map((k) => <p key={k}>{t(`ap.cr.${k}` as Key)}</p>)}
      </Glass>
      <Glass className="card">
        <h3>{t('ap.cr.fly')}</h3>
        {(['f1', 'f2', 'f3', 'f4'] as const).map((k) => <p key={k}>{t(`ap.cr.${k}` as Key)}</p>)}
        <div className="warn-line">{t('ap.cr.warn')}</div>
      </Glass>
    </div>
  )
}

export function Autopilot({ log, onOpen }: { log: FlightLog | null; onOpen: (page: 'filters') => void }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('hover')
  return (
    <div className="view">
      <div className="head"><h1>{t('nav.autopilot')}</h1><span className="sub">{t(`ap.tab.${tab}.sub` as Key)}</span></div>
      <div className="chips ap-tabs">
        {TABS.map((x) => <button key={x} className={`chip ${tab === x ? 'on' : ''}`} onClick={() => setTab(x)}>{t(`ap.tab.${x}` as Key)}</button>)}
      </div>
      {tab === 'hover' && <Hover log={log} onOpen={onOpen} />}
      {tab === 'safety' && <Safety log={log} />}
      {tab === 'landing' && <LandingTab log={log} onOpen={onOpen} />}
      {tab === 'cruise' && <Cruise />}
    </div>
  )
}
