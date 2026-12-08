import { describe, expect, it } from 'vitest'
import { blackboxStorage, type FcInfo } from './fc'
import { findReaderCard, mscRisky, newestFirst, waitForCard, type CardApi } from './card'

type S = Pick<FcInfo, 'blackbox' | 'flash' | 'sdcard'>
const bb = (device: NonNullable<FcInfo['blackbox']>['device']) => ({ device, rate: '1/2' })
const noFlash = { supported: false, ready: false, totalBytes: 0, usedBytes: 0 }
const noSd = { supported: false, state: 0, totalKb: 0, freeKb: 0 }

describe('blackboxStorage', () => {
  it('onboard flash with logs (F405 Mini)', () => {
    const s: S = { blackbox: bb('flash'), flash: { supported: true, ready: true, totalBytes: 8388608, usedBytes: 4000000 }, sdcard: noSd }
    expect(blackboxStorage(s)).toEqual({ kind: 'flash', usedBytes: 4000000, totalBytes: 8388608 })
  })
  it('SD card ready (F405 V4, read from the real drone)', () => {
    const s: S = { blackbox: bb('sdcard'), flash: noFlash, sdcard: { supported: true, state: 4, freeKb: 4154372, totalKb: 15351808 } }
    expect(blackboxStorage(s)).toEqual({ kind: 'sdcard', usedKb: 15351808 - 4154372, totalKb: 15351808 })
  })
  it('SD card missing, broken, still starting', () => {
    const sd = (state: number): S => ({ blackbox: bb('sdcard'), flash: noFlash, sdcard: { supported: true, state, freeKb: 0, totalKb: 0 } })
    expect(blackboxStorage(sd(0)).kind).toBe('sd-missing')
    expect(blackboxStorage(sd(1)).kind).toBe('sd-error')
    expect(blackboxStorage(sd(3)).kind).toBe('sd-busy')
  })
  it('flash chip that does not answer', () => {
    expect(blackboxStorage({ blackbox: bb('flash'), flash: noFlash, sdcard: null }).kind).toBe('flash-dead')
    expect(blackboxStorage({ blackbox: bb('flash'), flash: null, sdcard: null }).kind).toBe('flash-dead')
  })
  it('logging off but the flash still holds logs: they can be fetched', () => {
    expect(blackboxStorage({ blackbox: bb('none'), flash: { supported: true, ready: true, totalBytes: 100, usedBytes: 50 }, sdcard: null }).kind).toBe('flash')
  })
  it('nothing usable', () => {
    expect(blackboxStorage({ blackbox: bb('none'), flash: noFlash, sdcard: noSd }).kind).toBe('none')
    expect(blackboxStorage({ blackbox: null, flash: null, sdcard: null }).kind).toBe('none')
    expect(blackboxStorage({ blackbox: bb('serial'), flash: noFlash, sdcard: noSd }).kind).toBe('serial')
  })
})

describe('card logs', () => {
  it('newest first', () => {
    const logs = [{ path: 'LOGS/LOG00001.BFL', size: 1, mtime: 1 }, { path: 'LOGS/LOG00003.BFL', size: 1, mtime: 3 }, { path: 'LOGS/LOG00002.BFL', size: 1, mtime: 2 }]
    expect(newestFirst(logs).map((l) => l.path)).toEqual(['LOGS/LOG00003.BFL', 'LOGS/LOG00002.BFL', 'LOGS/LOG00001.BFL'])
  })
})

describe('waitForCard', () => {
  it('waits while a new disk is still mounting (looks empty at first)', async () => {
    let calls = 0
    const api: CardApi = {
      volumes: async () => ['Macintosh HD', 'BLACKBOX'],
      logs: async () => (++calls < 3 ? [] : [{ path: 'LOGS/LOG00013.BFL', size: 5, mtime: 1 }]),
      read: async () => new Uint8Array(), eject: async () => {}, open: async () => {},
    }
    const got = await waitForCard(api, ['Macintosh HD'], 10000)
    expect(got?.volume).toBe('BLACKBOX')
    expect(got?.logs.map((l) => l.path)).toEqual(['LOGS/LOG00013.BFL'])
  }, 10000)
  it('an empty card is reported after it stays empty', async () => {
    const api: CardApi = { volumes: async () => ['NEW'], logs: async () => [], read: async () => new Uint8Array(), eject: async () => {}, open: async () => {} }
    expect(await waitForCard(api, [], 5000, undefined, 1500)).toEqual({ volume: 'NEW', logs: [] })
  }, 10000)
  it('macOS refusing access is reported, not shown as an empty card', async () => {
    const api: CardApi = { volumes: async () => ['BLACKBOX'], logs: async () => { throw new Error('EPERM') }, read: async () => new Uint8Array(), eject: async () => {}, open: async () => {} }
    expect(await waitForCard(api, [], 5000, undefined, 1500)).toEqual({ volume: 'BLACKBOX', logs: [], denied: true })
  }, 10000)
})

describe('card reader', () => {
  const base = { read: async () => new Uint8Array(), eject: async () => {}, open: async () => {}, grant: async () => null }
  it('the FC as a flash drive is off on every Mac (it hung macOS 15 and 27), on in Windows', () => {
    expect(mscRisky('darwin', '27.2.0')).toBe(true)
    expect(mscRisky('darwin', '25.0.0')).toBe(true)
    expect(mscRisky('darwin', '24.6.0')).toBe(true)
    expect(mscRisky('win32', '10.0.26100')).toBe(false)
  })
  it('finds the disk with logs and skips one that hangs', async () => {
    const api: CardApi = {
      ...base,
      volumes: async () => ['STUCK', 'USB', 'BLACKBOX'],
      logs: async (v) => (v === 'STUCK' ? new Promise(() => {}) : v === 'USB' ? [] : [{ path: 'LOGS/LOG00002.BFL', size: 9, mtime: 2 }, { path: 'LOGS/LOG00001.BFL', size: 9, mtime: 1 }]),
    }
    const got = await findReaderCard(api, 5000, undefined, 300)
    expect(got?.volume).toBe('BLACKBOX')
    expect(got?.logs[0].path).toBe('LOGS/LOG00002.BFL')
  }, 10000)
  it('nothing found ends with null; refused access is reported', async () => {
    expect(await findReaderCard({ ...base, volumes: async () => ['USB'], logs: async () => [] }, 1200, undefined, 300)).toBeNull()
    expect(await findReaderCard({ ...base, volumes: async () => ['BLACKBOX'], logs: async () => { throw new Error('EPERM') } }, 1200)).toEqual({ volume: 'BLACKBOX', logs: [], denied: true })
  }, 10000)
})
