// What extensions show around the composer, as omo's TUI does (InteractiveMode setWidget, FooterComponent): widgets
// above or below it, background job lines, and the status line of every extension's status under the footer.
import { h_flex, v_flex } from 'gpui-base'
import { div } from 'gpui-kit'
import type { ClickEvent, Context, NativeElement } from 'gpui-kit'

import { ansiRuns } from './ansi'
import { jobLine } from './jobs'
import type { Job, JobView, Segment } from './jobs'
import type { WidgetAction } from './rpc'

type Theme = Record<string, `#${string}`>
type Size = (px: number) => number

export type Widget = { lines: string[]; below: boolean; actions: WidgetAction[] }

// The TUI cuts a widget at this many lines.
const MAX_WIDGET_LINES = 10

export function widgetBlock(
  t: Theme,
  key: string,
  widget: Widget,
  size: Size,
  onAction: (command: string, cx: Context) => void,
): NativeElement {
  const lines = widget.lines.slice(0, MAX_WIDGET_LINES)
  return v_flex()
    .id(`omo-widget-${key}`)
    .px(4)
    .text_size(size(12))
    .children(
      lines.map((line, n) =>
        terminalLine(t, line, t.foreground).when(n === lines.length - 1 && widget.actions.length > 0, (el) =>
          el.child(
            h_flex()
              .flex_none()
              .gap(6)
              .pl(10)
              .children(
                widget.actions.map((action, a) =>
                  h_flex()
                    .id(`omo-widget-${key}-action-${a}`)
                    .h(20)
                    .px(8)
                    .items_center()
                    .rounded(6)
                    .border(1)
                    .border_color(t.border)
                    .bg(t.raised)
                    .text_size(size(11))
                    .font_medium()
                    .cursor_pointer()
                    .hover((s) => s.opacity(0.85))
                    .on_click((_e: ClickEvent, cx: Context) => onAction(action.command, cx))
                    .child(action.label),
                ),
              ),
          ),
        ),
      ),
    )
    .when(widget.lines.length > MAX_WIDGET_LINES, (el) =>
      el.child(div().text_color(t.muted).child('... (widget truncated)')),
    )
}

export function jobArea(t: Theme, shown: { jobs: Job[]; more: number }, size: Size): NativeElement {
  const color = (segment: Segment) =>
    segment.token === 'accent'
      ? t.accent_text
      : segment.token === 'success'
        ? t.success
        : segment.token === 'error'
          ? t.error
          : segment.token === 'muted'
            ? t.muted
            : t.foreground
  const segments = (list: Segment[]) =>
    h_flex()
      .flex_none()
      .children(list.map((s) => div().text_color(color(s)).child(s.text)))
  return v_flex()
    .id('omo-jobs')
    .px(4)
    .text_size(size(12))
    .whitespace_nowrap()
    .children(
      shown.jobs.map((job) => {
        const line = jobLine(job as Job & { view: JobView })
        return h_flex()
          .gap(16)
          .min_w_0()
          .overflow_hidden()
          .child(div().flex_none().text_color(color(line.id)).child(line.id.text))
          .child(
            h_flex()
              .min_w_0()
              .flex_shrink_1()
              .child(div().min_w_0().truncate().child(line.title))
              .when(line.label, (el) => el.child(div().flex_none().text_color(t.muted).child(` · ${line.label}`))),
          )
          .when(line.chart.length > 0, (el) => el.child(segments(line.chart)))
          .when(line.metrics.length > 0, (el) => el.child(segments(line.metrics)))
      }),
    )
    .when(shown.more > 0, (el) => el.child(div().text_color(t.muted).child(`+${shown.more} more`)))
}

// Every status on one line, ordered by key as the TUI's footer does; a key can start with spaces to come first.
export function statusLine(t: Theme, statuses: Map<string, string>, size: Size): NativeElement {
  const text = [...statuses.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, status]) =>
      status
        .replace(/[\r\n\t]/g, ' ')
        .replace(/ +/g, ' ')
        .trim(),
    )
    .join(' ')
  return terminalLine(t, text, t.muted).id('omo-statuses').px(4).text_size(size(11.5))
}

// One line of terminal text in its colors, cut at the edge as a terminal would.
function terminalLine(t: Theme, text: string, fallback: `#${string}`) {
  return h_flex()
    .min_w_0()
    .overflow_hidden()
    .whitespace_nowrap()
    .children(
      ansiRuns(text).map((run) =>
        div()
          .flex_none()
          .text_color(
            run.color === undefined
              ? fallback
              : typeof run.color === 'number'
                ? (t[`ansi${run.color}`] ?? fallback)
                : run.color,
          )
          .child(run.text)
          .when(Boolean(run.bold), (el) => el.font_weight(700))
          .when(Boolean(run.dim), (el) => el.opacity(0.6))
          .when(Boolean(run.italic), (el) => el.italic())
          .when(Boolean(run.strike), (el) => el.line_through()),
      ),
    )
}
