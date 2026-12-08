import { useEffect, useRef, useState } from 'react'
import { card, cardSession, type CardLog } from '../core/card'
import { importCard, isFcCardLog, type ImportResult } from '../core/cardImport'
import { folder } from '../history'
import { fill, useI18n } from '../i18n'

/** How often mounted disks are looked at, and how long one disk may take to answer. */
const EVERY_MS = 3000
const ANSWER_MS = 4000

type State =
  | { kind: 'reading'; disk: string }
  | { kind: 'done'; disk: string; result: ImportResult; ejected: boolean }
  | { kind: 'denied'; disk: string }
  | { kind: 'error'; disk: string; message: string }

const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])

/**
 * Standalone app: a drone's Blackbox card put into a card reader is read by itself — new flights go into their
 * drone's folder (by the chip number in the log), the card is ejected, and the newest new flight opens for analysis.
 */
export function CardWatcher({ onAnalyse }: { onAnalyse: (log: { name: string; bytes: Uint8Array }) => void }) {
  const { t } = useI18n()
  const [state, setState] = useState<State | null>(null)
  const seen = useRef(new Set<string>())
  const busy = useRef(false)
  const analyse = useRef(onAnalyse)
  useEffect(() => { analyse.current = onAnalyse }, [onAnalyse])

  const take = async (disk: string, logs: CardLog[]) => {
    if (!card || !folder) return
    setState({ kind: 'reading', disk })
    try {
      const result = await importCard(card, folder, disk, logs)
      const ejected = await card.eject(disk).then(() => true, () => false)
      setState({ kind: 'done', disk, result, ejected })
      const newest = result.added[result.added.length - 1]
      if (newest) analyse.current({ name: newest.name, bytes: newest.bytes })
    } catch (e) {
      setState({ kind: 'error', disk, message: e instanceof Error ? e.message : String(e) })
    }
  }

  useEffect(() => {
    if (!card || !folder) return
    let stop = false
    const look = async () => {
      // Not while the Drone page has the FC's own card open, and one card at a time.
      if (busy.current || cardSession.busy || document.hidden) return
      busy.current = true
      try {
        const disks = await card!.volumes()
        for (const d of [...seen.current]) if (!disks.includes(d)) seen.current.delete(d)
        for (const disk of disks) {
          if (stop || seen.current.has(disk)) continue
          seen.current.add(disk)
          let logs: CardLog[] | 'timeout'
          try { logs = await within(card!.logs(disk), ANSWER_MS) } catch (e) {
            if (/EPERM|EACCES|not permitted/i.test(String(e))) setState({ kind: 'denied', disk })
            continue
          }
          if (logs === 'timeout' || !logs.some((l) => isFcCardLog(l.path))) continue
          await take(disk, logs)
        }
      } finally { busy.current = false }
    }
    void look()
    const timer = setInterval(() => void look(), EVERY_MS)
    return () => { stop = true; clearInterval(timer) }
  }, [])

  if (!state) return null
  const grant = async () => {
    if (!card?.grant) return
    const logs = await card.grant(state.disk, t('sd.grantTitle')).catch(() => null)
    if (logs?.some((l) => isFcCardLog(l.path))) await take(state.disk, logs)
    else setState(null)
  }
  const r = state.kind === 'done' ? state.result : null
  return (
    <div className={`card-watch ${state.kind === 'error' ? 'bad' : ''}`}>
      {state.kind === 'reading' && <span>{fill(t('card.reading'), { disk: state.disk })}</span>}
      {state.kind === 'denied' && (
        <span>{fill(t('card.denied'), { disk: state.disk })} <button className="chip" onClick={() => void grant()}>{t('sd.grant')}</button></span>
      )}
      {state.kind === 'error' && <span>{fill(t('card.error'), { disk: state.disk, message: state.message })}</span>}
      {r && (
        <span>
          {r.added.length ? fill(t('card.added'), { n: r.added.length, drone: [...new Set(r.added.map((a) => a.drone))].join(', ') })
            : fill(t('card.none'), { n: r.already, drone: r.drones.join(', ') || '—' })}
          {r.unknown.length > 0 && <> {fill(t('card.unknown'), { n: r.unknown.length })}</>}
          {' '}{state.kind === 'done' && (state.ejected ? t('card.ejected') : t('card.ejectFailed'))}
        </span>
      )}
      {state.kind !== 'reading' && <button className="chip" onClick={() => setState(null)}>×</button>}
    </div>
  )
}
