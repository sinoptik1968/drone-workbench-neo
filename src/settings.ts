// Per-computer preferences: the «advanced tuning» switch, the flight style and the passport of each drone.
import { useEffect, useMemo, useState } from 'react'
import type { FlightLog } from './core/blackbox'
import { clean, type Passport } from './core/passport'
import type { Build } from './core/propwash'
import { STYLES, type StyleId } from './core/styles'
import { boardFromLog, uidFromLog } from './core/cardImport'
import type { AcceptedShake } from './core/pidAdvice'
import { addEntry, entryOf, type JournalEntry } from './core/journal'
import { folder, resolveOwner } from './history'

const ADVANCED = 'dw.advanced'
const LITE = 'dw.lite'
const STYLE = (uid: string) => `dw.style.${uid}`
const LAST_STYLE = 'dw.style.last'
const PASSPORT = (uid: string) => `dw.passport.${uid}`
const USE_PASSPORT = 'dw.usePassport'
const SHAKE_OK = (id: string) => `dw.shakeOk.${id}`
const JOURNAL = (id: string) => `dw.journal.${id}`

const get = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const put = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* blocked: the choice lasts this session */ } }
const changed = () => window.dispatchEvent(new Event('dw-settings'))

function useChanges(read: () => void, deps: unknown[]) {
  useEffect(() => {
    read()
    window.addEventListener('dw-settings', read)
    return () => window.removeEventListener('dw-settings', read)
  }, deps)
}

export function useAdvanced(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(get(ADVANCED) === '1')
  useChanges(() => setOn(get(ADVANCED) === '1'), [])
  return [on, (v) => { put(ADVANCED, v ? '1' : '0'); changed() }]
}

/** «Лёгкая графика»: no frosted glass, no motion, a plainer and slower flight replay — for weak computers. */
export function useLite(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(get(LITE) === '1')
  useChanges(() => setOn(get(LITE) === '1'), [])
  return [on, (v) => { put(LITE, v ? '1' : '0'); changed() }]
}

const isStyle = (v: unknown): v is StyleId => typeof v === 'string' && (STYLES as readonly string[]).includes(v)

/**
 * Flight style of the connected drone (stored per UID, mirrored into its passport in the standalone app),
 * or the last one chosen when no drone is connected.
 */
export function useStyle(drone?: { uid: string; board: string } | null): [StyleId | null, (s: StyleId) => void] {
  const uid = drone?.uid
  const [style, setStyle] = useState<StyleId | null>(null)
  useChanges(() => {
    const saved = get(uid ? STYLE(uid) : LAST_STYLE)
    if (isStyle(saved)) { setStyle(saved); return }
    setStyle(null)
    // Another app version on this computer may have stored it in the passport.
    if (uid && folder) void folder.meta(uid).then((m) => { if (isStyle(m?.style)) setStyle(m.style) })
    // A friend's drone keeps no style of its own: the one chosen last stands for it.
    if (uid) void resolveOwner(uid).then((o) => { const last = get(LAST_STYLE); if (o !== 'mine' && isStyle(last)) setStyle(last) })
  }, [uid])
  const choose = (s: StyleId) => {
    put(LAST_STYLE, s)
    changed()
    // Remembered per drone only for the pilot's own drones; a friend's drone leaves nothing behind.
    if (drone) void resolveOwner(drone.uid).then((o) => {
      if (o !== 'mine') return
      put(STYLE(drone.uid), s)
      if (folder) void folder.updateMeta(drone.uid, drone.board, { style: s }).catch(() => undefined)
      changed()
    })
  }
  return [style, choose]
}

export interface DroneCard { name: string; passport: Passport }

/** Passports of drones that are not the pilot's: in memory only, gone when the app closes. */
const heldPassports = new Map<string, DroneCard & { board: string }>()

/** The drone became the pilot's: a passport filled in while it was a friend's is stored now. */
export async function keepHeldPassport(drone: { uid: string; board: string }): Promise<void> {
  const held = heldPassports.get(drone.uid)
  if (!held) return
  heldPassports.delete(drone.uid)
  put(PASSPORT(drone.uid), JSON.stringify(held))
  if (folder) {
    await folder.updateMeta(drone.uid, drone.board, { passport: held.passport })
    await folder.rename(drone.uid, drone.board, held.name)
  }
  changed()
}

/**
 * Name and passport of the connected drone. The standalone app keeps them in the drone's folder (and names
 * the folder after the drone); the browser keeps them on this computer only.
 */
export function usePassport(drone?: { uid: string; board: string } | null): [DroneCard | null, (card: DroneCard) => Promise<void>] {
  const uid = drone?.uid
  const [card, setCard] = useState<DroneCard | null>(null)
  useChanges(() => {
    if (!uid) { setCard(null); return }
    const held = heldPassports.get(uid)
    if (held) { setCard({ name: held.name, passport: held.passport }); return }
    let local: DroneCard | null = null
    try { local = JSON.parse(get(PASSPORT(uid)) ?? 'null') } catch { /* ignore a broken entry */ }
    setCard(local)
    if (folder) void folder.meta(uid).then((m) => { if (m) setCard({ name: m.name, passport: m.passport ?? {} }) })
  }, [uid])
  const save = async (next: DroneCard) => {
    if (!drone) return
    const tidy = { name: next.name.trim() || `${drone.board} ${drone.uid.slice(-6)}`, passport: clean(next.passport as Record<string, unknown>) }
    // A friend's drone: the passport counts in the advice while the app is open, and nothing is stored.
    if ((await resolveOwner(drone.uid)) !== 'mine') {
      heldPassports.set(drone.uid, { ...tidy, board: drone.board })
      changed()
      return
    }
    heldPassports.delete(drone.uid)
    put(PASSPORT(drone.uid), JSON.stringify({ ...tidy, board: drone.board }))
    if (folder) {
      await folder.updateMeta(drone.uid, drone.board, { passport: tidy.passport })
      await folder.rename(drone.uid, drone.board, tidy.name)
    }
    changed()
  }
  return [card, save]
}

