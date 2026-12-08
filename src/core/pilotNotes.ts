/**
 * «Памятка о пилоте»: a text file in the data folder (~/Drone Workbench/о пилоте.txt) that the chat's AI mode
 * adds to every question, so the assistant knows the pilot, the rules and the drones without being told again.
 * It stays on this computer; it is sent only with AI questions, like the drone's current values.
 */
export const PILOT_NOTES_FILE = 'о пилоте.txt'
/** Longer notes would slow every answer; the rest is cut. */
export const PILOT_NOTES_MAX = 6000

/** The text as sent: «#» lines (remarks for the reader) and repeated blank lines dropped. */
export function cleanNotes(text: string | null | undefined): string {
  if (!text) return ''
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').filter((l) => !l.trimStart().startsWith('#'))
  const out = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return out.length > PILOT_NOTES_MAX ? out.slice(0, PILOT_NOTES_MAX) : out
}

/** A new, empty memo: only remarks, so nothing is sent until the pilot writes something. */
export const NOTES_TEMPLATE = `# Памятка о пилоте — для чата Drone Workbench (режим «ИИ»).
# Напишите ниже простыми словами: как к вам обращаться, ваши правила, ваши дроны, что уже выяснили.
# Программа добавит этот текст к каждому вопросу в ИИ. Строки, начинающиеся с «#», не отправляются.

`
