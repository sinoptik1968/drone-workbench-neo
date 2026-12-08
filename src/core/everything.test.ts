// Every analysis the app runs, over every record of every log in some folders: SMOKE=/dir1:/dir2 npx vitest run everything.
// Skipped without SMOKE. Fails on the first exception or non-finite number a page would draw; prints one line per record.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countLogs, hasRawGyro, parseLog, summarizeLogs } from './blackbox'
import { comparePid } from './compare'
import { analyseFilters } from './filterAnalysis'
import { adviseFilters, cliScript } from './filterAdvice'
import { filterDetails } from './filterDetail'
import { parseSetLines } from './cli'
import { passportNotes } from './passportCheck'
import { advisePid } from './pidAdvice'
import { findPropwash, propwashSteps } from './propwash'
import { makeReplay } from './replay'
import { throttleSpectrum } from './spectrum'
import { idealStep, stepResponse } from './stepResponse'
import { tuneSteps } from './tuning'
import { stickSteps } from './sticks'
import { summarise } from './summary'
import { hoverPlan, hoverSettings, measureHover } from './hover'
import { DEFAULT_TARGETS, STYLE_TARGETS, STYLES } from './styles'
import { levelHeading } from '../components/QuadView'
import { smoothMotorHz } from '../components/Spectrogram'

const DIRS = (process.env.SMOKE ?? '').split(':').filter(Boolean)
const CHANNELS = [['gyroUnfilt[0]', 'gyroUnfilt[1]'], ['gyroADC[0]', 'gyroADC[1]'], ['axisD[0]', 'axisD[1]']]

function logsIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name.startsWith('.')) return []
    if (statSync(p).isDirectory()) return logsIn(p)
    return /\.(bbl|bfl|txt)$/i.test(name) && statSync(p).size > 1000 ? [p] : []
  })
}

describe.skipIf(!DIRS.length)('every page over every log', () => {
  it('runs without exceptions or NaN on screen', () => {
    const files = DIRS.flatMap(logsIn)
    let records = 0
    for (const file of files) {
      const bytes = new Uint8Array(readFileSync(file))
      const n = countLogs(bytes)
      if (!n) { console.log('NO LOG', file); continue }
      const summary = summarizeLogs(bytes)
      expect(summary.length).toBe(n)
      for (let i = 0; i < n; i++) {
        const where = `${file.split('/').slice(-2).join('/')} #${i + 1}`
        try {
          const log = parseLog(bytes, i)
          records++
          // Filters page
          hasRawGyro(log)
          for (const ch of CHANNELS) {
            const spec = throttleSpectrum(log, ch)
            smoothMotorHz(spec.motorHz)
          }
          const fa = analyseFilters(log)
          const fAdvice = adviseFilters(log, fa)
          cliScript(fAdvice)
          for (const d of filterDetails(log, fa)) { parseSetLines(d.cli ?? []); for (const v of Object.values(d.p)) if (typeof v === 'number') expect(Number.isFinite(v), `${where} ${d.check}`).toBe(true) }
          passportNotes({}, log)
          passportNotes({ motorKv: 1950, cells: 6, propBlades: 3, motorPoles: 14, propSize: 5 } as never, log)
          // PID page
          const steps = [0, 1, 2].map((a) => stepResponse(log, a))
          for (const t of [DEFAULT_TARGETS, ...STYLES.map((s) => STYLE_TARGETS[s])]) advisePid(log, steps, fa, t)
          { const sm = summarise(log); for (const i of [...(sm.next ? [sm.next] : []), ...sm.later]) parseSetLines(i.cli) }
          { const h = measureHover(log); expect(Number.isFinite(h.throttle), where).toBe(true); if (h.verdict === 'ok') parseSetLines(hoverPlan(h.throttle, hoverSettings(log)).cli) }
          for (const s of stickSteps(log)) { parseSetLines(s.cli ?? []); for (const v of Object.values(s.p)) if (typeof v === 'number') expect(Number.isFinite(v), `${where} ${s.check}`).toBe(true) }
          for (const s of tuneSteps(log)) for (const v of Object.values(s.p)) if (typeof v === 'number') expect(Number.isFinite(v), `${where} ${s.check}`).toBe(true)
          comparePid(steps, steps)
          const t50 = steps.flatMap((s) => (s.metrics ? [s.metrics.t50Ms] : []))
          const ideal = idealStep(9, t50[0] ?? 25, 0.5)
          expect(ideal.every(Number.isFinite), `${where}: ideal curve`).toBe(true)
          // Flight page
          const replay = makeReplay(log)
          if (replay) for (let k = 0; k <= 20; k++) {
            const f = replay.frameAt((k / 20) * replay.durationS)
            const h = levelHeading(f.attitude)
            expect([h.rollDeg, h.pitchDeg, h.headingDeg, ...f.motors, f.sticks.throttle].every(Number.isFinite), `${where}: replay frame ${k}`).toBe(true)
          }
          if (replay) expect(replay.throttleTrace(100).every(Number.isFinite), `${where}: throttle trace`).toBe(true)
          const pw = findPropwash(log)
          for (const s of ['cine', 'free', 'race'] as const) propwashSteps(log, s)
          console.log(`ok ${where} fw=${log.sysConfig.firmwareVersion ?? '?'} ${log.durationS.toFixed(0)}s ${Math.round(log.sampleRateHz)}Hz flew=${summary[i].flew} raw=${hasRawGyro(log)} quat=${!!log.columns['imuQuaternion[0]']} pw=${pw ? pw.events.length : '-'}`)
        } catch (e) {
          throw new Error(`${where}: ${e instanceof Error ? e.stack : String(e)}`)
        }
      }
    }
    console.log(`records checked: ${records} in ${files.length} files`)
    expect(records).toBeGreaterThan(0)
  }, 1_800_000)
})
