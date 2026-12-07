import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runCli } from './helpers'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function herdrHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'homo-herdr-'))
  dirs.push(dir)
  return dir
}

describe('homo', () => {
  test.each([
    [['ensure', '--cwd', '/tmp'], 'key'],
    [['gui', '--pane', 'p1'], 'terminal'],
    [['tui', '--pane', 'p1', '--key', 'k'], 'cwd'],
    [['shell', '--pane', 'p1'], 'key'],
  ])('%p fails on missing --%s', async (args, missing) => {
    const result = await runCli(args)
    expect(result.code).toBe(1)
    expect(result.stderr.trim()).toBe(`homo: missing --${missing}`)
  })

  test('gui fails for a terminal with no recorded omo session', async () => {
    const terminal = `test-${crypto.randomUUID()}`
    const result = await runCli(['gui', '--pane', 'p1', '--terminal', terminal])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`no omo session recorded for ${terminal}`)
  })

  test('opening the GUI requires the Herdr mod', async () => {
    const result = await runCli([], { HERDR_APP_HOME: herdrHome() })
    expect(result.code).toBe(1)
    expect(result.stderr.trim()).toBe('homo: the Herdr mod is not installed; run `homo install`')
  })

  test('opening the GUI refuses a mod that is not herdr-omo', async () => {
    const home = herdrHome()
    mkdirSync(join(home, 'mods/omo'), { recursive: true })
    writeFileSync(join(home, 'mods/omo/main.js'), '// someone else\n')
    const result = await runCli([], { HERDR_APP_HOME: home })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("is another mod, not herdr-omo's")
  })
})
