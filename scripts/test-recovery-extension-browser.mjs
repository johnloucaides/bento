#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Installed-extension recovery qualification in a disposable Chromium profile.
// Only the copied extension's dependency opt-in and advertisement change.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'bento-recovery-extension-'))
const ext = join(work, 'extension')
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
let ctx
try {
  cpSync(join(root, 'home/webext'), ext, { recursive: true })
  function patch(file, from, to) {
    const src = readFileSync(file, 'utf8')
    assert.equal(src.split(from).length, 2, 'test-copy patch must match exactly once: ' + file)
    writeFileSync(file, src.replace(from, to))
  }
  patch(join(ext, 'src/background.js'), '      db: docstore.idbAdapter(),',
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,')
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", "'saveas', 'store', 'recovery-delta-v1']")
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { docStore, negotiatedRecoveryTransport } from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    'globalThis.rig = { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks }',
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + bundle])
  const a = join(work, 'a.bento.html'), b = join(work, 'b.bento.html')
  for (const file of [a, b]) writeFileSync(file, '<!doctype html><title>Recovery fixture</title><script src="bundle.js"></script>')

  ctx = await pw.chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  })
  await ctx.route(/^https?:/, r => r.abort())
  await ctx.routeWebSocket(/.*/, ws => ws.close())
  let worker = ctx.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'))
  if (!worker) worker = await ctx.waitForEvent('serviceworker', { timeout: 20000 })
  const id = new URL(worker.url()).host
  const allowed = () => worker.evaluate(() => new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve)))
  // Exercise the user's ordinary per-extension file-access setting in the
  // disposable profile; never change the real user's browser or preferences.
  if (!await allowed()) {
    const settings = await ctx.newPage()
    await settings.goto('chrome://extensions/?id=' + id)
    const toggle = settings.locator('#allow-on-file-urls').locator('cr-toggle')
    await toggle.waitFor({ timeout: 20000 })
    await toggle.click()
    for (let i = 0; i < 40 && !await allowed(); i++) await settings.waitForTimeout(100)
    await settings.close()
  }
  assert(await allowed(), 'fixture extension file access enabled')
  const open = async file => {
    const page = await ctx.newPage()
    await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() => globalThis.rig && globalThis.__bentoHost?.ops.includes('recovery-delta-v1'), null, { timeout: 20000 })
    return page
  }
  const page = await open(a)
  const result = await page.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const store = docStore(), real = negotiatedRecoveryTransport(store)
    if (!real) throw Error('test extension capability not negotiated')
    const doc = { docId: 'fixture', title: 'initial', assets: { media: 'A'.repeat(4_000_000) }, slides: [{ notes: 'old' }] }
    let sent = 0
    const transport = { ...real, stage: (tx, i, bytes) => { sent += bytes.length; return real.stage(tx, i, bytes) } }
    const status = await real.status()
    if (!status.ok || status.generation !== null) throw Error('unexpected initial status: ' + JSON.stringify(status))
    const first = await transferRecoveryChunks(transport, planRecoveryChunks(doc, Date.now(), status.generation), () => false)
    if (first.kind !== 'stored') throw Error('initial transfer: ' + first.kind)
    const initial = sent
    doc.title = 'edited'; doc.slides[0].notes = 'new'; sent = 0
    const second = await transferRecoveryChunks(transport, planRecoveryChunks(doc, Date.now(), first.base.generation, first.base), () => false)
    if (second.kind !== 'stored') throw Error('incremental transfer: ' + second.kind)
    const incremental = sent
    const bytes = await store.get('recovery')
    const snap = JSON.parse(new TextDecoder().decode(bytes))
    const restored = JSON.parse(snap.json)
    return { initial, incremental, exact: restored.title === 'edited' &&
      restored.slides[0].notes === 'new' && restored.assets.media === doc.assets.media }
  })
  assert(result.initial > 4_000_000 && result.incremental < result.initial * .2 && result.exact)
  console.log('EXTENSION RECOVERY ' + JSON.stringify(result))
  const other = await open(b)
  assert(await other.evaluate(async () => (await globalThis.rig.docStore().get('recovery')) === null),
    'second local file has no recovery from first file')
  await other.close()
  await page.reload()
  await page.waitForFunction(() => globalThis.rig && globalThis.__bentoHost?.ops.includes('store'))
  const restored = await page.evaluate(async () => {
    const store = globalThis.rig.docStore()
    const snap = JSON.parse(new TextDecoder().decode(await store.get('recovery')))
    const doc = JSON.parse(snap.json)
    return doc.title === 'edited' && doc.assets.media === 'A'.repeat(4_000_000) &&
      await store.delete('recovery') && await store.get('recovery') === null
  })
  assert(restored, 'ordinary client reads and deletes committed recovery after reload')
  console.log('ok    installed extension initial and incremental transfer, partition isolation, legacy read/delete after reload')
} finally {
  try { await ctx?.close() } finally { rmSync(work, { recursive: true, force: true }) }
}
