// An omo session as a GUI tab. Open with
//   tab.new {mod: "omo", props: {key: "<session id>", cwd: "<folder>"}}
// bridge.ts runs `omo --mode rpc` under herdr-core and relays its JSONL over 127.0.0.1; this view speaks
// omo's RPC protocol directly over that socket and replays the bridge's history on (re)connect.
import { Buffer } from 'buffer'
import net from 'net'
import type { Socket } from 'net'

import { h_flex, ScrollHandle, Textarea, TextareaState, TextView, v_flex } from 'gpui-base'
import type { TextViewElement, TextViewSelection } from 'gpui-base'
import { div, image, View } from 'gpui-kit'
import type { AsyncContext, ClickEvent, Context, Element, Entity, KeyEvent, NativeElement } from 'gpui-kit'
import {
  appHome,
  checking,
  commands,
  exec,
  home,
  keys,
  nextCommand,
  panes,
  props,
  run,
  setShared,
  settings,
  shared,
  spaces,
  theme,
  writeTextFile,
} from 'herdr'

import {
  atCompletion,
  atToken,
  fileMatches,
  listFiles,
  PromptHistory,
  readClipboard,
  readImage,
  searchHistory,
  shellRun,
} from './composer'
import type { Attachment } from './composer'
import { evalCellsPanel, isLive } from './eval-cells'
import { jobArea, statusLine, widgetBlock } from './extension-ui'
import type { Widget } from './extension-ui'
import { glyphOf, inlineRuns, wrapRuns } from './inline'
import type { Measure, Run } from './inline'
import { JobWidgets } from './jobs'
import type { JobState } from './jobs'
import { markdownBlocks } from './markdown'
import type { MarkdownBlock } from './markdown'
import { findModel, matchLevels, matchModels, pickerOf } from './models'
import { askLabel, countdown, draftAnswers, draftFrom, permissionParts, resolvedNotice } from './questions'
import type { Draft } from './questions'
import { queuePanel } from './queue'
import { SESSIONS_COMMAND, SESSIONS_STATUS, textOf, THEME_STATUS } from './rpc'
import type {
  AnswerResponse,
  Ask,
  BashResult,
  Command,
  CompactionReason,
  Content,
  EvalCell,
  Event,
  Image,
  Model,
  OmoTheme,
  QuestionAsk,
  QuestionSpec,
  QueuedInput,
  QueueMode,
  SavedSession,
  SessionStats,
  SlashCommand,
  StoredMessage,
  ThinkingLevel,
  TreeNode,
} from './rpc'
import { columnAt, lineRange, ordered, selectedText, sliceRuns, wordAt } from './selection'
import type { Line, Pos } from './selection'
import { activeMessages, alignEntries, filterRows, forkRows, sessionRows, treeLabels, treeRows } from './sessions'
import type { PickerRow } from './sessions'
import { SettingsPanel } from './settings'
import { compactionLabel, contextText, fallbackExhausted, formatTokens, retryLabel, usageText } from './status'
import type { Retry } from './status'
import { diffView, imagesOf, todoView, toolBody } from './tools'
import type { ResultImage, ToolBody } from './tools'

const RECOMMENDED = /\s*\(recommended\)\s*/i
// Shared state: session key -> its GUI pane, and pane -> the folder its session works in (read by neo-new-menu).
const PANES = 'omo.panes'
const FOLDERS = 'omo.cwd'
// Tab -> the name this mod gave it, so a reloaded copy still tells its own name from one someone else gave.
const TAB_NAMES = 'omo.tab-names'
// omo's name in its TUI's terminal title.
const APP_TITLE = 'OmO'
// The textarea's own chords (gpui-base's Input keymap, those with a modifier). Its bindings sit deeper than Herdr's
// keys.json, so while it has the keyboard it takes any of these Herdr also binds (cmd-] indents instead of agent.next,
// cmd-shift-up selects instead of space.prev). The composer binds Herdr's ones back, deeper still.
const TEXTAREA_KEYS = (
  'shift-backspace ctrl-backspace alt-backspace cmd-backspace shift-delete alt-delete cmd-delete shift-enter ' +
  'cmd-enter ctrl-enter shift-tab cmd-] cmd-[ shift-left shift-right shift-up shift-down alt-left alt-right ' +
  'cmd-left cmd-right cmd-up cmd-down shift-home shift-end alt-shift-left alt-shift-right cmd-shift-left ' +
  'cmd-shift-right cmd-shift-up cmd-shift-down cmd-alt-up cmd-alt-down ctrl-a ctrl-e ctrl-shift-a ctrl-shift-e ' +
  'ctrl-cmd-space cmd-a cmd-c cmd-x cmd-v cmd-z cmd-shift-z cmd-. cmd-f cmd-shift-f'
).split(' ')
const COPY = 'cmd-c'
// omo's TUI chords for the model and thinking level (app.model.select, app.model.cycleForward and cycleBackward,
// app.thinking.cycle), bound in the composer unless keys.json gives them to Herdr.
const MODEL_KEYS: Record<string, string> = {
  'ctrl-l': 'select-model',
  'ctrl-p': 'next-model',
  'ctrl-shift-p': 'previous-model',
  'shift-tab': 'cycle-thinking',
}
// The provider whose models fast mode (the priority service tier) applies to; omo refuses it for any other.
const FAST_PROVIDER = 'chatgpt-subscription'
// omo's TUI chords for its message queue (app.message.followUp, app.message.dequeue). The textarea binds neither.
const QUEUE_KEYS = [
  { keystroke: 'alt-enter', action: 'omo_follow_up', context: 'OmoComposer > Input' },
  { keystroke: 'alt-up', action: 'omo_dequeue', context: 'OmoComposer > Input' },
]
// The textarea binds the bare arrows itself, so on_key_down never hears them; bound deeper, they reach the cards,
// pickers and menus first (arrowKey) and go on to the textarea when none of them wants the key.
const ARROWS = ['up', 'down', 'left', 'right'] as const
const ARROW_KEYS = ARROWS.map((key) => ({ keystroke: key, action: `omo_${key}`, context: 'OmoComposer > Input' }))
// The TUI's transcript chords (docs/keybindings.md): app.tools.expand, app.thinking.toggle, app.message.copy,
// tui.altScreen.search, tui.altScreen.previousPrompt and nextPrompt. Herdr binds none of them.
const TRANSCRIPT_KEYS = {
  'ctrl-o': 'tools',
  'ctrl-t': 'thinking',
  'ctrl-x': 'copy',
  'ctrl-shift-f': 'search',
  'ctrl-shift-up': 'previous-prompt',
  'ctrl-shift-down': 'next-prompt',
} as const
// Tool-result images, decoded to files for image(), which draws only from a path relative to Herdr's home.
const MEDIA_DIR = 'omo-media'

// theme() resolves every name to a hex color but is typed as plain strings.
export type Theme = Record<string, `#${string}`>

let font = { family: 'Geist', mono: 'JetBrains Mono', size: 14 }
// The rendering view's selection handler, set per render like `font`, for the TextViews that render builds.
let onSelect = (_view: string, _selection: TextViewSelection | null, _cx: Context) => {}
// The rendering view's theme, for the retained prose views (ProseBlock), which render on their own.
let currentTheme: Theme = {}
// The rendering view's prose layout, set per render like `font`: each prose block's size by id, the font's character
// widths once measured, and the lines laid out per block. A block is numbered by its transcript row and its place in
// it (row * 1000 + n), so rows left out of a render (OmoTab.rows) don't renumber the others' selection positions.
let measured: {
  view: OmoTab | null
  sizes: Map<string, { width: number; height: number }>
  glyphs: Glyphs | null
  blocks: Map<number, Line[]>
  row: number
  local: number
} = { view: null, sizes: new Map(), glyphs: null, blocks: new Map(), row: 0, local: 0 }

type Block = { type: 'text' | 'thinking'; text: string }
type Tool = {
  kind: 'tool'
  id: string
  name: string
  args: Record<string, unknown>
  done: boolean
  error?: boolean
  result?: string
  details?: unknown
  images?: ResultImage[]
}
// A `!cmd` run: its output streams in until omo answers the command.
type Bash = {
  kind: 'bash'
  id: string
  command: string
  excluded: boolean
  output: string
  done: boolean
  result?: BashResult
  error?: string
}
// entryId: the message's entry in the session file (sessions.ts), once known; what editing, retrying, forking and
// labelling it name.
type Item =
  | { kind: 'user'; text: string; images?: number; entryId?: string }
  | { kind: 'error' | 'warning' | 'notice'; text: string }
  | { kind: 'assistant'; blocks: (Block | undefined)[]; entryId?: string }
  // A compaction's or branch's summary, or an extension's message, labeled and folded like thinking.
  | { kind: 'summary'; label: string; text: string }
  | { kind: 'skill'; names: string[] }
  | Tool
  | Bash
type Message = Extract<Item, { kind: 'user' | 'assistant' }>
type Done = Extract<Event, { type: 'response' }>
// A line of the menu over the composer: a command to complete, a model or thinking level to pick, an earlier prompt
// or a file path to fill in.
type MenuRow = { label: string; detail?: string; current?: boolean; pick: (cx: Context) => void }

export default class OmoTab extends View {
  key!: string
  cwd!: string
  items: Item[] = []
  tools = new Map<string, Tool>()
  assistant: Extract<Item, { kind: 'assistant' }> | null = null
  // Pending dialogs and questions, oldest first. The card shows one at a time: shownAsk, else the oldest.
  asks: Ask[] = []
  shownAsk: string | null = null
  // Every question asked, so a question_resolved still names its headers once the card is gone.
  questions = new Map<string, QuestionAsk>()
  // Answer-later questions stay folded above the composer until opened, like the TUI's async widget.
  opened = new Set<string>()
  drafts = new Map<string, Draft>()
  // The card or button the arrow keys reached on the shown request (askChoices); another request starts at its first.
  askHighlight: { id: string; at: number } | null = null
  // Drafts edited since they last went to omo: request id -> when (flushProgress).
  draftEdits = new Map<string, number>()
  // The cards' text boxes by `<request id>/<question id>`, `<request id>/comment` or `<request id>/editor`.
  fields = new Map<string, TextareaState>()
  countdownShown = ''
  busy = false
  model: string | null = null
  provider: string | null = null
  reasoning = false
  thinkingLevel: ThinkingLevel | null = null
  fastMode = false
  models: Model[] = []
  thinkingLevels: ThinkingLevel[] = []
  // The picker the composer shows (models.ts), so each opening asks omo for its list afresh.
  picker: 'model' | 'thinking' | null = null
  // What the composer held when a picker took it over, put back once the picker is done.
  draft: string | null = null
  connection: 'connecting' | 'connected' | 'reconnecting' | 'failed' = 'connecting'
  failure: string | null = null
  // Rows the reader folded or unfolded by hand, away from the default: open while toolsExpanded / thinkingExpanded (the
  // TUI's ctrl+o and ctrl+t), else closed. A global toggle drops the hand-set ones of its kind.
  expanded = new Set<string>()
  toolsExpanded = false
  thinkingExpanded = false
  // Transcript search: null while closed. Matches are the rows whose text holds the query, in transcript order.
  search: TextareaState | null = null
  searchMatches: string[] = []
  searchAt: string | null = null
  // Each row's key by position, and its text, as the last render placed them.
  rowKeys: string[] = []
  rowIndex = new Map<string, number>()
  rowTexts = new Map<string, () => string>()
  // A row to scroll to the top of the view. scroll_to_item reveals with the least scrolling, so a row below the view
  // is reached by first scrolling to the end, then back up to it.
  revealing: { key: string; fromEnd: boolean } | null = null
  // Decoded tool-result images by `<toolCallId>-<index>`: their image() path and size once written, null while
  // writing, false if it failed.
  media = new Map<string, { path: string; width: number; height: number } | null | false>()
  mediaQueue: { key: string; image: ResultImage }[] = []
  evalOpen = false
  evalCells: EvalCell[] = []
  evalError: string | null = null
  peeked: EvalCell | null = null
  evalPolled = 0
  flash: string | null = null
  socket: Socket | null = null
  scroll!: ScrollHandle
  // Whether the transcript follows new output: until the reader scrolls up, and again once they are back at the end.
  pinned = true
  lastOffset = 0
  // How many items the reader has seen at the bottom; any past it arrived while they were up in the history.
  seen = 0
  input!: TextareaState
  inputFocused = false
  switching = false
  commands: SlashCommand[] = []
  menuAt = 0
  menuDismissed = false
  history = new PromptHistory()
  // Ctrl+R: the menu lists earlier prompts matching the composer's text.
  searching = false
  // The session folder's files for `@` completion, listed when an `@path` starts and dropped when it ends.
  files: string[] | null = null
  attachments: Attachment[] = []
  runningBash: Bash | null = null
  shell: string | null = null
  ownPane: string | null = null
  paneFocused = false
  herdrKeys: string[] = []
  modelKeys: string[] = []
  sessionName: string | null = null
  extensionTitle: string | null = null
  toolTitle: string | null = null
  runningTools = new Map<string, string>()
  hookTitle: string | null = null
  runningHooks = new Map<string, string>()
  omoTheme: OmoTheme | null = null
  // What extensions show around the composer (extension-ui.ts), by their keys.
  statuses = new Map<string, string>()
  widgets = new Map<string, Widget>()
  subagentCost: number | null = null
  jobs = new JobWidgets()
  jobsExpiry: number | null = null
  stats: SessionStats | null = null
  // Set by what changes usage; the timer asks once for the lot, so a replayed history doesn't ask per turn.
  statsStale = false
  autoCompaction = true
  compacting: CompactionReason | null = null
  // A manual compaction's end already told how it went; its `compact` response says it again.
  manualCompactionEnded = false
  retry: Retry | null = null
  // The transcript text selected last, by TextView id. Clicking the transcript hands the keyboard to the input, so cmd-c
  // reaches the input rather than the TextView; the composer copies this instead.
  selection: { view: string; text: string } | null = null
  proseSizes = new Map<string, { width: number; height: number }>()
  // Prose blocks whose last draw wasn't final: drawn plainly before their width or the font was measured, or wrapped at
  // a width they no longer have. A row holding one isn't its final height yet (rows).
  pendingProse = new Set<string>()
  // The selection in the tab's own prose (selection.ts), as dragged: where it started and where the pointer is.
  proseSelection: { anchor: Pos; focus: Pos } | null = null
  dragging = false
  // Where the last press on prose was, so the press reaching the whole tab can tell it from a press elsewhere.
  prosePress: { x: number; y: number } | null = null
  proseBlocks = new Map<number, Line[]>()
  // Each transcript row's height in logical px, and the width and scroll offset they were laid out at (rows).
  rowHeights = new Map<string, number>()
  rowsWidth = 0
  rowsOffset = 0
  proseLayouts = new Map<
    string,
    {
      text: string
      runs: Run[][]
      lines: { maxWidth: number; version: number; estimated: boolean; lines: Line[] } | null
    }
  >()
  glyphs: Glyphs = { font: '', widths: new Map(), missing: new Set(), version: 0, ready: false }
  // Finished reply blocks as retained views by row key (syncRetained), and the look they last drew with.
  retained = new Map<string, { entity: Entity; props: ProseProps }>()
  // What the last render wants retained, by row key: props to make or update a view with, null to release one.
  toRetain = new Map<string, ProseProps | null>()
  look = ''
  retainedLook = ''
  // Each text block's markdown blocks (markdown.ts), kept until its text changes.
  markdownCache = new Map<string, { text: string; blocks: MarkdownBlock[] }>()
  panel = new SettingsPanel((command) => this.send(command))
  queued: QueuedInput[] = []
  steeringMode: QueueMode = 'one-at-a-time'
  followUpMode: QueueMode = 'one-at-a-time'
  // The queued message the composer is editing, and the draft it set aside to do so.
  editing: { input: QueuedInput; draft: string } | null = null
  // Ids of this copy's own clear_queue and edit_queued_message requests: the bridge replays every answer to a
  // reconnecting copy, and only the copy that asked puts the text back in its editor, once.
  requests = new Map<string, string>()
  requestCount = 0
  // The transcript's prompts and replies, one per stored message (a reply split by tool calls is several items).
  messages: Message[][] = []
  tree: { tree: TreeNode[]; leafId: string | null } | null = null
  labels = new Map<string, string>()
  // What to do with the answers to this copy's own requests, by request id. The bridge replays answers to requests
  // an earlier copy sent too; those find nothing here, so a reload never runs a follow-up twice.
  waiting = new Map<string, (response: Done) => void>()
  ids = 0
  navPicker: { kind: 'tree' | 'fork' | 'resume'; title: string; rows: PickerRow[]; at: number } | null = null
  // The prompt, reply or label the composer is editing instead of writing a new prompt.
  messageEdit: { kind: 'user' | 'assistant' | 'label'; entryId: string } | null = null
  hovered: string | null = null
  listingSessions = false
  // Said once the next stored transcript loads, which a replacement session's reload would otherwise wipe.
  afterLoad: string | null = null

