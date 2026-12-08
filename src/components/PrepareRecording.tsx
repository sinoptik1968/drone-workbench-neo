// «Подготовить дрон к записи»: one write that makes the next log complete — a good logging rate, the analysis
// groups on, and on old firmware the noise before the filters. Shown in «Мастер» when a drone is connected.
import type { FlightLog } from '../core/blackbox'
import { rawGyroOffer } from '../core/blackbox'
import { availabilityFromFc, nowFromFc, prepareRecording, SAMPLE_RATES } from '../core/blackboxSetup'
import { logMatchesFc } from '../core/cardImport'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { ApplyPanel } from './ApplyPanel'

export function PrepareRecording({ log }: { log: FlightLog | null }) {
  const { t } = useI18n()
  const info = useDrone().info
  if (!info) return null
  const now = nowFromFc(info)
  if (!now) return null
  const { cli, reasons } = prepareRecording(now, availabilityFromFc(info))
  const current: Record<string, string> = {}
  for (const l of cli) {
    const m = /^set (blackbox_disable_\w+|blackbox_sample_rate) = /.exec(l)
    if (!m) continue
    current[m[1]] = m[1] === 'blackbox_sample_rate' ? (now.sampleRate !== null ? SAMPLE_RATES[now.sampleRate] : '—') : 'ON'
  }
  // Old firmware without the noise before the filters: the open log of this same drone tells debug_mode.
  const match = log ? logMatchesFc(log.sysConfig, info) : null
  const raw = log && (match === 'same-chip' || match === 'no-chip-same-board') ? rawGyroOffer(log) : null
  const lines = raw ? [...cli.filter((l) => l !== 'save'), raw.cli[0], 'save'] : cli
  if (raw) current.debug_mode = raw.from
  const full = info.flash && info.flash.totalBytes > 0 ? info.flash.usedBytes / info.flash.totalBytes : 0

  return (
    <div className="g-block prepare">
      <h4>{t('prep.title')}</h4>
      {lines.length === 0 ? <p className="ok-line">✓ {t('prep.ok')}</p> : (
        <>
          <ul className="prep-list">
            {reasons.map((r, k) => (
              <li key={k}>{r.kind === 'rate'
                ? fill(t(`prep.rate.${r.verdict}` as Key), { now: r.nowHz, to: r.toHz, half: Math.round(r.nowHz / 2) })
                : fill(t('prep.fields'), { names: r.fields.map((f) => t(`bbs.f.${f}` as Key)).join(', ') })}</li>
            ))}
            {raw && <li>{t('prep.debug')}</li>}
          </ul>
          <ApplyPanel cli={lines} uid={info.uid} current={current} currentTitle={t('write.nowOnDrone')} label={t('prep.go')} />
        </>
      )}
      {full > 0.8 && <p className="note">{fill(t('prep.flashFull'), { pct: Math.round(full * 100) })}</p>}
    </div>
  )
}
