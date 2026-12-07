// The slice of omo's `--mode rpc` protocol this tab reads and writes
// (senpi packages/coding-agent/src/modes/rpc/rpc-types.ts).

// Classic `--mode rpc` (the bridge's) never applies `media_placeholders`, so tool-result images arrive inline as
// `{type: 'image', data, mimeType}`.
export type Content = string | { type: string; text?: string; data?: string; mimeType?: string }[] | undefined

export interface QuestionSpec {
  id: string
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

// A select with toolCallId is a permission prompt for that call. A question with waitForAnswer false is answered
// later: its tool call ends at once and the answer reaches the model as a user message. The host owns a question's
// deadline and moves it with every draft (question_updated).
export type UiRequest = { type: 'extension_ui_request'; id: string; toolCallId?: string } & (
  | { method: 'question'; questions: QuestionSpec[]; waitForAnswer: boolean; deadlineAtMs: number }
  | { method: 'select'; title: string; options: string[] }
  | { method: 'confirm'; title: string; message: string }
  | { method: 'input'; title: string; placeholder?: string }
  | { method: 'notify'; message: string; notifyType?: 'info' | 'warning' | 'error' }
  | { method: 'setTitle'; title: string }
  | { method: 'setStatus'; statusKey: string; statusText?: string }
  | {
      method: 'setWidget'
      widgetKey: string
      widgetLines?: string[]
      widgetPlacement?: 'aboveEditor' | 'belowEditor'
      widgetActions?: WidgetAction[]
    }
  | { method: 'setSubagentCost'; costUsd?: number }
  | { method: 'set_editor_text'; text: string }
  | { method: 'editor'; title: string; prefill?: string }
  | { method: 'custom_unsupported' }
)

// A choice a widget offers; picking it sends `command` as a prompt, as if typed.
export type WidgetAction = { label: string; command: string }

export type QuestionAnswers = Record<string, { selected: string[]; text?: string }>
export type QuestionOutcome =
  | 'answered'
  | 'comment-submitted'
  | 'timed_out'
  | 'cancelled'
  | 'orphaned-after-restart'
  | 'unavailable'

// The status herdr-omo's extension sets in the tab's omo: the colors of omo's TUI theme, as JSON `OmoTheme`.
export const THEME_STATUS = 'herdr-omo.theme'
// A theme's colors by omo token: hex, or an ANSI index 0-15 for the terminal's (Herdr's) own color.
export type Palette = Record<string, string | number>
export type OmoTheme = { light?: Palette; dark?: Palette }

// The status herdr-omo's extension sets in answer to SESSIONS_COMMAND: this folder's saved sessions, as JSON
// `SavedSession[]`. No RPC command lists saved sessions; the extension reads them with omo's own SessionManager.
export const SESSIONS_STATUS = 'herdr-omo.sessions'
export const SESSIONS_COMMAND = 'herdr-omo-sessions'
export interface SavedSession {
  path: string
  name?: string
  firstMessage: string
  modified: string
  messageCount: number
}

export type Ask = Extract<UiRequest, { method: 'question' | 'select' | 'confirm' | 'input' | 'editor' }>
export type QuestionAsk = Extract<Ask, { method: 'question' }>

// A steer or follow-up omo holds until the running turn can take it, in the order it was sent.
export interface QueuedInput {
  queuedId: string
  text: string
  mode: 'steer' | 'followUp'
  revision: number
}

export type QueueMode = 'all' | 'one-at-a-time'

interface Message {
  role: string
  content?: Content
  model?: string
  errorMessage?: string
  // A `custom` message (an extension's) shows only when `display` is set.
  customType?: string
  display?: boolean
}

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// The fields of omo's Model this tab reads.
export interface Model {
  provider: string
  id: string
  name?: string
  reasoning?: boolean
}

export type StoredMessage =
  | { role: 'user'; content: Content }
  | {
      role: 'assistant'
      model?: string
      errorMessage?: string
      content: (
        | { type: 'text'; text: string }
        | { type: 'thinking'; thinking: string }
        | { type: 'toolCall'; id: string; name: string; arguments?: Record<string, unknown> }
      )[]
    }
  | { role: 'toolResult'; toolCallId: string; content: Content; isError?: boolean; details?: unknown }
  | ({ role: 'bashExecution'; excludeFromContext?: boolean } & BashResult & { command: string })
  | { role: 'custom'; customType: string; content: Content; display: boolean }
  | { role: 'branchSummary'; summary: string }
  | { role: 'compactionSummary'; summary: string; tokensBefore: number }

// A `bash` command's outcome; exitCode is absent when the run was cancelled.
export interface BashResult {
  output: string
  exitCode?: number
  cancelled: boolean
  truncated: boolean
  fullOutputPath?: string
}

// A session file entry: messages, plus bookkeeping (custom, model_change, label, ...) the tab skips.
export interface SessionEntry {
  type: string
  id: string
  parentId: string | null
  message?: StoredMessage
  summary?: string
}

export interface TreeNode {
  entry: SessionEntry
  children: TreeNode[]
  label?: string
}

// A detached eval cell, as `eval_cells.list` / `eval_cells.peek` / `eval_cells.stop` describe it.
export interface EvalCell {
  cellId: string
  language: string
  state: 'queued' | 'running' | 'detached' | 'completed' | 'failed' | 'cancelled'
  startedAtMs: number
  summary?: string
  outputTail?: string
}

export type AssistantEvent =
  | { type: 'text_start' | 'thinking_start'; contentIndex: number }
  | { type: 'text_delta' | 'thinking_delta'; contentIndex: number; delta: string }
  | { type: 'text_end' | 'thinking_end'; contentIndex: number; content?: string }
  | { type: 'toolcall_start' | 'toolcall_delta' | 'toolcall_end'; contentIndex: number }

export type Event =
  | { type: 'message_start' | 'message_end'; message: Message }
  | { type: 'message_update'; assistantMessageEvent: AssistantEvent }
  // parentToolCallId marks a call another tool made through ctx.executeTool().
  | {
      type: 'tool_execution_start'
      toolCallId: string
      toolName: string
      args?: Record<string, unknown>
      parentToolCallId?: string
    }
  | {
      type: 'tool_execution_update'
      toolCallId: string
      toolName: string
      // The output so far, whole each time, and the tool's progress.
      partialResult?: { content?: Content; details?: { progress?: { activity?: unknown } } }
    }
  | {
      type: 'tool_execution_end'
      toolCallId: string
      isError?: boolean
      result?: { content?: Content; details?: unknown }
      parentToolCallId?: string
    }
  | { type: 'skill_invocation'; skills: { name: string; path: string; syntax: 'slash' | 'dollar' }[] }
  | {
      type: 'tool_hook_status'
      phase: 'start' | 'update' | 'end'
      hookRunId: string
      hookName: string
      statusMessage: string
    }
  | { type: 'agent_start' | 'agent_end' }
  // The bridge echoes what this tab sent, so a shell run's row starts from its own command, live or replayed.
  | Extract<Command, { type: 'bash' }>
  // Untagged in practice, whatever rpc.md says: omo runs one shell command at a time.
  | { type: 'bash_execution_update'; delta: string }
  | { type: 'response'; command: 'bash'; id: string; success: true; data: BashResult }
  | { type: 'response'; command: 'bash'; id: string; success: false; error?: string }
  | { type: 'session_info_changed'; name?: string }
  // Another session now runs behind the connection (new_session, fork, clone, switch_session), whoever asked.
  | { type: 'session_replaced'; durableSessionId: string; cwd: string; sessionName?: string }
  | { type: 'entry_appended'; entry: SessionEntry }
  | { type: 'extension_ui_response'; id: string; uiRequestId?: string }
  | { type: 'extension_ui_progress'; id: string; answers?: QuestionAnswers; comment?: string }
  | { type: 'question_updated'; id: string; deadlineAtMs: number }
  | {
      type: 'question_resolved'
      id: string
      outcome: QuestionOutcome
      resolvedBy?: 'local_ui' | 'rpc_connection' | 'control_endpoint'
      answers: QuestionAnswers
      comment?: string
    }
  | { type: 'response'; command: 'get_messages'; success: true; data: { messages: StoredMessage[] } }
  | { type: 'response'; command: 'get_commands'; success: true; data: { commands: SlashCommand[] } }
  | { type: 'response'; id?: string; command: 'get_session_stats'; success: true; data: SessionStats }
  | { type: 'response'; command: 'eval_cells.list'; success: true; data: EvalCell[] }
  | { type: 'response'; command: 'eval_cells.peek' | 'eval_cells.stop'; success: true; data: EvalCell }
  | {
      type: 'response'
      command: 'eval_cells.list' | 'eval_cells.peek' | 'eval_cells.stop'
      success: false
      error?: string
      errorCode?: string
    }
  | {
      type: 'response'
      command: 'get_state'
      success: true
      data: {
        sessionName?: string
        model: Model | null
        thinkingLevel: ThinkingLevel
        fastMode?: boolean
        ordered?: QueuedInput[]
        steeringMode?: QueueMode
        followUpMode?: QueueMode
        autoCompactionEnabled: boolean
        isCompacting: boolean
      }
    }
  | { type: 'response'; command: 'get_available_models'; success: true; data: { models: Model[] } }
  | { type: 'response'; command: 'get_available_thinking_levels'; success: true; data: { levels: ThinkingLevel[] } }
  | {
      type: 'response'
      command: 'cycle_model'
      success: true
      data: { model: Model; thinkingLevel: ThinkingLevel } | null
    }
  | { type: 'response'; command: 'cycle_thinking_level'; success: true; data: { level: ThinkingLevel } | null }
  | { type: 'queue_update'; ordered: QueuedInput[] }
  | { type: 'response'; command: 'clear_queue'; id?: string; success: true; data: { ordered: QueuedInput[] } }
  | {
      type: 'response'
      command: 'edit_queued_message'
      id?: string
      success: true
      data: { status: 'edited' | 'already_delivered' | 'not_found' | 'conflict' }
    }
  | {
      type: 'response'
      id?: string
      command: 'get_tree'
      success: true
      data: { tree: TreeNode[]; leafId: string | null }
    }
  | {
      type: 'response'
      id?: string
      command: 'get_fork_messages'
      success: true
      data: { messages: { entryId: string; text: string }[] }
    }
  | { type: 'response'; id?: string; command: 'navigate_tree'; success: true; data: { editorText?: string } }
  | { type: 'response'; id?: string; command: 'fork'; success: true; data: { text: string; cancelled: boolean } }
  | { type: 'response'; command: 'export_html' | 'export_jsonl'; success: true; data: { path: string } }
  | {
      type: 'response'
      id?: string
      command:
        | 'prompt'
        | 'steer'
        | 'follow_up'
        | 'dequeue_message'
        | 'set_steering_mode'
        | 'set_follow_up_mode'
        | 'abort'
        | 'extension_ui_response'
        | 'extension_ui_progress'
        | 'resume_session'
        | 'new_session'
        | 'compact'
        | 'abort_compaction'
        | 'set_auto_compaction'
        | 'abort_retry'
        | 'set_session_name'
        | 'reload'
        | 'set_model'
        | 'set_thinking_level'
        | 'set_fast_mode'
        | 'abort_bash'
        | 'edit_user_message'
        | 'edit_assistant_message'
        | 'set_label'
        | 'clone'
        | 'switch_session'
      success: boolean
      error?: string
    }
  | {
      type: 'response'
      id?: string
      command:
        | 'get_messages'
        | 'get_commands'
        | 'get_session_stats'
        | 'get_state'
        | 'get_available_models'
        | 'get_available_thinking_levels'
        | 'cycle_model'
        | 'cycle_thinking_level'
        | 'clear_queue'
        | 'edit_queued_message'
        | 'get_tree'
        | 'get_fork_messages'
        | 'navigate_tree'
        | 'fork'
        | 'export_html'
        | 'export_jsonl'
      success: false
      error?: string
    }
  | { type: 'commands_changed'; commands: SlashCommand[] }
  // Any change of model, thinking level or fast mode, whoever made it (this tab, an extension, a retry fallback).
  | { type: 'model_changed'; model: Model; thinkingLevel: ThinkingLevel }
  | { type: 'thinking_level_changed'; level: ThinkingLevel }
  | { type: 'service_tier_changed'; fastMode: boolean }
  // Sent only because the bridge advertises `extension_events`; the tab reads `job_widget_state` (jobs.ts).
  | { type: 'extension_event'; name: string; data?: unknown }
  | { type: 'compaction_start'; reason: CompactionReason }
  | {
      type: 'compaction_end'
      reason: CompactionReason
      result: { summary: string; tokensBefore: number } | null
      aborted: boolean
      errorMessage?: string
    }
  | { type: 'auto_retry_start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'auto_retry_end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'retry_fallback_exhausted'; chainKey: string; lastError: string; failures?: FallbackFailure[] }
  // rpc-session-event-types.d.ts RpcAccountFailoverEvent: the provider moved this session to another account.
  | { type: 'account_failover'; provider: string; from: string; to: string; reason: string }
  | UiRequest
  | AuthEvent

// Sign-in, accounts and project trust (senpi docs/rpc.md "OAuth login", "Account display names",
// "Workspace trust and project settings").
export type AuthEvent =
  | { type: 'auth_login_url'; provider: string; url: string }
  | { type: 'device_code'; provider: string; userCode: string; verificationUri: string }
  | { type: 'auth_login_progress'; provider: string; text: string }
  | { type: 'auth_login_end'; provider: string; success: boolean; error?: string; replaced?: 'api_key' | 'oauth' }
  | { type: 'auth_accounts_changed'; provider: string }
  | {
      type: 'response'
      command: 'get_auth_providers'
      success: true
      data: { providers: AuthProvider[]; storeError?: { kind: string; reason: string }; storeBusy?: true }
    }
  | { type: 'response'; command: 'get_provider_accounts'; success: true; data: { accounts: ProviderAccount[] } }
  | { type: 'response'; command: 'get_project_trust' | 'set_project_trust'; success: true; data: ProjectTrust }
  | {
      type: 'response'
      command: 'logout'
      success: true
      data?: { notices?: string[]; status?: 'revoked' | 'remote_revocation_unconfirmed' }
    }
  | {
      type: 'response'
      command: 'account_remove'
      success: true
      data?: { next?: { name: string } | null; notice?: string }
    }
  | { type: 'response'; command: 'login_api_key'; success: true; data?: { replaced?: 'oauth' } }
  | {
      type: 'response'
      command: 'login_start' | 'login_cancel' | 'account_pin'
      success: true
    }
  | { type: 'response'; command: AuthCommand['type']; success: false; error?: string; errorCode?: string }

export interface AuthProvider {
  id: string
  name: string
  authType: 'oauth' | 'api_key'
  status: { configured: boolean; source?: string; label?: string }
  keyHint?: string
  loginId?: string
}

export interface ProviderAccount {
  name: string
  displayName?: string
  source: 'login' | 'import' | 'env'
  blocked: boolean
  blockedReason?: 'auth_error' | 'rate_limit' | 'disabled'
  pinned: boolean
  signedOut?: boolean
  email?: string
  active?: boolean
  paused?: true
}

export interface ProjectTrust {
  cwd: string
  projectTrusted: boolean
  requiresTrust: boolean
  saved: { path: string; trusted: boolean } | null
  locked: boolean
  choices: { choice: string; label: string; trusted: boolean; path: string }[]
}

export type AuthCommand =
  | { type: 'get_auth_providers' | 'get_project_trust'; id: string }
  | { type: 'get_provider_accounts'; id: string; provider: string }
  | { type: 'login_start' | 'login_cancel'; provider: string }
  | { type: 'login_api_key'; provider: string; key: string }
  | { type: 'logout'; provider: string; expectedLoginId?: string }
  | { type: 'account_pin'; provider: string; name: string | null }
  | { type: 'account_remove'; provider: string; name: string }
  | { type: 'set_project_trust'; choice: string; expectedCwd: string }

export type CompactionReason = 'manual' | 'threshold' | 'overflow'
export type FallbackFailure = { model: string; reason: string; error: string }

// omo's list of what a prompt can invoke: extension commands (`/goal`) and skills (`$skill:name`).
export interface SlashCommand {
  name: string
  description?: string
  source: 'extension' | 'prompt' | 'skill'
  syntax: 'slash' | 'dollar'
}

export interface SessionStats {
  sessionId: string
  userMessages: number
  assistantMessages: number
  toolCalls: number
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
  cost: number
  costUnknown?: true
  // Omitted without a model or context window; tokens and percent are null just after a compaction.
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null }
}

