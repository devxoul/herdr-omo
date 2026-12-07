import { beforeEach, describe, expect, mock, test } from 'bun:test'

import type { Command, Event, StoredMessage } from '../src/mod/rpc'

// The mod runs inside Herdr; its UI and host modules exist only there. The transcript logic under test uses none.
const outsideHerdr = (names: string[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      () => {
        throw new Error(`${name} exists only inside Herdr`)
      },
    ]),
  )
let bindings: { section: string; keys: string; action: string }[] = []
let ran: [string, unknown][] = []
let paneList: object[] = []
let tabList: object[] = []
let store: Record<string, unknown> = {}
mock.module('herdr', () => ({
  ...outsideHerdr([
    'appHome',
    'checking',
    'exec',
    'home',
    'nextCommand',
    'props',
    'settings',
    'theme',
    'writeTextFile',
  ]),
  panes: () => paneList,
  spaces: () => [{ tabs: tabList }],
  shared: (key: string) => store[key],
  setShared: (key: string, value: unknown) => (store[key] = value),
  keys: () => bindings,
  commands: () => [
    { name: 'agent.next', args: [] },
    { name: 'pane.go', args: [{ name: 'direction', required: true }] },
    { name: 'tab.select', args: [{ name: 'index', required: false }] },
  ],
  run: (name: string, args: unknown) => ran.push([name, args]),
}))
mock.module('gpui-kit', () => ({ ...outsideHerdr(['div', 'image']), View: class {} }))
mock.module('gpui-base', () =>
  outsideHerdr(['h_flex', 'Input', 'InputState', 'ScrollHandle', 'Textarea', 'TextareaState', 'TextView', 'v_flex']),
)
const { default: OmoTab } = await import('../src/mod/main')

let tab: InstanceType<typeof OmoTab>
let sent: Command[]
let typed: string
// Where the input's cursor is; null keeps it at the end of the text.
let cursor: number | null
const cx = { notify() {} } as never
const keys = { notify() {}, stop_propagation() {} } as never

// An arrow as the composer's binding delivers it; true when taken, false when left to the textarea.
function arrow(key: 'up' | 'down' | 'left' | 'right'): boolean {
  let stopped = false
  const arrowKeys = { notify() {}, propagate: () => (stopped = false), stop_propagation: () => (stopped = true) }
  tab.arrowKey(key, arrowKeys as never)
  return stopped
}

beforeEach(() => {
  tab = new OmoTab()
  sent = []
  typed = ''
  cursor = null
  bindings = []
  ran = []
  paneList = []
  tabList = []
  store = {}
  tab.socket = { write: (line: string) => sent.push(JSON.parse(line)) } as never
  tab.input = {
    value: () => typed,
    set_value: (value: string) => {
      typed = value
      cursor = null
    },
    selected_range: () => ({ start: cursor ?? typed.length, end: cursor ?? typed.length }),
    set_selected_range: (range: { end: number }) => (cursor = range.end),
    focus() {},
  } as never
})

function feed(...events: object[]) {
  for (const event of events) tab.handle(event as Event)
}

function question(id: string, toolCallId: string, waitForAnswer: boolean) {
  const questions = [{ id: 'a', header: 'Color', question: 'Which?', options: [{ label: 'Red' }], multiSelect: false }]
  return { type: 'extension_ui_request', method: 'question', id, toolCallId, waitForAnswer, questions, deadlineAtMs: 1 }
}

