import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'

import herdrOmo from '../src/extension'
import { TUI_DIR } from '../src/paths'

type Handler = (event: unknown, ctx: { cwd: string; sessionManager: { getSessionId(): string } }) => void

function fakeOmo() {
  const handlers = new Map<string, Handler>()
  return { handlers, api: { on: (event: string, handler: Handler) => void handlers.set(event, handler) } }
}

const ctx = { cwd: '/path/to/project', sessionManager: { getSessionId: () => 'session-1' } }
const saved = { ...process.env }
const terminal = `test-${crypto.randomUUID()}`
const file = `${TUI_DIR}/${terminal}.json`

beforeEach(() => {
  process.env.HC_TERMINAL_ID = terminal
  delete process.env.OMO_TAB_BRIDGE
})

afterEach(() => {
  process.env = { ...saved }
  rmSync(file, { force: true })
})

describe('herdrOmo', () => {
  test('records the session for its terminal while it runs', () => {
    const { handlers, api } = fakeOmo()
    herdrOmo(api)

    handlers.get('session_start')!({}, ctx)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      sessionId: 'session-1',
      cwd: '/path/to/project',
      pid: process.pid,
    })

    handlers.get('session_shutdown')!({}, ctx)
    expect(existsSync(file)).toBe(false)
  })

  test('does nothing outside herdr', () => {
    delete process.env.HC_TERMINAL_ID
    const { handlers, api } = fakeOmo()
    herdrOmo(api)
    expect(handlers.size).toBe(0)
  })

  test("does nothing in the GUI tab's own omo", () => {
    process.env.OMO_TAB_BRIDGE = '1'
    const { handlers, api } = fakeOmo()
    herdrOmo(api)
    expect(handlers.size).toBe(0)
  })
})
