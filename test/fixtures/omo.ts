// Stands in for the omo CLI. Every invocation's argv and stdin lines go to $FAKE_OMO_LOG as JSON lines.
// `omo --mode rpc` answers `get_messages` with $FAKE_OMO_HISTORY (a JSON message list), replaces its session on
// `new_session` as omo announces it, answers `eval_cells.*` with no cells, and echoes every other command.
import { appendFileSync } from 'node:fs'

const log = (entry: object) => appendFileSync(process.env.FAKE_OMO_LOG!, `${JSON.stringify(entry)}\n`)
const out = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`)

const argv = Bun.argv.slice(2)
log({ argv })
if (argv[0] !== '--mode') process.exit(0)

let buffer = ''
for await (const chunk of Bun.stdin.stream()) {
  buffer += new TextDecoder().decode(chunk)
  let newline: number
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    const command = JSON.parse(line) as { id?: string; type: string }
    log({ stdin: command })
    if (command.type === 'get_messages') {
      const messages = JSON.parse(process.env.FAKE_OMO_HISTORY ?? '[]')
      out({ id: command.id, type: 'response', command: 'get_messages', success: true, data: { messages } })
      out({ type: 'tool_hook_status', hook: 'noise' })
    } else if (command.type === 'new_session')
      out({ type: 'session_replaced', durableSessionId: 'replacement', cwd: process.cwd() })
    else if (command.type.startsWith('eval_cells.'))
      out({ id: command.id, type: 'response', command: command.type, success: true, data: [] })
    else out({ type: 'echo', command })
  }
}
