// Text selection over the lines the tab lays out itself (inline.ts), which plain elements don't have: positions are a
// prose block's order in the transcript, a line in it and a column counted in characters.
import { charWidth } from './inline'
import type { Run, Widths } from './inline'

export type Pos = { block: number; line: number; col: number }
// `hard`: the line starts a line of its own in the source, rather than continuing one the tab wrapped.
export type Line = { runs: Run[]; hard: boolean }

export function ordered(a: Pos, b: Pos): [Pos, Pos] {
  return before(b, a) ? [b, a] : [a, b]
}

export function lineRange(start: Pos, end: Pos, block: number, line: number, length: number): [number, number] | null {
  const at = { block, line, col: 0 }
  if (before(at, { ...start, col: 0 }) || before({ ...end, col: 0 }, at)) return null
  const from = start.block === block && start.line === line ? start.col : 0
  const to = end.block === block && end.line === line ? end.col : length
  return from < to ? [from, to] : null
}

export function columnAt(runs: Run[], x: number, widths: Widths): number {
  let at = 0
  let col = 0
  for (const char of Array.from(runs.map((run) => run.text).join(''))) {
    const w = charWidth(char, widths)
    if (x < at + w / 2) return col
    at += w
    col++
  }
  return col
}

export function sliceRuns(runs: Run[], from: number, to: number): { before: Run[]; selected: Run[]; after: Run[] } {
  const parts = { before: [] as Run[], selected: [] as Run[], after: [] as Run[] }
  let col = 0
  for (const run of runs) {
    const chars = Array.from(run.text)
    const cut = (a: number, b: number) => chars.slice(Math.max(0, a - col), Math.max(0, b - col)).join('')
    for (const [part, text] of [
      ['before', cut(col, from)],
      ['selected', cut(from, to)],
      ['after', cut(to, col + chars.length)],
    ] as const)
      if (text) parts[part].push({ ...run, text })
    col += chars.length
  }
  return parts
}

// The word around a column, for a double-click: letters and digits, else the run of one other character class.
export function wordAt(runs: Run[], col: number): [number, number] {
  const chars = Array.from(runs.map((run) => run.text).join(''))
  const kind = (c: string | undefined) =>
    c === undefined ? null : /\s/.test(c) ? 's' : /[\p{L}\p{N}_]/u.test(c) ? 'w' : c
  const at = Math.min(col, chars.length - 1)
  const target = kind(chars[at])
  let from = at
  let to = at + 1
  while (from > 0 && kind(chars[from - 1]) === target) from--
  while (to < chars.length && kind(chars[to]) === target) to++
  return [from, to]
}

// The selected text as the source had it: wrapped lines rejoin with the space they broke at, source lines with a line
// break, and blocks with a blank line. Block numbers may have gaps.
export function selectedText(blocks: Map<number, Line[]>, start: Pos, end: Pos): string {
  let text = ''
  const numbers = [...blocks.keys()].filter((b) => b >= start.block && b <= end.block).sort((a, b) => a - b)
  for (const b of numbers) {
    const lines = blocks.get(b)!
    if (b > start.block) text += '\n\n'
    lines.forEach((line, l) => {
      const plain = line.runs.map((run) => run.text).join('')
      const range = lineRange(start, end, b, l, Array.from(plain).length)
      if (!range) return
      const atStart = b === start.block && l === start.line
      if (!atStart && l > 0) text += line.hard ? '\n' : ' '
      text += Array.from(plain).slice(range[0], range[1]).join('')
    })
  }
  return text
}

function before(a: Pos, b: Pos): boolean {
  return a.block !== b.block ? a.block < b.block : a.line !== b.line ? a.line < b.line : a.col < b.col
}
