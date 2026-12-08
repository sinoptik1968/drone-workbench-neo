import { useMemo } from 'react'
import type { FlightLog } from '../core/blackbox'
import { analyzeLanding, disarmAdvice, FEATURE_AIRMODE, landingSettings } from '../core/landing'
import type { SafetyInfo } from '../core/safety'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { fill, useI18n, type Key } from '../i18n'

const DOT = { ok: '#3ef2c8', note: '#ffd27a', bad: '#ff9f1c' } as const

function Line({ dot, title, body }: { dot: keyof typeof DOT; title: string; body?: string }) {
  return (
    <div className="advice">
      <i style={{ background: DOT[dot], boxShadow: `0 0 10px ${DOT[dot]}` }} />
      <div><b>{title}</b>{body && <p>{body}</p>}</div>
    </div>
  )
}

/** Hit strength in the units of `landing_disarm_threshold` (1 = 10 g/s). */
const strength = (jerk: number) => (jerk < 100 ? (jerk / 10).toFixed(1) : String(Math.round(jerk / 10)))

/** A CLI name that wraps only after its underscores (landing_ disarm_ threshold), never inside a word. */
const cliName = (name: string) => name.split('_').map((w, i, all) => <span key={i}>{w}{i < all.length - 1 && <>_<wbr /></>}</span>)

/** Hops this strong after touchdown (motor %) are worth a lower EZ Landing limit. */
const HOP_MOTOR = 25

