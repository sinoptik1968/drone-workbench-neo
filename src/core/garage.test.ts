import { describe, expect, it } from 'vitest'
import { DataFolder, logDate, newestFirstLogs, NAMES, type FilesApi } from './dataFolder'
import { comparePassports, compareSettings, shownSetting } from './garage'

class MemFiles implements FilesApi {
  files = new Map<string, string | Uint8Array>()
  async root() { return '/home/pilot/Drone Workbench' }
  async list(rel: string) {
    const prefix = rel ? `${rel}/` : ''
    const out = new Map<string, boolean>()
    for (const p of this.files.keys()) {
      if (!p.startsWith(prefix)) continue
      const [name, ...rest] = p.slice(prefix.length).split('/')
      out.set(name, rest.length > 0 || out.get(name) === true)
    }
    return [...out].map(([name, dir]) => ({ name, dir }))
  }
  async read(rel: string) { const v = this.files.get(rel); return typeof v === 'string' ? v : null }
  async readBytes(rel: string) { const v = this.files.get(rel); return v instanceof Uint8Array ? v : null }
  async write(rel: string, data: string | Uint8Array) { this.files.set(rel, data) }
  async exists(rel: string) { return this.files.has(rel) }
  async trash() {}
  async open() {}
  async rename() {}
}

describe('my drones', () => {
  it('sorts logs by the date in their names', () => {
    expect(logDate('SPEEDYBEEF405V4-2026-11-04-08-16-LOG00001.bbl')).toEqual(new Date(2026, 10, 4, 8, 16))
    expect(logDate('btfl_001.bbl')).toBeNull()
    expect(newestFirstLogs(['A-2026-11-01-23-14.bbl', 'btfl_001.bbl', 'A-2026-11-04-07-40.bbl'])).toEqual(['A-2026-11-04-07-40.bbl', 'A-2026-11-01-23-14.bbl', 'btfl_001.bbl'])
  })

  it('lists every drone with its logs, copies and the last write, without touching anything', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    fs.files.set(`V4/${NAMES.passport}`, JSON.stringify({ uid: 'u1', board: 'SPEEDYBEEF405V4', name: 'Десятка', created: '', passport: { propInch: 10 } }))
    fs.files.set(`V4/${NAMES.logs}/V4-2026-11-02-00-07.bbl`, new Uint8Array([1]))
    fs.files.set(`V4/${NAMES.logs}/V4-2026-11-04-08-16.bbl`, new Uint8Array([2]))
    fs.files.set(`V4/${NAMES.history}`, JSON.stringify([
      { uid: 'u1', board: 'SPEEDYBEEF405V4', date: '2026-11-04T10:00:00.000Z', status: 'saved', firmware: '2026.6.2', file: 'a.txt' },
      { uid: 'u1', board: 'SPEEDYBEEF405V4', date: '2026-11-03T10:00:00.000Z', status: 'manual', file: 'b.txt' },
    ]))
    fs.files.set(`V4/${NAMES.copies}/a.txt`, 'x')
    fs.files.set(`MINI/${NAMES.passport}`, JSON.stringify({ uid: 'u2', board: 'SPEEDYBEEF405MINI', name: 'Mini', created: '' }))
    const before = new Map(fs.files)
    const g = await f.garage()
    expect(g.map((d) => d.meta.name).sort()).toEqual(['Mini', 'Десятка'])
    const v4 = g.find((d) => d.meta.uid === 'u1')!
    expect(v4.logs[0]).toBe('V4-2026-11-04-08-16.bbl')
    expect(v4).toMatchObject({ copies: 1, lastWrite: '2026-11-04T10:00:00.000Z', firmware: '2026.6.2' })
    expect(g.find((d) => d.meta.uid === 'u2')).toMatchObject({ logs: [], copies: 0, lastWrite: null })
    expect(await f.readLog('V4', v4.logs[0])).toEqual(new Uint8Array([2]))
    expect(fs.files).toEqual(before)
  })

  it('shows two drones side by side, only what differs counts', () => {
    const a = { firmwareVersion: '2026.6.2', looptime: 125, pid_process_denom: 2, rollPID: [35, 63, 23, 31, 47], rates_type: 3, dshot_bidir: 1, motor_poles: 14, gyro_lowpass_hz: 175 }
    const b = { firmwareVersion: '2026.6.2', looptime: 125, pid_process_denom: 1, rollPID: [45, 80, 30, 40, 100], rates_type: 0, dshot_bidir: 1, motor_poles: 12 }
    expect(shownSetting(a, 'pid_loop')).toBe('4.0 kHz')
    expect(shownSetting(a, 'rates_type')).toBe('ACTUAL')
    const rows = compareSettings(a, b)
    const diff = Object.fromEntries(rows.filter((r) => !r.same).map((r) => [r.name, [r.a, r.b]]))
    expect(diff).toEqual({
      pid_loop: ['4.0 kHz', '8.0 kHz'], rollPID: ['35 / 63 / 23 / 31 / 47', '45 / 80 / 30 / 40 / 100'], rates_type: ['ACTUAL', 'BETAFLIGHT'],
      motor_poles: ['14', '12'], gyro_lowpass_hz: ['175', '—'],
    })
    expect(rows.find((r) => r.name === 'dshot_bidir')).toMatchObject({ a: 'ON', same: true })
    expect(compareSettings(a, null).every((r) => r.b === '—')).toBe(true)
    expect(comparePassports({ propInch: 10, motorKv: 900 }, { propInch: 5, motorKv: 900 })).toEqual([
      { group: 'build', name: 'propInch', a: '10', b: '5', same: false },
      { group: 'build', name: 'motorKv', a: '900', b: '900', same: true },
    ])
  })
})
