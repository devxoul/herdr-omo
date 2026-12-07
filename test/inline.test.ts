import { describe, expect, test } from 'bun:test'

import { glyphOf, inlineRuns, wrapRuns } from '../src/mod/inline'
import type { Measure, Run } from '../src/mod/inline'

const widths: Measure = (char) => ({ 한: 1.8, 中: 2 })[glyphOf(char)] ?? (glyphOf(char) ? 1 : 0)
const texts = (lines: Run[][]) => lines.map((line) => line.map((run) => run.text).join(''))

describe('inlineRuns', () => {
  test('styles bold, italic, code, strike and links', () => {
    expect(inlineRuns('a **b *c*** `d` ~~e~~ [f](https://example.com) <https://x.io>')).toEqual([
      { text: 'a ' },
      { text: 'b ', bold: true },
      { text: 'c', bold: true, italic: true },
      { text: ' ' },
      { text: 'd', code: true },
      { text: ' ' },
      { text: 'e', strike: true },
      { text: ' ' },
      { text: 'f', url: 'https://example.com' },
      { text: ' ' },
      { text: 'https://x.io', url: 'https://x.io' },
    ])
  })

  test('leaves literal marks alone', () => {
    expect(inlineRuns('snake_case_name, 2 * 3 * 4, \\*not\\*, **open')).toEqual([
      { text: 'snake_case_name, 2 * 3 * 4, *not*, **open' },
    ])
  })

  test('keeps markup inside code spans literal', () => {
    expect(inlineRuns('``a `b` **c**``')).toEqual([{ text: 'a `b` **c**', code: true }])
  })
})

describe('wrapRuns', () => {
  test('wraps at spaces and keeps styles across lines', () => {
    const lines = wrapRuns([{ text: 'one two ' }, { text: 'three four', bold: true }], 9, widths)
    expect(lines).toEqual([[{ text: 'one two' }], [{ text: 'three', bold: true }], [{ text: 'four', bold: true }]])
  })

  test('keeps a word whole across a change of style', () => {
    expect(texts(wrapRuns([{ text: 'see ' }, { text: 'code', code: true }, { text: ', ok' }], 8, widths))).toEqual([
      'see',
      'code, ok',
    ])
  })

  test("wraps by each character's width in its face", () => {
    // given: a proportional font, where i is narrow, m wide, and bold wider still
    const proportional: Measure = (char, run) => ({ i: 0.5, m: 1.5 })[char as 'i'] ?? 1 + (run.bold ? 0.5 : 0)

    // then
    expect(texts(wrapRuns([{ text: 'iiii mm' }], 3, proportional))).toEqual(['iiii', 'mm'])
    expect(texts(wrapRuns([{ text: 'ab ' }, { text: 'cd', bold: true }], 4, proportional))).toEqual(['ab', 'cd'])
  })

  test('breaks a word wider than the line', () => {
    expect(texts(wrapRuns([{ text: 'abcdefghij k' }], 4, widths))).toEqual(['abcd', 'efgh', 'ij k'])
  })

  test('breaks Korean between syllables by their measured width', () => {
    expect(texts(wrapRuns([{ text: '가나다라 마' }], 6, widths))).toEqual(['가나다', '라 마'])
  })

  test('keeps a line that starts with spaces indented', () => {
    expect(texts(wrapRuns([{ text: '  ab cd' }], 5, widths))).toEqual(['  ab', 'cd'])
  })
})
