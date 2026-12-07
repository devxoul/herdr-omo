import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import herdrOmo, { themePalette } from '../src/extension'
import { SESSIONS_COMMAND } from '../src/mod/rpc'
import { TUI_DIR } from '../src/paths'

type Handler = (event: unknown, context: typeof ctx) => void

function fakeOmo() {
  const handlers = new Map<string, Handler>()
  const commands: string[] = []
  return {
    handlers,
    commands,
    api: {
      on: (event: string, handler: Handler) => void handlers.set(event, handler),
      registerCommand: (name: string) => void commands.push(name),
    },
  }
}

const ctx = {
  cwd: '/path/to/project',
  agentDir: '/path/to/agent',
  sessionManager: {
    getSessionId: () => 'session-1',
    getSessionDir: () => '/path/to/sessions',
    getSessionFile: () => undefined,
  },
  ui: { setStatus() {} },
}
const tempDir = () => mkdtempSync(join(tmpdir(), 'homo-theme-'))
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

  test("only reports the theme and lists sessions in the GUI tab's own omo", () => {
    process.env.OMO_TAB_BRIDGE = '1'
    const { handlers, commands, api } = fakeOmo()
    herdrOmo(api)
    expect([...handlers.keys()]).toEqual(['session_start'])
    expect(commands).toEqual([SESSIONS_COMMAND])
  })
})

describe('themePalette', () => {
  test('resolves vars and leaves terminal defaults to Herdr', () => {
    // given
    const file = join(tempDir(), 'theme.json')
    const colors = { accent: 'primary', text: '', muted: 8, dim: 244, border: 196, error: '#e06c75' }
    writeFileSync(file, JSON.stringify({ name: 't', vars: { primary: 'orange', orange: '#fab283' }, colors }))

    // when
    const palette = themePalette(file)

    // then
    expect(palette).toEqual({ accent: '#fab283', muted: 8, dim: '#808080', border: '#ff0000', error: '#e06c75' })
  })

  test('has nothing for a theme without a file', () => {
    expect(themePalette(join(tempDir(), 'system.json'))).toBeUndefined()
  })
})
