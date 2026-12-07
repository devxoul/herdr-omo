// Keeps one `omo --mode rpc` session alive for an omo tab and relays its JSONL over a localhost TCP socket,
// because Herdr mods can open TCP sockets but can't spawn long-lived processes or read their stdout.
// Started by the mod through herdr-core (`hc run --bg`), so it outlives Herdr window reloads.
// Usage: bun bridge.ts <key> <cwd>   (key doubles as the omo session id, so reopening resumes it)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import type { Socket } from 'bun'

import { STATE_DIR, stateFile } from './paths'

const [key, cwd] = Bun.argv.slice(2)
if (!key || !cwd) throw new Error('usage: bun bridge.ts <key> <cwd>')

const home = process.env.HOME
const file = stateFile(key)
// Every line both ways, so a mod that reconnects (hot reload, app restart) rebuilds the same transcript.
const history: string[] = []
const pending = new Map<Socket<undefined>, string>()

const omoBin = Bun.which('omo') ?? `${home}/.bun/bin/omo`
// Titled like an interactive session, which omo does only for interactive launches unless asked.
// Background job widgets reach RPC clients only as extension events, which a client has to ask for.
const omo = Bun.spawn([omoBin, '--mode', 'rpc', '--auto-title-sessions', '--session-id', key], {
  cwd,
  // Without the question capability omo asks a question as one plain select per question, losing typed answers,
  // the comment, the deadline and answer-later questions.
  env: { ...process.env, OMO_TAB_BRIDGE: '1', OMO_RPC_CLIENT_CAPABILITIES: 'extension_events,question' },
  stdin: 'pipe',
  stdout: 'pipe',
  stderr: 'inherit',
})
// A session handed over from the TUI already has messages; its answer heads the history so the tab shows them.
omo.stdin.write(`${JSON.stringify({ id: 'history', type: 'get_messages' })}\n`)
omo.stdin.flush()

const server = Bun.listen<undefined>({
  hostname: '127.0.0.1',
  port: 0,
  socket: {
    open(socket) {
      pending.set(socket, '')
      send(socket, history.map((line) => `${line}\n`).join(''))
    },
    data(_socket, data) {
      for (const line of data.toString().split('\n')) {
        if (!line.trim()) continue
        // An API key goes to omo only: the history is replayed to every tab that connects.
        if (!line.startsWith('{"type":"login_api_key"')) record(line)
        omo.stdin.write(`${line}\n`)
      }
      omo.stdin.flush()
    },
    drain(socket) {
      send(socket, '')
    },
    close(socket) {
      pending.delete(socket)
    },
  },
})

mkdirSync(STATE_DIR, { recursive: true })
writeFileSync(file, JSON.stringify({ port: server.port, pid: process.pid, cwd }))
for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) {
  // Wait for omo to let go of the session: a TUI taking it over next would otherwise find it still held.
  // The state file is the signal that the session is free, so it goes last.
  process.on(signal, async () => {
    omo.kill()
    await Promise.race([omo.exited, Bun.sleep(10_000)])
    releaseState()
    process.exit(0)
  })
}

const decoder = new TextDecoder()
let buffer = ''
for await (const chunk of omo.stdout) {
  buffer += decoder.decode(chunk, { stream: true })
  let newline: number
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    // Per-hook progress ticks run into the hundreds per turn and the tab never shows them.
    if (!line || line.startsWith('{"type":"tool_hook_status"')) continue
    // Filling the composer is a one-off act: replayed to a reconnecting tab, it would overwrite what was typed since.
    if (line.includes('"method":"set_editor_text"')) broadcast(line)
    else record(line)
    if (line.startsWith('{"id":"history"')) resumeIfInterrupted(line)
  }
}

await omo.exited
releaseState()
server.stop(true)
process.exit(0)

// A turn cut off by its previous host ending (a hand-off mid-run, a crash) comes back paused, and the TUI resumes it
// on start. The stored transcript tells: it ends on the person's prompt or on tool calls with no reply.
// A turn the person stopped or that ended in an error ends on an assistant message and is left alone.
function resumeIfInterrupted(line: string) {
  const messages = (JSON.parse(line) as { data?: { messages?: { role: string; stopReason?: string }[] } }).data
    ?.messages
  const last = messages?.filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'toolResult').at(-1)
  const cutOff =
    last?.role === 'user' ||
    last?.role === 'toolResult' ||
    (last?.role === 'assistant' && last.stopReason === 'toolUse')
  if (!cutOff) return
  // omo holds an interrupted session paused until a client resumes it; `unlessStopped` leaves a run the person
  // stopped alone. (`continue_from_leaf` won't do: it refuses a transcript that ends on the person's prompt.)
  const resume = { id: 'resume', type: 'resume_session', unlessStopped: true }
  omo.stdin.write(`${JSON.stringify(resume)}\n`)
  omo.stdin.flush()
}

// A replacement bridge may already have written its own state while this one shuts down; leave that file alone.
function releaseState() {
  try {
    if (JSON.parse(readFileSync(file, 'utf8')).pid === process.pid) rmSync(file, { force: true })
  } catch {}
}

function record(line: string) {
  history.push(line)
  broadcast(line)
}

function broadcast(line: string) {
  for (const socket of pending.keys()) send(socket, `${line}\n`)
}

// Bun sockets write partially under backpressure; keep the rest and finish on drain.
function send(socket: Socket<undefined>, text: string) {
  const queued = (pending.get(socket) ?? '') + text
  const written = queued ? socket.write(queued) : 0
  pending.set(socket, queued.slice(written))
}
