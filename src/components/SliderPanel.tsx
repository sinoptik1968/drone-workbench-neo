import { useState } from 'react'
import { ALLOWED, SIMPLIFIED_APPLY } from '../core/cli'
import type { Sliders } from '../core/fc'
import { useDrone } from '../drone'
import { useI18n } from '../i18n'
import { ApplyPanel } from './ApplyPanel'
import { Glass } from './Glass'

/** The Configurator moves sliders in steps of 0.05 (5 here). */
const STEP = 5

function Row({ label, value, was, name, onChange }: { label: string; value: number; was: number; name: string; onChange: (v: number) => void }) {
  const [min, max] = ALLOWED[name]
  return (
    <div className="slider-row">
      <span>{label}</span>
      <button className="chip" disabled={value - STEP < min} onClick={() => onChange(value - STEP)}>−</button>
      <div className="bar"><i style={{ width: `${(value / max) * 100}%` }} /></div>
      <button className="chip" disabled={value + STEP > max} onClick={() => onChange(value + STEP)}>+</button>
      <b>{(value / 100).toFixed(2)}{value !== was ? ` ← ${(was / 100).toFixed(2)}` : ''}</b>
    </div>
  )
}

/** Turns Betaflight's PID sliders on or off and moves the D and P&I sliders, through the guarded apply path. */
export function SliderPanel() {
  const { t } = useI18n()
  const { info } = useDrone()
  const s = info!.sliders!
  const [d, setD] = useState(s.d)
  const [pi, setPi] = useState(s.pi)
  const [seen, setSeen] = useState<Sliders>(s)
  const [pending, setPending] = useState<{ cli: string[]; label: string } | null>(null)
  // After a write the FC is read again; show what it has now.
  if (seen !== s) { setSeen(s); setD(s.d); setPi(s.pi) }

  const on = s.mode !== 'OFF'
  const moved = d !== s.d || pi !== s.pi
  const writeSliders = () => setPending({
    label: t('sl.write'),
    cli: [...(d !== s.d ? [`set simplified_d_gain = ${d}`] : []), ...(pi !== s.pi ? [`set simplified_pi_gain = ${pi}`] : []), SIMPLIFIED_APPLY, 'save'],
  })

  return (
    <Glass className="card" hint={(s.gyroFilter || s.dtermFilter) && t('sl.filtersToo')}>
      <h3>{t('sl.title')}<span className="chip on" style={{ cursor: 'default' }}>{on ? s.mode : 'OFF'}</span></h3>
      {!on && (
        <>
          <p className="note">{t('sl.offText')}</p>
          {!pending && <div className="actions"><button className="btn" onClick={() => setPending({ label: t('sl.enable'), cli: ['set simplified_pids_mode = RPY', SIMPLIFIED_APPLY, 'save'] })}>{t('sl.enable')}</button></div>}
        </>
      )}
      {on && (
        <>
          <p className="note">{t('sl.onText')}</p>
          <Row label={t('sl.d')} value={d} was={s.d} name="simplified_d_gain" onChange={(v) => { setD(v); setPending(null) }} />
          <Row label={t('sl.pi')} value={pi} was={s.pi} name="simplified_pi_gain" onChange={(v) => { setPi(v); setPending(null) }} />
          {!pending && (
            <div className="actions">
              <button className="btn" disabled={!moved} onClick={writeSliders}>{t('sl.write')}</button>
              <button className="chip" onClick={() => setPending({ label: t('sl.disable'), cli: ['set simplified_pids_mode = OFF', 'save'] })}>{t('sl.disable')}</button>
            </div>
          )}
        </>
      )}
      {pending && (
        <>
          <ApplyPanel key={pending.cli.join('|')} cli={pending.cli} uid={info!.uid} label={pending.label}
            current={{ simplified_pids_mode: s.mode, simplified_d_gain: s.d, simplified_pi_gain: s.pi }} currentTitle={t('sl.nowOnDrone')} />
          <div className="actions"><button className="chip" onClick={() => setPending(null)}>{t('sl.close')}</button></div>
        </>
      )}
    </Glass>
  )
}
