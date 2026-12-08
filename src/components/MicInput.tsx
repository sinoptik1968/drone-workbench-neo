import { useRef, useState } from 'react'
import { locale, useI18n } from '../i18n'

// The standalone app starts the system dictation (window.dwDictate); Chrome has its own speech recognition
// (online). Elsewhere the microphone button is not shown and the field works as usual.
type Recognition = { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start(): void; stop(): void }
const w = window as unknown as { dwDictate?: () => Promise<boolean>; SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
const BrowserSpeech = w.SpeechRecognition ?? w.webkitSpeechRecognition

// Inside the standalone app the browser speech service has no key and never answers, so only Chrome uses it.
const standalone = 'dwFiles' in window
export const micAvailable = !!w.dwDictate || (!standalone && !!BrowserSpeech)

interface Props {
  value: string
  onChange: (v: string) => void
  multiline?: boolean
  rows?: number
  placeholder?: string
  className?: string
  inputMode?: 'text' | 'decimal'
}

/** Text field with a microphone button: speak instead of typing; typing still works. */
export function MicInput({ value, onChange, multiline, rows, placeholder, className, inputMode }: Props) {
  const { t, lang } = useI18n()
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const [listening, setListening] = useState(false)
  const rec = useRef<Recognition | null>(null)

  const talk = async () => {
    const el = field.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    if (w.dwDictate) { await w.dwDictate(); return }
    if (!BrowserSpeech || standalone) return
    if (listening) { rec.current?.stop(); return }
    const r = new BrowserSpeech()
    r.lang = locale(lang)
    r.interimResults = false
    r.onresult = (e) => {
      const said = Array.from(e.results, (x) => x[0].transcript).join(' ').trim()
      if (said) onChange(value ? `${value.trimEnd()} ${said}` : said)
    }
    r.onend = r.onerror = () => setListening(false)
    rec.current = r
    setListening(true)
    r.start()
  }

  const common = {
    ref: field, value, placeholder, inputMode,
    className: `${className ?? ''} ${micAvailable ? 'with-mic' : ''}`,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  }
  return (
    <div className="mic-field">
      {multiline ? <textarea rows={rows} {...common} /> : <input {...common} />}
      {micAvailable && (
        <button type="button" className={`mic ${listening ? 'on' : ''}`} title={t(listening ? 'mic.stop' : 'mic.title')} aria-label={t('mic.title')}
          onMouseDown={(e) => e.preventDefault()} onClick={() => void talk()}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V21h2v-3.07A7 7 0 0 0 19 11h-2Z" />
          </svg>
        </button>
      )}
    </div>
  )
}
