// Per-drone data folder (standalone app): ~/Drone Workbench/<drone>/ with the passport, the change history,
// every settings copy as a readable .txt, downloaded logs and the ★ reference setup. File access comes in
// through FilesApi (Electron preload), so this logic is the same in tests.
import type { Change, Value } from './cli'
import type { Passport } from './passport'

export interface FilesApi {
  root(): Promise<string>
  list(rel: string): Promise<{ name: string; dir: boolean }[]>
  read(rel: string): Promise<string | null>
  /** The file as bytes (logs); null when it is not there. */
  readBytes(rel: string): Promise<Uint8Array | null>
  write(rel: string, data: string | Uint8Array): Promise<void>
  exists(rel: string): Promise<boolean>
  /** Moves to the Trash; never deletes outright. */
  trash(rel: string): Promise<void>
  open(rel: string): Promise<void>
  /** Renames a file or folder; refuses when the new name is taken. */
  rename(from: string, to: string): Promise<void>
}

/**
 * One entry of the change log: the full `diff all` taken before a write (or on request), what was
 * changed and how it ended.
 */
export interface Backup {
  id?: string
  uid: string
  board: string
  firmware?: string
  date: string
  text: string
  /** pending: backup taken, write running or interrupted; failed: nothing saved; manual: copy only. */
  status?: 'pending' | 'saved' | 'failed' | 'manual'
  changes?: Change[]
  before?: Record<string, Value>
  after?: Record<string, Value>
  simplifiedApply?: boolean
  /** This write undid the entry with that id. */
  undoOf?: string
  /** Settings copy inside «копії налаштувань», when stored in the data folder. */
  file?: string
}

export interface DroneMeta { uid: string; board: string; name: string; created: string; style?: string; passport?: Passport }

export interface GarageDrone {
  dir: string
  meta: DroneMeta
  /** Log file names, newest first. */
  logs: string[]
  copies: number
  reference: Omit<Reference, 'text'> | null
  /** ISO date of the last setting written to the drone through the app. */
  lastWrite: string | null
  /** Firmware from the newest settings copy or the reference, when there is one. */
  firmware: string | null
}

/** Date in a log file name (BOARD-2026-11-04-08-16….bbl), local time; null when the name has none. */
export function logDate(name: string): Date | null {
  const m = /(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)/.exec(name)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null
}

/** Newest first by the date in the name; names without a date go last, in reverse name order. */
export function newestFirstLogs(names: string[]): string[] {
  const t = (n: string) => logDate(n)?.getTime() ?? -1
  return [...names].sort((a, b) => t(b) - t(a) || b.localeCompare(a))
}

export interface Reference { date: string; note: string; board: string; firmware?: string; sourceId?: string; text: string }

export const NAMES = {
  passport: 'паспорт.json',
  history: 'история.json',
  copies: 'копии настроек',
  logs: 'логи',
  reference: '★ эталон',
} as const

const REF_INFO = `${NAMES.reference}/сведения.json`
const REF_TEXT = `${NAMES.reference}/настройки.txt`
const REF_NOTE = `${NAMES.reference}/заметка.txt`

