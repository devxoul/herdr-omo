import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pkg from '../package.json'
import { fakeOmo, readLog, ROOT, runCli } from './helpers'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const omo = fakeOmo()
  const home = mkdtempSync(join(tmpdir(), 'homo-herdr-'))
  dirs.push(omo.dir, home)
  return { omo, home, modDir: join(home, 'mods/omo'), env: { ...omo.env, HERDR_APP_HOME: home } }
}

describe('homo install', () => {
  test('builds the mod into Herdr and registers the extension with omo', async () => {
    const { omo, modDir, env } = setup()

    const result = await runCli(['install'], env)

    expect(result.code).toBe(0)
    const banner = readFileSync(join(modDir, 'main.js'), 'utf8').split('\n', 1)[0]
    expect(banner).toBe(
      `// Built from herdr-omo ${pkg.version} for ${process.execPath} ${join(ROOT, 'src/cli.ts')}; update with \`homo install\`.`,
    )
    expect(JSON.parse(readFileSync(join(modDir, 'mod.json'), 'utf8'))).toEqual(
      JSON.parse(readFileSync(join(ROOT, 'src/mod/mod.json'), 'utf8')),
    )
    expect(readLog(omo.log)).toEqual([{ argv: ['install', join(ROOT, 'src/extension.ts')] }])
  })

  test('uninstall removes the mod and unregisters the extension', async () => {
    const { omo, modDir, env } = setup()
    expect((await runCli(['install'], env)).code).toBe(0)

    const result = await runCli(['uninstall'], env)

    expect(result.code).toBe(0)
    expect(existsSync(modDir)).toBe(false)
    expect(readLog(omo.log).at(-1)).toEqual({ argv: ['remove', join(ROOT, 'src/extension.ts')] })
  })

  test('leaves another mod in the same place alone', async () => {
    const { omo, modDir, env } = setup()
    mkdirSync(modDir, { recursive: true })
    writeFileSync(join(modDir, 'main.js'), '// someone else\n')

    for (const command of ['install', 'uninstall']) {
      const result = await runCli([command], env)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('is another mod')
    }
    expect(readFileSync(join(modDir, 'main.js'), 'utf8')).toBe('// someone else\n')
    expect(readLog(omo.log)).toEqual([])
  })

  test('needs a Herdr home', async () => {
    const { home, env } = setup()
    rmSync(home, { recursive: true })
    const result = await runCli(['install'], env)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('open Herdr once first')
  })
})
