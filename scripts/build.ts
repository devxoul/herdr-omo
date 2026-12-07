#!/usr/bin/env bun
import { cp, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const out = join(homedir(), '.config/herdr-app/mods/omo')
await mkdir(out, { recursive: true })
const result = await Bun.build({
  entrypoints: ['src/mod/main.ts'],
  outdir: out,
  naming: 'main.js',
  format: 'esm',
  // The browser target swaps buffer/net/fs for polyfills; Herdr provides its own modules under those names.
  target: 'node',
  // These exist only inside Herdr.
  external: ['herdr', 'gpui-kit', 'gpui-base', 'buffer', 'net'],
  banner: '// Built from herdr-omo; edit there and run `bun run build`.',
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}
await cp('src/mod/mod.json', join(out, 'mod.json'))
console.log(`built ${out}`)
