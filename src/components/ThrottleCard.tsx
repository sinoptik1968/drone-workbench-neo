import { useEffect, useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { measureHover } from '../core/hover'
import { LIMIT_TYPES, THR_DEFAULTS, THR_RANGES, throttleAt, throttleCli, throttleFromLog, type ThrottleSettings } from '../core/throttle'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { ApplyPanel } from './ApplyPanel'
import { Glass } from './Glass'

const W = 400, H = 230, PAD = 34

function ThrottleChart({ edit, now }: { edit: ThrottleSettings; now: ThrottleSettings | null }) {
  const x = (s: number) => PAD + s * (W - PAD - 10)
  const y = (v: number) => H - PAD - v * (H - PAD - 10)
  const path = (s: ThrottleSettings) => Array.from({ length: 101 }, (_, i) => i / 100).map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(throttleAt(s, v)).toFixed(1)}`).join(' ')
  const grid = [0, 0.25, 0.5, 0.75, 1]
  const mx = edit.mid / 100, my = throttleAt(edit, mx)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="rate-chart" role="img">
      {grid.map((g) => <line key={`x${g}`} x1={x(g)} x2={x(g)} y1={10} y2={H - PAD} className="grid" />)}
      {grid.map((g) => <line key={`y${g}`} x1={PAD} x2={W - 10} y1={y(g)} y2={y(g)} className="grid" />)}
      {grid.map((g) => <text key={`t${g}`} x={x(g)} y={H - 14} textAnchor="middle">{Math.round(g * 100)}%</text>)}
      {[0.25, 0.5, 0.75, 1].map((g) => <text key={`v${g}`} x={PAD - 4} y={y(g) + 4} textAnchor="end">{Math.round(g * 100)}</text>)}
      <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="rgba(255,255,255,.18)" strokeDasharray="2 4" />
      {now && <path d={path(now)} fill="none" stroke="#ffd27a" strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="5 4" />}
      <path d={path(edit)} fill="none" stroke="#ffd27a" strokeWidth={2.5} />
      {/* The hover point: stick centre setting and the throttle it gives. */}
      <line x1={x(mx)} x2={x(mx)} y1={y(my)} y2={H - PAD} stroke="var(--accent)" strokeOpacity={0.5} strokeDasharray="3 3" />
      <line x1={PAD} x2={x(mx)} y1={y(my)} y2={y(my)} stroke="var(--accent)" strokeOpacity={0.5} strokeDasharray="3 3" />
      <circle cx={x(mx)} cy={y(my)} r={5} fill="var(--accent)" />
    </svg>
  )
}

/** Slider, − / + and a number to type; values are CLI percent. */
function PctField({ label, value, range, onChange }: { label: string; value: number; range: readonly [number, number]; onChange: (v: number) => void }) {
  const [lo, hi] = range
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const set = (v: number) => onChange(Math.min(hi, Math.max(lo, Math.round(v))))
  const commit = () => { const v = Number(text.replace(',', '.')); if (Number.isFinite(v)) set(v); else setText(String(value)) }
  return (
    <div className="rate-field">
      <span>{label}</span>
      <button className="chip" onClick={() => set(value - 1)} disabled={value <= lo}>−</button>
      <input type="range" min={lo} max={hi} step={1} value={value} onChange={(e) => set(Number(e.target.value))} />
      <button className="chip" onClick={() => set(value + 1)} disabled={value >= hi}>+</button>
      <input className="rate-num" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)}
        onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
    </div>
  )
}

/** «Газ» card of the Rates page: throttle centre, hover point, expo and limit, written like the rates. */
export function ThrottleCard({ log }: { log: FlightLog | null }) {
  const { t } = useI18n()
  const info = useDrone().info
  const now = info?.throttle ?? (log ? throttleFromLog(log) : null)
  const start = now ?? THR_DEFAULTS
  const [edit, setEdit] = useState<ThrottleSettings>(start)
  const key = `${info?.uid ?? ''}:${log?.index ?? ''}:${JSON.stringify(now)}`
  useEffect(() => setEdit(start), [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // Hover throttle measured from a flight with the barometer (the «Высота» tab does the same).
  const measured = useMemo(() => (log ? measureHover(log) : null), [log])
  const fromLog = measured?.verdict === 'ok' ? Math.round((measured.throttle - 1000) / 10) : null

  const change = (k: keyof ThrottleSettings, v: number | string) => setEdit((e) => ({ ...e, [k]: v }))
  // Without a drone or a log the defaults stand in for «now», so untouched sliders propose nothing.
  const cli = throttleCli(now ?? THR_DEFAULTS, edit)
  const changed = cli.length > 0
  const current = now ? { thr_mid: now.mid, thr_expo: now.expo, ...(now.hover !== null ? { thr_hover: now.hover } : {}), throttle_limit_type: now.limitType, throttle_limit_percent: now.limitPct } : undefined
  const atCentre = Math.round(throttleAt(edit, edit.mid / 100) * 100)
  const atFull = Math.round(throttleAt(edit, 1) * 100)

  return (
    <Glass className="card" hint={t(edit.hover === null ? 'thr.help.old' : 'thr.help')}>
      <h3>{t('thr.title')}</h3>
      <span className="note small">
        {info?.throttle ? fill(t('thr.fromFc'), { board: info.boardName }) : now ? t('thr.fromLog') : t('rt.noSource')}
      </span>
      <div className="two">
        <div>
          <div className="rate-axis">
            <PctField label={t('thr.mid')} value={edit.mid} range={THR_RANGES.mid} onChange={(v) => change('mid', v)} />
            {edit.hover !== null && <PctField label={t('thr.hover')} value={edit.hover} range={THR_RANGES.hover} onChange={(v) => change('hover', v)} />}
            <PctField label={t('thr.expo')} value={edit.expo} range={THR_RANGES.expo} onChange={(v) => change('expo', v)} />
            {edit.hover !== null && fromLog !== null && fromLog !== edit.hover && (
              <button className="chip" onClick={() => change('hover', Math.min(THR_RANGES.hover[1], Math.max(THR_RANGES.hover[0], fromLog)))}>
                {fill(t('thr.hoverFromLog'), { v: fromLog })}
              </button>
            )}
          </div>
          <div className="rate-axis">
            <b>{t('thr.limit')}</b>
            <div className="chips">
              {LIMIT_TYPES.map((tp) => <button key={tp} className={`chip ${edit.limitType === tp ? 'on' : ''}`} onClick={() => change('limitType', tp)}>{t(`thr.limit.${tp}` as Key)}</button>)}
            </div>
            {edit.limitType !== 'OFF' && <PctField label={t('thr.limitPct')} value={edit.limitPct} range={THR_RANGES.limitPct} onChange={(v) => change('limitPct', v)} />}
          </div>
          <button className="chip" onClick={() => setEdit(start)} disabled={!changed}>{t('rt.reset')}</button>
        </div>
        <div>
          <div className="plot"><ThrottleChart edit={edit} now={now} /></div>
          <p className="note small">{fill(t('thr.chart'), { mid: edit.mid, at: atCentre, full: atFull })}</p>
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
  )
}
