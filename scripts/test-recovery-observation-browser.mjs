#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// External file observation qualification in a disposable Chromium profile.
// Only the copied extension's dependency opt-in and advertisement change.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'bento-observation-extension-'))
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
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,\n      experimentalFileObservation: true,')
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", "'saveas', 'store', 'recovery-delta-v1']")
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { docStore, negotiatedRecoveryTransport } from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    'globalThis.rig = { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks }',
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + bundle])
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
  {
    // The real worker fetches its own browser-stamped path; no stub
    // or injected response stands in for the disk observation.
    const file = join(work, 'external-seal.bento.html')
    const fixture = '<!doctype html><script id="bento-doc" type="application/bento+json">{"format":"bento/slides","docId":"external-fixture"}</' +
      'script><script src="bundle.js"></script>'
    writeFileSync(file, fixture)
    const p = await open(file)
    const initial = await p.evaluate(async () => {
      const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
      const store = docStore(), real = negotiatedRecoveryTransport(store)
      const status = await real.status()
      if (!status.ok) return { ok: false, reason: status.reason }
      const saved = await transferRecoveryChunks(real, planRecoveryChunks({
        docId: 'external-fixture', title: 'previous checkpoint',
      }, Date.now(), status.generation), () => false)
      if (saved.kind !== 'stored') return { ok: false, reason: saved.kind }
      const pending = await real.begin(saved.base.generation, [{ size: 3 }])
      if (!pending.ok) return pending
      const staged = await real.stage(pending.tx, 0, new Uint8Array([65,66,67]))
      if (!staged.ok) return staged
      window.externalTx = pending.tx
      return { ok: true, generation: saved.base.generation }
    })
    assert(initial.ok, 'external observation fixture seed: ' + JSON.stringify(initial))
    // Change only the synthetic local file; the current tab stays open.
    writeFileSync(file, '<!doctype html><title>Unrecognized fixture</title>')
    const unknown = await p.evaluate(async () => {
      const real = globalThis.rig.negotiatedRecoveryTransport(globalThis.rig.docStore())
      return await real.commit(window.externalTx)
    })
    const unknownRow = 'external unknown file state refuses checkpoint publication through actual worker'
    const unknownOk = !unknown.ok && unknown.reason === 'recovery file state unknown'
    console.log((unknownOk ? 'ok    ' : 'FAIL  ') + unknownRow)
    assert(unknownOk, unknownRow)
    writeFileSync(file, fixture)
    const retained = await p.evaluate(async generation => {
      const store = globalThis.rig.docStore(), real = globalThis.rig.negotiatedRecoveryTransport(store)
      const status = await real.status()
      const bytes = await store.get('recovery')
      return status.ok && status.generation === generation &&
        JSON.parse(new TextDecoder().decode(bytes)).title === 'previous checkpoint'
    }, initial.generation)
    assert(retained, 'external unknown state preserves prior recovery')
    // Canonical envelope with genuine ciphertext; no need to decrypt it
    // in the worker. The marker is conservative positive disk evidence.
    const salt = randomBytes(16), iv = randomBytes(12), it = 600_000
    const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync('external-fixture-only', salt, it, 32, 'sha256'), iv)
    const data = Buffer.concat([cipher.update('{"format":"bento/slides","docId":"external-fixture"}'), cipher.final(), cipher.getAuthTag()])
    const envelope = { format: 'bento/enc', v: 1, it, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') }
    writeFileSync(file, '<!doctype html><script id="bento-doc" type="application/bento+json">' + JSON.stringify(envelope) + '</' + 'script>')
    const blocked = await p.evaluate(async () => {
      const store = globalThis.rig.docStore(), real = globalThis.rig.negotiatedRecoveryTransport(store)
      const committed = await real.commit(window.externalTx)
      return committed.reason === 'sealed' && await store.get('recovery') === null
    })
    assert(blocked, 'actual external encryption purges recovery and refuses already staged checkpoint')
    writeFileSync(file, fixture)
    assert(await p.evaluate(async () => (await globalThis.rig.negotiatedRecoveryTransport(globalThis.rig.docStore()).status()).reason === 'sealed'),
      'later plaintext file does not authorize unseal')
    await p.close()
    console.log('ok    actual worker independently observes external file change and seals recovery')
  }
} finally {
  try { await ctx?.close() } finally { rmSync(work, { recursive: true, force: true }) }
}