describe('streamed events', () => {
  test('build the assistant reply from deltas', () => {
    feed(
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'hi' } },
      { type: 'message_start', message: { role: 'assistant', model: 'model-a' } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hm' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 1 } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'hel' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'lo' } },
    )
    expect(tab.busy).toBe(true)
    expect(tab.model).toBe('model-a')
    expect(tab.items).toEqual([
      { kind: 'user', text: 'hi' },
      {
        kind: 'assistant',
        blocks: [
          { type: 'thinking', text: 'hm' },
          { type: 'text', text: 'hello' },
        ],
      },
    ])

    feed(
      { type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 1, content: 'hello!' } },
      { type: 'message_end', message: { role: 'assistant', errorMessage: 'overloaded' } },
      { type: 'agent_end' },
    )
    expect(tab.items.at(-2)).toMatchObject({ blocks: [{ text: 'hm' }, { text: 'hello!' }] })
    expect(tab.items.at(-1)).toEqual({ kind: 'error', text: 'overloaded' })
    expect(tab.assistant).toBeNull()
    expect(tab.busy).toBe(false)
  })

  test('track a tool call through to its result', () => {
    feed({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'a.ts' } })
    expect(tab.items).toEqual([{ kind: 'tool', id: 't1', name: 'read', args: { path: 'a.ts' }, done: false }])

    feed({
      type: 'tool_execution_end',
      toolCallId: 't1',
      isError: true,
      result: { content: [{ type: 'text', text: 'not found' }] },
    })
    expect(tab.items[0]).toMatchObject({ done: true, error: true, result: 'not found' })
  })

  test('hold a question until it is answered', () => {
    const ask = { type: 'extension_ui_request', id: 'q1', method: 'confirm', title: 'Sure?', message: 'Really?' }
    feed(ask)
    expect(tab.ask).toEqual(ask as never)

    feed({ type: 'extension_ui_response', id: 'r1', uiRequestId: 'q1' })
    expect(tab.ask).toBeNull()
  })

  test('drop a question when its tool call ends', () => {
    feed(
      { type: 'extension_ui_request', id: 'q1', toolCallId: 't1', method: 'input', title: 'Name?' },
      { type: 'tool_execution_end', toolCallId: 't1' },
    )
    expect(tab.ask).toBeNull()
  })

  test('keep an answer-later question past its tool call until it resolves', () => {
    feed(question('q1', 't1', false), { type: 'tool_execution_end', toolCallId: 't1' })
    expect(tab.ask?.id).toBe('q1')
    expect(tab.blocking()).toBe(false)

    feed({ type: 'question_updated', id: 'q1', deadlineAtMs: 5_000 })
    expect(tab.ask).toMatchObject({ deadlineAtMs: 5_000 })

    feed({ type: 'question_resolved', id: 'q1', outcome: 'timed_out', answers: {}, unanswered: ['a'] })
    expect(tab.ask).toBeNull()
    expect(tab.items.at(-1)).toEqual({ kind: 'notice', text: '↳ Color: (no answer) (timed out)' })
  })

  test('show a blocking request ahead of answer-later ones and cycle through them', () => {
    feed(question('q1', 't1', false), question('q2', 't2', true), question('q3', 't3', false))
    expect(tab.ask?.id).toBe('q2')

    tab.cycleAsk(1)
    expect(tab.ask?.id).toBe('q3')
    tab.cycleAsk(1)
    expect(tab.ask?.id).toBe('q1')
  })

  test('restore a draft the bridge replays', () => {
    feed(question('q1', 't1', false), {
      type: 'extension_ui_progress',
      id: 'q1',
      answers: { a: { selected: [], text: 'teal' } },
      comment: 'hm',
    })
    expect(tab.drafts.get('q1')).toEqual({ picked: { a: [] }, text: { a: 'teal' }, comment: 'hm' })
  })

  test("take omo's theme from its extension's status", () => {
    const theme = { light: { text: '#1a1a1a' }, dark: { text: '#eeeeee', muted: 8 } }
    feed(
      { type: 'extension_ui_request', id: '1', method: 'setStatus', statusKey: 'other', statusText: 'x' },
      {
        type: 'extension_ui_request',
        id: '2',
        method: 'setStatus',
        statusKey: 'herdr-omo.theme',
        statusText: JSON.stringify(theme),
      },
    )
    expect(tab.omoTheme).toEqual(theme)
  })

  test.each([
    [undefined, 'notice'],
    ['info', 'notice'],
    ['warning', 'warning'],
    ['error', 'error'],
  ])('show a %s notification as a %s', (notifyType, kind) => {
    feed({ type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'Saved', notifyType })
    expect(tab.items).toEqual([{ kind, text: 'Saved' }] as never)
  })

  test('explain commands that only work in the TUI', () => {
    feed({ type: 'response', command: 'prompt', success: false, error: '/model is an interactive command' })
    expect(tab.items).toEqual([
      { kind: 'error', text: '/model only works in the TUI. Use Open in TUI to run it there.' },
    ])
  })

  test('describe session stats', () => {
    const tokens = { input: 1200, output: 300, cacheRead: 45_000, cacheWrite: 0, total: 46_500 }
    const data = { sessionId: 's1', userMessages: 2, assistantMessages: 3, toolCalls: 4, tokens, cost: 0.125 }
    feed({ type: 'response', id: 'stats', command: 'get_session_stats', success: true, data })
    expect(tab.items).toEqual([
      {
        kind: 'notice',
        text: 'Session s1 · 2 prompts, 3 replies, 4 tool calls · 46.5k tokens (1.2k in, 300 out, 45k cached) · $0.13',
      },
    ])
  })

  test('keep the footer usage without a notice when the footer asked for it', () => {
    const tokens = { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, total: 1500 }
    const data = { sessionId: 's1', userMessages: 1, assistantMessages: 1, toolCalls: 0, tokens, cost: 0 }
    feed({ type: 'response', id: 'usage', command: 'get_session_stats', success: true, data })
    expect(tab.stats).toEqual(data as never)
    expect(tab.items).toEqual([])
  })

  test('mark usage stale at the end of a run, and take auto-compaction from the state', () => {
    feed(
      { type: 'agent_start' },
      { type: 'agent_end' },
      { type: 'response', command: 'get_state', success: true, data: { autoCompactionEnabled: false } },
    )
    expect(tab.statsStale).toBe(true)
    expect(tab.autoCompaction).toBe(false)
  })

  test('show compaction while it runs, then how it ended', () => {
    feed({ type: 'compaction_start', reason: 'threshold' })
    expect(tab.activity()).toBe('Auto-compacting…')

    feed({
      type: 'compaction_end',
      reason: 'threshold',
      result: { summary: 'Earlier work', tokensBefore: 150_000 },
      aborted: false,
    })
    feed({ type: 'compaction_start', reason: 'manual' })
    feed({ type: 'compaction_end', reason: 'manual', result: null, aborted: true })
    feed({ type: 'compaction_start', reason: 'manual' })
    feed(
      {
        type: 'compaction_end',
        reason: 'manual',
        result: null,
        aborted: false,
        errorMessage: 'Compaction failed: quota',
      },
      { type: 'response', command: 'compact', success: false, error: 'quota' },
      { type: 'response', command: 'compact', success: false, error: 'No model' },
    )
    expect(tab.activity()).toBeNull()
    expect(tab.items).toEqual([
      { kind: 'summary', label: 'Compacted from 150K tokens', text: 'Earlier work' },
      { kind: 'notice', text: 'Compaction cancelled.' },
      { kind: 'error', text: 'Compaction failed: quota' },
      { kind: 'error', text: 'No model' },
    ])
  })

  test('show a retry until it ends, and its final failure unless cancelled', () => {
    feed({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 60_000, errorMessage: '529' })
    expect(tab.activity()).toMatch(/^Retrying \(1\/3\) in (59|60)s…$/)

    feed({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' })
    feed({ type: 'auto_retry_end', success: false, attempt: 3, finalError: '529 overloaded' })
    expect(tab.activity()).toBeNull()
    expect(tab.items).toEqual([{ kind: 'error', text: 'Retry failed after 3 attempts: 529 overloaded' }])
  })

  test('report an exhausted fallback chain and an account failover', () => {
    feed(
      {
        type: 'retry_fallback_exhausted',
        chainKey: 'p/a',
        lastError: 'Connection error.',
        failures: [
          { model: 'p/a', reason: 'billing', error: 'out of usage' },
          { model: 'q/b', reason: 'transient', error: 'Connection error.' },
        ],
      },
      { type: 'account_failover', provider: 'anthropic', from: 'work', to: 'home', reason: 'rate_limit' },
    )
    expect(tab.items).toEqual([
      {
        kind: 'error',
        text: 'Fallback chain exhausted · p/a\np/a: out of usage\nthen q/b: Connection error.',
      },
      { kind: 'notice', text: 'anthropic: switched account work → home (rate_limit).' },
    ])
  })

  test('start over when another session replaces this one', () => {
    feed(
      { type: 'message_start', message: { role: 'user', content: 'hi' } },
      { type: 'session_replaced', durableSessionId: 's2', cwd: '/path/to/project', sessionName: 'copy' },
    )
    expect(tab.items).toEqual([])
    expect(tab.sessionName).toBe('copy')
    expect(sent).toEqual([{ type: 'get_tree', id: 'tree' }])
  })
})

describe('session navigation', () => {
  const userEntry = (id: string, text: string) => ({
    type: 'message',
    id,
    parentId: null,
    message: { role: 'user', content: [{ type: 'text', text }] },
  })

  test('names each message by the entry omo stored it as', () => {
    feed(
      { type: 'message_start', message: { role: 'user', content: 'hi' } },
      { type: 'entry_appended', entry: { type: 'custom', id: 'c1', parentId: null } },
      { type: 'entry_appended', entry: userEntry('u1', 'hi') },
    )
    expect(tab.items).toEqual([{ kind: 'user', text: 'hi', entryId: 'u1' }])
  })

  test('names stored history from the tree', () => {
    feed(
      {
        type: 'response',
        command: 'get_tree',
        success: true,
        data: { tree: [{ entry: userEntry('u1', 'hi'), children: [], label: 'start' }], leafId: 'u1' },
      },
      {
        type: 'response',
        command: 'get_messages',
        success: true,
        data: { messages: [{ role: 'user', content: 'hi' }] },
      },
    )
    expect(tab.items).toEqual([{ kind: 'user', text: 'hi', entryId: 'u1' }])
    expect(tab.labels.get('u1')).toBe('start')
  })

  test('retries a prompt from just before it, naming the transcript before asking again', () => {
    tab.resend('u1', 'hi')
    const navigate = sent.pop() as { id: string }
    expect(navigate).toMatchObject({ type: 'navigate_tree', entryId: 'u1' })

    feed({ type: 'response', id: navigate.id, command: 'navigate_tree', success: true, data: { editorText: 'hi' } })
    const tree = sent.pop() as { id: string }
    expect(sent).toEqual([{ type: 'get_messages', id: 'messages' }])
    expect(tree.type).toBe('get_tree')

    feed({ type: 'response', id: tree.id, command: 'get_tree', success: true, data: { tree: [], leafId: null } })
    expect(sent.at(-1)).toEqual({ type: 'prompt', message: 'hi' })
  })

  test('never runs a follow-up for an answer replayed from an earlier copy', () => {
    feed({ type: 'response', id: 'homo-1-1', command: 'navigate_tree', success: true, data: { editorText: 'hi' } })
    expect(sent).toEqual([])
  })

  test('opens the tree at the current position and navigates to the pick', () => {
    typed = '/tree'
    tab.submit(cx)
    const request = sent.pop() as { id: string }
    const tree = [{ entry: userEntry('u1', 'hi'), children: [] }]
    feed({ type: 'response', id: request.id, command: 'get_tree', success: true, data: { tree, leafId: 'u1' } })
    expect(tab.navPicker).toMatchObject({ kind: 'tree', at: 0, rows: [{ id: 'u1', text: 'user: hi', current: true }] })

    tab.submit(cx)
    expect(tab.navPicker).toBeNull()
    expect(sent.at(-1)).toMatchObject({ type: 'navigate_tree', entryId: 'u1' })
  })

  test('the resume picker steps with the arrows, switches on Enter and closes on Escape', () => {
    const row = (id: string) => ({ id, text: id, depth: 0 })
    tab.openNav('resume', 'Resume', [row('/s/a.jsonl'), row('/s/b.jsonl')])
    expect(arrow('up')).toBe(true)
    expect(tab.navPicker?.at).toBe(1)
    arrow('down')
    arrow('down')
    tab.submit(cx)
    expect(sent.at(-1)).toEqual({ type: 'switch_session', sessionPath: '/s/b.jsonl' })

    tab.openNav('resume', 'Resume', [row('/s/a.jsonl')])
    typed = 'a'
    tab.composerKey({ key: 'escape', keystroke: 'escape' } as never, keys)
    expect(tab.navPicker).toBeNull()
    expect(typed).toBe('')
  })

  test.each([
    ['/export', { type: 'export_html' }],
    ['/export out/session.html', { type: 'export_html', outputPath: 'out/session.html' }],
    ['/export session.JSONL', { type: 'export_jsonl', outputPath: 'session.JSONL' }],
    ['/clone', { type: 'clone' }],
    ['/resume', { type: 'prompt', message: '/herdr-omo-sessions' }],
    ['/sessions', { type: 'prompt', message: '/herdr-omo-sessions' }],
  ])('%s', (input, command) => {
    typed = input
    tab.submit(cx)
    expect(sent).toEqual([command])
  })

  test('sets and clears a label', () => {
    tab.startEdit('label', 'u1', '', cx)
    typed = 'checkpoint'
    tab.submit(cx)
    tab.startEdit('label', 'u1', 'checkpoint', cx)
    typed = ''
    tab.submit(cx)
    expect(sent).toEqual([
      { type: 'set_label', entryId: 'u1', label: 'checkpoint' },
      { type: 'set_label', entryId: 'u1' },
    ])
    expect(tab.labels.has('u1')).toBe(false)
  })
})

