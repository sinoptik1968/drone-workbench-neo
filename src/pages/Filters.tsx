import { useEffect, useMemo, useRef, useState } from 'react'
import { logNames } from '../core/journal'
import { countLogs, hasRawGyro, parseLog, summarizeLogs, type FlightLog, type LogSummary } from '../core/blackbox'
import { throttleSpectrum } from '../core/spectrum'
import { Glass, Stat } from '../components/Glass'
import { Spectrogram } from '../components/Spectrogram'
import { FilterAdvicePanel } from '../components/FilterAdvice'
import { PassportNotes } from '../components/PassportNotes'
import { fill, useI18n, type Key } from '../i18n'
import { useLite } from '../settings'

const CHANNELS = {
  raw: ['gyroUnfilt[0]', 'gyroUnfilt[1]'],
  filtered: ['gyroADC[0]', 'gyroADC[1]'],
  dterm: ['axisD[0]', 'axisD[1]'],
} as const
type Channel = keyof typeof CHANNELS

interface Loaded { name: string; bytes: Uint8Array; count: number; index: number; log: FlightLog; logs: LogSummary[] }

export interface Baseline { name: string; log: FlightLog }

interface Props {
  onLog: (log: FlightLog | null) => void
  incoming?: { name: string; bytes: Uint8Array } | null
  baseline: Baseline | null
  onBaseline: (b: Baseline | null) => void
}

/** A log that will not open, in words the pilot can act on (the parser's own text stays for a report). */
function logError(e: unknown, t: (k: Key) => string): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (msg === 'no Blackbox header') return t('error.notBbl')
  if (/missing required definitions|Missing field encoding|Unsupported field encoding|header may be corrupt/i.test(msg)) return `${t('error.badHeader')} (${msg})`
  return `${t('error.parse')}: ${msg}`
}

