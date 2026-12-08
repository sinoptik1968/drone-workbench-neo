import { useEffect, useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { AXES, convert, DEFAULTS, EDIT_TYPES, editCli, isEditType, maxRate, RANGES, rateAt, rawOf, type EditType, type RateAxis, type RawAxis, type RawRates } from '../core/rates'
import { ratesFromLog, type StyleId } from '../core/styles'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { ThrottleCard } from '../components/ThrottleCard'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'

const W = 400, H = 230, PAD = 34
const COLOR: Record<RateAxis, string> = { roll: 'var(--accent)', pitch: '#5aa9ff', yaw: '#ffd27a' }

/** How a CLI number is shown and typed: ACTUAL in °/s, BETAFLIGHT as Configurator's 0.00 numbers. */
const SHOW: Record<EditType, Record<keyof RawAxis, { scale: number; digits: number }>> = {
  ACTUAL: { rc: { scale: 10, digits: 0 }, srate: { scale: 10, digits: 0 }, expo: { scale: 0.01, digits: 2 } },
  BETAFLIGHT: { rc: { scale: 0.01, digits: 2 }, srate: { scale: 0.01, digits: 2 }, expo: { scale: 0.01, digits: 2 } },
}
const shown = (type: EditType, k: keyof RawAxis, raw: number) => (raw * SHOW[type][k].scale).toFixed(SHOW[type][k].digits)

function RateChart({ type, edit, nowType, now, axes }: { type: EditType; edit: RawRates; nowType: EditType | null; now: RawRates | null; axes: RateAxis[] }) {
  const top = Math.max(200, ...axes.map((a) => maxRate(type, edit[a])), ...(now && nowType ? axes.map((a) => maxRate(nowType, now[a])) : []))
  const x = (s: number) => PAD + s * (W - PAD - 10)
  const y = (v: number) => H - PAD - (v / top) * (H - PAD - 10)
  const path = (t: EditType, r: RawAxis) => Array.from({ length: 41 }, (_, i) => i / 40).map((s, i) => `${i ? 'L' : 'M'}${x(s).toFixed(1)},${y(rateAt(t, r, s)).toFixed(1)}`).join(' ')
  const grid = [0, 0.25, 0.5, 0.75, 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="rate-chart" role="img">
      {grid.map((g) => <line key={`x${g}`} x1={x(g)} x2={x(g)} y1={10} y2={H - PAD} className="grid" />)}
      {grid.map((g) => <line key={`y${g}`} x1={PAD} x2={W - 10} y1={y(top * g)} y2={y(top * g)} className="grid" />)}
      {grid.map((g) => <text key={`t${g}`} x={x(g)} y={H - 14} textAnchor="middle">{Math.round(g * 100)}%</text>)}
      {[0.25, 0.5, 0.75, 1].map((g) => <text key={`v${g}`} x={PAD - 4} y={y(top * g) + 4} textAnchor="end">{Math.round(top * g)}</text>)}
      {now && nowType && axes.map((a) => <path key={`n${a}`} d={path(nowType, now[a])} fill="none" stroke={COLOR[a]} strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="5 4" />)}
      {axes.map((a) => <path key={a} d={path(type, edit[a])} fill="none" stroke={COLOR[a]} strokeWidth={2.5} />)}
    </svg>
  )
}

/** Slider, a number to type, and − / + : the value is the CLI number, the pilot sees Configurator's units. */
function Field({ label, type, k, value, onChange }: { label: string; type: EditType; k: keyof RawAxis; value: number; onChange: (v: number) => void }) {
  const [lo, hi] = RANGES[type][k]
  const [text, setText] = useState(shown(type, k, value))
  useEffect(() => setText(shown(type, k, value)), [type, k, value])
  const set = (raw: number) => onChange(Math.min(hi, Math.max(lo, Math.round(raw))))
  const commit = () => {
    const v = Number(text.replace(',', '.'))
    if (Number.isFinite(v)) set(v / SHOW[type][k].scale)
    else setText(shown(type, k, value))
  }
  return (
    <div className="rate-field">
      <span>{label}</span>
      <button className="chip" onClick={() => set(value - 1)} disabled={value <= lo}>−</button>
      <input type="range" min={lo} max={hi} step={1} value={value} onChange={(e) => set(Number(e.target.value))} />
      <button className="chip" onClick={() => set(value + 1)} disabled={value >= hi}>+</button>
      <input className="rate-num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)}
        onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
    </div>
  )
}

/** A flight style's rates as the editor's starting point (ACTUAL, CLI numbers). */
export interface RatesStart { style: StyleId; raw: RawRates }

export function Rates({ log, start: fromStyle = null }: { log: FlightLog | null; start?: RatesStart | null }) {
  const { t } = useI18n()
  const drone = useDrone()
  const info = drone.info
  const source = info?.rates ?? (log ? ratesFromLog(log) : null)
  const nowType = source && isEditType(source.type) ? source.type : null
  const now = useMemo(() => (source && nowType ? rawOf(source) : null), [source, nowType])
  const startType: EditType = nowType ?? 'ACTUAL'
  const start = now ?? DEFAULTS[startType]

  const [type, setType] = useState<EditType>(startType)
  const [edit, setEdit] = useState<RawRates>(start)
  const [linked, setLinked] = useState(true)
  const [styleStart, setStyleStart] = useState<StyleId | null>(null)
  // New drone or new log: start again from its values.
  const key = `${info?.uid ?? ''}:${log?.index ?? ''}:${JSON.stringify(now)}:${nowType}`
  useEffect(() => {
    setType(startType); setEdit(start); setStyleStart(null)
    setLinked(start.roll.rc === start.pitch.rc && start.roll.srate === start.pitch.srate && start.roll.expo === start.pitch.expo)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // From «Flight style»: its rates are the start, the pilot fine-tunes them; the drone's own stay as «now».
  useEffect(() => {
    if (!fromStyle) return
    setType('ACTUAL'); setEdit(fromStyle.raw); setStyleStart(fromStyle.style)
    setLinked(fromStyle.raw.roll.rc === fromStyle.raw.pitch.rc && fromStyle.raw.roll.srate === fromStyle.raw.pitch.srate && fromStyle.raw.roll.expo === fromStyle.raw.pitch.expo)
  }, [fromStyle]) // eslint-disable-line react-hooks/exhaustive-deps

  const switchType = (to: EditType) => {
    if (to === type) return
    // Back to the type on the drone: its own numbers; otherwise the closest curve of the new type.
    setEdit(to === nowType && now ? now : convert(type, edit, to)); setType(to)
  }
  const change = (axis: RateAxis, k: keyof RawAxis, v: number) => setEdit((e) => {
    const next = { ...e, [axis]: { ...e[axis], [k]: v } }
    if (linked && axis !== 'yaw') next[axis === 'roll' ? 'pitch' : 'roll'] = next[axis]
    return next
  })
  const reset = () => { setType(startType); setEdit(start); setStyleStart(null) }

  const rows: RateAxis[] = linked ? ['roll', 'yaw'] : [...AXES]
  // Without a drone or a log the defaults stand in for "now", so untouched sliders propose nothing.
  const cli = source ? editCli(source.type, now, type, edit) : editCli(startType, start, type, edit)
  const changed = cli.length > 0
  const current = info?.rates ? Object.fromEntries([['rates_type', info.rates.type], ...AXES.flatMap((a) => {
    const r = rawOf(info.rates!)[a]
    return [[`${a}_rc_rate`, r.rc], [`${a}_srate`, r.srate], [`${a}_expo`, r.expo]]
  })]) : undefined
  const names = (k: keyof RawAxis) => t(`rt.${type}.${k}` as Key)
  const axisName = (a: RateAxis) => (linked && a === 'roll' ? t('rt.rollPitch') : t(`chat.axis.${a}` as Key))

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.rates')}</h1><span className="sub">{t('rt.subtitle')}</span></div>
      <div className="grid">
        <Glass className="card" hint={t('rt.chart')}>
          <div className="rate-top">
            <span className="note small">
              {info?.rates ? fill(t('rt.fromFc'), { board: info.boardName, type: info.rates.type }) : source ? fill(t('rt.fromLog'), { type: source.type }) : t('rt.noSource')}
            </span>
            <div className="chips">
              {EDIT_TYPES.map((tp) => <button key={tp} className={`chip ${type === tp ? 'on' : ''}`} onClick={() => switchType(tp)}>{tp}</button>)}
            </div>
          </div>
          {styleStart && <div className="ok-line">{fill(t('rt.fromStyle'), { style: t(`style.${styleStart}` as Key) })}</div>}
          {source && !nowType && <div className="warn-line">{fill(t('rt.otherType'), { type: source.type })}</div>}
          {nowType && type !== nowType && <div className="warn-line">{fill(t('rt.converted'), { from: nowType, to: type })}</div>}

          <div className="two">
            <div>
              <label className="rate-link"><input type="checkbox" checked={linked} onChange={(e) => {
                setLinked(e.target.checked)
                if (e.target.checked) setEdit((x) => ({ ...x, pitch: x.roll }))
              }} />{t('rt.link')}</label>
              {rows.map((a) => (
                <div key={a} className="rate-axis">
                  <b style={{ color: COLOR[a] }}>{axisName(a)}</b>
                  <span className="note small">{fill(t('rt.max'), { v: maxRate(type, edit[a]) })}</span>
                  {(['rc', 'srate', 'expo'] as const).map((k) => (
                    <Field key={k} label={names(k)} type={type} k={k} value={edit[a][k]} onChange={(v) => change(a, k, v)} />
                  ))}
                </div>
              ))}
              <button className="chip" onClick={reset} disabled={!changed && type === startType}>{t('rt.reset')}</button>
            </div>
            <div>
              <div className="plot"><RateChart type={type} edit={edit} nowType={nowType} now={now} axes={linked ? ['roll', 'yaw'] : [...AXES]} /></div>
            </div>
          </div>

          {changed && (
            <>
              <pre className="cli">{cli.filter((l) => l !== 'save').join('\n')}</pre>
              {info ? <ApplyPanel key={cli.join('|')} cli={cli} uid={info.uid} current={current} currentTitle={t('style.now')} label={t('style.write')} />
                : <div className="warn-line">{t('rt.connect')}</div>}
            </>
          )}
        </Glass>
        <ThrottleCard log={log} />
      </div>
    </div>
  )
}