const safeName = (s: string) => s.replace(/[/\\:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim()
const pad = (n: number) => String(n).padStart(2, '0')
/** Local time, readable in Finder and sortable: 2026-10-31 00-56-12. */
export const stamp = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

const parse = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback
  try { return JSON.parse(text) as T } catch { return fallback }
}

export class DataFolder {
  private dirs = new Map<string, string>()
  private scanned = false
  private queue: Promise<unknown> = Promise.resolve()
  private fs: FilesApi

  constructor(fs: FilesApi) { this.fs = fs }

  /** Read-modify-write of history files must not interleave. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job)
    this.queue = run.catch(() => undefined)
    return run
  }

  async drones(): Promise<{ dir: string; meta: DroneMeta }[]> {
    const out: { dir: string; meta: DroneMeta }[] = []
    for (const e of await this.fs.list('')) {
      if (!e.dir) continue
      const meta = parse<DroneMeta | null>(await this.fs.read(`${e.name}/${NAMES.passport}`), null)
      if (meta?.uid) { out.push({ dir: e.name, meta }); this.dirs.set(meta.uid, e.name) }
    }
    this.scanned = true
    return out
  }

  /** Folder of this drone; created with a passport on first use. */
  async droneDir(uid: string, board: string): Promise<string> {
    if (!this.dirs.has(uid) && !this.scanned) await this.drones()
    const known = this.dirs.get(uid)
    if (known) return known
    const taken = new Set((await this.fs.list('')).map((e) => e.name))
    const base = safeName(`${board || 'FC'} ${uid.slice(-6)}`)
    let dir = base
    for (let i = 2; taken.has(dir); i++) dir = `${base} (${i})`
    const meta: DroneMeta = { uid, board, name: `${board} ${uid.slice(-6)}`, created: new Date().toISOString() }
    await this.fs.write(`${dir}/${NAMES.passport}`, JSON.stringify(meta, null, 2))
    this.dirs.set(uid, dir)
    return dir
  }

  /** Merges fields into the drone's passport (creating the folder if needed). */
  updateMeta(uid: string, board: string, patch: Partial<Omit<DroneMeta, 'uid'>>): Promise<DroneMeta> {
    return this.serial(async () => {
      const dir = await this.droneDir(uid, board)
      const meta = { ...parse<DroneMeta>(await this.fs.read(`${dir}/${NAMES.passport}`), { uid, board, name: board, created: new Date().toISOString() }), ...patch, uid }
      await this.fs.write(`${dir}/${NAMES.passport}`, JSON.stringify(meta, null, 2))
      return meta
    })
  }

  /**
   * Gives the drone a name from its passport; the folder takes the same name, so Finder shows «Mario 3.5»
   * instead of «SPEEDYBEEF405MINI 393530». Returns the folder name.
   */
  rename(uid: string, board: string, name: string): Promise<string> {
    return this.serial(async () => {
      const dir = await this.droneDir(uid, board)
      const meta = parse<DroneMeta>(await this.fs.read(`${dir}/${NAMES.passport}`), { uid, board, name: board, created: new Date().toISOString() })
      const wanted = safeName(name)
      if (!wanted) throw new Error('empty name')
      let next = dir
      if (wanted !== dir) {
        const taken = new Set((await this.fs.list('')).map((e) => e.name))
        next = wanted
        for (let i = 2; taken.has(next); i++) next = `${wanted} (${i})`
        await this.fs.rename(dir, next)
        this.dirs.set(uid, next)
      }
      await this.fs.write(`${next}/${NAMES.passport}`, JSON.stringify({ ...meta, name: name.trim(), uid }, null, 2))
      return next
    })
  }

  async meta(uid: string): Promise<DroneMeta | null> {
    if (!this.scanned) await this.drones()
    const dir = this.dirs.get(uid)
    return dir ? parse<DroneMeta | null>(await this.fs.read(`${dir}/${NAMES.passport}`), null) : null
  }

  /** History of one drone, or of all drones, newest first, with the settings text loaded. */
  async history(uid?: string): Promise<Backup[]> {
    const drones = (await this.drones()).filter((d) => !uid || d.meta.uid === uid)
    const all: Backup[] = []
    for (const d of drones) {
      for (const b of parse<Backup[]>(await this.fs.read(`${d.dir}/${NAMES.history}`), [])) {
        const text = b.file ? (await this.fs.read(`${d.dir}/${NAMES.copies}/${b.file}`)) ?? '' : ''
        all.push({ ...b, text })
      }
    }
    return all.sort((a, b) => b.date.localeCompare(a.date))
  }

  /** Inserts or updates (by id) an entry; the settings text goes to its own file once. */
  saveEntry(b: Backup): Promise<void> {
    return this.serial(async () => {
      const dir = await this.droneDir(b.uid, b.board)
      const list = parse<Backup[]>(await this.fs.read(`${dir}/${NAMES.history}`), [])
      const old = b.id ? list.find((x) => x.id === b.id) : undefined
      let file = b.file ?? old?.file
      if (!file && b.text) {
        const names = new Set((await this.fs.list(`${dir}/${NAMES.copies}`)).map((e) => e.name))
        const base = stamp(b.date)
        file = `${base}.txt`
        for (let i = 2; names.has(file); i++) file = `${base} (${i}).txt`
        await this.fs.write(`${dir}/${NAMES.copies}/${file}`, b.text)
      }
      // The text lives in its own file; history.json keeps the entry without it.
      const next = [{ ...b, file }, ...list.filter((x) => !b.id || x.id !== b.id)].map(({ text: _text, ...e }) => e)
      await this.fs.write(`${dir}/${NAMES.history}`, JSON.stringify(next, null, 2))
    })
  }

  /** Copies entries kept in the browser storage by earlier versions; entries already present are skipped. */
  async migrate(entries: Backup[]): Promise<number> {
    const have = new Set((await this.history()).map((b) => b.id).filter(Boolean))
    let n = 0
    // Oldest first, so each drone's history keeps its order.
    for (const b of [...entries].reverse()) {
      if (b.id && have.has(b.id)) continue
      await this.saveEntry(b)
      n++
    }
    return n
  }

  /**
   * A log already in the drone's folder with exactly these bytes, or null. Downloading the same card or flash
   * again without a new flight gives the same file under a new name; before/after comparisons then compare a
   * flight with itself.
   */
  async sameLog(uid: string, board: string, bytes: Uint8Array): Promise<string | null> {
    const dir = await this.droneDir(uid, board)
    for (const f of await this.fs.list(`${dir}/${NAMES.logs}`).catch(() => [])) {
      if (f.dir) continue
      const old = await this.fs.readBytes(`${dir}/${NAMES.logs}/${f.name}`)
      if (old && old.length === bytes.length && old.every((b, i) => b === bytes[i])) return f.name
    }
    return null
  }

  async saveLog(uid: string, board: string, name: string, bytes: Uint8Array): Promise<string> {
    const dir = await this.droneDir(uid, board)
    const file = safeName(name)
    await this.fs.write(`${dir}/${NAMES.logs}/${file}`, bytes)
    return `${dir}/${NAMES.logs}/${file}`
  }

  async reference(uid: string): Promise<Reference | null> {
    if (!this.scanned) await this.drones()
    const dir = this.dirs.get(uid)
    if (!dir) return null
    const info = parse<Omit<Reference, 'text'> | null>(await this.fs.read(`${dir}/${REF_INFO}`), null)
    const text = await this.fs.read(`${dir}/${REF_TEXT}`)
    return info && text !== null ? { ...info, text } : null
  }

  /** Makes this settings copy the drone's reference; a previous reference goes to the Trash. */
  setReference(b: Backup, note: string): Promise<void> {
    return this.serial(async () => {
      const dir = await this.droneDir(b.uid, b.board)
      await this.fs.trash(`${dir}/${NAMES.reference}`)
      const info: Omit<Reference, 'text'> = { date: b.date, note, board: b.board, firmware: b.firmware, sourceId: b.id }
      await this.fs.write(`${dir}/${REF_TEXT}`, b.text)
      await this.fs.write(`${dir}/${REF_NOTE}`, `${note}\n\n${b.board}${b.firmware ? ` · Betaflight ${b.firmware}` : ''} · ${stamp(b.date)}\n`)
      await this.fs.write(`${dir}/${REF_INFO}`, JSON.stringify(info, null, 2))
    })
  }

  /** «Keep only the reference»: copies, logs and history go to the Trash; passport and reference stay. */
  cleanup(uid: string): Promise<void> {
    return this.serial(async () => {
      if (!this.scanned) await this.drones()
      const dir = this.dirs.get(uid)
      if (!dir) return
      for (const name of [NAMES.copies, NAMES.logs, NAMES.history]) await this.fs.trash(`${dir}/${name}`)
    })
  }

  /** Every drone folder with what is in it, for the overview and the clean-up prompt. */
  async overview(): Promise<{ dir: string; meta: DroneMeta; reference: Omit<Reference, 'text'> | null; copies: number; logs: number }[]> {
    const out = []
    for (const d of await this.drones()) {
      const reference = parse<Omit<Reference, 'text'> | null>(await this.fs.read(`${d.dir}/${REF_INFO}`), null)
      const copies = (await this.fs.list(`${d.dir}/${NAMES.copies}`)).filter((e) => !e.dir).length
      const logs = (await this.fs.list(`${d.dir}/${NAMES.logs}`)).filter((e) => !e.dir).length
      out.push({ ...d, reference, copies, logs })
    }
    return out
  }

  /**
   * Every drone for «My drones»: passport, its logs newest first, the newest log's bytes on request, how many
   * settings copies, the reference, and the date of the last write to the drone (from the change history).
   */
  async garage(): Promise<GarageDrone[]> {
    const out: GarageDrone[] = []
    for (const d of await this.drones()) {
      const logs = (await this.fs.list(`${d.dir}/${NAMES.logs}`)).filter((e) => !e.dir && /\.(bbl|bfl|txt)$/i.test(e.name)).map((e) => e.name)
      const copies = (await this.fs.list(`${d.dir}/${NAMES.copies}`)).filter((e) => !e.dir).length
      const reference = parse<Omit<Reference, 'text'> | null>(await this.fs.read(`${d.dir}/${REF_INFO}`), null)
      const history = parse<Backup[]>(await this.fs.read(`${d.dir}/${NAMES.history}`), []).sort((a, b) => b.date.localeCompare(a.date))
      out.push({
        dir: d.dir, meta: d.meta, logs: newestFirstLogs(logs), copies, reference,
        lastWrite: history.find((b) => b.status === 'saved')?.date ?? null,
        firmware: history.find((b) => b.firmware)?.firmware ?? reference?.firmware ?? null,
      })
    }
    return out
  }

  /** A log from a drone's folder, as bytes. */
  readLog(dir: string, name: string): Promise<Uint8Array | null> {
    return this.fs.readBytes(`${dir}/${NAMES.logs}/${name}`)
  }

  /** The drone's whole folder goes to the Trash (never deleted outright); the pilot empties the Trash. */
  removeDrone(uid: string): Promise<void> {
    return this.serial(async () => {
      if (!this.scanned) await this.drones()
      const dir = this.dirs.get(uid)
      if (!dir) return
      await this.fs.trash(dir)
      this.dirs.delete(uid)
    })
  }

  async open(uid?: string): Promise<void> {
    if (uid && !this.scanned) await this.drones()
    await this.fs.open(uid ? this.dirs.get(uid) ?? '' : '')
  }
}
