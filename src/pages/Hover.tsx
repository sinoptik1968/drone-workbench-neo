import { useMemo } from 'react'
import type { FlightLog } from '../core/blackbox'
import { hasAltHold, hoverPlan, hoverSettings, measureHover, HOVER_MIN_S } from '../core/hover'
import { sagPlan, SAG_FULL } from '../core/safety'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { fill, useI18n, type Key } from '../i18n'

const DOT = { ok: '#3ef2c8', note: '#ffd27a', bad: '#ff9f1c' } as const

function Line({ dot, title, body }: { dot: keyof typeof DOT; title: string; body: string }) {
  return (
    <div className="advice">
      <i style={{ background: DOT[dot], boxShadow: `0 0 10px ${DOT[dot]}` }} />
      <div><b>{title}</b><p>{body}</p></div>
    </div>
  )
}

const pct = (throttle: number) => Math.round((throttle - 1000) / 10)

/** The «Высота» tab of the autopilot page. */
export function Hover({ log, onOpen }: { log: FlightLog | null; onOpen: (page: 'filters') => void }) {
  const { t } = useI18n()
  const m = useMemo(() => (log ? measureHover(log) : null), [log])
  const now = log ? hoverSettings(log) : null
  const plan = m && now && (m.verdict === 'ok') ? hoverPlan(m.throttle, now) : null
  const v = (x: number | null | undefined, unit = '') => (x === null || x === undefined ? '—' : `${x}${unit}`)
  const sagNow = log && typeof log.sysConfig.vbat_sag_compensation === 'number' ? log.sysConfig.vbat_sag_compensation : null
  const sag = sagPlan(sagNow)

  return (
      <div className="grid">
        {!log && (
          <Glass className="card">
            <p>{t('hv.noLog')}</p>
            <button className="btn" onClick={() => onOpen('filters')}>{t('filters.open')}</button>
          </Glass>
        )}

        {log && m && now && (
          <Glass className="card summary-next" hint={t('hv.planNote')}>
            <h3>{t('hv.measureTitle')}</h3>
            {!hasAltHold(log) && <Line dot="bad" title={t('hv.oldFw.t')} body={fill(t('hv.oldFw.b'), { fw: String(log.sysConfig.firmwareVersion ?? '—') })} />}
            {m.verdict === 'no-baro' && <Line dot="bad" title={t('hv.noBaro.t')} body={t('hv.noBaro.b')} />}
            {m.verdict === 'no-flight' && <Line dot="note" title={t('hv.noFlight.t')} body={t('hv.noFlight.b')} />}
            {m.verdict === 'short' && <Line dot="note" title={t('hv.short.t')} body={fill(t('hv.short.b'), { s: m.seconds, need: HOVER_MIN_S, thr: m.throttle || '—' })} />}
            {m.verdict === 'bench' && <Line dot="note" title={t('hv.bench.t')} body={fill(t('hv.bench.b'), { s: m.seconds, thr: m.throttle })} />}
            {m.verdict === 'ok' && plan && (
              <>
                <Line dot="ok" title={fill(t('hv.found.t'), { thr: plan.hover, pct: pct(plan.hover) })}
                  body={fill(t('hv.found.b'), { s: m.seconds, low: m.low, high: m.high })} />
                {plan.cli.length > 0 ? (
                  <>
                    <p>{fill(t('hv.plan'), { thr: plan.hover, pct: pct(plan.hover) })}</p>
                    <pre className="cli">{plan.cli.filter((l) => l !== 'save').join('\n')}</pre>
                    {hasAltHold(log) && <ApplyPanel cli={plan.cli} log={log} current={plan.from} label={t('pw.apply')} />}
                  </>
                ) : <div className="ok-line">{fill(t('hv.same'), { thr: plan.hover })}</div>}
              </>
            )}
            <table className="diff hover-table">
              <thead><tr><th>{t('hv.setting')}</th><th>{t('style.now')}</th><th /></tr></thead>
              <tbody>
                <tr><td>ap_hover_throttle</td><td>{v(now.apHover)}</td><td>{t('hv.s.apHover')}</td></tr>
                <tr><td>thr_mid</td><td>{v(now.thrMid, '%')}</td><td>{t('hv.s.thrMid')}</td></tr>
                <tr><td>thr_hover</td><td>{v(now.thrHover, '%')}</td><td>{t('hv.s.thrHover')}</td></tr>
                <tr><td>alt_hold_deadband</td><td>{v(now.deadband, '%')}</td><td>{t('hv.s.deadband')}</td></tr>
                <tr><td>alt_hold_climb_rate</td><td>{now.climbRate === null ? '—' : `${now.climbRate / 10} ${t('hv.ms')}`}</td><td>{t('hv.s.climb')}</td></tr>
              </tbody>
            </table>
          </Glass>
        )}

        {log && (
          <Glass className="card" hint={t('hv.sag.note')}>
            <h3>{t('hv.sag.t')}</h3>
            <p>{t('hv.sag.b')}</p>
            <table className="diff hover-table">
              <tbody><tr><td>vbat_sag_compensation</td><td>{v(sagNow, '%')}</td><td>{t('hv.sag.what')}</td></tr></tbody>
            </table>
            {sagNow === null ? <p className="note small">{t('hv.sag.unknown')}</p>
              : sag.length ? (
                <>
                  <pre className="cli">{sag.filter((l) => l !== 'save').join('\n')}</pre>
                  <ApplyPanel cli={sag} log={log} label={t('pw.apply')} />
                </>
              ) : <div className="ok-line">{fill(t('hv.sag.same'), { v: SAG_FULL })}</div>}
          </Glass>
        )}

        <Glass className="card">
          <h3>{t('hv.fly.t')}</h3>
          {(['1', '2', '3', '4'] as const).map((k) => <p key={k}>{t(`hv.fly.${k}` as Key)}</p>)}
        </Glass>

        <Glass className="card">
          <h3>{t('hv.use.t')}</h3>
          {(['1', '2', '3', '4', '5', '6'] as const).map((k) => <p key={k}>{t(`hv.use.${k}` as Key)}</p>)}
          <div className="warn-line">{t('hv.use.warn')}</div>
        </Glass>
      </div>
  )
}
