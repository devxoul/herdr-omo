import { describe, expect, test } from 'bun:test'

import { glyphOf } from '../src/mod/inline'
import type { Measure } from '../src/mod/inline'
import { columnAt, lineRange, ordered, selectedText, sliceRuns, wordAt } from '../src/mod/selection'

const widths: Measure = (char) => (glyphOf(char) === '한' ? 18 : 10)

describe('selection', () => {
  test('orders a selection dragged backwards', () => {
    const a = { block: 1, line: 0, col: 3 }
    const b = { block: 0, line: 2, col: 5 }
    expect(ordered(a, b)).toEqual([b, a])
  })

  test('finds the columns each line contributes', () => {
    const start = { block: 0, line: 1, col: 4 }
    const end = { block: 1, line: 0, col: 2 }
    expect(lineRange(start, end, 0, 0, 10)).toBeNull()
    expect(lineRange(start, end, 0, 1, 10)).toEqual([4, 10])
    expect(lineRange(start, end, 0, 2, 10)).toEqual([0, 10])
    expect(lineRange(start, end, 1, 0, 10)).toEqual([0, 2])
    expect(lineRange(start, end, 1, 1, 10)).toBeNull()
  })

  test('hits the nearest character boundary, counting wide characters wider', () => {
    const runs = [{ text: 'ab' }, { text: '한c', bold: true }]
    expect(columnAt(runs, 4, widths)).toBe(0)
    expect(columnAt(runs, 6, widths)).toBe(1)
    expect(columnAt(runs, 31, widths)).toBe(3)
    expect(columnAt(runs, 500, widths)).toBe(4)
  })

  test('slices runs at columns, keeping their styles', () => {
    expect(sliceRuns([{ text: 'abc' }, { text: 'def', code: true }], 2, 4)).toEqual({
      before: [{ text: 'ab' }],
      selected: [{ text: 'c' }, { text: 'd', code: true }],
      after: [{ text: 'ef', code: true }],
    })
  })

  test('selects the word under a double-click', () => {
    const runs = [{ text: 'see ' }, { text: 'some_code', code: true }, { text: ', 한국어.' }]
    expect(wordAt(runs, 6)).toEqual([4, 13])
    expect(wordAt(runs, 16)).toEqual([15, 18])
  })

  test('copies wrapped lines as one, source lines and blocks apart', () => {
    const blocks = new Map([
      [
        1000,
        [
          { runs: [{ text: 'first part' }], hard: true },
          { runs: [{ text: 'of it' }], hard: false },
          { runs: [{ text: 'next' }], hard: true },
        ],
      ],
      [3000, [{ runs: [{ text: 'second' }], hard: true }]],
      [9000, [{ runs: [{ text: 'after' }], hard: true }]],
    ])
    expect(selectedText(blocks, { block: 1000, line: 0, col: 6 }, { block: 3000, line: 0, col: 3 })).toBe(
      'part of it\nnext\n\nsec',
    )
  })
})
