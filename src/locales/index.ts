// Languages beyond Ukrainian, Russian and English: one file each, translated from the English phrases.
// A key missing in a file falls back to English (core/locales.test.ts lists what is missing).
import type { Key } from '../i18n'
import de from './de'
import es from './es'
import fr from './fr'
import it from './it'
import ja from './ja'
import pl from './pl'
import pt from './pt'
import zh from './zh'

export type ExtraLang = 'pl' | 'de' | 'es' | 'pt' | 'fr' | 'it' | 'zh' | 'ja'
export type Phrases = Partial<Record<Key, string>>
export const extra: Record<ExtraLang, Phrases> = { pl, de, es, pt, fr, it, zh, ja }
