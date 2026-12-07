// Herdr's TextView can't color text, so the tab draws inline markdown itself: styled runs laid out in lines it wraps on
// its own, which works because the tab's font is monospace and every character's width can be counted.
export type Run = { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; url?: string }
type Style = Omit<Run, 'text'>

// Character widths in pixels: a monospace cell, a Hangul syllable and other wide characters (CJK, emoji), each measured
// in the tab's font because fallback fonts don't draw wide characters at exactly two cells.
export type Widths = { narrow: number; hangul: number; wide: number }

export function inlineRuns(source: string): Run[] {
  const runs: Run[] = []
  parse(source, {}, runs)
  return merge(runs)
}

// Greedy wrapping at spaces. Wide characters may break anywhere, as browsers break CJK and Korean text; a word wider
// than the line breaks where it overflows. Lines don't start with the space they broke at.
export function wrapRuns(runs: Run[], maxWidth: number, widths: Widths): Run[][] {
  const lines: Run[][] = []
  let line: Run[] = []
  let used = 0
  const push = (piece: Run) => {
    const last = line.at(-1)
    if (last && sameStyle(last, piece)) last.text += piece.text
    else line.push({ ...piece })
  }
  const breakLine = () => {
    lines.push(trimEnd(line))
    line = []
    used = 0
  }
  for (const word of words(runs)) {
    const width = word.reduce((sum, part) => sum + textWidth(part.text, widths), 0)
    if (/^\s+$/.test(word[0]!.text)) {
      if (used === 0 && lines.length > 0) continue
      if (used + width > maxWidth) {
        breakLine()
        continue
      }
    } else if (used + width > maxWidth && used > 0) breakLine()
    if (width <= maxWidth || /^\s+$/.test(word[0]!.text)) {
      word.forEach(push)
      used += width
      continue
    }
    for (const part of word)
      for (const char of Array.from(part.text)) {
        const w = charWidth(char, widths)
        if (used + w > maxWidth && used > 0) breakLine()
        push({ ...part, text: char })
        used += w
      }
  }
  lines.push(trimEnd(line))
  return lines
}

export function textWidth(text: string, widths: Widths): number {
  let width = 0
  for (const char of Array.from(text)) width += charWidth(char, widths)
  return width
}

const EMPHASIS = [
  { mark: '***', style: { bold: true, italic: true } },
  { mark: '___', style: { bold: true, italic: true } },
  { mark: '**', style: { bold: true } },
  { mark: '__', style: { bold: true } },
  { mark: '~~', style: { strike: true } },
  { mark: '*', style: { italic: true } },
  { mark: '_', style: { italic: true } },
] as const

function parse(text: string, style: Style, runs: Run[]) {
  let plain = ''
  const flush = () => {
    if (plain) runs.push({ text: plain, ...style })
    plain = ''
  }
  let i = 0
  outer: while (i < text.length) {
    const rest = text.slice(i)
    if (rest[0] === '\\' && rest[1] && /[!-/:-@[-`{-~]/.test(rest[1])) {
      plain += rest[1]
      i += 2
      continue
    }
    const code = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest)
    if (code) {
      flush()
      runs.push({ ...style, text: code[2]!.replace(/^ (.*) $/, '$1'), code: true })
      i += code[0].length
      continue
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest) ?? /^<(https?:\/\/[^>\s]+)>/.exec(rest)
    if (link) {
      flush()
      parse(link[1]!, { ...style, url: link[2] ?? link[1] }, runs)
      i += link[0].length
      continue
    }
    for (const { mark, style: added } of EMPHASIS) {
      if (!rest.startsWith(mark) || /\s/.test(rest[mark.length] ?? ' ')) continue
      // Underscores inside a word (snake_case) are literal.
      if (mark[0] === '_' && /\w/.test(text[i - 1] ?? '')) continue
      const end = closing(rest, mark)
      if (end < 0) continue
      flush()
      parse(rest.slice(mark.length, end), { ...style, ...added }, runs)
      i += end + mark.length
      continue outer
    }
    plain += rest[0]
    i++
  }
  flush()
}

function closing(rest: string, mark: string): number {
  for (let at = rest.indexOf(mark, mark.length + 1); at > 0; at = rest.indexOf(mark, at + 1)) {
    if (/\s/.test(rest[at - 1]!)) continue
    // `**a*b**`: a single mark doesn't close on the first half of a double one.
    if (mark.length === 1 && rest[at + 1] === mark) {
      at++
      continue
    }
    if (mark[0] === '_' && /\w/.test(rest[at + mark.length] ?? '')) continue
    // `**b *c***`: a double mark closes at the end of a longer run, leaving the inner mark its own.
    while (mark.length > 1 && rest[at + mark.length] === mark[0]) at++
    return at
  }
  return -1
}

function merge(runs: Run[]): Run[] {
  const merged: Run[] = []
  for (const run of runs) {
    const last = merged.at(-1)
    if (last && sameStyle(last, run)) last.text += run.text
    else merged.push({ ...run })
  }
  return merged
}

function sameStyle(a: Run, b: Run): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.url === b.url
}

const WIDE = '\u1100-\u115f\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60'
// Breakable pieces: runs of spaces, words, and single wide characters.
const PIECES = new RegExp(`\\s+|[${WIDE}]|[^\\s${WIDE}]+`, 'gu')

// Pieces grouped into the units a line breaks between: a word that changes style partway (`code`, a link and its
// period) stays whole.
function words(runs: Run[]): Run[][] {
  const words: Run[][] = []
  let joinable = false
  for (const run of runs)
    for (const text of run.text.match(PIECES) ?? []) {
      const word = !/^\s/.test(text) && !new RegExp(`^[${WIDE}]$`, 'u').test(text)
      if (word && joinable) words.at(-1)!.push({ ...run, text })
      else words.push([{ ...run, text }])
      joinable = word
    }
  return words
}

export function charWidth(char: string, widths: Widths): number {
  const code = char.codePointAt(0)!
  if (/\p{M}|\u200d|[\ufe00-\ufe0f]/u.test(char)) return 0
  if ((code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f) || (code >= 0xac00 && code <= 0xd7a3))
    return widths.hangul
  const wide =
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  return wide ? widths.wide : widths.narrow
}

function trimEnd(line: Run[]): Run[] {
  const last = line.at(-1)
  if (last) last.text = last.text.replace(/\s+$/, '')
  return line.filter((run) => run.text)
}
