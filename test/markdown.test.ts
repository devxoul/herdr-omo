import { describe, expect, test } from 'bun:test'

import { markdownBlocks } from '../src/mod/markdown'

describe('markdownBlocks', () => {
  test('splits headings, paragraphs, tables, quotes, lists and rules', () => {
    const source = [
      '## The **plan**',
      'Some *text*',
      'goes on.',
      '',
      'Next paragraph.',
      '| a | b |',
      '|---|---|',
      '',
      '> quoted',
      '> more',
      '- one',
      '  still one',
      '  - nested',
      '',
      '2. two',
      '---',
      'after',
    ].join('\n')

    expect(markdownBlocks(source)).toEqual([
      { type: 'heading', level: 2, text: 'The **plan**' },
      { type: 'paragraph', text: 'Some *text*\ngoes on.' },
      { type: 'paragraph', text: 'Next paragraph.' },
      { type: 'table', text: '| a | b |\n|---|---|' },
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
      { type: 'paragraph', text: 'after' },
    ])
  })

  test('keeps code blocks whole, even an unclosed one still streaming in', () => {
    const source = ['```sh', '', '# not a heading', '- not a list', '```', '# heading', '~~~', '> open'].join('\n')

    expect(markdownBlocks(source)).toEqual([
      { type: 'code', lang: 'sh', text: '\n# not a heading\n- not a list' },
      { type: 'heading', level: 1, text: 'heading' },
      { type: 'code', lang: '', text: '> open' },
    ])
  })
})