  init(_props: unknown, cx: AsyncContext) {
    this.key = props()?.key ?? 'scratch'
    this.cwd = props()?.cwd ?? home()
    this.shell = props()?.shell ?? null
    this.scroll = ScrollHandle.new()
    this.input = TextareaState.new({ placeholder: 'Ask omo…   ⏎ send · ⇧⏎ new line' })
    this.input.set_auto_grow(1, 10)
    this.input.on('submit', (e, cx) => {
      if (!e.shift) this.submit(cx)
    })
    this.input.on('change', (_e, cx) => {
      this.menuAt = 0
      this.menuDismissed = false
      this.refreshPicker()
      this.history.edited(this.input.value())
      this.followAtToken(cx)
      if (this.navPicker) this.navPicker.at = 0
      cx.notify()
    })
    this.input.on('paste_other', (_e, cx) => this.pasteOther(cx))
    for (const event of ['focus', 'blur'] as const)
      this.input.on(event, (_e, cx) => {
        this.inputFocused = event === 'focus'
        if (this.inputFocused) this.claimPane()
        cx.notify()
      })
    if (checking()) return
    this.panel.init()
    cx.bind_keys([...QUEUE_KEYS, ...ARROW_KEYS])
    // Opened by homo in place of a shell: the shell's pane goes the moment this view exists, in-process, so the two
    // never show side by side. A parked shell has no pane, so a reloaded copy leaves it be.
    if (this.shell && panes().some((p) => p.terminal === this.shell)) run('terminal.park', { terminal: this.shell })
    this.bindHerdrKeys(cx)
    this.ownPane = (shared(PANES) as Record<string, string> | undefined)?.[this.key] ?? null
    this.connect(cx)
    // Opened by homo or a hand-off, the new GUI pane is the focused one; its input claims the pane once focused.
    const focusIfShown = () => {
      if (this.mayHoldFocusedPane()) this.input.focus()
    }
    focusIfShown()
    cx.timer.after(600, focusIfShown)
    cx.timer.every(200, (cx) => {
      this.flushProgress()
      this.tickCountdown(cx)
      if (this.statsStale && this.socket) {
        this.statsStale = false
        this.send({ type: 'get_session_stats', id: 'usage' })
      }
      // The retry countdown.
      if (this.retry) cx.notify()
      this.syncRetained(cx)
      // A retained block that met a glyph not measured yet; this view draws the measuring.
      if (this.glyphs.ready && this.glyphs.missing.size) cx.notify()
      this.refreshRetained(cx)
      this.followPaneFocus(cx)
      this.scrolled(cx)
      this.syncTabName()
      if (this.jobsExpiry !== null && Date.now() >= this.jobsExpiry) cx.notify()
      this.saveMedia(cx)
      this.pollEvalCells()
      // The second step of a reveal needs a frame after the first has run.
      if (this.revealing) cx.notify()
    })
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand())
        cx.notify()
      }
    })
  }

  get ask(): Ask | null {
    return this.asks.find((a) => a.id === this.shownAsk) ?? this.asks[0] ?? null
  }

  command(command: string) {
    if (command === 'focus' && this.mayHoldFocusedPane()) this.input.focus()
    // keys.json `mod:omo` sends cmd+t here: a new tab in this session's folder. Every copy hears it; the one holding
    // the keyboard answers.
    else if (command === 'new-tab' && this.inputFocused) run('tab.new', { folder: this.cwd })
    // The model commands, which keys.json `mod:omo` can bind like the TUI's chords (MODEL_KEYS).
    else if (this.inputFocused) this.modelCommand(command)
  }

  modelCommand(command: string) {
    if (command === 'select-model') this.openPicker('model')
    else if (command === 'next-model' || command === 'previous-model')
      this.send({ type: 'cycle_model', direction: command === 'next-model' ? 'forward' : 'backward' })
    else if (command === 'cycle-thinking') this.send({ type: 'cycle_thinking_level' })
    else if (command === 'toggle-fast') this.send({ type: 'set_fast_mode', enabled: !this.fastMode })
  }

  // Binds the textarea's chords that keys.json also binds, in the composer, so they reach herdrKey before the
  // textarea. Bindings are app-wide and outlive this copy; actions are named by TEXTAREA_KEYS index so every copy's
  // agree, and herdrKey reads keys.json again on each press. omo's model chords go there too, where Herdr has none.
  bindHerdrKeys(cx: AsyncContext) {
    const bound = new Set(herdrBindings().map((b) => chord(b.keys)))
    this.herdrKeys = TEXTAREA_KEYS.filter((k) => k !== COPY && bound.has(chord(k)))
    this.modelKeys = Object.keys(MODEL_KEYS).filter((k) => !bound.has(chord(k)))
    const context = 'OmoComposer > Input'
    cx.bind_keys([
      ...[...this.herdrKeys, COPY].map((keystroke) => ({ keystroke, action: keyAction(keystroke), context })),
      ...this.modelKeys.map((keystroke) => ({ keystroke, action: modelAction(keystroke), context })),
    ])
  }

  modelKey(keystroke: string, cx: Context) {
    this.modelCommand(MODEL_KEYS[keystroke]!)
    cx.stop_propagation()
    cx.notify()
  }

  // cmd-c copies the transcript selection unless the input has one of its own; otherwise it goes on as any Herdr key.
  copy(cx: Context) {
    const { start, end } = this.input.selected_range()
    if (start !== end || !this.selection) return this.herdrKey(COPY, cx)
    cx.write_to_clipboard(this.selection.text)
    cx.stop_propagation()
  }

  select(view: string, selection: TextViewSelection | null, cx: Context) {
    if (selection) {
      this.selection = { view, text: selection.text }
      this.selectProse(null, cx)
    } else if (this.selection?.view === view) this.selection = null
  }

  pressProse(block: number, pos: Pos, clicks: number, position: { x: number; y: number }, cx: Context) {
    this.prosePress = position
    const runs = this.proseBlocks.get(block)?.[pos.line]?.runs ?? []
    if (clicks >= 2) {
      const [from, to] = clicks === 2 ? wordAt(runs, pos.col) : [0, Array.from(runs.map((r) => r.text).join('')).length]
      this.selectProse({ anchor: { ...pos, col: from }, focus: { ...pos, col: to } }, cx)
    } else {
      this.selectProse({ anchor: pos, focus: pos }, cx)
      this.dragging = true
    }
  }

  dragProse(focus: Pos, cx: Context) {
    if (!this.proseSelection) return
    const { anchor, focus: last } = this.proseSelection
    if (last.block === focus.block && last.line === focus.line && last.col === focus.col) return
    this.selectProse({ anchor, focus }, cx)
  }

  // Sets the prose selection and redraws what shows it: this view, and the retained blocks it covered or now covers.
  selectProse(next: { anchor: Pos; focus: Pos } | null, cx: Context) {
    const rows = [this.proseSelection, next].flatMap((s) => (s ? [s.anchor.block, s.focus.block] : []))
    this.proseSelection = next
    const [start, end] = next ? ordered(next.anchor, next.focus) : [null, null]
    const text = start && end ? selectedText(this.proseBlocks, start, end) : ''
    if (text) this.selection = { view: 'omo-prose', text }
    else if (this.selection?.view === 'omo-prose') this.selection = null
    if (rows.length) {
      const [low, high] = [Math.min(...rows), Math.max(...rows)].map((b) => Math.floor(b / 1000))
      for (const view of this.retained.values())
        if (view.props.row >= low! && view.props.row <= high!) cx.notify(view.entity)
    }
    cx.notify()
  }

  // A press anywhere else in the tab drops the prose selection.
  pressTab(position: { x: number; y: number }, cx: Context) {
    const onProse = this.prosePress?.x === position.x && this.prosePress.y === position.y
    if (!onProse && this.proseSelection) this.selectProse(null, cx)
  }

  // A reply's finished markdown blocks as retained views (ProseBlock): a render of the tab places them without
  // rebuilding their lines, and one redraws only when its block, its width, a selection over it or the look changes.
  // GPUI makes them only outside render, so a render queues what it built (retain) and this makes or updates them;
  // only blocks that were on or near the screen get one, as the rest of the transcript is never built.
  syncRetained(cx: Context) {
    if (!this.toRetain.size) return
    for (const [key, props] of this.toRetain) {
      const current = this.retained.get(key)
      if (!props) {
        current?.entity.release()
        this.retained.delete(key)
      } else if (!current) this.retained.set(key, { entity: newView(cx, ProseBlock, props), props })
      else {
        current.props = props
        current.entity.set_props(props)
      }
    }
    this.toRetain.clear()
    cx.notify()
  }

  // The retained blocks read the look from the tab (currentTheme, font, measured characters) when they render, so a
  // change to it redraws them all.
  refreshRetained(cx: Context) {
    if (this.retainedLook === this.look) return
    this.retainedLook = this.look
    for (const view of this.retained.values()) cx.notify(view.entity)
  }

  // Queues a view for a block this render built, made outside render (syncRetained).
  retain(key: string, props: () => ProseProps) {
    if (!this.toRetain.has(key)) this.toRetain.set(key, props())
  }

  parsedMarkdown(id: string, text: string): MarkdownBlock[] {
    let parsed = this.markdownCache.get(id)
    if (parsed?.text !== text) {
      parsed = { text, blocks: markdownBlocks(text) }
      this.markdownCache.set(id, parsed)
    }
    return parsed.blocks
  }

  // Runs what keys.json binds to the chord, as Herdr would: `mod:omo` over `global`, an app command (`name`, or
  // `name:value` filling its first argument) or one of this mod's commands. Anything else (unbound since, or another
  // mod's command) goes on to the textarea.
  herdrKey(keystroke: string, cx: Context) {
    const matching = herdrBindings().filter((b) => chord(b.keys) === chord(keystroke))
    const action = (matching.find((b) => b.section === 'mod:omo') ?? matching[0])?.action ?? ''
    const at = action.indexOf(':')
    const name = at < 0 ? action : action.slice(0, at)
    const value = action.slice(at + 1)
    const command = commands().find((c) => c.name === name)
    const arg = command?.args[0]?.name
    if (name.startsWith('omo.')) this.command(name.slice(4))
    else if (command) run(name, at < 0 || !arg ? {} : { [arg]: arg === 'index' ? Number(value) : value })
    else return cx.propagate()
    cx.stop_propagation()
  }

  // A mod isn't told its pane id, but while its own input has the keyboard the focused omo pane is this one. The id
  // is kept per session in shared state, so a reloaded copy knows it, and the folder is published per pane so herdr's
  // new-tab menu (neo-new-menu) can open tabs where this session works.
  claimPane() {
    const pane = focusedOmoPane()
    if (!pane || pane === this.ownPane) return
    this.ownPane = pane
    const live = new Set(panes().map((p) => p.pane))
    const keep = <T>(map: Record<string, T>, alive: (k: string, v: T) => boolean) =>
      Object.fromEntries(Object.entries(map).filter(([k, v]) => alive(k, v)))
    const owners = keep((shared(PANES) ?? {}) as Record<string, string>, (_k, p) => live.has(p) && p !== pane)
    const folders = keep((shared(FOLDERS) ?? {}) as Record<string, string>, (p) => live.has(p))
    setShared(PANES, { ...owners, [this.key]: pane })
    setShared(FOLDERS, { ...folders, [pane]: this.cwd })
  }

  // Every copy starts, and hears `focus`, alike, so focusing the input unasked would let any copy claim whichever omo
  // pane is focused, and two copies would then rename one tab in turn. Unasked, a copy takes only its own pane or one
  // no session holds yet.
  mayHoldFocusedPane() {
    const pane = focusedOmoPane()
    if (!pane || this.ownPane) return pane === this.ownPane
    return !Object.values((shared(PANES) ?? {}) as Record<string, string>).includes(pane)
  }

  // The moment this pane gains focus (back to its tab, a click on its header), the cursor goes to the input. A hidden
  // tab's mod isn't re-rendered, so it would never see itself lose focus; a timer keeps watching while hidden. The
  // input's own focus flag goes stale across a tab switch, so regaining the pane always refocuses, and once more
  // shortly after in case Herdr settles its own focus on the newly shown tab after this tick.
  followPaneFocus(cx: AsyncContext) {
    const focused = this.ownPane !== null && panes().some((p) => p.pane === this.ownPane && p.focused)
    if (focused && !this.paneFocused) {
      this.input.focus()
      cx.timer.after(300, () => {
        if (this.paneFocused) this.input.focus()
      })
    }
    this.paneFocused = focused
  }

  connect(cx: AsyncContext) {
    cx.spawn(async (cx) => {
      try {
        const port = await this.bridgePort()
        this.socket = await net.connect('127.0.0.1', port)
        this.reset()
        // The bridge replays every status and widget it relayed; a bridge started anew relays none of the old ones.
        this.statuses.clear()
        this.widgets.clear()
        this.subagentCost = null
        this.jobs = new JobWidgets()
        this.connection = 'connected'
        this.send({ type: 'get_commands', id: 'commands' })
        this.send({ type: 'get_state', id: 'state' })
        this.send({ type: 'get_session_stats', id: 'usage' })
        this.send({ type: 'get_tree', id: 'tree' })
        cx.notify()
        await this.readLoop(cx)
        this.connection = 'reconnecting'
      } catch (error) {
        this.connection = 'failed'
        this.failure = errorMessage(error)
      }
      this.socket?.close()
      this.socket = null
      cx.notify()
      // The bridge replays the whole history, so a fresh connection rebuilds the transcript from scratch. While handing
      // the session to the TUI, reconnecting would start a bridge that fights the TUI for it.
      if (!this.switching) cx.timer.after(2_000, (cx) => this.connect(cx))
    })
  }

  reset() {
    this.items = []
    this.tools = new Map()
    this.assistant = null
    for (const ask of this.asks) this.settle(ask.id)
    this.questions.clear()
    this.busy = false
    this.sessionName = null
    this.extensionTitle = null
    this.compacting = null
    this.retry = null
    this.selection = null
    this.proseSelection = null
    this.proseLayouts.clear()
    this.markdownCache.clear()
    this.pendingProse.clear()
    for (const view of this.retained.values()) view.entity.release()
    this.retained.clear()
    this.toRetain.clear()
    this.proseBlocks.clear()
    this.rowHeights.clear()
    this.queued = []
    this.editing = null
    this.runningBash = null
    this.messages = []
    this.mediaQueue = []
    this.revealing = null
    this.searchAt = null
    this.clearRunning()
  }

  // omo's TUI drops tool and hook titles at each turn boundary, so one whose end never came does not linger.
  clearRunning() {
    this.toolTitle = null
    this.runningTools = new Map()
    this.hookTitle = null
    this.runningHooks = new Map()
  }

  // `homo ensure` owns the bridge: it reuses a live one or starts one under herdr-core.
  async bridgePort(): Promise<number> {
    const result = await homo(['ensure', '--key', this.key, '--cwd', this.cwd])
    const port = Number(result.stdout.trim())
    if (result.code !== 0 || !port) throw new Error(result.stderr.trim() || `homo ensure exited ${result.code}`)
    return port
  }

  // Splits on newline bytes before decoding so a multi-byte character cut across reads stays whole.
  async readLoop(cx: AsyncContext) {
    let pending = new Uint8Array(0)
    for (;;) {
      let chunk: Uint8Array | null
      try {
        chunk = await this.socket!.read(1 << 20)
      } catch (error) {
        // Herdr's socket reads give up after an idle stretch; an idle omo is not a dead bridge.
        if (/timed out/i.test(errorMessage(error))) continue
        throw error
      }
      if (!chunk) return
      const bytes = new Uint8Array(pending.length + chunk.length)
      bytes.set(pending)
      bytes.set(chunk, pending.length)
      let start = 0
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] !== 10) continue
        const line = Buffer.from(bytes.subarray(start, i)).toString('utf8')
        start = i + 1
        try {
          this.handle(JSON.parse(line) as Event)
        } catch {}
      }
      pending = bytes.slice(start)
      this.syncFields()
      cx.notify()
    }
  }

  handle(msg: Event) {
    if (this.panel.handle(msg)) {
      if (msg.type === 'auth_login_end')
        for (const ask of this.asks) if (this.panel.loginAsks.has(ask.id)) this.settle(ask.id)
      return
    }
    switch (msg.type) {
      case 'message_start': {
        const m = msg.message
        // Its skills came just before, as skill_invocation.
        if (m.role === 'user') this.addUser(userItem(m.content))
        else if (m.role === 'assistant') {
          this.startAssistant()
          this.model = m.model ?? this.model
        } else if (m.role === 'custom' && m.display)
          this.items.push({ kind: 'summary', label: m.customType ?? 'custom', text: textOf(m.content) })
        break
      }
      // Names the message just stored: the newest one of its kind not named yet.
      case 'entry_appended': {
        const role = msg.entry.message?.role
        if (msg.entry.type !== 'message' || (role !== 'user' && role !== 'assistant')) break
        for (let i = this.messages.length - 1; i >= 0; i--) {
          const items = this.messages[i]!
          if (items[0]?.kind !== role || items[0].entryId) continue
          for (const item of items) item.entryId = msg.entry.id
          break
        }
        break
      }
      // The bridge follows the event with the new session's stored messages (bridge.ts replaced).
      case 'session_replaced':
        this.reset()
        this.sessionName = msg.sessionName ?? null
        this.tree = null
        this.labels = new Map()
        this.navPicker = null
        this.messageEdit = null
        this.statsStale = true
        this.send({ type: 'get_tree', id: 'tree' })
        break
      case 'message_update': {
        const e = msg.assistantMessageEvent
        const blocks = (this.assistant ?? this.startAssistant()).blocks
        const block = blocks[e.contentIndex]
        if (e.type === 'text_start' || e.type === 'thinking_start')
          blocks[e.contentIndex] = { type: e.type === 'text_start' ? 'text' : 'thinking', text: '' }
        else if ((e.type === 'text_delta' || e.type === 'thinking_delta') && block) block.text += e.delta
        else if ((e.type === 'text_end' || e.type === 'thinking_end') && block) block.text = e.content ?? block.text
        break
      }
      case 'message_end':
        if (msg.message.role === 'assistant') {
          if (msg.message.errorMessage) this.items.push({ kind: 'error', text: msg.message.errorMessage })
          this.assistant = null
        }
        break
      case 'tool_execution_start':
        this.addTool(msg.toolCallId, msg.toolName, msg.args)
        // A call another tool made runs inside its parent's row, and the TUI leaves the title to the parent.
        if (msg.parentToolCallId) break
        this.toolTitle = toolLabel(msg.toolName, msg.args)
        this.runningTools.set(msg.toolCallId, this.toolTitle)
        break
      case 'tool_execution_update': {
        const tool = this.tools.get(msg.toolCallId)
        if (tool && !tool.done && msg.partialResult?.content) tool.result = textOf(msg.partialResult.content)
        const activity = msg.partialResult?.details?.progress?.activity
        if (!this.runningTools.has(msg.toolCallId) || typeof activity !== 'string' || !activity) break
        this.toolTitle = toolLabel(msg.toolName, { command: activity })
        this.runningTools.set(msg.toolCallId, this.toolTitle)
        break
      }
      case 'tool_execution_end':
        this.finishTool(msg.toolCallId, msg.isError, msg.result?.content, msg.result?.details)
        // An answer-later question's call ends as soon as it is asked; questions close on question_resolved.
        for (const ask of this.asks)
          if (ask.method !== 'question' && ask.toolCallId === msg.toolCallId) this.settle(ask.id)
        if (msg.parentToolCallId) break
        if (this.runningTools.delete(msg.toolCallId)) this.toolTitle = this.runningTools.values().next().value ?? null
        break
      case 'tool_hook_status':
        if (msg.phase === 'end') {
          this.runningHooks.delete(msg.hookRunId)
          this.hookTitle = this.runningHooks.values().next().value ?? null
        } else if (msg.phase === 'start' || this.runningHooks.has(msg.hookRunId)) {
          this.hookTitle = `${plainText(msg.hookName) || 'hook'}: ${plainText(msg.statusMessage)}`
          this.runningHooks.set(msg.hookRunId, this.hookTitle)
        }
        break
      case 'session_info_changed':
        this.sessionName = msg.name ?? null
        break
      case 'skill_invocation':
        this.items.push({ kind: 'skill', names: msg.skills.map((s) => s.name) })
        break
      case 'agent_start':
        this.busy = true
        this.clearRunning()
        break
      case 'agent_end':
        this.busy = false
        this.statsStale = true
        this.clearRunning()
        break
      case 'compaction_start':
        this.compacting = msg.reason
        break
      case 'compaction_end':
        this.compacting = null
        this.statsStale = true
        this.manualCompactionEnded = msg.reason === 'manual'
        if (msg.result) this.items.push(compactionSummary(msg.result.summary, msg.result.tokensBefore))
        else if (msg.aborted) this.items.push({ kind: 'notice', text: 'Compaction cancelled.' })
        else this.items.push({ kind: 'error', text: msg.errorMessage ?? 'Compaction failed.' })
        break
      case 'auto_retry_start':
        this.retry = { attempt: msg.attempt, maxAttempts: msg.maxAttempts, until: Date.now() + msg.delayMs }
        break
      case 'auto_retry_end':
        this.retry = null
        if (!msg.success && msg.finalError !== 'Retry cancelled')
          this.items.push({
            kind: 'error',
            text: `Retry failed after ${msg.attempt} attempts: ${msg.finalError ?? 'Unknown error'}`,
          })
        break
      case 'retry_fallback_exhausted':
        this.items.push({ kind: 'error', text: fallbackExhausted(msg.chainKey, msg.lastError, msg.failures) })
        break
      case 'account_failover':
        this.items.push({
          kind: 'notice',
          text: `${msg.provider}: switched account ${msg.from} → ${msg.to} (${msg.reason}).`,
        })
        break
      case 'bash':
        this.runningBash = {
          kind: 'bash',
          id: msg.id,
          command: msg.command,
          excluded: Boolean(msg.excludeFromContext),
          output: '',
          done: false,
        }
        this.items.push(this.runningBash)
        break
      case 'bash_execution_update':
        if (this.runningBash) this.runningBash.output += msg.delta
        break
      case 'extension_ui_request':
        if (
          msg.method === 'question' ||
          msg.method === 'select' ||
          msg.method === 'confirm' ||
          msg.method === 'input' ||
          msg.method === 'editor'
        ) {
          this.asks.push(msg)
          if (msg.method === 'question') {
            this.questions.set(msg.id, msg)
            this.drafts.set(msg.id, draftFrom())
          }
          // A request that holds the turn comes to the front; an answer-later one queues behind what shows.
          if (msg.method !== 'question' || msg.waitForAnswer) this.shownAsk = msg.id
        } else if (msg.method === 'notify') {
          const kind = msg.notifyType === 'error' ? 'error' : msg.notifyType === 'warning' ? 'warning' : 'notice'
          this.items.push({ kind, text: msg.message })
        } else if (msg.method === 'setTitle') this.extensionTitle = msg.title || null
        else if (msg.method === 'setStatus' && msg.statusKey === THEME_STATUS)
          this.omoTheme = msg.statusText ? (JSON.parse(msg.statusText) as OmoTheme) : null
        // The session list answers this tab's /resume; it is no status to show, and a replayed one is stale.
        else if (msg.method === 'setStatus' && msg.statusKey === SESSIONS_STATUS) {
          if (!this.listingSessions) break
          this.listingSessions = false
          const rows = sessionRows(JSON.parse(msg.statusText ?? '[]') as SavedSession[])
          if (rows.length) this.openNav('resume', 'Resume a session', rows)
          else this.items.push({ kind: 'notice', text: 'No other sessions in this folder.' })
        } else if (msg.method === 'setStatus') {
          if (msg.statusText === undefined) this.statuses.delete(msg.statusKey)
          else this.statuses.set(msg.statusKey, msg.statusText)
        } else if (msg.method === 'setWidget') {
          if (!msg.widgetLines) this.widgets.delete(msg.widgetKey)
          else
            this.widgets.set(msg.widgetKey, {
              lines: msg.widgetLines,
              below: msg.widgetPlacement === 'belowEditor',
              actions: msg.widgetActions ?? [],
            })
        } else if (msg.method === 'setSubagentCost') this.subagentCost = msg.costUsd ?? null
        else if (msg.method === 'set_editor_text') {
          this.input.set_value(msg.text)
          this.input.set_selected_range({ start: msg.text.length, end: msg.text.length })
        }
        break
      case 'extension_event':
        if (msg.name === 'job_widget_state' && (msg.data as JobState | undefined)?.v === 1)
          this.jobs.update(msg.data as JobState, Date.now())
        break
      // The bridge replays what this tab sent too, so an answered question stays answered after a reload.
      case 'extension_ui_response':
        this.settle(msg.uiRequestId ?? msg.id)
        break
      // Drafts this tab sent, replayed by the bridge, so a reload keeps what was picked and typed.
      case 'extension_ui_progress':
        if (this.drafts.has(msg.id)) this.drafts.set(msg.id, draftFrom(msg.answers, msg.comment))
        break
      case 'question_updated': {
        const ask = this.asks.find((a) => a.id === msg.id)
        if (ask?.method === 'question') ask.deadlineAtMs = msg.deadlineAtMs
        break
      }
      // Answered here or elsewhere (the TUI, another client), timed out or cancelled: the card goes, a line stays.
      case 'question_resolved': {
        this.settle(msg.id)
        const ask = this.questions.get(msg.id)
        if (ask)
          this.items.push({
            kind: 'notice',
            text: resolvedNotice(ask, msg.outcome, msg.answers, msg.comment, msg.resolvedBy),
          })
        break
      }
      case 'commands_changed':
        this.commands = msg.commands
        break
      case 'model_changed':
        this.setModel(msg.model, msg.thinkingLevel)
        break
      case 'thinking_level_changed':
        this.thinkingLevel = msg.level
        break
      case 'service_tier_changed':
        this.fastMode = msg.fastMode
        break
      case 'queue_update':
        this.setQueue(msg.ordered)
        break
      case 'response': {
        const id = (msg as { id?: string }).id ?? ''
        const then = this.waiting.get(id)
        this.waiting.delete(id)
        if (msg.command === 'bash') this.finishBash(msg)
        else if (msg.command === 'get_messages' && msg.success) this.loadMessages(msg.data.messages)
        else if (msg.command === 'get_commands' && msg.success) this.commands = msg.data.commands
        else if (msg.command === 'get_state' && msg.success) {
          this.sessionName = msg.data.sessionName ?? null
          if (msg.data.model) this.setModel(msg.data.model, msg.data.thinkingLevel)
          this.fastMode = msg.data.fastMode ?? false
          if (msg.data.ordered) this.setQueue(msg.data.ordered)
          this.steeringMode = msg.data.steeringMode ?? this.steeringMode
          this.followUpMode = msg.data.followUpMode ?? this.followUpMode
          this.autoCompaction = msg.data.autoCompactionEnabled
        } else if (msg.command === 'get_available_models' && msg.success) this.models = msg.data.models
        else if (msg.command === 'get_available_thinking_levels' && msg.success) this.thinkingLevels = msg.data.levels
        else if (msg.command === 'cycle_model' && msg.success) {
          if (msg.data) this.setModel(msg.data.model, msg.data.thinkingLevel)
          else
            this.items.push({
              kind: 'notice',
              text: 'Fewer than two favorite models to cycle through. Set them with /favorite-models in the TUI.',
            })
        } else if (msg.command === 'cycle_thinking_level' && msg.success) {
          if (msg.data) this.thinkingLevel = msg.data.level
          else this.items.push({ kind: 'notice', text: 'Current model does not support thinking.' })
        } else if (msg.command === 'clear_queue' && msg.success) {
          if (this.takeRequest(msg.id) !== undefined) this.toEditor(msg.data.ordered.map((q) => q.text))
        } else if (msg.command === 'edit_queued_message' && msg.success) {
          const text = this.takeRequest(msg.id)
          if (text !== undefined && msg.data.status !== 'edited') {
            this.toEditor([text])
            this.items.push({
              kind: 'notice',
              text: 'That queued message was already sent; your edit is back in the editor.',
            })
          }
        } else if (msg.command === 'get_session_stats' && msg.success) {
          this.stats = msg.data
          if (msg.id === 'stats') this.items.push({ kind: 'notice', text: describeStats(msg.data) })
        } else if (msg.command === 'get_tree' && msg.success) {
          this.tree = msg.data
          this.labels = treeLabels(msg.data.tree)
          this.nameMessages()
        } else if ((msg.command === 'export_html' || msg.command === 'export_jsonl') && msg.success)
          this.items.push({ kind: 'notice', text: `Exported to ${msg.data.path}` })
        else if (msg.command === 'compact') {
          if (!msg.success && !this.manualCompactionEnded)
            this.items.push({ kind: 'error', text: msg.error ?? 'compact failed' })
          this.manualCompactionEnded = false
        } else if (
          msg.command === 'eval_cells.list' ||
          msg.command === 'eval_cells.peek' ||
          msg.command === 'eval_cells.stop'
        )
          this.evalCellsAnswered(msg)
        // A draft for a question that closed meanwhile is refused; its question_resolved already cleared the card.
        else if (!msg.success && msg.command !== 'extension_ui_progress')
          this.items.push({ kind: 'error', text: explainFailure(msg.error ?? `${msg.command} failed`) })
        if (then && msg.success) then(msg)
        break
      }
    }
  }

  setModel(model: Model, thinkingLevel: ThinkingLevel) {
    this.model = model.id
    this.provider = model.provider
    this.reasoning = model.reasoning === true
    this.thinkingLevel = thinkingLevel
  }

  call(command: Extract<Command, { id: string }>, then: (response: Done) => void) {
    this.waiting.set(command.id, then)
    this.send(command)
  }

  // Unique across copies, so a replayed answer to an earlier copy's request is never taken for one of this copy's.
  newId(): string {
    return `homo-${Date.now()}-${++this.ids}`
  }

  // The transcript again after the session's position moved within it (tree navigation, an edit). Not as `history`:
  // the bridge reads that answer to resume an interrupted turn, and an edited prompt waits unanswered on purpose.
  reload(then: () => void = () => {}) {
    this.send({ type: 'get_messages', id: 'messages' })
    this.call({ type: 'get_tree', id: this.newId() }, then)
  }

  // Names each message by its stored entry, from the last tree omo sent.
  nameMessages() {
    if (!this.tree) return
    // Replies without text (tool calls alone) are left out on both sides: there is nothing to edit in them.
    const shown = this.messages.filter((items) => messageText(items))
    const ids = alignEntries(
      shown.map((items) => ({ role: items[0]!.kind, text: messageText(items) })),
      // A user message's text as shown: without the instructions of the skills it invoked (userItem).
      activeMessages(this.tree.tree, this.tree.leafId)
        .filter((m) => m.text)
        .map((m) => (m.role === 'user' ? { ...m, text: skillPrompt(m.text).text } : m)),
    )
    shown.forEach((items, i) => {
      for (const item of items) item.entryId = ids[i] ?? item.entryId
    })
  }

  addUser(item: Message) {
    this.items.push(item)
    this.messages.push([item])
  }

  // The session's past, as omo stored it: what a session handed over from the TUI already holds.
  loadMessages(messages: StoredMessage[]) {
    this.reset()
    for (const m of messages) {
      if (m.role === 'user') {
        const { skills } = skillPrompt(textOf(m.content))
        if (skills.length) this.items.push({ kind: 'skill', names: skills })
        this.addUser(userItem(m.content))
      } else if (m.role === 'bashExecution') {
        const { command, excludeFromContext, ...result } = m
        const id = `stored-${this.items.length}`
        const excluded = Boolean(excludeFromContext)
        this.items.push({ kind: 'bash', id, command, excluded, output: result.output, done: true, result })
      } else if (m.role === 'assistant') {
        this.model = m.model ?? this.model
        const blocks: Block[] = []
        const parts: Message[] = []
        this.messages.push(parts)
        const flush = () => {
          if (!blocks.length) return
          const part: Message = { kind: 'assistant', blocks: blocks.splice(0) }
          this.items.push(part)
          parts.push(part)
        }
        for (const c of m.content) {
          if (c.type === 'text') blocks.push({ type: 'text', text: c.text })
          else if (c.type === 'thinking') blocks.push({ type: 'thinking', text: c.thinking })
          else {
            flush()
            this.addTool(c.id, c.name, c.arguments)
          }
        }
        flush()
        if (m.errorMessage) this.items.push({ kind: 'error', text: m.errorMessage })
      } else if (m.role === 'toolResult') this.finishTool(m.toolCallId, m.isError, m.content, m.details)
      else if (m.role === 'compactionSummary') this.items.push(compactionSummary(m.summary, m.tokensBefore))
      else if (m.role === 'branchSummary')
        this.items.push({ kind: 'summary', label: 'Branch summary', text: m.summary })
      else if (m.role === 'custom' && m.display)
        this.items.push({ kind: 'summary', label: m.customType, text: textOf(m.content) })
    }
    this.nameMessages()
    if (this.afterLoad) this.items.push({ kind: 'notice', text: this.afterLoad })
    this.afterLoad = null
  }

  finishBash(msg: Extract<Event, { type: 'response'; command: 'bash' }>) {
    const bash = this.items.find((i): i is Bash => i.kind === 'bash' && i.id === msg.id)
    if (!bash) return
    bash.done = true
    if (msg.success) bash.result = msg.data
    else bash.error = msg.error ?? 'The command failed'
    if (this.runningBash === bash) this.runningBash = null
  }

  addTool(id: string, name: string, args: Record<string, unknown> | undefined) {
    const tool: Tool = { kind: 'tool', id, name, args: args ?? {}, done: false }
    this.tools.set(id, tool)
    this.items.push(tool)
  }

  finishTool(id: string, isError: boolean | undefined, content: Content, details?: unknown) {
    const tool = this.tools.get(id)
    if (!tool) return
    Object.assign(tool, { done: true, error: Boolean(isError), result: textOf(content) })
    if (details !== undefined) tool.details = details
    const images = imagesOf(content)
    if (!images.length) return
    tool.images = images
    images.forEach((image, i) => {
      if (!this.media.has(`${id}-${i}`)) this.mediaQueue.push({ key: `${id}-${i}`, image })
    })
  }

  // Writes queued images out as files: the base64 as text (all a mod can write), then decoded beside it. A file
  // already there, from an earlier load of the same session, is used as is.
  saveMedia(cx: AsyncContext) {
    for (const {
      key,
      image: { data, mimeType },
    } of this.mediaQueue.splice(0)) {
      const relative = `${MEDIA_DIR}/${safeName(this.key)}/${safeName(key)}.${mimeType.split('/')[1]?.replace(/\W/g, '') || 'img'}`
      const path = `${appHome()}/${relative}`
      const dir = path.slice(0, path.lastIndexOf('/'))
      this.media.set(key, null)
      cx.spawn(async (cx) => {
        const sh = (script: string) => exec('/bin/sh', ['-c', script, 'sh', dir, path], { timeout: 10_000 })
        if ((await sh('mkdir -p "$1" && test -s "$2"')).code !== 0) {
          await writeTextFile(`${path}.b64`, data, null).catch(() => null)
          await sh('base64 -d -i "$2.b64" -o "$2"; rm -f "$2.b64"')
        }
        const size = await sh('sips -g pixelWidth -g pixelHeight "$2"')
        const [width, height] = ['pixelWidth', 'pixelHeight'].map((f) =>
          Number(new RegExp(`${f}: (\\d+)`).exec(size.stdout)?.[1]),
        )
        this.media.set(key, width && height ? { path: relative, width, height } : false)
        cx.notify()
      })
    }
  }

  // The title omo's TUI gives its terminal (InteractiveMode.applyTerminalTitle), layer over layer: a running tool
  // hook, a running tool, a pending question, an extension's setTitle, else the session and its folder. Control
  // characters go, as the TUI strips them before writing the title.
  terminalTitle() {
    return Array.from(this.titleLayer())
      .filter((c) => c >= ' ' && (c < '\u007f' || c > '\u009f'))
      .join('')
  }

  titleLayer() {
    const question = this.ask?.method === 'question' ? this.ask.questions[0]?.header : undefined
    const folder = this.cwd.replace(/\/+$/, '').split('/').at(-1) || this.cwd
    if (this.hookTitle) return `${APP_TITLE} - ${this.hookTitle}`
    if (this.toolTitle) return `${APP_TITLE} - ${this.toolTitle}`
    if (question !== undefined) return `? ${question}`
    if (this.extensionTitle) return this.extensionTitle
    return this.sessionName ? `${APP_TITLE} - ${this.sessionName} - ${folder}` : `${APP_TITLE} - ${folder}`
  }

  // Herdr's tab bar shows an unnamed tab by its lead agent's terminal title, which is how an omo TUI names its tab. A
  // mod pane has no terminal title, so this names the tab instead, and only while it leads the tab and the tab is
  // unnamed or still holds the name this mod gave it: a name someone else gives wins until they clear it.
  syncTabName() {
    // The last copy to have the keyboard on a pane holds it; one that took it by mistake lets go here.
    if (this.ownPane && (shared(PANES) as Record<string, string> | undefined)?.[this.key] !== this.ownPane)
      this.ownPane = null
    const all = panes()
    const pane = all.find((p) => p.pane === this.ownPane)
    if (!pane || this.switching) return
    const lead = all.find((p) => p.tab === pane.tab && (p.pane === pane.pane || (p.terminal && p.program.agent)))
    const tabs = spaces().flatMap((s) => s.tabs)
    const tab = tabs.find((t) => t.id === pane.tab)
    const ours = (shared(TAB_NAMES) ?? {}) as Record<string, string>
    if (lead !== pane || !tab || (tab.named && tab.name !== ours[tab.id])) return
    const title = this.terminalTitle()
    if (tab.name === title) return
    run('tab.rename', { id: tab.id, name: title })
    const live = new Set(tabs.map((t) => t.id))
    setShared(TAB_NAMES, { ...Object.fromEntries(Object.entries(ours).filter(([t]) => live.has(t))), [tab.id]: title })
  }

  // Gives the tab back its automatic name, so the TUI taking over names it again and the returning shell's old name
  // comes back (cli.ts restoreShell).
  releaseTabName(pane: string) {
    const id = panes().find((p) => p.pane === pane)?.tab
    const tab = spaces()
      .flatMap((s) => s.tabs)
      .find((t) => t.id === id)
    const ours = (shared(TAB_NAMES) ?? {}) as Record<string, string>
    if (tab?.named && tab.name === ours[tab.id]) run('tab.rename', { id: tab.id, name: '' })
  }

  // Leaves the GUI for a terminal in the same spot (cli.ts `tui` / `shell`): an omo TUI on this session, or the shell
  // `homo` replaced. The click focused this pane, which is how the view learns its own pane id.
  leave(to: 'tui' | 'shell', cx: Context) {
    const pane = focusedOmoPane()
    if (!pane || this.switching) return
    this.switching = true
    this.releaseTabName(pane)
    cx.notify()
    cx.spawn(async (cx) => {
      const shell = this.shell ? ['--shell', this.shell] : []
      const result = await homo([to, '--pane', pane, '--key', this.key, '--cwd', this.cwd, ...shell])
      if (result.code === 0) return
      this.items.push({ kind: 'error', text: `Couldn't switch: ${result.stderr.trim()}` })
      this.switching = false
      if (!this.socket) this.connect(cx)
      cx.notify()
    })
  }

  startAssistant() {
    const assistant: Extract<Item, { kind: 'assistant' }> = { kind: 'assistant', blocks: [] }
    this.assistant = assistant
    this.items.push(assistant)
    this.messages.push([assistant])
    return assistant
  }

  send(command: Command) {
    void this.socket?.write(`${JSON.stringify(command)}\n`)
  }

  // Enter steers a busy omo; Alt+Enter (followUp) queues the message until omo has finished. Idle, both prompt.
  submit(cx: Context, followUp = false) {
    const message = this.input.value().trim()
    if (this.navPicker) return this.chooseNav(this.navRows()[this.navPicker.at], cx)
    if (this.messageEdit && this.socket) return this.saveEdit(message, cx)
    const images = this.attachments.map((a) => a.image)
    // Enter on an empty composer opens a folded question, as in the TUI, and picks the highlighted card or button.
    if (!message && !images.length && this.ask && this.folded(this.ask)) {
      this.opened.add(this.ask.id)
      return cx.notify()
    }
    if (!message && !images.length && this.ask && this.askChoices(this.ask)) return this.pickAsk(this.ask, cx)
    if ((!message && !images.length) || !this.socket) return
    const option = this.pickerRows()[this.menuAt] ?? this.fillRows()?.[this.menuAt]
    if (option) return option.pick(cx)
    // Enter on a half-typed command picks the highlighted one rather than sending what was typed.
    const picked = this.menu()[this.menuAt]
    if (picked && invocation(picked) !== message) return this.complete(picked, cx)
    if (!pickerOf(`${message} `)) this.draft = null
    this.input.set_value('')
    this.searching = false
    this.pinned = true
    if (this.editing) {
      const { input, draft } = this.editing
      const id = this.request(message)
      this.send({
        type: 'edit_queued_message',
        id,
        queuedId: input.queuedId,
        text: message,
        expectedRevision: input.revision,
      })
      this.input.set_value(draft)
      this.editing = null
    } else if (this.ask?.method === 'input') this.answer({ value: message }, cx)
    else if (!this.runShell(message)) {
      this.prompt(message, cx, followUp, images)
      this.attachments = []
    }
    cx.notify()
  }

  // What the person sends: typed, or a choice a widget offers.
  prompt(message: string, cx: Context, followUp = false, images: Image[] = []) {
    if (this.runBuiltin(message, cx)) return
    const type = this.busy ? (followUp ? 'follow_up' : 'steer') : 'prompt'
    this.send({ type, message, ...(images.length ? { images } : {}) })
  }

  pickWidgetAction(command: string, cx: Context) {
    this.pinned = true
    this.prompt(command, cx)
    cx.notify()
  }

  // A queued message omo has since taken, or one removed, can no longer be edited; the edit stays in the composer,
  // ahead of the draft it set aside.
  setQueue(ordered: QueuedInput[]) {
    this.queued = ordered
    const editing = this.editing
    if (!editing || ordered.some((q) => q.queuedId === editing.input.queuedId)) return
    this.editing = null
    this.input.set_value([this.input.value(), editing.draft].filter((s) => s.trim()).join('\n\n'))
  }

  request(text = ''): string {
    const id = `queue-${++this.requestCount}`
    this.requests.set(id, text)
    return id
  }

  takeRequest(id: string | undefined): string | undefined {
    const text = id === undefined ? undefined : this.requests.get(id)
    if (id !== undefined) this.requests.delete(id)
    return text
  }

  // Queued text goes back ahead of whatever is in the composer, as omo's TUI restores it.
  toEditor(texts: string[]) {
    if (!texts.length) return
    const text = [...texts, this.input.value()].filter((s) => s.trim()).join('\n\n')
    this.input.set_value(text)
    this.input.set_selected_range({ start: text.length, end: text.length })
  }

  // Takes every queued message back into the composer (omo's Alt+Up); with `stopping`, before a Stop, as Escape does.
  restoreQueue(cx: Context, stopping = false) {
    if (this.editing) this.cancelEdit(cx)
    if (!this.queued.length && !stopping) return
    this.send({ type: 'clear_queue', id: this.request(), ...(stopping ? { abortWillFollow: true } : {}) })
    cx.notify()
  }

  // Stops a turn, and a `!cmd` running beside it.
  stop(cx: Context) {
    if (this.runningBash) this.send({ type: 'abort_bash' })
    if (this.busy) {
      this.restoreQueue(cx, true)
      this.send({ type: 'abort' })
    }
    cx.notify()
  }

  editQueued(input: QueuedInput, cx: Context) {
    const draft = this.editing ? this.editing.draft : this.input.value()
    this.editing = { input, draft }
    this.input.set_value(input.text)
    this.input.set_selected_range({ start: input.text.length, end: input.text.length })
    this.input.focus()
    cx.notify()
  }

  cancelEdit(cx: Context) {
    if (!this.editing) return
    this.input.set_value(this.editing.draft)
    this.editing = null
    cx.notify()
  }

  removeQueued(input: QueuedInput, cx: Context) {
    if (this.editing?.input.queuedId === input.queuedId) this.cancelEdit(cx)
    this.send({ type: 'dequeue_message', queuedId: input.queuedId, expectedRevision: input.revision })
    cx.notify()
  }

  setQueueMode(kind: 'steer' | 'followUp', mode: QueueMode) {
    if (kind === 'steer') this.steeringMode = mode
    else this.followUpMode = mode
    this.send({ type: kind === 'steer' ? 'set_steering_mode' : 'set_follow_up_mode', mode })
  }

  toggleQueueMode(kind: 'steer' | 'followUp', cx: Context) {
    const current = kind === 'steer' ? this.steeringMode : this.followUpMode
    this.setQueueMode(kind, current === 'all' ? 'one-at-a-time' : 'all')
    cx.notify()
  }

  // `!cmd` and `!!cmd` run in omo's shell; the bridge's echo of the command starts its row (handle).
  runShell(message: string): boolean {
    const run = shellRun(message)
    if (!run) return false
    const exclude = run.excludeFromContext ? { excludeFromContext: true } : {}
    this.send({ type: 'bash', id: `bash-${Date.now()}`, command: run.command, ...exclude })
    return true
  }

  // Earlier prompts and shell runs, oldest first, as Up/Down and Ctrl+R browse them.
  historyEntries(): string[] {
    const entries: string[] = []
    for (const item of this.items) {
      const entry =
        item.kind === 'user' ? item.text : item.kind === 'bash' ? `${item.excluded ? '!!' : '!'}${item.command}` : ''
      if (entry.trim() && entry !== entries.at(-1)) entries.push(entry)
    }
    return entries
  }

  // omo's own TUI commands aren't in get_commands; these have an RPC call of their own. Everything else that starts
  // with / or $ goes to omo as a prompt, which runs extension commands and skills.
  runBuiltin(message: string, cx: Context): boolean {
    const [, name, rest] = /^\/(\S+)\s*([\s\S]*)$/.exec(message) ?? []
    const args = rest?.trim() ?? ''
    switch (name) {
      case 'new':
        this.send({ type: 'new_session' })
        return true
      // compaction_start and compaction_end tell how it goes.
      case 'compact':
        this.send(args ? { type: 'compact', customInstructions: args } : { type: 'compact' })
        return true
      case 'session':
        this.send({ type: 'get_session_stats', id: 'stats' })
        return true
      case 'rename':
      case 'name':
        if (!args) return false
        this.send({ type: 'set_session_name', name: args })
        this.items.push({ kind: 'notice', text: `Session named "${args}".` })
        return true
      case 'reload':
        this.send({ type: 'reload' })
        this.items.push({ kind: 'notice', text: 'Reloading extensions, skills and prompts…' })
        return true
      case 'model': {
        const model = findModel(this.models, args)
        const slash = args.indexOf('/')
        if (!args) this.openPicker('model')
        else if (model) this.switchModel(model.provider, model.id)
        // omo may offer a model this tab hasn't listed yet; it answers model_not_found if not.
        else if (slash > 0) this.switchModel(args.slice(0, slash), args.slice(slash + 1))
        else this.items.push({ kind: 'notice', text: `No model matches "${args}".` })
        return true
      }
      case 'thinking':
        if (args) this.send({ type: 'set_thinking_level', level: args, scope: 'turn' })
        else this.openPicker('thinking')
        return true
      case 'login':
      case 'logout':
        this.panel.show('sign-in')
        return true
      case 'trust':
        this.panel.show('trust')
        return true
      case 'steering-mode':
      case 'follow-up-mode': {
        const kind = name === 'steering-mode' ? 'steer' : 'followUp'
        const current = kind === 'steer' ? this.steeringMode : this.followUpMode
        const mode =
          args === 'all' || args === 'one-at-a-time' ? args : args ? null : current === 'all' ? 'one-at-a-time' : 'all'
        if (!mode) return false
        this.setQueueMode(kind, mode)
        const label = kind === 'steer' ? 'Steering' : 'Follow-up'
        this.items.push({
          kind: 'notice',
          text: `${label} messages are now delivered ${mode === 'all' ? 'all at once' : 'one at a time'}.`,
        })
        return true
      }
      // The TUI's /answer: list what is pending, open the n-th, or dismiss the shown one.
      case 'answer': {
        const picked = /^\d+$/.test(args) ? this.asks[Number(args) - 1] : undefined
        if (!this.asks.length) this.items.push({ kind: 'notice', text: 'No pending questions.' })
        else if (args === 'skip') this.answer({ cancelled: true }, cx)
        else if (picked) {
          this.shownAsk = picked.id
          this.opened.add(picked.id)
        } else this.items.push({ kind: 'notice', text: this.asks.map((a, i) => `${i + 1}. ${askLabel(a)}`).join('\n') })
        return true
      }
      case 'tree':
        this.call({ type: 'get_tree', id: this.newId() }, (r) => {
          if (r.command === 'get_tree' && r.success)
            this.openNav('tree', 'Session tree', treeRows(r.data.tree, r.data.leafId))
        })
        return true
      case 'fork':
        this.call({ type: 'get_fork_messages', id: this.newId() }, (r) => {
          if (r.command !== 'get_fork_messages' || !r.success) return
          if (r.data.messages.length) this.openNav('fork', 'Fork from a prompt', forkRows(r.data.messages))
          else this.items.push({ kind: 'notice', text: 'No prompts to fork from yet.' })
        })
        return true
      case 'clone':
        this.afterLoad = 'Cloned the session; this is the copy.'
        this.send({ type: 'clone' })
        return true
      case 'resume':
      case 'sessions':
        this.listingSessions = true
        this.send({ type: 'prompt', message: `/${SESSIONS_COMMAND}` })
        return true
      // As the TUI's /export: HTML unless the path ends in .jsonl.
      case 'export':
        this.send({
          type: /\.jsonl$/i.test(args) ? 'export_jsonl' : 'export_html',
          ...(args ? { outputPath: args } : {}),
        })
        return true
      default:
        return false
    }
  }

  switchModel(provider: string, modelId: string) {
    this.send({ type: 'set_model', provider, modelId, scope: 'session' })
  }

  // The composer becomes the picker's search field; what it held comes back once a pick is made or Escape closes it.
  openPicker(kind: 'model' | 'thinking') {
    const typed = this.input.value()
    if (!pickerOf(typed) && (typed || this.draft === null)) this.draft = typed
    this.setInput(`/${kind} `)
  }

  closePicker() {
    this.setInput(this.draft ?? '')
    this.draft = null
  }

  setInput(text: string) {
    this.input.set_value(text)
    this.input.set_selected_range({ start: text.length, end: text.length })
    this.menuAt = 0
    this.menuDismissed = false
    this.refreshPicker()
    this.input.focus()
  }

  refreshPicker() {
    const kind = pickerOf(this.input.value())?.kind ?? null
    if (kind === this.picker) return
    this.picker = kind
    if (kind === 'model') this.send({ type: 'get_available_models', id: 'models' })
    else if (kind === 'thinking') this.send({ type: 'get_available_thinking_levels', id: 'thinking-levels' })
  }

  pickerRows(): MenuRow[] {
    const picker = this.menuDismissed ? null : pickerOf(this.input.value())
    const pick = (command: Command) => (cx: Context) => {
      this.send(command)
      this.closePicker()
      cx.notify()
    }
    if (picker?.kind === 'model')
      return matchModels(this.models, picker.query)
        .slice(0, 8)
        .map((m) => ({
          label: m.id,
          detail: m.name && m.name !== m.id ? `${m.provider} · ${m.name}` : m.provider,
          current: m.provider === this.provider && m.id === this.model,
          pick: pick({ type: 'set_model', provider: m.provider, modelId: m.id, scope: 'session' }),
        }))
    if (picker?.kind === 'thinking')
      return matchLevels(this.thinkingLevels, picker.query).map((level) => ({
        label: level,
        current: level === this.thinkingLevel,
        pick: pick({ type: 'set_thinking_level', level, scope: 'turn' }),
      }))
    return []
  }

  menuRows(): MenuRow[] {
    const fill = this.fillRows()
    if (fill) return fill
    const commands = this.menu().map((c) => ({
      label: invocation(c),
      detail: c.description,
      pick: (cx: Context) => this.complete(c, cx),
    }))
    return [...this.pickerRows(), ...commands]
  }

  // Rows that fill the composer in: earlier prompts while searching (ctrl-r), else files for an `@path` at the cursor.
  // Null when neither applies.
  fillRows(): MenuRow[] | null {
    const typed = this.input.value()
    const fill = (text: string, cursor: number) => (cx: Context) => {
      this.input.set_value(text)
      this.input.set_selected_range({ start: cursor, end: cursor })
      this.searching = false
      this.menuAt = 0
      cx.notify()
    }
    if (this.searching)
      return searchHistory(this.historyEntries(), typed).map((entry) => ({
        label: entry,
        pick: fill(entry, entry.length),
      }))
    const cursor = this.input.selected_range().end
    const at = this.menuDismissed ? null : atToken(typed, cursor)
    if (!at) return null
    const after = typed.slice(cursor)
    return fileMatches(this.files ?? [], at.query).map((path) => {
      const completion = /^\s/.test(after) ? atCompletion(path).trimEnd() : atCompletion(path)
      const before = typed.slice(0, at.start) + completion
      return { label: path, pick: fill(before + after, before.length) }
    })
  }

  openNav(kind: 'tree' | 'fork' | 'resume', title: string, rows: PickerRow[]) {
    this.messageEdit = null
    this.input.set_value('')
    this.navPicker = {
      kind,
      title,
      rows,
      at: Math.max(
        0,
        rows.findIndex((r) => r.current),
      ),
    }
    this.input.focus()
  }

  navRows(): PickerRow[] {
    return this.navPicker ? filterRows(this.navPicker.rows, this.input.value()) : []
  }

  chooseNav(row: PickerRow | undefined, cx: Context) {
    if (!row || !this.navPicker) return
    const kind = this.navPicker.kind
    this.navPicker = null
    this.input.set_value('')
    // Picking a prompt in the tree moves to just before it and hands its text back to edit, as the TUI's /tree does.
    if (kind === 'tree')
      this.call({ type: 'navigate_tree', id: this.newId(), entryId: row.id }, (r) => {
        this.reload()
        if (r.command === 'navigate_tree' && r.success && r.data.editorText) this.input.set_value(r.data.editorText)
      })
    else if (kind === 'fork')
      this.call({ type: 'fork', id: this.newId(), entryId: row.id }, (r) => {
        if (r.command === 'fork' && r.success && !r.data.cancelled) this.input.set_value(r.data.text)
      })
    else this.send({ type: 'switch_session', sessionPath: row.id })
    cx.notify()
  }

  closeNav(cx: Context) {
    this.navPicker = null
    this.input.set_value('')
    cx.notify()
  }

  navKey(e: KeyEvent, cx: Context) {
    const count = this.navRows().length
    if (!this.navPicker) return
    if (e.key === 'down' && count) this.navPicker.at = (this.navPicker.at + 1) % count
    else if (e.key === 'up' && count) this.navPicker.at = (this.navPicker.at + count - 1) % count
    else if (e.key !== 'escape') return
    cx.stop_propagation()
    if (e.key === 'escape') return this.closeNav(cx)
    cx.notify()
  }

  startEdit(kind: 'user' | 'assistant' | 'label', entryId: string, text: string, cx: Context) {
    this.navPicker = null
    this.messageEdit = { kind, entryId }
    this.input.set_value(text)
    this.input.set_selected_range({ start: text.length, end: text.length })
    this.input.focus()
    cx.notify()
  }

  cancelMessageEdit(cx: Context) {
    this.messageEdit = null
    this.input.set_value('')
    cx.notify()
  }

  // Enter while editing: a prompt is sent again in its new words on a new branch (as the TUI's /tree and resubmit), a
  // reply is replaced in place, a label is set or, left empty, cleared.
  saveEdit(text: string, cx: Context) {
    const { kind, entryId } = this.messageEdit!
    if (!text && kind !== 'label') return
    this.messageEdit = null
    this.input.set_value('')
    if (kind === 'label') {
      this.send(text ? { type: 'set_label', entryId, label: text } : { type: 'set_label', entryId })
      if (text) this.labels.set(entryId, text)
      else this.labels.delete(entryId)
    } else if (kind === 'assistant')
      this.call({ type: 'edit_assistant_message', id: this.newId(), entryId, text }, () => this.reload())
    else this.resend(entryId, text)
    cx.notify()
  }

  // The edited prompt stored in place of the original without asking omo again.
  saveUserEdit(cx: Context) {
    const text = this.input.value().trim()
    if (!text || this.messageEdit?.kind !== 'user') return
    const { entryId } = this.messageEdit
    this.messageEdit = null
    this.input.set_value('')
    this.call({ type: 'edit_user_message', id: this.newId(), entryId, text }, () => this.reload())
    cx.notify()
  }

  // Asks again from a prompt: back to just before it, then the prompt (or its edit) as a new branch. The tree is read
  // before the prompt goes, so the transcript's entries are named before the new turn adds to it.
  resend(entryId: string, text: string) {
    this.call({ type: 'navigate_tree', id: this.newId(), entryId }, () =>
      this.reload(() => {
        this.pinned = true
        this.send({ type: 'prompt', message: text })
      }),
    )
  }

  // What the command menu offers for the text typed so far: only while it is a single /word or $word.
  menu(): SlashCommand[] {
    const typed = this.input.value()
    if (this.menuDismissed || this.navPicker || this.messageEdit || !/^[/$]\S*$/.test(typed)) return []
    const marker = typed[0]
    const query = typed.slice(1).toLowerCase()
    const all = [...BUILTINS, ...this.commands].filter(
      (c) => (c.syntax === 'dollar' ? '$' : '/') === marker && c.name !== SESSIONS_COMMAND,
    )
    const starts = all.filter((c) => c.name.toLowerCase().startsWith(query))
    const contains = all.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(query))
    return [...starts, ...contains].slice(0, 8)
  }

  complete(command: SlashCommand, cx: Context) {
    const text = `${invocation(command)} `
    this.input.set_value(text)
    this.input.set_selected_range({ start: text.length, end: text.length })
    this.menuDismissed = true
    cx.notify()
  }

  menuKey(e: KeyEvent, cx: Context) {
    if (this.navPicker) return this.navKey(e, cx)
    if (this.messageEdit && e.key === 'escape') {
      cx.stop_propagation()
      return this.cancelMessageEdit(cx)
    }
    const items = this.menuRows()
    if (e.keystroke === 'ctrl-r') {
      this.searching = !this.searching
      this.menuAt = 0
    }
    // A picker is open from the moment it takes the composer, before omo's list arrives.
    else if (e.key === 'escape' && this.picker) this.closePicker()
    else if (e.key === 'escape' && this.searching) this.searching = false
    else if (!items.length) return
    else if (e.key === 'down') this.menuAt = (this.menuAt + 1) % items.length
    else if (e.key === 'up') this.menuAt = (this.menuAt + items.length - 1) % items.length
    else if (e.key === 'tab') (items[this.menuAt] ?? items[0]!).pick(cx)
    else if (e.key === 'escape') this.menuDismissed = true
    else return
    cx.stop_propagation()
    cx.notify()
  }

  // Up on the first line and Down on the last step through earlier prompts, as in the TUI; elsewhere they move the
  // cursor.
  browseHistory(e: KeyEvent): boolean {
    const value = this.input.value()
    const { start, end } = this.input.selected_range()
    if (start !== end) return false
    let next: string | null = null
    if (e.keystroke === 'up' && !value.slice(0, start).includes('\n'))
      next = this.history.older(this.historyEntries(), value)
    else if (e.keystroke === 'down' && !value.slice(end).includes('\n'))
      next = this.history.newer(this.historyEntries())
    if (next === null) return false
    this.input.set_value(next)
    this.input.set_selected_range({ start: next.length, end: next.length })
    return true
  }

  // Lists the folder's files when an `@path` starts, and forgets them when it ends, so the next one sees new files.
  followAtToken(cx: Context) {
    const typing = atToken(this.input.value(), this.input.selected_range().end) !== null
    if (!typing) this.files = null
    else if (!this.files) {
      this.files = []
      cx.spawn(async (cx) => {
        try {
          this.files = await listFiles(this.cwd)
        } catch (error) {
          this.items.push({ kind: 'error', text: `Couldn't list files for @: ${errorMessage(error)}` })
        }
        cx.notify()
      })
    }
  }

  // A paste with no text: copied files or an image on the clipboard.
  pasteOther(cx: Context) {
    cx.spawn(async (cx) => {
      try {
        const clipboard = await readClipboard()
        if (clipboard.paths) await this.attachFiles(clipboard.paths)
        else if (clipboard.png) {
          const image = { type: 'image', data: clipboard.png, mimeType: 'image/png' } as const
          this.attachments.push({ name: 'Pasted image', image })
        }
      } catch (error) {
        this.items.push({ kind: 'error', text: `Couldn't paste: ${errorMessage(error)}` })
      }
      cx.notify()
    })
  }

  drop(paths: string[], cx: Context) {
    cx.spawn(async (cx) => {
      try {
        await this.attachFiles(paths)
      } catch (error) {
        this.items.push({ kind: 'error', text: `Couldn't attach: ${errorMessage(error)}` })
      }
      this.input.focus()
      cx.notify()
    })
  }

  // Images go with the next prompt; other files go in the text as their paths, as a terminal pastes a dropped file.
  async attachFiles(paths: string[]) {
    const others: string[] = []
    for (const path of paths) {
      const attachment = await readImage(path)
      if (attachment) this.attachments.push(attachment)
      else others.push(/\s/.test(path) ? `"${path}"` : path)
    }
    if (!others.length) return
    const { start } = this.input.selected_range()
    const spaced = start > 0 && !/\s/.test(this.input.value()[start - 1]!)
    this.input.replace(`${spaced ? ' ' : ''}${others.join(' ')} `)
  }

  composerKey(e: KeyEvent, cx: Context) {
    if (this.navPicker || this.picker || this.searching || e.keystroke === 'ctrl-r' || this.menuRows().length)
      return this.menuKey(e, cx)
    if (e.keystroke === 'escape' && this.editing) this.cancelEdit(cx)
    // History would replace a queued message being edited.
    else if (this.editing || !this.browseHistory(e)) return
    cx.stop_propagation()
    cx.notify()
  }

  // A handler that takes the key stops it; otherwise it carries on to the textarea's own binding.
  arrowKey(key: (typeof ARROWS)[number], cx: Context) {
    cx.propagate()
    const e = { key, keystroke: key, modifiers: {} } as KeyEvent
    if (!this.askKey(e, cx)) this.composerKey(e, cx)
  }

  answer(response: AnswerResponse, cx: Context) {
    const ask = this.ask
    if (!ask) return
    this.send({ type: 'extension_ui_response', id: ask.id, ...response })
    this.settle(ask.id)
    cx.notify()
  }

  // Partial answers are fine: omo tells the model which questions went unanswered. A comment alone answers too.
  submitQuestion(ask: QuestionAsk, cx: Context) {
    const draft = this.drafts.get(ask.id)
    if (!draft || this.ask !== ask) return
    const answers = draftAnswers(draft)
    const comment = draft.comment.trim()
    if (!Object.keys(answers).length && !comment) return
    this.answer(comment ? { answers, comment } : { answers }, cx)
  }

  settle(id: string) {
    this.asks = this.asks.filter((a) => a.id !== id)
    this.opened.delete(id)
    this.drafts.delete(id)
    this.draftEdits.delete(id)
    for (const [key, field] of this.fields)
      if (key.startsWith(`${id}/`)) {
        field.release()
        this.fields.delete(key)
      }
  }

  // A request that holds the turn: anything but an answer-later question.
  blocking(): boolean {
    return this.asks.some((a) => a.method !== 'question' || a.waitForAnswer)
  }

  folded(ask: Ask): boolean {
    return ask.method === 'question' && !ask.waitForAnswer && !this.opened.has(ask.id)
  }

  cycleAsk(step: number) {
    const at = this.asks.indexOf(this.ask!)
    this.shownAsk = this.asks[(at + step + this.asks.length) % this.asks.length]!.id
  }

  // Drafts go to omo once typing pauses: each restarts the question's idle deadline (question_updated), and the
  // bridge replays them after a reload.
  flushProgress() {
    const now = Date.now()
    for (const [id, edited] of this.draftEdits) {
      const draft = this.drafts.get(id)
      if (now - edited < 500 || !draft) continue
      this.draftEdits.delete(id)
      this.send({ type: 'extension_ui_progress', id, answers: draftAnswers(draft), comment: draft.comment })
    }
  }

  // Redraws as the shown question's countdown ticks over.
  tickCountdown(cx: Context) {
    const ask = this.ask
    const shown = ask?.method === 'question' ? countdown(ask.deadlineAtMs - Date.now()) : ''
    if (shown === this.countdownShown) return
    this.countdownShown = shown
    cx.notify()
  }

  // The cards' text boxes, made outside render as GPUI state has to be: a typed answer per question and a comment
  // for each question request, and the editor's text.
  syncFields() {
    for (const ask of this.asks) {
      if (ask.method === 'editor') {
        const editor = this.field(`${ask.id}/editor`, ask.prefill ?? '', '', () => {})
        editor?.set_auto_grow(4, 14)
        // Enter starts a new line here; cmd-enter sends.
        editor?.on('submit', (e, cx) => {
          if (e.secondary) this.answer({ value: editor.value() }, cx)
          else if (!e.shift) editor.replace('\n')
        })
      }
      if (ask.method !== 'question') continue
      const draft = () => this.drafts.get(ask.id)
      const edited = () => this.draftEdits.set(ask.id, Date.now())
      for (const q of ask.questions)
        this.field(`${ask.id}/${q.id}`, draft()?.text[q.id] ?? '', 'Or type your own answer…', (value) => {
          draft()!.text[q.id] = value
          edited()
        })?.on('submit', (e, cx) => {
          if (!e.shift) this.submitQuestion(ask, cx)
        })
      this.field(`${ask.id}/comment`, draft()?.comment ?? '', 'Add a comment (optional)…', (value) => {
        draft()!.comment = value
        edited()
      })?.on('submit', (e, cx) => {
        if (!e.shift) this.submitQuestion(ask, cx)
      })
    }
  }

  field(key: string, value: string, placeholder: string, changed: (value: string) => void) {
    if (this.fields.has(key)) return null
    const state = TextareaState.new({ placeholder, value })
    state.set_auto_grow(1, 6)
    state.on('change', (_e, cx) => {
      changed(state.value())
      cx.notify()
    })
    this.fields.set(key, state)
    return state
  }

  // A pending question wins alt-up over restoring the queue, as in the TUI.
  openAsk(cx: Context) {
    this.opened.add(this.ask!.id)
    cx.notify()
  }

  // The TUI's question keys: alt-down shows the next pending request from an empty composer, alt-up or alt-a opens
  // the shown one, and escape folds an opened answer-later question again. From an empty composer the arrows step
  // through the shown card's choices (Enter picks, in submit) and escape dismisses it. True when the key was taken.
  askKey(e: KeyEvent, cx: Context): boolean {
    const ask = this.ask
    if (!ask || this.editing || this.messageEdit || this.picker || this.navPicker || this.menuRows().length)
      return false
    const mods = e.modifiers
    const alt = mods.alt && !mods.platform && !mods.control
    const bare = !mods.alt && !mods.platform && !mods.control && !mods.shift
    const empty = !this.input.value().trim()
    const count = this.askChoices(ask)
    const step = { up: -1, left: -1, down: 1, right: 1 }[e.key as string]
    if (alt && e.key === 'down' && empty) this.cycleAsk(1)
    else if (alt && (e.key === 'up' || e.key === 'a')) this.opened.add(ask.id)
    else if (e.key === 'escape' && ask.method === 'question' && !ask.waitForAnswer && this.opened.has(ask.id))
      this.opened.delete(ask.id)
    else if (bare && empty && step && count)
      this.askHighlight = { id: ask.id, at: (this.highlighted(ask) + step + count) % count }
    else if (bare && empty && e.key === 'escape' && !this.folded(ask)) this.answer({ cancelled: true }, cx)
    else return false
    cx.stop_propagation()
    cx.notify()
    return true
  }

  // What the arrow keys step through on the shown request: Yes and No, a select's options, or every question's
  // options followed by Submit.
  askChoices(ask: Ask): number {
    if (this.folded(ask)) return 0
    if (ask.method === 'confirm') return 2
    if (ask.method === 'select') return ask.options.length
    if (ask.method === 'question') return ask.questions.reduce((n, q) => n + q.options.length, 0) + 1
    return 0
  }

  highlighted(ask: Ask): number {
    return this.askHighlight?.id === ask.id ? this.askHighlight.at : 0
  }

  // Enter on the highlighted choice does what its click does; picking a single-select option moves on to the next
  // question, then to Submit.
  pickAsk(ask: Ask, cx: Context) {
    const at = this.highlighted(ask)
    if (ask.method === 'confirm') return this.answer({ confirmed: at === 0 }, cx)
    if (ask.method === 'select') return this.answer({ value: ask.options[at]! }, cx)
    if (ask.method !== 'question') return
    let first = 0
    for (const q of ask.questions) {
      const option = q.options[at - first]
      first += q.options.length
      if (!option) continue
      if (this.toggleOption(ask, q, option.label, cx) && !q.multiSelect) this.askHighlight = { id: ask.id, at: first }
      return
    }
    this.submitQuestion(ask, cx)
  }

  // Picks or unpicks an option, as a click on its card does. True when it is now picked.
  toggleOption(ask: QuestionAsk, q: QuestionSpec, label: string, cx: Context): boolean {
    const draft = this.drafts.get(ask.id)
    if (!draft) return false
    const current = draft.picked[q.id] ?? []
    const picked = current.includes(label)
    if (!q.multiSelect) draft.picked[q.id] = picked ? [] : [label]
    else if (picked) draft.picked[q.id] = current.filter((l) => l !== label)
    else draft.picked[q.id] = [...current, label]
    this.draftEdits.set(ask.id, Date.now())
    cx.notify()
    return !picked
  }

  // Read from the last layout, before new rows land. Growing content never moves the offset back, so a smaller one away
  // from the end means the reader scrolled up; shrinking content clamps it back but leaves it at the end.
  trackScroll() {
    const offset = this.scroll.offset().y
    if (this.atEnd()) this.pinned = true
    else if (offset < this.lastOffset) this.pinned = false
    this.lastOffset = offset
  }

  atEnd() {
    return this.scroll.offset().y + this.scroll.viewport_size().height >= this.scroll.content_size().height - 2
  }

  unread() {
    return this.items.length > this.seen
  }

  jumpToLatest(cx: Context) {
    this.pinned = true
    cx.notify()
  }

  // Scrolling back down by hand reads what came in meanwhile. Checked on a tick, not on the wheel: the handle reports
  // the last layout's position, so a wheel event would still see where it scrolled from.
  scrolled(cx: Context) {
    if (this.unread() && this.atEnd()) cx.notify()
    // Rows a screen past the view are left out (rows); a scroll that ran on without a render brings them back.
    else if (Math.abs(this.scroll.offset().y - this.rowsOffset) > this.scroll.viewport_size().height / 2) cx.notify()
  }

  toggle(id: string, cx: Context) {
    if (this.expanded.has(id)) this.expanded.delete(id)
    else this.expanded.add(id)
    cx.notify()
  }

  isOpen(id: string, byDefault: boolean): boolean {
    return byDefault !== this.expanded.has(id)
  }

  // ctrl+o folds or unfolds every tool row and summary at once, ctrl+t every thinking block, as in the TUI.
  toggleAll(kind: 'tools' | 'thinking', cx: Context) {
    const prefixes = kind === 'tools' ? ['tool-', 'summary-'] : ['think-']
    if (kind === 'tools') this.toolsExpanded = !this.toolsExpanded
    else this.thinkingExpanded = !this.thinkingExpanded
    for (const id of this.expanded) if (prefixes.some((p) => id.startsWith(p))) this.expanded.delete(id)
    cx.notify()
  }

  transcriptKey(e: KeyEvent, cx: Context) {
    const action = Object.entries(TRANSCRIPT_KEYS).find(([k]) => chord(k) === chord(e.keystroke))?.[1]
    if (!action) return
    if (action === 'tools' || action === 'thinking') this.toggleAll(action, cx)
    else if (action === 'copy') this.copyLastReply(cx)
    else if (action === 'search' && this.search) this.closeSearch(cx)
    else if (action === 'search') this.openSearch(cx)
    else this.jumpToPrompt(action === 'previous-prompt' ? -1 : 1, cx)
    cx.stop_propagation()
  }

  copyLastReply(cx: Context) {
    const texts = (item: Item | undefined) =>
      item?.kind === 'assistant'
        ? item.blocks.flatMap((b) => (b?.type === 'text' && b.text.trim() ? [b.text.trim()] : []))
        : []
    const text = texts([...this.items].reverse().find((item) => texts(item).length > 0)).join('\n\n')
    if (text) cx.write_to_clipboard(text)
    this.showFlash(text ? 'Copied the last reply' : 'No reply to copy yet', cx)
  }

  showFlash(text: string, cx: Context) {
    this.flash = text
    cx.notify()
    cx.timer.after(2_000, (cx) => {
      if (this.flash !== text) return
      this.flash = null
      cx.notify()
    })
  }

  openSearch(cx: Context) {
    if (!this.search) {
      const search = TextareaState.new({ placeholder: 'Search the transcript' })
      search.set_rows(1)
      search.on('change', (_e, cx) => {
        // One line only: Enter and shift+Enter step through matches.
        if (search.value().includes('\n')) return search.set_value(search.value().replace(/\n/g, ''))
        this.searchAt = null
        this.findMatch(0, cx)
      })
      search.on('submit', (e, cx) => this.findMatch(e.shift ? -1 : 1, cx))
      this.search = search
    }
    this.search.focus()
    cx.notify()
  }

  closeSearch(cx: Context) {
    this.search?.release()
    this.search = null
    this.searchMatches = []
    this.searchAt = null
    this.input.focus()
    cx.notify()
  }

  // Step 0 takes the first match from the top of the view down (the query changed); 1 and -1 step through the rest.
  findMatch(step: -1 | 0 | 1, cx: Context) {
    const matches = this.matchesFor(this.search?.value() ?? '')
    this.searchMatches = matches
    const at = this.searchAt ? matches.indexOf(this.searchAt) : -1
    const top = this.scroll.offset().y
    this.searchAt =
      step === 0 || at < 0
        ? (matches.find((key) => this.rowTop(key) >= top - 1) ?? matches.at(-1) ?? null)
        : matches[(at + step + matches.length) % matches.length]!
    if (this.searchAt) this.reveal(this.searchAt)
    cx.notify()
  }

  matchesFor(query: string): string[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return this.rowKeys.filter((key) => this.rowTexts.get(key)?.().toLowerCase().includes(q))
  }

  // The TUI's ctrl+shift+up and down: to the person's prompt above or below the top of the view.
  jumpToPrompt(direction: -1 | 1, cx: Context) {
    const top = this.scroll.offset().y
    const prompts = this.rowKeys.filter((key) => {
      const [, index] = /^row-(\d+)$/.exec(key) ?? []
      return index !== undefined && this.items[Number(index)]?.kind === 'user'
    })
    const target =
      direction < 0
        ? prompts.reverse().find((key) => this.rowTop(key) < top - 2)
        : prompts.find((key) => this.rowTop(key) > top + 2)
    if (target) this.reveal(target)
    else if (direction > 0) this.pinned = true
    cx.notify()
  }

  rowTop(key: string): number {
    let y = 0
    for (const k of this.rowKeys) {
      if (k === key) return y
      y += this.rowHeights.get(k) ?? 0
    }
    return y
  }

  reveal(key: string) {
    this.revealing = { key, fromEnd: this.rowTop(key) > this.scroll.offset().y }
    this.pinned = false
  }

  // Runs the reveal's next step against the rows this render built.
  revealStep(rowCount: number) {
    const revealing = this.revealing
    const index = revealing ? this.rowIndex.get(revealing.key) : undefined
    if (!revealing || index === undefined) this.revealing = null
    else if (revealing.fromEnd) {
      this.scroll.scroll_to_item(rowCount - 1)
      revealing.fromEnd = false
    } else {
      this.scroll.scroll_to_item(index)
      this.revealing = null
    }
  }

  toggleEvalCells(cx: Context) {
    this.evalOpen = !this.evalOpen
    this.peeked = null
    this.evalError = null
    this.pollEvalCells(true)
    cx.notify()
  }

  // While the panel is open: the list, and the output of the cell being read, every two seconds.
  pollEvalCells(now = false) {
    if (!this.evalOpen || (!now && Date.now() - this.evalPolled < 2_000)) return
    this.evalPolled = Date.now()
    this.send({ type: 'eval_cells.list', id: 'eval-cells' })
    if (this.peeked) this.send({ type: 'eval_cells.peek', id: 'eval-cells-peek', cellId: this.peeked.cellId })
  }

  peekEvalCell(cell: EvalCell, cx: Context) {
    this.peeked = this.peeked?.cellId === cell.cellId ? null : cell
    this.pollEvalCells(true)
    cx.notify()
  }

  stopEvalCell(cell: EvalCell, cx: Context) {
    this.send({ type: 'eval_cells.stop', id: 'eval-cells-stop', cellId: cell.cellId })
    cx.notify()
  }

  evalCellsAnswered(
    msg: Extract<Event, { type: 'response'; command: 'eval_cells.list' | 'eval_cells.peek' | 'eval_cells.stop' }>,
  ) {
    if (!msg.success) {
      if (msg.errorCode === 'eval_cell_not_found') this.peeked = null
      this.evalError =
        msg.errorCode === 'eval_cells_unavailable'
          ? 'This session has no eval tool.'
          : (msg.error ?? `${msg.command} failed`)
      return
    }
    this.evalError = null
    if (msg.command === 'eval_cells.list') return void (this.evalCells = msg.data)
    const cell = msg.data
    if (this.peeked?.cellId === cell.cellId) this.peeked = cell
    this.evalCells = this.evalCells.map((c) => (c.cellId === cell.cellId ? { ...c, state: cell.state } : c))
  }

  render() {
    const t = textColors(theme() as Theme, this.omoTheme)
    font = tabFonts()
    onSelect = (view, selection, cx) => this.select(view, selection, cx)
    currentTheme = t
    const fontKey = `${font.family}|${font.mono}|${font.size}`
    if (this.glyphs.font !== fontKey)
      this.glyphs = { font: fontKey, widths: new Map(), missing: new Set(PREFILL), version: 0, ready: false }
    measured = {
      view: this,
      sizes: this.proseSizes,
      glyphs: this.glyphs.ready ? this.glyphs : null,
      blocks: this.proseBlocks,
      row: 0,
      local: 0,
    }
    this.look = `${fontKey}|${this.glyphs.ready ? this.glyphs.version : ''}|${JSON.stringify(t)}`
    const rows = this.rows(t)
    const now = Date.now()
    const jobs = this.jobs.shown(now)
    this.jobsExpiry = this.jobs.expiry(now)
    const widgets = (below: boolean) =>
      [...this.widgets]
        .filter(([, widget]) => widget.below === below)
        .map(([key, widget]) => widgetBlock(t, key, widget, sized, (command, cx) => this.pickWidgetAction(command, cx)))
    this.trackScroll()
    if (this.revealing) this.pinned = false
    if (this.pinned) {
      this.scroll.scroll_to_item(rows.length - 1)
      this.seen = this.items.length
    }
    this.revealStep(rows.length)
    // Matches follow the transcript as it grows; the one selected stays selected.
    if (this.search) this.searchMatches = this.matchesFor(this.search.value())
    return (
      v_flex()
        .id('omo-tab')
        .size_full()
        .bg(t.background)
        .text_color(t.foreground)
        .font_family(font.family)
        .text_size(font.size)
        .line_height(1.55)
        // A click anywhere in the GUI (not just on the input) gives the input the keyboard, as a terminal pane would.
        // On release, so it lands after Herdr's own handling of the press and after a click or text selection ends.
        .on_mouse_down('left', (e, cx) => this.pressTab(e.position, cx))
        .on_window_mouse_up('left', () => (this.dragging = false))
        .on_mouse_up('left', () => this.input.focus())
        .on_drop((e, cx) => this.drop(e.paths, cx))
        .on_key_down((e, cx) => this.transcriptKey(e, cx))
        .child(
          v_flex()
            .relative()
            .flex_1()
            .min_h_0()
            .child(
              v_flex()
                .id('omo-transcript')
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .track_scroll(this.scroll)
                .on_scroll_wheel((_e, cx) => cx.notify())
                .children(rows),
            )
            .when(this.unread(), (el) => el.child(this.newMessages(t)))
            .when(this.search, (el) => el.child(this.searchBar(t, this.search!)))
            .when(this.glyphs.missing.size > 0, (el) => el.child(this.measureGlyphs())),
        )
        .child(
          column()
            .flex_none()
            .pt(14)
            .pb(14)
            .gap(8)
            .when(this.evalOpen, (el) =>
              el.child(
                evalCellsPanel(t, sized, {
                  cells: this.evalCells,
                  peeked: this.peeked,
                  error: this.evalError,
                  button: (id, label, onClick) => button(t, id, label, 'small', onClick),
                  peek: (cell, cx) => this.peekEvalCell(cell, cx),
                  stop: (cell, cx) => this.stopEvalCell(cell, cx),
                  close: (cx) => this.toggleEvalCells(cx),
                }),
              ),
            )
            .when(this.ask, (el) => el.child(this.question(t, this.ask!)))
            .children(widgets(false))
            .when(jobs, (el) => el.child(jobArea(t, jobs!, sized)))
            .when(this.panel.page, (el) => el.child(this.panel.render(t)))
            .when(this.queued.length > 0, (el) => el.child(queuePanel(t, this.queueActions(), sized)))
            .when(Boolean(this.navPicker), (el) => el.child(this.navPanel(t)))
            .when(Boolean(this.messageEdit), (el) => el.child(this.editBanner(t, this.messageEdit!.kind)))
            .child(this.composer(t))
            .children(widgets(true))
            .child(this.footer(t))
            .when(this.statuses.size > 0, (el) => el.child(statusLine(t, this.statuses, sized))),
        )
    )
  }

  // Each missing glyph drawn 20 times in its face, unseen; its width is a twentieth of the run's. A space is drawn as a
  // no-break space, which fonts give the same width, as a run of plain spaces may not keep its own.
  measureGlyphs() {
    const glyphs = this.glyphs
    return div()
      .absolute()
      .top(0)
      .left(0)
      .opacity(0)
      .children(
        [...glyphs.missing].map((key) => {
          const at = key.indexOf('|')
          const face = key.slice(0, at) as Face
          const glyph = key.slice(at + 1)
          return faced(
            div()
              .id(`omo-glyph-${face}-${glyph.codePointAt(0)}`)
              .absolute()
              .whitespace_nowrap(),
            face,
          )
            .child((glyph === ' ' ? '\u00a0' : glyph).repeat(20))
            .on_size_change((size, cx) => {
              if (glyphs !== this.glyphs || !glyphs.missing.delete(key)) return
              glyphs.widths.set(key, size.width / 20)
              if (glyphs.missing.size) return
              glyphs.version++
              glyphs.ready = true
              cx.notify()
            })
        }),
      )
  }

  searchBar(t: Theme, search: TextareaState) {
    const count = this.searchMatches.length
    const at = this.searchAt ? this.searchMatches.indexOf(this.searchAt) + 1 : 0
    const query = search.value().trim()
    return (
      h_flex()
        .id('omo-search')
        .absolute()
        .top(8)
        .right(16)
        .w(360)
        .pl(10)
        .pr(6)
        .py(4)
        .gap(6)
        .items_center()
        .rounded(10)
        .bg(t.popover)
        .border(1)
        .border_color(t.accent)
        .shadow_md()
        // The tab's own mouse-up hands the keyboard to the composer; a click in here keeps it in the search.
        .on_mouse_up('left', (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => {
          if (e.key !== 'escape') return
          this.closeSearch(cx)
          cx.stop_propagation()
        })
        .child(div().flex_1().min_w_0().child(Textarea.new(search)))
        .child(
          div()
            .flex_none()
            .text_size(sized(11.5))
            .text_color(t.dim)
            .child(count ? `${at}/${count}` : query ? 'No matches' : ''),
        )
        .child(button(t, 'omo-search-prev', '↑', 'small', (_e, cx) => this.findMatch(-1, cx)))
        .child(button(t, 'omo-search-next', '↓', 'small', (_e, cx) => this.findMatch(1, cx)))
        .child(button(t, 'omo-search-close', '✕', 'small', (_e, cx) => this.closeSearch(cx)))
    )
  }

  newMessages(t: Theme) {
    return h_flex()
      .absolute()
      .bottom(12)
      .left(0)
      .right(0)
      .justify_center()
      .child(
        h_flex()
          .id('omo-new-messages')
          .h(28)
          .px(12)
          .gap(6)
          .items_center()
          .rounded_full()
          .bg(t.accent)
          .text_color(t.accent_foreground)
          .text_size(sized(12))
          .font_medium()
          .shadow_md()
          .cursor_pointer()
          .hover((s) => s.opacity(0.85))
          .on_click((_e, cx) => this.jumpToLatest(cx))
          .child('↓ New messages'),
      )
  }

  // One row per transcript entry, except that consecutive tool calls share one card.
  rows(t: Theme): Element[] {
    if (!this.items.length) return [this.empty(t)]
    const rows: Element[] = []
    // Only rows within a screen of the view are built; the rest keep their measured height as an empty spacer, so the
    // scroll position holds. A spacer must match the row exactly or the content shifts and rows at the window's edge
    // flip between the two, so a row whose prose hasn't drawn its final lines yet (pendingProse) is never left out:
    // its measured height isn't its size. Past a row never measured, positions are unknown, so nothing after it is
    // left out. A width change remeasures every row. Offsets are logical px, sizes window px.
    const zoom = (settings().zoom as number | undefined) ?? 1
    const offset = this.scroll.offset().y
    const viewport = this.scroll.viewport_size()
    const pending = [...this.pendingProse]
    if (Math.abs(viewport.width - this.rowsWidth) >= 0.5) this.rowHeights.clear()
    this.rowsWidth = viewport.width
    this.rowsOffset = offset
    let y = 0
    let positioned = true
    this.rowKeys = []
    this.rowIndex.clear()
    this.rowTexts.clear()
    // hover: the message (entry id) a pointer over the row shows the actions of.
    const place = (
      key: string,
      number: number,
      text: () => string,
      build: () => NativeElement | null,
      retained = false,
      hover?: string,
    ) => {
      this.rowKeys.push(key)
      this.rowIndex.set(key, rows.length)
      this.rowTexts.set(key, text)
      const height = this.rowHeights.get(key)
      const prose = `md-${key.slice('row-'.length)}`
      const settled = !pending.some((id) => id === prose || id.startsWith(`${prose}-`))
      const away = height !== undefined && (y + height < offset - viewport.height || y > offset + 2 * viewport.height)
      if (positioned && settled && away) {
        // flex_none: in the transcript's flex column an empty element would shrink away to nothing.
        rows.push(div().flex_none().h(height!))
        y += height!
        return
      }
      if (height === undefined) positioned = false
      measured.row = number
      measured.local = 0
      // A retained block keeps the lines it registered when it last rendered.
      if (!retained)
        for (const block of this.proseBlocks.keys())
          if (Math.floor(block / 1000) === number) this.proseBlocks.delete(block)
      const row = build()
      if (!row) return
      rows.push(
        row
          .id(key)
          .when(key === this.searchAt, (el) => el.bg(tint(t.accent, '18')))
          .on_size_change((size) => this.rowHeights.set(key, size.height / zoom))
          .when(Boolean(hover), (el) => el.on_hover((over, cx) => this.hover(hover!, over, cx))),
      )
      y += height ?? 0
    }
    // A reply's actions go after its last part.
    const lastPart = new Map<string, number>()
    this.items.forEach((item, i) => {
      if (item.kind === 'assistant' && item.entryId) lastPart.set(item.entryId, i)
    })
    let tools: Tool[] = []
    let toolsAt = 0
    const flush = () => {
      const group = tools
      if (group.length)
        place(
          `row-tools-${toolsAt}`,
          rowNumber(toolsAt),
          () => group.map(rowText).join('\n'),
          () =>
            column()
              .pt(12)
              .child(this.toolGroup(t, group, toolsAt)),
        )
      tools = []
    }
    this.items.forEach((item, i) => {
      if (item.kind === 'tool') {
        if (!tools.length) toolsAt = i
        return tools.push(item)
      }
      flush()
      // A reply's blocks are rows of their own, so a long reply is left out by the screenful too.
      if (item.kind === 'assistant') {
        const lastText = item.blocks.map((b) => b?.type).lastIndexOf('text')
        // The first block's gap is the reply's, by position, so a block left out doesn't change the next one's height.
        let first = true
        const gap = () => {
          const pt = first ? (i === 0 ? 24 : 16) : 10
          first = false
          return () => column().pt(pt)
        }
        item.blocks.forEach((block, b) => {
          if (!block?.text.trim()) return
          if (block.type === 'thinking') {
            const row = gap()
            return place(
              `row-${i}-${b}`,
              rowNumber(i, b),
              () => block.text,
              () => row().child(this.thinking(t, block, `think-${i}-${b}`)),
              false,
              item.entryId,
            )
          }
          const id = `md-${i}-${b}`
          const parsed = this.parsedMarkdown(id, block.text)
          const streaming = item === this.assistant
          parsed.forEach((md, k) => {
            const key = `row-${i}-${b}-${k}`
            const row = gap()
            const retained = this.retained.get(key)
            const number = rowNumber(i, b, k)
            const tail = streaming && b === lastText && k === parsed.length - 1
            // Blocks of a finished reply don't change, so only the streaming one's are compared.
            const props = () => ({ id: `${id}-${k}`, row: number, block: md, json: JSON.stringify(md) })
            if (retained && streaming && (tail || retained.props.json !== JSON.stringify(md)))
              this.toRetain.set(key, tail ? null : props())
            const drawn = retained && !tail ? retained.entity : null
            place(
              key,
              number,
              () => markdownText(md),
              () => {
                if (!retained && !tail) this.retain(key, props)
                return row().child(drawn ?? markdownBlock(t, `${id}-${k}`, md))
              },
              Boolean(drawn),
              item.entryId,
            )
          })
          // A streaming reply's text can split into fewer blocks than it had a moment ago.
          if (streaming)
            for (const key of this.retained.keys())
              if (key.startsWith(`row-${i}-${b}-`) && Number(key.slice(`row-${i}-${b}-`.length)) >= parsed.length)
                this.toRetain.set(key, null)
        })
        const entryId = item.entryId
        if (entryId && lastPart.get(entryId) === i && item !== this.assistant && this.entryText(entryId))
          place(
            `row-${i}-actions`,
            rowNumber(i, 99),
            () => '',
            () =>
              column()
                .pt(6)
                .child(this.messageActions(t, 'assistant', entryId)),
            false,
            entryId,
          )
        return
      }
      place(
        `row-${i}`,
        rowNumber(i),
        () => rowText(item),
        () => {
          const row = this.item(t, item, i)
          return (
            row &&
            column()
              .pt(i === 0 ? 24 : 16)
              .child(row)
          )
        },
        false,
        item.kind === 'user' ? item.entryId : undefined,
      )
    })
    flush()
    if ((this.busy || this.compacting) && !this.blocking() && !this.streamingText())
      rows.push(
        column()
          .pt(14)
          .child(working(t, this.activity() ?? 'Working…')),
      )
    rows.push(div().h(24))
    return rows
  }

  hover(entryId: string, over: boolean, cx: Context) {
    if (over) this.hovered = entryId
    else if (this.hovered === entryId) this.hovered = null
    cx.notify()
  }

  entryText(entryId: string): string {
    return messageText(this.messages.find((items) => items[0]?.entryId === entryId) ?? [])
  }

  // A message's label, and what can be done with it while the pointer is over it. The actions keep their room when
  // hidden, so the transcript doesn't shift as the pointer moves.
  messageActions(t: Theme, kind: 'user' | 'assistant', entryId: string) {
    const label = this.labels.get(entryId)
    const shown = this.hovered === entryId && !this.busy && Boolean(this.socket)
    const action = (name: string, run: (cx: Context) => void) =>
      div()
        .id(`omo-${name.toLowerCase()}-${entryId}`)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          if (this.hovered === entryId) run(cx)
        })
        .child(name)
    const actions =
      kind === 'user'
        ? [
            action('Edit', (cx) => this.startEdit('user', entryId, this.entryText(entryId), cx)),
            action('Retry', (cx) => {
              this.resend(entryId, this.entryText(entryId))
              cx.notify()
            }),
            action('Fork', (cx) => {
              this.call({ type: 'fork', id: this.newId(), entryId }, (r) => {
                if (r.command === 'fork' && r.success && !r.data.cancelled) this.input.set_value(r.data.text)
              })
              cx.notify()
            }),
          ]
        : [action('Edit', (cx) => this.startEdit('assistant', entryId, this.entryText(entryId), cx))]
    actions.push(action('Label', (cx) => this.startEdit('label', entryId, label ?? '', cx)))
    // The label sits on the message's own edge: right under a prompt, left under a reply.
    const chip = label ? [labelChip(t, label)] : []
    const row = h_flex()
      .gap(10)
      .opacity(shown ? 1 : 0)
      .children(actions)
    return h_flex()
      .gap(10)
      .items_center()
      .text_size(sized(11))
      .text_color(t.dim)
      .children(kind === 'user' ? [row, ...chip] : [...chip, row])
  }

  navPanel(t: Theme) {
    const picker = this.navPicker!
    const rows = this.navRows()
    const at = Math.min(picker.at, rows.length - 1)
    // A window of rows around the highlighted one: a long session's tree has thousands.
    const start = Math.max(0, Math.min(at - 6, rows.length - PICKER_ROWS))
    const selected = rows[at]
    return v_flex()
      .id('omo-picker')
      .rounded(12)
      .bg(t.surface)
      .border(1)
      .border_color(t.accent)
      .overflow_hidden()
      .child(
        h_flex()
          .px(16)
          .pt(12)
          .pb(6)
          .gap(10)
          .child(div().text_size(sized(11)).font_semibold().text_color(t.accent_text).child(picker.title.toUpperCase()))
          .child(div().flex_1())
          .child(div().text_size(sized(11)).text_color(t.dim).child('type to filter · ↑↓ · ⏎ select · esc')),
      )
      .child(
        v_flex()
          .px(6)
          .pb(6)
          .when(!rows.length, (el) => el.child(div().px(10).py(6).text_color(t.dim).child('Nothing matches.')))
          .children(
            rows.slice(start, start + PICKER_ROWS).map((row, n) =>
              h_flex()
                .id(`omo-pick-${start + n}`)
                .h(28)
                .pl(10 + row.depth * 16)
                .pr(10)
                .gap(8)
                .items_center()
                .rounded(6)
                .min_w_0()
                .cursor_pointer()
                .when(start + n === at, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.chooseNav(row, cx))
                .child(
                  div()
                    .w(10)
                    .flex_none()
                    .text_color(row.current ? t.accent_text : t.dim)
                    .child(row.current ? '●' : row.active ? '•' : ''),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_size(sized(12.5))
                    .text_color(row.active || picker.kind !== 'tree' ? t.foreground : t.muted)
                    .child(row.text),
                )
                .when(Boolean(row.label), (el) => el.child(labelChip(t, row.label!)))
                .when(Boolean(row.detail), (el) =>
                  el.child(div().flex_none().text_size(sized(11)).text_color(t.dim).child(row.detail!)),
                ),
            ),
          ),
      )
      .child(
        h_flex()
          .px(16)
          .py(10)
          .gap(8)
          .border_t(1)
          .border_color(t.border)
          .when(picker.kind === 'tree' && Boolean(selected), (el) =>
            el.child(
              button(t, 'omo-pick-label', 'Label', 'small', (_e, cx) =>
                this.startEdit('label', selected!.id, selected!.label ?? '', cx),
              ),
            ),
          )
          .child(button(t, 'omo-pick-cancel', 'Cancel', 'small', (_e, cx) => this.closeNav(cx))),
      )
  }

  editBanner(t: Theme, kind: 'user' | 'assistant' | 'label') {
    const title = {
      user: 'Editing your prompt: ⏎ sends it again as a new branch',
      assistant: "Editing omo's reply: ⏎ replaces it",
      label: 'Label for this message: ⏎ sets it, empty clears it',
    }[kind]
    return h_flex()
      .px(4)
      .gap(8)
      .items_center()
      .text_size(sized(11.5))
      .text_color(t.accent_text)
      .child(div().flex_1().min_w_0().truncate().child(title))
      .when(kind === 'user', (el) =>
        el.child(button(t, 'omo-edit-save', 'Save without sending', 'small', (_e, cx) => this.saveUserEdit(cx))),
      )
      .child(button(t, 'omo-edit-cancel', 'Cancel', 'small', (_e, cx) => this.cancelMessageEdit(cx)))
  }

  streamingText() {
    return this.assistant?.blocks.some((b) => b?.type === 'text' && b.text.length > 0) ?? false
  }

  empty(t: Theme) {
    return v_flex()
      .size_full()
      .min_h(240)
      .items_center()
      .justify_center()
      .gap(6)
      .child(div().text_size(sized(22)).font_semibold().child('omo'))
      .child(div().text_color(t.muted).child(this.cwd.replace(home(), '~')))
      .child(div().pt(6).text_color(t.dim).text_size(sized(12)).child('Ask anything to start.'))
  }

  item(t: Theme, item: Exclude<Item, Tool | { kind: 'assistant' }>, i: number): Element | null {
    switch (item.kind) {
      case 'user':
        return v_flex()
          .items_end()
          .gap(4)
          .child(
            v_flex()
              .max_w(560)
              .min_w_0()
              .px(14)
              .py(9)
              .gap(4)
              .rounded(14)
              .bg(t.raised)
              .when(Boolean(item.text), (el) => el.child(plain(`user-${i}`, item.text)))
              .when(Boolean(item.images), (el) =>
                el.child(
                  div()
                    .text_size(sized(12))
                    .text_color(t.muted)
                    .child(item.images === 1 ? '▣ 1 image' : `▣ ${item.images} images`),
                ),
              ),
          )
          .when(Boolean(item.entryId), (el) => el.child(this.messageActions(t, 'user', item.entryId!)))
      case 'bash':
        return this.bash(t, item, i)
      case 'error':
      case 'warning': {
        const color = item.kind === 'error' ? t.error : t.warning
        return h_flex()
          .gap(8)
          .px(12)
          .py(9)
          .rounded(10)
          .bg(tint(color))
          .border(1)
          .border_color(tint(color, '55'))
          .child(div().flex_none().text_color(color).child('!'))
          .child(
            div()
              .flex_1()
              .min_w_0()
              .child(plain(`${item.kind}-${i}`, item.text)),
          )
      }
      case 'notice':
        return div()
          .text_color(t.dim)
          .text_size(sized(12))
          .child(plain(`notice-${i}`, item.text))
      case 'summary': {
        const id = `summary-${i}`
        const open = this.isOpen(id, this.toolsExpanded)
        return v_flex()
          .id(id)
          .gap(6)
          .px(12)
          .py(8)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .text_size(sized(12))
          .child(
            h_flex()
              .id(`${id}-toggle`)
              .gap(6)
              .items_center()
              .cursor_pointer()
              .on_click((_e, cx) => this.toggle(id, cx))
              .child(
                div()
                  .w(10)
                  .text_color(t.dim)
                  .child(open ? '▾' : '▸'),
              )
              .child(div().font_medium().text_color(t.custom_label).child(item.label)),
          )
          .when(open, (el) =>
            el.child(selectable(`${id}-text`, TextView.markdown(`${id}-text`, item.text).raw_html(false))),
          )
      }
      // The skills a prompt invoked, as the chips the TUI shows above it.
      case 'skill':
        return h_flex()
          .justify_end()
          .gap(6)
          .flex_wrap()
          .children(
            item.names.map((name) =>
              h_flex()
                .h(22)
                .px(8)
                .gap(6)
                .items_center()
                .rounded(6)
                .border(1)
                .border_color(t.accent)
                .text_size(sized(11.5))
                .child(div().font_semibold().text_color(t.accent_text).child('skill'))
                .child(div().child(name)),
            ),
          )
    }
  }

  // A `!cmd` run as the TUI shows one: the command, its output as it streams, and how it ended.
  bash(t: Theme, item: Bash, i: number) {
    const failed = Boolean(item.error) || item.result?.cancelled || (item.result?.exitCode ?? 0) !== 0
    const [mark, color] = !item.done ? ['○', t.working] : failed ? ['✕', t.error] : ['✓', t.success]
    const ending = item.error
      ? item.error
      : item.result?.cancelled
        ? 'Cancelled'
        : item.result?.exitCode
          ? `Exit ${item.result.exitCode}`
          : ''
    const notes = [ending, item.excluded ? 'Not sent to omo' : ''].filter(Boolean).join(' · ')
    const output = item.output.replace(/\s+$/, '')
    return v_flex()
      .id(`bash-${i}`)
      .min_w_0()
      .rounded(10)
      .border(1)
      .border_color(t.border)
      .bg(t.surface)
      .overflow_hidden()
      .child(
        h_flex()
          .h(32)
          .px(12)
          .gap(10)
          .items_center()
          .min_w_0()
          .child(div().w(12).flex_none().text_size(sized(12)).text_color(color).child(mark))
          .child(
            div()
              .flex_none()
              .text_size(sized(12))
              .font_medium()
              .text_color(t.tool_title)
              .child(item.excluded ? '!!' : '!'),
          )
          .child(div().flex_1().min_w_0().truncate().text_size(sized(12)).child(item.command.split('\n')[0]!))
          .when(Boolean(notes), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(sized(11))
                .text_color(failed ? t.error : t.dim)
                .child(notes),
            ),
          ),
      )
      .when(Boolean(output), (el) =>
        el.child(
          div()
            .id(`bash-${i}-output`)
            .max_h(260)
            .overflow_y_scroll()
            .px(12)
            .py(10)
            .bg(t.canvas)
            .border_t(1)
            .border_color(t.border)
            .text_color(t.tool_output)
            .text_size(sized(12))
            .line_height(1.45)
            // The tail, as a terminal leaves it on screen.
            .child(plain(`bash-${i}-output-text`, output.slice(-8000))),
        ),
      )
      .when(Boolean(item.result?.truncated), (el) =>
        el.child(
          div()
            .px(12)
            .py(6)
            .border_t(1)
            .border_color(t.border)
            .text_size(sized(11))
            .text_color(t.dim)
            .child(plain(`bash-${i}-full`, `Output truncated. Full output: ${item.result!.fullOutputPath ?? ''}`)),
        ),
      )
  }

  thinking(t: Theme, block: Block, id: string) {
    const open = this.isOpen(id, this.thinkingExpanded)
    return v_flex()
      .id(id)
      .gap(6)
      .text_color(t.thinking)
      .text_size(sized(12))
      .child(
        h_flex()
          .id(`${id}-toggle`)
          .gap(6)
          .items_center()
          .cursor_pointer()
          .hover((s) => s.text_color(t.muted))
          .on_click((_e, cx) => this.toggle(id, cx))
          .child(
            div()
              .w(10)
              .child(open ? '▾' : '▸'),
          )
          .child(div().child('Thinking')),
      )
      .when(open, (el) =>
        el.child(
          div()
            .ml(4)
            .pl(12)
            .border_l(2)
            .border_color(t.border)
            .child(plain(`${id}-text`, block.text.trim())),
        ),
      )
  }

  toolGroup(t: Theme, tools: Tool[], key: number) {
    return v_flex()
      .id(`tools-${key}`)
      .min_w_0()
      .rounded(10)
      .border(1)
      .border_color(t.border)
      .bg(t.surface)
      .overflow_hidden()
      .children(tools.map((tool, i) => this.tool(t, tool, i > 0)))
  }

  tool(t: Theme, tool: Tool, divided: boolean) {
    const id = `tool-${tool.id}`
    const body = toolBody(tool.name, tool.args, tool.result, tool.details)
    const expandable = Boolean(body || tool.images?.length)
    // A todo list shows its tasks, and a running tool its output as it streams, unless folded.
    const open =
      expandable &&
      this.isOpen(id, this.toolsExpanded || body?.kind === 'todo' || (!tool.done && body?.kind === 'text'))
    const [mark, color] = !tool.done ? ['○', t.working] : tool.error ? ['✕', t.error] : ['✓', t.success]
    return v_flex()
      .id(id)
      .min_w_0()
      .when(divided, (el) => el.border_t(1).border_color(t.border))
      .child(
        h_flex()
          .id(`${id}-row`)
          .h(32)
          .px(12)
          .gap(10)
          .items_center()
          .min_w_0()
          .when(expandable, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.toggle(id, cx)),
          )
          .child(div().w(12).flex_none().text_size(sized(12)).text_color(color).child(mark))
          .child(div().flex_none().text_size(sized(12)).font_medium().text_color(t.tool_title).child(tool.name))
          .child(div().flex_1().min_w_0().truncate().text_color(t.muted).text_size(sized(12)).child(summarize(tool)))
          .when(expandable, (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(sized(11))
                .text_color(t.dim)
                .child(open ? '▾' : '▸'),
            ),
          ),
      )
      .when(open, (el) =>
        el.child(
          v_flex()
            .id(`${id}-result`)
            .max_h(body?.kind === 'text' ? 260 : 420)
            .overflow_y_scroll()
            .bg(t.canvas)
            .border_t(1)
            .border_color(t.border)
            .text_color(t.tool_output)
            .font_family(font.mono)
            .when(body, (el) => el.child(this.toolBodyView(t, id, tool, body!)))
            .children((tool.images ?? []).map((_image, n) => this.toolImage(t, `${tool.id}-${n}`))),
        ),
      )
  }

  toolBodyView(t: Theme, id: string, tool: Tool, body: ToolBody) {
    switch (body.kind) {
      case 'diff':
        return diffView(t, sized, body.lines)
      case 'todo':
        return todoView(t, sized, body.phases)
      case 'text':
        // Streaming output grows at its end, which is what to watch; a finished one reads from the start.
        return div()
          .px(12)
          .py(10)
          .text_size(sized(12))
          .line_height(1.45)
          .child(plain(`${id}-result-text`, tool.done ? body.text.slice(0, 8000) : body.text.slice(-8000)))
    }
  }

  toolImage(t: Theme, key: string) {
    const media = this.media.get(key)
    // image() has no size of its own, so it's drawn at the picture's, scaled down to fit.
    const scale = media ? Math.min(1, 480 / media.width, 360 / media.height) : 1
    return div()
      .px(12)
      .py(10)
      .child(
        media
          ? image(media.path)
              .w(media.width * scale)
              .h(media.height * scale)
          : div()
              .text_size(sized(12))
              .text_color(t.dim)
              .child(media === null ? 'Loading image…' : 'Image unavailable'),
      )
  }

  question(t: Theme, ask: Ask) {
    const aside = this.askAside(t, ask)
    const at = this.highlighted(ask)
    switch (ask.method) {
      case 'confirm':
        return askPanel(
          t,
          [
            div().font_semibold().child(plain('omo-ask-title', ask.title)),
            div().text_color(t.muted).child(plain('omo-ask-message', ask.message)),
          ],
          [
            button(t, 'omo-yes', 'Yes', 'primary', (_e, cx) => this.answer({ confirmed: true }, cx), at === 0),
            button(t, 'omo-no', 'No', 'plain', (_e, cx) => this.answer({ confirmed: false }, cx), at === 1),
            div().flex_1(),
            keyHint(t, '←→ choose · ⏎ pick · esc dismiss'),
          ],
          { aside },
        )
      case 'select':
        if (ask.toolCallId) return this.permission(t, ask, aside, at)
        return askPanel(
          t,
          [
            div().font_semibold().child(plain('omo-ask-title', ask.title)),
            v_flex()
              .gap(6)
              .children(
                ask.options.map((option, o) =>
                  optionCard(t, `omo-opt-${o}`, o, option, undefined, false, false, at === o).on_click((_e, cx) =>
                    this.answer({ value: option }, cx),
                  ),
                ),
              ),
          ],
          [
            button(t, 'omo-dismiss', 'Dismiss', 'plain', (_e, cx) => this.answer({ cancelled: true }, cx)),
            div().flex_1(),
            keyHint(t, '↑↓ choose · ⏎ pick · esc dismiss'),
          ],
          { aside },
        )
      case 'input':
        return askPanel(
          t,
          [
            div().font_semibold().child(plain('omo-ask-title', ask.title)),
            div().text_color(t.muted).child('Type the answer below and press Enter.'),
          ],
          [button(t, 'omo-dismiss', 'Dismiss', 'plain', (_e, cx) => this.answer({ cancelled: true }, cx))],
          { aside },
        )
      case 'editor': {
        const editor = this.fields.get(`${ask.id}/editor`)
        return askPanel(
          t,
          [div().font_semibold().child(plain('omo-ask-title', ask.title)), ...(editor ? [fieldBox(t, editor)] : [])],
          [
            button(t, 'omo-editor-submit', 'Submit', 'primary', (_e, cx) =>
              this.answer({ value: editor?.value() ?? ask.prefill ?? '' }, cx),
            ),
            button(t, 'omo-dismiss', 'Cancel', 'plain', (_e, cx) => this.answer({ cancelled: true }, cx)),
            div().flex_1(),
            div().text_size(sized(11)).text_color(t.dim).child('⌘⏎ submit'),
          ],
          { aside },
        )
      }
      case 'question':
        return this.folded(ask) ? this.foldedQuestion(t, ask, aside) : this.questionCard(t, ask, aside)
    }
  }

  queueActions() {
    return {
      queued: this.queued,
      editing: this.editing?.input.queuedId ?? null,
      steeringMode: this.steeringMode,
      followUpMode: this.followUpMode,
      edit: (input: QueuedInput, cx: Context) => this.editQueued(input, cx),
      cancelEdit: (cx: Context) => this.cancelEdit(cx),
      remove: (input: QueuedInput, cx: Context) => this.removeQueued(input, cx),
      restore: (cx: Context) => this.restoreQueue(cx),
      toggleMode: (kind: 'steer' | 'followUp', cx: Context) => this.toggleQueueMode(kind, cx),
    }
  }

  // The shown request's countdown, and `+N more` to cycle through the rest.
  askAside(t: Theme, ask: Ask) {
    const more = this.asks.length - 1
    return h_flex()
      .flex_none()
      .gap(10)
      .items_center()
      .text_size(sized(11))
      .text_color(t.dim)
      .when(ask.method === 'question', (el) =>
        el.child(div().child(`${countdown((ask as QuestionAsk).deadlineAtMs - Date.now())} left`)),
      )
      .when(more > 0, (el) =>
        el.child(
          div()
            .id('omo-ask-more')
            .cursor_pointer()
            .text_color(t.accent_text)
            .hover((s) => s.opacity(0.8))
            .child(`+${more} more`)
            .on_click((_e, cx) => {
              this.cycleAsk(1)
              cx.stop_propagation()
              cx.notify()
            }),
        ),
      )
  }

  // A permission prompt for a tool call: what is asked for, by which call, and its choices as buttons.
  permission(t: Theme, ask: Extract<Ask, { method: 'select' }>, aside: Element, at: number) {
    const { permission, details } = permissionParts(ask.title)
    const tool = this.tools.get(ask.toolCallId!)
    return askPanel(
      t,
      [
        h_flex()
          .gap(10)
          .items_center()
          .min_w_0()
          .child(div().flex_none().font_semibold().child(permission))
          .when(tool, (el) =>
            el.child(
              div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_size(sized(12))
                .text_color(t.muted)
                .child(`${tool!.name} · ${summarize(tool!)}`),
            ),
          ),
        ...(details
          ? [
              div()
                .px(10)
                .py(8)
                .rounded(8)
                .bg(t.canvas)
                .text_size(sized(12))
                .text_color(t.muted)
                .child(plain('omo-permission-details', details)),
            ]
          : []),
      ],
      [
        ...ask.options.map((option, o) =>
          button(
            t,
            `omo-permission-${o}`,
            option,
            o === 0 ? 'primary' : 'plain',
            (_e, cx) => this.answer({ value: option }, cx),
            at === o,
          ),
        ),
        div().flex_1(),
        keyHint(t, '←→ choose · ⏎ pick · esc dismiss'),
      ],
      { label: 'PERMISSION REQUIRED', border: t.blocked, aside },
    )
  }

  foldedQuestion(t: Theme, ask: QuestionAsk, aside: Element) {
    const first = ask.questions[0]
    const others = ask.questions.length - 1
    return h_flex()
      .id('omo-question')
      .gap(10)
      .items_center()
      .min_w_0()
      .px(14)
      .py(10)
      .rounded(12)
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => {
        this.opened.add(ask.id)
        cx.notify()
      })
      .child(div().flex_none().text_size(sized(11)).font_semibold().text_color(t.accent_text).child('ANSWER LATER'))
      .child(
        div()
          .flex_none()
          .font_medium()
          .child(first?.header ?? ''),
      )
      .child(
        div()
          .flex_1()
          .min_w_0()
          .truncate()
          .text_color(t.muted)
          .child(`${first?.question ?? ''}${others > 0 ? ` (+${others} more)` : ''}`),
      )
      .child(aside)
      .child(div().flex_none().text_size(sized(11)).text_color(t.dim).child('⌥↑ open'))
  }

  questionCard(t: Theme, ask: QuestionAsk, aside: Element) {
    const draft = this.drafts.get(ask.id) ?? draftFrom()
    const answered = Object.keys(draftAnswers(draft)).length
    const ready = answered > 0 || draft.comment.trim().length > 0
    const comment = this.fields.get(`${ask.id}/comment`)
    const at = this.highlighted(ask)
    let first = 0
    return askPanel(
      t,
      [
        ...ask.questions.map((q, qi) => {
          const start = first
          first += q.options.length
          const current = draft.picked[q.id] ?? []
          const own = this.fields.get(`${ask.id}/${q.id}`)
          return v_flex()
            .gap(8)
            .child(
              div()
                .text_size(sized(11))
                .font_semibold()
                .text_color(t.dim)
                .child(q.multiSelect ? `${q.header.toUpperCase()} · PICK ANY` : q.header.toUpperCase()),
            )
            .child(div().child(plain(`omo-q-${qi}-text`, q.question)))
            .child(
              v_flex()
                .gap(6)
                .children(
                  q.options.map((option, o) => {
                    const picked = current.includes(option.label)
                    return optionCard(
                      t,
                      `omo-q-${qi}-${o}`,
                      o,
                      option.label,
                      option.description,
                      picked,
                      current.length > 0,
                      at === start + o,
                    ).on_click((_e, cx) => this.toggleOption(ask, q, option.label, cx))
                  }),
                ),
            )
            .when(own, (el) => el.child(fieldBox(t, own!)))
        }),
        ...(comment ? [fieldBox(t, comment)] : []),
      ],
      [
        button(
          t,
          'omo-answer',
          'Submit',
          ready ? 'primary' : 'disabled',
          (_e, cx) => this.submitQuestion(ask, cx),
          at === first,
        ),
        button(t, 'omo-dismiss', 'Dismiss', 'plain', (_e, cx) => this.answer({ cancelled: true }, cx)),
        ...(ask.waitForAnswer
          ? []
          : [
              button(t, 'omo-later', 'Later', 'plain', (_e, cx) => {
                this.opened.delete(ask.id)
                cx.notify()
              }),
            ]),
        div().flex_1(),
        div()
          .text_size(sized(11))
          .text_color(t.dim)
          .child(ready && answered < ask.questions.length ? `${ask.questions.length - answered} left unanswered` : ''),
        keyHint(t, '↑↓ choose · ⏎ pick · esc dismiss'),
      ],
      { label: ask.waitForAnswer ? 'OMO IS ASKING' : 'OMO ASKS · ANSWER WHEN READY', aside },
    )
  }

  composer(t: Theme) {
    const items = this.menuRows()
    const composer = this.modelKeys.reduce(
      (el, k) => el.on_action(modelAction(k), (_e, cx) => this.modelKey(k, cx)),
      this.herdrKeys.reduce(
        (el, k) => el.on_action(keyAction(k), (_e, cx) => this.herdrKey(k, cx)),
        v_flex()
          .key_context('OmoComposer')
          .on_action(keyAction(COPY), (_e, cx) => this.copy(cx))
          .on_action('omo_follow_up', (_e, cx) => this.submit(cx, true))
          .on_action('omo_up', (_e, cx) => this.arrowKey('up', cx))
          .on_action('omo_down', (_e, cx) => this.arrowKey('down', cx))
          .on_action('omo_left', (_e, cx) => this.arrowKey('left', cx))
          .on_action('omo_right', (_e, cx) => this.arrowKey('right', cx))
          .on_action('omo_dequeue', (_e, cx) => (this.ask ? this.openAsk(cx) : this.restoreQueue(cx))),
      ),
    )
    return composer
      .gap(6)
      .on_key_down((e, cx) => {
        if (!this.askKey(e, cx)) this.composerKey(e, cx)
      })
      .when(items.length > 0 || this.searching, (el) => el.child(this.commandMenu(t, items)))
      .when(this.attachments.length > 0, (el) => el.child(this.attachmentRow(t)))
      .child(this.inputBox(t))
  }

  commandMenu(t: Theme, items: MenuRow[]) {
    const at = Math.min(this.menuAt, items.length - 1)
    return v_flex()
      .id('omo-commands')
      .p(4)
      .rounded(10)
      .bg(t.popover)
      .border(1)
      .border_color(t.border)
      .when(this.searching, (el) =>
        el.child(
          div()
            .px(10)
            .py(4)
            .text_size(sized(11))
            .text_color(t.dim)
            .child(items.length ? 'Earlier prompts · ⇥ pick · esc close' : 'No earlier prompt matches'),
        ),
      )
      .children(
        items.map((row, i) =>
          h_flex()
            .id(`omo-command-${i}`)
            .h(30)
            .px(10)
            .gap(10)
            .items_center()
            .rounded(6)
            .min_w_0()
            .cursor_pointer()
            .when(i === at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => row.pick(cx))
            .child(
              div()
                .flex_shrink(1)
                .min_w_0()
                .truncate()
                .font_medium()
                .text_size(sized(12.5))
                .child(row.label.split('\n')[0]!),
            )
            .child(
              div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_size(sized(12))
                .text_color(t.muted)
                .child(row.detail ?? ''),
            )
            .when(row.current, (el) => el.child(div().flex_none().text_color(t.accent_text).child('✓'))),
        ),
      )
  }

  // The images going with the next prompt, each removable.
  attachmentRow(t: Theme) {
    return h_flex()
      .gap(6)
      .flex_wrap()
      .children(
        this.attachments.map((attachment, i) =>
          h_flex()
            .id(`omo-attachment-${i}`)
            .h(26)
            .pl(10)
            .pr(4)
            .gap(6)
            .items_center()
            .rounded(8)
            .bg(t.raised)
            .border(1)
            .border_color(t.border)
            .text_size(sized(12))
            .child(div().text_color(t.muted).child('▣'))
            .child(div().max_w(220).truncate().child(attachment.name))
            .child(
              div()
                .id(`omo-attachment-${i}-remove`)
                .w(18)
                .h(18)
                .rounded(4)
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.attachments.splice(i, 1)
                  cx.notify()
                })
                .child('×'),
            ),
        ),
      )
  }

  inputBox(t: Theme) {
    const ready = Boolean(this.socket) && (this.input.value().trim().length > 0 || this.attachments.length > 0)
    return h_flex()
      .items_center()
      .gap(8)
      .pl(12)
      .pr(8)
      .py(8)
      .rounded(14)
      .bg(t.surface)
      .border(1)
      .border_color(this.inputFocused ? t.accent : t.border)
      .on_mouse_down('left', () => this.input.focus())
      .child(div().flex_1().min_w_0().child(Textarea.new(this.input)))
      .child(
        div()
          .id('omo-send')
          .flex_none()
          .w(30)
          .h(30)
          .rounded(8)
          .flex()
          .items_center()
          .justify_center()
          .font_semibold()
          .bg(ready ? t.accent : t.hover)
          .text_color(ready ? t.accent_foreground : t.dim)
          .when(ready, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.opacity(0.85))
              .on_click((_e, cx) => this.submit(cx)),
          )
          .child('↑'),
      )
  }

  usesEval(): boolean {
    return this.evalCells.length > 0 || [...this.tools.values()].some((tool) => tool.name === 'eval')
  }

  liveCells(): string {
    const live = this.evalCells.filter(isLive).length
    return live ? ` (${live})` : ''
  }

  status(t: Theme): { text: string; color: `#${string}` } {
    if (this.connection === 'failed') return { text: `Bridge failed: ${this.failure}`, color: t.blocked }
    if (this.connection === 'connecting') return { text: 'Connecting…', color: t.blocked }
    if (this.connection === 'reconnecting') return { text: 'Reconnecting…', color: t.blocked }
    if (this.flash) return { text: this.flash, color: t.accent }
    if (this.blocking()) return { text: 'Waiting for you', color: t.blocked }
    const activity = this.activity()
    if (activity) return { text: activity, color: t.working }
    if (this.busy) return { text: 'Working', color: t.working }
    if (this.runningBash) return { text: 'Running command', color: t.working }
    if (this.asks.length) return { text: 'Question pending', color: t.blocked }
    return { text: 'Idle', color: t.idle }
  }

  // What omo is doing besides the turn itself, as the TUI's status line says it.
  activity(): string | null {
    if (this.compacting) return compactionLabel(this.compacting)
    if (this.retry) return retryLabel(this.retry, Date.now())
    return null
  }

  // A retry or a compaction cancels on its own, without stopping the turn around it.
  stopButton(t: Theme) {
    if (this.retry) return button(t, 'omo-stop', 'Cancel retry', 'small', () => this.send({ type: 'abort_retry' }))
    if (this.compacting) return button(t, 'omo-stop', 'Cancel', 'small', () => this.send({ type: 'abort_compaction' }))
    if (this.busy || this.runningBash) return button(t, 'omo-stop', 'Stop', 'small', (_e, cx) => this.stop(cx))
    return null
  }

  // Usage and the context meter like the TUI's footer; the meter's (auto) toggles auto-compaction for this session.
  usage(t: Theme): Element[] {
    if (!this.stats) return []
    const usage = usageText(this.stats)
    const context = contextText(this.stats)
    const parts: Element[] = []
    if (usage) parts.push(div().flex_none().child(usage))
    if (context)
      parts.push(
        h_flex()
          .id('omo-context')
          .flex_none()
          .gap(4)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => {
            this.send({ type: 'set_auto_compaction', enabled: !this.autoCompaction })
            this.send({ type: 'get_state', id: 'state' })
            cx.notify()
          })
          .child(
            div()
              .when(context.percent > 70, (el) => el.text_color(context.percent > 90 ? t.error : t.warning))
              .child(context.text),
          )
          .child(div().child(this.autoCompaction ? '(auto)' : '(auto off)')),
      )
    return parts.flatMap((part) => [div().child('·'), part])
  }

  footer(t: Theme) {
    const status = this.status(t)
    const stop = this.socket ? this.stopButton(t) : null
    return h_flex()
      .px(4)
      .gap(10)
      .items_center()
      .text_size(sized(11.5))
      .text_color(t.dim)
      .child(div().min_w_0().truncate().child(this.cwd.replace(home(), '~')))
      .when(this.model, (el) => el.child(div().child('·')).child(this.modelControls(t)))
      .children(this.usage(t))
      .when(this.subagentCost !== null, (el) =>
        el.child(div().child('·')).child(
          div()
            .flex_none()
            .text_color(t.success)
            .child(`+$${this.subagentCost!.toFixed(3)} subagents`),
        ),
      )
      .child(div().flex_1())
      .when(this.evalOpen || this.usesEval(), (el) =>
        el.child(
          button(t, 'omo-eval-toggle', `Eval cells${this.liveCells()}`, 'small', (_e, cx) => this.toggleEvalCells(cx)),
        ),
      )
      .child(
        button(t, 'omo-settings-toggle', 'Settings', 'small', (_e, cx) => {
          if (this.panel.page) this.panel.close()
          else this.panel.show('sign-in')
          cx.notify()
        }),
      )
      .when(this.shell, (el) =>
        el.child(button(t, 'omo-to-shell', 'Back to shell', 'small', (_e, cx) => this.leave('shell', cx))),
      )
      .child(
        button(t, 'omo-to-tui', this.switching ? 'Switching…' : 'Open in TUI', 'small', (_e, cx) =>
          this.leave('tui', cx),
        ),
      )
      .when(stop, (el) => el.child(stop!))
      .child(
        h_flex()
          .flex_none()
          .gap(6)
          .items_center()
          .child(div().w(7).h(7).rounded_full().bg(status.color))
          .child(div().child(status.text)),
      )
  }

  // Where omo's TUI footer has them: the model, its effort when it reasons, and fast mode where it applies. Each one
  // changes what it shows when clicked.
  modelControls(t: Theme) {
    return h_flex()
      .flex_none()
      .gap(10)
      .items_center()
      .child(footerControl(t, 'omo-model', this.model!, t.dim, () => this.openPicker('model')))
      .when(this.reasoning && this.thinkingLevel, (el) =>
        el.child(
          footerControl(t, 'omo-thinking', `effort ${this.thinkingLevel}`, t.dim, () =>
            this.modelCommand('cycle-thinking'),
          ),
        ),
      )
      .when(this.fastMode || this.provider === FAST_PROVIDER, (el) =>
        el.child(
          footerControl(t, 'omo-fast', '⚡ fast', this.fastMode ? t.warning : t.dim, () =>
            this.modelCommand('toggle-fast'),
          ),
        ),
      )
  }
}

