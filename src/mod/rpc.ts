// The slice of omo's `--mode rpc` protocol this tab reads and writes
// (senpi packages/coding-agent/src/modes/rpc/rpc-types.ts).

export type Content = string | { type: string; text?: string }[] | undefined

export interface QuestionSpec {
  id: string
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

export type UiRequest = { type: 'extension_ui_request'; id: string; toolCallId?: string } & (
  | { method: 'question'; questions: QuestionSpec[] }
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
  | { method: 'editor' | 'custom_unsupported' }
)

// A choice a widget offers; picking it sends `command` as a prompt, as if typed.
export type WidgetAction = { label: string; command: string }

// The status herdr-omo's extension sets in the tab's omo: the colors of omo's TUI theme, as JSON `OmoTheme`.
export const THEME_STATUS = 'herdr-omo.theme'
// A theme's colors by omo token: hex, or an ANSI index 0-15 for the terminal's (Herdr's) own color.
export type Palette = Record<string, string | number>
export type OmoTheme = { light?: Palette; dark?: Palette }

export type Ask = Extract<UiRequest, { method: 'question' | 'select' | 'confirm' | 'input' }>

interface Message {
  role: string
  content?: Content
  model?: string
  errorMessage?: string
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
  | { role: 'toolResult'; toolCallId: string; content: Content; isError?: boolean }
  | { role: 'custom' | 'bashExecution' }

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
      partialResult?: { details?: { progress?: { activity?: unknown } } }
    }
  | {
      type: 'tool_execution_end'
      toolCallId: string
      isError?: boolean
      result?: { content?: Content }
      parentToolCallId?: string
    }
  | {
      type: 'tool_hook_status'
      phase: 'start' | 'update' | 'end'
      hookRunId: string
      hookName: string
      statusMessage: string
    }
  | { type: 'agent_start' | 'agent_end' }
  | { type: 'session_info_changed'; name?: string }
  | { type: 'extension_ui_response'; id: string; uiRequestId?: string }
  | { type: 'response'; command: 'get_messages'; success: true; data: { messages: StoredMessage[] } }
  | { type: 'response'; command: 'get_commands'; success: true; data: { commands: SlashCommand[] } }
  | { type: 'response'; command: 'get_session_stats'; success: true; data: SessionStats }
  | {
      type: 'response'
      command: 'get_state'
      success: true
      data: { sessionName?: string; model: Model | null; thinkingLevel: ThinkingLevel; fastMode?: boolean }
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
  | {
      type: 'response'
      command:
        | 'prompt'
        | 'steer'
        | 'abort'
        | 'extension_ui_response'
        | 'resume_session'
        | 'new_session'
        | 'compact'
        | 'set_session_name'
        | 'reload'
        | 'set_model'
        | 'set_thinking_level'
        | 'set_fast_mode'
      success: boolean
      error?: string
    }
  | {
      type: 'response'
      command:
        | 'get_messages'
        | 'get_commands'
        | 'get_session_stats'
        | 'get_state'
        | 'get_available_models'
        | 'get_available_thinking_levels'
        | 'cycle_model'
        | 'cycle_thinking_level'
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
  | UiRequest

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
}

export type AnswerResponse =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true }
  | { answers: Record<string, { selected: string[] }> }

export type Command =
  | { type: 'prompt' | 'steer'; message: string }
  | { type: 'abort' | 'new_session' | 'reload' }
  | {
      type:
        | 'get_messages'
        | 'get_commands'
        | 'get_session_stats'
        | 'get_state'
        | 'get_available_models'
        | 'get_available_thinking_levels'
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
  | { type: 'compact'; customInstructions?: string }
  | { type: 'set_session_name'; name: string }
  | ({ type: 'extension_ui_response'; id: string } & AnswerResponse)

export function textOf(content: Content): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n')
}
