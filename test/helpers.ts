import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const ROOT = join(import.meta.dir, '..')

export function fakeOmo(): { dir: string; log: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'homo-test-'))
  const log = join(dir, 'omo.log')
  writeFileSync(log, '')
  const bin = join(dir, 'omo')
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, 'fixtures/omo.ts')}" "$@"\n`)
  chmodSync(bin, 0o755)
  return { dir, log, env: { PATH: `${dir}:${process.env.PATH}`, FAKE_OMO_LOG: log } }
}

export function readLog(log: string): { argv?: string[]; stdin?: { type: string } & Record<string, unknown> }[] {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export async function runCli(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn([process.execPath, join(ROOT, 'src/cli.ts'), ...args], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}
