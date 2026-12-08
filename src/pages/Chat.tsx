import { useEffect, useMemo, useRef, useState } from 'react'
import { cleanNotes, NOTES_TEMPLATE, PILOT_NOTES_FILE } from '../core/pilotNotes'
import type { FlightLog } from '../core/blackbox'
import { ALLOWED, ENUMS, parseSetLines, type Value } from '../core/cli'
import { knownValues, parseCommand, tooBigStep, type Axis, type ChatContext, type Reply, type Row } from '../core/chat'
import { ratesFromLog } from '../core/styles'
import { summarise } from '../core/summary'
import { ApplyPanel } from '../components/ApplyPanel'
import { Glass } from '../components/Glass'
import { MicInput } from '../components/MicInput'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { useLogBuild } from '../settings'
import { itemText } from './Summary'

type AiApi = { status(again?: boolean): Promise<boolean>; ask(system: string, prompt: string): Promise<{ reply?: string; cli?: string[]; error?: string }> }
const ai = (window as unknown as { dwAi?: AiApi }).dwAi
type NotesFiles = { read(rel: string): Promise<string | null>; write(rel: string, data: string): Promise<void>; openFile(rel: string): Promise<void> }
const files = (window as unknown as { dwFiles?: NotesFiles }).dwFiles

/** A message in the conversation. A proposal carries the lines the ApplyPanel may write. */
interface Message {
  who: 'me' | 'app'
  text: string
  rows?: Row[]
  cli?: string[]
  from?: Record<string, Value>
  ai?: boolean
}

const AXES: Axis[] = ['roll', 'pitch', 'yaw']

function logContext(log: FlightLog): ChatContext {
  const c = log.sysConfig
  const pidOf = (k: string) => { const v = c[k]; return Array.isArray(v) ? { p: Number(v[0]), i: Number(v[1]), d: Number(v[2]) } : null }
  const pids = AXES.map((a) => pidOf(`${a}PID`))
  const mode = c.simplified_pids_mode
  const modeName = typeof mode === 'number' ? (['OFF', 'RP', 'RPY'][mode] ?? 'OFF') : typeof mode === 'string' ? mode : null
  return {
    rates: ratesFromLog(log),
    pid: pids.every(Boolean) ? { roll: pids[0]!, pitch: pids[1]!, yaw: pids[2]! } : null,
    sliders: modeName ? { mode: modeName as 'OFF' | 'RP' | 'RPY', pi: Number(c.simplified_pi_gain) || 100, d: Number(c.simplified_d_gain) || 100 } : null,
  }
}

const fmtValue = (r: Row, v: number) => (r.what === 'expo' ? v.toFixed(2) : String(Math.round(v)))

