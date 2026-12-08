import { useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import type { FlyingStyle } from '../core/propwash'
import { DEFAULT_TARGETS, flyingFamily, STYLE_TARGETS } from '../core/styles'
import { summarise, type Area, type SummaryItem } from '../core/summary'
import type { AcceptedShake } from '../core/pidAdvice'
import { ApplyPanel, UndoWritten, useWrittenMany } from '../components/ApplyPanel'
import { scriptKey, takePicked } from '../components/ToSummary'
import { comboWarning, mergeScripts, type WrittenStatus } from '../core/written'
import { filterAdviceText } from '../components/FilterAdvice'
import { FlyPlan } from '../components/FlyPlan'
import { AfterWrite } from '../components/AfterWrite'
import { Basis } from '../components/Basis'
import { HeatLine, HeatWarn } from '../components/HeatNote'
import { Glass } from '../components/Glass'
import { unreliableAxes } from '../core/guide'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { useAdvanced, useLogBuild, useShakeAccepted, useStyle } from '../settings'
import { pidAdviceText, ShakeChoice } from './Pid'

/** The page that explains each area in full. */
const PAGE: Record<Area, 'filters' | 'pid' | 'flight'> = { filters: 'filters', pid: 'pid', tune: 'pid', sticks: 'pid', propwash: 'flight' }
const DOT = { fix: '#ff9f1c', check: '#ffd27a', suggest: '#5aa9ff', ok: '#3ef2c8', log: '#7f95a8', fly: '#8a93a6' } as const

export function itemText(i: SummaryItem, t: (k: Key) => string) {
  if (i.text.kind === 'filter') return filterAdviceText(i.text.advice, t)
  if (i.text.kind === 'pid') return pidAdviceText(i.text.advice, t)
  return { title: fill(t(`${i.text.key}.t` as Key), i.text.p), body: fill(t(`${i.text.key}.b` as Key), i.text.p) }
}

type Choice = { accept: (s: AcceptedShake) => void; resume: () => void }
/** A writable item: ticked for «write the ticked ones», or already written. */
type Pick = { on: boolean; toggle: () => void; written: WrittenStatus; log: FlightLog }

function PickBox({ pick, t }: { pick: Pick; t: (k: Key) => string }) {
  if (pick.written) return <span className="tag-ok">{pick.written.by === 'fc' ? `✓ ${t('apply.onDrone')}` : t('sum.writtenTag')}</span>
  return <label className="pick"><input type="checkbox" checked={pick.on} onChange={pick.toggle} />{t('sum.pick')}</label>
}

function Row({ i, t, choice, pick }: { i: SummaryItem; t: (k: Key) => string; choice?: Choice; pick?: Pick }) {
  const { title, body } = itemText(i, t)
  return (
    <div className="advice">
      <i style={{ background: DOT[i.weight], boxShadow: `0 0 10px ${DOT[i.weight]}` }} />
      <div><b>{title}</b> {pick && <PickBox pick={pick} t={t} />}<p>{body}</p>
        {pick?.written && <UndoWritten written={pick.written} log={pick.log} />}
        {choice && i.text.kind === 'pid' && <ShakeChoice a={i.text.advice} accept={choice.accept} resume={choice.resume} />}
      </div>
    </div>
  )
}

export function Summary({ log, onOpen }: { log: FlightLog | null; onOpen: (page: 'filters' | 'pid' | 'flight') => void }) {
  const { t } = useI18n()
  const [advanced] = useAdvanced()
  const info = useDrone().info
  const [style] = useStyle(info ? { uid: info.uid, board: info.boardName } : null)
  const targets = advanced && style ? STYLE_TARGETS[style] : DEFAULT_TARGETS
  const flying: FlyingStyle = flyingFamily(style)
  const { build } = useLogBuild(log, info ? { uid: info.uid, board: info.boardName } : null)
  const [accepted, accept, resume] = useShakeAccepted(log)
  const choice = { accept, resume }
  const sum = useMemo(() => (log ? summarise(log, flying, targets, build, accepted) : null), [log, flying, targets, build?.propInch, accepted]) // eslint-disable-line react-hooks/exhaustive-deps

  // Everything writable on this page, in tuning order; basic pages write filter and PID advice, the finer
  // settings stay behind «advanced tuning».
  const allowed = (i: SummaryItem) => i.cli.some((l) => l.startsWith('set ')) && (advanced || i.text.kind === 'filter' || i.text.kind === 'pid')
  const writable = sum ? [sum.next, ...sum.later].filter((i): i is SummaryItem => !!i && allowed(i)) : []
  const status = useWrittenMany(writable.map((i) => ({ cli: i.cli, current: i.from })), log)
  // Ticked: what another page handed over («write it in Summary»), else the first step not yet written.
  const [handed] = useState(() => { const k = takePicked(); return k ? new Set(k.split('|')) : null })
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const fromHand = handed ? writable.filter((i) => i.cli.filter((l) => l.startsWith('set ')).every((l) => handed.has(l))) : []
  const first = writable.find((_, k) => !status[k])
  const ticked = picked ?? new Set((fromHand.length ? fromHand : first ? [first] : []).map((i) => scriptKey(i.cli)))
  const pickOf = (i: SummaryItem): Pick | undefined => {
    const k = writable.indexOf(i)
    if (k < 0) return undefined
    const key = scriptKey(i.cli)
    return { on: ticked.has(key), written: status[k], log: log!, toggle: () => { const n = new Set(ticked); if (n.has(key)) n.delete(key); else n.add(key); setPicked(n) } }
  }
  const chosen = writable.filter((i, k) => !status[k] && ticked.has(scriptKey(i.cli)))
  const script = mergeScripts(chosen.map((i) => i.cli))
  const scriptFrom = Object.assign({}, ...chosen.map((i) => i.from ?? {})) as Record<string, number | string>
  const allDone = !chosen.length && status.some(Boolean)
  const combo = comboWarning(chosen.map((i) => ({ cli: i.cli, from: i.from })))

  if (!log || !sum) {
    return (
      <div className="view">
        <div className="head"><h1>{t('nav.summary')}</h1></div>
        <Glass className="card">
          <p>{t('sum.noLog')}</p>
          <button className="btn" onClick={() => onOpen('filters')}>{t('filters.open')}</button>
        </Glass>
      </div>
    )
  }

  // EmuFlight, Rotorflight, INAV…: the advice is worked out for Betaflight and its setting names.
  const fwName = String(log.sysConfig['Firmware revision'] ?? '').split(' ')[0]
  const otherFw = fwName && !/^Betaflight$/i.test(fwName) ? fwName : ''
  const next = sum.next
  const nextText = next ? itemText(next, t) : null
  const canWrite = !!next && allowed(next)
  const nextPick = next ? pickOf(next) : undefined

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.summary')}</h1><span className="sub">{t('sum.subtitle')}</span></div>
      <div className="grid">
        {otherFw && <div className="warn-line">{fill(t('sum.otherFw'), { fw: otherFw })}</div>}
        <AfterWrite log={log} />
        <HeatLine log={log} />
        {sum.log.length > 0 && (
          <Glass className="card">
            <h3>{t('sum.logNotes')}</h3>
            {sum.log.map((i, k) => <Row key={k} i={i} t={t} />)}
          </Glass>
        )}

        <Glass className="card summary-next" hint={next && [next.cli.length > 0 && !canWrite && t('pw.applyAdvanced'), next.cli.length ? t('sum.nextHint') : t('sum.nextHand')]}>
          {next && nextText ? (
            <>
              <h3>{fill(t('sum.next'), { area: t(`sum.area.${next.area}` as Key) })}</h3>
              <div className="advice">
                <i style={{ background: DOT[next.weight], boxShadow: `0 0 10px ${DOT[next.weight]}` }} />
                <div><b>{nextText.title}</b> {nextPick && <PickBox pick={nextPick} t={t} />}<Basis log={log} item={next} /><p>{nextText.body}</p>
                  {nextPick?.written && <UndoWritten written={nextPick.written} log={log} />}
                </div>
              </div>
              {next.cli.length > 0 && !canWrite && <pre className="cli">{next.cli.filter((l) => l !== 'save').join('\n')}</pre>}
              {next.text.kind === 'pid' && <ShakeChoice a={next.text.advice} accept={accept} resume={resume} />}
              <button className="chip" onClick={() => onOpen(PAGE[next.area])}>{fill(t('sum.more'), { page: t(`nav.${PAGE[next.area]}` as Key) })}</button>
            </>
          ) : (
            // A log that could not be judged is not «all fine».
            <>
              <h3>{t(sum.log.length ? 'sum.thinTitle' : 'sum.doneTitle')}</h3>
              <p>{t(sum.log.length ? 'sum.thin' : 'sum.done')}</p>
            </>
          )}
        </Glass>

        {sum.later.length > 0 && (
          <Glass className="card" hint={t('sum.laterHint')}>
            <h3>{fill(t('sum.later'), { n: sum.later.length })}</h3>
            {sum.later.map((i, k) => <Row key={k} i={i} t={t} choice={choice} pick={pickOf(i)} />)}
          </Glass>
        )}

        {(script.length > 0 || allDone) && (
          <Glass className="card write-picked" hint={writable.length > 1 ? t('sum.pickHint') : undefined}>
            {script.length > 0 && (
              <>
                <h3>{fill(t('sum.writePicked'), { n: chosen.length })}</h3>
                {combo?.kind === 'heat' && <div className="warn-line">{fill(t('sum.comboHeat'), { a: itemText(chosen[combo.heat[0]], t).title, b: itemText(chosen[combo.heat[1]], t).title })}</div>}
                {combo?.kind === 'many' && <p className="note">{fill(t('sum.comboMany'), { n: chosen.length })}</p>}
                <pre className="cli">{script.filter((l) => l !== 'save').join('\n')}</pre>
                <HeatWarn log={log} cli={script} from={scriptFrom} />
                <ApplyPanel key={script.join('|')} cli={script} log={log} current={scriptFrom} label={fill(t('sum.writePicked'), { n: chosen.length })} />
              </>
            )}
            {allDone && <p className="ok-line">✓ {t('sum.allWritten')}</p>}
          </Glass>
        )}
        <Glass className="card">
          <h3>{t('sum.fly')}</h3>
          <FlyPlan axes={unreliableAxes(sum)} />
          {sum.fly.map((i, k) => <Row key={k} i={i} t={t} />)}
          <p className="note">{t('sum.flySame')}</p>
        </Glass>

        {sum.ok.length > 0 && (
          <Glass className="card">
            <details>
              <summary><b>{fill(t('sum.ok'), { n: sum.ok.length })}</b></summary>
              {sum.ok.map((i, k) => <Row key={k} i={i} t={t} choice={choice} />)}
            </details>
          </Glass>
        )}
      </div>
    </div>
  )
}
