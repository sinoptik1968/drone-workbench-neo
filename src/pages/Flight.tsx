import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FlightLog } from '../core/blackbox'
import { makeReplay, SHAKE_GAIN } from '../core/replay'
import { findPropwash, propwashSteps, type FlyingStyle, type PropwashEvent, type PropwashStep } from '../core/propwash'
import { flyingFamily } from '../core/styles'
import { useDrone } from '../drone'
import { useAdvanced, useLite, useLogBuild, useStyle } from '../settings'
import { ToSummary } from '../components/ToSummary'
import { Glass } from '../components/Glass'
import { QuadView, Stick, type ViewMode } from '../components/QuadView'
import { fill, useI18n, type Key } from '../i18n'

const SPEEDS = [0.25, 0.5, 1, 2]
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

const MARK = { strong: '255,90,90', noticeable: '255,159,28', mild: '255,244,220' } as const

/**
 * Throttle over the whole flight under the timeline, with propwash moments marked. The picture is drawn once (and
 * again on resize); during playback only the thin cursor moves, so the strip costs nothing per frame.
 */
function Timeline({ trace, at, duration, marks, onSeek, onMark }: {
  trace: number[]; at: number; duration: number; marks: PropwashEvent[]; onSeek: (s: number) => void; onMark: (e: PropwashEvent) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState(0)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new ResizeObserver(() => setSize(canvas.clientWidth * 10000 + canvas.clientHeight))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !canvas.clientWidth) return
    const dpr = window.devicePixelRatio || 1
    const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr)
    canvas.width = W; canvas.height = H
    const ctx = canvas.getContext('2d')!
    const g = ctx.createLinearGradient(0, 0, 0, H)
    g.addColorStop(0, 'rgba(255,159,28,.55)'); g.addColorStop(1, 'rgba(62,242,200,.05)')
    ctx.beginPath(); ctx.moveTo(0, H)
    trace.forEach((v, i) => ctx.lineTo((i / (trace.length - 1)) * W, H - v * (H - 4 * dpr)))
    ctx.lineTo(W, H); ctx.closePath(); ctx.fillStyle = g; ctx.fill()
    // Propwash: a small triangle on top, coloured by how strong the shake was.
    for (const m of marks) {
      if (m.level === 'mild') continue
      const mx = (m.timeS / Math.max(0.001, duration)) * W
      ctx.fillStyle = `rgba(${MARK[m.level]},.95)`
      ctx.beginPath(); ctx.moveTo(mx - 5 * dpr, 0); ctx.lineTo(mx + 5 * dpr, 0); ctx.lineTo(mx, 8 * dpr); ctx.closePath(); ctx.fill()
      ctx.fillStyle = `rgba(${MARK[m.level]},.25)`; ctx.fillRect(mx - 0.5 * dpr, 8 * dpr, dpr, H - 8 * dpr)
    }
  }, [trace, duration, marks, size])
  const seek = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    onSeek(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * duration)
  }
  // A click on a triangle plays that moment slowly.
  const hit = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (e.clientY - box.top > 12) return null
    return marks.find((m) => m.level !== 'mild' && Math.abs((m.timeS / duration) * box.width - (e.clientX - box.left)) < 7) ?? null
  }
  return (
    <div className="timeline-wrap">
      <canvas ref={ref} className="timeline" onPointerDown={(e) => { const m = hit(e); if (m) { onMark(m); return } e.currentTarget.setPointerCapture(e.pointerId); seek(e) }}
        onPointerMove={(e) => { if (e.buttons) seek(e) }} />
      <i className="timeline-cursor" style={{ left: `${(Math.min(1, at / Math.max(0.001, duration)) * 100).toFixed(3)}%` }} />
    </div>
  )
}