/** The «Посадка» tab of the autopilot page. */
export function Landing({ log, safety, connected, onOpen }: { log: FlightLog | null; safety: SafetyInfo | null; connected: boolean; onOpen: (page: 'filters') => void }) {
  const { t } = useI18n()
  const a = useMemo(() => (log ? analyzeLanding(log) : null), [log])
  const s = log ? landingSettings(log) : null
  const adv = a && a.verdict === 'ok' ? disarmAdvice(a) : null

  // Air Mode: live from the FC (feature or switch), else the feature bit in the log header.
  const liveFeature = safety?.features === null || safety?.features === undefined ? null : (safety.features & FEATURE_AIRMODE) !== 0
  const airSwitch = safety?.modes.filter((m) => m.mode === 'AIR MODE') ?? []
  const airFeature = liveFeature ?? s?.airmodeFeature ?? null
  const airOn = airFeature === true || airSwitch.length > 0
  const airText = airFeature ? t('ld.air.on')
    : airSwitch.length ? fill(t('ld.air.switch'), { sw: airSwitch.map((x) => `AUX${x.aux} ${x.fromUs}–${x.toUs}`).join(', ') })
    : airFeature === false ? (liveFeature === null ? t('ld.air.offLog') : t('ld.air.off')) : '—'
  const smallAngle = safety?.smallAngle ?? null
  const fwOld = !!s && s.disarm === null && s.ezLimit === null
  const fw = String(log?.sysConfig.firmwareVersion ?? '—')

  // Disarm on landing: never below the in-air hits; offer a change only when it is safe and useful.
  const now = s?.disarm ?? null
  const danger = !!a && now !== null && now > 0 && a.airJerk !== null && now * 10 <= a.airJerk
  const softOnly = !!adv && adv.lowTouchdowns > 0 && adv.wouldDisarm === 0
  const offer = !!adv && adv.value !== null && now !== null && adv.value !== now && (danger || (adv.confident && !softOnly))
  const disarmCli = offer ? [`set landing_disarm_threshold = ${adv!.value}`, 'save'] : []

  // EZ Landing: hops with motors pushed up while Air Mode is on → a lower cap.
  const hop = a?.touchdowns.filter((x) => x.bounces > 0 && (x.motorPeak ?? 0) >= HOP_MOTOR) ?? []
  const hopMotor = hop.reduce((m, x) => Math.max(m, x.motorPeak ?? 0), 0)
  const ezNext = s?.ezLimit !== null && s?.ezLimit !== undefined ? Math.max(5, s.ezLimit - 5) : null
  const ezCli = airOn && hop.length && ezNext !== null && ezNext < s!.ezLimit! ? [`set ez_landing_limit = ${ezNext}`, 'save'] : []

  return (
    <div className="grid">
      <Glass className="card summary-next">
        <h3>{t('ld.now.t')}</h3>
        {fwOld && <Line dot="bad" title={fill(t('ld.oldFw'), { fw })} />}
        <table className="diff hover-table landing-table">
          <thead><tr><th>{t('hv.setting')}</th><th>{t('style.now')}</th><th /></tr></thead>
          <tbody>
            <tr><td>Air Mode</td><td>{airText}</td><td>{t('ld.s.air')}</td></tr>
            <tr>
              <td>EZ Landing</td>
              <td>{s?.ezLimit === null || !s ? '—' : <>{airOn ? t('ld.ez.works') : t('ld.ez.sleeps')}<br /><span className="note small">{fill(t('ld.ez.values'), { th: s.ezThreshold ?? '—', lim: s.ezLimit, sp: s.ezSpeed ?? '—' })}</span></>}</td>
              <td>{fill(t('ld.s.ez'), { lim: s?.ezLimit ?? 15 })}</td>
            </tr>
            <tr><td>{cliName('landing_disarm_threshold')}</td><td>{now === null ? '—' : now === 0 ? t('ld.disarm.off') : fill(t('ld.disarm.on'), { v: now })}</td><td>{t('ld.s.disarm')}</td></tr>
            {smallAngle !== null && <tr><td>{cliName('small_angle')}</td><td>{smallAngle}°</td><td>{t('ld.s.small')}</td></tr>}
          </tbody>
        </table>
        <p className="note small">{t(connected && safety ? 'ld.src' : 'ld.srcLog')}</p>
      </Glass>

      <Glass className="card">
        <h3>{t('ld.log.t')}</h3>
        {!log && (
          <>
            <p>{t('ld.noLog')}</p>
            <button className="btn" onClick={() => onOpen('filters')}>{t('filters.open')}</button>
          </>
        )}
        {a?.verdict === 'no-acc' && <Line dot="bad" title={t('ld.noAcc')} />}
        {a?.verdict === 'no-sticks' && <Line dot="bad" title={t('ld.noSticks')} />}
        {a?.verdict === 'ok' && !a.flew && <Line dot="note" title={t('ld.bench')} />}
        {a?.verdict === 'ok' && a.flew && (
          <>
            {a.touchdowns.map((x, i) => (
              <Line key={i} dot={x.bounces > 0 ? 'note' : 'ok'} title={
                fill(t('ld.td'), { t: x.t, j: strength(x.jerk), thr: x.throttle })
                + (x.bounces > 0 ? fill(t('ld.td.hops'), { n: x.bounces }) : '')
                + (x.motorPeak !== null ? fill(t('ld.td.mot'), { m: x.motorPeak }) : '')
                + (x.lowJerk === null ? t('ld.td.notLow') : '')
              } />
            ))}
            {!a.touchdowns.length && <Line dot="note" title={a.endsInAir ? t('ld.endsAir') : t('ld.noTd')} />}
            <p>{a.airJerk !== null ? fill(t('ld.airChop'), { j: strength(a.airJerk), s: a.airSeconds }) : t('ld.noAirChop')}</p>
            {a.groundJerk !== null && <p>{fill(t('ld.ground'), { j: strength(a.groundJerk) })}</p>}
            <p className="note small">{t('ld.units')}</p>
          </>
        )}
      </Glass>

      {!fwOld && (
        <Glass className="card">
          <h3>{t('ld.dis.t')}</h3>
          <p>{t('ld.dis.how')}</p>
          {danger && <div className="warn-line">{fill(t('ld.dis.danger'), { now: now!, air: strength(a!.airJerk!) })}</div>}
          {log && adv && (adv.value === null
            ? <p>{t('ld.dis.need')}</p>
            : (
              <>
                <Line dot={adv.confident ? 'ok' : 'note'} title={fill(t('ld.dis.safe'), { v: adv.value, air: strength(a!.airJerk!) })}
                  body={adv.confident ? undefined : fill(t('ld.dis.low'), { s: a!.airSeconds, v: adv.value })} />
                {adv.lowTouchdowns > 0 && <p>{fill(t('ld.dis.catch'), { n: adv.lowTouchdowns, k: adv.wouldDisarm })}</p>}
                {softOnly && <p>{t('ld.dis.soft')}</p>}
                {adv.value === now && <div className="ok-line">{fill(t('ld.dis.same'), { v: now })}</div>}
              </>
            ))}
          {disarmCli.length > 0 && log && (
            <>
              <pre className="cli">{disarmCli.filter((l) => l !== 'save').join('\n')}</pre>
              <ApplyPanel cli={disarmCli} log={log} label={t('pw.apply')} />
            </>
          )}
        </Glass>
      )}

      <Glass className="card">
        <h3>{t('ld.am.t')}</h3>
        {(['1', '2'] as const).map((k) => <p key={k}>{t(`ld.am.${k}` as Key)}</p>)}
        <p>{fill(t('ld.am.3'), { lim: s?.ezLimit ?? 15 })}</p>
        {airFeature !== null || airSwitch.length ? (airOn ? <div className="ok-line">{t('ld.am.ok')}</div> : <div className="warn-line">{t('ld.am.off')}</div>) : null}
        {airOn && a?.verdict === 'ok' && a.touchdowns.length > 0 && (ezCli.length
          ? (
            <>
              <p>{fill(t('ld.ez.hops'), { m: hopMotor, now: s!.ezLimit!, v: ezNext! })}</p>
              <pre className="cli">{ezCli.filter((l) => l !== 'save').join('\n')}</pre>
              <ApplyPanel cli={ezCli} log={log!} label={t('pw.apply')} />
            </>
          )
          : !hop.length && <div className="ok-line">{t('ld.ez.fine')}</div>)}
      </Glass>

      <Glass className="card">
        <h3>{t('ld.test.t')}</h3>
        {(['1', '2', '3', '4'] as const).map((k) => <p key={k}>{t(`ld.test.${k}` as Key)}</p>)}
        <div className="warn-line">{t('ld.test.warn')}</div>
      </Glass>
    </div>
  )
}
