// Records which omo session each herdr terminal is running, so the herdr side can hand a TUI session to the GUI
// tab (`homo gui`). omo keeps no lookup from terminal to session that herdr can read.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { TUI_DIR } from './paths'

// Minimal structural slice of omo's ExtensionAPI (senpi core/extensions/types.ts).
interface OmoContext {
  cwd: string
  sessionManager: { getSessionId(): string }
}

interface OmoExtensionAPI {
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: OmoContext) => void): void
}

export default function herdrOmo(pi: OmoExtensionAPI): void {
  const terminal = process.env.HC_TERMINAL_ID
  // The GUI tab's own omo runs under herdr too, but it is not a TUI to hand over.
  if (!terminal || process.env.OMO_TAB_BRIDGE) return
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