export type Image = { type: 'image'; data: string; mimeType: string }

export type AnswerResponse =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true }
  | { answers: QuestionAnswers; comment?: string }

export type Command =
  | { type: 'prompt' | 'steer' | 'follow_up'; message: string; images?: Image[] }
  | { type: 'clear_queue'; id: string; abortWillFollow?: boolean }
  | { type: 'dequeue_message'; queuedId: string; expectedRevision: number }
  | { type: 'edit_queued_message'; id: string; queuedId: string; text: string; expectedRevision: number }
  | { type: 'set_steering_mode' | 'set_follow_up_mode'; mode: QueueMode }
  | { type: 'abort' | 'new_session' | 'reload' | 'abort_compaction' | 'abort_retry' | 'abort_bash' | 'clone' }
  | { type: 'set_auto_compaction'; enabled: boolean }
  | { type: 'bash'; id: string; command: string; excludeFromContext?: boolean }
  | {
      type:
        | 'get_messages'
        | 'get_commands'
        | 'get_session_stats'
        | 'get_state'
        | 'get_available_models'
        | 'get_available_thinking_levels'
        | 'get_tree'
        | 'get_fork_messages'
      id: string
    }
  // scope: 'session' switches this session only, as the TUI's model picker does; without it omo also moves the
  // default model new sessions open on.
  | { type: 'set_model'; provider: string; modelId: string; scope: 'session' }
  | { type: 'cycle_model'; direction: 'forward' | 'backward' }
  | { type: 'cycle_thinking_level' }
  // scope: 'turn' sets this session's level, as the TUI's thinking selector does, without remembering it for the model.
  | { type: 'set_thinking_level'; level: string; scope: 'turn' }
  | { type: 'set_fast_mode'; enabled: boolean }
  // Selects like the TUI's /tree: a prompt moves the leaf to its parent and comes back as editorText.
  | { type: 'navigate_tree' | 'fork'; id: string; entryId: string }
  | { type: 'edit_user_message' | 'edit_assistant_message'; id: string; entryId: string; text: string }
  | { type: 'set_label'; entryId: string; label?: string }
  | { type: 'switch_session'; sessionPath: string }
  | { type: 'export_html' | 'export_jsonl'; outputPath?: string }
  | { type: 'eval_cells.list'; id: string }
  | { type: 'eval_cells.peek'; id: string; cellId: string; tailBytes?: number }
  | { type: 'eval_cells.stop'; id: string; cellId: string }
  | { type: 'compact'; customInstructions?: string }
  | { type: 'set_session_name'; name: string }
  | ({ type: 'extension_ui_response'; id: string } & AnswerResponse)
  | AuthCommand
  | { type: 'extension_ui_progress'; id: string; answers: QuestionAnswers; comment: string }

export function textOf(content: Content): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n')
}