function footerControl(t: Theme, id: string, label: string, color: `#${string}`, onClick: () => void) {
  return div()
    .id(id)
    .flex_none()
    .text_color(color)
    .cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => {
      onClick()
      cx.notify()
    })
    .child(label)
}

// The keys.json bindings that apply in this mod. `layout:<name>` sections are left out: a mod can't tell which layout
// shows.
function herdrBindings() {
  return keys().filter((b) => b.section === 'global' || b.section === 'mod:omo')
}

// A chord with its modifiers in one order, so `shift-cmd-up` and `cmd-shift-up` compare equal (`cmd--` keeps its `-`).
function chord(keys: string): string {
  const parts = keys.split(/-(?!$)/)
  const key = parts.pop()!
  return [...parts.sort(), key].join('-')
}

// How omo's TUI names a running tool in its terminal title (formatActiveToolWorkingLabel).
function toolLabel(name: string, args: Record<string, unknown> | undefined): string {
  const detail = typeof args?.command === 'string' ? plainText(args.command) : ''
  const label = `Running ${plainText(name) || 'tool'}${detail ? `: ${detail}` : ''}`
  const chars = Array.from(label)
  return chars.length <= 80 ? label : `${chars.slice(0, 77).join('')}...`
}

// Status text as one plain line, the way omo's TUI cleans it (sanitizeWorkingStatusPlainText).
// OSC escapes go first, then CSI escapes, then line breaks and tabs become spaces and other control characters go.
function plainText(s: string): string {
  let text = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\u001b' && s[i + 1] === ']') {
      // Ends at the first BEL, else the last ST, as the TUI's greedy pattern does.
      const bel = s.indexOf('\u0007', i + 2)
      const st = s.lastIndexOf('\u001b\\')
      if (bel >= 0 || st >= i + 2) {
        i = bel >= 0 ? bel : st + 1
        continue
      }
    }
    text += s[i]
  }
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '\u001b' && text[i + 1] === '[') {
      let j = i + 2
      while (j < text.length && text[j]! >= '0' && text[j]! <= '?') j++
      while (j < text.length && text[j]! >= ' ' && text[j]! <= '/') j++
      if (j < text.length && text[j]! >= '@' && text[j]! <= '~') i = j
    } else if (c === '\r' || c === '\n' || c === '\t') out += ' '
    else if (c >= ' ' && c !== '\u007f') out += c
  }
  return out.replace(/\s+/g, ' ').trim()
}

