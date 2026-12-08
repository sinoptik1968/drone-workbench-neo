import { describe, expect, it } from 'vitest'
import { DataFolder, NAMES, type Backup, type FilesApi } from './dataFolder'

/** In-memory data folder; "trash" keeps what was moved there. */
class MemFiles implements FilesApi {
  files = new Map<string, string | Uint8Array>()
  trashed: string[] = []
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
  async readBytes(rel: string) { const v = this.files.get(rel); return v instanceof Uint8Array ? v : typeof v === 'string' ? new TextEncoder().encode(v) : null }
  async write(rel: string, data: string | Uint8Array) { this.files.set(rel, data) }
  async exists(rel: string) { return [...this.files.keys()].some((p) => p === rel || p.startsWith(`${rel}/`)) }
  async trash(rel: string) {
    for (const p of [...this.files.keys()]) if (p === rel || p.startsWith(`${rel}/`)) { this.files.delete(p); this.trashed.push(p) }
  }
  async open() {}
  async rename(from: string, to: string) {
    if (await this.exists(to)) throw new Error('taken')
    for (const [p, v] of [...this.files]) if (p === from || p.startsWith(`${from}/`)) { this.files.delete(p); this.files.set(to + p.slice(from.length), v) }
  }
}

const copy = (over: Partial<Backup> = {}): Backup => ({
  id: 'a1', uid: '3C0034000A51343033393530', board: 'SPEEDYBEEF405MINI', firmware: '2026.6.1',
  date: '2026-10-31T00:56:00.000Z', text: '# version\nset dyn_notch_count = 1\n', status: 'manual', ...over,
})

