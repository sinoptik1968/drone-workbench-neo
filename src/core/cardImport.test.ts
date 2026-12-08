import { describe, expect, it } from 'vitest'
import { boardFromLog, droneOf, importCard, isFcCardLog, logMatchesFc, uidFromLog, type LogStore } from './cardImport'

const MARK = 'H Product:Blackbox flight data recorder by Nicholas Sherlock\n'

/** A tiny but valid recording: header with the chip number, one I frame, end of log. */
function log(lines: string[], frameByte: number): Uint8Array {
  const head = MARK + ['Data version:2', 'I interval:32', 'P interval:1', 'Field I name:loopIteration,time', 'Field I signed:0,0',
    'Field I predictor:0,0', 'Field I encoding:1,1', 'Field P predictor:6,2', 'Field P encoding:9,0', ...lines].map((l) => `H ${l}\n`).join('')
  return new Uint8Array([...new TextEncoder().encode(head), 0x49, 0, frameByte, 0x45, 0xff, ...new TextEncoder().encode('End of log'), 0])
}

/** A data folder in memory. */
function memoryStore(drones: { uid: string; board: string; dir: string; logs?: Uint8Array[] }[]): LogStore & { saved: string[] } {
  const saved: string[] = []
  const find = (uid: string, board: string) => {
    let d = drones.find((x) => x.uid === uid)
    if (!d) { d = { uid, board, dir: `${board} ${uid.slice(-6)}`, logs: [] }; drones.push(d) }
    return d
  }
  return {
    saved,
    drones: async () => drones.map((d) => ({ dir: d.dir, meta: { uid: d.uid, board: d.board, name: d.dir } })),
    sameLog: async (uid, board, bytes) => (find(uid, board).logs ?? []).some((b) => b.length === bytes.length && b.every((x, i) => x === bytes[i])) ? 'old.bbl' : null,
    saveLog: async (uid, board, name, bytes) => { const d = find(uid, board); (d.logs ??= []).push(bytes); saved.push(`${d.dir}/логи/${name}`); return `${d.dir}/логи/${name}` },
  }
}

const V4 = { uid: '1C004B001051353332333730', board: 'SPEEDYBEEF405V4', dir: 'SPEEDYBEEF405V4 333730' }
const MINI = { uid: '3C0034000A51343033393530', board: 'SPEEDYBEEF405MINI', dir: 'SPEEDYBEEF405MINI 393530' }