// Herdr's fonts, the layout's over settings.json's, else Herdr's own: the mods' UI font (Geist) for text, and the
// terminal font (JetBrains Mono 14) for code, a px over the terminal's size, as proportional text reads smaller than
// monospace at one size. Read once per render; sizes below are as designed at 13px and scale to it.
function tabFonts() {
  const look = settings()
  return {
    family: (look.ui_font as string | undefined) ?? 'Geist',
    mono: (look.font as string | undefined) ?? 'JetBrains Mono',
    size: ((look.font_size as number | undefined) ?? 14) + 1,
  }
}

// The faces text is drawn in, each measured on its own (OmoTab.measureGlyphs): the UI font's four and the code font.
type Face = 'regular' | 'bold' | 'italic' | 'boldItalic' | 'code'
const FACES: Face[] = ['regular', 'bold', 'italic', 'boldItalic', 'code']
// Measured before the first wrap, so ordinary text wraps once: printable ASCII and the Hangul and wide samples.
const PREFILL = FACES.flatMap((face) =>
  [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), '한', '中'].map((glyph) => `${face}|${glyph}`),
)

// Glyph widths in window px by `face|glyph` (inline.ts glyphOf), for the fonts they were measured in. `missing` waits
// for measuring; `version` changes with each batch measured, so text wrapped with an estimate for one wraps again.
type Glyphs = { font: string; widths: Map<string, number>; missing: Set<string>; version: number; ready: boolean }

