// A Blackbox card in a card reader: new flights go into their drone's folder by themselves.
//
// Which drone: Betaflight 2025.12+ writes «H DeviceUID:» in every log — the same chip number the app reads over
// USB (MSP_UID), with each 32-bit word's bytes in the opposite order. Older logs have none: then the board name
// decides, when only one of the pilot's drones has that board. Which flights are new: byte-for-byte against the
// logs already in that drone's folder, so nothing is stored twice.
import { readHeader } from './blackbox'
import type { CardApi, CardLog } from './card'

/** Logs as Betaflight names them on its card (LOGS/LOG00001.BFL, BTFL_BLACKBOX_LOG_….BBL): only such disks count. */
export const isFcCardLog = (path: string) => /^LOGS\/LOG\d+\.BFL$/i.test(path) || /^(BTFL_|LOG\d)[^/]*\.(BFL|BBL)$/i.test(path)

/** «004b001c33355110…» from a log header → «1C004B0010513533…» as the app shows the chip number. */
export function uidFromLog(deviceUid: unknown): string | null {
  const hex = typeof deviceUid === 'string' ? deviceUid.trim() : ''
  if (!/^[0-9a-f]{24}$/i.test(hex)) return null
  return hex.match(/.{8}/g)!.map((w) => w.match(/../g)!.reverse().join('')).join('').toUpperCase()
}

/** «SPBE SPEEDYBEEF405V4» → «SPEEDYBEEF405V4» (the manufacturer code comes first). */
export function boardFromLog(info: unknown): string {
  const words = String(info ?? '').trim().split(/\s+/).filter(Boolean)
  return words[words.length - 1] ?? ''
}

export interface KnownDrone { uid: string; board: string; name: string }

/** The drone a log belongs to, or null when the log cannot tell (no chip number, several drones with that board). */
export function droneOf(settings: Record<string, unknown>, drones: KnownDrone[]): { uid: string; board: string; known: boolean } | null {
  const board = boardFromLog(settings['Board information'])
  const uid = uidFromLog(settings.DeviceUID)
  if (uid) {
    const d = drones.find((x) => x.uid.toUpperCase() === uid)
    return { uid, board: d?.board ?? board, known: !!d }
  }
  const same = drones.filter((x) => board && x.board.toUpperCase() === board.toUpperCase())
  return same.length === 1 ? { uid: same[0].uid, board: same[0].board, known: true } : null
}

/** The part of the data folder the import needs (core/dataFolder.ts). */
export interface LogStore {
  drones(): Promise<{ dir: string; meta: { uid: string; board: string; name: string } }[]>
  sameLog(uid: string, board: string, bytes: Uint8Array): Promise<string | null>
  saveLog(uid: string, board: string, name: string, bytes: Uint8Array): Promise<string>
}

export interface ImportedLog { uid: string; board: string; drone: string; file: string; name: string; bytes: Uint8Array }

export interface ImportResult {
  added: ImportedLog[]
  /** Logs already in their drone's folder. */
  already: number
  /** Logs that do not say which drone they come from (old firmware, several drones with that board). */
  unknown: string[]
  /** Drones the card held flights of (folder names), new drones included. */
  drones: string[]
}

const two = (n: number) => String(n).padStart(2, '0')

/** Copies the card's new flights into their drones' folders. `logs` are the card's Blackbox logs, any order. */
export async function importCard(api: Pick<CardApi, 'read'>, store: LogStore, volume: string, logs: CardLog[], now = new Date()): Promise<ImportResult> {
  const known = (await store.drones()).map((d) => ({ uid: d.meta.uid, board: d.meta.board, name: d.dir }))
  const out: ImportResult = { added: [], already: 0, unknown: [], drones: [] }
  const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}-${two(now.getMinutes())}`
  // Oldest first, so the last one added is the newest flight.
  const ordered = [...logs].filter((l) => isFcCardLog(l.path)).sort((a, b) => a.mtime - b.mtime || a.path.localeCompare(b.path))
  for (const l of ordered) {
    const bytes = await api.read(volume, l.path)
    const settings = readHeader(bytes)
    if (!settings) continue // not a Blackbox log (or a damaged start)
    const d = droneOf(settings, known)
    if (!d) { out.unknown.push(l.path); continue }
    if (!d.known) known.push({ uid: d.uid, board: d.board, name: '' })
    const same = await store.sameLog(d.uid, d.board, bytes)
    const dir = (await store.drones()).find((x) => x.meta.uid === d.uid)?.dir ?? d.board
    if (!out.drones.includes(dir)) out.drones.push(dir)
    if (same) { out.already++; continue }
    const base = l.path.split('/').pop()!.replace(/\.(bfl|bbl)$/i, '')
    const name = `${d.board || 'FC'}-${when}-${base}.bbl`
    const file = await store.saveLog(d.uid, d.board, name, bytes)
    out.added.push({ uid: d.uid, board: d.board, drone: dir, file, name, bytes })
  }
  return out
}

/** Firmware year format «2026.6.2» or «4.5.1»; the FC reports «26.6.2» for 2026 versions over MSP. */
const fullFw = (fw: string) => fw.replace(/^(\d+)\./, (_, y) => (Number(y) < 100 && Number(y) >= 25 ? `${2000 + Number(y)}.` : `${y}.`))

/**
 * May advice from this log be written into the connected FC? With a chip number in the log only into that very
 * chip (and the same firmware, or the advice may not fit); older logs fall back to the board and firmware.
 */
export function logMatchesFc(settings: Record<string, unknown>, fc: { uid: string; boardName: string; firmware: string }):
  'same-chip' | 'other-chip' | 'same-chip-other-firmware' | 'no-chip-same-board' | 'no-chip-other-board' {
  const chip = uidFromLog(settings.DeviceUID)
  const logFw = String(settings.firmwareVersion ?? '')
  const fwOk = !logFw || logFw === fc.firmware || logFw === fullFw(fc.firmware)
  if (chip) return fc.uid.toUpperCase() !== chip ? 'other-chip' : fwOk ? 'same-chip' : 'same-chip-other-firmware'
  const board = String(settings['Board information'] ?? settings.boardInformation ?? '')
  const boardOk = !board || board.toUpperCase().includes(fc.boardName.toUpperCase())
  return boardOk && fwOk ? 'no-chip-same-board' : 'no-chip-other-board'
}
