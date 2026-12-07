// The messages omo holds until its running turn can take them, shown above the composer as omo's TUI shows them
// (`Steering: …` / `Follow-up: …`), each one editable or removable, and the delivery modes for both kinds.
import { h_flex, v_flex } from 'gpui-base'
import { div } from 'gpui-kit'
import type { Context, NativeElement } from 'gpui-kit'

import type { QueuedInput, QueueMode } from './rpc'

type Colors = Record<string, `#${string}`>

export interface QueueActions {
  queued: QueuedInput[]
  editing: string | null
  steeringMode: QueueMode
  followUpMode: QueueMode
  edit(input: QueuedInput, cx: Context): void
  cancelEdit(cx: Context): void
  remove(input: QueuedInput, cx: Context): void
  restore(cx: Context): void
  toggleMode(kind: 'steer' | 'followUp', cx: Context): void
}

const LABEL = { steer: 'Steering', followUp: 'Follow-up' } as const
const MODE = { all: 'all at once', 'one-at-a-time': 'one at a time' } as const

export function queuePanel(t: Colors, q: QueueActions, sized: (px: number) => number): NativeElement {
  const link = (id: string, label: string, onClick: (cx: Context) => void) =>
    div()
      .id(id)
      .flex_none()
      .px(4)
      .rounded(4)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => onClick(cx))
      .child(label)
  return v_flex()
    .id('omo-queue')
    .px(4)
    .gap(2)
    .text_size(sized(12))
    .text_color(t.dim)
    .children(
      q.queued.map((input) => {
        const editing = input.queuedId === q.editing
        return h_flex()
          .id(`omo-queued-${input.queuedId}`)
          .gap(8)
          .items_center()
          .min_w_0()
          .child(div().flex_none().child(`${LABEL[input.mode]}:`))
          .child(
            div()
              .flex_1()
              .min_w_0()
              .truncate()
              .when(editing, (el) => el.text_color(t.accent_text))
              .child(input.text.replace(/\s+/g, ' ')),
          )
          .child(
            editing
              ? link(`omo-queued-${input.queuedId}-cancel`, 'Cancel edit', (cx) => q.cancelEdit(cx))
              : link(`omo-queued-${input.queuedId}-edit`, 'Edit', (cx) => q.edit(input, cx)),
          )
          .child(link(`omo-queued-${input.queuedId}-remove`, '✕', (cx) => q.remove(input, cx)))
      }),
    )
    .child(
      h_flex()
        .gap(4)
        .items_center()
        .text_size(sized(11))
        .child(link('omo-queue-restore', '↳ ⌥↑ back to the editor', (cx) => q.restore(cx)))
        .child(div().flex_1())
        .child(link('omo-steering-mode', `Steering ${MODE[q.steeringMode]}`, (cx) => q.toggleMode('steer', cx)))
        .child(link('omo-follow-up-mode', `Follow-up ${MODE[q.followUpMode]}`, (cx) => q.toggleMode('followUp', cx))),
    )
}
