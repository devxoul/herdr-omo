import { describe, expect, test } from 'bun:test'

import { countdown, draftAnswers, permissionParts, resolvedNotice } from '../src/mod/questions'
import type { QuestionAsk } from '../src/mod/rpc'

const ask = {
  questions: [
    { id: 'a', header: 'Color', question: 'Which?', options: [], multiSelect: false },
    { id: 'b', header: 'Size', question: 'Which?', options: [], multiSelect: true },
  ],
} as unknown as QuestionAsk

describe('draftAnswers', () => {
  test('keeps questions with a pick or typed words, and trims the words', () => {
    const draft = { picked: { a: ['Red'], b: [] }, text: { b: '  big ', c: ' ' }, comment: '' }
    expect(draftAnswers(draft)).toEqual({ a: { selected: ['Red'] }, b: { selected: [], text: 'big' } })
  })
})

describe('countdown', () => {
  test.each([
    [29 * 60_000 + 1, '29:01'],
    [3_600_000 + 65_000, '1:01:05'],
    [-5, '0:00'],
  ])('%p ms reads %p', (ms, text) => {
    expect(countdown(ms)).toBe(text)
  })
})

describe('permissionParts', () => {
  test('splits the permission from its details', () => {
    expect(permissionParts('Permission required: read\n\nPath: /a.txt')).toEqual({
      permission: 'read',
      details: 'Path: /a.txt',
    })
  })
})

describe('resolvedNotice', () => {
  test('lists answers, quotes typed words and the comment, and says who answered elsewhere', () => {
    const answers = { a: { selected: ['Red'], text: 'darker' } }
    expect(resolvedNotice(ask, 'comment-submitted', answers, 'ok', 'local_ui')).toBe(
      '↳ Color: Red, "darker"\n↳ Size: (no answer)\n"ok" (answered in the TUI)',
    )
  })

  test('marks a cancelled question', () => {
    expect(resolvedNotice(ask, 'cancelled', {}, undefined, undefined)).toBe(
      '↳ Color: (no answer)\n↳ Size: (no answer) (cancelled)',
    )
  })
})
