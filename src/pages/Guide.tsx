// «Мастер»: the tuning walk-through. Left, the steps with ticks; right, one step at a time with one big action,
// a gauge where the step has a number to bring down, and the explanation behind «?».
import { useMemo, useState } from 'react'
import { rawGyroOffer, type FlightLog } from '../core/blackbox'
import { buildGuide, currentStep, unreliableAxes, type GuideStep, type StepId } from '../core/guide'
import { logMatchesFc } from '../core/cardImport'
import { findShake } from '../core/shake'
import { DEFAULT_TARGETS, STYLE_TARGETS, flyingFamily } from '../core/styles'
import { summarise, type SummaryItem } from '../core/summary'
import { ApplyPanel, UndoWritten, useWrittenMany } from '../components/ApplyPanel'
import { Basis } from '../components/Basis'
import { FlyPlan } from '../components/FlyPlan'
import { HeatLine, HeatWarn } from '../components/HeatNote'
import { PrepareRecording } from '../components/PrepareRecording'
import { TuningHistory } from '../components/TuningHistory'
import { AfterWrite } from '../components/AfterWrite'
import { Glass } from '../components/Glass'
import { MyDrones } from '../components/MyDrones'
import { folder } from '../history'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { useAdvanced, useLogBuild, useShakeAccepted, useStyle } from '../settings'
import { ShakeChoice } from './Pid'
import { itemText } from './Summary'

type Row = 'drone' | 'flight' | StepId | 'done'
const ROWS: Row[] = ['drone', 'flight', 'shake', 'filters', 'overshoot', 'fine', 'done']

function Meter({ m, t }: { m: NonNullable<GuideStep['meter']>; t: (k: Key) => string }) {
  const good = m.value <= m.good
  const pct = Math.min(100, (m.value / m.max) * 100)
  return (
    <div className="g-meter">
      <div className="g-meter-head"><span>{t(m.unit === '%' ? 'guide.meterOvershoot' : 'guide.meterShake')}</span><b className={good ? 'good' : ''}>{m.value} {m.unit}</b></div>
      <div className="g-meter-bar" role="meter" aria-valuenow={m.value} aria-valuemin={0} aria-valuemax={m.max}>
        <i className={good ? 'good' : ''} style={{ width: `${pct}%` }} />
        <span className="g-meter-mark" style={{ left: `${(m.good / m.max) * 100}%` }} />
      </div>
      <div className="g-meter-scale"><span>0</span><span style={{ left: `${(m.good / m.max) * 100}%` }}>{fill(t('guide.meterGood'), { v: m.good, unit: m.unit })}</span><span>{m.max}</span></div>
    </div>
  )
}

/** One piece of advice: the title big, the explanation behind «?». */
function Advice({ i, t, big }: { i: SummaryItem; t: (k: Key) => string; big?: boolean }) {
  const [open, setOpen] = useState(false)
  const { title, body } = itemText(i, t)
  return (
    <div className={big ? 'g-advice big' : 'g-advice'}>
      <div className="g-advice-head">
        {big ? <h2>{title}</h2> : <b>{title}</b>}
        <button className={`g-q ${open ? 'on' : ''}`} aria-expanded={open} aria-label={t('guide.why')} title={t('guide.why')} onClick={() => setOpen(!open)}>?</button>
      </div>
      {open && <p className="g-why">{body}</p>}
    </div>
  )
}

/** Old firmware without the noise before the filters: one setting, written with one «да», makes the next log complete. */
function RawGyroOffer({ log, t }: { log: FlightLog; t: (k: Key) => string }) {
  const offer = useMemo(() => rawGyroOffer(log), [log])
  if (!offer) return null
  return (
    <div className="g-block">
      <h4>{t('guide.raw.title')}</h4>
      <p className="g-text">{fill(t('guide.raw.text'), { fw: String(log.sysConfig.firmwareVersion ?? '') })}</p>
      <ApplyPanel cli={offer.cli} log={log} current={{ debug_mode: offer.from }} label={t('guide.raw.go')} />
    </div>
  )
}