function faceOf(run: Run, style: { code?: boolean; bold?: boolean }): Face {
  if (style.code || run.code) return 'code'
  const bold = style.bold || run.bold
  return bold && run.italic ? 'boldItalic' : bold ? 'bold' : run.italic ? 'italic' : 'regular'
}

function faced(el: NativeElement, face: Face): NativeElement {
  if (face === 'code') return el.font_family(font.mono)
  return el
    .when(face === 'bold' || face === 'boldItalic', (el) => el.font_weight(700))
    .when(face === 'italic' || face === 'boldItalic', (el) => el.italic())
}

export function sized(px: number): number {
  return (px * font.size) / 13
}

function keyAction(keystroke: string): string {
  return `omo_key_${TEXTAREA_KEYS.indexOf(keystroke)}`
}

function modelAction(keystroke: string): string {
  return `omo_model_key_${Object.keys(MODEL_KEYS).indexOf(keystroke)}`
}

function focusedOmoPane(): string | undefined {
  return panes().find((p) => p.mod === 'omo' && p.focused)?.pane
}

// The readable column every part of the tab lines up on, centered on wide panes.
function column() {
  return v_flex().w_full().max_w(820).mx_auto().px(24).min_w_0()
}

function askPanel(
  t: Theme,
  body: Element[],
  actions: Element[],
  head: { label?: string; border?: `#${string}`; aside?: Element } = {},
) {
  return v_flex()
    .id('omo-question')
    .max_h(420)
    .rounded(12)
    .bg(t.surface)
    .border(1)
    .border_color(head.border ?? t.accent)
    .overflow_hidden()
    .child(
      h_flex()
        .px(16)
        .pt(14)
        .pb(4)
        .gap(10)
        .items_center()
        .child(
          div()
            .flex_1()
            .text_size(sized(11))
            .font_semibold()
            .text_color(head.border ?? t.accent_text)
            .child(head.label ?? 'OMO IS ASKING'),
        )
        .when(head.aside, (el) => el.child(head.aside!)),
    )
    .child(v_flex().id('omo-question-body').flex_1().min_h_0().overflow_y_scroll().px(16).py(10).gap(16).children(body))
    .child(h_flex().px(16).py(12).gap(8).border_t(1).border_color(t.border).children(actions))
}

