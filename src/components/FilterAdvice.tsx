import { useMemo, useState } from 'react'
import { hasRawGyro, type FlightLog } from '../core/blackbox'
import { adviseFilters, cliScript, type Advice } from '../core/filterAdvice'
import { analyseFilters } from '../core/filterAnalysis'
import { filterDetails } from '../core/filterDetail'
import { useDrone } from '../drone'
import { useAdvanced, useLogBuild } from '../settings'
import { fill, useI18n, type Key } from '../i18n'
import { compareFilters } from '../core/compare'
import { ToSummary } from './ToSummary'
import { DeltaRow, SettingsChanged, VerdictCell } from './Compare'
import { Glass, Stat } from './Glass'

const DOT: Record<string, string> = { ok: '#3ef2c8', suggest: '#5aa9ff', warn: '#ffd27a', info: '#7f95a8', note: '#ffd27a' }

export function filterAdviceText(a: Advice, t: (k: Key) => string): { title: string; body: string } {
  const k = (s: string) => t(s as Key)
  switch (a.kind) {
    case 'resonance': {
      const p = { hz: a.res.hz, from: a.res.throttle[0], to: a.res.throttle[1], raw: a.res.prominenceDb, filt: a.res.filteredProminenceDb }
      const tail = a.handled ? k('adv.resonance.handled') : k(`adv.resonance.${a.fix}`)
      return { title: fill(k('adv.resonance.t'), p), body: `${fill(k('adv.resonance.b'), p)} ${tail}` }
    }
    case 'gyro-slider': {
      const p = { from: (a.from / 100).toFixed(2), to: (a.to / 100).toFixed(2), noise: a.noise.toFixed(2) }
      const body = a.blockedByResonance ? 'adv.gyro-slider.b.blocked' : `adv.gyro-slider.b.${a.direction}`
      return { title: fill(k(`adv.gyro-slider.t.${a.direction}`), p), body: fill(k(body), p) }
    }
    case 'rpm-mismatch': return { title: k('adv.rpm-mismatch.t'), body: fill(k('adv.rpm-mismatch.b'), { poles: a.poles }) }
    case 'not-multirotor': return { title: k('adv.not-multirotor.t'), body: fill(k('adv.not-multirotor.b'), { n: a.motors }) }
    case 'low-rate': {
      const p = { rate: a.rateHz, nyq: Math.round(a.rateHz / 2) }
      return { title: k('adv.low-rate.t'), body: fill(k(a.loosenOnly ? 'adv.low-rate.b.loosen' : 'adv.low-rate.b'), p) }
    }
    case 'dyn-idle-off': return { title: k('adv.dyn-idle-off.t'), body: fill(k(a.propInch ? 'adv.dyn-idle-off.b.size' : a.whoop ? 'adv.dyn-idle-off.b.whoop' : 'adv.dyn-idle-off.b'), { v: a.value, rpm: a.value * 100, size: a.propInch ?? 5 }) }
    case 'dyn-idle-low': return { title: k('adv.dyn-idle-low.t'), body: fill(k(a.whoop ? 'adv.dyn-idle-low.b.whoop' : 'adv.dyn-idle-low.b'), { v: a.value, now: a.now, rpm: a.value * 100, size: a.propInch ?? 5 }) }
    // A long flight on one throttle setting is not «short»: it lacks throttle range, not time.
    case 'short-log': return a.seconds >= 30
      ? { title: k('adv.short-log.t.range'), body: fill(k('adv.short-log.b.range'), { seconds: a.seconds, bins: a.bins }) }
      : { title: k('adv.short-log.t'), body: fill(k('adv.short-log.b'), { seconds: a.seconds, bins: a.bins }) }
    case 'mechanical': return { title: k('adv.mechanical.t'), body: fill(k('adv.mechanical.b'), { raw: a.raw, motor: a.motorShare }) }
    case 'no-flight': return { title: k('adv.no-flight.t'), body: fill(k('adv.no-flight.b'), { seconds: a.seconds }) }
    case 'damaged': return { title: k('adv.damaged.t'), body: fill(k(a.cli.length ? 'adv.damaged.b' : 'adv.damaged.b.card'), { share: a.sharePct, rate: a.rateHz }) }
    default: return { title: k(`adv.${a.kind}.t`), body: k(`adv.${a.kind}.b`) }
  }
}

