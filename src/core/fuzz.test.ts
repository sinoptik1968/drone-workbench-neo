// Damaged logs, as pilots get them: cut off mid-download, bytes flipped by a bad cable or a worn flash chip.
// FUZZ=/path/to/folder npx vitest run fuzz. A log may refuse to open; once open, no analysis may throw or hang.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countLogs, parseLog, readHeader, summarizeLogs } from './blackbox'
import { batteryFromLog } from './battery'
import { analyseFilters } from './filterAnalysis'
import { adviseFilters } from './filterAdvice'
import { filterDetails } from './filterDetail'
import { measureHover } from './hover'
import { advisePid } from './pidAdvice'
import { findPropwash, propwashSteps } from './propwash'
import { makeReplay } from './replay'
import { stepResponse } from './stepResponse'
import { stickSteps } from './sticks'
import { summarise } from './summary'
import { tuneSteps } from './tuning'

const DIR = process.env.FUZZ
/** Seeded, so a failure can be replayed. */
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 } }

describe.skipIf(!DIR)('damaged logs', () => {
  it('never crash or hang the analysis', () => {
    const files = readdirSync(DIR!).filter((f) => /\.(bbl|bfl)$/i.test(f)).sort()
    const out: string[] = []
    let variants = 0, opened = 0
    for (const [fi, file] of files.entries()) {
      const orig = new Uint8Array(readFileSync(join(DIR!, file)))
      const r = rng(fi + 1)
      const damaged: [string, Uint8Array][] = []
      for (let k = 0; k < 4; k++) { const cut = Math.floor(r() * orig.length); damaged.push([`cut@${cut}`, orig.slice(0, cut)]) }
      for (let k = 0; k < 4; k++) {
        const b = orig.slice(); const flips = 20 + Math.floor(r() * 200)
        for (let j = 0; j < flips; j++) b[Math.floor(r() * b.length)] = Math.floor(r() * 256)
        damaged.push([`flip${flips}#${k}`, b])
      }
      // A flipped byte inside the header (first 2 KB), where the field definitions live.
      { const b = orig.slice(); for (let j = 0; j < 8; j++) b[Math.floor(r() * Math.min(2048, b.length))] = Math.floor(r() * 256); damaged.push(['header', b]) }
      for (const [how, bytes] of damaged) {
        variants++
        const t0 = Date.now()
        let n = 0
        try { n = countLogs(bytes); summarizeLogs(bytes); readHeader(bytes) } catch { continue }
        for (let i = 0; i < Math.min(n, 3); i++) {
          let log
          try { log = parseLog(bytes, i) } catch { continue }
          opened++
          const stage = { name: '' }
          try {
            stage.name = 'filters'; const fa = analyseFilters(log); adviseFilters(log, fa); filterDetails(log, fa)
            stage.name = 'pid'; const steps = [0, 1, 2].map((a) => stepResponse(log, a)); advisePid(log, steps, fa)
            stage.name = 'summary'; summarise(log); tuneSteps(log); stickSteps(log)
            stage.name = 'flight'; findPropwash(log); propwashSteps(log, 'free'); const rp = makeReplay(log); if (rp) for (let k = 0; k <= 10; k++) rp.frameAt((k / 10) * rp.durationS)
            stage.name = 'other'; measureHover(log); batteryFromLog(log)
          } catch (e) {
            out.push(`CRASH ${file} ${how} rec ${i} in ${stage.name}: ${e instanceof Error ? e.stack?.split('\n').slice(0, 3).join(' | ') : String(e)}`)
          }
        }
        const ms = Date.now() - t0
        if (ms > 20000) out.push(`SLOW ${file} ${how}: ${ms} ms`)
      }
    }
    out.unshift(`variants ${variants}, recordings opened ${opened}`)
    writeFileSync(join(DIR!, 'fuzz.txt'), out.join('\n'))
    expect(out.filter((l) => l.startsWith('CRASH') || l.startsWith('SLOW'))).toEqual([])
  }, 3_600_000)
})
