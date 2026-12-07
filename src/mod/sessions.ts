// Session navigation for the tab: the rows of its /tree, /fork and /resume pickers, and which stored entry each
// transcript message is, for editing, retrying, forking and labelling it.
import { textOf } from './rpc'
import type { SavedSession, SessionEntry, StoredMessage, TreeNode } from './rpc'

export interface PickerRow {
  id: string
  text: string
  detail?: string
  // Indent: one step per branch point above the row, as the TUI's /tree draws it.
  depth: number
  // On the path to the session's current position, and the position itself.
  active?: boolean
  current?: boolean
  label?: string
}

export interface EntryMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

// The tree as the TUI's /tree shows it by default without tool rows: prompts, replies with text, and summaries.
// Bookkeeping entries (custom, model changes, labels, tool results) are skipped and their children take their place,
// so a straight run of turns stays at one depth and only real branch points indent.
export function treeRows(tree: TreeNode[], leafId: string | null): PickerRow[] {
  const parents = new Map<string, string | null>()
  const index = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      parents.set(node.entry.id, node.entry.parentId)
      index(node.children)
    }
  }
  index(tree)
  const path = new Set<string>()
  for (let id = leafId; id; id = parents.get(id) ?? null) path.add(id)

  const shown = (nodes: TreeNode[]): TreeNode[] =>
    nodes.flatMap((node) => (rowText(node.entry) === null ? shown(node.children) : [node]))
  const rows: PickerRow[] = []
  const add = (nodes: TreeNode[], depth: number) => {
    // The branch holding the current position comes first, as it is the one being read.
    const ordered = [...nodes].sort((a, b) => Number(path.has(b.entry.id)) - Number(path.has(a.entry.id)))
    for (const node of ordered) {
      const children = shown(node.children)
      rows.push({
        id: node.entry.id,
        text: rowText(node.entry)!,
        depth,
        active: path.has(node.entry.id),
        current: path.has(node.entry.id) && !children.some((c) => path.has(c.entry.id)),
        label: node.label,
      })
      add(children, children.length > 1 ? depth + 1 : depth)
    }
  }
  const roots = shown(tree)
  add(roots, roots.length > 1 ? 1 : 0)
  return rows
}

export function activeMessages(tree: TreeNode[], leafId: string | null): EntryMessage[] {
  const entries = new Map<string, SessionEntry>()
  const index = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      entries.set(node.entry.id, node.entry)
      index(node.children)
    }
  }
  index(tree)
  const messages: EntryMessage[] = []
  for (let entry = leafId ? entries.get(leafId) : undefined; entry; ) {
    const m = entry.message
    if (entry.type === 'message' && (m?.role === 'user' || m?.role === 'assistant'))
      messages.unshift({ id: entry.id, role: m.role, text: messageText(m) })
    entry = entry.parentId ? entries.get(entry.parentId) : undefined
  }
  return messages
}

export function treeLabels(tree: TreeNode[]): Map<string, string> {
  const labels = new Map<string, string>()
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.label) labels.set(node.entry.id, node.label)
      walk(node.children)
    }
  }
  walk(tree)
  return labels
}

// Matches the transcript's messages to stored entries from the newest back, as get_messages leaves out what a
// compaction folded away. Stops at the first message that differs, so a tree older or newer than the transcript
// names nothing wrongly. Returns an entry id per message, undefined where unknown.
export function alignEntries(
  messages: { role: 'user' | 'assistant'; text: string }[],
  entries: EntryMessage[],
): (string | undefined)[] {
  const ids: (string | undefined)[] = messages.map(() => undefined)
  for (let i = messages.length - 1, j = entries.length - 1; i >= 0 && j >= 0; i--, j--) {
    const message = messages[i]!
    const entry = entries[j]!
    if (message.role !== entry.role || message.text !== entry.text) break
    ids[i] = entry.id
  }
  return ids
}

export function sessionRows(sessions: SavedSession[], now = Date.now()): PickerRow[] {
  return sessions.map((s) => ({
    id: s.path,
    text: oneLine(s.name || s.firstMessage || '(empty session)'),
    detail: `${ago(now - Date.parse(s.modified))} · ${s.messageCount} messages`,
    depth: 0,
  }))
}

export function forkRows(messages: { entryId: string; text: string }[]): PickerRow[] {
  return messages.map((m) => ({ id: m.entryId, text: oneLine(m.text), depth: 0 }))
}

export function filterRows(rows: PickerRow[], query: string): PickerRow[] {
  const q = query.trim().toLowerCase()
  if (!q) return rows
  return rows.filter((r) => `${r.text} ${r.label ?? ''}`.toLowerCase().includes(q))
}

// A message's text as edit_user_message and edit_assistant_message read it: text blocks only.
export function messageText(message: StoredMessage): string {
  if (message.role === 'user') return textOf(message.content).trim()
  if (message.role !== 'assistant') return ''
  return message.content
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n')
    .trim()
}

function rowText(entry: SessionEntry): string | null {
  if (entry.type === 'compaction') return '[compaction]'
  if (entry.type === 'branch_summary') return `[summary] ${oneLine(entry.summary ?? '')}`
  const m = entry.message
  if (entry.type !== 'message' || (m?.role !== 'user' && m?.role !== 'assistant')) return null
  const text = oneLine(messageText(m))
  if (!text) return null
  return m.role === 'user' ? `user: ${text}` : `assistant: ${text}`
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
