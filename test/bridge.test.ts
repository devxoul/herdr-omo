import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, watch } from 'node:fs'
import { join } from 'node:path'

import type { Subprocess } from 'bun'

import { sessionRecord, STATE_DIR, stateFile } from '../src/paths'
import { fakeOmo, readLog, ROOT } from './helpers'

const TIMEOUT = 5_000
const running: { proc: Subprocess; key: string; dir: string }[] = []

afterEach(async () => {
  for (const { proc, key, dir } of running.splice(0)) {
    proc.kill()
    await proc.exited
    rmSync(stateFile(key), { force: true })
    rmSync(sessionRecord(key), { force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bridge', () => {
  test('relays omo over TCP and replays the history to every client', async () => {
    const { port, omo } = await startBridge([{ role: 'user', content: 'hi' }])
    const first = await connect(port)

    const history = JSON.parse(await first.next((l) => l.startsWith('{"id":"history"')))
    expect(history.data.messages).toEqual([{ role: 'user', content: 'hi' }])

    first.send({ type: 'prompt', message: 'hello' })
    await first.next((l) => l.includes('"type":"echo"') && l.includes('"hello"'))
    expect(readLog(omo.log).some((e) => e.stdin?.type === 'prompt')).toBe(true)

    const second = await connect(port)
    await second.next((l) => l.includes('"type":"echo"') && l.includes('"hello"'))
    expect(second.lines.map((l) => JSON.parse(l).type ?? JSON.parse(l).id)).toEqual(
      first.lines.map((l) => JSON.parse(l).type ?? JSON.parse(l).id),
    )
    expect(first.lines.some((l) => l.includes('tool_hook_status'))).toBe(false)
    first.close()
    second.close()
  })

  test('relays a request to fill the composer without replaying it', async () => {
    const { port } = await startBridge([])
    const first = await connect(port)
    first.send({ type: 'fill', method: 'set_editor_text', text: 'draft' })
    first.send({ type: 'after' })
    await first.next((l) => l.includes('"type":"echo"') && l.includes('"after"'))
    expect(first.lines.some((l) => l.includes('"type":"echo"') && l.includes('set_editor_text'))).toBe(true)

    const second = await connect(port)
    await second.next((l) => l.includes('"type":"echo"') && l.includes('"after"'))
    expect(second.lines.some((l) => l.includes('"type":"echo"') && l.includes('set_editor_text'))).toBe(false)
    first.close()
    second.close()
  })

  test('passes an API key to omo without keeping it in the replayed history', async () => {
    const { port, omo } = await startBridge([])
    const first = await connect(port)
    first.send({ type: 'login_api_key', provider: 'openrouter', key: 'test-key' })
    first.send({ id: 'probe', type: 'get_commands' })
    await first.next((l) => l.includes('"type":"echo"') && l.includes('"probe"'))
    expect(readLog(omo.log).some((e) => e.stdin?.type === 'login_api_key')).toBe(true)

    const second = await connect(port)
    await second.next((l) => l.startsWith('{"id":"probe"'))
    expect(second.lines.some((l) => l.startsWith('{"type":"login_api_key"'))).toBe(false)
    first.close()
    second.close()
  })

  test('relays eval cell polling without keeping it in the history', async () => {
    const { port } = await startBridge([])
    const first = await connect(port)
    first.send({ type: 'eval_cells.list', id: 'eval-cells' })
    await first.next((l) => l.startsWith('{"id":"eval-cells"'))
    first.send({ type: 'prompt', message: 'after' })
    await first.next((l) => l.includes('"after"'))

    const second = await connect(port)
    await second.next((l) => l.includes('"after"'))
    expect(second.lines.some((l) => l.includes('eval'))).toBe(false)
    first.close()
    second.close()
  })

  test.each([
    ['the last message is the prompt', [{ role: 'user', content: 'hi' }]],
    ['the last message is a tool result', [{ role: 'toolResult', toolCallId: 't1', content: 'ok' }]],
    ['the assistant stopped for tool calls', [{ role: 'assistant', stopReason: 'toolUse', content: [] }]],
  ])('resumes an interrupted turn when %s', async (_name, messages) => {
    expect(await resumed(messages)).toBe(true)
  })

  test.each([
    ['the assistant finished', [{ role: 'assistant', stopReason: 'stop', content: [] }]],
    ['the session is empty', []],
  ])('leaves the session alone when %s', async (_name, messages) => {
    expect(await resumed(messages)).toBe(false)
  })

  test('starts a new history when the session is replaced, and resumes the replacement after a restart', async () => {
    // given
    const { proc, key, port, omo } = await startBridge([])
    const first = await connect(port)
    first.send({ type: 'prompt', message: 'before' })
    await first.next((l) => l.includes('"type":"echo"') && l.includes('"before"'))

    // when
    first.send({ type: 'new_session' })
    await first.next((l) => l.startsWith('{"id":"replaced"'))

    // then
    const second = await connect(port)
    await second.next((l) => l.startsWith('{"id":"replaced"'))
    expect(second.lines.map((l) => JSON.parse(l).type)).toEqual(['session_replaced', 'response'])
    const cwd = JSON.parse(second.lines[0]!).cwd
    expect(JSON.parse(readFileSync(sessionRecord(key), 'utf8'))).toEqual({ sessionId: 'replacement', cwd })
    first.close()
    second.close()

    proc.kill('SIGTERM')
    await proc.exited
    const restarted = await connect((await startBridge([], key, omo)).port)
    await restarted.next((l) => l.startsWith('{"id":"history"'))
    restarted.close()
    expect(
      readLog(omo.log)
        .filter((e) => e.argv)
        .at(-1)?.argv,
    ).toEqual(['--mode', 'rpc', '--auto-title-sessions', '--session-id', 'replacement'])
  })

  test('removes its state file once omo exits on SIGTERM', async () => {
    const { proc, key } = await startBridge([])
    proc.kill('SIGTERM')
    expect(await proc.exited).toBe(0)
    expect(existsSync(stateFile(key))).toBe(false)
  })
})

// The bridge writes resume_session right after recording the history line, so it reaches omo before a probe the
// client sends once it has seen that line.
async function resumed(messages: object[]): Promise<boolean> {
  const { port, omo } = await startBridge(messages)
  const client = await connect(port)
  await client.next((l) => l.startsWith('{"id":"history"'))
  client.send({ id: 'probe', type: 'get_commands' })
  await client.next((l) => l.includes('"probe"'))
  client.close()
  const resume = readLog(omo.log).find((e) => e.stdin?.type === 'resume_session')
  if (resume) expect(resume.stdin).toEqual({ id: 'resume', type: 'resume_session', unlessStopped: true })
  return Boolean(resume)
}

async function startBridge(messages: object[], key = `test-${crypto.randomUUID()}`, omo = fakeOmo()) {
  const file = stateFile(key)
  mkdirSync(STATE_DIR, { recursive: true })
  const ready = new Promise<void>((resolve, reject) => {
    const watcher = watch(STATE_DIR, (_event, name) => {
      if (name !== `${key}.json` || !existsSync(file)) return
      watcher.close()
      clearTimeout(timer)
      resolve()
    })
    const timer = setTimeout(() => {
      watcher.close()
      reject(new Error('the bridge never wrote its state file'))
    }, TIMEOUT)
  })
  const proc = Bun.spawn([process.execPath, join(ROOT, 'src/bridge.ts'), key, omo.dir], {
    env: { ...process.env, ...omo.env, FAKE_OMO_HISTORY: JSON.stringify(messages) },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  running.push({ proc, key, dir: omo.dir })
  await ready
  const { port } = JSON.parse(readFileSync(file, 'utf8')) as { port: number }
  return { proc, key, port, omo }
}

async function connect(port: number) {
  const lines: string[] = []
  const waiters: { match: (line: string) => boolean; resolve: (line: string) => void }[] = []
  let buffer = ''
  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      data(_socket, data) {
        buffer += data.toString()
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          lines.push(line)
          for (const waiter of waiters.filter((w) => w.match(line))) {
            waiters.splice(waiters.indexOf(waiter), 1)
            waiter.resolve(line)
          }
        }
      },
    },
  })
  return {
    lines,
    send: (command: object) => socket.write(`${JSON.stringify(command)}\n`),
    close: () => socket.end(),
    next(match: (line: string) => boolean): Promise<string> {
      const seen = lines.find(match)
      if (seen) return Promise.resolve(seen)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no matching line from the bridge')), TIMEOUT)
        waiters.push({
          match,
          resolve: (line) => {
            clearTimeout(timer)
            resolve(line)
          },
        })
      })
    },
  }
}
