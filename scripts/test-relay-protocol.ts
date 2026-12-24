#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// ONE RELAY, ONE CLIENT. A deployed relay verifies exact strings: the texts that are
// signed, the query parameters, the control frames. dash used to have a port of the
// transport that spells them, and this rig compared the two. The strings stayed the
// same; what the kernel's learned about slow, full and dropped connections did not
// arrive, and each of those was an edit lost in a workbook. Now there is one, and
// this rig keeps it so: nothing but kernel/src/sync/online.ts speaks to the relay.

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
let checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) }
  else console.log(`  ok    ${msg}`)
}
/** Source without comments: a wire constant inside a comment is prose. */
const code = (p: string): string => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.name === 'node_modules' ? [] : e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|js|mjs)$/.test(e.name) ? [join(dir, e.name)] : [])

const CLIENT = 'kernel/src/sync/online.ts'
const WIRE: Array<[string, RegExp]> = [
  ['a text the relay verifies', /`(inv|dlg|prove|rev)\.\$\{/],
  ['a connection parameter', /[?&](ivp|ivr|ivs|dg)=/],
  ['a control frame', /ctl(:| ===) '(ready|ack|refused|prove|revoke)'/],
  ['a relay socket', /netWebSocket\(|new WebSocket\(/],
]
const files = ['kernel', 'slides', 'spaces', 'dash', 'type', 'talk', 'draw', 'form', 'mail', 'home/web']
  .flatMap((d) => walk(join(root, d, 'src'))).map((p) => [relative(root, p), code(p)] as const)
const client = files.find(([p]) => p === CLIENT)![1]
const worker = code(join(root, 'server/sync-worker/src/worker.js'))
for (const [what, re] of WIRE) {
  ok(re.test(client), `${CLIENT} has ${what} (the guard is live)`)
  // the rest of the kernel's sync has its own texts, and net.ts opens the sockets
  const others = files.filter(([p, src]) => !p.startsWith('kernel/src/sync/') && p !== 'kernel/src/net.ts' && re.test(src)).map(([p]) => p)
  ok(!others.length, `nothing else has ${what}${others.length ? `: ${others.join(', ')}` : ''}`)
}
for (const t of ['inv.', 'dlg.', 'prove.']) ok(client.includes(`\`${t}\${`) && worker.includes(`\`${t}\${`), `the client signs and the relay verifies \`${t}…\``)

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
