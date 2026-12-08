import { useEffect, useMemo, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { batteryFromLog, CHEMISTRIES, currentScale, readBattery, readBatteryState, THRESHOLDS, thresholdPlan, voltageScale, type BatteryInfo, type BatteryState, type Chemistry } from '../core/battery'
import type { FcInfo } from '../core/fc'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { usePassport } from '../settings'
import { ApplyPanel } from './ApplyPanel'
import { Glass } from './Glass'

const v2 = (cv: number) => (cv / 100).toFixed(2)
const parseNum = (s: string) => Number(s.replace(',', '.').trim())

/**
 * Battery of the connected drone: cell limits for the battery type, voltage calibration against a multimeter,
 * current calibration against the charger. Reads over MSP; every change goes through ApplyPanel («yes» first).
 */
export function BatteryCard({ info, log }: { info: FcInfo; log: FlightLog | null }) {
  const { t } = useI18n()
  const k = (s: string) => t(s as Key)
  const { client } = useDrone()
  const drone = { uid: info.uid, board: info.boardName }
  const [card, savePassport] = usePassport(drone)
  const [bat, setBat] = useState<BatteryInfo | null>(null)
  const [live, setLive] = useState<BatteryState | null>(null)
  const [calVolt, setCalVolt] = useState(false)
  const [meter, setMeter] = useState('')
  const [osdMah, setOsdMah] = useState('')
  const [chargerMah, setChargerMah] = useState('')

  useEffect(() => {
    setBat(null)
    if (!client) return
    let alive = true
    void readBattery(client).then((b) => { if (alive) setBat(b) })
    return () => { alive = false }
  }, [client, info.uid])

  // Live voltage only while calibrating: the FC is asked once a second, nothing else runs meanwhile.
  useEffect(() => {
    if (!calVolt || !client) return
    let alive = true
    const tick = async () => { const s = await readBatteryState(client); if (alive) setLive(s) }
    void tick()
    const id = setInterval(() => void tick(), 1000)
    return () => { alive = false; clearInterval(id) }
  }, [calVolt, client])

  const chemistry = card?.passport.chemistry as Chemistry | undefined
  const choose = (c: Chemistry) => void savePassport({ name: card?.name ?? '', passport: { ...(card?.passport ?? {}), chemistry: c } })

  const ownLog = log && String(log.sysConfig['Board information'] ?? '').toUpperCase().includes(info.boardName.toUpperCase()) ? log : null
  const fromLog = useMemo(() => (ownLog ? batteryFromLog(ownLog, card?.passport.cells ?? null) : null), [ownLog, card?.passport.cells])

  const cfg = bat?.config
  const plan = cfg && chemistry ? thresholdPlan(cfg, chemistry) : null
  const state = live ?? bat?.state
  const plugged = !!state && state.volts > 2
  const cellsSeen = plugged ? state!.cells : 0
  const cellsPassport = card?.passport.cells

  const realVolts = parseNum(meter)
  const newVbat = bat?.vbatScale && live && live.volts > 2 && realVolts > 0 ? voltageScale(bat.vbatScale, live.volts, realVolts) : null
  const sensor = cfg?.currentSource === 1 ? 'adc' : cfg?.currentSource === 2 ? 'virtual' : null
  const oldCur = sensor === 'adc' ? bat?.currentScales.adc : sensor === 'virtual' ? bat?.currentScales.virtual : null
  const curName = sensor === 'adc' ? 'ibata_scale' : 'ibatv_scale'
  const newCur = oldCur && parseNum(osdMah) > 0 && parseNum(chargerMah) > 0 ? currentScale(oldCur, parseNum(osdMah), parseNum(chargerMah), sensor!) : null
  const minLimit = chemistry ? THRESHOLDS[chemistry].min / 100 : cfg ? cfg.min / 100 : null

  return (
    <Glass className="card battery-card" hint={[chemistry && k(`bat.about.${chemistry}`), t('bat.volt.how'), t('bat.cur.how'), t('bat.log.note')]}>
      <h3>{t('bat.title')}{plugged && <span className="note small">{fill(t('bat.now'), { v: state!.volts.toFixed(2), s: state!.cells, a: state!.amps.toFixed(1) })}</span>}</h3>
      {!bat && <p className="note">{t('bat.reading')}</p>}

      {bat && (
        <>
          <div className="bat-row">
            <span>{t('bat.type')}</span>
            <div className="chips">
              {CHEMISTRIES.map((c) => <button key={c} className={`chip ${chemistry === c ? 'on' : ''}`} onClick={() => choose(c)}>{k(`bat.chem.${c}`)}</button>)}
            </div>
          </div>
          {!chemistry && <p className="note small">{t('bat.pickType')}</p>}

          {cfg && (
            <table className="diff hover-table">
              <thead><tr><th /><th>{t('bat.onFc')}</th>{chemistry && <th>{fill(t('bat.forType'), { type: k(`bat.chem.${chemistry}`) })}</th>}</tr></thead>
              <tbody>
                {(['min', 'warning', 'max'] as const).map((key) => (
                  <tr key={key}><td>{k(`bat.${key}`)}</td><td>{v2(cfg[key])} V</td>{chemistry && <td className={cfg[key] !== THRESHOLDS[chemistry][key] ? 'differs' : ''}>{v2(THRESHOLDS[chemistry][key])} V</td>}</tr>
                ))}
              </tbody>
            </table>
          )}
          {plan && plan.cli.length > 0 && (
            <>
              <pre className="cli">{plan.cli.filter((l) => l !== 'save').join('\n')}</pre>
              <ApplyPanel cli={plan.cli} uid={info.uid} current={plan.from} currentTitle={t('style.now')} label={t('bat.applyLimits')} />
            </>
          )}
          {plan && plan.cli.length === 0 && <div className="ok-line">{t('bat.limitsOk')}</div>}
          {cellsSeen > 0 && cellsPassport && cellsSeen !== cellsPassport && <div className="warn-line">{fill(t('bat.cellsDiffer'), { fc: cellsSeen, p: cellsPassport })}</div>}

          <h4>{t('bat.volt.t')}</h4>
          {!calVolt ? (
            <button className="chip" onClick={() => setCalVolt(true)} disabled={!bat.vbatScale}>{t('bat.volt.start')}</button>
          ) : (
            <div className="bat-cal">
              {!live || live.volts < 2 ? <div className="warn-line">{t('bat.noBattery')}</div> : (
                <>
                  <div className="kv"><span>{t('bat.volt.fc')}</span><b>{live.volts.toFixed(2)} V</b></div>
                  <label className="bat-input"><span>{t('bat.volt.meter')}</span>
                    <input inputMode="decimal" value={meter} onChange={(e) => setMeter(e.target.value)} placeholder={live.volts.toFixed(2)} />
                  </label>
                  {meter && !newVbat && <div className="warn-line">{t('bat.volt.check')}</div>}
                  {newVbat !== null && newVbat === bat.vbatScale && <div className="ok-line">{t('bat.volt.ok')}</div>}
                  {newVbat !== null && newVbat !== bat.vbatScale && (
                    <ApplyPanel key={`v${newVbat}`} cli={[`set vbat_scale = ${newVbat}`, 'save']} uid={info.uid} current={{ vbat_scale: bat.vbatScale! }} currentTitle={t('style.now')} label={t('bat.volt.apply')} />
                  )}
                </>
              )}
              <button className="chip" onClick={() => { setCalVolt(false); setMeter('') }}>{t('pass.cancel')}</button>
            </div>
          )}

          <h4>{t('bat.cur.t')}</h4>
          {sensor ? (
            <div className="bat-cal">
              <label className="bat-input"><span>{t('bat.cur.osd')}</span><input inputMode="numeric" value={osdMah} onChange={(e) => setOsdMah(e.target.value)} /></label>
              <label className="bat-input"><span>{t('bat.cur.charger')}</span><input inputMode="numeric" value={chargerMah} onChange={(e) => setChargerMah(e.target.value)} /></label>
              {osdMah && chargerMah && !newCur && <div className="warn-line">{t('bat.cur.check')}</div>}
              {newCur !== null && newCur === oldCur && <div className="ok-line">{t('bat.cur.ok')}</div>}
              {newCur !== null && newCur !== oldCur && (
                <ApplyPanel key={`c${newCur}`} cli={[`set ${curName} = ${newCur}`, 'save']} uid={info.uid} current={{ [curName]: oldCur! }} currentTitle={t('style.now')} label={t('bat.cur.apply')} />
              )}
            </div>
          ) : <p className="note small">{cfg?.currentSource === 3 ? t('bat.cur.esc') : t('bat.cur.none')}</p>}

          {fromLog && (
            <>
              <h4>{fill(t('bat.log.t'), { s: fromLog.seconds })}</h4>
              <div className="kv"><span>{t('bat.log.start')}</span><b>{fromLog.startCell.toFixed(2)} V</b></div>
              <div className="kv"><span>{t('bat.log.low')}</span><b>{fromLog.lowCell.toFixed(2)} V</b></div>
              <div className="kv"><span>{t('bat.log.end')}</span><b>{fromLog.endCell.toFixed(2)} V</b></div>
              {fromLog.maxAmps !== null && <div className="kv"><span>{t('bat.log.amps')}</span><b>{fromLog.maxAmps} A</b></div>}
              {minLimit !== null && fromLog.lowCell < minLimit && <div className="warn-line">{fill(t('bat.log.belowMin'), { low: fromLog.lowCell.toFixed(2), min: minLimit.toFixed(2) })}</div>}
            </>
          )}
        </>
      )}
    </Glass>
  )
}
