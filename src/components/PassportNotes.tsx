import { useMemo } from 'react'
import type { FlightLog } from '../core/blackbox'
import { passportNotes, type PassportNote } from '../core/passportCheck'
import { useDrone } from '../drone'
import { fill, useI18n, type Key } from '../i18n'
import { useLogPassport, useUsePassport } from '../settings'
import { ApplyPanel } from './ApplyPanel'
import { Glass } from './Glass'

const DOT: Record<string, string> = { ok: '#3ef2c8', suggest: '#5aa9ff', warn: '#ffd27a', info: '#7f95a8' }

function texts(n: PassportNote, t: (k: Key) => string): { title: string; body: string } {
  const k = (s: string) => t(s as Key)
  switch (n.kind) {
    case 'motor-lines': {
      let body = fill(k('pp.motor-lines.b'), { top: n.topHz, lo: n.topLoadedHz[0], hi: n.topLoadedHz[1] })
      if (n.measuredHz) body += ` ${fill(k('pp.motor-lines.m'), { m: n.measuredHz })}`
      if (n.blades) body += ` ${fill(k('pp.motor-lines.blades'), { n: n.blades, bp: n.blades * n.topLoadedHz[1] })}`
      return { title: k('pp.motor-lines.t'), body }
    }
    case 'too-fast': case 'too-slow': return { title: k(`pp.${n.kind}.t`), body: fill(k(`pp.${n.kind}.b`), { m: n.measuredHz, c: n.ceilingHz }) }
    case 'kv-ok': case 'kv-low': return { title: k(`pp.${n.kind}.t`), body: fill(k(`pp.${n.kind}.b`), { pct: Math.round(n.ratio * 100) }) }
    case 'poles-mismatch': case 'cells-mismatch': return { title: k(`pp.${n.kind}.t`), body: fill(k(`pp.${n.kind}.b`), { p: n.passport, l: n.log }) }
    case 'harmonics-low': return { title: k('pp.harmonics-low.t'), body: fill(k('pp.harmonics-low.b'), { n: n.blades, h: n.harmonics }) }
    case 'notch-range': return { title: k('pp.notch-range.t'), body: fill(k('pp.notch-range.b'), { max: n.maxHz, need: n.needHz }) }
    case 'more': return { title: k('pp.more.t'), body: fill(k('pp.more.b'), { fields: n.fields.map((f) => k(`pass.f.${f}`)).join(', ') }) }
  }
}

/** «By the passport»: extra hints for the loaded log. Switched off or without a passport, nothing changes. */
export function PassportNotes({ log }: { log: FlightLog }) {
  const { t } = useI18n()
  const info = useDrone().info
  const [on, setOn] = useUsePassport()
  const board = String(log.sysConfig['Board information'] ?? log.sysConfig.boardInformation ?? '')
  const card = useLogPassport(board, info ? { uid: info.uid, board: info.boardName } : null)
  const notes = useMemo(() => (on && card ? passportNotes(card.passport, log) : []), [on, card, log])
  const cli = notes.flatMap((n) => ('cli' in n ? n.cli : []))

  return (
    <Glass className="card" hint={on && card && t('pp.note')}>
      <h3>{t('pp.title')}{on && card ? ` · ${card.name}` : ''}
        <button className={`chip ${on ? 'on' : ''}`} style={{ marginLeft: 'auto' }} onClick={() => setOn(!on)}>
          {on ? '✓ ' : ''}{t('pp.toggle')}
        </button>
      </h3>
      {!on && <p className="note">{t('pp.off')}</p>}
      {on && !card && <p className="note">{t('pp.none')}</p>}
      {notes.map((n, i) => {
        const { title, body } = texts(n, t)
        return (
          <div key={i} className={`advice ${n.kind === 'more' ? 'quiet' : ''}`}>
            <i style={{ background: DOT[n.severity], boxShadow: `0 0 10px ${DOT[n.severity]}` }} />
            <div><b>{title}</b><p>{body}</p></div>
          </div>
        )
      })}
      {cli.length > 0 && (
        <>
          <pre className="cli">{[...cli, 'save'].join('\n')}</pre>
          <ApplyPanel log={log} cli={[...cli, 'save']} />
        </>
      )}
    </Glass>
  )
}