describe('model and thinking level', () => {
  const opus = { provider: 'anthropic', id: 'opus', name: 'Opus', reasoning: true }
  const sol = { provider: 'chatgpt-subscription', id: 'sol', reasoning: true }
  const mini = { provider: 'openai', id: 'mini', reasoning: false }

  test('follow every change omo reports, not just the next reply', () => {
    const state = { model: opus, thinkingLevel: 'high', fastMode: false }
    feed({ type: 'response', command: 'get_state', success: true, data: state })
    expect([tab.model, tab.provider, tab.reasoning, tab.thinkingLevel]).toEqual(['opus', 'anthropic', true, 'high'])

    feed(
      { type: 'model_changed', model: sol, thinkingLevel: 'xhigh', source: 'cycle' },
      { type: 'service_tier_changed', tier: 'priority', fastMode: true },
    )
    expect([tab.model, tab.thinkingLevel, tab.fastMode]).toEqual(['sol', 'xhigh', true])

    feed({ type: 'thinking_level_changed', level: 'low' })
    expect(tab.thinkingLevel).toBe('low')
  })

  test('say when there is nothing to cycle to', () => {
    feed(
      { type: 'response', command: 'cycle_model', success: true, data: null },
      { type: 'response', command: 'cycle_thinking_level', success: true, data: null },
    )
    expect(tab.items).toEqual([
      {
        kind: 'notice',
        text: 'Fewer than two favorite models to cycle through. Set them with /favorite-models in the TUI.',
      },
      { kind: 'notice', text: 'Current model does not support thinking.' },
    ])
  })

  test('pick a model for this session from the composer, then give the draft back', () => {
    typed = 'half a thought'
    tab.modelKey('ctrl-l', { stop_propagation() {}, notify() {} } as never)
    expect(typed).toBe('/model ')
    expect(sent).toEqual([{ type: 'get_available_models', id: 'models' }])

    feed({ type: 'response', command: 'get_available_models', success: true, data: { models: [opus, sol, mini] } })
    typed = '/model i'
    expect(tab.pickerRows().map((r) => r.label)).toEqual(['opus', 'sol', 'mini'])
    typed = '/model chatgpt so'
    tab.submit(cx)
    expect(sent.at(-1)).toEqual({
      type: 'set_model',
      provider: 'chatgpt-subscription',
      modelId: 'sol',
      scope: 'session',
    })
    expect(typed).toBe('half a thought')
  })

  test('pick a thinking level the model offers', () => {
    tab.thinkingLevel = 'high'
    tab.openPicker('thinking')
    feed({
      type: 'response',
      command: 'get_available_thinking_levels',
      success: true,
      data: { levels: ['off', 'low', 'high'] },
    })
    expect(tab.pickerRows().map((r) => [r.label, r.current])).toEqual([
      ['off', false],
      ['low', false],
      ['high', true],
    ])
    typed = '/thinking l'
    tab.submit(cx)
    expect(sent.at(-1)).toEqual({ type: 'set_thinking_level', level: 'low', scope: 'turn' })
    expect(typed).toBe('')
  })

  test('Escape closes a picker and gives the draft back', () => {
    typed = 'draft'
    tab.openPicker('model')
    tab.menuKey({ key: 'escape' } as never, { notify() {}, stop_propagation() {} } as never)
    feed({ type: 'response', command: 'get_available_models', success: true, data: { models: [opus] } })
    expect(typed).toBe('draft')
    expect(tab.pickerRows()).toEqual([])
  })
})

describe('extension UI', () => {
  const request = (method: string, fields: object) => ({ type: 'extension_ui_request', id: method, method, ...fields })

  test('keep statuses by key until cleared, apart from the theme', () => {
    feed(
      request('setStatus', { statusKey: 'goal', statusText: 'goal: ship' }),
      request('setStatus', { statusKey: 'memory', statusText: 'mem' }),
      request('setStatus', { statusKey: 'herdr-omo.theme', statusText: '{}' }),
      request('setStatus', { statusKey: 'memory' }),
    )
    expect([...tab.statuses]).toEqual([['goal', 'goal: ship']])
  })

  test('keep widgets by key with their placement and choices until cleared', () => {
    const actions = [{ label: 'Start fresh', command: '/handoff' }]
    feed(
      request('setWidget', { widgetKey: 'todo', widgetLines: ['a', 'b'] }),
      request('setWidget', {
        widgetKey: 'hint',
        widgetLines: ['big'],
        widgetPlacement: 'belowEditor',
        widgetActions: actions,
      }),
      request('setWidget', { widgetKey: 'gone', widgetLines: ['x'] }),
      request('setWidget', { widgetKey: 'gone' }),
    )
    expect([...tab.widgets]).toEqual([
      ['todo', { lines: ['a', 'b'], below: false, actions: [] }],
      ['hint', { lines: ['big'], below: true, actions }],
    ])
  })

  test("send a widget's choice as a prompt", () => {
    tab.pickWidgetAction('/handoff', cx)
    expect(sent).toEqual([{ type: 'prompt', message: '/handoff' }])
  })

  test('track the subagent cost until cleared', () => {
    feed(request('setSubagentCost', { costUsd: 1.27 }))
    expect(tab.subagentCost).toBe(1.27)
    feed(request('setSubagentCost', {}))
    expect(tab.subagentCost).toBeNull()
  })

  test('fill the composer', () => {
    feed(request('set_editor_text', { text: 'draft' }))
    expect(typed).toBe('draft')
  })

  test('take background jobs from their extension event', () => {
    const job = { id: 'bash_1', kind: 'bash', state: 'live', updatedAtMs: 1, view: { title: 'render', blocks: [] } }
    feed(
      { type: 'extension_event', name: 'job_widget_state', data: { v: 1, sessionId: 's', jobs: [job] } },
      { type: 'extension_event', name: 'job_widget_state', data: { v: 2, sessionId: 's', jobs: [] } },
    )
    expect(tab.jobs.shown(Date.now())).toEqual({ jobs: [job as never], more: 0 })
  })
})

