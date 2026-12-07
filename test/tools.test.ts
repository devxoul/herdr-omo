import { describe, expect, mock, test } from 'bun:test'

// Module mocks are process-wide, so these match mod.test.ts's whichever file loads first.
const outsideHerdr = (names: string[]) =>
  Object.fromEntries(names.map((name) => [name, () => Promise.reject(new Error(`${name} exists only inside Herdr`))]))
mock.module('gpui-kit', () => ({ ...outsideHerdr(['div', 'image']), View: class {} }))
mock.module('gpui-base', () =>
  outsideHerdr(['h_flex', 'ScrollHandle', 'Textarea', 'TextareaState', 'TextView', 'v_flex']),
)
const { imagesOf, toolBody } = await import('../src/mod/tools')

// Details as omo 2026.12.6 sends them.
describe('toolBody', () => {
  test("shows an edit as its display diff, without the line numbers' sign", () => {
    const details = { diff: ' 1 line one\n-2 line two\n+2 line 2\n 3 line three', patch: '' }
    expect(toolBody('edit', {}, 'ok', details)).toEqual({
      kind: 'diff',
      lines: [
        { sign: ' ', text: '1 line one' },
        { sign: '-', text: '2 line two' },
        { sign: '+', text: '2 line 2' },
        { sign: ' ', text: '3 line three' },
      ],
    })
  })

  test("shows a write as its patch's lines, and a running one as all new", () => {
    const patch = '--- /dev/null\n+++ hello.txt\n@@ -0,0 +1,1 @@\n+hi\n\\ No newline at end of file\n'
    expect(toolBody('write', {}, 'ok', { operation: 'add', patch })).toEqual({
      kind: 'diff',
      lines: [{ sign: '+', text: 'hi' }],
    })
    expect(toolBody('write', { content: 'a\nb' }, undefined, undefined)).toEqual({
      kind: 'diff',
      lines: [
        { sign: '+', text: 'a' },
        { sign: '+', text: 'b' },
      ],
    })
  })

  test('shows a todo as its phases', () => {
    const phases = [{ name: 'Tasks', tasks: [{ content: 'A', status: 'completed' }] }]
    expect(toolBody('todo', {}, 'text', { op: 'done', phases })).toEqual({ kind: 'todo', phases })
  })

  test('falls back to the output text, or nothing without one', () => {
    expect(toolBody('edit', {}, 'Could not find the text', undefined)).toEqual({
      kind: 'text',
      text: 'Could not find the text',
    })
    expect(toolBody('read', {}, '', undefined)).toBeNull()
  })
})

describe('imagesOf', () => {
  test('keeps the image blocks with their data', () => {
    const content = [
      { type: 'text', text: 'Read image file [image/png]' },
      { type: 'image', data: 'aGk=', mimeType: 'image/png' },
      { type: 'image' },
    ]
    expect(imagesOf(content)).toEqual([{ data: 'aGk=', mimeType: 'image/png' }])
    expect(imagesOf('text')).toEqual([])
  })
})
