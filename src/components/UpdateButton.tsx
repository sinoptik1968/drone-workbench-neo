import { useEffect, useState } from 'react'
import { fill, useI18n } from '../i18n'

interface Check {
  current: string
  latest?: string
  notes?: string
  newer?: boolean
  asset?: { name: string; size: number } | null
  error?: string
}

interface UpdateApi {
  check(): Promise<Check>
  install(): Promise<{ ok?: boolean; error?: string }>
  onProgress(cb: (p: number) => void): () => void
}

const api = () => (window as unknown as { dwUpdate?: UpdateApi }).dwUpdate

/** «Обновить приложение» in the sidebar: only in the standalone app (the browser version is always current). */
export function UpdateButton() {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<'idle' | 'checking' | 'done' | 'downloading' | 'failed'>('idle')
  const [check, setCheck] = useState<Check | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => api()?.onProgress(setProgress), [])
  if (!api()) return null

  const run = async () => {
    setOpen(true); setState('checking'); setError('')
    setCheck(await api()!.check())
    setState('done')
  }
  const install = async () => {
    setState('downloading'); setProgress(0)
    const r = await api()!.install()
    // On success the app closes and opens again by itself.
    if (r.error) { setError(r.error); setState('failed') }
  }
  const errorText = (e: string) => t(e === 'offline' ? 'upd.offline' : e === 'private' ? 'upd.private' : e === 'none' || e === 'no-repo' ? 'upd.none' : e === 'checksum' ? 'upd.checksum' : e === 'dev' ? 'upd.dev' : 'upd.error')

  return (
    <div className="update-box">
      <button className={`chip adv-toggle ${open ? 'on' : ''}`} onClick={() => (open && state !== 'downloading' ? setOpen(false) : void run())}>⟳ {t('upd.button')}</button>
      {open && (
        <div className="update-panel">
          {state === 'checking' && <p>{t('upd.checking')}</p>}
          {state === 'done' && check && (check.error ? <p>{errorText(check.error)}</p>
            : check.newer && check.asset ? (
              <>
                <p><b>{fill(t('upd.available'), { v: check.latest ?? '' })}</b> {fill(t('upd.current'), { v: check.current })}</p>
                {check.notes && <p className="upd-notes">{check.notes}</p>}
                <button className="btn" onClick={() => void install()}>{fill(t('upd.install'), { mb: Math.round(check.asset.size / 1e6) })}</button>
                <p className="note small">{t('upd.restart')}</p>
              </>
            ) : <p>{fill(t('upd.latest'), { v: check.current })}</p>)}
          {state === 'downloading' && (
            <>
              <p>{fill(t('upd.downloading'), { p: Math.round(progress * 100) })}</p>
              <div className="upd-bar"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
            </>
          )}
          {state === 'failed' && <p className="error">{errorText(error)}</p>}
        </div>
      )}
    </div>
  )
}
