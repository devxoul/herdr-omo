// The session's detached eval cells (`eval_cells.list`), with the output of one (`eval_cells.peek`) and a way to stop
// a live one (`eval_cells.stop`). The tab polls while the panel is open; the bridge keeps that traffic out of its
// replay history.
import { h_flex, v_flex } from 'gpui-base'
import { div } from 'gpui-kit'
import type { ClickEvent, Context, NativeElement } from 'gpui-kit'

import type { EvalCell } from './rpc'

type Colors = Record<string, `#${string}`>
type Button = (id: string, label: string, onClick: (e: ClickEvent, cx: Context) => void) => NativeElement

const LIVE = new Set<EvalCell['state']>(['queued', 'running', 'detached'])

export function isLive(cell: EvalCell): boolean {
  return LIVE.has(cell.state)
}

export function evalCellsPanel(
  t: Colors,
  size: (px: number) => number,
  view: {
    cells: EvalCell[]
    peeked: EvalCell | null
    error: string | null
    button: Button
    peek: (cell: EvalCell, cx: Context) => void
    stop: (cell: EvalCell, cx: Context) => void
    close: (cx: Context) => void
  },
) {
  const { cells, peeked, button } = view
  const now = Date.now()
  return v_flex()
    .id('omo-eval-cells')
    .max_h(360)
    .rounded(12)
    .bg(t.surface!)
    .border(1)
    .border_color(t.border!)
    .overflow_hidden()
    .child(
      h_flex()
        .px(14)
        .pt(10)
        .pb(6)
        .items_center()
        .child(div().flex_1().text_size(size(11)).font_semibold().text_color(t.dim!).child('EVAL CELLS'))
        .child(button('omo-eval-close', 'Close', (_e, cx) => view.close(cx))),
    )
    .child(
      v_flex()
        .id('omo-eval-cells-list')
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .px(8)
        .pb(8)
        .gap(2)
        .when(Boolean(view.error) || !cells.length, (el) =>
          el.child(
            div()
              .px(6)
              .py(6)
              .text_size(size(12))
              .text_color(view.error ? t.error! : t.dim!)
              .child(view.error ?? 'No eval cells.'),
          ),
        )
        .children(
          cells.map((cell) => {
            const open = peeked?.cellId === cell.cellId
            const live = isLive(cell)
            const color = live ? t.working! : cell.state === 'completed' ? t.success! : t.error!
            return v_flex()
              .child(
                h_flex()
                  .id(`omo-eval-${cell.cellId}`)
                  .h(30)
                  .px(6)
                  .gap(8)
                  .items_center()
                  .rounded(6)
                  .min_w_0()
                  .text_size(size(12))
                  .cursor_pointer()
                  .when(open, (el) => el.bg(t.selected!))
                  .hover((s) => s.bg(t.hover!))
                  .on_click((_e, cx) => view.peek(cell, cx))
                  .child(div().flex_none().w(7).h(7).rounded_full().bg(color))
                  .child(div().flex_none().text_color(t.muted!).child(cell.language))
                  .child(
                    div()
                      .flex_1()
                      .min_w_0()
                      .truncate()
                      .child(cell.summary ?? cell.cellId),
                  )
                  .child(
                    div()
                      .flex_none()
                      .text_color(t.dim!)
                      .child(`${cell.state} · ${elapsed(now - cell.startedAtMs)}`),
                  )
                  .when(live, (el) =>
                    el.child(button(`omo-eval-stop-${cell.cellId}`, 'Stop', (_e, cx) => view.stop(cell, cx))),
                  ),
              )
              .when(open, (el) =>
                el.child(
                  div()
                    .id(`omo-eval-tail-${cell.cellId}`)
                    .mx(6)
                    .mb(4)
                    .px(10)
                    .py(8)
                    .max_h(200)
                    .overflow_y_scroll()
                    .rounded(6)
                    .bg(t.canvas!)
                    .text_size(size(12))
                    .line_height(1.45)
                    .text_color(t.tool_output!)
                    .whitespace_normal()
                    .child(peeked?.outputTail?.trimEnd() || '(no output yet)'),
                ),
              )
          }),
        ),
    )
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)}m ${s % 60}s`
      : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
