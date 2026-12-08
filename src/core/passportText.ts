// Passport from one spoken or typed sentence (Russian or Ukrainian, e.g. from macOS dictation):
// «рама три с половиной дюйма, пропеллеры 3.5 на 2.5, три лопасти, моторы 1804 2850 кв, батарея 4S 650 мАч,
// без батареи 185 грамм, батарея 95 грамм». Each number is read by its unit, or else by the last part named
// before it; what cannot be placed is left out, never guessed.
import type { Passport } from './passport'

type Part = 'frame' | 'props' | 'motors' | 'battery' | 'weight'

// JavaScript's \b only knows Latin letters, so word edges are spelled out for Cyrillic.
const B = "(?<![\\p{L}'ʼ])", E = "(?![\\p{L}])"
const word = (alts: string, flags = 'gu') => new RegExp(`${B}(?:${alts})${E}`, flags)

const WORD_NUMBERS: [RegExp, number][] = [
  [word('одна|один|одну|одне'), 1], [word('две|два|дві'), 2], [word('три'), 3], [word('четыре|чотири'), 4],
  [word("пять|пʼять|п'ять"), 5], [word('шесть|шість'), 6], [word('семь|сім'), 7], [word('восемь|вісім'), 8],
  [word("девять|девʼять|дев'ять"), 9], [word('десять'), 10], [word('одиннадцать|одинадцять'), 11], [word('двенадцать|дванадцять'), 12],
]

// Prefixed blade words come before the numbers are replaced: «трёхлопастные» → 3 лопасти.
const BLADE_WORDS: [RegExp, number][] = [
  [/двух\s*лопаст\S*|дволопат\S*/g, 2], [/тр[её]х\s*лопаст\S*|трилопат\S*/g, 3],
  [/четыр[её]х\s*лопаст\S*|чотирилопат\S*/g, 4], [/пяти\s*лопаст\S*|пʼятилопат\S*/g, 5],
]

const PARTS: [Part, RegExp][] = [
  ['frame', word('рам[аыуеіо]?')],
  ['props', word('пропел\\S*|пропы|пропи|винт\\S*')],
  ['motors', word('мотор\\S*|двигун\\S*|двигател\\S*')],
  ['battery', word('батаре\\S*|акум\\S*|аккум\\S*')],
  ['weight', word('вес|весит|вага|важить')],
]

