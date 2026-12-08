import { useEffect, useRef, useState } from 'react'
import { blackboxStorage, downloadFlash, StorageNotReady } from '../core/fc'
import { card, cardSession, findReaderCard, mscRisky, newestFirst, waitForCard, type CardLog } from '../core/card'
import { serialSupported } from '../core/serial'
import { Glass, Stat } from '../components/Glass'
import { BatteryCard } from '../components/BatteryCard'
import { Garage } from '../components/Garage'
import { PassportCard } from '../components/PassportCard'
import type { FlightLog } from '../core/blackbox'
import { downloadText, useDrone } from '../drone'
import { folder, resolveOwner, setOwner, useBackups, useOwner } from '../history'
import { keepHeldPassport } from '../settings'
import { fill, useI18n, type Key } from '../i18n'

export interface DownloadedLog { name: string; bytes: Uint8Array }

// Turns raw Web Serial / MSP errors into advice the pilot can act on.
function connectError(msg: string, t: (k: Key) => string): string {
  if (/Failed to open serial port|NetworkError/i.test(msg)) return t('drone.err.busy')
  if (/^timeout/.test(msg)) return t('drone.err.noReply')
  if (/Web Serial is not available/.test(msg)) return t('drone.noSerial')
  const notBf = /^Not Betaflight \((.*)\)$/.exec(msg)
  if (notBf) return fill(t('drone.err.notBf'), { v: notBf[1] })
  if (msg === t('drone.lost')) return msg
  return fill(t('drone.err.other'), { msg })
}

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`
const gb = (kb: number) => (kb / 1048576).toFixed(1)
const stampOf = (ms: number) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16).replace(/[:T]/g, '-') }
const SHOWN = 8
// Without a clock source the FC stamps every file with its build-time default (2015); such a date means nothing.
const when = (ms: number) => new Date(ms).getFullYear() < 2018 ? '' : new Date(ms).toLocaleString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** SD card shown as a flash drive: from the FC reboot to ejecting the disk. */
interface SdState {
  phase: 'rebooting' | 'waiting' | 'found' | 'nocard' | 'finder' | 'ejected'
  uid: string
  board: string
  volume?: string
  logs?: CardLog[]
  /** macOS did not let the app read the disk. */
  denied?: boolean
  /** The card is in a card reader, not in the FC: no reboot, nothing to wait for afterwards. */
  reader?: boolean
}

export function Drone({ onAnalyse, log }: { onAnalyse: (log: DownloadedLog) => void; log: FlightLog | null }) {
  const { t } = useI18n()
  const drone = useDrone()
  const { info, client } = drone
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number; started: number; recent: { t: number; done: number }[] } | null>(null)
  const [downloaded, setDownloaded] = useState<DownloadedLog | null>(null)
  const [saved, setSaved] = useState(false)
  const [confirmErase, setConfirmErase] = useState(false)
  const [erasing, setErasing] = useState<number | null>(null)
  /** Standalone app: where the downloaded log was stored in the drone's folder. */
  const [savedTo, setSavedTo] = useState('')
  /** Name of an already saved log with the same bytes as the one just downloaded. */
  const [sameAs, setSameAs] = useState('')
  const [sd, setSd] = useState<SdState | null>(null)
  // macOS 26+: the FC as a flash drive can hang the Mac's disks, so the card goes into a card reader instead.
  const [risky, setRisky] = useState(false)
  useEffect(() => {
    const platform = (window as unknown as { dwPlatform?: string }).dwPlatform ?? ''
    void card?.osRelease?.().then((r) => setRisky(mscRisky(platform, r))).catch(() => {})
  }, [])
  const [allLogs, setAllLogs] = useState(false)
  const [taking, setTaking] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const mine = useBackups(info?.uid)
  const owner = useOwner(info?.uid)
  const abort = useRef<AbortController | null>(null)

  /** Keeps a log in the drone's folder, unless the very same bytes are already there (no new flight). */
  const keepLog = async (uid: string, board: string, log: { name: string; bytes: Uint8Array }) => {
    if (!folder) return
    const same = await folder.sameLog(uid, board, log.bytes).catch(() => null)
    setSameAs(same ?? '')
    if (same) return
    setSavedTo(await folder.saveLog(uid, board, log.name, log.bytes)); setSaved(true)
  }

  /** «Mine»: copies held for the session and a log just downloaded go to the drone's folder now. */
  const answer = async (o: 'mine' | 'guest') => {
    if (!info) return
    await setOwner(info.uid, o)
    if (o === 'mine') await keepHeldPassport({ uid: info.uid, board: info.boardName }).catch(() => undefined)
    if (o === 'mine' && folder && downloaded && !savedTo) {
      try { await keepLog(info.uid, info.boardName, downloaded) } catch { /* the save button still works */ }
    }
  }

  const download = async () => {
    if (!client || !info) return
    setError(''); setDownloaded(null); setSaved(false); setSavedTo(''); setSameAs('')
    abort.current = new AbortController()
    const started = performance.now()
    // Speed is shown over the last few seconds, so a stall early on does not drag the number down for the rest of the download.
    let recent = [{ t: started, done: 0 }]
    setProgress({ done: 0, total: info.flash?.usedBytes ?? 0, started, recent })
    try {
      const bytes = await downloadFlash(client, (done, total) => {
        const t = performance.now()
        recent = [...recent.filter((r) => t - r.t < 3000), { t, done }]
        setProgress({ done, total, started, recent })
      }, abort.current.signal)
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
      const log = { name: `${info.boardName}-${stamp}.bbl`, bytes }
      setDownloaded(log)
      // Keep every downloaded log right away: the standalone app in the drone's folder, the browser in Downloads.
      if (folder) {
        // A friend's drone (or one not answered yet) leaves no log in the folder; «Save» still gives a file.
        if ((await resolveOwner(info.uid)) === 'mine') {
          try { await keepLog(info.uid, info.boardName, log) } catch { /* the save button still works */ }
        }
      } else {
        saveFile(log)
        setSavedTo(log.name)
      }
      // Straight on to the guide: downloading is always for looking at the flight.
      onAnalyse(log)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setProgress(null)
    }
  }

  // «Скачать полёт с дрона» in the guide starts the same download here.
  const downloadRef = useRef(download)
  downloadRef.current = download
  useEffect(() => {
    const go = () => { void downloadRef.current() }
    window.addEventListener('dw-download', go)
    return () => window.removeEventListener('dw-download', go)
  }, [])

  const saveFile = (log: DownloadedLog) => {
    const url = URL.createObjectURL(new Blob([log.bytes as BlobPart], { type: 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url; a.download = log.name; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setSaved(true)
  }
  const save = () => { if (downloaded) saveFile(downloaded) }

  // SD card: the FC reboots as a flash drive, the app finds the disk and copies the chosen log.
  const openCard = async () => {
    if (!info) return
    const who = { uid: info.uid, board: info.boardName }
    setError(''); setDownloaded(null); setSaved(false); setSavedTo(''); setSameAs(''); setAllLogs(false); setBack(false)
    const before = card ? await card.volumes() : []
    setSd({ phase: 'rebooting', ...who })
    try {
      if (!(await drone.massStorage())) { setSd(null); setError(t('sd.noMsc')); return }
    } catch (e) {
      setSd(null)
      setError(e instanceof StorageNotReady ? t('sd.notReady') : e instanceof Error && e.message === 'armed' ? t('drone.armed') : e instanceof Error ? e.message : String(e))
      return
    }
    if (!card) { setSd({ phase: 'finder', ...who }); return }
    setSd({ phase: 'waiting', ...who })
    const found = await waitForCard(card, before)
    setSd(found ? { phase: 'found', ...who, ...found } : { phase: 'nocard', ...who })
  }

  // SD card in a card reader (also without the drone): find the disk with logs, nothing is asked of the FC.
  const openReader = async () => {
    if (!card) return
    const who = { uid: info?.uid ?? '', board: info?.boardName ?? '' }
    setError(''); setDownloaded(null); setSaved(false); setSavedTo(''); setSameAs(''); setAllLogs(false); setBack(false)
    setSd({ phase: 'waiting', reader: true, ...who })
    const found = await findReaderCard(card)
    setSd(found ? { phase: 'found', reader: true, ...who, ...found } : { phase: 'nocard', reader: true, ...who })
  }

  const take = async (l: CardLog) => {
    if (!card || !sd?.volume) return
    setError(''); setTaking(l.path)
    try {
      const bytes = await card.read(sd.volume, l.path)
      const base = l.path.split('/').pop()!.replace(/\.[^.]+$/, '')
      await keep(`${sd.board || 'card'}-${stampOf(when(l.mtime) ? l.mtime : Date.now())}-${base}.bbl`, bytes)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setTaking('')
    }
  }

  // The card-reader watcher (components/CardWatcher) leaves the FC's own card alone while this page has it open.
  useEffect(() => { cardSession.busy = !!sd && !sd.reader; return () => { cardSession.busy = false } }, [sd])

  const [back, setBack] = useState(false)
  // While the FC is a flash drive, wait for it to come back (USB replugged) and connect by itself.
  const away = !!sd && sd.phase !== 'rebooting' && !sd.reader
  useEffect(() => {
    if (!away) return
    const stop = new AbortController()
    void drone.returnFromCard(stop.signal).then((ok) => { if (ok) { setSd(null); setBack(true) } })
    return () => stop.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [away])

  const keep = async (name: string, bytes: Uint8Array) => {
    if (!sd) return
    const log = { name, bytes }
    setDownloaded(log)
    if (folder && sd.uid && (await resolveOwner(sd.uid)) === 'mine') await keepLog(sd.uid, sd.board, log)
  }

  // macOS refused: one system dialog, already on the card's LOGS folder, where «Open» gives the app access.
  const grant = async () => {
    if (!card || !sd?.volume) return
    setError('')
    try {
      const logs = await card.grant(sd.volume, t('sd.grantTitle'))
      if (logs) setSd({ ...sd, denied: false, logs: newestFirst(logs) })
    } catch (e) {
      if (!/EPERM|EACCES|not permitted/i.test(String(e))) setError(e instanceof Error ? e.message : String(e))
    }
  }
  const asked = useRef('')
  useEffect(() => {
    if (sd?.phase !== 'found' || !sd.denied || !sd.volume || asked.current === sd.volume) return
    asked.current = sd.volume
    void grant()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sd?.phase, sd?.denied, sd?.volume])

  const reread = async () => {
    if (!card || !sd?.volume) return
    setError('')
    try { setSd({ ...sd, denied: false, logs: newestFirst(await card.logs(sd.volume)) }) } catch (e) {
      if (/EPERM|EACCES|not permitted/i.test(String(e))) setSd({ ...sd, denied: true, logs: [] })
      else setError(e instanceof Error ? e.message : String(e))
    }
  }

  // The system file picker always may read the card, even when macOS refuses the app direct access.
  const picked = async (f: File | undefined) => {
    if (!f || !sd) return
    setError('')
    try { await keep(`${sd.board}-${stampOf(Date.now())}-${f.name.replace(/\.[^.]+$/, '')}.bbl`, new Uint8Array(await f.arrayBuffer())) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const eject = async () => {
    if (!card || !sd?.volume) return
    setError('')
    try { await card.eject(sd.volume); setSd({ ...sd, phase: 'ejected' }) } catch (e) { setError(fill(t('sd.ejectFailed'), { msg: e instanceof Error ? e.message : String(e) })) }
  }

  const erase = async () => {
    setConfirmErase(false); setError(''); setErasing(0)
    try {
      await drone.erase((s) => setErasing(Math.round(s)))
      setDownloaded(null); setSaved(false)
    } catch (e) {
      setError(e instanceof Error && e.message === 'armed' ? t('drone.armed') : e instanceof Error && e.message === 'erase timeout' ? t('drone.eraseTimeout') : e instanceof Error ? e.message : String(e))
    } finally {
      setErasing(null)
    }
  }

  if (!serialSupported()) {
    return (
      <div className="view">
        <div className="head"><h1>{t('drone.title')}</h1></div>
        <Glass className="card"><div className="soon">{t('drone.noSerial')}</div></Glass>
      </div>
    )
  }

  const flash = info?.flash
  const storage = info ? blackboxStorage(info) : null
  const full = !!flash && flash.totalBytes > 0 && flash.usedBytes >= flash.totalBytes
  const first = progress?.recent[0], last = progress?.recent[progress.recent.length - 1]
  const speed = first && last && last.t > first.t ? (last.done - first.done) / ((last.t - first.t) / 1000) : 0
  const eta = speed ? Math.round((progress!.total - progress!.done) / speed) : 0
  const busy = !!progress || erasing !== null

  return (
    <div className="view">
      <div className="head">
        <h1>{t('drone.title')}</h1>
        <span className="sub">{drone.rebooting ? t('drone.rebooting') : ''}</span>
      </div>

      {sd && (
        <Glass className="card">
          <h3>{t('sd.title')}</h3>
          {(sd.phase === 'rebooting' || sd.phase === 'waiting') && (
            <div className="progress">
              <div className="kv"><span>{t(sd.reader ? 'sd.readerWaiting' : sd.phase === 'rebooting' ? 'sd.rebooting' : 'sd.waiting')}</span></div>
              <div className="meter big indeterminate"><i /></div>
            </div>
          )}
          {sd.phase === 'finder' && <p className="note">{t('sd.finder')}</p>}
          {sd.phase === 'nocard' && <div className="warn-line">{t(sd.reader ? 'sd.readerNone' : 'sd.nocard')}</div>}
          {sd.phase === 'found' && sd.logs && (
            <>
              {sd.denied && <div className="warn-line">{t('sd.denied')}</div>}
              {sd.logs.length === 0 ? (
                <>
                  {!sd.denied && <p className="note">{t('sd.noLogs')}</p>}
                  <div className="actions">
                    {sd.denied && <button className="btn" onClick={() => void grant()}>{t('sd.grant')}</button>}
                    <button className={sd.denied ? 'chip' : 'btn'} onClick={() => pick.current?.click()}>{t('sd.pick')}</button>
                    <button className="chip" onClick={() => void card?.open(sd.volume!)}>{t('sd.finderOpen')}</button>
                  </div>
                  <input ref={pick} type="file" accept=".bfl,.bbl,.BFL,.BBL,.txt" hidden onChange={(e) => { void picked(e.target.files?.[0]); e.target.value = '' }} />
                </>
              ) : (
                <>
                  <p className="note">{fill(t(sd.reader ? 'sd.readerFound' : 'sd.found'), { n: sd.logs.length, disk: sd.volume! })}</p>
                  <table className="pid sd-logs">
                    <tbody>
                      {(allLogs ? sd.logs : sd.logs.slice(0, SHOWN)).map((l) => (
                        <tr key={l.path}>
                          <td>{l.path.split('/').pop()}</td>
                          <td>{when(l.mtime)}</td>
                          <td>{mb(l.size)}</td>
                          <td><button className="chip" disabled={!!taking} onClick={() => void take(l)}>{taking === l.path ? t('drone.downloading') : t('sd.take')}</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!allLogs && sd.logs.length > SHOWN && <button className="chip" onClick={() => setAllLogs(true)}>{fill(t('sd.showAll'), { n: sd.logs.length })}</button>}
                </>
              )}
              {downloaded && (
                <div className="actions">
                  <button className="btn" onClick={() => onAnalyse(downloaded)}>{t('drone.analyse')}</button>
                  {(!folder || !savedTo) && <button className="chip" onClick={save}>{t('drone.save')}</button>}
                </div>
              )}
              {sameAs && <p className="warn-line">{fill(t('drone.sameLog'), { name: sameAs })}</p>}
              {savedTo && (
                <div className="ok-line">{fill(t('drone.savedTo'), { path: savedTo })}
                  {folder && <button className="chip" style={{ marginLeft: 10 }} onClick={() => void folder?.open(sd.uid)}>{t('data.openDrone')}</button>}
                </div>
              )}
              <div className="actions">
                <button className="chip" onClick={() => void reread()} disabled={!!taking}>{t('sd.reread')}</button>
                <button className="btn" onClick={eject} disabled={!!taking}>{t('sd.eject')}</button>
              </div>
            </>
          )}
          {sd.phase === 'ejected' && <div className="ok-line">{t(sd.reader ? 'sd.readerEjected' : 'sd.ejected')}</div>}
          {(sd.phase === 'finder' || sd.phase === 'nocard' || sd.phase === 'ejected') && (
            <div className="actions">
              {sd.reader && sd.phase === 'nocard' && <button className="btn" onClick={() => void openReader()}>{t('sd.readerAgain')}</button>}
              <button className="chip" onClick={() => { setSd(null); setDownloaded(null); setSavedTo('') }}>{t('sd.close')}</button>
            </div>
          )}
          {error && <p className="error">{error}</p>}
        </Glass>
      )}

      {!info && !sd && (
        <Glass className="card">
          <div className="drop" style={{ cursor: 'default' }}>
            <span>{drone.rebooting ? t('drone.rebooting') : t('drone.hint')}</span>
            <button className="btn" onClick={drone.connect} disabled={drone.connecting || drone.rebooting}>{drone.connecting ? t('drone.connecting') : t('drone.connect')}</button>
            {drone.error && <span className="error">{connectError(drone.error, t)}</span>}
            {error && !drone.error && <span className="error">{error}</span>}
          </div>
        </Glass>
      )}

      {info && (
        <div className="grid">
          <div className="stats">
            <Stat label={t('drone.board')} value={info.boardName} />
            <Stat label={t('drone.firmware')} value={`BF ${info.firmware}`} />
            <Stat label={t('drone.loop')} value={`${(info.pidLoopHz / 1000).toFixed(1)} kHz`} />
            <Stat label={t('drone.motors')} value={info.motors ? `${info.motors.count} · ${info.motors.poles} ${t('drone.poles')}` : '—'} />
          </div>

          {info.armed && <div className="warn-line">{t('drone.armed')}</div>}
          {owner === null && (
            <Glass className="card owner-ask">
              <h3>{t('owner.ask')}</h3>
              <p>{t('owner.why')}</p>
              <div className="actions">
                <button className="btn" onClick={() => void answer('mine')}>{t('owner.mine')}</button>
                <button className="chip" onClick={() => void answer('guest')}>{t('owner.guest')}</button>
              </div>
            </Glass>
          )}
          {owner === 'guest' && (
            <div className="warn-line owner-guest">{t('owner.guestNow')}
              <button className="chip" style={{ marginLeft: 10 }} onClick={() => void answer('mine')}>{t('owner.makeMine')}</button>
            </div>
          )}
          {back && <div className="ok-line">{t('sd.back')}{downloaded && <button className="chip" style={{ marginLeft: 10 }} onClick={() => onAnalyse(downloaded)}>{t('drone.analyse')}</button>}</div>}

          {(owner === 'mine' || owner === 'guest') && <PassportCard drone={{ uid: info.uid, board: info.boardName }} info={info} log={log} held={owner === 'guest'} />}
          <div className="two">
            <Glass className="card" hint={!risky && storage?.kind === 'sdcard' && t('sd.how')}>
              <h3>{t('drone.blackbox')}</h3>
              <div className="kv">
                <span>{t('drone.blackbox')}</span>
                <b>{info.blackbox?.device === 'flash' ? t('drone.bbFlash') : info.blackbox?.device === 'sdcard' ? t('drone.bbSd') : t('drone.bbNone')} · {info.blackbox?.rate}</b>
              </div>
              {storage?.kind === 'flash' && flash && (
                <>
                  <div className="kv"><span>{t('drone.bbFlash')}</span><b>{mb(flash.usedBytes)} / {mb(flash.totalBytes)} {t('drone.used')}</b></div>
                  <div className="meter"><i style={{ width: `${flash.totalBytes ? (100 * flash.usedBytes) / flash.totalBytes : 0}%` }} /></div>
                  {full && <div className="warn-line">{t('drone.full')}</div>}
                </>
              )}
              {storage?.kind === 'sdcard' && (
                <>
                  <div className="kv"><span>{t('drone.bbSd')}</span><b>{gb(storage.usedKb)} / {gb(storage.totalKb)} {t('unit.gb')} {t('drone.used')}</b></div>
                  {!sd && !busy && (
                    <div className="actions">
                      {!risky && <button className="btn" onClick={() => void openCard()}>{t('drone.download')}</button>}
                    </div>
                  )}
                  {risky && <p className="note">{t('sd.autoHow')}</p>}
                </>
              )}
              {storage && storage.kind !== 'flash' && storage.kind !== 'sdcard' && <div className="warn-line">{t(`bb.${storage.kind}` as Key)}</div>}

              {progress && (
                <div className="progress">
                  <div className="kv"><span>{t('drone.downloading')} {Math.floor((100 * progress.done) / Math.max(1, progress.total))}%</span>
                    <b>{speed ? `${Math.round(speed / 1024)} KB/s · ${eta} ${t('unit.s')}` : ''}</b></div>
                  <div className="meter big"><i style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%` }} /></div>
                  <button className="chip" onClick={() => abort.current?.abort()}>{t('drone.cancel')}</button>
                </div>
              )}

              {erasing !== null && (
                <div className="progress">
                  <div className="kv"><span>{t('drone.erasing')}</span><b>{erasing} {t('unit.s')}</b></div>
                  <div className="meter big indeterminate"><i /></div>
                </div>
              )}

              {!busy && storage?.kind === 'flash' && flash && flash.usedBytes > 0 && (
                <div className="actions">
                  <button className="btn" onClick={download}>{t('drone.download')}</button>
                  {downloaded && <>
                    <button className="btn" onClick={() => onAnalyse(downloaded)}>{t('drone.analyse')}</button>
                    {(!savedTo || !folder) && <button className="chip" onClick={save}>{t(savedTo ? 'drone.saveAgain' : 'drone.save')}</button>}
                  </>}
                  <button className="chip danger" onClick={() => setConfirmErase(true)}>{t('drone.erase')}</button>
                </div>
              )}
              {downloaded && folder && !savedTo && owner !== 'mine' && <p className="note small">{t('owner.logNotKept')}</p>}
              {sameAs && <p className="warn-line">{fill(t('drone.sameLog'), { name: sameAs })}</p>}
              {savedTo && (
                <div className="ok-line">{fill(t(folder ? 'drone.savedTo' : 'drone.savedDownloads'), { path: savedTo })}
                  {folder && <button className="chip" style={{ marginLeft: 10 }} onClick={() => void folder?.open(info.uid)}>{t('data.openDrone')}</button>}
                </div>
              )}
              {!busy && storage?.kind === 'flash' && flash && flash.usedBytes === 0 && <p className="note">{t('drone.empty')}</p>}

              {confirmErase && (
                <div className="confirm">
                  <b>{t('drone.eraseConfirm')}</b>
                  <p>{downloaded ? (saved ? t('drone.eraseSaved') : t('drone.eraseNotSaved')) : t('drone.eraseNoCopy')}</p>
                  <div className="actions">
                    <button className="btn danger" onClick={erase}>{t('drone.eraseYes')}</button>
                    <button className="chip" onClick={() => setConfirmErase(false)}>{t('drone.cancel')}</button>
                  </div>
                </div>
              )}
              {error && <p className="error">{error}</p>}
            </Glass>

            <Glass className="card">
              <h3>{t('drone.pid')} <span className="chip on" style={{ cursor: 'default' }}>{info.motors?.dshotTelemetry ? t('drone.rpmOn') : t('drone.rpmOff')}</span></h3>
              {info.pid && (
                <table className="pid">
                  <thead><tr><th /><th>P</th><th>I</th><th>D</th></tr></thead>
                  <tbody>
                    {(['roll', 'pitch', 'yaw'] as const).map((ax) => (
                      <tr key={ax}><td>{ax[0].toUpperCase() + ax.slice(1)}</td><td>{info.pid![ax].p}</td><td>{info.pid![ax].i}</td><td>{info.pid![ax].d}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="kv small"><span>{t('drone.uid')}</span><b>{info.uid}</b></div>
              <div className="kv small"><span>Build</span><b>{info.buildDate} · {info.gitRevision}</b></div>
              <div className="kv small">
                <span>{fill(t('drone.backups'), { n: mine.filter((b) => b.text).length })}</span>
                {mine.find((b) => b.text) && <button className="chip" onClick={() => { const b = mine.find((x) => x.text)!; downloadText(`${b.board}-backup-${b.date.slice(0, 16).replace(/[:T]/g, '-')}.txt`, b.text) }}>{t('drone.backupLatest')}</button>}
              </div>
              {owner === 'mine' && (
                <div className="kv small"><span>{t('owner.label')}</span>
                  <span>{t('owner.isMine')} <button className="chip" style={{ marginLeft: 8 }} onClick={() => void answer('guest')}>{t('owner.makeGuest')}</button></span>
                </div>
              )}
              <div className="actions"><button className="chip" onClick={drone.disconnect} disabled={busy}>{t('drone.disconnect')}</button></div>
            </Glass>
          </div>

          {/* Battery after Blackbox and PIDs: it is set up once, the logs are needed every flight. */}
          <BatteryCard info={info} log={log} />
        </div>
      )}

      <div className="grid garage-wrap"><Garage onOpen={onAnalyse} /></div>
    </div>
  )
}
