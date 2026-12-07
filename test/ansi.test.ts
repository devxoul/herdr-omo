import { describe, expect, test } from 'bun:test'

import { ansiRuns, xterm } from '../src/mod/ansi'

describe('ansiRuns', () => {
  test('colors text by the indexes omo sends', () => {
    expect(ansiRuns('\u001b[38;5;5mhi\u001b[39m \u001b[38;5;2mok\u001b[39m')).toEqual([
      { text: 'hi', color: 5 },
      { text: ' ' },
      { text: 'ok', color: 2 },
    ])
  })

  test('reads basic, bright, 256 and truecolor foregrounds', () => {
    expect(ansiRuns('\u001b[31ma\u001b[92mb\u001b[38;5;196mc\u001b[38;2;1;2;255md').map((r) => r.color)).toEqual([
      1,
      10,
      '#ff0000',
      '#0102ff',
    ])
  })

  test('tracks weight and emphasis until reset', () => {
    expect(ansiRuns('\u001b[1;3mbold\u001b[22m it\u001b[0m plain')).toEqual([
      { text: 'bold', bold: true, italic: true },
      { text: ' it', italic: true },
      { text: ' plain' },
    ])
  })

  test('ignores backgrounds, cursor moves, links and control characters', () => {
    expect(ansiRuns('\u001b[48;5;4m\u001b[2Ka\u001b]8;;https://x\u0007b\u001b]8;;\u0007\tc\r')).toEqual([
      { text: 'ab    c' },
    ])
  })
})

describe('xterm', () => {
  test('maps the color cube and the grays', () => {
    expect([xterm(16), xterm(196), xterm(231), xterm(232), xterm(255)]).toEqual([
      '#000000',
      '#ff0000',
      '#ffffff',
      '#080808',
      '#eeeeee',
    ])
  })
})
