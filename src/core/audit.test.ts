// Audit over a folder of other pilots' logs: AUDIT=/path/to/folder npx vitest run audit.
// Every page's analysis on every recording; nothing stops at the first problem. One JSON line per recording
// goes to $AUDIT_OUT (default audit.jsonl in that folder): errors, NaN, and the advice itself for review.
import { readdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countLogs, parseLog, readHeader, summarizeLogs } from './blackbox'
import { batteryFromLog } from './battery'
import { parseSetLines } from './cli'
import { analyseFilters } from './filterAnalysis'
import { adviseFilters } from './filterAdvice'
import { filterDetails } from './filterDetail'
import { compareSettings } from './garage'
import { hoverPlan, hoverSettings, measureHover } from './hover'
import { passportNotes } from './passportCheck'
import { advisePid } from './pidAdvice'
import { findPropwash, propwashSteps } from './propwash'
import { convert, isEditType, rawOf } from './rates'
import { makeReplay } from './replay'
import { landingThrottle } from './safety'
import { stepResponse } from './stepResponse'
import { stickSteps } from './sticks'
import { ratesFromLog } from './styles'
import { summarise } from './summary'
import { tuneSteps } from './tuning'
import { levelHeading } from '../components/QuadView'

const DIR = process.env.AUDIT
const r1 = (x: number) => Math.round(x * 10) / 10

/** Every number shown somewhere must be finite. */
function badNumbers(x: unknown, path = ''): string[] {
  if (typeof x === 'number') return Number.isFinite(x) ? [] : [path]
  if (Array.isArray(x)) return x.flatMap((v, i) => badNumbers(v, `${path}[${i}]`))
  // Spectrum cells of throttle zones without data are NaN on purpose (drawn as «no data»).
  if (x && typeof x === 'object' && !(x instanceof Float32Array)) return Object.entries(x).flatMap(([k, v]) => (k === 'spectra' ? [] : badNumbers(v, path ? `${path}.${k}` : k)))
  return []
}

