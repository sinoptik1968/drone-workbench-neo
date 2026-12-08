// The FC's SD card shown as a flash drive (standalone app only, electron/card.cjs).
export interface CardLog { path: string; size: number; mtime: number }
export interface CardApi {
  volumes(): Promise<string[]>
  logs(volume: string): Promise<CardLog[]>
  read(volume: string, rel: string): Promise<Uint8Array>
  eject(volume: string): Promise<void>
  open(volume: string): Promise<void>
  /** Asks the pilot to confirm the card in the system folder dialog; null when cancelled. */
  grant(volume: string, title: string): Promise<CardLog[] | null>
  /** Kernel version of the computer (os.release()); missing in older builds. */
  osRelease?(): Promise<string>
}

/**
 * Betaflight's mass-storage mode (the FC as a USB flash drive) hung the disk system of both his Macs. On macOS the
 * app reads the card from a card reader instead (components/CardWatcher.tsx does it by itself).
 */
export function mscRisky(platform: string, release: string): boolean {
  void release
  // Nov 2026: macOS 27 (FSKit FAT driver spinning at 100 % on the first directory read) and macOS 15 on the MacBook
  // both hung on the FC as a flash drive; a card reader reads the same card in seconds. On a Mac: card reader.
  return platform === 'darwin'
}

/** Set while the Drone page has the FC's own card open, so the card-reader watcher leaves that disk alone. */
export const cardSession = { busy: false }

const within = <T,>(p: Promise<T>, ms: number): Promise<T | 'timeout'> => Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])

/**
 * A card in a card reader: the first mounted disk with Blackbox logs (or one macOS refuses to show). A disk that
 * does not answer in a few seconds is skipped, so one stuck drive cannot hold up the search.
 */
export async function findReaderCard(api: CardApi, timeoutMs = 30000, signal?: AbortSignal, answerMs = 4000): Promise<{ volume: string; logs: CardLog[]; denied?: boolean } | null> {
  const deadline = Date.now() + timeoutMs
  const slow = new Set<string>()
  for (;;) {
    if (signal?.aborted) return null
    for (const v of await api.volumes()) {
      if (slow.has(v)) continue
      let r: CardLog[] | 'timeout' | null = null
      try { r = await within(api.logs(v), answerMs) } catch (e) {
        if (/EPERM|EACCES|not permitted/i.test(String(e))) return { volume: v, logs: [], denied: true }
        continue
      }
      if (r === 'timeout') { slow.add(v); continue }
      if (r?.length) return { volume: v, logs: newestFirst(r) }
    }
    if (Date.now() >= deadline) return null
    await new Promise((res) => setTimeout(res, 1000))
  }
}

export const card = typeof window === 'undefined' ? null : (window as unknown as { dwCard?: CardApi }).dwCard ?? null

/**
 * Waits for a disk that was not there before and has Blackbox logs on it. A disk shows up in /Volumes before
 * macOS has finished mounting it, so an empty new disk is accepted only after it stayed empty for a while.
 */
export async function waitForCard(api: CardApi, before: string[], timeoutMs = 40000, signal?: AbortSignal, settleMs = 8000): Promise<{ volume: string; logs: CardLog[]; denied?: boolean } | null> {
  const deadline = Date.now() + timeoutMs
  const seen = new Map<string, number>()
  while (Date.now() < deadline) {
    if (signal?.aborted) return null
    for (const v of await api.volumes()) {
      if (before.includes(v)) continue
      let logs: CardLog[] | null = null
      let denied = false
      try { logs = await api.logs(v) } catch (e) { denied = /EPERM|EACCES|not permitted/i.test(String(e)) }
      if (logs?.length) return { volume: v, logs: newestFirst(logs) }
      if (!logs && !denied) continue
      // Empty or refused: macOS may still be mounting it, or still asking the pilot for permission.
      if (!seen.has(v)) seen.set(v, Date.now())
      else if (Date.now() - seen.get(v)! >= settleMs) return { volume: v, logs: [], ...(denied ? { denied } : {}) }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  const empty = [...seen.keys()][0]
  return empty ? { volume: empty, logs: [] } : null
}

export const newestFirst = (logs: CardLog[]) => [...logs].sort((a, b) => b.mtime - a.mtime || b.path.localeCompare(a.path))
