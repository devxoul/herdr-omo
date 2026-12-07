import { describe, expect, test } from 'bun:test'

import { bridgeName, STATE_DIR, stateFile } from '../src/paths'

describe('stateFile', () => {
  test('puts the key in the state dir', () => {
    expect(stateFile('abc')).toBe(`${STATE_DIR}/abc.json`)
  })
})

describe('bridgeName', () => {
  test('prefixes the key', () => {
    expect(bridgeName('abc')).toBe('omo-tab-abc')
  })

  test('caps the name at 32 characters for herdr-core', () => {
    const name = bridgeName('0123456789abcdef0123456789abcdef')
    expect(name).toHaveLength(32)
    expect(name).toBe('omo-tab-0123456789abcdef01234567')
  })

  test('lowercases the key', () => {
    expect(bridgeName('ABC')).toBe('omo-tab-abc')
  })
})
