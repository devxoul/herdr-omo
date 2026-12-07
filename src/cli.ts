#!/usr/bin/env bun
// homo: omo as a herdr GUI.
//   homo [prompt...]                                    open the GUI here, optionally starting with a prompt
//   homo gui --pane <p> --terminal <t>                  hand the omo TUI in that pane to a GUI pane in its place
//   homo tui --pane <p> --key <k> --cwd <d> [--shell <t>]  hand a GUI pane's session back to an omo TUI
//   homo shell --pane <p> --key <k> --shell <t>          end the GUI and bring back the shell it replaced
//   homo ensure --key <k> --cwd <d>                     start the session's bridge if needed and print its port
//   homo install                                        build the mod into Herdr and register the omo extension
//   homo uninstall                                      undo `homo install`
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { fail } from './fail'
import { checkMod, install, uninstall } from './install'
import { bridgeName, sessionRecord, stateFile, TUI_DIR } from './paths'

// Herdr runs this from mods with a bare environment, so name every program by its full path.
const HOME = homedir()
const HC = Bun.which('hc') ?? `${HOME}/.local/bin/hc`
const HERDR = Bun.which('herdr-app') ?? `${HOME}/.local/bin/herdr-app`
const BUN = process.execPath

type PaneContent = { mod: string; props: object } | { argv: string[] }

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    pane: { type: 'string' },
    terminal: { type: 'string' },
    key: { type: 'string' },
    cwd: { type: 'string' },
    shell: { type: 'string' },
  },
})

switch (positionals[0]) {
  case 'ensure':
    console.log(await ensureBridge(need('key'), need('cwd')))
    break
  case 'gui':
    await tuiToGui(need('pane'), need('terminal'))
    break
  case 'tui':
    await guiToTui(need('pane'), need('key'), need('cwd'), values.shell)
    break
  case 'shell':
    await stopBridge(need('key'))
    await restoreShell(need('pane'), need('shell'))
    rmSync(sessionRecord(need('key')), { force: true })
    break
  case 'install':
    await install()
    break
  case 'uninstall':
    await uninstall()
    break
  default:
    checkMod()
    await open(positionals.join(' ').trim())
}

async function open(prompt: string) {
  const key = randomUUID()
  const cwd = process.cwd()
  if (prompt) {
    const port = await ensureBridge(key, cwd)
    await sendLine(port, { type: 'prompt', message: prompt })
  }
  const own = await ownPane()
  if (!own) return void (await herdr('tab.new', { name: 'omo', mod: 'omo', props: { key, cwd } }))
  // Run from a herdr terminal, the GUI takes that pane's place: the mod parks the shell as it starts. Parked, not
  // closed, so the GUI can bring it back (`homo shell`) the way quitting omo returns to the prompt.
  const gui = await split(own.pane, { mod: 'omo', props: { key, cwd, shell: own.terminal } })
  await herdr('pane.focus', { pane: gui })
}

async function ownPane(): Promise<{ pane: string; terminal: string } | undefined> {
  const terminal = process.env.HC_TERMINAL_ID
  if (!terminal) return undefined
  const listed = await Bun.$`${HERDR} ls`.quiet().nothrow()
  if (listed.exitCode !== 0) return undefined
  const { spaces } = listed.json() as { spaces: { tabs: { terminals: { terminal: string; pane: string }[] }[] }[] }
  return spaces.flatMap((s) => s.tabs.flatMap((t) => t.terminals)).find((t) => t.terminal === terminal)
}

async function split(pane: string, content: PaneContent): Promise<string> {
  const { pane: next } = await herdr<{ pane: string }>('pane.split', { pane, direction: 'right', ...content })
  return next
}

// herdr has no "replace pane": split beside it with the new content, then close the old one.
async function replacePane(pane: string, content: PaneContent) {
  const next = await split(pane, content)
  await herdr('pane.focus', { pane: next })
  await herdr('pane.close', { pane })
}

// Puts a parked shell back where the GUI pane is: herdr places a kept terminal beside the focused pane. Re-adopting
// the shell renames its tab after the terminal and moves it, so the tab's name and place are put back afterwards.
async function restoreShell(pane: string, shell: string) {
  if (!(await live(shell))) fail(`the shell ${shell} has ended`)
  await herdr('pane.focus', { pane })
  const before = await focusedTab()
  await herdr('terminal.keep', { terminal: shell, place: 'right' })
  await herdr('pane.close', { pane })
  await herdr('pane.focus', { terminal: shell })
  const after = await focusedTab()
  if (!before || !after) return
  // An unnamed tab is called by its position; renaming to "" gives it herdr's automatic name again.
  if (after.name !== before.name)
    await herdr('tab.rename', { id: after.id, name: /^\d+$/.test(before.name) ? '' : before.name })
  if (after.index !== before.index) await herdr('tab.move', { id: after.id, index: before.index })
}