function fieldBox(t: Theme, state: TextareaState) {
  return div().px(10).py(6).rounded(8).bg(t.raised).border(1).border_color(t.border).child(Textarea.new(state))
}

function working(t: Theme, label: string) {
  return h_flex()
    .gap(8)
    .items_center()
    .text_size(sized(12))
    .text_color(t.dim)
    .child(div().w(6).h(6).rounded_full().bg(t.working))
    .child(div().child(label))
}

// Text in the colors of omo's TUI theme (extension.ts sendTheme), its light or dark half by Herdr's background, as
// omo picks by the terminal's. Herdr's colors fill what the theme leaves to the terminal; backgrounds stay Herdr's.
function textColors(t: Theme, omo: OmoTheme | null): Theme {
  const palette = isLight(t.background) ? omo?.light : omo?.dark
  const pick = (token: string, fallback: `#${string}`): `#${string}` => {
    const color = palette?.[token]
    if (typeof color === 'number') return t[`ansi${color}`] ?? fallback
    return (color as `#${string}` | undefined) ?? fallback
  }
  return {
    ...t,
    foreground: pick('text', t.foreground),
    muted: pick('muted', t.muted),
    dim: pick('dim', t.dim),
    thinking: pick('thinkingText', t.dim),
    tool_title: pick('toolTitle', t.foreground),
    tool_output: pick('toolOutput', t.muted),
    accent_text: pick('accent', t.accent),
    md_heading: pick('mdHeading', t.foreground),
    md_quote_border: pick('mdQuoteBorder', t.border),
    md_list_bullet: pick('mdListBullet', t.accent),
    md_hr: pick('mdHr', t.border),
    md_quote: pick('mdQuote', t.muted),
    md_code: pick('mdCode', t.accent),
    md_code_block: pick('mdCodeBlock', t.foreground),
    md_code_block_border: pick('mdCodeBlockBorder', t.border),
    md_link: pick('mdLink', t.accent),
    // Without these the TUI leaves emphasis in the color around it.
    ...(palette?.mdBold === undefined ? {} : { md_bold: pick('mdBold', t.foreground) }),
    ...(palette?.mdItalic === undefined ? {} : { md_italic: pick('mdItalic', t.foreground) }),
    success: pick('success', t.ansi2),
    error: pick('error', t.blocked),
    warning: pick('warning', t.blocked),
    diff_added: pick('toolDiffAdded', t.ansi2),
    diff_removed: pick('toolDiffRemoved', t.blocked),
    diff_context: pick('toolDiffContext', t.dim),
    custom_label: pick('customMessageLabel', t.accent),
  }
}

