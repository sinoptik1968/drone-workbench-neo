import { Notice } from './components/Notice'
import { Support } from './components/Support'
import { UpdateButton } from './components/UpdateButton'
import { CardWatcher } from './components/CardWatcher'
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import type { FlightLog } from './core/blackbox'
import { DroneProvider, useDrone } from './drone'
import { Drone, type DownloadedLog } from './pages/Drone'
import { Filters, type Baseline } from './pages/Filters'
import { Pid } from './pages/Pid'
import { Flight } from './pages/Flight'
import { Write } from './pages/Write'
import { Style } from './pages/Style'
import { Summary } from './pages/Summary'
import { Guide } from './pages/Guide'
import { Chat } from './pages/Chat'
import { Autopilot } from './pages/Autopilot'
import { Rates, type RatesStart } from './pages/Rates'
import { Blackbox } from './pages/Blackbox'
import { useAdvanced, useLite } from './settings'
import { I18nProvider, LANGS, useI18n, type Lang } from './i18n'

/** The author's mark (also in the app's file info and the readme). */
const AUTHOR = 'Сенека'

const SECTIONS = {
  drone: { color: '#5aa9ff', rgb: '90, 169, 255' },
  guide: { color: '#ff9f1c', rgb: '255, 159, 28' },
  blackbox: { color: '#ff8c66', rgb: '255, 140, 102' },
  summary: { color: '#ff9f1c', rgb: '255, 159, 28' },
  chat: { color: '#7cc8ff', rgb: '124, 200, 255' },
  filters: { color: '#3ef2c8', rgb: '62, 242, 200' },
  pid: { color: '#ff9f1c', rgb: '255, 159, 28' },
  flight: { color: '#ffd27a', rgb: '255, 210, 122' },
  autopilot: { color: '#9be564', rgb: '155, 229, 100' },
  rates: { color: '#ff7ac8', rgb: '255, 122, 200' },
  write: { color: '#ff5a5a', rgb: '255, 90, 90' },
  style: { color: '#b07cff', rgb: '176, 124, 255' },
} as const
type Section = keyof typeof SECTIONS
/**
 * Neo, for beginners: with «advanced tuning» off the menu is only the walk-through, the drone and the flight
 * replay; every other page is one switch away (and still opens from links inside «Мастер»).
 */
const BEGINNER: Section[] = ['guide', 'drone', 'flight']

/**
 * Carving S-turns that never stop: the yaw rate swings left and right as a sum of slow sines with unrelated
 * periods, the quad banks into each turn and its nose bobs, so no two seconds look the same.
 */
function Drone3D() {
  const quad = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0, yaw = 0, last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000), t = now / 1000
      last = now
      const rate = 95 * Math.sin(t * 0.42) + 45 * Math.sin(t * 0.17 + 1.3) + 20
      yaw += rate * dt
      const roll = rate * 0.32 + 6 * Math.sin(t * 1.1)
      const pitch = 14 * Math.sin(t * 0.63 + 0.5) + 6 * Math.sin(t * 1.37)
      if (quad.current) quad.current.style.transform = `rotateX(62deg) rotateZ(${yaw % 360}deg) rotateY(${roll}deg) rotateX(${pitch}deg)`
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <div className="scene" aria-hidden="true">
      <div className="quad" ref={quad}>
        <div className="arm a" /><div className="arm b" /><div className="body" />
        <div className="rotor r1" /><div className="rotor r2" /><div className="rotor r3" /><div className="rotor r4" />
      </div>
    </div>
  )
}

/**
 * A page that throws shows what happened instead of an empty window, and the rest of the app keeps working.
 * Switching page or loading another log tries again.
 */
class PageGuard extends Component<{ resetKey: unknown; title: string; hint: string; children: ReactNode }, { error: Error | null; key: unknown }> {
  state = { error: null as Error | null, key: this.props.resetKey }
  static getDerivedStateFromError(error: Error) { return { error } }
  static getDerivedStateFromProps(props: { resetKey: unknown }, state: { key: unknown }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  componentDidCatch(error: Error) { console.error('page error', error) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="view">
        <div className="card glass page-error">
          <h3>{this.props.title}</h3>
          <p>{this.props.hint}</p>
          <pre className="cli">{String(this.state.error?.stack ?? this.state.error).slice(0, 1200)}</pre>
        </div>
      </div>
    )
  }
}

