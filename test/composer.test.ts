import { describe, expect, mock, test } from 'bun:test'

mock.module('herdr', () => ({}))
const { atToken, fileMatches, imageMime } = await import('../src/mod/composer')

describe('atToken', () => {
  test('finds the @path typed up to the cursor', () => {
    expect(atToken('look at @src/ma', 15)).toEqual({ start: 8, query: 'src/ma' })
    expect(atToken('@', 1)).toEqual({ start: 0, query: '' })
    expect(atToken('open @"my no', 12)).toEqual({ start: 5, query: 'my no' })
  })

  test('ignores an @ inside a word or before the cursor', () => {
    expect(atToken('mail me@example', 15)).toBeNull()
    expect(atToken('@src done', 9)).toBeNull()
  })
})

describe('fileMatches', () => {
  const files = ['README.md', 'src/', 'src/main.ts', 'src/mod/', 'src/mod/main.ts', 'test/domain.test.ts']

  test('ranks exact names, then prefixes, then substrings, folders first among equals', () => {
    expect(fileMatches(files, 'main.ts')).toEqual(['src/main.ts', 'src/mod/main.ts'])
    expect(fileMatches(files, 'mo')).toEqual(['src/mod/', 'src/mod/main.ts'])
    expect(fileMatches(files, 'main')).toEqual(['src/main.ts', 'src/mod/main.ts', 'test/domain.test.ts'])
  })

  test("lists the folder's own entries before anything is typed", () => {
    expect(fileMatches(files, '')).toEqual(['src/', 'README.md'])
  })
})

describe('imageMime', () => {
  test('tells images by their first bytes', () => {
    expect(imageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe('image/png')
    expect(imageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(imageMime(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(imageMime(new TextEncoder().encode('just text'))).toBeNull()
  })
})