/** Units right after a number. */
const UNITS: [string, RegExp][] = [
  ['inch', /^\s*(дюйм\S*|"|″)/],
  ['gram', new RegExp(`^\\s*(?:грам\\S*|гр${E}|г${E}|g\\b)`, 'u')],
  ['kv', new RegExp(`^\\s*(?:kv\\b|кв${E}|ка\\s*ве${E}|к\\s*в${E})`, 'u')],
  ['mah', /^\s*(mah|мач|ма\s*ч|м\s*а\s*ч|миллиампер\S*|міліампер\S*|мілі\S*)/],
  ['cells', new RegExp(`^\\s*(?:s\\b|эс${E}|ес${E}|банк\\S*|cell\\S*)`, 'u')],
  ['blades', /^\s*(лопаст\S*|лопат\S*|blade\S*)/],
  ['poles', /^\s*(полюс\S*|pole\S*)/],
]

const DRY = word('без\\s+батаре\\S*|без\\s+акум\\S*|без\\s+аккум\\S*|сух\\S*|сборк\\S*|збірк\\S*|дрон\\S*|весь|вся|весит|важить', 'u')

function normalise(text: string): string {
  let s = ` ${text.toLowerCase().replace(/ё/g, 'е').replace(/[’`]/g, "'")} `
  for (const [re, n] of BLADE_WORDS) s = s.replace(re, `${n} лопасти`)
  for (const [re, n] of WORD_NUMBERS) s = s.replace(re, String(n))
  // «три с половиной» / «три з половиною» → 3.5; «3,5» → 3.5; «4с» / «4 s» stay for the unit match.
  s = s.replace(/(\d+)\s+(с|з|и|і)\s+половин\S*/g, '$1.5')
  s = s.replace(/(\d),(\d)/g, '$1.$2')
  s = s.replace(/(\d)\s*[x×х]\s*(\d)/g, '$1 на $2')
  return s
}

export function parseDescription(text: string): Passport {
  const s = normalise(text)
  const out: Passport = {}
  const num = /\d+(?:\.\d+)?/g
  let m: RegExpExecArray | null
  let lastEnd = 0
  const latinFor = new Map<Part, string[]>()

  // Latin words (models, brands) go to the part named right before them.
  for (const w of s.matchAll(/(?<![a-z0-9])[a-z][a-z-]*(?:\s+[a-z][a-z-]*)*/g)) {
    const word = w[0].trim()
    if (/^(s|kv|mah|g|x)$/.test(word)) continue
    const part = partBefore(s, w.index!)
    if (part) latinFor.set(part, [...(latinFor.get(part) ?? []), word])
  }

  while ((m = num.exec(s))) {
    const value = Number(m[0])
    const after = s.slice(m.index + m[0].length)
    const unit = UNITS.find(([, re]) => re.test(after))?.[0]
    const part = partBefore(s, m.index)
    const between = s.slice(lastEnd, m.index)
    lastEnd = m.index + m[0].length
    const set = <K extends keyof Passport>(k: K, v: Passport[K]) => { if (out[k] === undefined) out[k] = v }

    if (unit === 'gram') {
      if (DRY.test(between)) set('weightDry', value)
      else if (part === 'battery') set('weightBattery', value)
      else if (part === 'frame') set('weightFrame', value)
      else set('weightDry', value)
    } else if (unit === 'kv') set('motorKv', value)
    else if (unit === 'mah') set('batteryMah', value)
    else if (unit === 'cells') set('cells', value)
    else if (unit === 'blades') set('propBlades', value)
    else if (unit === 'poles') set('motorPoles', value)
    else if (part === 'frame' && value <= 15) set('frameInch', value)
    else if (part === 'props') {
      if (out.propInch === undefined && value <= 15) out.propInch = value
      else if (out.propPitch === undefined && value <= 10 && /на\s*$/.test(between)) out.propPitch = value
      else if (out.propPitch === undefined && value <= 10 && !Number.isInteger(value)) out.propPitch = value
      else if (out.propBlades === undefined && Number.isInteger(value) && value >= 2 && value <= 6) out.propBlades = value
    } else if (part === 'motors') {
      if (/^\d{4}$/.test(m[0]) && out.motorSize === undefined && Number(m[0].slice(0, 2)) >= 6 && Number(m[0].slice(0, 2)) <= 45 && value < 4600) out.motorSize = m[0]
      else if (value >= 100 && out.motorKv === undefined) out.motorKv = value
    } else if (part === 'battery') {
      if (value >= 100) set('batteryMah', value)
      else if (Number.isInteger(value) && value <= 12) set('cells', value)
    }
  }

  const latin = (p: Part) => latinFor.get(p)?.join(' ')
  if (latin('frame')) out.frameModel = latin('frame')
  if (latin('props')) out.propModel = latin('props')
  if (latin('motors')) out.motorBrand = latin('motors')
  return out
}

/** The part of the drone named last before this position, if any. */
function partBefore(s: string, pos: number): Part | null {
  let best: Part | null = null, at = -1
  for (const [part, re] of PARTS) {
    const g = new RegExp(re.source, 'gu')
    for (const m of s.slice(0, pos).matchAll(g)) if (m.index! > at) { at = m.index!; best = part }
  }
  return best
}

/** A number said into one field: «три с половиной» → 3.5, «2850 кв» → 2850; null if there is none. */
export function spokenNumber(text: string): number | null {
  const m = /\d+(?:\.\d+)?/.exec(normalise(text))
  return m ? Number(m[0]) : null
}