describe('settings panel', () => {
  const github = {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    authType: 'oauth',
    status: { configured: true, source: 'stored' },
    loginId: 'login-1',
  }
  const providers = (list: object[]) => ({
    type: 'response',
    command: 'get_auth_providers',
    success: true,
    data: { providers: list },
  })

  beforeEach(() => tab.panel.show('sign-in'))

  test('follows a browser sign-in from start to end and rereads the providers', () => {
    sent = []
    tab.panel.signIn({ ...github, status: { configured: false } } as never, cx)
    feed(
      {
        type: 'device_code',
        provider: 'github-copilot',
        userCode: 'ABCD-1234',
        verificationUri: 'https://example.com',
      },
      { type: 'auth_login_url', provider: 'github-copilot', url: 'https://example.com/device' },
    )
    expect(tab.panel.login).toEqual({
      provider: 'github-copilot',
      code: 'ABCD-1234',
      url: 'https://example.com/device',
    })

    feed({ type: 'auth_login_end', provider: 'github-copilot', success: true })
    expect(tab.panel.login).toBeNull()
    expect(tab.panel.notice).toBe('Signed in to github-copilot.')
    expect(sent).toEqual([
      { type: 'login_start', provider: 'github-copilot' },
      { type: 'get_auth_providers', id: 'auth-providers' },
    ])
    expect(tab.items).toEqual([])
  })

  test("drops a provider's sign-in prompt once the sign-in ends", () => {
    tab.panel.signIn({ ...github, status: { configured: false } } as never, cx)
    feed({ type: 'extension_ui_request', id: 'u1', method: 'input', title: 'GitHub Enterprise URL' })
    expect(tab.ask).toMatchObject({ id: 'u1' })

    feed({ type: 'auth_login_end', provider: 'github-copilot', success: false, error: 'Login cancelled' })
    expect(tab.ask).toBeNull()
    expect(tab.panel.error).toBe('Login cancelled')
  })

  test('signs out only the sign-in it listed', () => {
    feed(providers([github]))
    sent = []
    tab.panel.signOut(tab.panel.providers[0]!)
    expect(sent).toEqual([{ type: 'logout', provider: 'github-copilot', expectedLoginId: 'login-1' }])

    feed({ type: 'response', command: 'logout', success: false, error: 'stale', errorCode: 'stale_login' })
    expect(tab.panel.error).toBe('stale')
    expect(sent.at(-1)).toEqual({ type: 'get_auth_providers', id: 'auth-providers' })
    expect(tab.items).toEqual([])
  })

  test('pins and removes accounts, asking once more before removing', () => {
    tab.panel.showAccounts('openai')
    feed({
      type: 'response',
      command: 'get_provider_accounts',
      success: true,
      data: { accounts: [{ name: 'work', source: 'login', blocked: false, pinned: false }] },
    })
    sent = []
    const work = tab.panel.accounts[0]!
    tab.panel.pin(work)
    tab.panel.remove(work)
    expect(sent).toEqual([{ type: 'account_pin', provider: 'openai', name: 'work' }])

    tab.panel.remove(work)
    feed({ type: 'auth_accounts_changed', provider: 'openai' })
    expect(sent.slice(1)).toEqual([
      { type: 'account_remove', provider: 'openai', name: 'work' },
      { type: 'get_provider_accounts', id: 'provider-accounts', provider: 'openai' },
    ])
  })

  test('saves a trust choice for the folder it read', () => {
    const trust = {
      cwd: '/path/to/project',
      projectTrusted: false,
      requiresTrust: true,
      saved: null,
      locked: false,
      choices: [{ choice: 'trust', label: 'Trust', trusted: true, path: '/path/to/project' }],
    }
    feed({ type: 'response', command: 'get_project_trust', success: true, data: trust })
    sent = []
    tab.panel.setTrust('trust')
    expect(sent).toEqual([{ type: 'set_project_trust', choice: 'trust', expectedCwd: '/path/to/project' }])
  })
})

describe('message queue', () => {
  const steer = { queuedId: 'q_1', text: 'use the other file', mode: 'steer', revision: 1 } as const
  const followUp = { queuedId: 'q_2', text: 'then summarize', mode: 'followUp', revision: 1 } as const
  const cleared = (id: string) => ({
    type: 'response',
    command: 'clear_queue',
    id,
    success: true,
    data: { ordered: [steer, followUp] },
  })
  beforeEach(() => {
    tab.input = { ...tab.input, focus() {} } as never
  })

  test('follows the queue and its modes', () => {
    const data = { ordered: [steer], steeringMode: 'all', followUpMode: 'one-at-a-time' }
    feed({ type: 'response', command: 'get_state', success: true, data })
    expect([tab.queued, tab.steeringMode]).toEqual([[steer], 'all'])

    feed({ type: 'queue_update', steering: [], followUp: [followUp.text], ordered: [followUp] })
    expect(tab.queued).toEqual([followUp])
  })

  test('restores queued messages ahead of the draft, once, only for the copy that asked', () => {
    feed({ type: 'queue_update', ordered: [steer, followUp] })
    typed = 'draft'
    tab.restoreQueue(cx)
    expect(sent).toEqual([{ type: 'clear_queue', id: 'queue-1' }])

    feed(cleared('queue-1'), cleared('queue-1'), cleared('queue-9'))
    expect(typed).toBe('use the other file\n\nthen summarize\n\ndraft')
  })

  test('stop takes the queue back before aborting, as Escape does in the TUI', () => {
    tab.busy = true
    feed({ type: 'queue_update', ordered: [steer, followUp] })
    tab.stop(cx)
    expect(sent).toEqual([{ type: 'clear_queue', id: 'queue-1', abortWillFollow: true }, { type: 'abort' }])

    feed(cleared('queue-1'))
    expect(typed).toBe('use the other file\n\nthen summarize')
  })

  test('edits a queued message in place and gives the draft back', () => {
    feed({ type: 'queue_update', ordered: [steer] })
    typed = 'draft'
    tab.editQueued(steer, cx)
    expect(typed).toBe('use the other file')

    typed = 'use the staging file'
    tab.submit(cx)
    expect(sent).toEqual([
      {
        type: 'edit_queued_message',
        id: 'queue-1',
        queuedId: 'q_1',
        text: 'use the staging file',
        expectedRevision: 1,
      },
    ])
    expect([typed, tab.editing]).toEqual(['draft', null])
  })

  test('puts an edit back in the editor when omo already took the message', () => {
    feed({ type: 'queue_update', ordered: [steer] })
    tab.editQueued(steer, cx)
    typed = 'too late'
    tab.submit(cx)
    feed({
      type: 'response',
      command: 'edit_queued_message',
      id: 'queue-1',
      success: true,
      data: { status: 'already_delivered' },
    })
    expect(typed).toBe('too late')
  })

  test('keeps the edit and the draft when omo takes the message mid-edit', () => {
    feed({ type: 'queue_update', ordered: [steer] })
    typed = 'draft'
    tab.editQueued(steer, cx)
    typed = 'half edited'
    feed({ type: 'queue_update', ordered: [] })
    expect([typed, tab.editing]).toEqual(['half edited\n\ndraft', null])
  })

  test('removes one queued message', () => {
    tab.removeQueued(followUp, cx)
    expect(sent).toEqual([{ type: 'dequeue_message', queuedId: 'q_2', expectedRevision: 1 }])
  })

  test.each([
    ['/steering-mode all', { type: 'set_steering_mode', mode: 'all' }],
    ['/follow-up-mode one-at-a-time', { type: 'set_follow_up_mode', mode: 'one-at-a-time' }],
    ['/steering-mode', { type: 'set_steering_mode', mode: 'all' }],
    ['/steering-mode sometimes', { type: 'prompt', message: '/steering-mode sometimes' }],
  ])('%s', (message, expected) => {
    tab.menuDismissed = true
    typed = message
    tab.submit(cx)
    expect(sent).toEqual([expected as Command])
  })
})

