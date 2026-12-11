#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The protected entry's host transport and its wiring, without a browser
// (bento.tdf slice A0):
//
//   node scripts/test-protected-full-editor.ts
//
//   - the capability: #cap=<64 hex> is taken, anything else is refused, and
//     the fragment is stripped from the URL whenever there is one
//   - the HostExchange is exactly the host contract: POST /bento-tdf/rpc,
//     JSON, the capability header, no-store, credentials omitted; the body is
//     the request and the reply is the body; anything but a 200 is an error;
//     the scoped WorkspaceChannel runs open/commit/close over it
//   - protected.html carries the contract's CSP and no inline script, and the
//     standalone entry (index.html, main.ts, the default vite input) knows
//     nothing of it
//   - protected mode is passed ONLY by the protected entry: the one Editor
//     construction with a third argument is protected-app.ts's
//   - every command the protected editor removes still exists under that id,
//     so a rename cannot silently put an output path back
//
// The browser half (canvas, save, autosave, present, view mode, the lockdown)
// is scripts/test-protected-full-editor-browser.mjs.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { register } from 'node:module'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)

const root = new URL('..', import.meta.url).pathname
const read = (p: string) => readFileSync(join(root, p), 'utf8')
let checks = 0
let failures = 0
const ok = (cond: boolean, msg: string) => {
  checks++
  if (cond) console.log(`  ok    ${msg}`)
  else { failures++; console.log(`  FAIL  ${msg}`) }
}

// ---------------------------------------------------------------- capability
const { takeCapability, hostExchange } = await import('../slides/src/protected-host.ts')
const { workspaceChannel } = await import('../slides/src/protected-channel.ts')
const { HOST_RPC_PATH } = await import('../slides/src/protected-lockdown.ts')
const { PROTECTED_BLOCKED_COMMANDS } = await import('../slides/src/editor/protected-mode.ts')

console.log('capability')
const token = 'ab'.repeat(32)
const take = (hash: string) => {
  const calls: unknown[][] = []
  const got = takeCapability({ hash, pathname: '/', search: '' }, { replaceState: (...a: unknown[]) => { calls.push(a) } })
  return { got, calls }
}
{
  const r = take(`#cap=${token}`)
  ok(r.got === token, 'a 64-hex capability is taken')
  ok(r.calls.length === 1 && r.calls[0][2] === '/', 'and the fragment is replaced away at once (history.replaceState to the bare path)')
}
ok(take(`#cap=${token.toUpperCase()}`).got === token.toUpperCase(), 'upper-case hex is a capability too')
for (const [label, hash] of [
  ['missing', ''], ['too short', `#cap=${token.slice(2)}`], ['too long', `#cap=${token}aa`], ['not hex', `#cap=${'zz'.repeat(32)}`],
  ['another key', `#token=${token}`], ['extra parameter', `#cap=${token}&x=1`], ['query, not fragment', '#'],
] as const) {
  const r = take(hash)
  ok(r.got === null, `${label}: refused`)
  ok(hash === '' ? r.calls.length === 0 : r.calls.length === 1, `${label}: ${hash === '' ? 'nothing to strip' : 'the fragment is still stripped'}`)
}
{
  const calls: unknown[][] = []
  takeCapability({ hash: `#cap=${token}`, pathname: '/deck/', search: '?a=1' }, { replaceState: (...a: unknown[]) => { calls.push(a) } })
  ok(calls[0]?.[2] === '/deck/?a=1', 'stripping keeps the path and the query')
}

// ---------------------------------------------------------------- exchange
console.log('host exchange')
type Seen = { input: string; init: RequestInit }
const seen: Seen[] = []
let respond: (body: unknown) => Response = (body) => new Response(JSON.stringify(body), { status: 200 })
;(globalThis as { fetch: unknown }).fetch = async (input: string, init: RequestInit) => {
  seen.push({ input: String(input), init })
  const req = JSON.parse(String(init.body)) as { id: string; method: string; params: Record<string, string> }
  return respond(host(req))
}
let revision = '1'.repeat(32)
let stored = JSON.stringify({ docId: 'doc-1', title: 'x' })
function host(req: { id: string; method: string; params: Record<string, string> }) {
  if (req.method === 'open') return { id: req.id, result: { revision, documentId: 'doc-1', json: stored, mode: 'edit' } }
  if (req.method === 'commit') {
    if (req.params.base !== revision) return { id: req.id, result: { kind: 'conflict' } }
    revision = '2'.repeat(32); stored = req.params.json
    return { id: req.id, result: { kind: 'committed', revision, operation: req.params.operation } }
  }
  if (req.method === 'close') return { id: req.id, result: 'closed' }
  return { id: req.id, error: 'unknown' }
}
const exchange = hostExchange(token)
const request = { id: 'c'.repeat(32), method: 'open', params: {} }
const reply = await exchange(request)
const first = seen[0]
ok(HOST_RPC_PATH === '/bento-tdf/rpc' && first.input === '/bento-tdf/rpc', 'one request, to /bento-tdf/rpc on the page origin')
const headers = first.init.headers as Record<string, string>
ok(first.init.method === 'POST' && headers['Content-Type'] === 'application/json' && headers['X-Bento-Capability'] === token && Object.keys(headers).length === 2,
  'POST, Content-Type: application/json, X-Bento-Capability: <token>, nothing else')
