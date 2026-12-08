import { useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import type { FcInfo } from '../core/fc'
import { autoFill, clean, GROUPS, takeOffWeight, type Passport, type PassportKey } from '../core/passport'
import { parseDescription } from '../core/passportText'
import { STYLE_GROUPS, type StyleId } from '../core/styles'
import { folder } from '../history'
import { fill, useI18n, type Key } from '../i18n'
import { usePassport, useStyle, useUsePassport } from '../settings'
import { Glass } from './Glass'
import { micAvailable, MicInput } from './MicInput'

type Draft = Record<PassportKey, string>

const num = (v: number | undefined, unit = '') => (v === undefined ? '' : `${v}${unit}`)

/**
 * Name, build data and purpose of a drone (connected, or from «My drones»); empty fields start from what the FC
 * or the log reports.
 */
export function PassportCard({ drone, info = null, log, held = false }: { drone: { uid: string; board: string }; info?: FcInfo | null; log: FlightLog | null; held?: boolean }) {
  const { t } = useI18n()
  const k = (s: string) => t(s as Key)
  const [card, save] = usePassport(drone)
  const [style, chooseStyle] = useStyle(drone)
  const [use, setUse] = useUsePassport()
  const [draft, setDraft] = useState<{ name: string; fields: Partial<Draft>; style: StyleId | '' } | null>(null)
  const [msg, setMsg] = useState('')
  const [said, setSaid] = useState('')
  const [heard, setHeard] = useState('')
  const auto = autoFill(info, log)
  const p: Passport = card?.passport ?? {}
  const defaultName = `${drone.board} ${drone.uid.slice(-6)}`

  const edit = () => {
    const fields: Partial<Draft> = {}
    for (const g of GROUPS) for (const f of g.fields) {
      const v = p[f.key] ?? auto[f.key]?.value
      if (v !== undefined) fields[f.key] = String(v)
    }
    if (p.notes) fields.notes = p.notes
    setDraft({ name: card?.name ?? '', fields, style: style ?? '' })
    setMsg(''); setSaid(''); setHeard('')
  }

  /** Spoken or typed description → form fields; the pilot checks them before saving. */
  const understand = () => {
    if (!draft) return
    const found = clean(parseDescription(said) as Record<string, unknown>)
    const n = Object.keys(found).length
    setDraft({ ...draft, fields: { ...draft.fields, ...Object.fromEntries(Object.entries(found).map(([key, v]) => [key, String(v)])) } })
    setHeard(n ? fill(t('pass.parsed'), { n }) : t('pass.parsedNone'))
  }

  const submit = async () => {
    if (!draft) return
    try {
      await save({ name: draft.name, passport: draft.fields as Passport })
      if (draft.style) chooseStyle(draft.style)
      setDraft(null); setMsg(t('pass.saved'))
    } catch (e) {
      setMsg(fill(t('pass.error'), { msg: e instanceof Error ? e.message : String(e) }))
    }
  }

  const auw = takeOffWeight(p)
  const size = p.propInch ?? p.frameInch
  const lines = [
    [t('pass.g.frame'), [num(p.frameInch, '"'), p.frameModel, p.cameraAngle !== undefined ? `${t('pass.f.cameraAngle')} ${p.cameraAngle}°` : ''].filter(Boolean).join(' · ')],
    [t('pass.g.props'), [p.propInch && p.propPitch ? `${p.propInch}×${p.propPitch}` : num(p.propInch, '"'), p.propBlades ? `${p.propBlades} ${t('pass.blades')}` : '', p.propModel].filter(Boolean).join(' · ')],
    [t('pass.g.motors'), [p.motorSize, num(p.motorKv, ' KV'), p.motorBrand, p.motorPoles ? `${p.motorPoles} ${t('drone.poles')}` : ''].filter(Boolean).join(' · ')],
    [t('pass.g.battery'), [num(p.cells, 'S'), p.chemistry ? k(`bat.chem.${p.chemistry}`) : '', num(p.batteryMah, ` ${t('pass.mah')}`)].filter(Boolean).join(' · ')],
    [t('pass.g.weight'), [p.weightDry ? `${t('pass.f.weightDry')} ${p.weightDry}` : '', p.weightBattery ? `${t('pass.f.weightBattery')} ${p.weightBattery}` : '', auw ? fill(t('pass.auw'), { g: auw }) : ''].filter(Boolean).join(' · ')],
    [t('pass.purpose'), style ? k(`style.${style}`) : ''],
  ].filter(([, v]) => v)

  return (
    <Glass className="card passport" hint={t('pass.why')}>
      <h3>{t('pass.title')}{card?.name ? ` · ${card.name}` : ''}
        {!draft && <button className="chip" onClick={edit}>{card ? t('pass.edit') : t('pass.fill')}</button>}
      </h3>

      {!draft && (lines.length
        ? lines.map(([label, value]) => <div className="kv" key={label}><span>{label}</span><b>{value}</b></div>)
        : <p className="note">{t('pass.empty')}</p>)}
      {!draft && p.notes && <p className="note small">{p.notes}</p>}
      {held && <p className="note small">{t('pass.held')}</p>}
      {!draft && card && (
        <div className="pass-use">
          <button className={`chip ${use ? 'on' : ''}`} onClick={() => setUse(!use)}>{use ? '✓ ' : ''}{t('pass.use')}</button>
          <span className="note small">{!use ? t('pass.useOff') : size ? fill(t('pass.useNote'), { size }) : t('pass.useNoSize')}</span>
        </div>
      )}

      {draft && (
        <div className="pass-form">
          <div className="pass-say">
            <span>{t('pass.say')}</span>
            <MicInput multiline className="note-input" rows={3} value={said} placeholder={t('pass.sayExample')} onChange={setSaid} />
            <div className="actions">
              <button className="btn" disabled={!said.trim()} onClick={understand}>{t('pass.parse')}</button>
              {heard && <span className="note small">{heard}</span>}
            </div>
            <small>{micAvailable ? t('pass.sayHintMic') : t('pass.sayHint')}</small>
          </div>
          <label className="pass-name">
            <span>{t('pass.name')}</span>
            <MicInput value={draft.name} placeholder={defaultName} onChange={(v) => setDraft({ ...draft, name: v })} />
            <small>{folder ? t('pass.nameFolder') : t('pass.nameLocal')}</small>
          </label>
          {GROUPS.map((g) => (
            <fieldset key={g.id}>
              <legend>{k(`pass.g.${g.id}`)}</legend>
              {g.fields.map((f) => (
                <label key={f.key}>
                  <span>{k(`pass.f.${f.key}`)}{f.unit ? ` (${f.unit})` : ''}</span>
                  {f.kind === 'choice' ? (
                    <select value={draft.fields[f.key] ?? ''} onChange={(e) => setDraft({ ...draft, fields: { ...draft.fields, [f.key]: e.target.value } })}>
                      <option value="">—</option>
                      {f.options!.map((o) => <option key={o} value={o}>{k(`bat.chem.${o}`)}</option>)}
                    </select>
                  ) : (
                    <MicInput inputMode={f.kind === 'num' ? 'decimal' : 'text'} value={draft.fields[f.key] ?? ''}
                      onChange={(v) => setDraft({ ...draft, fields: { ...draft.fields, [f.key]: v } })} />
                  )}
                  {auto[f.key] && <small>{fill(t(auto[f.key]!.from === 'fc' ? 'pass.fromFc' : 'pass.fromLog'), { v: auto[f.key]!.value })}</small>}
                </label>
              ))}
            </fieldset>
          ))}
          <fieldset>
            <legend>{t('pass.purpose')}</legend>
            <label>
              <select value={draft.style} onChange={(e) => setDraft({ ...draft, style: e.target.value as StyleId | '' })}>
                <option value="">{t('pass.noPurpose')}</option>
                {STYLE_GROUPS.map((g) => <optgroup key={g.id} label={k(`style.group.${g.id}`)}>{g.styles.map((s) => <option key={s} value={s}>{k(`style.${s}`)}</option>)}</optgroup>)}
              </select>
            </label>
          </fieldset>
          <MicInput multiline className="note-input" rows={2} placeholder={t('pass.notes')} value={draft.fields.notes ?? ''}
            onChange={(v) => setDraft({ ...draft, fields: { ...draft.fields, notes: v } })} />
          <div className="actions">
            <button className="btn" onClick={() => void submit()}>{t('pass.save')}</button>
            <button className="chip" onClick={() => setDraft(null)}>{t('pass.cancel')}</button>
          </div>
        </div>
      )}
      {msg && <div className={msg === t('pass.saved') ? 'ok-line' : 'error'}>{msg}</div>}
    </Glass>
  )
}
