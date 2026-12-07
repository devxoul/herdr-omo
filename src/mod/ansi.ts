// Extension statuses and widgets arrive as terminal text: omo colors them with SGR escapes (`theme.fg`), and in RPC mode
// its `system` theme sends 256-color indexes 0-15 so the terminal's own palette shows. The tab draws them as runs.
export type AnsiColor = number | `#${string}`
export type AnsiRun = {
  text: string
  color?: AnsiColor
  bold?: boolean
  dim?: boolean
  italic?: boolean
  strike?: boolean
}
type Style = Omit<AnsiRun, 'text'>

export function ansiRuns(source: string): AnsiRun[] {
  const runs: AnsiRun[] = []
  let style: Style = {}
  let text = ''
  const flush = () => {
    const last = runs.at(-1)
    if (!text) return
    if (last && sameStyle(last, style)) last.text += text
    else runs.push({ text, ...style })
    text = ''
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (c === '\u001b') {
      flush()
      const escape = escapeAt(source, i)
      if (escape.sgr !== undefined) style = sgr(style, escape.sgr)
      i = escape.end
    } else if (c === '\t') text += '    '
    else if (c >= ' ' && c !== '\u007f') text += c
  }
  flush()
  return runs
}

// Where the escape at `i` ends, and its parameters if it sets colors. OSC (titles, hyperlinks) draws nothing, and CSI
// other than SGR moves a cursor the tab doesn't have.
function escapeAt(s: string, i: number): { end: number; sgr?: string } {
  if (s[i + 1] === '[') {
    let j = i + 2
    while (j < s.length && s[j]! >= '0' && s[j]! <= '?') j++
    const params = s.slice(i + 2, j)
    while (j < s.length && s[j]! >= ' ' && s[j]! <= '/') j++
    return s[j] === 'm' ? { end: j, sgr: params } : { end: j }
  }
  if (s[i + 1] === ']') {
    const ends = [s.indexOf('\u0007', i + 2), s.indexOf('\u001b\\', i + 2) + 1].filter((end) => end > 0)
    return { end: ends.length ? Math.min(...ends) : s.length }
  }
  return { end: i + 1 }
}

// The xterm 256-color palette above the 16 ANSI colors: a 6x6x6 cube, then 24 grays.
export function xterm(index: number): `#${string}` {
  const hex = (...channels: number[]) =>
    `#${channels.map((c) => c.toString(16).padStart(2, '0')).join('')}` as `#${string}`
  if (index >= 232) return hex(...Array(3).fill(8 + (index - 232) * 10))
  const level = (c: number) => (c ? 55 + c * 40 : 0)
  const n = index - 16
  return hex(level(Math.floor(n / 36)), level(Math.floor(n / 6) % 6), level(n % 6))
}

function sgr(current: Style, params: string): Style {
  const style = { ...current }
  const codes = params.split(/[;:]/).map((p) => Number(p) || 0)
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!
    if (code === 0) for (const key of Object.keys(style)) delete style[key as keyof Style]
    else if (code === 1) style.bold = true
    else if (code === 2) style.dim = true
    else if (code === 22) {
      delete style.bold
      delete style.dim
    } else if (code === 3) style.italic = true
    else if (code === 23) delete style.italic
    else if (code === 9) style.strike = true
    else if (code === 29) delete style.strike
    else if (code >= 30 && code <= 37) style.color = code - 30
    else if (code >= 90 && code <= 97) style.color = code - 90 + 8
    else if (code === 39) delete style.color
    else if (code === 38 || code === 48) {
      // Backgrounds are read past, not drawn: the tab keeps its own surfaces.
      const color =
        codes[i + 1] === 5
          ? indexed(codes[i + 2] ?? 0)
          : codes[i + 1] === 2
            ? rgb(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0)
            : undefined
      i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0
      if (code === 38 && color !== undefined) style.color = color
    }
  }
  return style
}

function indexed(index: number): AnsiColor {
  return index < 16 ? index : xterm(Math.min(255, index))
}

function rgb(...channels: number[]): `#${string}` {
  return `#${channels.map((c) => Math.min(255, c).toString(16).padStart(2, '0')).join('')}`
}

function sameStyle(a: Style, b: Style): boolean {
  return (
    a.color === b.color &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.dim) === Boolean(b.dim) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.strike) === Boolean(b.strike)
  )
}
