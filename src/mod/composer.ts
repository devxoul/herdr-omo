// What the composer reads into a prompt besides its text: shell runs (`!cmd`), `@path` completions, earlier prompts,
// and images pasted or dropped in. The parts that ask the machine (files, clipboard) run through Herdr's exec.
import { Buffer } from 'buffer'

import { exec, home } from 'herdr'

import type { Image } from './rpc'

export type Attachment = { name: string; image: Image }

// `!cmd` runs in omo's shell and its output joins the next prompt's context; `!!cmd` keeps it out.
export function shellRun(message: string): { command: string; excludeFromContext: boolean } | null {
  const [, bangs, command] = /^(!!?)([\s\S]*)$/.exec(message) ?? []
  if (!bangs || !command?.trim()) return null
  return { command: command.trim(), excludeFromContext: bangs === '!!' }
}

// The `@path` typed up to the cursor, from an @ at the start or after a space; `@"a b` for paths with spaces.
export function atToken(text: string, cursor: number): { start: number; query: string } | null {
  const match = /(?:^|\s)@(?:"([^"]*)|([^\s"]*))$/.exec(text.slice(0, cursor))
  if (!match) return null
  return { start: match.index + match[0].indexOf('@'), query: match[1] ?? match[2] ?? '' }
}

// Ranked as the TUI ranks fd's results: the name exactly, then starting with, then containing the query, then the
// path containing it; folders a little ahead. With nothing typed yet, the folder's own entries.
export function fileMatches(paths: string[], query: string, limit = 8): string[] {
  const q = query.toLowerCase()
  const scored: { path: string; score: number }[] = []
  for (const path of paths) {
    const folder = path.endsWith('/')
    const name = path
      .slice(0, folder ? -1 : undefined)
      .split('/')
      .at(-1)!
      .toLowerCase()
    const lower = path.toLowerCase()
    let score = 0
    const slash = path.indexOf('/')
    if (!q) score = slash < 0 || slash === path.length - 1 ? 1 : 0
    else if (name === q) score = 100
    else if (name.startsWith(q)) score = 80
    else if (name.includes(q)) score = 50
    else if (lower.includes(q)) score = 30
    if (!score) continue
    scored.push({ path, score: score + (folder ? 10 : 0) })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((s) => s.path)
}

// A file goes in with a space after it; a folder doesn't, so its contents complete next.
export function atCompletion(path: string): string {
  const quoted = /\s/.test(path) ? `@"${path}"` : `@${path}`
  return path.endsWith('/') ? quoted : `${quoted} `
}

// Files under the session's folder, listed by the fd omo's TUI uses for the same menu (omo installs it on first run).
export async function listFiles(cwd: string): Promise<string[]> {
  const args = ['--max-results', '20000', '--type', 'f', '--type', 'd', '--follow', '--hidden', '--exclude', '.git']
  const result = await exec(`${home()}/.omo/agent/bin/fd`, args, { cwd })
  if (result.code !== 0) throw new Error(result.stderr.trim() || `fd exited ${result.code}`)
  return result.stdout.split('\n').filter(Boolean)
}

// Up and Down through earlier prompts, newest first, and back down to what was being typed.
export class PromptHistory {
  // How far back the composer shows, 0 being the newest entry; -1 is the draft.
  at = -1
  draft = ''
  // The text history put in the composer, so an edit to it ends the browsing.
  shown: string | null = null

  older(entries: string[], current: string): string | null {
    if (this.at + 1 >= entries.length) return null
    if (this.at < 0) this.draft = current
    this.at++
    return (this.shown = entries[entries.length - 1 - this.at]!)
  }

  newer(entries: string[]): string | null {
    if (this.at < 0) return null
    this.at--
    return (this.shown = this.at < 0 ? this.draft : entries[entries.length - 1 - this.at]!)
  }

  edited(value: string) {
    if (value === this.shown) return
    this.at = -1
    this.shown = null
  }
}

// Ctrl+R: earlier prompts holding the query, newest first, each once.
export function searchHistory(entries: string[], query: string, limit = 8): string[] {
  const q = query.toLowerCase()
  const found: string[] = []
  for (let i = entries.length - 1; i >= 0 && found.length < limit; i--) {
    const entry = entries[i]!
    if (entry.toLowerCase().includes(q) && !found.includes(entry)) found.push(entry)
  }
  return found
}

// Image formats models take, told by their first bytes rather than the file's name.
export function imageMime(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return null
}

// Read through exec: Herdr grants a mod's fs only the folders its manifest names, and a dropped file can be anywhere.
// A folder isn't a file, so it reads as no image rather than as an error.
export async function readImage(path: string): Promise<Attachment | null> {
  const result = await exec('/bin/sh', ['-c', 'test -f "$1" || exit 0; base64 -i "$1"', 'sh', path])
  if (result.code !== 0) throw new Error(result.stderr.trim() || `base64 exited ${result.code}`)
  const data = result.stdout.replace(/\s/g, '')
  const mimeType = imageMime(Buffer.from(data.slice(0, 16), 'base64'))
  if (!mimeType) return null
  const name = path.split('/').at(-1) ?? path
  return { name, image: { type: 'image', data, mimeType } }
}

// What a paste without text held: copied files (Finder puts their icon there too, so files come first), else an image
// as PNG. A Herdr mod can read only text from the clipboard, so AppKit is asked through osascript.
const CLIPBOARD_SCRIPT = `ObjC.import('AppKit')
function run() {
  const pb = $.NSPasteboard.generalPasteboard
  const paths = ObjC.deepUnwrap(pb.propertyListForType('NSFilenamesPboardType'))
  if (paths && paths.length) return JSON.stringify({ paths })
  let png = pb.dataForType($.NSPasteboardTypePNG)
  if (png.isNil()) {
    const tiff = pb.dataForType($.NSPasteboardTypeTIFF)
    if (tiff.isNil()) return '{}'
    png = $.NSBitmapImageRep.imageRepWithData(tiff).representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $())
  }
  return JSON.stringify({ png: png.base64EncodedStringWithOptions(0).js })
}`

export async function readClipboard(): Promise<{ paths?: string[]; png?: string }> {
  const result = await exec('osascript', ['-l', 'JavaScript', '-e', CLIPBOARD_SCRIPT])
  if (result.code !== 0) throw new Error(result.stderr.trim() || `osascript exited ${result.code}`)
  return JSON.parse(result.stdout) as { paths?: string[]; png?: string }
}
