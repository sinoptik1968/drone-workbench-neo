import { describe, expect, it } from 'vitest'
import { cleanNotes, NOTES_TEMPLATE, PILOT_NOTES_MAX } from './pilotNotes'

describe('pilot notes', () => {
  it('drops remarks, BOM, Windows line ends and extra blank lines', () => {
    expect(cleanNotes('﻿# remark\r\nПравило 1\r\n\r\n\r\n\r\n  # another\r\nДрон: вуп\r\n')).toBe('Правило 1\n\nДрон: вуп')
  })
  it('the empty template sends nothing', () => {
    expect(cleanNotes(NOTES_TEMPLATE)).toBe('')
    expect(cleanNotes(null)).toBe('')
  })
  it('is cut to a size that keeps answers quick', () => {
    expect(cleanNotes('я'.repeat(PILOT_NOTES_MAX + 500)).length).toBe(PILOT_NOTES_MAX)
  })
})
