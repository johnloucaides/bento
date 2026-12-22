#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// When this browser does not keep a large document's recovery copy, the app is
// told: kernel/src/autosave.ts in real Chromium, against its real limits.
//
//   node scripts/test-autosave-limit-browser.mjs
//
// Chromium's limit of 127 MiB for one IndexedDB value holds in a PRIVATE window
// (storage in memory) and not in an ordinary profile. Both are run, because
// mistaking the first for the second is easy: Playwright's default context is
// private. It proves:
//   - an ordinary profile keeps a document past the limit, exactly, and says
//     nothing;
//   - a private window refuses it, in one-byte text and at half the length in
//     two-byte text; the app is told once per document, not on every autosave;
//   - `recoveryOff` holds while it fails and clears when a copy is kept again;
//   - a small document's failed write is NOT put down to its size;
//   - a sealed document, never kept at all, says nothing.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'autosave-limit-'))
const entry = join(dir, 'entry.ts'), out = join(dir, 'bundle.js')
writeFileSync(entry, [
  'import * as autosave from ' + JSON.stringify(join(root, 'kernel/src/autosave.ts')),
  'import { configureApp } from ' + JSON.stringify(join(root, 'kernel/src/app.ts')),
  'import { setEncryptionPassword } from ' + JSON.stringify(join(root, 'kernel/src/save.ts')),
  "configureApp({ appId: 'bento-slides', appName: 'slides', manifestUrl: 'https://example.invalid/m.json' })",
  'globalThis.rig = { ...autosave, setEncryptionPassword, told: [] }',
  'autosave.onRecoveryOff(id => rig.told.push(id))',
  "rig.make = (docId, chars, mark = '') => ({ docId, title: 'Big', note: mark, body: 'A'.repeat(chars) })",
].join('\n'))
execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + out])
const bundle = readFileSync(out)
const server = createServer((req, res) => {
  const js = req.url === '/b.js'
  res.writeHead(200, { 'Content-Type': js ? 'application/javascript' : 'text/html' })
  res.end(js ? bundle : '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><script src="/b.js"></script>')
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const origin = 'http://127.0.0.1:' + server.address().port

let failures = 0, checks = 0
const ok = (cond, msg, got) => {
  checks++
  if (!cond) failures++
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${msg}${cond ? '' : ' — ' + JSON.stringify(got)}`)
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const launch = { headless: true, executablePath: process.env.CHROME_PATH }
let browser, ordinary
try {
  console.log('an ordinary profile')
  ordinary = await chromium.launchPersistentContext(join(dir, 'profile'), launch)
  let page = await ordinary.newPage()
  await page.goto(origin)
  let r = await page.evaluate(async () => {
    const doc = rig.make('big', 141_000_000)
    const stored = await rig.checkpointRecovery(doc, true)
    const back = await rig.getRecovery('big'), [v] = await rig.listVersionSummaries('big')
    return { stored, exact: back?.json === JSON.stringify(doc), version: (await rig.readVersion('big', v?.id ?? 0))?.json === JSON.stringify(doc), told: rig.told }
  })
  ok(r.stored && r.exact && r.version && !r.told.length, 'keeps a 141 MB document and its version exactly, and says nothing', r)

  console.log('a private window')
  browser = await chromium.launch(launch)
  const context = await browser.newContext()
  page = await context.newPage()
  await page.goto(origin)
  r = await page.evaluate(async () => {
    const a = await rig.checkpointRecovery(rig.make('big', 141_000_000), true), b = await rig.putRecovery(rig.make('big', 141_000_000))
    const wide = await rig.putRecovery(rig.make('wide', 70_000_000, '漢'))
    return { a, b, wide, told: [...rig.told], off: [rig.recoveryOff('big'), rig.recoveryOff('wide')], other: rig.recoveryOff('other') }
  })
  ok(!r.a && !r.b && !r.wide, 'does not keep 141 MB, nor 70 MB with one two-byte character', r)
  ok(r.told.join() === 'big,wide', 'the app is told, once per document', r)
  ok(r.off.every(Boolean) && !r.other, 'and recoveryOff says so, for those documents only', r)
  r = await page.evaluate(async () => ({ stored: await rig.putRecovery(rig.make('big', 1000)), off: rig.recoveryOff('big'), told: rig.told.length, kept: !!await rig.getRecovery('big') }))
  ok(r.stored && r.kept && !r.off && r.told === 2, 'a later copy that fits is kept, and recovery is on again', r)

  // Aborted by hand: Chromium does not check a set quota on every small write.
  r = await page.evaluate(async () => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...a) { const q = put.apply(this, a); this.transaction.abort(); return q }
    try { return { stored: await rig.putRecovery(rig.make('small', 2_000_000)), off: rig.recoveryOff('small'), told: rig.told.length } }
    finally { IDBObjectStore.prototype.put = put }
  })
  ok(!r.stored && !r.off && r.told === 2, 'a small document whose write fails is not called too large', r)
  r = await page.evaluate(async () => { rig.setEncryptionPassword('pw'); return { stored: await rig.putRecovery(rig.make('sealed', 141_000_000)), off: rig.recoveryOff('sealed'), told: rig.told.length } })
  ok(!r.stored && !r.off && r.told === 2, 'a sealed document says nothing', r)
} finally {
  await ordinary?.close(); await browser?.close()
  await new Promise(r => server.close(r))
  rmSync(dir, { recursive: true, force: true })
}
console.log(failures ? `\n${failures} of ${checks} checks FAILED` : `\n${checks} checks passed`)
process.exit(failures ? 1 : 0)
