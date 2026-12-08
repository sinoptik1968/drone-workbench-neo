import { describe, expect, it } from 'vitest'
import { english, type Key } from '../i18n'
import { extra } from '../locales'

// Every added language must have every phrase, with the same {placeholders} as English
// (a lost {n} would show a hole instead of a number).
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')

// All 4 chunks assembled for all 8 languages (08.12.2026): every key present, placeholders checked.
describe('added languages', () => {
  for (const [lang, phrases] of Object.entries(extra)) {
    it(`${lang}: complete, same placeholders as English`, () => {
      const keys = Object.keys(english) as Key[]
      expect(keys.filter((k) => !phrases[k]?.trim())).toEqual([])
      expect(keys.filter((k) => phrases[k] !== undefined && holes(phrases[k]!) !== holes(english[k]))).toEqual([])
    })
  }
})
