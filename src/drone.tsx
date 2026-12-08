// Shared drone connection: one serial link for the whole app, used by every section.
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { applySettings, readBackup, type ApplyOptions, type ApplyResult, type ApplyStep, type Change } from './core/cli'
import { eraseFlash, isArmed, readInfo, rebootToMassStorage, StorageNotReady, type FcInfo } from './core/fc'
import { MspClient, MspError } from './core/msp'
import { SerialConnection } from './core/serial'
import { storeBackup, type Backup } from './history'

export { listBackups, type Backup } from './history'

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

interface DroneState {
  info: FcInfo | null
  client: MspClient | null
  connecting: boolean
  rebooting: boolean
  error: string
  connect(): Promise<void>
  disconnect(): Promise<void>
  refresh(): Promise<void>
  erase(onWait: (s: number) => void): Promise<void>
  apply(changes: Change[], onStep: (s: ApplyStep) => void, opts?: ApplyOptions & { undoOf?: string }): Promise<ApplyResult & { backup: string; reconnected: boolean }>
  snapshot(): Promise<{ reconnected: boolean }>
  /** Reboots the FC as a flash drive for its SD card; false if the firmware cannot (it then reconnects). */
  massStorage(): Promise<boolean>
  /** After flash-drive mode: waits until the FC is back as a normal port (USB replugged) and connects. */
  returnFromCard(signal: AbortSignal): Promise<boolean>
}

const Ctx = createContext<DroneState>(null!)

export function DroneProvider({ children, lostText }: { children: ReactNode; lostText: string }) {
  const [info, setInfo] = useState<FcInfo | null>(null)
  const [client, setClient] = useState<MspClient | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [rebooting, setRebooting] = useState(false)
  const [error, setError] = useState('')
  const conn = useRef<SerialConnection | null>(null)
  const expectReboot = useRef(false)
  const cardIds = useRef<{ usbVendorId?: number; usbProductId?: number } | null>(null)

  const attach = useCallback(async (c: SerialConnection) => {
    c.onDisconnect = () => {
      conn.current = null; setClient(null)
      if (!expectReboot.current) { setInfo(null); setError(lostText) }
    }
    const mspClient = new MspClient(c)
    const fc = await readInfo(mspClient)
    conn.current = c; setClient(mspClient); setInfo(fc); setError('')
    return fc
  }, [lostText])

  const connect = useCallback(async () => {
    setError(''); setConnecting(true)
    let c: SerialConnection | null = null
    try {
      c = await SerialConnection.choose()
      await attach(c)
    } catch (e) {
      await c?.close()
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }, [attach])

  const disconnect = useCallback(async () => {
    await conn.current?.close()
    conn.current = null; setClient(null); setInfo(null)
  }, [])

  const refresh = useCallback(async () => {
    if (client) setInfo(await readInfo(client))
  }, [client])

  const erase = useCallback(async (onWait: (s: number) => void) => {
    if (!client) throw new Error('not connected')
    await eraseFlash(client, onWait)
    setInfo(await readInfo(client))
  }, [client])

  const apply = useCallback(async (changes: Change[], onStep: (s: ApplyStep) => void, opts: ApplyOptions & { undoOf?: string } = {}) => {
    const c = conn.current
    if (!c || !client || !info) throw new Error('not connected')
    if (await isArmed(client)) throw new Error('armed')
    const ids = c.ids
    let backup = ''
    let entry: Backup | null = null
    expectReboot.current = true
    setRebooting(true)
    try {
      let result: ApplyResult
      try {
        result = await applySettings(c, changes, onStep, (text) => {
          backup = text
          entry = { id: newId(), uid: info.uid, board: info.boardName, firmware: info.firmware, date: new Date().toISOString(), text, status: 'pending', changes, simplifiedApply: opts.simplifiedApply, undoOf: opts.undoOf }
          void storeBackup(entry)
        }, opts)
        if (entry) await storeBackup({ ...(entry as Backup), status: 'saved', before: result.before, after: result.after })
      } catch (e) {
        // CLI errors end with `exit`: the FC reboots and drops every change, so nothing was saved.
        if (entry) await storeBackup({ ...(entry as Backup), status: 'failed' })
        throw e
      } finally {
        // Both save and exit reboot the FC; reconnect either way.
        await c.close()
        conn.current = null; setClient(null)
      }
      let reconnected = false
      try {
        const fc = await attach(await SerialConnection.reconnect(ids))
        reconnected = fc.uid === info.uid
      } catch { /* user can reconnect by hand */ }
      return { ...result, backup, reconnected }
    } catch (e) {
      try { await attach(await SerialConnection.reconnect(ids)) } catch { setInfo(null) }
      throw e
    } finally {
      expectReboot.current = false
      setRebooting(false)
    }
  }, [client, info, attach])

  const snapshot = useCallback(async () => {
    const c = conn.current
    if (!c || !client || !info) throw new Error('not connected')
    if (await isArmed(client)) throw new Error('armed')
    const ids = c.ids
    expectReboot.current = true
    setRebooting(true)
    try {
      try {
        const text = await readBackup(c)
        await storeBackup({ id: newId(), uid: info.uid, board: info.boardName, firmware: info.firmware, date: new Date().toISOString(), text, status: 'manual' })
      } finally {
        // Leaving the CLI reboots the FC.
        await c.close()
        conn.current = null; setClient(null)
      }
      try {
        const fc = await attach(await SerialConnection.reconnect(ids))
        return { reconnected: fc.uid === info.uid }
      } catch { setInfo(null); return { reconnected: false } }
    } finally {
      expectReboot.current = false
      setRebooting(false)
    }
  }, [client, info, attach])

  const massStorage = useCallback(async () => {
    const c = conn.current
    if (!c || !client || !info) throw new Error('not connected')
    // The serial port goes away now; that is expected, not a lost connection.
    const lost = c.onDisconnect
    let gone = false
    c.onDisconnect = () => { gone = true }
    let msc: boolean
    try {
      msc = await rebootToMassStorage(client, info.api)
    } catch (e) {
      // The FC often drops USB for the reboot before its reply gets through: that is success.
      if (!(e instanceof MspError) || e instanceof StorageNotReady) { c.onDisconnect = lost; throw e }
      for (let i = 0; i < 20 && !gone; i++) await new Promise((r) => setTimeout(r, 100))
      if (!gone) { c.onDisconnect = lost; throw e }
      msc = true
    }
    cardIds.current = c.ids
    await c.close()
    conn.current = null; setClient(null); setInfo(null)
    if (!msc) {
      setRebooting(true)
      try { await attach(await SerialConnection.reconnect(c.ids)) } catch { /* user can reconnect by hand */ } finally { setRebooting(false) }
    }
    return msc
  }, [client, info, attach])

  const returnFromCard = useCallback(async (signal: AbortSignal) => {
    const ids = cardIds.current
    if (!ids) return false
    while (!signal.aborted) {
      try {
        const c = await SerialConnection.reconnect(ids, 5000)
        if (signal.aborted) { await c.close(); return false }
        await attach(c)
        cardIds.current = null
        return true
      } catch { /* still a flash drive or unplugged; keep waiting */ }
    }
    return false
  }, [attach])

  return (
    <Ctx.Provider value={{ info, client, connecting, rebooting, error, connect, disconnect, refresh, erase, apply, snapshot, massStorage, returnFromCard }}>
      {children}
    </Ctx.Provider>
  )
}

export const useDrone = () => useContext(Ctx)
