// Damaged and odd files: a log cut off when the battery was pulled, flipped bytes, files that are not logs.
// Reading may fail, but only with an error the page can show — never a hang, a crash in the analysis or NaN advice.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { countLogs, parseLog } from './blackbox'
import { adviseFilters } from './filterAdvice'
import { analyseFilters } from './filterAnalysis'
import { advisePid } from './pidAdvice'
import { stepResponse } from './stepResponse'

const LOG = new URL('../../../05-logs-blackbox/3.5-flash-2026-10-30.bbl', import.meta.url)

/** Everything a page does with a file; returns how far it got. */
function runAll(bytes: Uint8Array): 'not-a-log' | 'parse-error' | 'analysed' {
  let n = 0
  try { n = countLogs(bytes) } catch { return 'parse-error' }
  if (!n) return 'not-a-log'
  let log
  try { log = parseLog(bytes, 0) } catch { return 'parse-error' }
  const a = analyseFilters(log)
  const steps = [0, 1, 2].map((ax) => stepResponse(log, ax))
  const advice = [...adviseFilters(log, a), ...advisePid(log, steps, a)]
  // No advice may carry NaN or Infinity in a command.
  for (const x of advice) if ('cli' in x) for (const line of x.cli) expect(line).not.toMatch(/NaN|Infinity|undefined/)
  return 'analysed'
}

const timed = (bytes: Uint8Array) => {
  const t0 = performance.now()
  const r = runAll(bytes)
  return { r, ms: performance.now() - t0 }
}

describe('files that are not logs', () => {
  it.each([
    ['empty', new Uint8Array()],
    ['text', new TextEncoder().encode('hello, this is not a blackbox log\n'.repeat(100))],
    ['PNG', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(5000).fill(7)])],
    ['random', Uint8Array.from({ length: 200_000 }, (_, i) => (i * 2654435761) >>> 24)],
  ])('%s file: no log, no crash', (_name, bytes) => {
    expect(['not-a-log', 'parse-error']).toContain(runAll(bytes))
  })
})

describe.skipIf(!existsSync(LOG))('damaged copies of a real log', () => {
  const full = new Uint8Array(readFileSync(LOG))
  const headerEnd = new TextDecoder('latin1').decode(full.subarray(0, 60000)).lastIndexOf('\nH ') + 200

  it.each([0.01, 0.1, 0.5, 0.9, 0.999])('cut off at %s of its length (battery pulled while logging)', (share) => {
    const { r, ms } = timed(full.subarray(0, Math.floor(full.length * share)))
    expect(r).not.toBe('not-a-log')
    expect(ms).toBeLessThan(20000)
  }, 60000)

  it('header only', () => {
    expect(['analysed', 'parse-error']).toContain(runAll(full.subarray(0, headerEnd)))
  })

  it('half the header', () => {
    expect(['analysed', 'parse-error', 'not-a-log']).toContain(runAll(full.subarray(0, Math.floor(headerEnd / 2))))
  })

  it.each([1, 100, 5000])('%s flipped bytes in the flight data', (count) => {
    const bad = full.slice()
    let seed = count
    for (let i = 0; i < count; i++) {
      seed = (seed * 16807) % 2147483647
      const at = headerEnd + (seed % (bad.length - headerEnd))
      bad[at] ^= 0xff
    }
    const { r, ms } = timed(bad)
    expect(r).not.toBe('not-a-log')
    expect(ms).toBeLessThan(20000)
  }, 60000)

  // Betaflight 3.3 wrote «P interval:0/1» (betaflight#4862): Blackbox Explorer hung on such logs, and so did we.
  it('a zero P interval in the header does not hang the parser', () => {
    const text = new TextDecoder('latin1').decode(full.subarray(0, headerEnd))
    const m = /H P interval:[^\n]*\n/.exec(text)!
    const head = new TextEncoder().encode(text.slice(0, m.index) + 'H P interval:0/1\n')
    const bad = new Uint8Array(head.length + full.length - (m.index + m[0].length))
    bad.set(head); bad.set(full.subarray(m.index + m[0].length), head.length)
    const { r, ms } = timed(bad)
    expect(r).toBe('analysed')
    expect(ms).toBeLessThan(20000)
  }, 60000)

  it('two logs glued together count as two flights', () => {
    const two = new Uint8Array(full.length * 2)
    two.set(full); two.set(full, full.length)
    expect(countLogs(two)).toBe(2 * countLogs(full))
    expect(runAll(two)).toBe('analysed')
  }, 60000)
})
