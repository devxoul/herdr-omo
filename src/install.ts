import { existsSync, readFileSync } from 'node:fs'
// `homo install` wires this copy of herdr-omo into Herdr and omo: it builds the mod into Herdr's home and registers
// extension.ts with omo. Herdr runs mods with a bare PATH, so the build bakes in this install's bun and CLI; the
// banner on the built file's first line records them, which is how `homo` tells a copy left by another install.
import { cp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import pkg from '../package.json'
import { fail } from './fail'

const HERDR_HOME = process.env.HERDR_APP_HOME ?? join(homedir(), '.config/herdr-app')
const MOD_DIR = join(HERDR_HOME, 'mods/omo')
const MOD_MAIN = join(MOD_DIR, 'main.js')
const CLI = join(import.meta.dir, 'cli.ts')
const EXTENSION = join(import.meta.dir, 'extension.ts')
const OWNER = '// Built from herdr-omo'
const BANNER = `${OWNER} ${pkg.version} for ${process.execPath} ${CLI}; update with \`homo install\`.`
const KEYS = '"mod:omo": { "cmd-t": "omo.new-tab" }'

export async function install() {
  const omo = omoBin()
  if (!existsSync(HERDR_HOME)) fail(`no Herdr home at ${HERDR_HOME}; open Herdr once first`)
  if (modState() === 'foreign') fail(`${MOD_DIR} is another mod; move it away first`)
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, 'mod/main.ts')],
    outdir: MOD_DIR,
    naming: 'main.js',
    format: 'esm',
    // The browser target swaps buffer/net/fs for polyfills; Herdr provides its own modules under those names.
    target: 'node',
    // These exist only inside Herdr.
    external: ['herdr', 'gpui-kit', 'gpui-base', 'buffer', 'net'],
    define: { HOMO_BUN: JSON.stringify(process.execPath), HOMO_CLI: JSON.stringify(CLI) },
    banner: BANNER,
  })
  if (!result.success) fail(`building the Herdr mod failed:\n${result.logs.join('\n')}`)
  await cp(join(import.meta.dir, 'mod/mod.json'), join(MOD_DIR, 'mod.json'))
  await runOmo(omo, 'install')
  console.log(`Installed the Herdr mod in ${MOD_DIR} and registered ${EXTENSION} with omo.`)
  console.log(`For cmd-t to open a new tab in an omo tab's folder, add to ${join(HERDR_HOME, 'keys.json')}:\n  ${KEYS}`)
}

export async function uninstall() {
  const omo = omoBin()
  if (modState() === 'foreign') fail(`${MOD_DIR} is another mod; leaving it alone`)
  await rm(MOD_DIR, { recursive: true, force: true })
  await runOmo(omo, 'remove')
  console.log(`Removed ${MOD_DIR} and unregistered ${EXTENSION} from omo.`)
}

// For commands a person runs: the GUI needs the mod, and a copy from another install calls that install's CLI.
export function checkMod() {
  const state = modState()
  if (state === 'missing') fail('the Herdr mod is not installed; run `homo install`')
  if (state === 'foreign') fail(`${MOD_DIR} is another mod, not herdr-omo's`)
  if (state === 'stale') console.error('homo: the Herdr mod is from another herdr-omo install; run `homo install`')
}

function modState(): 'missing' | 'foreign' | 'stale' | 'current' {
  if (!existsSync(MOD_MAIN)) return 'missing'
  const first = readFileSync(MOD_MAIN, 'utf8').split('\n', 1)[0]!
  if (!first.startsWith(OWNER)) return 'foreign'
  return first === BANNER ? 'current' : 'stale'
}

function omoBin(): string {
  return Bun.which('omo') ?? fail('omo is not on PATH; install it first')
}

async function runOmo(omo: string, command: 'install' | 'remove') {
  const result = await Bun.$`${omo} ${command} ${EXTENSION}`.quiet().nothrow()
  if (result.exitCode !== 0) fail(`omo ${command} failed: ${result.stderr.toString().trim()}`)
}