function isLight(color: `#${string}`): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  return 0.299 * r + 0.587 * g + 0.114 * b > 127.5
}

const HEADING_SIZES = [20, 17, 15, 13.5, 13, 13]

// A markdown block laid out in omo's markdown colors (markdown.ts, inline.ts). Tables stay selectable TextView text.
function markdownBlock(t: Theme, key: string, block: MarkdownBlock): NativeElement {
  switch (block.type) {
    case 'paragraph':
      return prose(t, key, block.text, t.foreground)
    case 'table':
      return selectable(key, TextView.markdown(key, block.text))
    case 'code':
      return v_flex()
        .px(12)
        .py(8)
        .rounded(8)
        .bg(t.canvas)
        .border(1)
        .border_color(t.md_code_block_border)
        .child(prose(t, key, block.text, t.md_code_block, { code: true }))
    case 'heading':
      return div()
        .pt(block.level <= 2 ? 6 : 2)
        .text_size(sized(HEADING_SIZES[block.level - 1]!))
        .child(
          prose(t, key, block.text, t.md_heading, {
            bold: true,
            scale: sized(HEADING_SIZES[block.level - 1]!) / font.size,
          }),
        )
    case 'quote':
      return div()
        .pl(12)
        .border_l(2)
        .border_color(t.md_quote_border)
        .child(prose(t, key, block.text, t.md_quote))
    case 'list':
      return v_flex()
        .gap(4)
        .children(
          block.items.map((item, n) =>
            h_flex()
              .items_start()
              .gap(8)
              .pl(item.depth * 18)
              .child(div().flex_none().min_w(12).text_color(t.md_list_bullet).child(item.marker))
              .child(
                div()
                  .flex_1()
                  .min_w_0()
                  .child(prose(t, `${key}-${n}`, item.text, t.foreground)),
              ),
          ),
        )
    case 'rule':
      return div().h(1).my(4).bg(t.md_hr)
  }
}

