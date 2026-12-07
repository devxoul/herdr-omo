import { homedir } from 'node:os'

export const STATE_DIR = `${homedir()}/.cache/omo-tab`
export const TUI_DIR = `${STATE_DIR}/tui`

export function stateFile(key: string): string {
  return `${STATE_DIR}/${key}.json`
}

// herdr-core terminal names are unique among live terminals and capped at 32 characters.
export function bridgeName(key: string): string {
  return `omo-tab-${key}`.slice(0, 32).toLowerCase()
}