export function Flight({ log }: { log: FlightLog | null }) {
  const { t } = useI18n()
  const replay = useMemo(() => (log ? makeReplay(log) : null), [log])
  const trace = useMemo(() => (replay ? replay.throttleTrace(600) : []), [replay])
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  // Motor direction is not in the log; «props out» (reversed) is the pilot's usual setup, remembered here.
  const [propsOut, setPropsOut] = useState(() => { try { return localStorage.getItem('dw.propsOut') !== '0' } catch { return true } })
  const saveProps = (out: boolean) => { setPropsOut(out); try { localStorage.setItem('dw.propsOut', out ? '1' : '0') } catch { /* per session */ } }
  const [view, setView] = useState<ViewMode>(() => { try { const v = localStorage.getItem('dw.view'); return v === 'goggles' || v === 'world' ? v : 'chase' } catch { return 'chase' } })
  const saveView = (v: ViewMode) => { setView(v); try { localStorage.setItem('dw.view', v) } catch { /* per session */ } }
  const propwash = useMemo(() => (log ? findPropwash(log) : null), [log])
  const info = useDrone().info
  const [advanced] = useAdvanced()
  const [savedStyle] = useStyle(info ? { uid: info.uid, board: info.boardName } : null)
  const [style, setStyle] = useState<FlyingStyle>(flyingFamily(savedStyle))
  const { build, cameraAngle } = useLogBuild(log, info ? { uid: info.uid, board: info.boardName } : null)
  const steps = useMemo(() => (log ? propwashSteps(log, style, build) : []), [log, style, build?.propInch]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setAt(0); setPlaying(false) }, [replay])
  const [lite, setLite] = useLite()
  // Frames that came well past their time while the window was in view: this computer cannot keep up.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!playing || !replay) return
    let last = performance.now(), prev = last, from = last, late = 0, id = 0
    const tick = (now: number) => {
      id = requestAnimationFrame(tick)
      const gap = now - prev; prev = now
      if (!lite && document.visibilityState === 'visible' && gap < 500) {
        if (gap > 40) late++
        if (now - from > 4000) { if (late >= 8) setSlow(true); late = 0; from = now }
      }
      // «Лёгкая графика»: about 30 pictures a second; the flight still runs in real time.
      if (lite && now - last < 30) return
      const dt = Math.min(0.25, (now - last) / 1000); last = now
      setAt((a) => {
        const next = a + dt * speed
        if (next >= replay.durationS) { setPlaying(false); return replay.durationS }
        return next
      })
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing, speed, replay, lite])
  // Watch a propwash moment: a second before the throttle drop, at real speed. Slow motion stretches the shake
  // into a smooth sway (a quarter of the movement per screen frame), so the trembling would not show.
  const watch = useCallback((e: PropwashEvent) => { setAt(Math.max(0, e.timeS - 1)); setSpeed(1); setPlaying(true) }, [])

  const labels = useMemo(() => ({
    roll: t('flight.roll'), pitch: t('flight.pitch'), heading: t('flight.heading'), height: t('flight.height'), side: t('flight.side'), metres: t('unit.m'), camera: t('flight.camera'),
    speed: t('flight.speed'), noCamera: t('flight.noCamera'), noHeight: t('flight.noHeightShort'), home: t('flight.home'),
    source: { baro: t('flight.heightBaro'), gps: t('flight.heightGps') },
  }), [t])

  if (!log) {
    return (
      <div className="view">
        <div className="head"><h1>{t('nav.flight')}</h1></div>
        <Glass className="card"><div className="soon">{t('pid.noLog')}</div></Glass>
      </div>
    )
  }
  if (!replay || !replay.durationS) {
    return (
      <div className="view">
        <div className="head"><h1>{t('nav.flight')}</h1></div>
        <Glass className="card"><div className="soon">{t('flight.empty')}</div></Glass>
      </div>
    )
  }
  if (replay.motorCount < 4) {
    return (
      <div className="view">
        <div className="head"><h1>{t('nav.flight')}</h1></div>
        <Glass className="card"><div className="soon">{t('flight.notQuad')}</div></Glass>
      </div>
    )
  }

  const frame = replay.frameAt(at)
  // The world view needs the GPS path; without it the chase view stands in.
  const mode: ViewMode = view === 'world' && !replay.track ? 'chase' : view
  const play = () => { if (at >= replay.durationS) setAt(0); setPlaying(!playing) }
  const k = (s: string) => t(s as Key)

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.flight')}</h1><span className="sub">{t('flight.subtitle')}</span></div>
      <div className="flight">
        <Glass className="card flight-scene" hint={[!replay.measuredAttitude && t('flight.gyroAttitude'), replay.shakeShown && fill(t('flight.shakeNote'), { x: SHAKE_GAIN }), k(`flight.viewNote.${mode}`), replay.track && t(replay.headingFromGps ? 'flight.gpsHeading' : 'flight.gpsNoHeading'), t(replay.heightSource ? 'flight.heightNote' : 'flight.noHeight'), t('flight.sideNote'), t(cameraAngle === null ? 'flight.cameraHow' : 'flight.cameraNote')]}>
          <QuadView frame={frame} propsOut={propsOut} labels={labels} height={replay.heightSource && replay.heightRange ? { source: replay.heightSource, range: replay.heightRange } : null}
            cameraDeg={cameraAngle} mode={mode} track={replay.track} headingFromGps={replay.headingFromGps} lite={lite} />
          <div className="chips view-mode">
            {(['goggles', 'chase', 'world'] as const).map((v) => (
              <button key={v} className={`chip ${mode === v ? 'on' : ''}`} disabled={v === 'world' && !replay.track}
                title={v === 'world' && !replay.track ? t('flight.view.noGps') : undefined} onClick={() => saveView(v)}>{k(`flight.view.${v}`)}</button>
            ))}
          </div>
          <div className="chips props-dir">
            <button className={`chip ${propsOut ? 'on' : ''}`} onClick={() => saveProps(true)}>{t('flight.propsOut')}</button>
            <button className={`chip ${propsOut ? '' : 'on'}`} onClick={() => saveProps(false)}>{t('flight.propsIn')}</button>
          </div>
        </Glass>
        <div className="flight-side">
          <Glass className="card">
            <h3>{t('flight.sticks')}</h3>
            <div className="sticks">
              <Stick x={frame.sticks.yaw} y={frame.sticks.throttle * 2 - 1} label={`${t('flight.yawThrottle')} · ${Math.round(frame.sticks.throttle * 100)}%`} />
              <Stick x={frame.sticks.roll} y={frame.sticks.pitch} label={t('flight.rollPitch')} />
            </div>
          </Glass>
          <Glass className="card" hint={t('flight.motorsHint')}>
            <h3>{t('flight.motors')}</h3>
            <div className="motor-bars">
              {[3, 1, 2, 0].map((k) => (
                <div key={k} className={`motor-bar ${k === 1 || k === 3 ? 'front' : ''}`}>
                  <span>M{k + 1}</span><div><i style={{ width: `${(frame.motors[k] ?? 0) * 100}%` }} /></div><b>{Math.round((frame.motors[k] ?? 0) * 100)}%</b>
                </div>
              ))}
            </div>
          </Glass>
          {(frame.volts !== null || frame.amps !== null) && (
            <Glass className="card battery">
              {frame.volts !== null && <div><small>{t('flight.volts')}</small><b>{frame.volts.toFixed(2)} V</b></div>}
              {frame.amps !== null && <div><small>{t('flight.amps')}</small><b>{frame.amps.toFixed(1)} A</b></div>}
            </Glass>
          )}
        </div>
      </div>
      <Glass className="card player" hint={t('flight.hint')}>
        <button className="btn play" onClick={play} aria-label={playing ? t('flight.pause') : t('flight.play')}>{playing ? '❚❚' : '▶'}</button>
        <span className="clock">{mmss(at)} / {mmss(replay.durationS)}</span>
        <Timeline trace={trace} at={at} duration={replay.durationS} marks={propwash?.events ?? []} onSeek={(s) => setAt(s)} onMark={watch} />
        <div className="chips">
          {SPEEDS.map((s) => <button key={s} className={`chip ${speed === s ? 'on' : ''}`} onClick={() => setSpeed(s)}>{s}×</button>)}
        </div>
      </Glass>

      {slow && !lite && (
        <div className="warn-line slow-line">{t('flight.slow')}<button className="chip" onClick={() => setLite(true)}>{t('flight.slowOn')}</button></div>
      )}
      {propwash && <PropwashCard log={log} propwash={propwash} steps={steps} style={style} onStyle={setStyle} advanced={advanced} onWatch={watch} />}
    </div>
  )
}