// Text laid out in lines this tab wraps itself (inline.ts) at the width its block was given last frame, so each run can
// have its color. Before the first measurement it shows wrapped plainly for a frame. Code keeps its lines and markup.
function prose(
  t: Theme,
  id: string,
  text: string,
  color: `#${string}`,
  style: { code?: boolean; bold?: boolean; scale?: number } = {},
) {
  const { view, sizes, glyphs, blocks } = measured
  const size = sizes.get(id)
  // Mods run interpreted and render often (each streamed delta, hover, drag step), so a block is parsed and wrapped again
  // only when its text, width or font changes.
  const scale = style.scale ?? 1
  let layout = view?.proseLayouts.get(id)
  if (layout?.text !== text) {
    const runs = style.code
      ? text.split('\n').map((line) => [{ text: line.replace(/\t/g, '    ') }])
      : text.split(/(?: {2,}|\\)\n/).map((segment) => inlineRuns(segment.replace(/\s*\n\s*/g, ' ')))
    layout = { text, runs, lines: null }
    view?.proseLayouts.set(id, layout)
  }
  const runs = layout.runs
  const box = v_flex()
    .id(id)
    .w_full()
    .min_w_0()
    .on_size_change((next, cx) => {
      const widthChanged = Math.abs((sizes.get(id)?.width ?? -1) - next.width) >= 0.5
      sizes.set(id, next)
      if (!widthChanged) return
      view?.pendingProse.add(id)
      cx.notify()
    })
  if (!size || !glyphs || !view) view?.pendingProse.add(id)
  if (!size || !glyphs || !view)
    return box.child(
      div()
        .whitespace_normal()
        .text_color(color)
        .child(runs.map((line) => line.map((run) => run.text).join('')).join('\n')),
    )
  // Characters were measured at the body size; bigger text (headings) takes proportionally more room.
  // A few px spare: glyphs measured on their own don't account for kerning between them.
  const maxWidth = (size.width - 3) / scale
  let estimated = false
  const measure: Measure = (char, run) => {
    const glyph = glyphOf(char)
    if (!glyph) return 0
    const face = faceOf(run, style)
    const width = glyphs.widths.get(`${face}|${glyph}`)
    if (width !== undefined) return width
    glyphs.missing.add(`${face}|${glyph}`)
    estimated = true
    return glyphs.widths.get(`${face}|0`) ?? font.size * 0.6
  }
  if (layout.lines?.maxWidth !== maxWidth || layout.lines.version !== glyphs.version) {
    const lines = runs.flatMap((line) =>
      wrapRuns(line, maxWidth, measure).map((wrapped, n) => ({ runs: wrapped, hard: n === 0 })),
    )
    layout.lines = { maxWidth, version: glyphs.version, estimated, lines }
  }
  // Wrapped with an estimate for a glyph still being measured: not its final height yet.
  if (layout.lines.estimated) view.pendingProse.add(id)
  else view.pendingProse.delete(id)
  const lines = layout.lines.lines
  const block = measured.row * 1000 + measured.local++
  blocks.set(block, lines)
  const at = (x: number, y: number): Pos => {
    const line = Math.max(0, Math.min(lines.length - 1, Math.floor((y / size.height) * lines.length)))
    return { block, line, col: columnAt(lines[line]!.runs, x / scale, measure) }
  }
  const selection = view.proseSelection && ordered(view.proseSelection.anchor, view.proseSelection.focus)
  return box
    .cursor_text()
    .on_mouse_down('left', (e, cx) => {
      if (e.local_position)
        view.pressProse(block, at(e.local_position.x, e.local_position.y), e.click_count, e.position, cx)
    })
    .on_mouse_move((e, cx) => {
      if (!view.dragging) return
      if (e.pressed_button !== 'left') view.dragging = false
      else view.dragProse(at(e.local_position.x, e.local_position.y), cx)
    })
    .children(
      lines.map((line, n) => {
        const range =
          selection &&
          lineRange(selection[0], selection[1], block, n, Array.from(line.runs.map((run) => run.text).join('')).length)
        const parts = range ? sliceRuns(line.runs, range[0], range[1]) : { before: line.runs, selected: [], after: [] }
        const draw = (run: Run, selected: boolean) =>
          runElement(t, run, color, faceOf(run, style)).when(selected, (el) => el.bg(t.selection))
        return h_flex()
          .whitespace_nowrap()
          .overflow_hidden()
          .children(
            line.runs.length
              ? [
                  ...parts.before.map((run) => draw(run, false)),
                  ...parts.selected.map((run) => draw(run, true)),
                  ...parts.after.map((run) => draw(run, false)),
                ]
              : [div().child('\u00a0')],
          )
      }),
    )
}

function runElement(t: Theme, run: Run, color: `#${string}`, face: Face) {
  const tint = run.url
    ? t.md_link
    : run.code
      ? t.md_code
      : run.bold && t.md_bold
        ? t.md_bold
        : run.italic && t.md_italic
          ? t.md_italic
          : color
  return faced(
    div()
      .flex_none()
      .text_color(tint ?? color)
      .child(run.text),
    face,
  )
    .when(Boolean(run.strike), (el) => el.line_through())
    .when(Boolean(run.url), (el) =>
      el
        .underline()
        .cursor_pointer()
        .on_mouse_up('left', (_e, cx) => {
          const selecting = measured.view?.selection?.view === 'omo-prose'
          if (!selecting && /^https?:\/\//.test(run.url!)) cx.open_url(run.url!)
        }),
    )
}

// Only TextView text can be selected and copied, so plain text goes through Markdown escaped to read literally:
// punctuation backslashed, every line break a hard break, and leading indentation kept as no-break spaces so it
// never turns into a code block.
function plain(id: string, text: string) {
  const source = text
    .replace(/\s+$/, '')
    .replace(/[!-/:-@[-`{-~]/g, '\\$&')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]+/, (indent) => indent.replace(/\t/g, '    ').replace(/ /g, '\u00a0')))
    .join('\\\n')
  return selectable(id, TextView.markdown(id, source).raw_html(false))
}

function selectable(id: string, view: TextViewElement) {
  return view.selectable(true).on_selection_change((selection, cx) => onSelect(id, selection, cx))
}

// A transcript row's number, from its item, block and markdown block: its order in the transcript, whichever rows a
// render builds. A prose block in it is numbered row * 1000 + its place (measured).
function rowNumber(item: number, block = 0, markdown = 0): number {
  return item * 1_000_000 + block * 10_000 + markdown
}

type ProseProps = { id: string; row: number; block: MarkdownBlock; json: string }

// `cx.new`: gpui-kit.d.ts declares it as `new(...)`, which TypeScript reads as a construct signature, not a method.
function newView(cx: Context, Class: typeof View, props: object): Entity {
  return (cx as unknown as { new: (Class: typeof View, props: object) => Entity }).new(Class, props)
}

// A finished markdown block of a reply, retained (OmoTab.syncRetained).
class ProseBlock extends View {
  p!: ProseProps

  init(props: unknown) {
    this.p = props as ProseProps
  }

  update(props: unknown) {
    this.p = props as ProseProps
  }

  render() {
    measured.row = this.p.row
    measured.local = 0
    return markdownBlock(currentTheme, this.p.id, this.p.block)
  }
}

// The theme's color at low alpha, for tinted backgrounds that follow light and dark themes.
function tint(color: `#${string}`, alpha = '1f'): `#${string}` {
  return `${color.slice(0, 7)}${alpha}` as `#${string}`
}

function keyHint(t: Theme, text: string) {
  return div().flex_none().text_size(sized(11)).text_color(t.dim).child(text)
}

export function button(
  t: Theme,
  id: string,
  label: string,
  kind: 'primary' | 'plain' | 'disabled' | 'small',
  onClick: (event: ClickEvent, cx: Context) => void,
  // Reached with the arrow keys, so Enter would press it.
  active = false,
): NativeElement {
  const el = h_flex()
    .id(id)
    .h(kind === 'small' ? 22 : 30)
    .px(kind === 'small' ? 8 : 14)
    .items_center()
    .justify_center()
    .rounded(kind === 'small' ? 6 : 8)
    .text_size(sized(kind === 'small' ? 11.5 : 12.5))
    .font_medium()
    .border(1)
    .child(label)
  if (kind === 'disabled')
    return el
      .bg(t.hover)
      .border_color(active ? t.foreground : t.hover)
      .text_color(t.dim)
  return el
    .cursor_pointer()
    .bg(kind === 'primary' ? t.accent : t.raised)
    .border_color(active ? t.foreground : kind === 'primary' ? t.accent : t.border)
    .text_color(kind === 'primary' ? t.accent_foreground : t.foreground)
    .hover((s) => s.opacity(0.85))
    .on_click(onClick)
}

// Once something is picked, the other cards dim so the pick stands out.
export function optionCard(
  t: Theme,
  id: string,
  index: number,
  label: string,
  description: string | undefined,
  picked: boolean,
  anyPicked: boolean,
  // Reached with the arrow keys, so Enter would pick it.
  active = false,
) {
  return h_flex()
    .id(id)
    .gap(12)
    .px(12)
    .py(10)
    .rounded(10)
    .items_start()
    .min_w_0()
    .cursor_pointer()
    .bg(picked ? t.selected : active ? t.hover : t.raised)
    .border(1)
    .border_color(picked || active ? t.accent : t.border)
    .when(anyPicked && !picked && !active, (el) => el.opacity(0.55))
    .hover((s) => s.border_color(t.accent))
    .child(
      div()
        .w(20)
        .h(20)
        .flex_none()
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .text_size(sized(11))
        .font_semibold()
        .bg(picked ? t.accent : t.hover)
        .text_color(picked ? t.accent_foreground : t.muted)
        .child(String(index + 1)),
    )
    .child(
      v_flex()
        .flex_1()
        .min_w_0()
        .gap(2)
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .flex_wrap()
            .child(div().font_medium().whitespace_normal().child(label.replace(RECOMMENDED, ' ').trim()))
            .when(RECOMMENDED.test(label), (el) =>
              el.child(
                div()
                  .px(6)
                  .rounded(4)
                  .border(1)
                  .border_color(t.accent)
                  .text_color(t.accent_text)
                  .text_size(sized(10.5))
                  .child('Recommended'),
              ),
            ),
        )
        .when(description, (el) =>
          el.child(div().text_size(sized(12)).text_color(t.muted).whitespace_normal().child(description!)),
        ),
    )
}

// A prompt that invoked skills reaches omo with their instructions folded in, each as <skill-instruction name="...">,
// ahead of what the person wrote, as <user-request>.
function skillPrompt(text: string): { skills: string[]; text: string } {
  const request = /<user-request>\n?([\s\S]*?)\n?<\/user-request>\s*$/.exec(text)
  if (!request || !text.includes('</skill-instruction>')) return { skills: [], text }
  return { skills: [...text.matchAll(/<skill-instruction name="([^"]+)"/g)].map((m) => m[1]!), text: request[1]! }
}

function compactionSummary(summary: string, tokensBefore: number): Item {
  return { kind: 'summary', label: `Compacted from ${formatTokens(tokensBefore)} tokens`, text: summary }
}

// A row's words, for search.
function rowText(item: Exclude<Item, { kind: 'assistant' }>): string {
  switch (item.kind) {
    case 'tool':
      return `${item.name} ${summarize(item)}\n${item.result ?? ''}`
    case 'bash':
      return `${item.command}\n${item.output}`
    case 'skill':
      return item.names.join(' ')
    case 'summary':
      return `${item.label}\n${item.text}`
    default:
      return item.text
  }
}

// A markdown block's words, for search.
function markdownText(block: MarkdownBlock): string {
  if (block.type === 'list') return block.items.map((item) => item.text).join('\n')
  return block.type === 'rule' ? '' : block.text
}

function safeName(name: string): string {
  return name.replace(/[^\w.-]/g, '_')
}

function summarize(tool: Tool): string {
  const a = tool.args
  const questions = a.questions as { question?: string }[] | undefined
  const line =
    questions?.[0]?.question ??
    a.command ??
    a.summary ??
    a.path ??
    a.file_path ??
    a.pattern ??
    a.query ??
    a.url ??
    a.description ??
    a.op
  return String(line ?? JSON.stringify(a))
    .split('\n')[0]!
    .slice(0, 200)
}

// Baked in by `homo install`: Herdr's exec PATH has neither bun nor homo.
declare const HOMO_BUN: string
declare const HOMO_CLI: string

async function homo(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return exec(HOMO_BUN, [HOMO_CLI, ...args], { timeout: 60_000 }).catch((error) => ({
    code: 1,
    stdout: '',
    stderr: errorMessage(error),
  }))
}

const BUILTINS: SlashCommand[] = [
  { name: 'new', description: 'Start a new session', source: 'extension', syntax: 'slash' },
  {
    name: 'compact',
    description: 'Compact the conversation (optional instructions)',
    source: 'extension',
    syntax: 'slash',
  },
  { name: 'session', description: 'Show session stats', source: 'extension', syntax: 'slash' },
  { name: 'rename', description: 'Rename this session', source: 'extension', syntax: 'slash' },
  { name: 'name', description: 'Rename this session (alias of /rename)', source: 'extension', syntax: 'slash' },
  { name: 'reload', description: 'Reload extensions, skills and prompts', source: 'extension', syntax: 'slash' },
  { name: 'model', description: 'Switch the model', source: 'extension', syntax: 'slash' },
  { name: 'thinking', description: 'Set the thinking level', source: 'extension', syntax: 'slash' },
  { name: 'login', description: 'Sign in to a provider', source: 'extension', syntax: 'slash' },
  { name: 'logout', description: 'Sign out of a provider', source: 'extension', syntax: 'slash' },
  { name: 'trust', description: 'Trust or distrust this project folder', source: 'extension', syntax: 'slash' },
  {
    name: 'steering-mode',
    description: 'Deliver steering messages all at once or one at a time (all | one-at-a-time)',
    source: 'extension',
    syntax: 'slash',
  },
  {
    name: 'follow-up-mode',
    description: 'Deliver follow-up messages all at once or one at a time (all | one-at-a-time)',
    source: 'extension',
    syntax: 'slash',
  },
  { name: 'tree', description: 'Navigate the session tree (switch branches)', source: 'extension', syntax: 'slash' },
  { name: 'fork', description: 'Start a new session from a previous prompt', source: 'extension', syntax: 'slash' },
  { name: 'clone', description: 'Duplicate the session at the current position', source: 'extension', syntax: 'slash' },
  { name: 'resume', description: 'Resume a different session', source: 'extension', syntax: 'slash' },
  {
    name: 'sessions',
    description: 'Resume a different session (alias of /resume)',
    source: 'extension',
    syntax: 'slash',
  },
  {
    name: 'export',
    description: 'Export the session (HTML, or a .html/.jsonl path)',
    source: 'extension',
    syntax: 'slash',
  },
]

function userItem(content: Content): Message {
  const images = Array.isArray(content) ? content.filter((c) => c.type === 'image').length : 0
  const text = skillPrompt(textOf(content)).text
  return images ? { kind: 'user', text, images } : { kind: 'user', text }
}

const PICKER_ROWS = 12

// A message's text as stored, for matching it to its entry and to edit: text blocks only, without thinking.
function messageText(items: Message[]): string {
  return items
    .map((i) => (i.kind === 'user' ? i.text : i.blocks.flatMap((b) => (b?.type === 'text' ? [b.text] : [])).join('\n')))
    .filter(Boolean)
    .join('\n')
    .trim()
}

function labelChip(t: Theme, label: string) {
  return div()
    .flex_none()
    .px(6)
    .rounded(4)
    .border(1)
    .border_color(t.accent)
    .text_color(t.accent_text)
    .text_size(sized(10.5))
    .child(label)
}

function invocation(command: SlashCommand): string {
  return `${command.syntax === 'dollar' ? '$' : '/'}${command.name}`
}

function describeStats(stats: SessionStats): string {
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n))
  const cost = stats.cost ? ` · $${stats.cost.toFixed(2)}` : ''
  return `Session ${stats.sessionId} · ${stats.userMessages} prompts, ${stats.assistantMessages} replies, ${stats.toolCalls} tool calls · ${k(stats.tokens.total)} tokens (${k(stats.tokens.input)} in, ${k(stats.tokens.output)} out, ${k(stats.tokens.cacheRead)} cached)${cost}`
}

// omo's wording is written for RPC clients ("resend with unknownCommandAsText"); say what the person can do instead.
function explainFailure(error: string): string {
  const interactive = /^(\/\S+) is an interactive command/.exec(error)
  return interactive ? `${interactive[1]} only works in the TUI. Use Open in TUI to run it there.` : error
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