describe.skipIf(!DIR)('audit', () => {
  it('runs every analysis over every recording and writes what it found', () => {
    const out = process.env.AUDIT_OUT ?? join(DIR!, 'audit.jsonl')
    writeFileSync(out, '')
    let records = 0
    for (const file of readdirSync(DIR!).filter((f) => /\.(bbl|bfl)$/i.test(f)).sort()) {
      const bytes = new Uint8Array(readFileSync(join(DIR!, file)))
      let n = 0
      try { n = countLogs(bytes); summarizeLogs(bytes) } catch (e) { appendFileSync(out, JSON.stringify({ file, stage: 'count', error: String(e) }) + '\n'); continue }
      try { readHeader(bytes) } catch (e) { appendFileSync(out, JSON.stringify({ file, stage: 'header', error: String(e) }) + '\n') }
      for (let i = 0; i < n; i++) {
        const row: Record<string, unknown> = { file, index: i, of: n, errors: [] as string[] }
        const err = (stage: string, e: unknown) => (row.errors as string[]).push(`${stage}: ${e instanceof Error ? e.message : String(e)}`)
        const run = <T,>(stage: string, f: () => T): T | undefined => { try { const v = f(); const bad = badNumbers(v); if (bad.length) err(stage, `NaN at ${bad.slice(0, 3).join(', ')}`); return v } catch (e) { err(stage, e); return undefined } }
        const log = run('parse', () => parseLog(bytes, i))
        if (!log) { appendFileSync(out, JSON.stringify(row) + '\n'); continue }
        records++
        const c = log.sysConfig
        Object.assign(row, {
          fw: String(c['Firmware revision'] ?? c.firmwareVersion ?? '').slice(0, 44), board: c['Board information'],
          s: r1(log.durationS), hz: Math.round(log.sampleRateHz), frames: log.frames, poles: c.motor_poles, bidir: c.dshot_bidir,
          pids: [c.rollPID, c.pitchPID, c.yawPID], filt: [c.gyro_lowpass_hz, c.gyro_lowpass2_hz, c.dterm_lpf_hz, c.dyn_notch_count, c.dyn_notch_min_hz, c.dyn_notch_max_hz], idle: c.dynamic_idle_min_rpm,
        })
        const fa = run('filters', () => { const a = analyseFilters(log); return { ...a, reductionDb: a.rawNoise > 0 ? a.reductionDb : 0 } })
        if (fa) {
          row.noise = { raw: r1(fa.rawNoise), filt: r1(fa.filteredNoise * 100) / 100, redDb: r1(fa.reductionDb), motor: Math.round(fa.motorShare * 100), rpmMatch: fa.rpmTelemetryMatches, bins: fa.throttleBinsChecked, res: fa.resonances.map((r) => `${Math.round(r.hz)}Hz@${r.throttle.join('-')}%:${r1(r.prominenceDb)}/${r1(r.filteredProminenceDb)}`) }
          const adv = run('filterAdvice', () => adviseFilters(log, fa))
          row.fAdvice = adv?.map((a) => a.kind + ('cli' in a && a.cli.length ? ` [${a.cli.join('; ')}]` : ''))
          for (const b of [{ propInch: 3 }, { propInch: 10 }]) run('filterAdvice+build', () => adviseFilters(log, fa, b))
          for (const a of adv ?? []) if ('cli' in a) run('filterAdvice cli', () => parseSetLines(a.cli))
          row.fDetail = run('filterDetails', () => filterDetails(log, fa))?.filter((d) => d.verdict !== 'ok').map((d) => `${d.check}.${d.variant}` + (d.cli?.length ? ` [${d.cli.join('; ')}]` : ''))
          for (const d of filterDetails(log, fa)) run('filterDetails cli', () => parseSetLines(d.cli ?? []))
          const steps = run('steps', () => [0, 1, 2].map((a) => stepResponse(log, a)))
          if (steps) {
            row.step = steps.map((s) => (s.metrics ? `${r1(s.metrics.overshootPct)}%/${r1(s.metrics.t50Ms)}ms/n${s.steps}` : `-n${s.steps}`))
            row.pAdvice = run('pidAdvice', () => advisePid(log, steps, fa))?.map((a) => a.kind + ('cli' in a && a.cli.length ? ` [${a.cli.join('; ')}]` : ''))
          }
        }
        row.tune = run('tune', () => tuneSteps(log))?.filter((s) => s.verdict !== 'ok').map((s) => `${s.check}.${s.verdict}` + (s.cli?.length ? ` [${s.cli.join('; ')}]` : ''))
        row.sticks = run('sticks', () => stickSteps(log))?.filter((s) => s.verdict !== 'ok').map((s) => `${s.check}.${s.variant}` + (s.cli?.length ? ` [${s.cli.join('; ')}]` : ''))
        for (const b of [undefined, { propInch: 5 }, { propInch: 10 }]) {
          const sm = run('summary', () => summarise(log, 'free', undefined, b))
          if (sm) for (const it of [...(sm.next ? [sm.next] : []), ...sm.later]) run('summary cli', () => parseSetLines(it.cli))
          if (!b && sm) row.next = sm.next ? `${sm.next.area}:${sm.next.text.kind === 'key' ? sm.next.text.key : sm.next.text.kind === 'filter' ? sm.next.text.advice.kind : sm.next.text.advice.kind}${sm.next.cli.length ? ` [${sm.next.cli.filter((l) => l !== 'save').join('; ')}]` : ''}` : null
        }
        const pw = run('propwash', () => findPropwash(log))
        row.propwash = pw ? `${pw.events.length} (${pw.events.filter((e) => e.level === 'strong').length} strong) after ${r1(pw.afterDropDps)} calm ${r1(pw.calmDps)}` : null
        for (const s of ['cine', 'free', 'race'] as const) run('propwashSteps', () => propwashSteps(log, s, { propInch: 10 }))
        const h = run('hover', () => measureHover(log))
        if (h) {
          row.hover = `${h.verdict} ${Math.round(h.throttle)}`
          if (h.verdict === 'ok') run('hoverPlan', () => parseSetLines(hoverPlan(h.throttle, hoverSettings(log)).cli))
          const num = (v: unknown) => (typeof v === 'number' ? v : null)
          if (h.verdict === 'ok') run('landing', () => landingThrottle(h.throttle, { thrMid: num(c.thrMid), thrHover: num(c.thr_hover), thrExpo: num(c.thrExpo) }))
        }
        const bat = run('battery', () => batteryFromLog(log))
        row.battery = bat ? `${bat.cells}S start ${bat.startCell} low ${bat.lowCell} end ${bat.endCell} max ${bat.maxAmps}A` : null
        const rates = run('rates', () => ratesFromLog(log))
        if (rates && isEditType(rates.type)) run('rates convert', () => convert(rates.type as 'ACTUAL' | 'BETAFLIGHT', rawOf(rates), rates.type === 'ACTUAL' ? 'BETAFLIGHT' : 'ACTUAL'))
        run('passportNotes', () => passportNotes({ motorKv: 1950, cells: 6, propBlades: 3, motorPoles: 14 }, log))
        run('compareSettings', () => compareSettings(log.sysConfig, log.sysConfig))
        const replay = run('replay', () => makeReplay(log))
        if (replay) run('replay frames', () => Array.from({ length: 21 }, (_, k) => { const f = replay.frameAt((k / 20) * replay.durationS); const hd = levelHeading(f.attitude); return [hd.rollDeg, hd.pitchDeg, hd.headingDeg, ...f.motors, f.sticks.throttle] }))
        appendFileSync(out, JSON.stringify(row) + '\n')
      }
    }
    expect(records).toBeGreaterThan(0)
  }, 3_600_000)
})
