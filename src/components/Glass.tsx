import { useRef, type ReactNode } from 'react'
import { Help, hintParts, type HintText } from './Help'

/**
 * Frosted panel. On hover it stays still (a tilting card made the cursor hard to aim): the border lights up in
 * the section colour and a soft light follows the cursor; small stat tiles lift a little (CSS).
 */
/** `hint`: explanations behind a «?» in the card's top-right corner instead of text on the card. */
export function Glass({ children, className = '', hint }: { children: ReactNode; className?: string; hint?: HintText }) {
  const ref = useRef<HTMLDivElement>(null)
  const move = (e: React.MouseEvent) => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--gx', `${((e.clientX - r.left) / r.width) * 100}%`)
    el.style.setProperty('--gy', `${((e.clientY - r.top) / r.height) * 100}%`)
  }
  return (
    <div ref={ref} className={`glass ${className}`} onMouseMove={move}>
      {children}
      {hintParts(hint).length > 0 && <span className="card-hint"><Help text={hint} below /></span>}
      <div className="glare" />
    </div>
  )
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Glass className="stat">
      <small>{label}</small>
      <b>{value}</b>
    </Glass>
  )
}