describe('card import', () => {
  it('turns the log’s DeviceUID into the chip number the app reads over USB', () => {
    // His 10" quad: the log says 004b001c33355110…, the passport 1C004B0010513533….
    expect(uidFromLog('004b001c3335511030373332')).toBe(V4.uid)
    expect(uidFromLog('short')).toBeNull()
    expect(uidFromLog(undefined)).toBeNull()
    expect(boardFromLog('SPBE SPEEDYBEEF405V4')).toBe('SPEEDYBEEF405V4')
  })

  it('knows Betaflight card logs and nothing else', () => {
    expect(isFcCardLog('LOGS/LOG00002.BFL')).toBe(true)
    expect(isFcCardLog('BTFL_BLACKBOX_LOG_20250101_120000.BBL')).toBe(true)
    expect(isFcCardLog('GitHub — проект в облаке.txt')).toBe(false)
    expect(isFcCardLog('Логи/SPEEDYBEEF405V4/x.bbl')).toBe(false)
  })

  it('finds the drone by chip number, else by its board when only one drone has it', () => {
    const drones = [{ ...V4, name: V4.dir }, { ...MINI, name: MINI.dir }]
    expect(droneOf({ DeviceUID: '004b001c3335511030373332', 'Board information': 'SPBE SPEEDYBEEF405V4' }, drones)).toEqual({ uid: V4.uid, board: V4.board, known: true })
    expect(droneOf({ 'Board information': 'SPBE SPEEDYBEEF405MINI' }, drones)).toEqual({ uid: MINI.uid, board: MINI.board, known: true })
    expect(droneOf({ 'Board information': 'SPBE SPEEDYBEEF405MINI' }, [...drones, { uid: 'X', board: 'SPEEDYBEEF405MINI', name: 'second' }])).toBeNull()
    // A drone the app has not met: a new folder by its chip number.
    expect(droneOf({ DeviceUID: '0027003d3333510f36393332', 'Board information': 'SPBE SPEEDYBEEF7V3' }, drones)).toEqual({ uid: '3D0027000F51333332333936', board: 'SPEEDYBEEF7V3', known: false })
  })

  it('stores only new flights, each in its drone’s folder, newest last', async () => {
    const old = log(['Board information:SPBE SPEEDYBEEF405V4', 'DeviceUID:004b001c3335511030373332'], 1)
    const fresh = log(['Board information:SPBE SPEEDYBEEF405V4', 'DeviceUID:004b001c3335511030373332'], 2)
    const store = memoryStore([{ ...V4, logs: [old] }, { ...MINI }])
    const files: Record<string, Uint8Array> = { 'LOGS/LOG00001.BFL': old, 'LOGS/LOG00002.BFL': fresh }
    const r = await importCard({ read: async (_v, p) => files[p] }, store, 'BLACKBOX',
      [{ path: 'LOGS/LOG00002.BFL', size: 1, mtime: 2 }, { path: 'LOGS/LOG00001.BFL', size: 1, mtime: 1 }], new Date(2026, 10, 25, 9, 5))
    expect(r.already).toBe(1)
    expect(r.added.map((a) => a.name)).toEqual(['SPEEDYBEEF405V4-2026-11-25-09-05-LOG00002.bbl'])
    expect(store.saved).toEqual(['SPEEDYBEEF405V4 333730/логи/SPEEDYBEEF405V4-2026-11-25-09-05-LOG00002.bbl'])
    expect(r.drones).toEqual(['SPEEDYBEEF405V4 333730'])
    // The same card again: nothing new.
    const again = await importCard({ read: async (_v, p) => files[p] }, store, 'BLACKBOX', [{ path: 'LOGS/LOG00002.BFL', size: 1, mtime: 2 }])
    expect(again.added).toEqual([])
    expect(again.already).toBe(1)
  })

  it('leaves logs that cannot tell their drone, and ignores files that are not logs', async () => {
    const noUid = log(['Board information:SPBE SPEEDYBEEF405V4'], 3)
    const store = memoryStore([{ ...V4 }, { uid: 'OTHER', board: 'SPEEDYBEEF405V4', dir: 'second V4' }])
    const files: Record<string, Uint8Array> = { 'LOGS/LOG00003.BFL': noUid, 'LOGS/LOG00004.BFL': new TextEncoder().encode('not a log') }
    const r = await importCard({ read: async (_v, p) => files[p] }, store, 'X',
      [{ path: 'LOGS/LOG00003.BFL', size: 1, mtime: 1 }, { path: 'LOGS/LOG00004.BFL', size: 1, mtime: 2 }])
    expect(r.unknown).toEqual(['LOGS/LOG00003.BFL'])
    expect(r.added).toEqual([])
  })
})

describe('writing advice from a log', () => {
  const v4 = { uid: V4.uid, boardName: 'SPEEDYBEEF405V4', firmware: '2026.6.2' }
  const logV4 = { DeviceUID: '004b001c3335511030373332', 'Board information': 'SPBE SPEEDYBEEF405V4', firmwareVersion: '2026.6.2' }
  it('only into the very chip the log was recorded on', () => {
    expect(logMatchesFc(logV4, v4)).toBe('same-chip')
    // The FC reports 2026 versions as «26.6.2» over MSP.
    expect(logMatchesFc(logV4, { ...v4, firmware: '26.6.2' })).toBe('same-chip')
    // Another V4 with the same board and firmware: refused by the chip number.
    expect(logMatchesFc(logV4, { ...v4, uid: '2D0054000551353232393539' })).toBe('other-chip')
    expect(logMatchesFc(logV4, { ...v4, firmware: '2026.12.0' })).toBe('same-chip-other-firmware')
  })
  it('falls back to board and firmware for logs without a chip number', () => {
    const old = { 'Board information': 'GEPR GEPRCF405', firmwareVersion: '4.4.3' }
    expect(logMatchesFc(old, { uid: 'X', boardName: 'GEPRCF405', firmware: '4.4.3' })).toBe('no-chip-same-board')
    expect(logMatchesFc(old, v4)).toBe('no-chip-other-board')
  })
})
