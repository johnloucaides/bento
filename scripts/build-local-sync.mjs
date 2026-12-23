#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Build the sync server that runs on your own computer: one file, with the
// relay (server/sync-worker/src/worker.js) inside it, that Node runs as it is.
//
//   node scripts/build-local-sync.mjs [--out <folder>]
//     → server/local-sync/dist/bento-sync-server-v<version>.mjs
//       and a starter to double-click for macOS, Windows and Linux
//
// Every name carries the version (server/local-sync/package.json). The output
// is not minified: whoever runs a server on their network can read it. It
// imports nothing but Node's own modules, and this script refuses to finish if
// that ever stops being true.
//
// It is written for an older Node than it needs (--target): one that cannot
// even read the file would answer with a syntax error, not with "this needs
// Node 22.13". The part that needs a new Node is loaded after that check.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'server/local-sync')
const at = process.argv.indexOf('--out')
const out = at > 0 ? resolve(process.argv[at + 1]) : join(src, 'dist')
const { version } = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))

const esbuild = process.env.ESBUILD || ['slides', 'type', 'spaces', 'dash', 'draw'].map((a) => join(root, a, 'node_modules/.bin/esbuild')).find(existsSync)
if (!esbuild) { console.error('✗ esbuild is missing: run `npm ci --prefix slides`, or set ESBUILD'); process.exit(1) }

const name = `bento-sync-server-v${version}`
const file = join(out, `${name}.mjs`)
mkdirSync(out, { recursive: true })
const meta = join(out, `.${name}.meta.json`)
execFileSync(esbuild, [
  join(src, 'src/main.mjs'), '--bundle', '--platform=node', '--format=esm', '--target=node14.13.1', '--charset=utf8', '--log-level=warning',
  `--define:__VERSION__=${JSON.stringify(version)}`, `--metafile=${meta}`, `--outfile=${file}`,
  `--banner:js=#!/usr/bin/env node\n// bento sync server ${version}. MIT License, Copyright (c) 2026 The Bento authors.\n// Start it with:  node ${name}.mjs   (Node 22.13 or newer)`,
], { stdio: 'inherit' })

const outside = Object.values(JSON.parse(readFileSync(meta, 'utf8')).outputs).flatMap((o) => o.imports).map((i) => i.path).filter((p) => !isBuiltin(p))
rmSync(meta)
if (outside.length) { console.error(`✗ the file would need ${outside.join(', ')} to run`); process.exit(1) }
chmodSync(file, 0o755)

const made = [file]
for (const [from, ext, eol] of [['mac.command', 'command', '\n'], ['linux.sh', 'sh', '\n'], ['windows.bat', 'bat', '\r\n']]) {
  const to = join(out, `start-${name}.${ext}`)
  writeFileSync(to, readFileSync(join(src, 'starters', from), 'utf8').replace(/\r?\n/g, eol).replaceAll('__FILE__', `${name}.mjs`))
  chmodSync(to, 0o755)
  made.push(to)
}
for (const f of made) console.log(f)