export function Filters({ onLog, incoming, baseline, onBaseline }: Props) {
  const [lite] = useLite()
  const { t } = useI18n()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)
  const [channel, setChannel] = useState<Channel>('raw')
  const input = useRef<HTMLInputElement>(null)
  const baselineInput = useRef<HTMLInputElement>(null)

  const openBaseline = async (file: File) => {
    setError('')
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const count = countLogs(bytes)
      if (!count) throw new Error('no Blackbox header')
      const flights = count > 1 ? summarizeLogs(bytes).filter((l) => l.flew) : []
      onBaseline({ name: file.name, log: parseLog(bytes, flights.length ? flights[flights.length - 1].index : count - 1) })
    } catch (e) {
      setError(logError(e, t))
    }
  }

  const load = async (name: string, read: () => Promise<Uint8Array>) => {
    setBusy(true); setError('')
    try {
      const bytes = await read()
      // Yield so the "reading" state paints before the synchronous parse.
      await new Promise((r) => setTimeout(r, 30))
      const count = countLogs(bytes)
      if (!count) throw new Error('no Blackbox header')
      // Onboard flash holds every arming, most of them on the bench; open the latest real flight.
      const logs = count > 1 ? summarizeLogs(bytes) : []
      const flights = logs.filter((l) => l.flew)
      const index = flights.length ? flights[flights.length - 1].index : count - 1
      const log = parseLog(bytes, index)
      setAllLogs(false)
      // Without raw gyro the raw spectrum is empty; start on the filtered one.
      if (!hasRawGyro(log)) setChannel('filtered')
      setLoaded({ name, bytes, count, index, log, logs })
      logNames.set(log, name)
      onLog(log)
    } catch (e) {
      setLoaded(null)
      setError(logError(e, t))
    } finally {
      setBusy(false)
    }
  }
  const open = (file: File) => load(file.name, async () => new Uint8Array(await file.arrayBuffer()))

  useEffect(() => {
    if (incoming) void load(incoming.name, async () => incoming.bytes)
    // Only react to a new downloaded log, not to language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming])

  const [allLogs, setAllLogs] = useState(false)
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
  const pick = (index: number) => {
    if (!loaded) return
    setError('')
    try {
      const log = parseLog(loaded.bytes, index)
      if (!hasRawGyro(log)) setChannel('filtered')
      setLoaded({ ...loaded, index, log })
      logNames.set(log, loaded.name)
      onLog(log)
    } catch (e) {
      // One damaged recording in the file: the one already open stays on screen.
      setError(logError(e, t))
    }
  }

  const spec = useMemo(() => loaded && throttleSpectrum(loaded.log, [...CHANNELS[channel]]), [loaded, channel])
  const log = loaded?.log
  const maxHz = log ? Math.min(log.sampleRateHz / 2, 1500) : 1000
  const motorMax = spec ? Math.max(...spec.motorHz.filter(Number.isFinite)) : NaN

  return (
    <div className="view">
      <div className="head">
        <h1>{t('filters.title')}</h1>
        {loaded && <span className="sub">{loaded.name}</span>}
      </div>

      <input ref={input} type="file" accept=".bbl,.bfl,.txt,.BBL,.BFL" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = '' }} />
      <input ref={baselineInput} type="file" accept=".bbl,.bfl,.txt,.BBL,.BFL" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void openBaseline(f); e.target.value = '' }} />

      {!loaded && (
        <Glass className="card">
          <div className={`drop ${over ? 'over' : ''}`} role="button" tabIndex={0}
            onClick={() => input.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click() }}
            onDragOver={(e) => { e.preventDefault(); setOver(true) }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) open(f) }}>
            <span>{busy ? t('filters.loading') : t('filters.drop')}</span>
            <span className="btn">{t('filters.open')}</span>
            {error && <span className="error">{error}</span>}
          </div>
        </Glass>
      )}

      {loaded && log && spec && (
        <div className="grid">
          <div className="stats five">
            <Stat label={t('pid.mode')} value={log.levelModeShare === null ? '—' : log.levelModeShare > 0.5 ? 'ANGLE' : 'ACRO'} />
            <Stat label={t('stat.duration')} value={`${log.durationS.toFixed(1)} ${t('unit.s')}`} />
            <Stat label={t('stat.rate')} value={`${Math.round(log.sampleRateHz)} ${t('unit.hz')}`} />
            <Stat label={t('stat.motorMax')} value={Number.isFinite(motorMax) ? `${Math.round(motorMax)} ${t('unit.hz')}` : '—'} />
            <Stat label={t('stat.firmware')} value={String(log.sysConfig.firmwareVersion ?? '—')} />
          </div>

          <Glass className="card">
            <h3>
              {t('filters.spectrum')}
              <div className="chips">
                {(Object.keys(CHANNELS) as Channel[]).map((c) => (
                  <button key={c} className={`chip ${channel === c ? 'on' : ''}`} onClick={() => setChannel(c)}>{t(`filters.${c}`)}</button>
                ))}
                <button className="chip" onClick={() => input.current?.click()}>{t('filters.open')}</button>
                {baseline
                  ? <button className="chip" title={baseline.name} onClick={() => onBaseline(null)}>{t('cmp.with')} {baseline.name.slice(0, 18)} ✕</button>
                  : <button className="chip" onClick={() => baselineInput.current?.click()}>{t('cmp.open')}</button>}
              </div>
            </h3>
            {loaded.logs.length > 1 && (() => {
              const flights = loaded.logs.filter((l) => l.flew)
              const list = allLogs || !flights.length ? loaded.logs : flights
              return (
                <div className="log-picker">
                  <p className="note small">{fill(t('filters.records'), { n: loaded.logs.length, f: flights.length })}</p>
                  <div className="chips">
                    {list.map((l) => (
                      <button key={l.index} className={`chip ${loaded.index === l.index ? 'on' : ''} ${l.flew ? '' : 'dim'}`} onClick={() => pick(l.index)}
                        title={l.firmware}>
                        {l.flew ? t('filters.flight') : t('filters.log')} {l.index + 1} · {mmss(l.durationS)}{l.flew ? '' : ` · ${t('filters.bench')}`}
                      </button>
                    ))}
                    {flights.length > 0 && flights.length < loaded.logs.length && (
                      <button className="chip" onClick={() => setAllLogs(!allLogs)}>{allLogs ? t('filters.onlyFlights') : fill(t('filters.allRecords'), { n: loaded.logs.length })}</button>
                    )}
                  </div>
                </div>
              )
            })()}
            <div className="plot">
              <Spectrogram spec={spec} maxHz={maxHz} xLabel={t('filters.freq')} yLabel={t('filters.throttle')} lineLabels={[t('filters.motorLine'), t('filters.motorLine2')]} lite={lite} />
            </div>
            <div className="legend"><span>{t('filters.motors')}</span></div>
          </Glass>
          {error && <p className="error">{error}</p>}
          <FilterAdvicePanel log={log} baseline={baseline?.log ?? null} />
          <PassportNotes log={log} />
        </div>
      )}
    </div>
  )
}
