import type { FlightLog } from '../core/blackbox'
import { actualRate, ratesCli, ratesFromLog, STYLE_CAMERA, STYLE_GROUPS, STYLE_TARGETS, styleRates, toCli, type AxisRate, type Rates, type StyleId } from '../core/styles'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { Help } from '../components/Help'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { useStyle } from '../settings'
import { AXES } from '../core/rates'
import type { RatesStart } from './Rates'

const W = 400, H = 210, PAD = 30

/** °/s against stick deflection 0..1, current (dashed) and the style's proposal (solid), roll/pitch and yaw. */
function RateChart({ current, target }: { current: Rates | null; target: Rates }) {
  const curves: { r: AxisRate; color: string; dash?: string }[] = [
    ...(current ? [{ r: current.roll, color: '#8aa0b4', dash: '5 4' }, { r: current.yaw, color: '#8aa0b4', dash: '2 4' }] : []),
    { r: target.roll, color: 'var(--accent)' },
    { r: target.yaw, color: '#ffd27a' },
  ]
  const top = Math.max(...curves.map((c) => c.r.max), 200)
  const x = (s: number) => PAD + s * (W - PAD - 10)
  const y = (v: number) => H - PAD - (v / top) * (H - PAD - 10)
  const path = (r: AxisRate) => Array.from({ length: 41 }, (_, i) => i / 40).map((s, i) => `${i ? 'L' : 'M'}${x(s).toFixed(1)},${y(actualRate(r, s)).toFixed(1)}`).join(' ')
  const grid = [0, 0.25, 0.5, 0.75, 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="rate-chart" role="img">
      {grid.map((g) => <line key={`x${g}`} x1={x(g)} x2={x(g)} y1={10} y2={H - PAD} className="grid" />)}
      {grid.map((g) => <line key={`y${g}`} x1={PAD} x2={W - 10} y1={y(top * g)} y2={y(top * g)} className="grid" />)}
      {grid.map((g) => <text key={`t${g}`} x={x(g)} y={H - 12} textAnchor="middle">{Math.round(g * 100)}%</text>)}
      {[0.5, 1].map((g) => <text key={`v${g}`} x={PAD - 4} y={y(top * g) + 4} textAnchor="end">{Math.round(top * g)}</text>)}
      {curves.map((c, i) => <path key={i} d={path(c.r)} fill="none" stroke={c.color} strokeWidth={c.dash ? 1.5 : 2.5} strokeDasharray={c.dash} />)}
    </svg>
  )
}

const fmt = (r: AxisRate) => `${r.center} / ${r.max} / ${r.expo.toFixed(2)}`

export function Style({ log, onTune }: { log: FlightLog | null; onTune: (start: RatesStart) => void }) {
  const { t } = useI18n()
  const drone = useDrone()
  const info = drone.info
  const [style, choose] = useStyle(info ? { uid: info.uid, board: info.boardName } : null)
  const current = info?.rates ?? (log ? ratesFromLog(log) : null)
  const source = info?.rates ? t('style.fromFc') : current ? t('style.fromLog') : ''
  const target = style ? styleRates(style) : null
  const cli = info && target ? ratesCli(info.rates, target) : []
  const k = (s: string) => t(s as Key)

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.style')}</h1><span className="sub">{t('style.subtitle')}</span></div>
      <div className="grid">
        <div className="warn-line">{t('style.baseFirst')}</div>
        <Glass className="card" hint={info ? fill(t('style.savedFor'), { drone: info.boardName }) : t('style.savedLast')}>
          <h3>{t('style.choose')}</h3>
          {STYLE_GROUPS.map((g) => (
            <div key={g.id} className="style-group">
              {g.id !== 'simple' && <h4 className="style-group-title">{k(`style.group.${g.id}`)} <Help text={k(`style.group.${g.id}.h`)} /></h4>}
              <div className="style-tiles">
                {g.styles.map((s: StyleId) => (
                  <button key={s} className={`style-tile ${style === s ? 'on' : ''}`} onClick={() => choose(s)}>
                    <b>{k(`style.${s}`)}</b>
                    <span>{k(`style.${s}.d`)}</span>
                    <small className="style-camera">{fill(t('style.camera'), { from: STYLE_CAMERA[s][0], to: STYLE_CAMERA[s][1] })}</small>
                  </button>
                ))}
              </div>
              {g.id === 'simple' && <p className="style-pilots">{t('style.pilotsIntro')}</p>}
            </div>
          ))}
        </Glass>

        {style && target && (
          <div className="two">
            <Glass className="card" hint={[t('style.chartHint'), t('style.columns'), t('style.ratesNote')]}>
              <h3>{t('style.rates')}</h3>
              <div className="plot"><RateChart current={current} target={target} /></div>
              <table className="diff">
                <thead><tr><th>{t('style.axis')}</th><th>{source || t('style.now')}</th><th>{t('apply.new')}</th></tr></thead>
                <tbody>
                  {(['roll', 'pitch', 'yaw'] as const).map((a) => (
                    <tr key={a}><td>{a[0].toUpperCase() + a.slice(1)}</td><td>{current ? fmt(current[a]) : '—'}</td><td>{fmt(target[a])}</td></tr>
                  ))}
                </tbody>
              </table>
              {current && current.type !== 'ACTUAL' && <div className="warn-line">{fill(t('style.notActual'), { type: current.type })}</div>}
              <div className="actions">
                <button className="chip" onClick={() => onTune({ style, raw: Object.fromEntries(AXES.map((a) => [a, toCli(target[a])])) as RatesStart['raw'] })}>{t('style.tune')}</button>
              </div>
              {!info && <div className="warn-line">{t('style.connect')}</div>}
              {info && !cli.length && <div className="ok-line">{t('style.same')}</div>}
              {info && cli.length > 0 && (
                <>
                  <pre className="cli">{cli.join('\n')}</pre>
                  <ApplyPanel cli={cli} uid={info.uid} label={t('style.write')} currentTitle={t('style.now')}
                    current={info.rates ? Object.fromEntries((['roll', 'pitch', 'yaw'] as const).flatMap((a) => {
                      const c = toCli(info.rates![a])
                      return [[`${a}_rc_rate`, c.rc], [`${a}_srate`, c.srate], [`${a}_expo`, c.expo], ['rates_type', info.rates!.type]]
                    })) : undefined} />
                </>
              )}
            </Glass>

            <Glass className="card" hint={t('style.pidNote')}>
              <h3>{t('style.pidTitle')}</h3>
              <p>{Number.isFinite(STYLE_TARGETS[style].overshootLow)
                ? fill(t('style.band'), { low: STYLE_TARGETS[style].overshootLow, mod: STYLE_TARGETS[style].overshootModerate, high: STYLE_TARGETS[style].overshootHigh })
                : fill(t('style.bandNoSharpen'), { mod: STYLE_TARGETS[style].overshootModerate, high: STYLE_TARGETS[style].overshootHigh })}</p>
              <p className="note">{k(`style.${style}.pid`)}</p>
            </Glass>
          </div>
        )}
      </div>
    </div>
  )
}