describe('stored history', () => {
  test('splits assistant messages around their tool calls', () => {
    const messages: StoredMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'fix it' }] },
      {
        role: 'assistant',
        model: 'model-b',
        content: [
          { type: 'thinking', thinking: 'plan' },
          { type: 'text', text: 'Looking.' },
          { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.ts' } },
          { type: 'text', text: 'Done.' },
        ],
      },
      { role: 'toolResult', toolCallId: 't1', content: 'contents' },
      { role: 'custom', customType: 'environment-context', content: 'hidden', display: false },
    ]
    feed({ type: 'agent_start' }, { type: 'response', command: 'get_messages', success: true, data: { messages } })

    expect(tab.busy).toBe(false)
    expect(tab.model).toBe('model-b')
    expect(tab.items).toEqual([
      { kind: 'user', text: 'fix it' },
      {
        kind: 'assistant',
        blocks: [
          { type: 'thinking', text: 'plan' },
          { type: 'text', text: 'Looking.' },
        ],
      },
      { kind: 'tool', id: 't1', name: 'read', args: { path: 'a.ts' }, done: true, error: false, result: 'contents' },
      { kind: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
    ])
  })

  test('shows a prompt that invoked skills as their chips and what the person wrote', () => {
    const content =
      'The user explicitly invoked the "debugging" skill.\n\n<skill-instruction name="debugging" location="/s/SKILL.md">\nSteps\n</skill-instruction>\n\n<user-request>\nfix it\n</user-request>'
    feed({ type: 'response', command: 'get_messages', success: true, data: { messages: [{ role: 'user', content }] } })
    expect(tab.items).toEqual([
      { kind: 'skill', names: ['debugging'] },
      { kind: 'user', text: 'fix it' },
    ])
  })

  test('shows summaries and displayed extension messages', () => {
    const messages: StoredMessage[] = [
      { role: 'compactionSummary', summary: 'Earlier work', tokensBefore: 150_000 },
      { role: 'branchSummary', summary: 'Tried another way' },
      { role: 'custom', customType: 'goal', content: 'Goal set', display: true },
    ]
    feed({ type: 'response', command: 'get_messages', success: true, data: { messages } })

    expect(tab.items).toEqual([
      { kind: 'summary', label: 'Compacted from 150K tokens', text: 'Earlier work' },
      { kind: 'summary', label: 'Branch summary', text: 'Tried another way' },
      { kind: 'summary', label: 'goal', text: 'Goal set' },
    ])
  })
})