export function Guide({ log, onOpen, onAnalyse }: { log: FlightLog | null; onOpen: (page: 'filters' | 'summary') => void; onAnalyse: (log: { name: string; bytes: Uint8Array }) => void }) {
  const { t } = useI18n()
  const [advanced] = useAdvanced()
  const info = useDrone().info
  const [style] = useStyle(info ? { uid: info.uid, board: info.boardName } : null)
  const targets = advanced && style ? STYLE_TARGETS[style] : DEFAULT_TARGETS
  const { build } = useLogBuild(log, info ? { uid: info.uid, board: info.boardName } : null)
  const [accepted, accept, resume] = useShakeAccepted(log)
  const sum = useMemo(() => (log ? summarise(log, flyingFamily(style), targets, build, accepted) : null), [log, style, targets, build?.propInch, accepted]) // eslint-disable-line react-hooks/exhaustive-deps
  const shakeDps = useMemo(() => {
    if (!log) return null
    const s = findShake(log).filter((x) => x !== null)
    return s.length ? Math.max(...s.map((x) => x!.dps)) : null
  }, [log])
  const steps = useMemo(() => (sum ? buildGuide(sum, targets, shakeDps) : []), [sum, targets, shakeDps])

  // What can be written from here, and what is already written (change log, or on the drone).
  const allowed = (i: SummaryItem) => i.cli.some((l) => l.startsWith('set ')) && (advanced || i.text.kind === 'filter' || i.text.kind === 'pid')
  const mains = steps.map((s) => s.todo[0]).filter((i): i is SummaryItem => !!i && allowed(i))
  const status = useWrittenMany(mains.map((i) => ({ cli: i.cli, current: i.from })), log)
  const writtenOf = (i: SummaryItem | undefined) => (i ? status[mains.indexOf(i)] ?? null : null)

  const device = info?.blackbox?.device
  const match = info && log ? logMatchesFc(log.sysConfig, info) : null
  const droneOk = match === 'same-chip' || match === 'no-chip-same-board'
  const [skipped, setSkipped] = useState<Set<Row>>(new Set())
  const rowDone = (r: Row): boolean => {
    if (r === 'drone') return droneOk
    if (r === 'flight') return !!log
    if (r === 'done') return false
    const s = steps.find((x) => x.id === r)
    if (!s) return false
    return s.state === 'ok' || skipped.has(r) || (s.state === 'todo' && !!writtenOf(s.todo[0]))
  }
  const firstOpen = log ? 2 + currentStep(steps.map((s) => (skipped.has(s.id) ? { ...s, state: 'ok' as const } : s))) : 1
  const [picked, setPicked] = useState<number | null>(null)
  const at = picked ?? firstOpen
  const row = ROWS[at]
  const go = (n: number) => setPicked(Math.max(0, Math.min(ROWS.length - 1, n)))
  const next = () => go(at + 1)

  const step = steps.find((s) => s.id === row)
  const main = step?.todo[0]
  // An accepted shake leads its step: «вас устраивает» with «Продолжить».
  const accepted_ = step?.ok.find((i) => i.text.kind === 'pid' && i.text.advice.kind === 'shake-accepted')
  const lead = main ?? accepted_
  const written = writtenOf(main)
  const canWrite = !!main && allowed(main) && !written

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.guide')}</h1><span className="sub">{t('guide.subtitle')}</span></div>
      {log && <AfterWrite log={log} />}
      <div className="guide">
        <ol className="g-steps">
          {ROWS.map((r, k) => {
            const done = rowDone(r), now = k === at
            const s = steps.find((x) => x.id === r)
            const sub = r === 'drone' ? (info ? `${info.boardName} · ${info.uid.slice(-6)}` : t('guide.drone.none'))
              : r === 'flight' ? (log ? `${Math.floor(log.durationS / 60)}:${String(Math.round(log.durationS % 60)).padStart(2, '0')}` : t('guide.flight.none'))
              : s ? t(`guide.state.${skipped.has(r) ? 'skipped' : s.state === 'todo' && writtenOf(s.todo[0]) ? 'written' : s.state}` as Key) : ''
            return (
              <li key={r}>
                <button className={`g-step ${now ? 'now' : ''} ${done ? 'done' : ''}`} onClick={() => go(k)}>
                  <span className="g-badge">{done ? '✓' : k + 1}</span>
                  <span className="g-step-text"><b>{t(`guide.${r}` as Key)}</b><small>{sub}</small></span>
                </button>
              </li>
            )
          })}
        </ol>

        <Glass className="card g-main">
          <span className="g-kicker">{fill(t('guide.stepOf'), { n: at + 1, of: ROWS.length })}</span>
          {log && (row === 'shake' || row === 'filters' || row === 'done') && <HeatLine log={log} always={row === 'filters'} />}

          {row === 'drone' && (
            <>
              <h2>{t(droneOk ? 'guide.drone.ok' : info ? 'guide.drone.other' : 'guide.drone.connect')}</h2>
              <p className="g-text">{t(droneOk ? 'guide.drone.okText' : info ? 'guide.drone.otherText' : 'guide.drone.connectText')}</p>
              {droneOk && info && <p className="ok-line">✓ {info.boardName} · {info.uid.slice(-6)}</p>}
              {info ? <PrepareRecording log={log} /> : log && <RawGyroOffer log={log} t={t} />}
            </>
          )}

          {row === 'flight' && (
            <>
              <h2>{t(log ? 'guide.flight.ok' : 'guide.flight.get')}</h2>
              {log && <p className="g-text">{fill(t('guide.flight.okText'), { board: String(log.sysConfig['Board information'] ?? '').split(' ').pop() ?? '', min: Math.round(log.durationS / 6) / 10 })}</p>}
              {info && device === 'flash' && (info.flash?.usedBytes ?? 0) > 0 && (
                <button className="btn" onClick={() => { window.dispatchEvent(new CustomEvent('dw-open', { detail: 'drone' })); window.dispatchEvent(new Event('dw-download')) }}>
                  {fill(t('guide.flight.download'), { mb: ((info.flash?.usedBytes ?? 0) / 1048576).toFixed(1) })}
                </button>
              )}
              {info && device === 'flash' && !(info.flash?.usedBytes) && <p className="note">{t('guide.flight.flashEmpty')}</p>}
              {info && device === 'sdcard' && <p className="note">{t('guide.flight.sdHint')}</p>}
              {!info && !log && <p className="g-text">{t('guide.flight.insertText')}</p>}
              {log ? folder && (
                <details className="g-block">
                  <summary>{t('guide.flight.other')}</summary>
                  <MyDrones onOpen={onAnalyse} />
                </details>
              ) : (
                folder && (
                  <div className="g-block">
                    <h4>{t('guide.mine.title')}</h4>
                    <MyDrones onOpen={onAnalyse} />
                  </div>
                )
              )}
              <button className="chip" onClick={() => onOpen('filters')}>{t('guide.flight.file')}</button>
            </>
          )}

          {step && (
            <>
              {lead ? <Advice key={row} i={lead} t={t} big /> : <h2>{t(step.state === 'fly' ? `guide.${step.id}.fly` as Key : `guide.${step.id}.ok` as Key)}</h2>}
              {lead && log && <Basis log={log} item={lead} />}
              {step.meter && <Meter m={step.meter} t={t} />}
              {main && main.cli.some((l) => l.startsWith('set ')) && !written && <pre className="cli">{main.cli.filter((l) => l !== 'save').join('\n')}</pre>}
              {written && <p className="ok-line">✓ {written.by === 'fc' ? t('apply.onDrone') : t('guide.writtenFly')}</p>}
              {written && log && <UndoWritten written={written} log={log} />}
              {canWrite && <HeatWarn log={log!} cli={main.cli} from={main.from} />}
              {canWrite && <ApplyPanel cli={main.cli} log={log!} current={main.from} label={t('guide.write')} />}
              {main && main.cli.length > 0 && !allowed(main) && <p className="note small">{t('pw.applyAdvanced')}</p>}
              {lead?.text.kind === 'pid' && <ShakeChoice a={lead.text.advice} accept={accept} resume={resume} />}
              {row === 'filters' && log && <RawGyroOffer log={log} t={t} />}
              {row === 'overshoot' && sum && <FlyPlan axes={unreliableAxes(sum)} />}

              {step.fly.length > 0 && (
                <div className="g-block">
                  <h4>{t('guide.flyTitle')}</h4>
                  {step.fly.map((i, k) => <Advice key={k} i={i} t={t} />)}
                </div>
              )}
              {step.todo.length > 1 && (
                <details className="g-block">
                  <summary>{fill(t('guide.more'), { n: step.todo.length - 1 })}</summary>
                  {step.todo.slice(1).map((i, k) => <Advice key={k} i={i} t={t} />)}
                  <button className="chip" onClick={() => onOpen('summary')}>{t('sum.toSummary')} →</button>
                </details>
              )}
              {step.ok.length > 0 && (
                <details className="g-block">
                  <summary>{fill(t('sum.ok'), { n: step.ok.length })}</summary>
                  {step.ok.filter((i) => i !== lead).map((i, k) => <Advice key={k} i={i} t={t} />)}
                </details>
              )}
            </>
          )}

          {row === 'done' && (
            <>
              <h2>{t(steps.every((s) => s.state === 'ok') ? 'guide.done.ok' : 'guide.done.left')}</h2>
              <p className="g-text">{t(steps.every((s) => s.state === 'ok') ? 'guide.done.okText' : 'guide.done.leftText')}</p>
            </>
          )}

          <div className="g-actions">
            {at < ROWS.length - 1 && <button className={step && step.state === 'todo' && !written && !skipped.has(step.id) && canWrite ? 'chip' : 'btn'} onClick={next}>{t('guide.next')}</button>}
            {step && step.state === 'todo' && !written && !skipped.has(step.id) && (
              <button className="chip" onClick={() => { setSkipped(new Set(skipped).add(step.id)); next() }}>{t('guide.skip')}</button>
            )}
            {at > 0 && <button className="chip" onClick={() => go(at - 1)}>← {t('guide.back')}</button>}
          </div>
        </Glass>
      </div>
      {log && <TuningHistory log={log} />}
    </div>
  )
}