/** «Use the passport in the analysis»: on unless the pilot turned it off. */
export function useUsePassport(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(get(USE_PASSPORT) !== '0')
  useChanges(() => setOn(get(USE_PASSPORT) !== '0'), [])
  return [on, (v) => { put(USE_PASSPORT, v ? '1' : '0'); changed() }]
}

/**
 * Passport for a log: the connected drone's, or else the drone of the same board (the log has no UID).
 * Null when none is known; the analysis then simply goes without it.
 */
export function useLogPassport(board: string, connected?: { uid: string; board: string } | null): DroneCard | null {
  const [mine] = usePassport(connected)
  const [found, setFound] = useState<DroneCard | null>(null)
  const matches = (b: string | undefined) => !!b && !!board && board.toUpperCase().includes(b.toUpperCase())
  useChanges(() => {
    setFound(null)
    if (connected || !board) return
    for (const h of heldPassports.values()) if (matches(h.board)) { setFound({ name: h.name, passport: h.passport }); return }
    if (folder) {
      void folder.drones().then((ds) => {
        const d = ds.find((x) => matches(x.meta.board) && x.meta.passport)
        if (d) setFound({ name: d.meta.name, passport: d.meta.passport! })
      })
      return
    }
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (!k?.startsWith('dw.passport.')) continue
        const c = JSON.parse(localStorage.getItem(k) ?? 'null') as (DroneCard & { board?: string }) | null
        if (c && matches(c.board)) { setFound({ name: c.name, passport: c.passport }); return }
      }
    } catch { /* storage blocked: no passport */ }
  }, [board, connected?.uid])
  return connected ? mine : found
}

/**
 * What the advice may use from the passport of the drone that flew this log (prop size, else frame size).
 * Null when the passport is off, missing or has no size: the advice then stays as for a 5" quad.
 */
export function useLogBuild(log: FlightLog | null, connected?: { uid: string; board: string } | null): { build: Build | null; name: string; cameraAngle: number | null } {
  const [on] = useUsePassport()
  const board = log ? String(log.sysConfig['Board information'] ?? log.sysConfig.boardInformation ?? '') : ''
  const card = useLogPassport(board, connected)
  const inch = card?.passport.propInch ?? card?.passport.frameInch
  const cameraAngle = on && card ? card.passport.cameraAngle ?? null : null
  return on && card && inch ? { build: { propInch: inch }, name: card.name, cameraAngle } : { build: null, name: '', cameraAngle }
}

/** Which drone a log is from: its chip number (Betaflight 2025.12+), else its board. */
export function droneKey(log: FlightLog): string {
  return uidFromLog(log.sysConfig.DeviceUID) ?? `board:${boardFromLog(log.sysConfig['Board information'] ?? log.sysConfig.boardInformation)}`
}

/**
 * «Меня устраивает» for the shake advice of this drone: the accepted level, accept it, «Продолжить» (forget it).
 * Kept per drone on this computer.
 */
export function useShakeAccepted(log: FlightLog | null): [AcceptedShake | null, (s: AcceptedShake) => void, () => void] {
  const key = log ? SHAKE_OK(droneKey(log)) : ''
  const read = () => { try { return key ? (JSON.parse(get(key) ?? 'null') as AcceptedShake | null) : null } catch { return null } }
  const [value, setValue] = useState<AcceptedShake | null>(read)
  useChanges(() => setValue(read()), [key])
  return [value, (v) => { if (key) { put(key, JSON.stringify(v)); changed() } }, () => { if (key) { try { localStorage.removeItem(key) } catch { /* ignore */ } changed() } }]
}

const readJournal = (key: string): JournalEntry[] => {
  try { const v = JSON.parse(get(JOURNAL(key)) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}

/**
 * The flight journal of the log's drone (on this computer): the open log is added to it, so the next flight
 * after a write has something to be compared with.
 */
export function useJournal(log: FlightLog | null): { entry: JournalEntry | null; journal: JournalEntry[] } {
  const key = log ? droneKey(log) : null
  const entry = useMemo(() => (log ? entryOf(log) : null), [log])
  const [journal, setJournal] = useState<JournalEntry[]>([])
  useChanges(() => setJournal(key ? readJournal(key) : []), [key])
  useEffect(() => {
    if (!key || !entry) return
    put(JOURNAL(key), JSON.stringify(addEntry(readJournal(key), entry)))
    changed()
  }, [key, entry])
  return { entry, journal }
}

/** Adds flights to a drone's journal (the history filled from the data folder). */
export function addToJournal(key: string, entries: JournalEntry[]): void {
  let j = readJournal(key)
  for (const e of entries) j = addEntry(j, e)
  put(JOURNAL(key), JSON.stringify(j))
  changed()
}
