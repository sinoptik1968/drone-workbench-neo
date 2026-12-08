// Runs the whole analysis over a folder of other pilots' logs: CORPUS=/path/to/folder npx vitest run corpus.
// Skipped without CORPUS; CORPUS_PIDA=1 adds the PID-Analyzer reference (slow). Writes one JSON line per flight to $CORPUS_OUT (default: corpus-results.jsonl there).
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'vitest'
import { countLogs, parseLog } from './blackbox'
import { analyseFilters } from './filterAnalysis'
import { adviseFilters } from './filterAdvice'
import { advisePid } from './pidAdvice'
import { pidaStep } from './pidaReference'
import { metricsOf, stepResponse } from './stepResponse'

const DIR = process.env.CORPUS
const r1 = (x: number) => Math.round(x * 10) / 10

describe.skipIf(!DIR)('corpus', () => {
  it('analyses every flight without crashing', () => {
    const out = process.env.CORPUS_OUT ?? join(DIR!, 'corpus-results.jsonl')
    writeFileSync(out, '')
    for (const file of readdirSync(DIR!).filter((f) => /\.(bbl|bfl)$/i.test(f)).sort()) {
      const bytes = new Uint8Array(readFileSync(join(DIR!, file)))
      let n = 0
      try { n = countLogs(bytes) } catch (e) { appendFileSync(out, JSON.stringify({ file, stage: 'count', error: String(e) }) + '\n'); continue }
      for (let i = 0; i < n; i++) {
        const row: Record<string, unknown> = { file, index: i, of: n }
        const t0 = performance.now()
        try {
          const log = parseLog(bytes, i)
          const c = log.sysConfig
          Object.assign(row, {
            fw: `${c['Firmware revision'] ?? c.firmwareVersion ?? ''}`.slice(0, 40), board: c['Board information'] ?? c.boardInformation,
            seconds: r1(log.durationS), rateHz: Math.round(log.sampleRateHz), frames: log.frames,
            level: log.levelModeShare === null ? null : r1(log.levelModeShare * 100), poles: c.motor_poles, bidir: c.dshot_bidir,
            fields: ['gyroADC[0]', 'gyroUnfilt[0]', 'debug[0]', 'eRPM[0]', 'setpoint[0]', 'axisD[0]'].filter((f) => log.columns[f]).join(','),
          })
          row.stage = 'filters'
          const fa = analyseFilters(log)
          Object.assign(row, { raw: r1(fa.rawNoise), filt: r1(fa.filteredNoise * 100) / 100, redDb: r1(fa.reductionDb), motor: Math.round(fa.motorShare * 100), rpmMatch: fa.rpmTelemetryMatches, res: fa.resonances.map((r) => `${Math.round(r.hz)}Hz@${r.throttle.join('-')}%:${r1(r.prominenceDb)}/${r1(r.filteredProminenceDb)}`), bins: fa.throttleBinsChecked })
          row.fAdvice = adviseFilters(log, fa).map((a) => a.kind + ('direction' in a ? `:${a.direction}${a.from}->${a.to}` : '') + ('handled' in a ? (a.handled ? ':handled' : `:${a.fix}`) : ''))
          row.ff = [0, 1].map((ax) => {
            const f = log.columns[`axisF[${ax}]`], pp = log.columns[`axisP[${ax}]`], sp = log.columns[`setpoint[${ax}]`]
            if (!f || !pp || !sp) return null
            let ef = 0, ep = 0
            for (let i = 1; i < log.frames; i++) if (Math.abs(sp[i] - sp[i - 1]) * log.sampleRateHz > 300) { ef += f[i] * f[i]; ep += pp[i] * pp[i] }
            return ep ? Math.round(Math.sqrt(ef / ep) * 100) / 100 : null
          })
          row.stage = 'pid'
          const steps = [0, 1, 2].map((ax) => stepResponse(log, ax))
          row.steps = steps.map((s) => s.metrics ? `${s.windows}w os${r1(s.metrics.overshootPct)} t50=${r1(s.metrics.t50Ms)} osc${s.metrics.oscillations}${s.issues.length ? ' !' + s.issues.join('+') : ''}` : `${s.windows}w none`)
          if (process.env.CORPUS_PIDA) row.pida = [0, 1, 2].map((ax) => {
            const p = pidaStep(log, ax)
            if (!p || !p.used) return p ? `${p.used}/${p.windows}w none` : 'none'
            const m = metricsOf(p.step, p.dtMs)
            return `${p.used}/${p.windows}w os${r1(m.overshootPct)} peak${r1(m.peak * 100) / 100} t50=${r1(m.t50Ms)} osc${m.oscillations} st${r1(m.steady * 100) / 100}`
          })
          if (process.env.CORPUS_PIDA) row.variants = Object.fromEntries(([['noCut', { cut: false }], ['mean', { mode: false }], ['all', { limit500: false }], ['oursLike', { cut: false, mode: false, limit500: false }]] as const).map(([name, o]) => {
            return [name, [0, 1].map((ax) => { const p = pidaStep(log, ax, o); if (!p || !p.used) return null; const m = metricsOf(p.step, p.dtMs); return { os: r1(m.overshootPct), st: r1(m.steady * 100) / 100 } })]
          }))
          row.ours = steps.map((s) => s.metrics ? { os: r1(s.metrics.overshootPct), t50: r1(s.metrics.t50Ms), osc: s.metrics.oscillations, tn: Math.round(s.metrics.tailNoise * 1000) / 1000, win: s.windows, steady: r1(s.metrics.steady * 100) / 100, issues: s.issues } : null)
          row.pAdvice = advisePid(log, steps, fa).map((a) => a.kind + ('axis' in a ? `:${a.axis}` : '') + ('cli' in a ? ` [${a.cli.join('; ')}]` : ''))
          row.stage = 'done'
        } catch (e) {
          row.error = e instanceof Error ? `${e.message} @ ${e.stack?.split('\n')[1]?.trim()}` : String(e)
        }
        row.ms = Math.round(performance.now() - t0)
        appendFileSync(out, JSON.stringify(row) + '\n')
      }
    }
  }, 1_800_000)
})
