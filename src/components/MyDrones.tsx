// «Мои дроны» in the guide: every drone kept in the data folder, the connected one first, with its newest flight
// one click away and the older ones in a list. The same folder as «Drone → My drones», without the compare tools.
import { useEffect, useState } from 'react'
import { logDate, type GarageDrone } from '../core/dataFolder'
import { useDrone } from '../drone'
import { folder } from '../history'
import { fill, locale, useI18n } from '../i18n'

const when = (name: string, lang: string) => logDate(name)?.toLocaleString(locale(lang as never), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) ?? name

export function MyDrones({ onOpen }: { onOpen: (log: { name: string; bytes: Uint8Array }) => void }) {
  const { t, lang } = useI18n()
  const info = useDrone().info
  const [drones, setDrones] = useState<GarageDrone[] | null>(null)
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!folder) return
    let live = true
    const newest = (d: GarageDrone) => (d.logs[0] ? logDate(d.logs[0])?.getTime() ?? 0 : -1)
    void folder.garage().then((d) => { if (live) setDrones(d.filter((x) => x.logs.length).sort((a, b) => newest(b) - newest(a))) }, (e) => setError(String(e)))
    return () => { live = false }
  }, [])

  if (!folder) return null
  if (!drones) return <p className="note">…</p>
  if (!drones.length) return <p className="note">{t('guide.mine.none')}</p>
  // The drone on the cable first.
  const list = info ? [...drones.filter((d) => d.meta.uid === info.uid), ...drones.filter((d) => d.meta.uid !== info.uid)] : drones

  const open = async (d: GarageDrone, name: string) => {
    setBusy(d.dir); setError('')
    try {
      const bytes = await folder!.readLog(d.dir, name)
      if (bytes) onOpen({ name, bytes }); else setError(fill(t('garage.noFile'), { name }))
    } catch (e) { setError(String(e)) } finally { setBusy('') }
  }

  return (
    <div className="my-drones">
      {list.map((d) => {
        const pick = choice[d.dir] ?? d.logs[0]
        const here = info?.uid === d.meta.uid
        return (
          <div key={d.dir} className={`my-drone ${here ? 'here' : ''}`}>
            <div className="my-drone-head">
              <b>{d.meta.name || d.meta.board}</b>
              <small>{d.meta.board}{here ? ` · ${t('guide.mine.here')}` : ''}</small>
            </div>
            <small className="note">{fill(t('guide.mine.flights'), { n: d.logs.length, last: when(d.logs[0], lang) })}</small>
            <div className="my-drone-open">
              <select value={pick} onChange={(e) => setChoice({ ...choice, [d.dir]: e.target.value })} aria-label={t('guide.mine.pick')}>
                {d.logs.map((l, k) => <option key={l} value={l}>{k === 0 ? `${t('guide.mine.newest')} — ` : ''}{when(l, lang)}</option>)}
              </select>
              <button className="btn" disabled={busy === d.dir} onClick={() => void open(d, pick)}>{t('guide.mine.open')}</button>
            </div>
          </div>
        )
      })}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
