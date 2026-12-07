// Records which omo session each herdr terminal is running, so the herdr side can hand a TUI session to the GUI
// tab (`homo gui`). omo keeps no lookup from terminal to session that herdr can read.
// In the GUI tab's own omo, it tells the tab the colors of the theme omo's TUI uses.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { THEME_STATUS } from './mod/rpc'
import type { Palette } from './mod/rpc'
import { TUI_DIR } from './paths'

// Minimal structural slice of omo's ExtensionAPI (senpi core/extensions/types.ts).
interface OmoContext {
  cwd: string
  agentDir: string
  sessionManager: { getSessionId(): string }
  ui: { setStatus(key: string, text: string | undefined): void }
}

interface OmoExtensionAPI {
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: OmoContext) => void): void
}

export default function herdrOmo(pi: OmoExtensionAPI): void {
  // The GUI tab's own omo runs under herdr too, but it is not a TUI to hand over.
  if (process.env.OMO_TAB_BRIDGE) {
    pi.on('session_start', (_event, ctx) => {
      sendTheme(ctx).catch((error) => console.error(`herdr-omo: couldn't read omo's theme: ${error}`))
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

// The xterm 256-color palette above the 16 ANSI colors: a 6x6x6 cube, then 24 grays.
function xterm(index: number): string {
  const hex = (...channels: number[]) => `#${channels.map((c) => c.toString(16).padStart(2, '0')).join('')}`
  if (index >= 232) return hex(...Array(3).fill(8 + (index - 232) * 10))
  const level = (c: number) => (c ? 55 + c * 40 : 0)
  const n = index - 16
  return hex(level(Math.floor(n / 36)), level(Math.floor(n / 6) % 6), level(n % 6))
}
