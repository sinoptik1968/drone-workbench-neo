import { useEffect, useMemo, useState } from 'react'
import { isDamaged, type FlightLog } from '../core/blackbox'
import {
  availabilityFromFc, availabilityFromLog, BB_FIELDS, FIELD_INFO, GOOD_HZ, logRateHz, minutesLeft, missingUses, nowFromFc, nowFromLog, presetFields, rateVerdict,
  recommendedRate, SAMPLE_RATES, setupCli, type BbField, type FieldState,
} from '../core/blackboxSetup'
import { blackboxStorage } from '../core/fc'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { Help } from '../components/Help'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'


const khz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz % 1000 ? 1 : 0)} kHz` : `${hz} Hz`)

/** Gaps in the time column longer than three frames: frames the card could not write. */
function gapShare(log: FlightLog): number {
  const t = log.columns.time
  if (!t || t.length < 2 || !(log.sampleRateHz > 0)) return 0
  const dt = 1e6 / log.sampleRateHz
  let lost = 0
  for (let i = 1; i < t.length; i++) { const g = t[i] - t[i - 1]; if (g > dt * 3) lost += g / dt - 1 }
  return lost / (t.length + lost)
}

type Preset = 'basic' | 'all' | 'custom'

export function Blackbox({ log }: { log: FlightLog | null }) {
  const { t } = useI18n()
  const info = useDrone().info
  const now = useMemo(() => (info ? nowFromFc(info) : log ? nowFromLog(log) : null), [info, log])
  const storage = info ? blackboxStorage(info) : null
  // What this drone has: from the connected FC, else from the open log.
  const avail = useMemo(() => (info ? availabilityFromFc(info) : log ? availabilityFromLog(log) : {}), [info, log])

  const rec = now ? recommendedRate(now.pidHz, now.target) : null
  const [rate, setRate] = useState<number | null>(now?.sampleRate ?? null)
  const [fields, setFields] = useState<FieldState>(now?.fields ?? {})
  const [preset, setPreset] = useState<Preset>('custom')
  const key = JSON.stringify(now)
  useEffect(() => { setRate(now?.sampleRate ?? null); setFields(now?.fields ?? {}); setPreset('custom') }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (p: Preset) => { setPreset(p); if (p !== 'custom' && now?.fields) setFields(presetFields(p, now.fields, avail)) }
  const toggle = (f: BbField) => { setPreset('custom'); setFields((x) => ({ ...x, [f]: !x[f] })) }

  const cli = now ? setupCli(now, { sampleRate: rate, fields }, avail) : []
  const current = now ? {
    ...(now.sampleRate !== null ? { blackbox_sample_rate: SAMPLE_RATES[now.sampleRate] } : {}),
    ...Object.fromEntries(BB_FIELDS.filter((f) => now.fields?.[f] !== undefined).map((f) => [`blackbox_disable_${FIELD_INFO[f].cli}`, now.fields![f] ? 'OFF' : 'ON'])),
  } : undefined

  const hz = now && rate !== null ? logRateHz(now.pidHz, rate) : null
  const verdict = hz !== null && now ? rateVerdict(hz, now.target) : null
  const missing = missingUses(fields, avail)
  const absent = BB_FIELDS.filter((f) => fields[f] !== undefined && avail[f] === 'no')
  const freeBytes = storage?.kind === 'flash' ? storage.totalBytes - storage.usedBytes : storage?.kind === 'sdcard' ? (storage.totalKb - storage.usedKb) * 1024 : null

  // The loaded log: did the card keep up?
  const corrupt = log ? (log.corruptShare ?? 0) : null
  const gaps = log ? gapShare(log) : null
  const recOk = log ? !isDamaged(log) && (gaps ?? 0) < 0.01 : null

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.blackbox')}</h1><span className="sub">{t('bbs.subtitle')}</span></div>
      <div className="grid">
        {!now && <Glass className="card"><p>{t('bbs.noSource')}</p></Glass>}

        {now && (
          <Glass className="card">
            <h3>{t('bbs.now')}</h3>
            <span className="note small">{info ? fill(t('bbs.fromFc'), { board: info.boardName }) : t('bbs.fromLog')}</span>
            <div className="kv"><span>{t('bbs.device')} <Help text={t('bbs.device.h')} /></span>
              <b>{info?.blackbox ? t(`bbs.dev.${info.blackbox.device}` as Key) : '—'}{freeBytes !== null && hz ? ` · ${fill(t('bbs.minutes'), { m: Math.floor(minutesLeft(freeBytes, hz)) })}` : ''}</b></div>
            <div className="kv"><span>{t('bbs.pidLoop')} <Help text={t('bbs.pidLoop.h')} /></span><b>{khz(now.pidHz)}</b></div>
            <div className="kv"><span>{t('bbs.rate')} <Help text={t('bbs.rate.h')} /></span>
              <b>{now.sampleRate !== null ? `${SAMPLE_RATES[now.sampleRate]} → ${khz(logRateHz(now.pidHz, now.sampleRate))}` : '—'}</b></div>
            {now.target && <div className="kv"><span>{t('bbs.mcu')} <Help text={t('bbs.mcu.h')} /></span><b>{now.target}</b></div>}
            {log && corrupt !== null && gaps !== null && (
              <div className={recOk ? 'ok-line' : 'warn-line'}>
                {fill(t(recOk ? 'bbs.logOk' : 'bbs.logBad'), { c: (corrupt * 100).toFixed(1), g: (gaps * 100).toFixed(1), rate: khz(Math.round(log.sampleRateHz)) })}
              </div>
            )}
          </Glass>
        )}

        {now && (
          <Glass className="card">
            <h3>{t('bbs.rateTitle')} <Help text={t('bbs.rateTitle.h')} /></h3>
            <div className="chips">
              {SAMPLE_RATES.map((r, i) => (
                <button key={r} className={`chip ${rate === i ? 'on' : ''}`} onClick={() => setRate(i)}>
                  {r} · {khz(logRateHz(now.pidHz, i))}{rec === i ? ' ★' : ''}
                </button>
              ))}
            </div>
            {verdict && hz !== null && (
              <div className={verdict === 'ok' ? 'ok-line' : 'warn-line'}>
                {fill(t(`bbs.v.${verdict}` as Key), { hz: khz(hz), good: khz(GOOD_HZ), mcu: now.target || '—' })}
              </div>
            )}
            {rec !== null && <p className="note small">{fill(t('bbs.recommend'), { r: SAMPLE_RATES[rec], hz: khz(logRateHz(now.pidHz, rec)) })}</p>}
          </Glass>
        )}

        {now && (
          <Glass className="card">
            <h3>{t('bbs.fields')}</h3>
            {!now.fields ? <p className="note">{t('bbs.fieldsUnknown')}</p> : (
              <>
                <div className="chips">
                  {(['basic', 'all', 'custom'] as const).map((p) => (
                    <button key={p} className={`chip ${preset === p ? 'on' : ''}`} onClick={() => choose(p)}>{t(`bbs.p.${p}` as Key)}</button>
                  ))}
                  <Help text={t('bbs.presets.h')} />
                </div>
                <div className="bb-fields">
                  {BB_FIELDS.filter((f) => fields[f] !== undefined && avail[f] !== 'no').map((f) => {
                    const fi = FIELD_INFO[f]
                    // Unknown whether this build has the group: kept on rather than risk a rejected command.
                    const locked = !!fi.maybeMissing && now.fields![f] === true && avail[f] !== 'yes'
                    return (
                      <label key={f} className={`bb-field ${fields[f] ? 'on' : ''}`}>
                        <input type="checkbox" checked={!!fields[f]} disabled={locked} onChange={() => toggle(f)} />
                        <span className="bb-name">{t(`bbs.f.${f}` as Key)}{locked && <small className="bb-locked">{t('bbs.lockedShort')}</small>}</span>
                        <span className="bb-uses">{fi.uses.map((u) => <i key={u} className={`bb-use u-${u}`}>{t(`bbs.u.${u}` as Key)}</i>)}</span>
                        <Help text={t(`bbs.f.${f}.h` as Key) + (locked ? ' ' + t('bbs.locked') : '')} />
                      </label>
                    )
                  })}
                </div>
                {absent.length > 0 && (
                  <p className="note small">{fill(t('bbs.absent'), { what: absent.map((f) => t(`bbs.f.${f}` as Key)).join(', ') })}</p>
                )}
                {missing.length > 0
                  ? <div className="warn-line">{fill(t('bbs.missing'), { what: missing.map((u) => t(`bbs.u.${u}` as Key)).join(', ') })}</div>
                  : <div className="ok-line">{t('bbs.complete')}</div>}
              </>
            )}
          </Glass>
        )}

        {now && cli.length > 0 && (
          <Glass className="card" hint={t('bbs.writeNote')}>
            <h3>{t('bbs.write')}</h3>
            <pre className="cli">{cli.filter((l) => l !== 'save').join('\n')}</pre>
            {info ? <ApplyPanel key={cli.join('|')} cli={cli} uid={info.uid} current={current} currentTitle={t('style.now')} label={t('style.write')} />
              : <div className="warn-line">{t('rt.connect')}</div>}
          </Glass>
        )}
      </div>
    </div>
  )
}