export function FilterAdvicePanel({ log, baseline }: { log: FlightLog; baseline: FlightLog | null }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const info = useDrone().info
  const { build } = useLogBuild(log, info ? { uid: info.uid, board: info.boardName } : null)
  const analysis = useMemo(() => analyseFilters(log), [log])
  const advice = useMemo(() => adviseFilters(log, analysis, build), [log, analysis, build?.propInch]) // eslint-disable-line react-hooks/exhaustive-deps
  const cmp = useMemo(() => (baseline ? compareFilters(analyseFilters(baseline), analysis) : null), [baseline, analysis])
  const cli = cliScript(advice)
  const raw = hasRawGyro(log) && analysis.rawNoise > 0
  const details = useMemo(() => filterDetails(log, analysis), [log, analysis])
  const [advanced] = useAdvanced()

  const copy = async () => {
    try { await navigator.clipboard.writeText(cli.join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { /* clipboard blocked */ }
  }

  return (
    <>
      <div className="stats">
        {/* Without unfiltered gyro there is no «before the filters»: no raw noise and no reduction to show. */}
        <Stat label={t('adv.rawNoise')} value={raw ? `${analysis.rawNoise.toFixed(1)} °/s` : '—'} />
        <Stat label={t('adv.filtNoise')} value={Number.isFinite(analysis.filteredNoise) && analysis.filteredNoise > 0 ? `${analysis.filteredNoise.toFixed(2)} °/s` : '—'} />
        <Stat label={t('adv.reduction')} value={raw && Number.isFinite(analysis.reductionDb) ? `${analysis.reductionDb.toFixed(0)} dB` : '—'} />
        <Stat label={t('adv.motorShare')} value={`${Math.round(analysis.motorShare * 100)}%`} />
      </div>
      {cmp && (
        <Glass className="card" hint={t('cmp.hint')}>
          <h3>{t('cmp.title')}</h3>
          {baseline && <SettingsChanged before={baseline} after={log} />}
          <table className="diff">
            <thead><tr><th /><th>{t('cmp.before')}</th><th>{t('cmp.after')}</th><th /></tr></thead>
            <tbody>
              <DeltaRow label={t('adv.filtNoise')} d={cmp.filteredNoise} digits={2} unit=" °/s" />
              <DeltaRow label={t('adv.rawNoise')} d={cmp.rawNoise} unit=" °/s" />
              <DeltaRow label="D-term" d={cmp.dtermNoise} />
              {cmp.resonances.map((r) => (
                <tr key={`${r.hz}${r.status}`}>
                  <td>{fill(t('cmp.resonance'), { hz: r.hz })}</td>
                  <td>{r.status === 'new' ? '—' : '●'}</td><td>{r.status === 'gone' ? '—' : '●'}</td>
                  <VerdictCell v={r.status === 'gone' ? 'better' : r.status === 'new' ? 'worse' : 'same'} />
                </tr>
              ))}
            </tbody>
          </table>
        </Glass>
      )}
      <div className="two">
        <Glass className="card" hint={t('adv.heuristic')}>
          <h3>{t('adv.title')}</h3>
          {advice.map((a, i) => {
            const { title, body } = filterAdviceText(a, t)
            return (
              <div key={i} className="advice">
                <i style={{ background: DOT[a.severity], boxShadow: `0 0 10px ${DOT[a.severity]}` }} />
                <div><b>{title}</b><p>{body}</p></div>
              </div>
            )
          })}
        </Glass>
        <Glass className="card" hint={t('adv.cliHint')}>
          <h3>{t('adv.cli')} {cli.length > 0 && <button className="chip" onClick={copy}>{copied ? t('adv.copied') : t('adv.copy')}</button>}</h3>
          {cli.length ? <pre className="cli">{cli.join('\n')}</pre> : <p className="note">—</p>}
          {cli.length > 0 && <ToSummary log={log} cli={cli} />}
        </Glass>
      </div>
      {details.length > 0 && (
        <Glass className="card" hint={details.some((d) => d.cli) && advanced ? t('pw.applyOne') : t('pw.applyAdvanced')}>
          <h3>{t('fd.title')}</h3>
          {details.map((d) => {
            const k = `fd.${d.check}.${d.variant}`
            return (
              <div key={d.check} className="advice">
                <i style={{ background: DOT[d.verdict], boxShadow: `0 0 10px ${DOT[d.verdict]}` }} />
                <div>
                  <b>{fill(t(`${k}.t` as Key), d.p)}</b>
                  <p>{fill(t(`${k}.b` as Key), d.p)}</p>
                  {advanced && d.cli && (
                    <>
                      <pre className="cli">{d.cli.filter((l) => l !== 'save').join('\n')}</pre>
                      <ToSummary cli={d.cli} log={log} current={d.from} />
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </Glass>
      )}
    </>
  )
}
