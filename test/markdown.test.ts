import { describe, expect, test } from 'bun:test'

import { markdownBlocks } from '../src/mod/markdown'

describe('markdownBlocks', () => {
  test('draws headings, quotes, lists and rules, and leaves the rest to Markdown', () => {
    const source = [
      '## The **plan** for `x`',
      'Some *text* here.',
      '| a | b |',
      '',
      '> quoted',
      '> more',
      '- one',
      '  still one',
      '  - nested',
      '2. two',
      '---',
      'after',
    ].join('\n')

    expect(markdownBlocks(source)).toEqual([
      { type: 'heading', level: 2, text: 'The plan for x' },
      { type: 'markdown', text: 'Some *text* here.\n| a | b |\n' },
      { type: 'quote', text: 'quoted\nmore' },
      {
        type: 'list',
        items: [
          { marker: '•', depth: 0, text: 'one\nstill one' },
          { marker: '•', depth: 1, text: 'nested' },
          { marker: '2.', depth: 0, text: 'two' },
        ],
      },
      { type: 'rule' },
      { type: 'markdown', text: 'after' },
    ])
  })

  test('keeps code blocks whole, even an unclosed one still streaming in', () => {
    const source = ['```sh', '# not a heading', '- not a list', '```', '# heading', '~~~', '> open'].join('\n')

    expect(markdownBlocks(source)).toEqual([
      { type: 'markdown', text: '```sh\n# not a heading\n- not a list\n```' },
      { type: 'heading', level: 1, text: 'heading' },
      { type: 'markdown', text: '~~~\n> open' },
    ])
  })
})
