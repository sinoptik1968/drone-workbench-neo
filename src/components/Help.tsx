/** «?» that shows its text on hover or keyboard focus; several texts become paragraphs. */
type Text = string | false | null | undefined
export type HintText = Text | Text[]
export const hintParts = (text: HintText) => (Array.isArray(text) ? text : [text]).filter((x): x is string => !!x)

export function Help({ text, below = false }: { text: HintText; below?: boolean }) {
  const parts = hintParts(text)
  if (!parts.length) return null
  return (
    <span className={`help ${below ? 'below' : ''}`} tabIndex={0} aria-label={parts.join(' ')}>?
      <span className="tip" role="tooltip">{parts.map((p, i) => <span key={i} className="tip-p">{p}</span>)}</span>
    </span>
  )
}
