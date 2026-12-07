// Records which omo session each herdr terminal is running, so the herdr side can hand a TUI session to the GUI
// tab (`homo gui`). omo keeps no lookup from terminal to session that herdr can read.
// In the GUI tab's own omo, it tells the tab the colors of the theme omo's TUI uses.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { xterm } from './mod/ansi'
import { SESSIONS_COMMAND, SESSIONS_STATUS, THEME_STATUS } from './mod/rpc'
import type { Palette, SavedSession } from './mod/rpc'
import { TUI_DIR } from './paths'

// Minimal structural slice of omo's ExtensionAPI (senpi core/extensions/types.ts).
interface OmoContext {
  cwd: string
  agentDir: string
  sessionManager: { getSessionId(): string; getSessionDir(): string; getSessionFile(): string | undefined }
  ui: { setStatus(key: string, text: string | undefined): void }
}

interface OmoExtensionAPI {
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: OmoContext) => void): void
  registerCommand(
    name: string,
    options: { description?: string; handler: (args: string, ctx: OmoContext) => Promise<void> },
  ): void
}

export default function herdrOmo(pi: OmoExtensionAPI): void {
  // The GUI tab's own omo runs under herdr too, but it is not a TUI to hand over.
  if (process.env.OMO_TAB_BRIDGE) {
    pi.on('session_start', (_event, ctx) => {
      sendTheme(ctx).catch((error) => console.error(`herdr-omo: couldn't read omo's theme: ${error}`))
    })
    pi.registerCommand(SESSIONS_COMMAND, {
      description: "List this folder's sessions for the herdr-omo tab",
      handler: async (_args, ctx) => ctx.ui.setStatus(SESSIONS_STATUS, JSON.stringify(await savedSessions(ctx))),
    })
    return
  }
  const terminal = process.env.HC_TERMINAL_ID
  if (!terminal) return
  const file = `${TUI_DIR}/${terminal}.json`

  pi.on('session_start', (_event, ctx) => {
    mkdirSync(TUI_DIR, { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({ sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd, pid: process.pid }),
    )
  })
  pi.on('session_shutdown', () => rmSync(file, { force: true }))
}

// The folder's sessions as the TUI's /resume lists them, newest first, without the open one. Trimmed, as the list
// travels as one status line.
async function savedSessions(ctx: OmoContext): Promise<SavedSession[]> {
  const { SessionManager } = await import('@code-yeongyu/senpi')
  const open = ctx.sessionManager.getSessionFile()
  const sessions = await SessionManager.list(ctx.cwd, ctx.sessionManager.getSessionDir())
  return sessions
    .filter((s) => s.path !== open)
    .sort((a, b) => b.modified.getTime() - a.modified.getTime())
    .slice(0, 200)
    .map((s) => ({
      path: s.path,
      name: s.name,
      firstMessage: s.firstMessage.slice(0, 200),
      modified: s.modified.toISOString(),
      messageCount: s.messageCount,
    }))
}

// A theme file's colors with its vars resolved: hex, or an ANSI index 0-15 that the tab maps to Herdr's own palette.
// Colors the theme leaves to the terminal ("") are left out, as the terminal is Herdr. Undefined without the file
// (`system`, which builds its colors from the terminal's).
export function themePalette(file: string): Palette | undefined {
  if (!existsSync(file)) return undefined
  const json = JSON.parse(readFileSync(file, 'utf8')) as {
    vars?: Record<string, string | number>
    colors: Record<string, string | number>
  }
  const resolve = (value: string | number | undefined): string | number | undefined => {
    if (typeof value === 'number') return value < 16 ? value : xterm(value)
    if (!value || value.startsWith('#')) return value || undefined
    return resolve(json.vars?.[value])
  }
  const entries = Object.entries(json.colors).map(([token, value]) => [token, resolve(value)] as const)
  return Object.fromEntries(entries.filter(([, color]) => color !== undefined)) as Palette
}

// omo in RPC mode keeps the `system` theme whatever the settings pick, so this finds the picked theme as the TUI does,
// both halves of a `light/dark` pair for the tab to choose by Herdr's background, and sends it as a status the bridge
// relays to the tab.
async function sendTheme(ctx: OmoContext) {
  const { DefaultResourceLoader, SettingsManager, getPackageDir } = await import('@code-yeongyu/senpi')
  const settingsManager = SettingsManager.create(ctx.cwd, ctx.agentDir)
  const setting = settingsManager.getTheme()
  if (!setting) return
  const loader = new DefaultResourceLoader({
    cwd: ctx.cwd,
    agentDir: ctx.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: true,
  })
  await loader.reload()
  const installed = loader.getThemes().themes
  const file = (name: string) =>
    installed.find((t) => t.name === name)?.sourcePath ??
    join(getPackageDir(), 'dist/modes/interactive/theme', `${name}.json`)
  const [light, dark = light] = setting.split('/') as [string, string?]
  ctx.ui.setStatus(THEME_STATUS, JSON.stringify({ light: themePalette(file(light)), dark: themePalette(file(dark)) }))
}
