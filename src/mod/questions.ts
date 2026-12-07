// What the question card keeps and says, apart from drawing it: a request's draft, the answer it makes, its
// countdown, a permission prompt's parts, and the line a settled question leaves in the transcript.
import type { Ask, QuestionAnswers, QuestionAsk, QuestionOutcome } from './rpc'

export type Draft = { picked: Record<string, string[]>; text: Record<string, string>; comment: string }

export function draftFrom(answers: QuestionAnswers = {}, comment = ''): Draft {
  const draft: Draft = { picked: {}, text: {}, comment }
  for (const [id, answer] of Object.entries(answers)) {
    draft.picked[id] = answer.selected
    if (answer.text) draft.text[id] = answer.text
  }
  return draft
}

// A question counts as answered once it has a pick or typed words; the rest go back as unanswered.
export function draftAnswers(draft: Draft): QuestionAnswers {
  const answers: QuestionAnswers = {}
  for (const id of new Set([...Object.keys(draft.picked), ...Object.keys(draft.text)])) {
    const selected = draft.picked[id] ?? []
    const text = draft.text[id]?.trim()
    if (text) answers[id] = { selected, text }
    else if (selected.length) answers[id] = { selected }
  }
  return answers
}

// A pending request as /answer lists it.
export function askLabel(ask: Ask): string {
  if (ask.method !== 'question') return ask.title.split('\n')[0]!
  const [first] = ask.questions
  const later = ask.waitForAnswer ? '' : ' (answer later)'
  return `${ask.questions.map((q) => q.header).join(', ')}: ${first?.question ?? ''}${later}`
}

export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

// omo titles a permission prompt `Permission required: <permission>`, then the details after a blank line.
export function permissionParts(title: string): { permission: string; details: string } {
  const [head = '', ...rest] = title.split('\n')
  return { permission: head.replace(/^Permission required:\s*/, ''), details: rest.join('\n').trim() }
}

// The TUI's chip for a settled question, `↳ <header>: <answer>`: typed words and the comment quoted, `(no answer)`
// for a question left open, and why it closed when no one answered it here.
export function resolvedNotice(
  ask: QuestionAsk,
  outcome: QuestionOutcome,
  answers: QuestionAnswers,
  comment: string | undefined,
  resolvedBy: string | undefined,
): string {
  const lines = ask.questions.map((q) => {
    const answer = answers[q.id]
    const parts = [...(answer?.selected ?? []), ...(answer?.text ? [`"${answer.text}"`] : [])]
    return `↳ ${q.header}: ${parts.length ? parts.join(', ') : '(no answer)'}`
  })
  if (comment?.trim()) lines.push(`"${comment.trim()}"`)
  const why =
    outcome === 'timed_out'
      ? 'timed out'
      : outcome === 'answered' || outcome === 'comment-submitted'
        ? resolvedBy === 'local_ui'
          ? 'answered in the TUI'
          : resolvedBy === 'control_endpoint'
            ? 'answered elsewhere'
            : ''
        : 'cancelled'
  if (why) lines[lines.length - 1] += ` (${why})`
  return lines.join('\n')
}
