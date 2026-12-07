// The footer's usage and the live status lines, worded as omo's TUI words them (FooterComponent,
// CompactionStatusIndicator, RetryStatusIndicator, describeFallbackExhaustion).
import type { CompactionReason, FallbackFailure, SessionStats } from './rpc'

export type Retry = { attempt: number; maxAttempts: number; until: number }

// Token counts the TUI's way: 999, 6.8K, 546K, 1.5M, 2B.
export function formatTokens(count: number): string {
  const n = Math.round(count)
  const trim = (x: number) => String(Math.round(x * 10) / 10)
  if (n < 1e3) return String(n)
  if (n < 1e4) return `${trim(n / 1e3)}K`
  if (n < 1e6) return `${Math.round(n / 1e3)}K`
  if (n < 1e7) return `${trim(n / 1e6)}M`
  if (n < 1e9) return `${Math.round(n / 1e6)}M`
  if (n < 1e10) return `${trim(n / 1e9)}B`
  return `${Math.round(n / 1e9)}B`
}

export function usageText(stats: SessionStats): string {
  const parts: string[] = []
  // Sent includes the prompt read from and written to the cache, which is most of it on a cached session.
  const sent = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite
  if (sent || stats.tokens.output) parts.push(`↑${formatTokens(sent)} ↓${formatTokens(stats.tokens.output)}`)
  // costUnknown: some turn ran on a model without a price, so the sum is a lower bound.
  if (stats.cost || stats.costUnknown) parts.push(`$${stats.cost.toFixed(3)}${stats.costUnknown ? '+?' : ''}`)
  return parts.join(' ')
}

// `60K/200K (30.0%)`, with ? for the counts omo doesn't know again until the first reply after a compaction.
export function contextText(stats: SessionStats): { text: string; percent: number } | null {
  const usage = stats.contextUsage
  if (!usage) return null
  const tokens = usage.tokens === null ? '?' : formatTokens(usage.tokens)
  const percent = usage.percent === null ? '?' : `${usage.percent.toFixed(1)}%`
  return { text: `${tokens}/${formatTokens(usage.contextWindow)} (${percent})`, percent: usage.percent ?? 0 }
}

export function compactionLabel(reason: CompactionReason): string {
  if (reason === 'overflow') return 'Context overflow detected, compacting…'
  if (reason === 'threshold') return 'Auto-compacting…'
  return 'Compacting context…'
}

export function retryLabel(retry: Retry, now: number): string {
  const seconds = Math.max(0, Math.ceil((retry.until - now) / 1000))
  return `Retrying (${retry.attempt}/${retry.maxAttempts}) ${seconds > 0 ? `in ${seconds}s` : 'now'}…`
}

export function fallbackExhausted(chainKey: string, lastError: string, failures?: FallbackFailure[]): string {
  const why = failures?.length
    ? failures.map((f, i) => `${i === 0 ? '' : 'then '}${f.model}: ${f.error}`).join('\n')
    : lastError
  return `Fallback chain exhausted · ${chainKey}\n${why}`
}
