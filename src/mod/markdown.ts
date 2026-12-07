// Herdr's TextView can't color text, so the tab draws the markdown structure omo's theme colors (headings, quote bars,
// list bullets, rules) itself. Everything else stays Markdown for TextView, which keeps it selectable: paragraphs,
// tables, code blocks, and the text of list items and quotes.
export type MarkdownBlock =
  | { type: 'markdown'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; items: { marker: string; depth: number; text: string }[] }
  | { type: 'rule' }

const FENCE = /^\s*(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/

export function markdownBlocks(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const last = () => blocks.at(-1)
  let fence: string | null = null
  for (const line of source.split(/\r?\n/)) {
    const prev = last()
    const fenceMark = FENCE.exec(line)?.[1]
    if (fence !== null || fenceMark) {
      if (fence === null) fence = fenceMark!
      else if (fenceMark?.startsWith(fence)) fence = null
      appendMarkdown(blocks, line)
      continue
    }
    const heading = HEADING.exec(line)
    const quote = QUOTE.exec(line)
    const item = ITEM.exec(line)
    if (heading) blocks.push({ type: 'heading', level: heading[1]!.length, text: inline(heading[2]!) })
    else if (RULE.test(line)) blocks.push({ type: 'rule' })
    else if (quote) {
      if (prev?.type === 'quote') prev.text += `\n${quote[1]}`
      else blocks.push({ type: 'quote', text: quote[1]! })
    } else if (item) {
      const entry = {
        marker: /\d/.test(item[2]!) ? item[2]! : '•',
        depth: Math.floor(item[1]!.length / 2),
        text: item[3]!,
      }
      if (prev?.type === 'list') prev.items.push(entry)
      else blocks.push({ type: 'list', items: [entry] })
    } else if (prev?.type === 'list' && /^\s+\S/.test(line)) prev.items.at(-1)!.text += `\n${line.trim()}`
    else appendMarkdown(blocks, line)
  }
  return blocks.filter((b) => b.type !== 'markdown' || b.text.trim())
}

function appendMarkdown(blocks: MarkdownBlock[], line: string) {
  const prev = blocks.at(-1)
  if (prev?.type === 'markdown') prev.text += `\n${line}`
  else blocks.push({ type: 'markdown', text: line })
}

// A heading is drawn as plain text, so its inline markup goes.
function inline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
}