describe('transcript rendering', () => {
  test('streams a running tool output, whole each time, then keeps its details and images', () => {
    const update = (text: string) => ({
      type: 'tool_execution_update',
      toolCallId: 't1',
      toolName: 'bash',
      partialResult: { content: [{ type: 'text', text }] },
    })
    feed(
      { type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: {} },
      update('one'),
      update('one\ntwo'),
    )
    expect(tab.items[0]).toMatchObject({ done: false, result: 'one\ntwo' })

    const image = { type: 'image', data: 'aGk=', mimeType: 'image/png' }
    feed({
      type: 'tool_execution_end',
      toolCallId: 't1',
      result: { content: [{ type: 'text', text: 'done' }, image], details: { exitCode: 0 } },
    })
    feed(update('late'))
    expect(tab.items[0]).toMatchObject({
      done: true,
      result: 'done',
      details: { exitCode: 0 },
      images: [{ data: 'aGk=', mimeType: 'image/png' }],
    })
    expect(tab.mediaQueue).toEqual([{ key: 't1-0', image: { data: 'aGk=', mimeType: 'image/png' } }])
  })

  test('shows invoked skills, compactions and displayed extension messages', () => {
    feed(
      { type: 'skill_invocation', skills: [{ name: 'debugging', path: '/s/SKILL.md', syntax: 'dollar' }] },
      { type: 'compaction_end', reason: 'threshold', result: { summary: 'So far', tokensBefore: 900 }, aborted: false },
      {
        type: 'compaction_end',
        reason: 'overflow',
        result: null,
        aborted: false,
        errorMessage: 'Compaction failed: quota',
      },
      { type: 'message_start', message: { role: 'custom', customType: 'note', content: 'shown', display: true } },
      { type: 'message_start', message: { role: 'custom', customType: 'ctx', content: 'hidden', display: false } },
    )
    expect(tab.items).toEqual([
      { kind: 'skill', names: ['debugging'] },
      { kind: 'summary', label: 'Compacted from 900 tokens', text: 'So far' },
      { kind: 'error', text: 'Compaction failed: quota' },
      { kind: 'summary', label: 'note', text: 'shown' },
    ])
  })

  test('folds every tool or thinking block at once, dropping folds set by hand', () => {
    tab.toggle('tool-a', cx)
    tab.toggle('think-b', cx)
    tab.toggleAll('tools', cx)
    expect(tab.toolsExpanded).toBe(true)
    expect([...tab.expanded]).toEqual(['think-b'])
    expect(tab.isOpen('tool-a', tab.toolsExpanded)).toBe(true)

    tab.toggleAll('thinking', cx)
    expect(tab.expanded.size).toBe(0)
  })

  test('copies the last reply that has text', () => {
    let copied = ''
    const clip = { notify() {}, write_to_clipboard: (text: string) => (copied = text), timer: { after() {} } } as never
    feed(
      { type: 'message_start', message: { role: 'assistant' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Answer' } },
      { type: 'message_end', message: { role: 'assistant' } },
      { type: 'message_start', message: { role: 'assistant' } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
    )
    tab.copyLastReply(clip)
    expect(copied).toBe('Answer')
    expect(tab.flash).toBe('Copied the last reply')
  })

  test('polls eval cells while their panel is open, in the shape the bridge leaves out of its history', () => {
    tab.toggleEvalCells(cx)
    expect(sent).toEqual([{ type: 'eval_cells.list', id: 'eval-cells' }])
    expect(JSON.stringify(sent[0]).startsWith('{"type":"eval_cells.')).toBe(true)

    const cell = { cellId: 'c1', language: 'js', state: 'detached', startedAtMs: 0, summary: 'Build' }
    feed({ id: 'eval-cells', type: 'response', command: 'eval_cells.list', success: true, data: [cell] })
    tab.peekEvalCell(tab.evalCells[0]!, cx)
    feed({
      type: 'response',
      command: 'eval_cells.stop',
      success: true,
      data: { ...cell, state: 'cancelled', outputTail: 'bye' },
    })
    expect(tab.peeked).toMatchObject({ state: 'cancelled', outputTail: 'bye' })
    expect(tab.evalCells[0]!.state).toBe('cancelled')

    feed({
      type: 'response',
      command: 'eval_cells.list',
      success: false,
      errorCode: 'eval_cells_unavailable',
      error: 'x',
    })
    expect(tab.evalError).toBe('This session has no eval tool.')
    expect(tab.items).toEqual([])
  })
})

describe('following the transcript', () => {
  let offset: number
  let content: number
  const scrollTo = (y: number) => {
    offset = y
    tab.trackScroll()
  }
  beforeEach(() => {
    offset = 0
    content = 2000
    tab.scroll = {
      offset: () => ({ x: 0, y: offset }),
      viewport_size: () => ({ width: 800, height: 400 }),
      content_size: () => ({ width: 800, height: content }),
    } as never
  })

  test('stops once the reader scrolls up, however little', () => {
    scrollTo(1600)
    expect(tab.pinned).toBe(true)

    scrollTo(1590)
    content = 2400
    scrollTo(1590)
    expect(tab.pinned).toBe(false)
  })

  test('flags messages that arrive while the reader is up in the history', () => {
    scrollTo(1600)
    scrollTo(900)
    feed({ type: 'message_start', message: { role: 'user', content: 'hi' } })
    expect(tab.unread()).toBe(true)
  })

  test('resumes once the reader is back at the end', () => {
    scrollTo(1600)
    scrollTo(900)
    scrollTo(1600)
    expect(tab.pinned).toBe(true)
  })

  test('keeps following when shrinking content pulls the offset back', () => {
    scrollTo(1600)
    content = 1960
    scrollTo(1560)
    expect(tab.pinned).toBe(true)
  })

  test('jumps to the latest message on click', () => {
    scrollTo(1600)
    scrollTo(900)
    tab.jumpToLatest(cx)
    expect(tab.pinned).toBe(true)
  })
})

describe('command menu', () => {
  test('lists names starting with the query before names containing it', () => {
    tab.commands = [
      { name: 'renew', source: 'extension', syntax: 'slash' },
      { name: 'goal', source: 'extension', syntax: 'slash' },
    ]
    typed = '/ne'
    expect(tab.menuRows().map((c) => c.label)).toEqual(['/new', '/clone', '/renew'])
  })

  test('keeps $skills and /commands apart', () => {
    tab.commands = [{ name: 'review', source: 'skill', syntax: 'dollar' }]
    typed = '$'
    expect(tab.menuRows().map((c) => c.label)).toEqual(['$review'])
  })

  test('closes once the text is more than a single command word', () => {
    typed = '/new now'
    expect(tab.menu()).toEqual([])
  })

  test('completes the highlighted command with tab', () => {
    typed = '/comp'
    tab.menuKey({ key: 'tab' } as never, keys)
    expect(typed).toBe('/compact ')
    expect(tab.menu()).toEqual([])
  })

  test('completes an @path at the cursor from the listed files', () => {
    tab.files = ['README.md', 'src/', 'src/main.ts', 'docs/my notes.md']
    typed = 'read @mai and more'
    cursor = 'read @mai'.length
    expect(tab.menuRows().map((c) => c.label)).toEqual(['src/main.ts'])
    tab.menuKey({ key: 'tab' } as never, keys)
    expect(typed).toBe('read @src/main.ts and more')
    expect(cursor).toBe('read @src/main.ts'.length)

    typed = 'see @notes'
    cursor = null
    tab.submit(cx)
    expect(typed).toBe('see @"docs/my notes.md" ')
    expect(sent).toEqual([])
  })

  test('searches earlier prompts with ctrl-r', () => {
    feed(
      { type: 'message_start', message: { role: 'user', content: 'fix the login bug' } },
      { type: 'message_start', message: { role: 'user', content: 'write tests' } },
      { type: 'message_start', message: { role: 'user', content: 'fix lint' } },
    )
    tab.composerKey({ keystroke: 'ctrl-r', key: 'r' } as never, keys)
    typed = 'fix'
    expect(tab.menuRows().map((c) => c.label)).toEqual(['fix lint', 'fix the login bug'])
    tab.menuKey({ key: 'down' } as never, keys)
    tab.submit(cx)
    expect(typed).toBe('fix the login bug')
    expect(tab.searching).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('prompt history', () => {
  const press = (keystroke: string) => tab.composerKey({ keystroke, key: keystroke } as never, keys)

  test('steps back through prompts and shell runs and returns to the draft', () => {
    feed(
      { type: 'message_start', message: { role: 'user', content: 'first' } },
      { type: 'bash', id: 'b1', command: 'ls', excludeFromContext: true },
      { type: 'message_start', message: { role: 'user', content: 'second' } },
    )
    typed = 'draft'
    press('up')
    expect(typed).toBe('second')
    press('up')
    expect(typed).toBe('!!ls')
    press('up')
    press('up')
    expect(typed).toBe('first')
    press('down')
    press('down')
    press('down')
    expect(typed).toBe('draft')
  })

  test('leaves up and down to the cursor inside a multi-line prompt', () => {
    feed({ type: 'message_start', message: { role: 'user', content: 'earlier' } })
    typed = 'one\ntwo'
    press('up')
    expect(typed).toBe('one\ntwo')
    cursor = 2
    press('up')
    expect(typed).toBe('earlier')
  })
})

describe('shell runs', () => {
  test('!cmd and !!cmd send bash, keeping !! out of context', () => {
    for (const line of ['!ls -la', '!! git status', '!']) {
      typed = line
      tab.submit(cx)
    }
    expect(sent.map(({ id: _id, ...command }: Record<string, unknown>) => command)).toEqual([
      { type: 'bash', command: 'ls -la' },
      { type: 'bash', command: 'git status', excludeFromContext: true },
      { type: 'prompt', message: '!' },
    ])
  })

  test('stream into a row that ends with the response', () => {
    feed(
      { type: 'bash', id: 'b1', command: 'make' },
      { type: 'bash_execution_update', delta: 'one\n' },
      { type: 'bash_execution_update', delta: 'two\n' },
    )
    expect(tab.runningBash?.output).toBe('one\ntwo\n')
    const data = { output: 'one\ntwo\n', exitCode: 2, cancelled: false, truncated: false }
    feed({ type: 'response', command: 'bash', id: 'b1', success: true, data })
    expect(tab.runningBash).toBeNull()
    expect(tab.items).toEqual([
      { kind: 'bash', id: 'b1', command: 'make', excluded: false, output: 'one\ntwo\n', done: true, result: data },
    ])
  })

  test('come back from the stored transcript', () => {
    const stored = { command: 'pwd', output: '/tmp\n', exitCode: 0, cancelled: false, truncated: false }
    feed({
      type: 'response',
      command: 'get_messages',
      success: true,
      data: { messages: [{ role: 'bashExecution', excludeFromContext: true, ...stored }] },
    })
    expect(tab.items).toMatchObject([{ kind: 'bash', command: 'pwd', excluded: true, output: '/tmp\n', done: true }])
  })
})

describe('images', () => {
  const image = { type: 'image', data: 'aGk=', mimeType: 'image/png' } as const

  test('go with the next prompt, even one without text', () => {
    tab.attachments = [{ name: 'shot.png', image }]
    tab.submit(cx)
    typed = 'and this'
    tab.submit(cx)
    expect(sent).toEqual([
      { type: 'prompt', message: '', images: [image] },
      { type: 'prompt', message: 'and this' },
    ])
  })

  test('show as a count on the prompt that carried them', () => {
    feed({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'look' }, image] } })
    expect(tab.items).toEqual([{ kind: 'user', text: 'look', images: 1 }])
  })
})

describe('Herdr keys', () => {
  const press = (keystroke: string) => {
    const passed: string[] = []
    tab.herdrKey(keystroke, {
      stop_propagation: () => passed.push('stop'),
      propagate: () => passed.push('on'),
    } as never)
    return passed
  }

  test("binds the textarea chords keys.json also binds, copy, and omo's model chords it leaves free", () => {
    bindings = [
      { section: 'global', keys: 'cmd-]', action: 'agent.next' },
      { section: 'global', keys: 'shift-cmd-up', action: 'tab.select:1' },
      { section: 'global', keys: 'cmd-t', action: 'tab.new' },
      { section: 'global', keys: 'ctrl-p', action: 'agent.next' },
      { section: 'terminal', keys: 'cmd-a', action: 'terminal.select_all' },
    ]
    let installed: { keystroke: string; context?: string }[] = []
    tab.bindHerdrKeys({ bind_keys: (b: typeof installed) => (installed = b).length } as never)
    expect(installed.map((b) => [b.keystroke, b.context])).toEqual([
      ['cmd-]', 'OmoComposer > Input'],
      ['cmd-shift-up', 'OmoComposer > Input'],
      ['cmd-c', 'OmoComposer > Input'],
      ['ctrl-l', 'OmoComposer > Input'],
      ['ctrl-shift-p', 'OmoComposer > Input'],
      ['shift-tab', 'OmoComposer > Input'],
    ])
  })

  test("cycles the model and thinking level on omo's chords", () => {
    const keyCx = { stop_propagation() {}, notify() {} } as never
    for (const k of ['ctrl-p', 'ctrl-shift-p', 'shift-tab']) tab.modelKey(k, keyCx)
    expect(sent).toEqual([
      { type: 'cycle_model', direction: 'forward' },
      { type: 'cycle_model', direction: 'backward' },
      { type: 'cycle_thinking_level' },
    ])
  })

  test('runs the model commands keys.json binds, in the copy holding the keyboard', () => {
    tab.command('toggle-fast')
    tab.inputFocused = true
    tab.command('toggle-fast')
    expect(sent).toEqual([{ type: 'set_fast_mode', enabled: true }])
  })

  test('copies the transcript selection unless the input has its own', () => {
    let clipboard = ''
    let range = { start: 0, end: 0 }
    tab.input = { selected_range: () => range } as never
    const copy = () => {
      const passed: string[] = []
      tab.copy({
        write_to_clipboard: (text: string) => (clipboard = text),
        stop_propagation: () => passed.push('stop'),
        propagate: () => passed.push('on'),
      } as never)
      return passed
    }

    tab.select('md-1-0', { text: 'hello' }, cx)
    expect(copy()).toEqual(['stop'])
    expect(clipboard).toBe('hello')

    range = { start: 0, end: 2 }
    expect(copy()).toEqual(['on'])

    range = { start: 0, end: 0 }
    tab.select('user-0', null, cx)
    tab.select('md-1-0', null, cx)
    expect(copy()).toEqual(['on'])
  })

  test('runs the bound command instead of the textarea', () => {
    bindings = [
      { section: 'global', keys: 'cmd-]', action: 'agent.next' },
      { section: 'global', keys: 'cmd-alt-up', action: 'pane.go:up' },
      { section: 'global', keys: 'shift-cmd-up', action: 'tab.select:1' },
    ]
    expect([...press('cmd-]'), ...press('cmd-alt-up'), ...press('cmd-shift-up')]).toEqual(['stop', 'stop', 'stop'])
    expect(ran).toEqual([
      ['agent.next', {}],
      ['pane.go', { direction: 'up' }],
      ['tab.select', { index: 1 }],
    ])
  })

  test("prefers mod:omo and runs this mod's own commands", () => {
    tab.cwd = '/path/to/project'
    tab.inputFocused = true
    bindings = [
      { section: 'global', keys: 'cmd-]', action: 'agent.next' },
      { section: 'mod:omo', keys: 'cmd-]', action: 'omo.new-tab' },
    ]
    expect(press('cmd-]')).toEqual(['stop'])
    expect(ran).toEqual([['tab.new', { folder: '/path/to/project' }]])
  })

  test('leaves the key to the textarea when nothing here can run it', () => {
    bindings = [{ section: 'global', keys: 'cmd-[', action: 'other-mod.thing' }]
    expect([...press('cmd-['), ...press('cmd-]')]).toEqual(['on', 'on'])
    expect(ran).toEqual([])
  })
})

describe('tab name', () => {
  beforeEach(() => {
    tab.key = 'k1'
    tab.cwd = '/path/to/project'
    tab.ownPane = 'p1'
    store['omo.panes'] = { k1: 'p1' }
    paneList = [{ pane: 'p1', tab: 'tb1', terminal: null, mod: 'omo' }]
  })

  test('follows the title omo gives its terminal', () => {
    expect(tab.terminalTitle()).toBe('OmO - project')
    feed({ type: 'session_info_changed', name: 'release prep' })
    expect(tab.terminalTitle()).toBe('OmO - release prep - project')
    feed({ type: 'extension_ui_request', id: 'x1', method: 'setTitle', title: 'custom' })
    expect(tab.terminalTitle()).toBe('custom')
    const question = { id: 'a', header: 'Approach', question: 'Which?', options: [], multiSelect: false }
    feed({ type: 'extension_ui_request', id: 'q1', method: 'question', questions: [question] })
    expect(tab.terminalTitle()).toBe('? Approach')
    feed({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'ls\n-la' } })
    expect(tab.terminalTitle()).toBe('OmO - Running bash: ls -la')
    feed({ type: 'tool_execution_end', toolCallId: 't1' })
    expect(tab.terminalTitle()).toBe('? Approach')
  })

  test('puts tool hooks over tools and follows tool progress like the TUI', () => {
    feed({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'make' } })
    feed({ type: 'tool_execution_start', toolCallId: 'n1', toolName: 'read', parentToolCallId: 't1' })
    expect(tab.terminalTitle()).toBe('OmO - Running bash: make')
    const progress = { details: { progress: { startedAt: 0, activity: 'linking' } } }
    feed({ type: 'tool_execution_update', toolCallId: 't1', toolName: 'bash', partialResult: progress })
    expect(tab.terminalTitle()).toBe('OmO - Running bash: linking')

    const hook = { type: 'tool_hook_status', hookRunId: 'h1', hookName: 'PreToolUse' } as const
    feed({ ...hook, phase: 'start', statusMessage: 'checking\x1b[31m lint' })
    expect(tab.terminalTitle()).toBe('OmO - PreToolUse: checking lint')
    feed({ ...hook, phase: 'update', statusMessage: 'almost' })
    expect(tab.terminalTitle()).toBe('OmO - PreToolUse: almost')
    feed({ ...hook, phase: 'end', statusMessage: 'almost' })
    expect(tab.terminalTitle()).toBe('OmO - Running bash: linking')

    feed({ type: 'agent_end' })
    expect(tab.terminalTitle()).toBe('OmO - project')
  })

  test('names the tab it leads while the name is unset or its own', () => {
    tabList = [{ id: 'tb1', name: '1', named: false }]
    tab.syncTabName()
    expect(ran).toEqual([['tab.rename', { id: 'tb1', name: 'OmO - project' }]])

    tabList = [{ id: 'tb1', name: 'OmO - project', named: true }]
    feed({ type: 'session_info_changed', name: 'release prep' })
    tab.syncTabName()
    expect(ran.at(-1)).toEqual(['tab.rename', { id: 'tb1', name: 'OmO - release prep - project' }])

    ran = []
    tabList = [{ id: 'tb1', name: 'mine', named: true }]
    tab.syncTabName()
    tab.releaseTabName('p1')
    expect(ran).toEqual([])
  })

  test('leaves the tab to an agent leading it', () => {
    paneList = [{ pane: 'p0', tab: 'tb1', terminal: 't1', program: { agent: true } }, ...paneList]
    tabList = [{ id: 'tb1', name: '1', named: false }]
    tab.syncTabName()
    expect(ran).toEqual([])
  })

  test('hands its name back on leaving', () => {
    tabList = [{ id: 'tb1', name: '1', named: false }]
    tab.syncTabName()
    tabList = [{ id: 'tb1', name: 'OmO - project', named: true }]
    tab.releaseTabName('p1')
    expect(ran.at(-1)).toEqual(['tab.rename', { id: 'tb1', name: '' }])
  })

  test('lets go of a pane another session took, so two copies never rename one tab in turn', () => {
    store['omo.panes'] = { k2: 'p1' }
    tabList = [{ id: 'tb1', name: '1', named: false }]
    tab.syncTabName()
    expect(ran).toEqual([])
    expect(tab.ownPane).toBeNull()
  })

  test('takes the keyboard unasked only for its own pane or an unclaimed one', () => {
    let focused = 0
    tab.input = { focus: () => focused++ } as never
    paneList = [{ pane: 'p2', tab: 'tb2', terminal: null, mod: 'omo', focused: true }]
    tab.command('focus')
    tab.ownPane = null
    store['omo.panes'] = { k2: 'p2' }
    tab.command('focus')
    expect(focused).toBe(0)

    store['omo.panes'] = {}
    tab.command('focus')
    expect(focused).toBe(1)
  })
})

describe('submitting', () => {
  test('sends a prompt while idle and steers while busy', () => {
    typed = 'hello'
    tab.submit(cx)
    tab.busy = true
    typed = 'also this'
    tab.submit(cx)
    expect(sent).toEqual([
      { type: 'prompt', message: 'hello' },
      { type: 'steer', message: 'also this' },
    ])
    expect(typed).toBe('')
  })

  test('answers an input question with the text', () => {
    feed({ type: 'extension_ui_request', id: 'q1', method: 'input', title: 'Name?' })
    typed = 'Alice'
    tab.submit(cx)
    expect(sent).toEqual([{ type: 'extension_ui_response', id: 'q1', value: 'Alice' }])
    expect(tab.ask).toBeNull()
  })

  test('answers a question with picks, typed words and a comment, and sends drafts first', () => {
    feed(question('q1', 't1', true))
    Object.assign(tab.drafts.get('q1')!, { picked: { a: ['Red'] }, text: { a: 'darker' }, comment: ' thanks ' })
    tab.draftEdits.set('q1', 0)
    tab.flushProgress()
    tab.submitQuestion(tab.ask as never, cx)
    expect(sent).toEqual([
      {
        type: 'extension_ui_progress',
        id: 'q1',
        answers: { a: { selected: ['Red'], text: 'darker' } },
        comment: ' thanks ',
      },
      {
        type: 'extension_ui_response',
        id: 'q1',
        answers: { a: { selected: ['Red'], text: 'darker' } },
        comment: 'thanks',
      },
    ])
    expect(tab.ask).toBeNull()
  })

  describe('card keys', () => {
    const none = { alt: false, platform: false, control: false, shift: false }
    const press = (key: string) =>
      key === 'escape' ? tab.askKey({ key, keystroke: key, modifiers: none } as never, keys) : arrow(key as never)

    test('arrows pick a select option with Enter, wrapping around', () => {
      feed({ type: 'extension_ui_request', id: 's1', method: 'select', title: 'Which?', options: ['A', 'B', 'C'] })
      expect(press('up')).toBe(true)
      expect(tab.highlighted(tab.ask!)).toBe(2)
      press('down')
      press('down')
      tab.submit(cx)
      expect(sent).toEqual([{ type: 'extension_ui_response', id: 's1', value: 'B' }])
    })

    test('left and right choose No on a confirm', () => {
      feed({ type: 'extension_ui_request', id: 'c1', method: 'confirm', title: 'Sure?', message: 'Really?' })
      press('right')
      tab.submit(cx)
      expect(sent).toEqual([{ type: 'extension_ui_response', id: 'c1', confirmed: false }])
    })

    test('Escape dismisses the card', () => {
      feed({ type: 'extension_ui_request', id: 's1', method: 'select', title: 'Which?', options: ['A'] })
      expect(press('escape')).toBe(true)
      expect(sent).toEqual([{ type: 'extension_ui_response', id: 's1', cancelled: true }])
      expect(tab.ask).toBeNull()
    })

    test('leave the keys to the composer while it holds text', () => {
      feed({ type: 'extension_ui_request', id: 's1', method: 'select', title: 'Which?', options: ['A', 'B'] })
      typed = 'a steer'
      expect(press('down')).toBe(false)
      expect(press('escape')).toBe(false)
      expect(tab.ask?.id).toBe('s1')
    })

    test('Enter picks a question option, moves to the next question, then submits', () => {
      const questions = [
        {
          id: 'a',
          header: 'Color',
          question: 'Which?',
          options: [{ label: 'Red' }, { label: 'Blue' }],
          multiSelect: false,
        },
        { id: 'b', header: 'Size', question: 'Which?', options: [{ label: 'S' }], multiSelect: false },
      ]
      feed({
        type: 'extension_ui_request',
        id: 'q1',
        method: 'question',
        waitForAnswer: true,
        questions,
        deadlineAtMs: 1,
      })
      press('down')
      tab.submit(cx)
      expect(tab.highlighted(tab.ask!)).toBe(2)
      tab.submit(cx)
      expect(tab.highlighted(tab.ask!)).toBe(3)
      tab.submit(cx)
      expect(sent.at(-1)).toEqual({
        type: 'extension_ui_response',
        id: 'q1',
        answers: { a: { selected: ['Blue'] }, b: { selected: ['S'] } },
      })
    })

    test('Escape folds an opened answer-later question instead of dismissing it', () => {
      feed(question('q1', 't1', false))
      tab.opened.add('q1')
      press('escape')
      expect(tab.folded(tab.ask!)).toBe(true)
      expect(press('down')).toBe(false)
      expect(sent).toEqual([])
    })
  })

  test('/answer opens the n-th pending request and /answer skip dismisses the shown one', () => {
    feed(question('q1', 't1', false), question('q2', 't2', false))
    typed = '/answer 2'
    tab.submit(cx)
    expect(tab.ask?.id).toBe('q2')
    expect(tab.folded(tab.ask!)).toBe(false)

    typed = '/answer skip'
    tab.submit(cx)
    expect(sent).toEqual([{ type: 'extension_ui_response', id: 'q2', cancelled: true }])
    expect(tab.ask?.id).toBe('q1')
  })

  test.each([
    ['/new', [{ type: 'new_session' }]],
    ['/compact', [{ type: 'compact' }]],
    ['/compact keep the plan', [{ type: 'compact', customInstructions: 'keep the plan' }]],
    ['/session', [{ type: 'get_session_stats', id: 'stats' }]],
    ['/name release prep', [{ type: 'set_session_name', name: 'release prep' }]],
    ['/rename release prep', [{ type: 'set_session_name', name: 'release prep' }]],
    ['/reload', [{ type: 'reload' }]],
    ['/name', [{ type: 'prompt', message: '/name' }]],
    ['/model openai/gpt-x', [{ type: 'set_model', provider: 'openai', modelId: 'gpt-x', scope: 'session' }]],
    ['/thinking high', [{ type: 'set_thinking_level', level: 'high', scope: 'turn' }]],
    ['/goal ship it', [{ type: 'prompt', message: '/goal ship it' }]],
  ])('%s', (message, expected) => {
    tab.menuDismissed = true
    typed = message
    tab.submit(cx)
    expect(sent).toEqual(expected as Command[])
  })

  test.each([
    ['/login', 'sign-in', { type: 'get_auth_providers', id: 'auth-providers' }],
    ['/logout', 'sign-in', { type: 'get_auth_providers', id: 'auth-providers' }],
    ['/trust', 'trust', { type: 'get_project_trust', id: 'project-trust' }],
  ])('%s opens the settings panel', (message, page, request) => {
    tab.menuDismissed = true
    typed = message
    tab.submit(cx)
    expect(tab.panel.page).toBe(page as never)
    expect(sent).toEqual([request as Command])
  })

  test('queues a follow-up with alt-enter while busy, and prompts while idle', () => {
    typed = 'later'
    tab.submit(cx, true)
    tab.busy = true
    typed = 'after that'
    tab.submit(cx, true)
    expect(sent).toEqual([
      { type: 'prompt', message: 'later' },
      { type: 'follow_up', message: 'after that' },
    ])
  })

  test('picks the highlighted command instead of sending a half-typed one', () => {
    typed = '/ses'
    tab.submit(cx)
    expect(sent).toEqual([])
    expect(typed).toBe('/session ')
  })
})