function Shell() {
  const { t, lang, setLang } = useI18n()
  const [section, setSection] = useState<Section>('guide')
  /** A flight style's rates handed to the Rates editor («fine-tune in Rates»). */
  const [ratesStart, setRatesStart] = useState<RatesStart | null>(null)
  // The hand-over is used once: back on Rates later, the editor starts from the drone again.
  useEffect(() => { if (section !== 'rates') setRatesStart(null) }, [section])
  const [log, setLog] = useState<FlightLog | null>(null)
  const [baseline, setBaseline] = useState<Baseline | null>(null)
  const fc = useDrone().info
  const [incoming, setIncoming] = useState<DownloadedLog | null>(null)
  const [advanced, setAdvanced] = useAdvanced()
  const [lite, setLite] = useLite()
  // macOS window: the red/yellow/green buttons sit over the top of the sidebar, so it starts lower there.
  useEffect(() => { document.documentElement.classList.toggle('mac-frame', (window as unknown as { dwPlatform?: string }).dwPlatform === 'darwin') }, [])
  useEffect(() => { document.documentElement.classList.toggle('lite', lite) }, [lite])
  const shown = advanced ? (Object.keys(SECTIONS) as Section[]) : BEGINNER
  // Turning advanced off on a page that is not in the short menu goes back to «Мастер» (links from it still work).
  useEffect(() => { if (!advanced) setSection((s) => (BEGINNER.includes(s) ? s : 'guide')) }, [advanced])

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--accent', SECTIONS[section].color)
    root.style.setProperty('--accent-rgb', SECTIONS[section].rgb)
    root.lang = lang
  }, [section, lang])

  // «Write it in Summary» on the explaining pages.
  useEffect(() => {
    const go = (e: Event) => setSection((e as CustomEvent<Section>).detail)
    window.addEventListener('dw-open', go)
    return () => window.removeEventListener('dw-open', go)
  }, [])

  // Standalone app: a log double-clicked in Finder opens in «Filters».
  useEffect(() => {
    const api = (window as unknown as { dwOpened?: { take(): Promise<DownloadedLog[]>; on(cb: (l: DownloadedLog) => void): void } }).dwOpened
    if (!api) return
    const show = (l: DownloadedLog) => { setIncoming(l); setSection('guide') }
    api.on(show)
    void api.take().then((logs) => { const last = logs[logs.length - 1]; if (last) show(last) })
  }, [])

  const board = log ? String(log.sysConfig.boardInformation ?? log.sysConfig['Board information'] ?? '') : ''

  return (
    <div className="app">
      <nav className="side">
        <div className="brand" title={`${t('app.version')} ${__APP_VERSION__}`}>DRONE <b>WORKBENCH</b> <span className="brand-next brand-neo">NEO</span></div>
        <Drone3D />
        <div className="drone-card">
          {fc ? (<><b>{fc.boardName}</b>BF {fc.firmware} · <span style={{ color: '#3ef2c8' }}>● USB</span></>)
            : log ? (<><b>{board || 'Betaflight'}</b>{String(log.sysConfig.firmwareVersion ?? '')} · {t('drone.fromLog')}</>) : t('drone.none')}
        </div>
        {shown.map((s) => (
          <button key={s} className={`nav-item ${section === s ? 'on' : ''}`} style={{ '--c': SECTIONS[s].color } as React.CSSProperties}
            onClick={() => setSection(s)}>
            <i />{t(`nav.${s}`)}
          </button>
        ))}
        <button className={`chip adv-toggle ${advanced ? 'on' : ''}`} onClick={() => setAdvanced(!advanced)} title={t('mode.advancedHint')}>
          {advanced ? '◉' : '○'} {t('mode.advanced')}
        </button>
        <button className={`chip adv-toggle lite-toggle ${lite ? 'on' : ''}`} onClick={() => setLite(!lite)} title={t('mode.liteHint')}>
          {lite ? '◉' : '○'} {t('mode.lite')}
        </button>
        <div className="lang">
          <span aria-hidden="true">🌐</span>
          <select className="lang-select" value={lang} aria-label="Language" onChange={(e) => setLang(e.target.value as Lang)}>
            {LANGS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        {(window as unknown as { dwDocs?: { open(l: string): void } }).dwDocs &&
          <button className="chip adv-toggle" onClick={() => (window as unknown as { dwDocs: { open(l: string): void } }).dwDocs.open(lang)}>📖 {t('doc.button')}</button>}
        <UpdateButton />
        <Support />
        <Notice />
        <div className="author">© 2026 {AUTHOR}</div>
      </nav>
      <main>
        <CardWatcher onAnalyse={(l) => { setIncoming(l); setSection('guide') }} />
        <PageGuard resetKey={`${section}:${log ? log.index + ':' + log.frames : ''}`} title={t('error.page')} hint={t('error.pageHint')}>
        <div hidden={section !== 'drone'}>
          <Drone log={log} onAnalyse={(l) => { setIncoming(l); setSection('guide') }} />
        </div>
        <div hidden={section !== 'filters'}><Filters onLog={setLog} incoming={incoming} baseline={baseline} onBaseline={setBaseline} /></div>
        {section === 'summary' && <Summary log={log} onOpen={setSection} />}
        {section === 'guide' && <Guide log={log} onOpen={setSection} onAnalyse={(l) => { setIncoming({ ...l }); setSection('guide') }} />}
        {section === 'chat' && <Chat log={log} onOpen={setSection} />}
        {section === 'autopilot' && <Autopilot log={log} onOpen={setSection} />}
        {section === 'rates' && <Rates log={log} start={ratesStart} />}
        {section === 'blackbox' && <Blackbox log={log} />}
        {section === 'pid' && <Pid log={log} baseline={baseline?.log ?? null} />}
        {section === 'flight' && <Flight log={log} />}
        {section === 'write' && <Write />}
        {section === 'style' && <Style log={log} onTune={(start) => { setRatesStart(start); setSection('rates') }} />}
        </PageGuard>
      </main>
    </div>
  )
}

function WithDrone() {
  const { t } = useI18n()
  return <DroneProvider lostText={t('drone.lost')}><Shell /></DroneProvider>
}

export default function App() {
  return <I18nProvider><WithDrone /></I18nProvider>
}
