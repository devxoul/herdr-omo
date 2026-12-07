import { describe, expect, test } from 'bun:test'

import type { SessionStats } from '../src/mod/rpc'
import { contextText, formatTokens, retryLabel, usageText } from '../src/mod/status'

const stats = (over: Partial<SessionStats>): SessionStats => ({
  sessionId: 's1',
  userMessages: 1,
  assistantMessages: 1,
  toolCalls: 0,
  tokens: { input: 50_000, output: 10_000, cacheRead: 0, cacheWrite: 0, total: 60_000 },
  cost: 0.45,
  ...over,
})

describe('formatTokens', () => {
  test.each([
    [999, '999'],
    [6_800, '6.8K'],
    [546_000, '546K'],
    [1_000_000, '1M'],
    [1_500_000, '1.5M'],
    [2_000_000_000, '2B'],
  ])('%d is %s', (count, text) => {
    expect(formatTokens(count)).toBe(text)
  })
})

describe('usageText', () => {
  test('shows tokens sent, cache included, and received, and the cost', () => {
    const tokens = { input: 8, output: 10_000, cacheRead: 40_000, cacheWrite: 5_000, total: 55_008 }
    expect(usageText(stats({ tokens }))).toBe('↑45K ↓10K $0.450')
  })

  test('marks a cost that misses unpriced turns', () => {
    expect(usageText(stats({ cost: 0, costUnknown: true }))).toBe('↑50K ↓10K $0.000+?')
  })

  test('is empty before any use', () => {
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    expect(usageText(stats({ tokens, cost: 0 }))).toBe('')
  })
})

describe('contextText', () => {
  test('shows the context used against the window', () => {
    const contextUsage = { tokens: 60_000, contextWindow: 200_000, percent: 30 }
    expect(contextText(stats({ contextUsage }))).toEqual({ text: '60K/200K (30.0%)', percent: 30 })
  })

  test('shows unknown counts just after a compaction', () => {
    const contextUsage = { tokens: null, contextWindow: 200_000, percent: null }
    expect(contextText(stats({ contextUsage }))).toEqual({ text: '?/200K (?)', percent: 0 })
  })

  test('is absent without a context window', () => {
    expect(contextText(stats({}))).toBeNull()
  })
})

describe('retryLabel', () => {
  test('counts down to the next attempt, then says now', () => {
    const retry = { attempt: 2, maxAttempts: 3, until: 10_000 }
    expect(retryLabel(retry, 7_500)).toBe('Retrying (2/3) in 3s…')
    expect(retryLabel(retry, 10_500)).toBe('Retrying (2/3) now…')
  })
})
