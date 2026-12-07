import { homedir } from 'node:os'

export const STATE_DIR = `${homedir()}/.cache/omo-tab`
export const TUI_DIR = `${STATE_DIR}/tui`

export function stateFile(key: string): string {
  return `${STATE_DIR}/${key}.json`
}

// The session a tab's bridge holds now and its folder, once the tab has moved off the session it opened with
// (bridge.ts). Outlives the bridge, so a restarted one resumes where the tab was.
export function sessionRecord(key: string): string {
  return `${STATE_DIR}/${key}.session.json`
}

// herdr-core terminal names are unique among live terminals and capped at 32 characters.
export function bridgeName(key: string): string {
  return `omo-tab-${key}`.slice(0, 32).toLowerCase()
}
