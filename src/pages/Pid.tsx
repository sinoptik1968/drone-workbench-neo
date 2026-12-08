import { Fragment, useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { comparePid } from '../core/compare'
import { analyseFilters } from '../core/filterAnalysis'
import { DeltaRow, SettingsChanged } from '../components/Compare'
import { advisePid, pidFromLog, slidersOn, type AcceptedShake, type PidAdvice } from '../core/pidAdvice'
import { idealStep, RESPONSE_MS, stepResponse } from '../core/stepResponse'
import { ToSummary } from '../components/ToSummary'
import { Glass } from '../components/Glass'
import { AXIS_COLORS, IDEAL_DT_MS, StepChart } from '../components/StepChart'
import { fill, useI18n, type Key } from '../i18n'
import { useDrone } from '../drone'
import { useAdvanced, useShakeAccepted, useStyle } from '../settings'
import { DEFAULT_TARGETS, STYLE_TARGETS } from '../core/styles'
import { tuneSteps, type TuneStep } from '../core/tuning'
import { stickSteps } from '../core/sticks'

const AXES = ['Roll', 'Pitch', 'Yaw']
const SPANS = [RESPONSE_MS, 250, 125, 60]
const DOT: Record<string, string> = { ok: '#3ef2c8', suggest: '#5aa9ff', warn: '#ffd27a', note: '#ffd27a', 'need-data': '#8a93a6', info: '#7f95a8' }

const tuneKey = (s: TuneStep) => `tune.${s.check}.${s.verdict === 'need-data' ? 'need' : s.verdict === 'suggest' ? (s.p.what === 'on' || s.p.what === 'cutoff' || s.p.what === 'rate' || s.p.what === 'bp' ? s.p.what : 'suggest') : s.verdict}`

export function pidAdviceText(a: PidAdvice, t: (k: Key) => string) {
  const k = (s: string) => t(s as Key)
  const axis = 'axis' in a ? AXES[a.axis] : ''
  const p = {
    axis, os: 'overshootPct' in a ? Math.round(a.overshootPct) : 0, osc: 'oscillations' in a ? a.oscillations : 0,
    rate: 'rateHz' in a ? a.rateHz : 0, ratio: 'ratio' in a ? a.ratio : 0, n: 'motors' in a ? a.motors : 0, share: 'share' in a ? (a.kind === 'ff-overshoot' ? a.share : Math.round(a.share * 100)) : 0, ff: 'ff' in a && a.ff ? a.ff : 0, ffTo: 'ff' in a && a.ff ? Math.round(a.ff * 0.9) : 0, from: 'from' in a ? a.from : 0, to: 'to' in a ? a.to : 0,
    hz: 'hz' in a ? Math.round(a.hz) : 0, dps: 'dps' in a ? a.dps : 0, term: 'term' in a ? a.term : '', param: 'param' in a ? a.param : '',
    axes: 'axes' in a ? a.axes.map((x) => AXES[x]).join(' + ') : axis,
    accepted: 'accepted' in a ? a.accepted : 0, date: 'date' in a ? a.date : '',
  }
  const warn = (a.kind === 'damping-low' || a.kind === 'slider-damping') && a.noiseWarning ? ` ${k('pid.noiseWarning')}`
    : a.kind === 'shake' && a.worse ? ` ${fill(k('pid.shakeWorse'), { was: a.worse })}` : ''
  return { title: fill(k(`pid.${a.kind}.t`), p), body: fill(k(`pid.${a.kind}.b`), p) + warn }
}

/** «Меня устраивает» under the shake step, «Продолжить» under an accepted shake. */
export function ShakeChoice({ a, accept, resume }: { a: PidAdvice; accept: (s: AcceptedShake) => void; resume: () => void }) {
  const { t } = useI18n()
  if (a.kind === 'shake') {
    return <button className="chip" onClick={() => accept({ dps: a.dps, hz: a.hz, date: new Date().toISOString().slice(0, 10) })}>{t('pid.shakeAccept')}</button>
  }
  if (a.kind === 'shake-accepted') return <button className="chip" onClick={resume}>{t('pid.shakeResume')}</button>
  return null
}

export function Pid({ log, baseline }: { log: FlightLog | null; baseline: FlightLog | null }) {
  const { t } = useI18n()
  const results = useMemo(() => (log ? [0, 1, 2].map((a) => stepResponse(log, a)) : []), [log])
  const before = useMemo(() => (baseline ? [0, 1, 2].map((a) => stepResponse(baseline, a)) : []), [baseline])
  const cmp = useMemo(() => (before.length ? comparePid(before, results) : []), [before, results])
  const info = useDrone().info
  const [advanced] = useAdvanced()
  const [style] = useStyle(info ? { uid: info.uid, board: info.boardName } : null)
  // The flight style sets the overshoot band only in advanced mode; otherwise the default band applies.
  const targets = advanced && style ? STYLE_TARGETS[style] : DEFAULT_TARGETS
  const [accepted, accept, resume] = useShakeAccepted(log)
  const advice = useMemo(() => (log ? advisePid(log, results, analyseFilters(log), targets, accepted) : []), [log, results, targets, accepted])
  const tune = useMemo(() => (log ? tuneSteps(log, targets.relaxCutoffMin) : []), [log, targets.relaxCutoffMin])
  const sticks = useMemo(() => (log ? stickSteps(log) : []), [log])
  const [shown, setShown] = useState([true, true, true])
  const [zoom, setZoom] = useState(0)
  // Reference: the middle of the style's good overshoot band, as fast (to 50%) as this quad's typical axis.
  const ideal = useMemo(() => {
    const t50 = results.flatMap((r) => (r.metrics ? [r.metrics.t50Ms] : [])).sort((a, b) => a - b)
    const os = (Math.max(0, targets.overshootLow) + targets.overshootModerate) / 2
    return idealStep(os, t50.length ? t50[Math.floor(t50.length / 2)] : 25, IDEAL_DT_MS)
  }, [results, targets])
  const allShown = shown.every(Boolean)
  const cli = advice.flatMap((a) => ('cli' in a ? a.cli : []))
  const script = cli.length ? [...cli, 'save'] : []

  if (!log) {
    return (
      <div className="view">
        <div className="head"><h1>PID</h1></div>
        <Glass className="card"><div className="soon">{t('pid.noLog')}</div></Glass>
      </div>
    )
  }

  return (
    <div className="view">
      <div className="head"><h1>PID</h1><span className="sub">{t('pid.subtitle')}</span></div>
      <div className="grid">
        <div className="stats five">
          {results.map((r) => {
            const pid = pidFromLog(log, r.axis)
            const m = r.metrics
            return (
              <Glass key={r.axis} className="stat">
                <small style={{ color: AXIS_COLORS[r.axis] }}>{AXES[r.axis]}{pid ? ` · P${pid[0]} I${pid[1]} D${pid[2]}` : ''}</small>
                <b style={{ color: AXIS_COLORS[r.axis] }}>{m ? `${Math.round(m.overshootPct)}%` : '—'}</b>
                <small>{m ? fill(t('pid.statLine'), { t50: Math.round(m.t50Ms), osc: m.oscillations }) : t('pid.noData')}{r.issues.length ? ` · ${t('pid.unsure')}` : ''}</small>
              </Glass>
            )
          })}
          <Glass className="stat">
            <small>{t('pid.mode')}</small>
            <b>{log.levelModeShare === null ? '—' : log.levelModeShare > 0.5 ? 'ANGLE' : 'ACRO'}</b>
            <small>{log.levelModeShare === null ? '' : `${Math.round((1 - log.levelModeShare) * 100)}% ACRO`}</small>
          </Glass>
          <Glass className="stat">
            <small>{t('pid.tuning')}</small>
            <b>{slidersOn(log) ? t('pid.sliders') : t('pid.numbers')}</b>
            <small>{slidersOn(log) ? `PI ${log.sysConfig.simplified_pi_gain ?? '—'} · D ${log.sysConfig.simplified_d_gain ?? '—'}` : 'P · I · D'}</small>
          </Glass>
        </div>

        <Glass className="card" hint={[t('pid.chartHint'), before.length > 0 && t('cmp.pidHint')]}>
          <h3>{t('pid.chart')}
            <div className="chips">
              <button className={`chip${allShown ? ' on' : ''}`} onClick={() => setShown([true, true, true])}>{t('pid.all')}</button>
              {results.map((r) => {
                const only = shown[r.axis] && !allShown
                return <button key={r.axis} className="chip" aria-pressed={only} onClick={() => setShown([0, 1, 2].map((a) => a === r.axis))}
                  style={only ? { color: 'var(--bg)', background: AXIS_COLORS[r.axis], borderColor: AXIS_COLORS[r.axis] } : { color: AXIS_COLORS[r.axis] }}>{AXES[r.axis]}</button>
              })}
              <span className="chip ideal-key" style={{ cursor: 'default' }}>{t('pid.ideal')}</span>
              <button className="chip" aria-label={t('pid.zoomOut')} disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>−</button>
              <button className="chip" aria-label={t('pid.zoomIn')} disabled={zoom === SPANS.length - 1} onClick={() => setZoom(zoom + 1)}>+</button>
            </div>
          </h3>
          <div className="plot"><StepChart results={results} baseline={before} ideal={ideal} shown={shown} spanMs={SPANS[zoom]} xLabel={t('pid.time')} /></div>
        </Glass>

        {cmp.length > 0 && (
          <Glass className="card" hint={cmp.some((c) => !c.comparable) && t('cmp.notJudged')}>
            <h3>{t('cmp.title')}</h3>
            {baseline && log && <SettingsChanged before={baseline} after={log} />}
            <table className="diff">
              <thead><tr><th /><th>{t('cmp.before')}</th><th>{t('cmp.after')}</th><th /></tr></thead>
              <tbody>
                {cmp.map((c) => (
                  <Fragment key={c.axis}>
                    <DeltaRow label={`${AXES[c.axis]} · ${t('cmp.overshoot')}`} d={c.overshoot} digits={0} unit="%" />
                    <DeltaRow label={`${AXES[c.axis]} · ${t('cmp.delay')}`} d={c.delay} digits={0} unit=" ms" />
                    <DeltaRow label={`${AXES[c.axis]} · ${t('cmp.osc')}`} d={c.oscillations} digits={0} />
                  </Fragment>
                ))}
              </tbody>
            </table>
          </Glass>
        )}

        <div className="two">
          <Glass className="card" hint={advanced && style ? fill(t('pid.styleBand'), { style: t(`style.${style}` as Key) }) : t('pid.heuristic')}>
            <h3>{t('adv.title')}</h3>
            {advice.map((a, i) => {
              const { title, body } = pidAdviceText(a, t)
              return (
                <div key={i} className="advice">
                  <i style={{ background: DOT[a.severity], boxShadow: `0 0 10px ${DOT[a.severity]}` }} />
                  <div><b>{title}</b><p>{body}</p>
                    <ShakeChoice a={a} accept={accept} resume={resume} />
                  </div>
                </div>
              )
            })}
            {!advice.length && <p className="note">—</p>}
          </Glass>
          <Glass className="card">
            <h3>{t('adv.cli')}</h3>
            {script.length ? <pre className="cli">{script.join('\n')}</pre> : <p className="note">{t('pid.noChanges')}</p>}
            {script.length > 0 && <ToSummary log={log} cli={script} />}
          </Glass>
        </div>

        <Glass className="card" hint={tune.some((s) => s.cli) && advanced ? t('pw.applyOne') : t('pw.applyAdvanced')}>
          <h3>{t('tune.title')}</h3>
          {tune.map((s) => {
            const k = tuneKey(s)
            return (
              <div key={s.check} className="advice">
                <i style={{ background: DOT[s.verdict], boxShadow: `0 0 10px ${DOT[s.verdict]}` }} />
                <div>
                  <b>{t(`${k}.t` as Key)}</b>
                  <p>{fill(t(`${k}.b` as Key), s.p)}</p>
                  {advanced && s.cli && (
                    <>
                      <pre className="cli">{s.cli.filter((l) => l !== 'save').join('\n')}</pre>
                      <ToSummary cli={s.cli} log={log} current={s.from} />
                    </>
                  )}
                </div>
              </div>
            )
          })}
          {!tune.length && <p className="note">{t('tune.firmware')}</p>}
        </Glass>

        {sticks.length > 0 && (
          <Glass className="card" hint={sticks.some((s) => s.cli) && advanced ? t('pw.applyOne') : t('pw.applyAdvanced')}>
            <h3>{t('st.title')}</h3>
            {sticks.map((s) => {
              const k = `st.${s.check}.${s.variant}`
              return (
                <div key={s.check} className="advice">
                  <i style={{ background: DOT[s.verdict], boxShadow: `0 0 10px ${DOT[s.verdict]}` }} />
                  <div>
                    <b>{fill(t(`${k}.t` as Key), s.p)}</b>
                    <p>{fill(t(`${k}.b` as Key), s.p)}</p>
                    {advanced && s.cli && (
                      <>
                        <pre className="cli">{s.cli.filter((l) => l !== 'save').join('\n')}</pre>
                        <ToSummary cli={s.cli} log={log} current={s.from} />
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </Glass>
        )}
      </div>
    </div>
  )
}
