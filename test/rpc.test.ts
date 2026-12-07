import { describe, expect, test } from 'bun:test'

import { textOf } from '../src/mod/rpc'

describe('textOf', () => {
  test('returns a string as is', () => {
    expect(textOf('hello')).toBe('hello')
  })

  test('joins text parts and skips the rest', () => {
    const content = [{ type: 'text', text: 'one' }, { type: 'image' }, { type: 'text', text: 'two' }]
    expect(textOf(content)).toBe('one\ntwo')
  })

  test('treats a text part without text as empty', () => {
    expect(textOf([{ type: 'text' }])).toBe('')
  })

  test('returns empty for missing content', () => {
    expect(textOf(undefined)).toBe('')
  })
})
