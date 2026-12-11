#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Concurrent host-save qualification in a disposable Chromium profile.
// Only the disposable extension copy opts in and receives a scheduling barrier.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'bento-coordination-extension-'))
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
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,\n      experimentalFileObservation: true,\n      experimentalHostWriteCoordination: true,')
  // Delay exactly one real download-backed write; observe arrival at the
  // actual worker entry points. Never replace the writer or its response.
  patch(join(ext, 'src/background.js'), 'export async function write(sender, text, deps = {}) {',
    'export async function write(sender, text, deps = {}) {\n  globalThis.fixtureWrites?.push(pathFromSender(sender))')
  patch(join(ext, 'src/background.js'), 'export async function storeOp(op, sender, payload, deps = docstoreDeps()) {',
    'export async function storeOp(op, sender, payload, deps = docstoreDeps()) {\n  if (op === "store.get") globalThis.fixtureReads?.push(pathFromSender(sender))')
  patch(join(ext, 'src/background.js'), '      const bytes = await (deps.writeViaDownloads ?? writeViaDownloads)(r.rel, text, deps.filegrant)',
    '      if (globalThis.fixtureHoldPath === pathFromSender(sender) && !globalThis.fixtureEntered) {\n        globalThis.fixtureEntered = true\n        await globalThis.fixtureHold\n      }\n      const bytes = await (deps.writeViaDownloads ?? writeViaDownloads)(r.rel, text, deps.filegrant)')
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", "'saveas', 'store', 'recovery-delta-v1']")
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { docStore, negotiatedRecoveryTransport } from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    'globalThis.rig = { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks }',
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + bundle])
  mkdirSync(join(work, 'profile', 'Default'), { recursive: true })
  writeFileSync(join(work, 'profile', 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: work, prompt_for_download: false },
  }))
  ctx = await pw.chromium.launchPersistentContext(join(work, 'profile'), {
    downloadsPath: work, acceptDownloads: true,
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
  {
    // CDP "allow" chooses a URL-derived basename (download.txt for a
    // data URL), bypassing the extension's requested filename. Restore
    // normal Chrome target selection using the disposable profile prefs.
    const blank = ctx.pages()[0] || await ctx.newPage()
    const session = await ctx.newCDPSession(blank)
    await session.send('Browser.setDownloadBehavior', { behavior: 'default' })
    const filename = 'recovery-probe.bento.html'
    const probePath = join(work, filename)
    const before = '<!doctype html><title>Before probe</title>'
    const after = '<!doctype html><title>After probe</title>'
    writeFileSync(probePath, before)
    // Verify the same HTML data URL and overwrite behavior used by the
    // real writer. Stop before the save scenarios if Chrome does not
    // honor the intended destination. No extension grant is fabricated.
    const probe = await worker.evaluate(async ({ filename, after }) => {
      const id = await chrome.downloads.download({
        url: 'data:text/html;base64,' + btoa(after), filename, conflictAction: 'overwrite', saveAs: false,
      })
      for (let i = 0; i < 100; i++) {
        const [item] = await chrome.downloads.search({ id })
        if (item?.state === 'complete') return { path: item.filename, filename }
        if (item?.state === 'interrupted') throw Error('fixture download interrupted: ' + item.error)
        await new Promise(r => setTimeout(r, 50))
      }
      throw Error('fixture download not completed')
    }, { filename, after })
    assert.equal(probe.path, probePath, 'browser honors exact fixture download destination')
    assert.equal(readFileSync(probePath, 'utf8'), after, 'browser overwrites fixture rather than renaming download')
  }
  const open = async file => {
    const page = await ctx.newPage()
    await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() => globalThis.rig && globalThis.__bentoHost?.ops.includes('recovery-delta-v1'), null, { timeout: 20000 })
    return page
  }
  const target = join(work, 'concurrent.bento.html'), other = join(work, 'independent.bento.html')
  const html = doc => '<!doctype html><script id="bento-doc" type="application/bento+json">' +
    JSON.stringify(doc) + '</' + 'script><script src="bundle.js"></script>'
  const plain = title => html({ format: 'bento/slides', docId: 'coordination-fixture', title })
  writeFileSync(target, plain('initial'))
  writeFileSync(other, plain('other initial'))
  const salt = randomBytes(16), iv = randomBytes(12), it = 600_000
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync('fixture-only-password', salt, it, 32, 'sha256'), iv)
  const data = Buffer.concat([cipher.update(JSON.stringify({ format: 'bento/slides', docId: 'coordination-fixture', title: 'encrypted' })), cipher.final(), cipher.getAuthTag()])
  const encrypted = html({ format: 'bento/enc', v: 1, it, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') })
  const first = await open(target), seal = await open(target), stale = await open(target)
  const reader = await open(target), independent = await open(other)
  const seeded = await first.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const real = negotiatedRecoveryTransport(docStore()), status = await real.status()
    if (!status.ok) return false
    return (await transferRecoveryChunks(real, planRecoveryChunks({
      docId: 'coordination-fixture', title: 'prior recovery',
    }, Date.now(), status.generation), () => false)).kind === 'stored'
  })
  assert(seeded, 'seed actual worker recovery')
  for (const p of [first, seal, stale, independent]) {
    await p.evaluate(async () => {
      window.__bentoRuntime = '1.2.12'
      window.fixtureHandle = await window.showSaveFilePicker({
        id: 'bento-doc', suggestedName: location.pathname.split('/').at(-1),
      })
    })
  }
  await worker.evaluate(path => {
    globalThis.fixtureWrites = []
    globalThis.fixtureReads = []
    globalThis.fixtureHoldPath = path
    globalThis.fixtureEntered = false
    globalThis.fixtureHold = new Promise(resolve => { globalThis.fixtureRelease = resolve })
  }, target)
  const write = (p, text) => p.evaluate(async text => {
    try {
      const w = await window.fixtureHandle.createWritable()
      await w.write(text)
      await w.close()
      return { ok: true }
    } catch (e) { return { ok: false, reason: e.message } }
  }, text)
  const wait = async (predicate, arg) => {
    for (let i = 0; i < 200; i++) {
      if (await worker.evaluate(predicate, arg)) return
      await new Promise(r => setTimeout(r, 25))
    }
    throw Error('worker scheduling barrier not reached')
  }
  let a, b, c, read, independentResult, readFinished = false, samePathFinished = 0, isolationPassed = false
  try {
    a = write(first, plain('earlier')).then(r => { samePathFinished++; return r })
    await wait(() => globalThis.fixtureEntered)
    b = write(seal, encrypted).then(r => { samePathFinished++; return r })
    await wait(path => globalThis.fixtureWrites.filter(p => p === path).length >= 2, target)
    c = write(stale, plain('stale')).then(r => { samePathFinished++; return r })
    await wait(path => globalThis.fixtureWrites.filter(p => p === path).length >= 3, target)
    read = reader.evaluate(async () => {
      const bytes = await globalThis.rig.docStore().get('recovery')
      return bytes === null ? 'absent' : 'present'
    }).then(r => { readFinished = true; return r }, e => { readFinished = true; return 'error: ' + e.message })
    await wait(path => globalThis.fixtureReads.includes(path), target)
    independentResult = await write(independent, plain('other finished'))
    const row = 'actual extension holds same-path saves and recovery while independent file completes'
    const isolated = independentResult.ok && readFileSync(other, 'utf8') === plain('other finished') &&
      samePathFinished === 0 && !readFinished && readFileSync(target, 'utf8') === plain('initial')
    console.log((isolated ? 'ok    ' : 'FAIL  ') + row)
    // Always release the writer even when replaying against the old code.
    // The remaining assertions run after all real responses have settled.
    isolationPassed = isolated
  } finally {
    await worker.evaluate(() => globalThis.fixtureRelease())
  }
  const [earlier, sealed, refused, recovery] = await Promise.all([a, b, c, read])
  const row = 'actual extension rejects queued stale plaintext save and preserves encrypted file'
  const correct = earlier.ok && sealed.ok && !refused.ok &&
    refused.reason === 'sealed document requires trusted unseal authorization' &&
    readFileSync(target, 'utf8') === encrypted && recovery === 'absent'
  console.log((correct ? 'ok    ' : 'FAIL  ') + row)
  assert(isolationPassed && correct, JSON.stringify({ earlier, sealed, refused, recovery }))
  // The ordered saved hash must be visible by the time save acknowledges.
  const storedHash = await worker.evaluate(path => new Promise((resolve, reject) => {
    // ServiceWorkerGlobalScope disallows dynamic import. Inspect the actual
    // durable worker-owned database with a read-only transaction instead.
    const open = indexedDB.open('bento-docstore', 1)
    open.onerror = () => reject(open.error)
    open.onupgradeneeded = () => open.transaction.abort()
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('kv', 'readonly')
        const get = tx.objectStore('kv').get('h' + String.fromCharCode(0) + path)
        tx.oncomplete = () => { db.close(); resolve(get.result?.hash) }
        tx.onabort = tx.onerror = () => { db.close(); reject(tx.error ?? Error('hash read failed')) }
      } catch (e) { db.close(); reject(e) }
    }
  }), target)
  const { createHash } = await import('node:crypto')
  const expected = createHash('sha256').update(JSON.stringify({ format: 'bento/enc', v: 1, it, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') })).digest('hex')
  assert.equal(storedHash, expected, 'saved hash is ordered with encrypted file')
  console.log('ok    real worker saved hash matches final encrypted file')
  // No recovery operation occurs between independent disk replacement
  // and the stale host save. The save itself must discover the new state.
  const otherSeed = await independent.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const real = negotiatedRecoveryTransport(docStore()), status = await real.status()
    if (!status.ok) return false
    return (await transferRecoveryChunks(real, planRecoveryChunks({
      docId: 'coordination-fixture', title: 'independent prior recovery',
    }, Date.now(), status.generation), () => false)).kind === 'stored'
  })
  assert(otherSeed, 'seed independent prior recovery')
  const unknown = '<!doctype html><title>Unrecognized external fixture</title>'
  writeFileSync(other, unknown)
  const unknownSave = await write(independent, plain('must not replace unknown'))
  const unknownRow = 'actual host save refuses unknown external disk state without writing'
  const unknownOk = !unknownSave.ok && unknownSave.reason === 'recovery file state unknown' &&
    readFileSync(other, 'utf8') === unknown
  console.log((unknownOk ? 'ok    ' : 'FAIL  ') + unknownRow)
  assert(unknownOk, unknownRow)
  writeFileSync(other, plain('other finished'))
  const retained = await independent.evaluate(async () => {
    const bytes = await globalThis.rig.docStore().get('recovery')
    return bytes !== null && JSON.parse(new TextDecoder().decode(bytes)).title === 'independent prior recovery'
  })
  assert(retained, 'unknown save refusal preserves existing checkpoint')
  writeFileSync(other, encrypted)
  const externalSave = await write(independent, plain('must not replace ciphertext'))
  const externalRow = 'actual host save discovers external encryption and refuses stale plaintext replacement'
  const externalOk = !externalSave.ok && externalSave.reason === 'sealed document requires trusted unseal authorization' &&
    readFileSync(other, 'utf8') === encrypted
  console.log((externalOk ? 'ok    ' : 'FAIL  ') + externalRow)
  assert(externalOk, externalRow)
  // Read the durable latch before any further page recovery request can
  // observe disk encryption; prove the SAVE established it and purged data.
  const durable = await worker.evaluate(path => new Promise((resolve, reject) => {
    const open = indexedDB.open('bento-docstore', 1)
    open.onerror = () => reject(open.error)
    open.onupgradeneeded = () => open.transaction.abort()
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('kv', 'readonly')
      const store = tx.objectStore('kv')
      const sep = String.fromCharCode(0)
      const seal = store.get('s' + sep + path + sep + 'recovery')
      const head = store.get('m' + sep + path + sep + 'recovery')
      tx.oncomplete = () => { db.close(); resolve({ sealed: !!seal.result, headAbsent: head.result === undefined }) }
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error ?? Error('seal read failed')) }
    }
  }), other)
  assert(durable.sealed && durable.headAbsent, 'save observation durably seals and removes recovery without another recovery boundary')
  console.log('ok    save-time external observation establishes durable seal and purges prior checkpoint')
  for (const p of [first, seal, stale, reader, independent]) await p.close()
} finally {
  try { await ctx?.close() } finally { rmSync(work, { recursive: true, force: true }) }
}