/**
 * The propwash card under the player. Kept apart and memoised: the replay redraws the page 60 times a second and
 * this card does not change while it plays.
 */
const PropwashCard = memo(function PropwashCard({ log, propwash, steps, style, onStyle, advanced, onWatch }: {
  log: FlightLog; propwash: NonNullable<ReturnType<typeof findPropwash>>; steps: PropwashStep[]; style: FlyingStyle
  onStyle: (s: FlyingStyle) => void; advanced: boolean; onWatch: (e: PropwashEvent) => void
}) {
  const { t } = useI18n()
  const k = (s: string) => t(s as Key)
  const shown = propwash.events.filter((e) => e.level !== 'mild')
  const worst = [...shown].sort((a, b) => b.ratio - a.ratio).slice(0, 5)
  return (
    <Glass className="card propwash" hint={[k(`pw.styleNote.${style}`), steps.some((s) => s.cli) && advanced ? t('pw.applyOne') : t('pw.applyAdvanced'), t('pw.order')]}>
      <h3>{t('pw.title')}
        <div className="chips">
          {(['cine', 'free', 'race'] as const).map((s) => <button key={s} className={`chip ${style === s ? 'on' : ''}`} onClick={() => onStyle(s)}>{k(`pw.style.${s}`)}</button>)}
        </div>
      </h3>
      <p>{fill(t('pw.summary'), { n: propwash.events.length, shown: shown.length, after: propwash.afterDropDps.toFixed(1), calm: propwash.calmDps.toFixed(1) })}</p>
      <div className="pw-legend">
        <span style={{ color: `rgb(${MARK.strong})` }}>▼ {t('pw.strong')}</span>
        <span style={{ color: `rgb(${MARK.noticeable})` }}>▼ {t('pw.noticeable')}</span>
      </div>
      {worst.length > 0 && (
        <table className="pid pw-list">
          <tbody>
            {worst.map((e) => (
              <tr key={e.timeS}>
                <td style={{ color: `rgb(${MARK[e.level]})` }}>▼</td>
                <td>{mmss(e.timeS)}</td>
                <td>{fill(t('pw.drop'), { from: e.fromPct, to: e.toPct })}</td>
                <td>{fill(t('pw.wobble'), { dps: e.wobbleDps.toFixed(1), x: e.ratio.toFixed(1) })}</td>
                <td><button className="chip" onClick={() => onWatch(e)}>{t('pw.watch')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h4>{t('pw.stepsTitle')}</h4>
      <ol className="pw-steps">
        {steps.map((s) => (
          <li key={s.id}>
            <b>{k(`pw.step.${s.id}.t`)}</b> {fill(k(`pw.step.${s.text ?? s.id}.b`), s.values)}
            {advanced && s.cli && (
              <>
                <pre className="cli">{s.cli.filter((l) => l !== 'save').join('\n')}</pre>
                <ToSummary cli={s.cli} log={log} current={s.from} />
              </>
            )}
          </li>
        ))}
      </ol>
    </Glass>
  )
})
