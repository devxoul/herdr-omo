// Herdr's TextView can't color text, so the tab lays markdown out itself in omo's theme colors: these blocks, with their
// inline markup drawn by inline.ts. Only tables stay Markdown for TextView.
export type MarkdownBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; items: { marker: string; depth: number; text: string }[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; text: string }
  | { type: 'rule' }

const FENCE = /^\s*(`{3,}|~{3,})\s*(\S*)/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TABLE = /^\s*\|/

export function markdownBlocks(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  let fence: string | null = null
  // A blank line ends a paragraph; a list or quote goes on past one only with more of itself.
  let blank = false
  for (const line of source.split(/\r?\n/)) {
    const prev = blocks.at(-1)
    const fenceMark = FENCE.exec(line)
    if (fence !== null) {
      if (fenceMark?.[1]!.startsWith(fence) && !fenceMark[2]) fence = null
      else if (prev?.type === 'code') prev.text += `${line}\n`
      continue
    }
    if (fenceMark) {
      fence = fenceMark[1]!
      blocks.push({ type: 'code', lang: fenceMark[2]!, text: '' })
      blank = false
      continue
    }
    if (!line.trim()) {
      blank = true
      continue
    }
    const heading = HEADING.exec(line)
    const quote = QUOTE.exec(line)
    const item = ITEM.exec(line)
    if (heading) blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]! })
    else if (RULE.test(line)) blocks.push({ type: 'rule' })
    else if (quote) {
      if (prev?.type === 'quote' && !blank) prev.text += `\n${quote[1]}`
      else blocks.push({ type: 'quote', text: quote[1]! })
    } else if (item) {
      const entry = {
        marker: /\d/.test(item[2]!) ? item[2]! : '•',
        depth: Math.floor(item[1]!.length / 2),
        text: item[3]!,
      }
      if (prev?.type === 'list') prev.items.push(entry)
      else blocks.push({ type: 'list', items: [entry] })
    } else if (prev?.type === 'list' && (/^\s+\S/.test(line) || !blank)) prev.items.at(-1)!.text += `\n${line.trim()}`
    else if (TABLE.test(line)) {
      if (prev?.type === 'table' && !blank) prev.text += `\n${line}`
      else blocks.push({ type: 'table', text: line })
    } else if (prev?.type === 'paragraph' && !blank) prev.text += `\n${line}`
    else blocks.push({ type: 'paragraph', text: line })
    blank = false
  }
  for (const block of blocks) if (block.type === 'code') block.text = block.text.replace(/\n$/, '')
  return blocks
}