describe('data folder', () => {
  it('creates one folder per drone with a passport, a readable copy and a history without the text', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveEntry(copy())
    const dirs = (await fs.list('')).filter((e) => e.dir).map((e) => e.name)
    expect(dirs).toEqual(['SPEEDYBEEF405MINI 393530'])
    const dir = dirs[0]
    expect(JSON.parse((await fs.read(`${dir}/${NAMES.passport}`))!)).toMatchObject({ uid: '3C0034000A51343033393530', board: 'SPEEDYBEEF405MINI' })
    const copies = await fs.list(`${dir}/${NAMES.copies}`)
    expect(copies).toHaveLength(1)
    expect(copies[0].name).toMatch(/^2026-10-31 \d\d-56-00\.txt$/)
    expect(await fs.read(`${dir}/${NAMES.copies}/${copies[0].name}`)).toContain('set dyn_notch_count = 1')
    expect(await fs.read(`${dir}/${NAMES.history}`)).not.toContain('dyn_notch_count')
    expect((await f.history())[0]).toMatchObject({ id: 'a1', text: copy().text, file: copies[0].name })
  })

  it('updates an entry in place (pending → saved) and keeps one copy file', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await Promise.all([
      f.saveEntry(copy({ status: 'pending', changes: [{ name: 'dyn_idle_min_rpm', value: 30 }] })),
      f.saveEntry(copy({ status: 'saved', changes: [{ name: 'dyn_idle_min_rpm', value: 30 }], before: { dyn_idle_min_rpm: 0 }, after: { dyn_idle_min_rpm: 30 } })),
    ])
    const h = await f.history()
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ status: 'saved', after: { dyn_idle_min_rpm: 30 } })
    expect(await fs.list(`SPEEDYBEEF405MINI 393530/${NAMES.copies}`)).toHaveLength(1)
  })

  it('keeps drones apart and finds an existing folder again after a restart', async () => {
    const fs = new MemFiles()
    await new DataFolder(fs).saveEntry(copy())
    await new DataFolder(fs).saveEntry(copy({ id: 'b1', uid: '00000000000000000000ABCDEF', board: 'MAMBAF722' }))
    const again = new DataFolder(fs)
    await again.saveEntry(copy({ id: 'a2', date: '2026-10-31T01:10:00.000Z' }))
    expect((await again.drones()).map((d) => d.dir).sort()).toEqual(['MAMBAF722 ABCDEF', 'SPEEDYBEEF405MINI 393530'])
    expect((await again.history('3C0034000A51343033393530')).map((b) => b.id)).toEqual(['a2', 'a1'])
  })

  it('★ reference: a new one replaces the old (old goes to the Trash)', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.setReference(copy(), 'first')
    await f.setReference(copy({ id: 'a2', text: 'set p_roll = 70\n' }), 'flies great')
    const ref = await f.reference('3C0034000A51343033393530')
    expect(ref).toMatchObject({ note: 'flies great', sourceId: 'a2', text: 'set p_roll = 70\n' })
    expect(fs.trashed.some((p) => p.endsWith('настройки.txt'))).toBe(true)
  })

  it('finds a log already saved with the same bytes (the card had no new flight)', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveLog('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', 'A-LOG00001.bbl', new Uint8Array([1, 2, 3]))
    expect(await f.sameLog('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', new Uint8Array([1, 2, 3]))).toBe('A-LOG00001.bbl')
    expect(await f.sameLog('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', new Uint8Array([1, 2, 4]))).toBeNull()
    expect(await f.sameLog('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', new Uint8Array([1, 2]))).toBeNull()
  })

  it('«keep only the reference» trashes copies, logs and history; passport and reference stay', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveEntry(copy())
    await f.saveLog('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', 'flight.bbl', new Uint8Array([1, 2, 3]))
    await f.setReference(copy(), 'base')
    const [before] = await f.overview()
    expect(before).toMatchObject({ copies: 1, logs: 1, reference: { note: 'base' } })
    await f.cleanup('3C0034000A51343033393530')
    const [after] = await f.overview()
    expect(after).toMatchObject({ copies: 0, logs: 0, reference: { note: 'base' } })
    expect(await f.history()).toEqual([])
    expect(await fs.read(`SPEEDYBEEF405MINI 393530/${NAMES.passport}`)).not.toBeNull()
    expect(fs.trashed.length).toBe(3)
  })

  it('moves entries from browser storage once and skips them the second time', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    const old = [copy({ id: 'n2', date: '2026-10-31T01:00:00.000Z' }), copy({ id: 'n1' })]
    expect(await f.migrate(old)).toBe(2)
    expect(await f.migrate(old)).toBe(0)
    expect((await f.history()).map((b) => b.id)).toEqual(['n2', 'n1'])
  })

  it('keeps the flight style in the passport without touching the rest', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveEntry(copy())
    await f.updateMeta('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', { style: 'free-hard' })
    expect(await new DataFolder(fs).meta('3C0034000A51343033393530')).toMatchObject({ uid: '3C0034000A51343033393530', board: 'SPEEDYBEEF405MINI', style: 'free-hard' })
    expect(await f.history()).toHaveLength(1)
  })

  it('names the drone from its passport: the folder follows, history and copies stay with it', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveEntry(copy())
    await f.updateMeta('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', { passport: { frameInch: 3.5, motorKv: 2850 } })
    expect(await f.rename('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', 'Mario 3.5')).toBe('Mario 3.5')
    const again = new DataFolder(fs)
    expect(await again.meta('3C0034000A51343033393530')).toMatchObject({ name: 'Mario 3.5', passport: { frameInch: 3.5, motorKv: 2850 } })
    expect(await again.history('3C0034000A51343033393530')).toHaveLength(1)
    expect((await fs.list('')).map((e) => e.name)).toEqual(['Mario 3.5'])
  })

  it('a second drone with the same name gets its own folder', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.rename('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', 'Mario')
    expect(await f.rename('00000000000000000000ABCDEF', 'MAMBAF722', 'Mario')).toBe('Mario (2)')
    expect(await f.rename('3C0034000A51343033393530', 'SPEEDYBEEF405MINI', 'Mario')).toBe('Mario')
  })
})

describe('removing a drone', () => {
  it('moves its whole folder to the Trash and forgets it', async () => {
    const fs = new MemFiles(), f = new DataFolder(fs)
    await f.saveEntry(copy())
    await f.saveLog(copy().uid, copy().board, 'A-2026-11-01-23-14.bbl', new Uint8Array([1]))
    expect((await f.garage()).length).toBe(1)
    await f.removeDrone(copy().uid)
    expect(await f.garage()).toEqual([])
    expect(fs.trashed.some((p) => p.endsWith('A-2026-11-01-23-14.bbl'))).toBe(true)
    expect(fs.trashed.some((p) => p.endsWith(NAMES.passport))).toBe(true)
  })
})