async function focusedTab(): Promise<{ id: string; name: string; index: number } | undefined> {
  const status = await Bun.$`${HERDR} status`.quiet().nothrow()
  const listed = await Bun.$`${HERDR} ls`.quiet().nothrow()
  if (status.exitCode !== 0 || listed.exitCode !== 0) return undefined
  const { tab } = status.json() as { tab: string }
  const { spaces } = listed.json() as { spaces: { tabs: { id: string; name: string }[] }[] }
  for (const space of spaces) {
    const index = space.tabs.findIndex((t) => t.id === tab)
    if (index >= 0) return { id: tab, name: space.tabs[index]!.name, index: index + 1 }
  }
  return undefined
}

async function tuiToGui(pane: string, terminal: string) {
  const recorded = `${TUI_DIR}/${terminal}.json`
  if (!existsSync(recorded))
    fail(`no omo session recorded for ${terminal}; omo needs the herdr-omo extension (restart that omo once)`)
  const { sessionId, cwd, pid } = JSON.parse(readFileSync(recorded, 'utf8')) as {
    sessionId: string
    cwd: string
    pid: number
  }
  // The GUI's omo can only open the session once the TUI has saved and let go of it.
  process.kill(pid, 'SIGTERM')
  await until(() => !alive(pid), 15_000, `omo (pid ${pid}) did not exit`)
  await ensureBridge(sessionId, cwd)
  await replacePane(pane, { mod: 'omo', props: { key: sessionId, cwd } })
}

// With the shell the GUI replaced still around, the TUI runs inside it, so quitting omo lands back at its prompt.
// Without it, a new shell runs the TUI and stays after omo exits: a terminal that ended with omo would take its pane,
// and a lone pane's tab, with it when `homo gui` stops omo, leaving the GUI nowhere to open.
// The tab hands over the session its bridge holds now, which /new, /fork or /resume may have changed (bridge.ts).
async function guiToTui(pane: string, key: string, tabCwd: string, shell?: string) {
  await stopBridge(key)
  const record = sessionRecord(key)
  const { sessionId, cwd } = existsSync(record)
    ? (JSON.parse(readFileSync(record, 'utf8')) as { sessionId: string; cwd: string })
    : { sessionId: key, cwd: tabCwd }
  if (shell && (await live(shell))) {
    await restoreShell(pane, shell)
    const resume = cwd === tabCwd ? '' : `cd ${shellQuote(cwd)} && `
    await Bun.$`${HC} send ${shell} ${`${resume}omo --session-id ${shellQuote(sessionId)}`}`.quiet()
  } else {
    const login = process.env.SHELL ?? '/bin/zsh'
    const command = `cd ${shellQuote(cwd)} && omo --session-id ${shellQuote(sessionId)}; exec ${shellQuote(login)} -li`
    await replacePane(pane, { argv: [login, '-lic', command] })
  }
  rmSync(record, { force: true })
}

async function live(terminal: string): Promise<boolean> {
  const got = await Bun.$`${HC} get ${terminal} --json`.quiet().nothrow()
  return got.exitCode === 0 && (got.json() as { state: string }).state === 'live'
}

async function ensureBridge(key: string, cwd: string): Promise<number> {
  const file = stateFile(key)
  const existing = readState(file)
  if (existing && (await reachable(existing.port))) return existing.port
  // An unreachable bridge still holds its terminal name; end it first. omo resumes the session from its id.
  await stopBridge(key)
  const started =
    await Bun.$`${HC} run --bg --no-parent --rm --name ${bridgeName(key)} --cwd ${cwd} -- ${BUN} ${join(import.meta.dir, 'bridge.ts')} ${key} ${cwd}`
      .quiet()
      .nothrow()
  if (started.exitCode !== 0) fail(`hc run failed: ${started.stderr.toString().trim()}`)
  await until(() => readState(file) !== null, 15_000, 'the omo bridge never came up')
  return readState(file)!.port
}

async function stopBridge(key: string) {
  await Bun.$`${HC} kill ${bridgeName(key)}`.quiet().nothrow()
  // The bridge removes its state file only after its omo has exited, so the session is free once it is gone.
  await until(() => !existsSync(stateFile(key)), 15_000, 'the omo bridge did not stop')
}

async function herdr<T = unknown>(command: string, args: Record<string, unknown>): Promise<T> {
  const result = await Bun.$`${HERDR} do ${command} ${JSON.stringify(args)}`.quiet().nothrow()
  if (result.exitCode !== 0) fail(`herdr-app do ${command}: ${result.stderr.toString().trim()}`)
  return result.json() as T
}

async function sendLine(port: number, command: object) {
  const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } })
  socket.write(`${JSON.stringify(command)}\n`)
  socket.end()
}

function readState(file: string): { port: number } | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

async function reachable(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } })
    socket.end()
    return true
  } catch {
    return false
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Waits on another process's state (a pid exiting, a file appearing); nothing here can notify us.
async function until(done: () => boolean, timeoutMs: number, message: string) {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) fail(message)
    await Bun.sleep(100)
  }
}

function need(name: keyof typeof values): string {
  return values[name] ?? fail(`missing --${name}`)
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}
