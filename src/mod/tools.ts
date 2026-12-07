// What a tool call's expanded row shows, by tool, the way omo's TUI renders them: an edit or write as its diff, a todo
// as its task list with finished tasks struck through, anything else as its output text.
import { h_flex, v_flex } from 'gpui-base'
import { div } from 'gpui-kit'

import type { Content } from './rpc'

export type DiffLine = { sign: '+' | '-' | ' '; text: string }
export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'abandoned'
export type ToolBody =
  | { kind: 'diff'; lines: DiffLine[] }
  | { kind: 'todo'; phases: { name: string; tasks: { content: string; status: TodoStatus }[] }[] }
  | { kind: 'text'; text: string }
export type ResultImage = { data: string; mimeType: string }

type Colors = Record<string, `#${string}`>

// Long diffs are cut: each line is an element, and mods render interpreted.
const MAX_LINES = 400

export function toolBody(
  name: string,
  args: Record<string, unknown>,
  result: string | undefined,
  details: unknown,
): ToolBody | null {
  const d = (details ?? {}) as { diff?: unknown; patch?: unknown; phases?: unknown }
  // edit's `diff` is made for display: a sign, the line number, the line (" 1 line one", "-2 line two").
  if (name === 'edit' && typeof d.diff === 'string') return { kind: 'diff', lines: d.diff.split('\n').map(diffLine) }
  if (name === 'write' && typeof d.patch === 'string') return { kind: 'diff', lines: patchLines(d.patch) }
  // A write still running has no patch yet; all it will write is new.
  if (name === 'write' && !result && typeof args.content === 'string')
    return { kind: 'diff', lines: args.content.split('\n').map((text) => ({ sign: '+', text })) }
  if (name === 'todo' && Array.isArray(d.phases)) return { kind: 'todo', phases: d.phases as never }
  return result ? { kind: 'text', text: result } : null
}

export function imagesOf(content: Content): ResultImage[] {
  if (!Array.isArray(content)) return []
  return content.flatMap((c) =>
    c.type === 'image' && c.data && c.mimeType ? [{ data: c.data, mimeType: c.mimeType }] : [],
  )
}

export function diffView(t: Colors, size: (px: number) => number, lines: DiffLine[]) {
  const shown = lines.slice(0, MAX_LINES)
  return v_flex()
    .py(6)
    .text_size(size(12))
    .line_height(1.45)
    .children(
      shown.map((line) => {
        const color = line.sign === '+' ? t.diff_added! : line.sign === '-' ? t.diff_removed! : t.diff_context!
        return h_flex()
          .px(12)
          .gap(8)
          .whitespace_nowrap()
          .overflow_hidden()
          .when(line.sign !== ' ', (el) => el.bg(`${color.slice(0, 7)}1a` as `#${string}`))
          .text_color(color)
          .child(
            div()
              .flex_none()
              .w(10)
              .child(line.sign === ' ' ? '' : line.sign),
          )
          .child(div().child(line.text.replace(/\t/g, '    ') || '\u00a0'))
      }),
    )
    .when(lines.length > MAX_LINES, (el) =>
      el.child(
        div()
          .px(12)
          .text_color(t.dim!)
          .child(`… ${lines.length - MAX_LINES} more lines`),
      ),
    )
}

const TODO_MARKS: Record<TodoStatus, string> = { completed: '✓', in_progress: '▸', abandoned: '✕', pending: '○' }

export function todoView(
  t: Colors,
  size: (px: number) => number,
  phases: Extract<ToolBody, { kind: 'todo' }>['phases'],
) {
  return v_flex()
    .px(12)
    .py(8)
    .gap(6)
    .text_size(size(12))
    .children(
      phases.map((phase) =>
        v_flex()
          .gap(2)
          .when(phases.length > 1, (el) => el.child(div().text_color(t.dim!).font_medium().child(phase.name)))
          .children(
            phase.tasks.map((task) =>
              h_flex()
                .gap(8)
                .items_start()
                .text_color(
                  task.status === 'in_progress' ? t.accent_text! : task.status === 'pending' ? t.foreground! : t.dim!,
                )
                .when(task.status === 'in_progress', (el) => el.font_weight(700))
                .child(
                  div()
                    .flex_none()
                    .w(12)
                    .child(TODO_MARKS[task.status] ?? '○'),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w_0()
                    .whitespace_normal()
                    .when(task.status === 'completed', (el) => el.line_through())
                    .child(task.content),
                ),
            ),
          ),
      ),
    )
}

function diffLine(line: string): DiffLine {
  const sign = line[0] === '+' || line[0] === '-' ? line[0] : ' '
  return { sign, text: line.slice(1) }
}

// A unified patch's changed and context lines, without its file and hunk headers.
function patchLines(patch: string): DiffLine[] {
  return patch
    .replace(/\n$/, '')
    .split('\n')
    .filter((line) => !/^(--- |\+\+\+ |@@|\\)/.test(line))
    .map(diffLine)
}