export function Chat({ log, onOpen }: { log: FlightLog | null; onOpen: (page: 'summary' | 'write') => void }) {
  const { t } = useI18n()
  const drone = useDrone()
  const info = drone.info
  const [text, setText] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [aiReady, setAiReady] = useState(false)
  const [useAi, setUseAi] = useState(true)
  const [busy, setBusy] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => { if (ai) void ai.status().then(setAiReady) }, [])
  // The pilot memo: read on opening and again whenever the window comes back (after editing it in TextEdit).
  const [notes, setNotes] = useState('')
  useEffect(() => {
    if (!files) return
    const load = () => void files.read(PILOT_NOTES_FILE).then((x) => setNotes(cleanNotes(x))).catch(() => setNotes(''))
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])
  const openNotes = async () => {
    if (!files) return
    if ((await files.read(PILOT_NOTES_FILE)) === null) await files.write(PILOT_NOTES_FILE, NOTES_TEMPLATE)
    await files.openFile(PILOT_NOTES_FILE)
  }
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [messages, busy])

  // The drone over USB wins; a log alone is enough to talk, writing still needs the drone.
  const ctx: ChatContext = useMemo(() => {
    const fromLog = log ? logContext(log) : { rates: null, pid: null, sliders: null }
    return {
      rates: info?.rates ?? fromLog.rates,
      pid: info?.pid ?? fromLog.pid,
      sliders: info?.sliders ? { mode: info.sliders.mode, pi: info.sliders.pi, d: info.sliders.d } : fromLog.sliders,
    }
  }, [info, log])
  const { build } = useLogBuild(log, info ? { uid: info.uid, board: info.boardName } : null)
  const sum = useMemo(() => (log ? summarise(log, 'free', undefined, build) : null), [log, build?.propInch]) // eslint-disable-line react-hooks/exhaustive-deps

  const axisName = (a: Row['axis']) => t(`chat.axis.${a}` as Key)
  const rowText = (r: Row) => `${axisName(r.axis)}: ${t(`chat.what.${r.what}` as Key)} ${fmtValue(r, r.from)} → ${fmtValue(r, r.to)}`

  const offline = (input: string): Message => {
    const r: Reply = parseCommand(input, ctx)
    if (r.kind === 'change') {
      const head = t(`chat.intent.${r.intent}` as Key)
      return { who: 'app', text: r.limited ? `${head}\n${t('chat.limited')}` : head, rows: r.rows, cli: r.cli, from: r.from }
    }
    if (r.key === 'next') {
      if (!sum) return { who: 'app', text: t('chat.say.nextNoLog') }
      if (!sum.next) return { who: 'app', text: t('sum.doneTitle') }
      const it = itemText(sum.next, t)
      return { who: 'app', text: `${it.title}\n${it.body}`, cli: sum.next.cli.length ? sum.next.cli : undefined, from: sum.next.from }
    }
    return { who: 'app', text: t(`chat.say.${r.key}` as Key) }
  }

  const systemPrompt = () => {
    const allowed = [
      ...Object.entries(ALLOWED).map(([n, [lo, hi]]) => `${n} ${lo}..${hi}`),
      ...Object.entries(ENUMS).map(([n, w]) => `${n} ${w.join('|')}`),
    ].join('\n')
    const next = sum?.next ? itemText(sum.next, t).title : '—'
    const later = sum ? sum.later.slice(0, 6).map((i) => itemText(i, t).title).join('; ') : '—'
    const memo = notes ? `\n\n${t('chat.ai.notesHead')}\n${notes}` : ''
    return fill(t('chat.ai.system'), {
      allowed,
      values: JSON.stringify(knownValues(ctx)),
      source: info ? `${info.boardName}, Betaflight ${info.firmware} (USB)` : log ? `${t('chat.source.log')}: ${String(log.sysConfig.firmwareVersion ?? '')}` : '—',
      next, later,
    }) + memo
  }

  const viaAi = async (input: string, history: Message[]): Promise<Message> => {
    const talk = [...history.slice(-8), { who: 'me', text: input } as Message].map((m) => `${m.who === 'me' ? t('chat.ai.pilot') : t('chat.ai.helper')}: ${m.text}${m.cli ? `\n${m.cli.join('\n')}` : ''}`).join('\n\n')
    const res = await ai!.ask(systemPrompt(), talk)
    if (res.error) return { who: 'app', text: `${fill(t('chat.ai.error'), { error: res.error })}\n\n${offline(input).text}`, ai: true }
    const lines = (res.cli ?? []).map((l) => l.trim()).filter((l) => l && l !== 'save')
    if (!lines.length) return { who: 'app', text: res.reply ?? '', ai: true }
    // The AI only proposes: the same checks as every other advice decide whether it may be written.
    const known = knownValues(ctx)
    try {
      const changes = parseSetLines(lines)
      const big = tooBigStep(changes, known)
      if (big) return { who: 'app', text: `${res.reply}\n\n${fill(t('chat.ai.tooBig'), { name: big })}`, ai: true }
      const from = Object.fromEntries(changes.filter((c) => c.name in known).map((c) => [c.name, known[c.name]]))
      return { who: 'app', text: res.reply ?? '', cli: [...lines, 'save'], from, ai: true }
    } catch (e) {
      return { who: 'app', text: `${res.reply}\n\n${fill(t('chat.ai.rejected'), { error: e instanceof Error ? e.message : String(e) })}`, ai: true }
    }
  }

  const send = async () => {
    const input = text.trim()
    if (!input || busy) return
    const history = messages
    setMessages((m) => [...m, { who: 'me', text: input }])
    setText('')
    if (aiReady && useAi) {
      setBusy(true)
      try {
        const reply = await viaAi(input, history)
        setMessages((m) => [...m, reply])
      } finally { setBusy(false) }
    } else setMessages((m) => [...m, offline(input)])
  }

  const last = [...messages].reverse().find((m) => m.who === 'app')
  const examples = [t('chat.ex1'), t('chat.ex2'), t('chat.ex3'), t('chat.ex4')]

  return (
    <div className="view">
      <div className="head"><h1>{t('nav.chat')}</h1><span className="sub">{t('chat.subtitle')}</span></div>
      <div className="grid">
        <Glass className="card chat" hint={t(window.navigator.platform.startsWith('Win') ? 'chat.voiceWin' : 'chat.voiceMac')}>
          <div className="chat-top">
            <span className="note small">
              {info ? fill(t('chat.source.fc'), { board: info.boardName }) : log ? t('chat.source.logOnly') : t('chat.source.none')}
            </span>
            {aiReady && (
              <button className={`chip ${useAi ? 'on' : ''}`} onClick={() => setUseAi(!useAi)} title={t('chat.ai.hint')}>
                {useAi ? '◉' : '○'} {t('chat.ai.mode')}
              </button>
            )}
            {aiReady && files && (
              <button className={`chip ${notes ? 'on' : ''}`} onClick={() => void openNotes()} title={t(notes ? 'chat.notes.hint' : 'chat.notes.none')}>
                {notes ? '◉' : '○'} {t('chat.notes')}
              </button>
            )}
          </div>

          <div className="chat-log">
            {!messages.length && (
              <div className="chat-msg bot">
                <p>{t(aiReady && useAi ? 'chat.helloAi' : 'chat.hello')}</p>
                <div className="chat-examples">
                  {examples.map((e) => <button key={e} className="chip" onClick={() => setText(e)}>{e}</button>)}
                </div>
              </div>
            )}
            {messages.map((m, k) => (
              <div key={k} className={`chat-msg ${m.who === 'me' ? 'me' : 'bot'}`}>
                {m.ai && <span className="chat-tag">{t('chat.ai.tag')}</span>}
                {m.text.split('\n').map((line, i) => <p key={i}>{line}</p>)}
                {m.rows && <ul className="chat-rows">{m.rows.map((r, i) => <li key={i}>{rowText(r)}</li>)}</ul>}
                {m.cli && <pre className="cli">{m.cli.filter((l) => l !== 'save').join('\n')}</pre>}
                {m.cli && m === last && (info
                  ? <ApplyPanel key={k} cli={m.cli} uid={info.uid} current={m.from} currentTitle={t('style.now')} label={t('pw.apply')} />
                  : <p className="note small">{t('apply.connectFirst')}</p>)}
              </div>
            ))}
            {busy && <div className="chat-msg bot"><p className="note">{t('chat.ai.thinking')}</p></div>}
            <div ref={end} />
          </div>

          <form className="chat-input" onSubmit={(e) => { e.preventDefault(); void send() }}>
            <MicInput value={text} onChange={setText} placeholder={t('chat.placeholder')} />
            <button className="btn" type="submit" disabled={busy || !text.trim()}>{t('chat.send')}</button>
          </form>
          {messages.some((m) => m.cli) && (
            <div className="chat-links">
              <button className="chip" onClick={() => onOpen('summary')}>{t('nav.summary')}</button>
              <button className="chip" onClick={() => onOpen('write')}>{t('nav.write')}</button>
            </div>
          )}
        </Glass>
      </div>
    </div>
  )
}
