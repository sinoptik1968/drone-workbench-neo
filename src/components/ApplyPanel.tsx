import { useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { parseSetLines, usesSimplifiedApply, type ApplyResult, type ApplyStep, type Value } from '../core/cli'
import { downloadText, useDrone } from '../drone'
import { boardFromLog, logMatchesFc, uidFromLog } from '../core/cardImport'
import { fill, useI18n } from '../i18n'
import { useBackups } from '../history'
import { undoLines, writtenStatus, type WrittenStatus } from '../core/written'
import { logValue } from '../core/logValue'

const STEPS: ApplyStep[] = ['cli', 'backup', 'read', 'write', 'verify', 'save']

/**
 * Advice from a log already written (change log of that drone) or already on the connected drone (MSP):
 * the page shows a tick instead of the button. Null for anything not from a log.
 */
export function useWritten(cli: string[], log: FlightLog | null | undefined, current?: Record<string, Value>): WrittenStatus {
  return useWrittenMany([{ cli, current }], log)[0]
}

/** The same for several pieces of advice from one log (one read of the change log). */
export function useWrittenMany(items: { cli: string[]; current?: Record<string, Value> }[], log: FlightLog | null | undefined): WrittenStatus[] {
  const info = useDrone().info
  const match = info && log ? logMatchesFc(log.sysConfig, info) : null
  const sameDrone = match === 'same-chip' || match === 'no-chip-same-board'
  const logUid = log ? uidFromLog(log.sysConfig.DeviceUID) : null
  // This drone's change log: by the log's chip number, else the drone on the cable when it is the log's.
  const history = useBackups(log ? logUid ?? (sameDrone ? info!.uid : '-') : '-')
  return items.map(({ cli, current }) => {
    if (!log) return null
    let changes: ReturnType<typeof parseSetLines>
    try { changes = parseSetLines(cli) } catch { return null }
    return writtenStatus(changes, (n) => current?.[n] ?? logValue(log, n), history, sameDrone ? info : null)
  })
}

interface Props {
  cli: string[]
  /** Advice from a log: the drone must match the log's board and firmware. */
  log?: FlightLog
  /** Undo from the change log: the drone must have this UID. */
  uid?: string
  /** Values shown in the "from" column instead of the log's. */
  current?: Record<string, Value>
  currentTitle?: string
  /** Undo of this change-log entry: values are restored exactly, without the 25% step limit. */
  undoOf?: string
  /** Puts back values from the change log (no 25 % step limit), without marking an entry undone. */
  restore?: boolean
  label?: string
}

export function ApplyPanel({ cli, log, uid, current, currentTitle, undoOf, restore, label }: Props) {
  const { t } = useI18n()
  const drone = useDrone()
  const [stage, setStage] = useState<'idle' | 'confirm' | 'running' | 'done' | 'failed'>('idle')
  const [propsOff, setPropsOff] = useState(false)
  const [onBench, setOnBench] = useState(false)
  const [step, setStep] = useState<ApplyStep | null>(null)
  const [result, setResult] = useState<(ApplyResult & { reconnected: boolean }) | null>(null)
  const [error, setError] = useState('')
  const [again, setAgain] = useState(false)
  const done = useWritten(cli, log && !uid && !undoOf && !restore ? log : null, current)

  let changes: ReturnType<typeof parseSetLines> = []
  let parseError = ''
  try { changes = parseSetLines(cli, { restore: !!undoOf || restore }) } catch (e) { parseError = e instanceof Error ? e.message : String(e) }
  if (!changes.length) return null

  const info = drone.info
  const simplifiedApply = usesSimplifiedApply(cli)
  // The log's own chip number (Betaflight 2025.12+ writes it): advice goes only into the FC it was recorded on.
  const match = info && log ? logMatchesFc(log.sysConfig, info) : null
  const logUid = log ? uidFromLog(log.sysConfig.DeviceUID) : null
  const sameDrone = !info ? false : uid ? info.uid === uid : log ? match === 'same-chip' || match === 'no-chip-same-board' : false
  const name = (board: string, chip: string) => `${board} ${chip.slice(-6)}`
  const logDrone = log ? name(boardFromLog(log.sysConfig['Board information'] ?? log.sysConfig.boardInformation) || '?', logUid ?? '') : ''
  const fromValue = (name: string) => current?.[name] ?? (log ? logValue(log, name) : '—')

  const run = async () => {
    // The drone may have been swapped on the cable while the confirmation was open: check again right before writing.
    if (!sameDrone) { setError(t('apply.droneChanged')); setStage('failed'); return }
    setStage('running'); setError(''); setStep(null)
    try {
      const r = await drone.apply(changes, setStep, { simplifiedApply, undoOf, restore: !!undoOf || restore })
      setResult(r); setStage('done')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // Every timeout comes before `save`: the app left with `exit`, the FC rebooted, nothing was written.
      setError(msg === 'armed' ? t('drone.armed') : msg === 'CLI timeout' ? t('apply.timeout') : msg)
      setStage('failed')
    }
  }

  const backupName = () => `${info?.boardName ?? 'fc'}-backup-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`

  return (
    <div className="apply">
      {stage === 'idle' && done && !again && (
        <div className="written">
          <span className="ok-line">✓ {done.by === 'fc' ? t('apply.onDrone')
            : fill(t('apply.written'), { date: new Date(done.date).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), what: Object.keys(done.after).map((n) => `${n}: ${done.before[n]} → ${done.after[n]}`).join(', ') })}</span>
          <p className="note small">{t('apply.writtenNext')}</p>
          <button className="chip" onClick={() => setAgain(true)}>{t('apply.writeAgain')}</button>
        </div>
      )}
      {stage === 'idle' && (!done || again) && (
        <>
          {!info && <p className="note">{t('apply.connectFirst')}</p>}
          {info && !sameDrone && (
            match === 'other-chip'
              ? <div className="warn-line">{fill(t('apply.wrongChip'), { now: name(info.boardName, info.uid), log: logDrone })}</div>
              : match === 'same-chip-other-firmware' ? <div className="warn-line">{fill(t('apply.sameChipOtherFw'), { log: String(log?.sysConfig.firmwareVersion ?? '—'), now: info.firmware })}</div>
              : <div className="warn-line">{t(uid ? 'apply.otherUid' : 'apply.otherDrone')}</div>
          )}
          {info && sameDrone && log && !uid && (logUid
            ? <p className="ok-line">{fill(t('apply.chipOk'), { drone: name(info.boardName, info.uid) })}</p>
            : <p className="note small">{t('apply.noChipInLog')}</p>)}
          {parseError && <p className="error">{parseError}</p>}
          <button className="btn" disabled={!info || !sameDrone || !!parseError} onClick={() => { setPropsOff(false); setOnBench(false); setStage('confirm') }}>
            {label ?? t('apply.button')}
          </button>
        </>
      )}

      {stage === 'confirm' && (
        <div className="confirm">
          <b>{t('apply.confirmTitle')}</b>
          <table className="diff">
            <thead><tr><th>{t('apply.param')}</th><th>{currentTitle ?? t('apply.inLog')}</th><th>{t('apply.new')}</th></tr></thead>
            <tbody>{changes.map((c) => <tr key={c.name}><td>{c.name}</td><td>{fromValue(c.name)}</td><td>{c.value}</td></tr>)}</tbody>
          </table>
          {simplifiedApply && <p className="note small">{t('apply.sliderNote')}</p>}
          <p>{t('apply.howItWorks')}</p>
          <label><input type="checkbox" checked={propsOff} onChange={(e) => setPropsOff(e.target.checked)} />{t('apply.propsOff')}</label>
          <label><input type="checkbox" checked={onBench} onChange={(e) => setOnBench(e.target.checked)} />{t('apply.onBench')}</label>
          <div className="actions">
            <button className="btn danger" disabled={!propsOff || !onBench} onClick={run}>{t('apply.go')}</button>
            <button className="chip" onClick={() => setStage('idle')}>{t('drone.cancel')}</button>
          </div>
        </div>
      )}

      {stage === 'running' && (
        <ul className="steps">
          {STEPS.map((s) => {
            const i = STEPS.indexOf(s), cur = step ? STEPS.indexOf(step) : -1
            return <li key={s} className={i < cur ? 'done' : i === cur ? 'now' : ''}>{i < cur ? '✓' : i === cur ? '▸' : '·'} {t(`apply.step.${s}`)}</li>
          })}
          {step === 'save' && <li className="now">▸ {t('drone.rebooting')}</li>}
        </ul>
      )}

      {stage === 'done' && result && (
        <>
          <div className="ok-line">{result.reconnected ? t('apply.doneReconnected') : t('apply.doneReconnect')}</div>
          <table className="diff">
            <thead><tr><th>{t('apply.param')}</th><th>{t('apply.was')}</th><th>{t('apply.now')}</th></tr></thead>
            <tbody>{Object.keys(result.after).map((n) => <tr key={n}><td>{n}</td><td>{result.before[n]}</td><td>{result.after[n]}</td></tr>)}</tbody>
          </table>
          <div className="actions">
            <button className="chip" onClick={() => downloadText(backupName(), result.backup)}>{t('apply.backupDownload')}</button>
          </div>
          <p className="note">{t('apply.nextFlight')}</p>
        </>
      )}

      {stage === 'failed' && (
        <>
          <p className="error">{t('apply.failed')} {error}</p>
          <div className="actions"><button className="chip" onClick={() => setStage('idle')}>OK</button></div>
        </>
      )}
    </div>
  )
}

/** «Отменить» at advice already written: puts back the values the change log had before that write. */
export function UndoWritten({ written, log }: { written: WrittenStatus; log: FlightLog }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  if (!written || written.by !== 'log') return null
  const cli = undoLines(written)
  if (!cli.length) return null
  return (
    <>
      <button className="chip" onClick={() => setOpen(!open)}>{open ? t('sl.close') : t('undo.button')}</button>
      {open && (
        <div className="undo-box">
          <p className="note small">{t('undo.hint')}</p>
          <ApplyPanel cli={cli} log={log} restore current={written.after} currentTitle={t('write.nowOnDrone')} label={t('undo.go')} />
        </div>
      )}
    </>
  )
}