ok(first.init.cache === 'no-store' && first.init.credentials === 'omit', 'cache: no-store, credentials: omit')
ok(first.init.body === JSON.stringify(request), 'the body is the request, as JSON')
ok(JSON.stringify(reply) === JSON.stringify(host(request)), 'the reply is the response body, untouched')
for (const status of [201, 204, 302, 403, 500]) {
  respond = () => new Response(status === 204 || status === 302 ? null : '{}', { status })
  await assert.rejects(exchange(request)).then(() => ok(true, `HTTP ${status} is an error`), () => ok(false, `HTTP ${status} is an error`))
}
respond = () => new Response('not json', { status: 200 })
await exchange(request).then(() => ok(false, 'a body that is not JSON is an error'), () => ok(true, 'a body that is not JSON is an error'))
respond = (body) => new Response(JSON.stringify(body), { status: 200 })

seen.length = 0
const channel = workspaceChannel(exchange)
const opened = await channel.open()
ok(opened.documentId === 'doc-1' && opened.mode === 'edit' && opened.revision === revision, 'the WorkspaceChannel opens over it')
const committed = await channel.commit({ base: opened.revision, operation: 'd'.repeat(32), json: '{"docId":"doc-1","title":"y"}' })
ok(committed.kind === 'committed' && stored.includes('"y"'), 'and commits through it')
const stale = await channel.commit({ base: opened.revision, operation: 'e'.repeat(32), json: '{}' })
ok(stale.kind === 'conflict', 'a stale base comes back as a conflict')
await channel.close()
ok(seen.map((s) => JSON.parse(String(s.init.body)).method).join() === 'open,commit,commit,close' &&
  seen.every((s) => (s.init.headers as Record<string, string>)['X-Bento-Capability'] === token), 'every request carries the capability; close ends the scope')
ok(new Set(seen.map((s) => JSON.parse(String(s.init.body)).id)).size === seen.length, 'each request has its own correlation id')

// ---------------------------------------------------------------- the entry
console.log('the protected entry and the standalone one')
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
const page = read('slides/protected.html')
ok(page.includes(`<meta http-equiv="Content-Security-Policy" content="${CSP}" />`), 'protected.html carries the host contract\'s CSP, exactly')
const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
ok(scripts.length === 1 && /\btype="module"/.test(scripts[0][1]) && /\bsrc="\/src\/protected-boot\.ts"/.test(scripts[0][1]) && scripts[0][2].trim() === '',
  'one script, a same-origin module, no inline code')
ok(!/\son[a-z]+=/i.test(page) && !/https?:\/\//.test(page.replace(/<!--[\s\S]*?-->/g, '')), 'no inline handlers and no remote URL in the page')
ok(/PLATFORM NOT VERIFIED/.test(page), 'the banner says PLATFORM NOT VERIFIED')
ok(!/protected/i.test(read('slides/index.html')), 'the standalone index.html does not mention the protected entry')
const main = read('slides/src/main.ts')
ok(!/protected/.test(main.replace(/\/\/.*$/gm, '')), 'main.ts imports nothing protected')
const vite = read('slides/vite.config.ts')
ok(/const PROTECTED = process\.env\.BENTO_PROTECTED === '1'/.test(vite) && /\.\.\.\(PROTECTED \? \{ rollupOptions: \{ input: \{ protected: 'protected\.html' \} \} \} : \{\}\)/.test(vite),
  'vite builds protected.html only under BENTO_PROTECTED=1; every other build keeps its default input')
const pkg = JSON.parse(read('slides/package.json')) as { scripts: Record<string, string> }
ok(/BENTO_PROTECTED=1 vite build --outDir dist-protected/.test(pkg.scripts['build:protected'] ?? '') && !/BENTO_PROTECTED/.test(pkg.scripts['build:single']),
  'npm run build:protected writes dist-protected/; build:single is untouched')

// only the protected entry constructs the editor in protected mode
const srcFiles = (dir: string, out: string[] = []): string[] => {
  for (const e of readdirSync(join(root, dir))) {
    const p = join(dir, e)
    if (statSync(join(root, p)).isDirectory()) srcFiles(p, out)
    else if (/\.ts$/.test(e)) out.push(p)
  }
  return out
}
/** How many arguments each `new Editor(` call passes (commas at its own depth). */
const editorCalls = (text: string) => [...text.matchAll(/new Editor\(/g)].map((m) => {
  let depth = 1, args = 1, i = m.index! + m[0].length
  if (text[i] === ')') return 0
  for (; i < text.length && depth > 0; i++) {
    const c = text[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 1) args++
  }
  return args
})
const constructions = srcFiles('slides/src').flatMap((f) => editorCalls(read(f)).map((args) => ({ f, args })))
ok(constructions.some((c) => c.f === 'slides/src/main.ts' && c.args === 2), 'main.ts constructs the editor with two arguments (no protected mode)')
ok(constructions.filter((c) => c.args > 2).map((c) => c.f).join() === 'slides/src/protected-app.ts', 'the only protected construction is protected-app.ts\'s')

const editor = read('slides/src/editor/editor.ts')
for (const id of PROTECTED_BLOCKED_COMMANDS) ok(editor.includes(`{ id: '${id}',`), `the removed command '${id}' still exists under that id`)
ok(/const list = this\.prot \? all\.filter\(\(c\) => !PROTECTED_BLOCKED_COMMANDS\.has\(c\.id\)\) : all/.test(editor), 'the command list drops them in protected mode only')

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
