import { describe, expect, test } from 'bun:test'

import type { TreeNode } from '../src/mod/rpc'
import { activeMessages, alignEntries, filterRows, treeLabels, treeRows } from '../src/mod/sessions'

const user = (id: string, parentId: string | null, text: string, children: TreeNode[] = []): TreeNode => ({
  entry: { type: 'message', id, parentId, message: { role: 'user', content: [{ type: 'text', text }] } },
  children,
})
const reply = (id: string, parentId: string, text: string, children: TreeNode[] = []): TreeNode => ({
  entry: { type: 'message', id, parentId, message: { role: 'assistant', content: [{ type: 'text', text }] } },
  children,
})
const custom = (id: string, parentId: string | null, children: TreeNode[]): TreeNode => ({
  entry: { type: 'custom', id, parentId },
  children,
})

// u1 -> a1 -> (u2 -> a2 -> c2) | (u3 -> a3), with bookkeeping entries in between and the leaf on c2.
const tree: TreeNode[] = [
  custom('c0', null, [
    user('u1', 'c0', 'first', [
      reply('a1', 'u1', 'one', [
        user('u3', 'a1', 'other', [reply('a3', 'u3', 'three')]),
        { ...user('u2', 'a1', 'second', [reply('a2', 'u2', 'two', [custom('c2', 'a2', [])])]), label: 'keep' },
      ]),
    ]),
  ]),
]

describe('treeRows', () => {
  test('skips bookkeeping, indents only at branch points and puts the current branch first', () => {
    const rows = treeRows(tree, 'c2')
    expect(rows.map((r) => [r.text, r.depth, Boolean(r.active), Boolean(r.current)])).toEqual([
      ['user: first', 0, true, false],
      ['assistant: one', 0, true, false],
      ['user: second', 1, true, false],
      ['assistant: two', 1, true, true],
      ['user: other', 1, false, false],
      ['assistant: three', 1, false, false],
    ])
    expect(rows[2]!.label).toBe('keep')
  })
})

describe('activeMessages', () => {
  test('lists the prompts and replies on the path to the leaf, oldest first', () => {
    expect(activeMessages(tree, 'c2').map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2'])
  })
})

describe('treeLabels', () => {
  test('collects labels from every branch', () => {
    expect([...treeLabels(tree)]).toEqual([['u2', 'keep']])
  })
})

describe('alignEntries', () => {
  const stored = activeMessages(tree, 'c2')

  test('names messages from the newest back, past what a compaction left out', () => {
    const shown = [
      { role: 'user' as const, text: 'second' },
      { role: 'assistant' as const, text: 'two' },
    ]
    expect(alignEntries(shown, stored)).toEqual(['u2', 'a2'])
  })

  test('names nothing from where the transcript and the tree part ways', () => {
    const shown = [
      { role: 'user' as const, text: 'first' },
      { role: 'assistant' as const, text: 'one' },
      { role: 'user' as const, text: 'newer prompt' },
    ]
    expect(alignEntries(shown, stored)).toEqual([undefined, undefined, undefined])
  })
})

describe('filterRows', () => {
  test('matches text and labels case-insensitively', () => {
    const rows = treeRows(tree, 'c2')
    expect(filterRows(rows, 'KEEP').map((r) => r.id)).toEqual(['u2'])
    expect(filterRows(rows, '  ')).toBe(rows)
  })
})
