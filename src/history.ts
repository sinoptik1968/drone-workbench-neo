// Where the change log lives: the per-drone data folder in the standalone app, browser storage in Chrome.
import { useEffect, useState } from 'react'
import { DataFolder, type Backup, type FilesApi } from './core/dataFolder'

export type { Backup }

const files = (window as unknown as { dwFiles?: FilesApi }).dwFiles
/** Present only in the standalone app. */
export const folder = files ? new DataFolder(files) : null

const LOCAL = 'dw.backups'
export const LOCAL_KEPT = 30
const local = (): Backup[] => { try { return JSON.parse(localStorage.getItem(LOCAL) ?? '[]') } catch { return [] } }

const notify = () => window.dispatchEvent(new Event('dw-backups'))

/** «Remove from my drones»: the folder goes to the Trash and the drone counts as a guest from now on. */
export async function forgetDrone(uid: string): Promise<void> {
  if (folder) await folder.removeDrone(uid)
  try {
    localStorage.setItem(OWNER(uid), 'guest')
    localStorage.removeItem(`dw.passport.${uid}`)
    localStorage.removeItem(`dw.style.${uid}`)
  } catch { /* storage blocked */ }
  window.dispatchEvent(new Event('dw-owner'))
  notify()
}

// Entries kept in browser storage by earlier versions move into the folder once.
let migrated: Promise<void> | null = null
function migrate(): Promise<void> {
  if (!folder) return Promise.resolve()
  migrated ??= (async () => {
    const old = local()
    if (!old.length) return
    await folder.migrate(old)
    try { localStorage.setItem(`${LOCAL}.moved`, localStorage.getItem(LOCAL) ?? '[]'); localStorage.removeItem(LOCAL) } catch { /* kept; migrate skips known ids */ }
  })()
  return migrated
}

/**
 * Whose drone: «mine» keeps its logs, settings copies and passport on this computer; «guest» (a friend's drone)
 * leaves nothing behind. Remembered per flight controller UID on this computer; null until the pilot answers.
 */
export type Owner = 'mine' | 'guest'
const OWNER = (uid: string) => `dw.owner.${uid}`
const readOwner = (uid: string): Owner | null => {
  try { const v = localStorage.getItem(OWNER(uid)); return v === 'mine' || v === 'guest' ? v : null } catch { return null }
}

/** Settings copies of drones that are not (yet) the pilot's: kept while the app is open, never on disk. */
const session: Backup[] = []

/** The answer for this drone; a drone this computer already keeps data for counts as the pilot's own. */
export async function resolveOwner(uid: string): Promise<Owner | null> {
  const saved = readOwner(uid)
  if (saved) return saved
  let known = local().some((b) => b.uid === uid)
  try { known ||= !!localStorage.getItem(`dw.passport.${uid}`) } catch { /* storage blocked */ }
  if (!known && folder) known = !!(await folder.meta(uid).catch(() => null))
  if (!known) return null
  try { localStorage.setItem(OWNER(uid), 'mine') } catch { /* asked again next time */ }
  return 'mine'
}

/** Mine: the copies kept for the session move to the drone's folder now. */
export async function setOwner(uid: string, owner: Owner): Promise<void> {
  try { localStorage.setItem(OWNER(uid), owner) } catch { /* lasts this session */ }
  if (owner === 'mine') {
    const held = session.filter((b) => b.uid === uid).reverse()
    for (const b of held) session.splice(session.indexOf(b), 1)
    for (const b of held) await storeBackup(b)
  }
  window.dispatchEvent(new Event('dw-owner'))
  notify()
}

/** Whose drone this is; undefined while it is being looked up, null when the pilot has not said. */
export function useOwner(uid?: string): Owner | null | undefined {
  const [owner, setState] = useState<Owner | null | undefined>(undefined)
  useEffect(() => {
    if (!uid) { setState(undefined); return }
    let live = true
    const update = () => { void resolveOwner(uid).then((o) => { if (live) setState(o) }) }
    update()
    window.addEventListener('dw-owner', update)
    return () => { live = false; window.removeEventListener('dw-owner', update) }
  }, [uid])
  return owner
}

export async function listBackups(uid?: string): Promise<Backup[]> {
  const held = session.filter((b) => !uid || b.uid === uid)
  if (!folder) return [...held, ...local().filter((b) => !uid || b.uid === uid)]
  await migrate()
  return [...held, ...(await folder.history(uid))].sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * Inserts or updates (by id). Never throws: a failed save must not break a write to the drone. A copy of a
 * drone that is not the pilot's stays in memory only (it is still there to undo the write while the app is open).
 */
export async function storeBackup(b: Backup): Promise<void> {
  if ((await resolveOwner(b.uid)) !== 'mine') {
    const i = b.id ? session.findIndex((x) => x.id === b.id) : -1
    if (i >= 0) session[i] = b; else session.unshift(b)
    notify()
    return
  }
  try {
    if (folder) { await migrate(); await folder.saveEntry(b) } else {
      const rest = local().filter((x) => !b.id || x.id !== b.id)
      localStorage.setItem(LOCAL, JSON.stringify([b, ...rest].slice(0, LOCAL_KEPT)))
    }
  } catch { /* storage full or blocked; the copy can still be downloaded from the result */ }
  notify()
}

export async function afterFolderChange<T>(job: Promise<T>): Promise<T> {
  try { return await job } finally { notify() }
}

/** Change log, refreshed whenever an entry is stored or the folder changes. */
export function useBackups(uid?: string): Backup[] {
  const [list, setList] = useState<Backup[]>([])
  useEffect(() => {
    let live = true
    const update = () => { void listBackups(uid).then((l) => { if (live) setList(l) }) }
    update()
    window.addEventListener('dw-backups', update)
    window.addEventListener('storage', update)
    return () => { live = false; window.removeEventListener('dw-backups', update); window.removeEventListener('storage', update) }
  }, [uid])
  return list
}
