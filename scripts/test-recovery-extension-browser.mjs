#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Installed-extension recovery qualification in a disposable Chromium profile.
// Only the copied extension's dependency opt-in and advertisement change.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { shallowFetch } from './lib/ci-fetch.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'bento-recovery-extension-'))
const ext = join(work, 'extension')
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const large = process.env.BENTO_RECOVERY_LARGE === '1'
const frozen = process.env.BENTO_RECOVERY_FROZEN === '1'
const saveSeal = process.env.BENTO_RECOVERY_SAVE === '1'
const observeFile = process.env.BENTO_RECOVERY_OBSERVE === '1'
// bento/slides 1.2.12-era source, predates recovery-delta-v1.
const OLD = '1d063726da1e38753080785bca80edd2eef2b631'
let ctx
try {
  cpSync(join(root, 'home/webext'), ext, { recursive: true })
  function patch(file, from, to) {
    const src = readFileSync(file, 'utf8')
    assert.equal(src.split(from).length, 2, 'test-copy patch must match exactly once: ' + file)
    writeFileSync(file, src.replace(from, to))
  }
  patch(join(ext, 'src/background.js'), '      db: docstore.idbAdapter(),',
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,' + (observeFile ? '\n      get experimentalFileObservation() { return globalThis.fixtureFileObservation === true },' : ''))
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", "'saveas', 'store', 'recovery-delta-v1']")
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { docStore, negotiatedRecoveryTransport } from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    'globalThis.rig = { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks }',
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + bundle])
  // Compile the actual historical client, not a reimplementation of its wire
  // protocol. Fetch only through the repo's shallow-CI helper. Missing old
  // code is a hard failure even on local runs.
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  try { git('cat-file', '-e', OLD + '^{commit}') } catch {
    const why = shallowFetch(root, ['origin', OLD])
    if (why) throw Error('Missing old client commit ' + OLD + ': ' + why)
  }
  const historical = git('show', OLD + ':kernel/src/docstore.ts')
  assert(!historical.includes('recovery-delta-v1') && !historical.includes('recoveryTransport('),
    'historical client must predate the incremental transport')
  const oldSource = join(work, 'old-docstore.ts'), oldEntry = join(work, 'old-entry.ts'), oldBundle = join(work, 'old-bundle.js')
  writeFileSync(oldSource, historical)
  writeFileSync(oldEntry, "import * as old from './old-docstore.ts'; globalThis.oldRecovery = old")
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [oldEntry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + oldBundle])
  let oldShell
  if (frozen) {
    // Rebuild unmodified historical sources, not a release or signed artifact.
    // Reuse installed dependencies only if the lockfile package entries
    // match exactly. Keep generated files out of the current checkout.
    const tree = join(work, 'historical-tree'), archive = join(work, 'historical.tar')
    mkdirSync(tree)
    execFileSync('git', ['-C', root, 'archive', '--format=tar', '--output=' + archive, OLD])
    execFileSync('tar', ['-xf', archive, '-C', tree])
    rmSync(archive)
    const lock = dir => JSON.parse(readFileSync(join(dir, 'slides/package-lock.json'), 'utf8')).packages
    const historicalPackages = lock(tree), currentPackages = lock(root)
    delete historicalPackages['']; delete currentPackages['']
    // Later builds added tooling packages, but every historical package
    // entry (including resolved URL and integrity) must still match exactly.
    // Remove later-only packages from the disposable copy, not the checkout.
    for (const [name, expected] of Object.entries(historicalPackages)) {
      assert.deepEqual(currentPackages[name], expected, 'historical lock entry differs: ' + name)
    }
    cpSync(join(root, 'slides/node_modules'), join(tree, 'slides/node_modules'), { recursive: true, verbatimSymlinks: true })
    const extras = Object.keys(currentPackages).filter(name => !Object.hasOwn(historicalPackages, name))
    for (const name of extras) {
      assert(/^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*$/.test(name) &&
        !name.split('/').some(part => part === '.' || part === '..'), 'unexpected lock path: ' + name)
      assert(!Object.keys(historicalPackages).some(key => key.startsWith(name + '/')), 'later-only package contains historical dependency: ' + name)
      rmSync(join(tree, 'slides', name), { recursive: true, force: true })
    }
    console.log('ok    historical lock entries match; removed ' + extras.length + ' later-only packages')
    execFileSync('npm', ['run', 'build:single'], { cwd: join(tree, 'slides'), stdio: 'inherit',
      env: { ...process.env, BENTO_TEST_SEAL: '0' } })
    oldShell = readFileSync(join(tree, 'slides/dist-single/Bento_Slides.bento.html'), 'utf8')
    console.log('ok    rebuilt historical single-file editor at ' + OLD)
  }
  const a = join(work, 'a.bento.html'), b = join(work, 'b.bento.html')
  for (const file of [a, b]) writeFileSync(file, '<!doctype html><title>Recovery fixture</title><script src="bundle.js"></script>')

  // All browser downloads and fixtures are inside the disposable work tree.
  // The actual Chrome downloads API and ordinary destination resolution are
  // used; the extension is not given a forged grant or a different writer.
  if (saveSeal) {
    mkdirSync(join(work, 'profile', 'Default'), { recursive: true })
    writeFileSync(join(work, 'profile', 'Default', 'Preferences'), JSON.stringify({
      download: { default_directory: work, prompt_for_download: false },
    }))
  }
  ctx = await pw.chromium.launchPersistentContext(join(work, 'profile'), {
    ...(saveSeal ? { downloadsPath: work, acceptDownloads: true } : {}),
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
  if (saveSeal) {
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
  const page = await open(a)
  const result = await page.evaluate(async large => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const store = docStore(), real = negotiatedRecoveryTransport(store)
    if (!real) throw Error('test extension capability not negotiated')
    const count = large ? 135 : 4
    const value = i => 'A'.repeat(999_988) + String(i).padStart(12, '0')
    const doc = { docId: 'fixture', title: 'initial',
      assets: Object.fromEntries(Array.from({ length: count }, (_, i) => ['media-' + i, value(i)])),
      slides: Array.from({ length: large ? 1487 : 20 }, (_, i) => ({
        id: 's' + i, notes: 'N'.repeat(large ? 4000 : 100),
      })), collab: { key: 'TEST-NOT-FOR-RECOVERY' },
    }
    let sent = 0, stages = 0, maxChunk = 0
    const transport = { ...real, stage: (tx, i, bytes) => {
      sent += bytes.length; stages++; maxChunk = Math.max(maxChunk, bytes.length)
      return real.stage(tx, i, bytes)
    } }
    const write = async (expected, base) => {
      sent = 0; stages = 0; maxChunk = 0
      const plan = planRecoveryChunks(doc, Date.now(), expected, base)
      if (!plan) throw Error('capture refused')
      const size = plan.sizes.reduce((a, b) => a + b, 0)
      const start = performance.now()
      const result = await transferRecoveryChunks(transport, plan, () => false)
      if (result.kind !== 'stored') throw Error('transfer: ' + result.kind)
      return { base: result.base, metrics: { size, sent, stages, maxChunk, ms: performance.now() - start } }
    }
    const status = await real.status()
    if (!status.ok || status.generation !== null) throw Error('unexpected initial status: ' + JSON.stringify(status))
    const first = await write(status.generation)
    doc.title = 'edited'; doc.slides[0].notes = 'new'
    const second = await write(first.base.generation, first.base)
    // Reload below before materializing the large legacy JSON. Avoid holding
    // capture plans, source assets and the restored body in one page.
    return { initial: first.metrics, incremental: second.metrics }
  }, large)
  assert(result.initial.sent >= (large ? 140_000_000 : 4_000_000))
  assert.equal(result.initial.sent, result.initial.size)
  assert(result.incremental.sent < result.initial.sent * .2)
  assert(result.initial.maxChunk <= 3 * 1024 * 1024 && result.incremental.maxChunk <= 3 * 1024 * 1024)
  console.log('EXTENSION RECOVERY ' + JSON.stringify(result))
  // Exercise real host refusal without allocating an oversized document.
  // The declared parts exceed the host's configured recovery value limit.
  const before = await page.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport } = globalThis.rig
    const real = negotiatedRecoveryTransport(docStore())
    const status = await real.status()
    if (!status.ok) throw Error('status before refusal')
    const refused = await real.begin(status.generation, Array.from({ length: 86 }, () => ({ size: 3 * 1024 * 1024 })))
    const after = await real.status()
    return { generation: status.generation, rejected: !refused.ok && refused.reason === 'too large',
      unchanged: after.ok && after.generation === status.generation }
  })
  assert(before.rejected && before.unchanged, 'host size refusal preserves committed recovery')
  // Deterministic quota fault at the real IndexedDB write boundary of the
  // disposable extension worker. This is NOT measured disk exhaustion.
  worker = ctx.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'))
  assert(worker, 'extension worker available for fault injection')
  await worker.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    globalThis.recoveryQuotaHits = 0
    globalThis.restoreRecoveryPut = () => { IDBObjectStore.prototype.put = original }
    IDBObjectStore.prototype.put = function(value, ...args) {
      if (this.name === 'kv' && typeof value === 'string' && globalThis.recoveryQuotaHits === 0) {
        globalThis.recoveryQuotaHits++
        throw new DOMException('fixture quota exceeded', 'QuotaExceededError')
      }
      return original.call(this, value, ...args)
    }
  })
  let failure
  try {
    failure = await page.evaluate(async () => {
      const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
      const real = negotiatedRecoveryTransport(docStore())
      const status = await real.status()
      if (!status.ok) throw Error('status before quota fault')
      const plan = planRecoveryChunks({ docId: 'fixture', title: 'must not publish' }, Date.now(), status.generation)
      const result = await transferRecoveryChunks(real, plan, () => false)
      const after = await real.status()
      return { kind: result.kind, unchanged: after.ok && after.generation === status.generation }
    })
  } finally {
    const hits = await worker.evaluate(() => {
      globalThis.restoreRecoveryPut()
      return globalThis.recoveryQuotaHits
    })
    assert.equal(hits, 1, 'quota fault reached real worker write')
  }
  assert.equal(failure.kind, 'refused', 'quota exception is not acknowledged as stored')
  assert(failure.unchanged, 'quota refusal preserves previous generation')
  console.log('ok    configured host limit and injected quota failure preserve committed recovery')
  const other = await open(b)
  assert(await other.evaluate(async () => (await globalThis.rig.docStore().get('recovery')) === null),
    'second local file has no recovery from first file')
  await other.close()
  // Replace the fixture's runtime, keeping the same local file partition.
  // A real older client must read the committed delta using only legacy ops.
  writeFileSync(a, '<!doctype html><title>Historical recovery fixture</title><script src="old-bundle.js"></script>')
  await page.reload()
  await page.waitForFunction(() => globalThis.oldRecovery && globalThis.__bentoHost?.ops.includes('store'))
  const restored = await page.evaluate(async large => {
    const old = globalThis.oldRecovery
    const store = old.docStore()
    const snap = await old.getJSON(store, 'recovery')
    const doc = JSON.parse(snap.json)
    const count = large ? 135 : 4
    const exact = Object.keys(doc.assets).length === count &&
      Array.from({ length: count }, (_, i) => doc.assets['media-' + i] ===
        'A'.repeat(999_988) + String(i).padStart(12, '0')).every(Boolean)
    const metadata = doc.title === 'edited' && snap.docId === 'fixture' &&
      doc.slides.length === (large ? 1487 : 20) && doc.slides[0].notes === 'new' &&
      doc.slides.every((s, i) => s.id === 's' + i && s.notes === (i === 0 ? 'new' : 'N'.repeat(large ? 4000 : 100))) &&
      !Object.hasOwn(doc, 'collab')
    return exact && metadata && await store.delete('recovery') && await old.getJSON(store, 'recovery') === null
  }, large)
  assert(restored, 'historical client reads and deletes exact incremental recovery after reload')
  // Also test the reverse direction with a small legacy-format replacement.
  // The old full-write cap is intentionally unchanged, not a 141 MB old write.
  const oldWrite = await page.evaluate(async () => {
    const old = globalThis.oldRecovery, store = old.docStore()
    const doc = { docId: 'fixture', title: 'historical checkpoint', assets: { media: 'B'.repeat(4_000_000) } }
    return old.setJSON(store, 'recovery', { docId: doc.docId, at: Date.now(), title: doc.title, json: JSON.stringify(doc) })
  })
  assert.equal(oldWrite, 'stored', 'actual old client writes ordinary multi-chunk snapshot')
  writeFileSync(a, '<!doctype html><title>Recovery fixture</title><script src="bundle.js"></script>')
  await page.reload()
  await page.waitForFunction(() => globalThis.rig && globalThis.__bentoHost?.ops.includes('store'))
  const replacement = await page.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const store = docStore(), real = negotiatedRecoveryTransport(store)
    const status = await real.status()
    if (!status.ok || status.generation === null || status.sizes !== null) return false
    const snap = JSON.parse(new TextDecoder().decode(await store.get('recovery')))
    const doc = JSON.parse(snap.json)
    if (doc.title !== 'historical checkpoint' || doc.assets.media !== 'B'.repeat(4_000_000)) return false
    doc.title = 'new client after old'
    const plan = planRecoveryChunks(doc, Date.now(), status.generation)
    const result = await transferRecoveryChunks(real, plan, () => false)
    if (result.kind !== 'stored') return false
    const updated = JSON.parse(new TextDecoder().decode(await store.get('recovery')))
    return JSON.parse(updated.json).title === doc.title && await store.delete('recovery')
  })
  assert(replacement, 'new client reads old full snapshot and establishes fresh incremental generation')
  console.log('ok    historical client reads/deletes incremental recovery; new client reads old write and establishes new generation')
  console.log('HISTORICAL RECOVERY CLIENT ' + OLD)
  if (saveSeal) {
    const fixture = '<!doctype html><title>Save seal fixture</title><script src="bundle.js"></script><script src="old-bundle.js"></script>'
    const good = join(work, 'sealed-save.bento.html'), bad = join(work, 'failed-seal-save.bento.html')
    for (const file of [good, bad]) writeFileSync(file, fixture)
    // Use a genuine password-format AES-GCM envelope over synthetic data.
    const salt = randomBytes(16), iv = randomBytes(12), iterations = 600_000
    const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync('fixture-only-password', salt, iterations, 32, 'sha256'), iv)
    const data = Buffer.concat([cipher.update(JSON.stringify({ format: 'bento/slides', docId: 'seal-fixture', title: 'sealed synthetic document' })), cipher.final(), cipher.getAuthTag()])
    const envelope = { format: 'bento/enc', v: 1, it: iterations, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') }
    const encrypted = '<!doctype html><script id="bento-doc" type="application/bento+json">' + JSON.stringify(envelope) + '</' + 'script>'
    const seed = async p => p.evaluate(async () => {
      const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
      const real = negotiatedRecoveryTransport(docStore())
      const status = await real.status()
      if (!status.ok) throw Error('seed status failed')
      const result = await transferRecoveryChunks(real,
        planRecoveryChunks({ docId: 'seal-fixture', title: 'prior recovery' }, Date.now(), status.generation), () => false)
      if (result.kind !== 'stored') throw Error('seed commit failed')
      return result.base.generation
    })
    // This fixture calls the same page bridge handle as the editor, with
    // a supported runtime version and an ordinary in-place save request.
    const write = (p, text) => p.evaluate(async text => {
      window.__bentoRuntime = '1.2.12'
      try {
        const h = await window.showSaveFilePicker({ id: 'bento-doc', suggestedName: location.pathname.split('/').at(-1) })
        const w = await h.createWritable()
        await w.write(text)
        await w.close()
        return { ok: true }
      } catch (e) { return { ok: false, name: e.name, reason: e.message } }
    }, text)
    const active = await open(good), stale = await open(good)
    await seed(active)
    const staged = await active.evaluate(async () => {
      const real = globalThis.rig.negotiatedRecoveryTransport(globalThis.rig.docStore())
      const status = await real.status()
      const pending = await real.begin(status.generation, [{ size: 3 }])
      if (!pending.ok || !(await real.stage(pending.tx, 0, new Uint8Array([65, 66, 67]))).ok) throw Error('stage fixture failed')
      window.pendingRecovery = pending.tx
      return true
    })
    assert(staged)
    const saved = await write(active, encrypted)
    assert(saved.ok, 'encrypted host save: ' + JSON.stringify(saved))
    assert.equal(readFileSync(good, 'utf8'), encrypted, 'actual fixture file contains encrypted envelope')
    const blocked = await stale.evaluate(async () => {
      const old = globalThis.oldRecovery, store = old.docStore()
      return await store.get('recovery') === null &&
        await old.setJSON(store, 'recovery', { docId: 'seal-fixture', title: 'late historical checkpoint' }) === 'refused'
    })
    assert(blocked, 'stale historical client cannot recreate plaintext after acknowledged save')
    const late = await active.evaluate(async () => {
      const real = globalThis.rig.negotiatedRecoveryTransport(globalThis.rig.docStore())
      return (await real.commit(window.pendingRecovery)).reason === 'sealed'
    })
    assert(late, 'staged incremental transaction cannot commit after save')
    await active.close(); await stale.close()
    const refusedPage = await open(bad)
    const priorGeneration = await seed(refusedPage)
    worker = ctx.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'))
    assert(worker)
    // Inject an actual seal transaction failure in the disposable worker,
    // not a forged response or a modified production writer.
    await worker.evaluate(() => {
      const original = IDBObjectStore.prototype.put
        globalThis.fixtureSealFaults = 0
        globalThis.restoreFixtureSeal = () => { IDBObjectStore.prototype.put = original }
        IDBObjectStore.prototype.put = function(value, key) {
          if (this.name === 'kv' && typeof key === 'string' && key.startsWith('s' + String.fromCharCode(0))) {
            globalThis.fixtureSealFaults++
            throw new DOMException('fixture seal transaction failed', 'QuotaExceededError')
          }
          return original.apply(this, arguments)
        }
    })
    let refusal
    try { refusal = await write(refusedPage, encrypted) }
    finally {
      const hits = await worker.evaluate(() => { globalThis.restoreFixtureSeal(); return globalThis.fixtureSealFaults })
      assert.equal(hits, 1, 'fault reached actual seal transaction')
    }
    assert(!refusal.ok && refusal.reason === 'recovery seal could not be established', 'failed seal is reported by page bridge')
    assert.equal(readFileSync(bad, 'utf8'), fixture, 'failed seal does not alter fixture file')
    const preserved = await refusedPage.evaluate(async generation => {
      const store = globalThis.rig.docStore(), real = globalThis.rig.negotiatedRecoveryTransport(store)
      const status = await real.status()
      const snap = JSON.parse(new TextDecoder().decode(await store.get('recovery')))
      return status.ok && status.generation === generation && snap.title === 'prior recovery'
    }, priorGeneration)
    assert(preserved, 'failed seal preserves last committed recovery')
    await refusedPage.close()
    console.log('ok    real host encrypted file save seals recovery; failed seal blocks file write; historical and staged writes refused')
  }
  if (frozen) {
    const c = join(work, 'historical-editor.bento.html')
    const fixture = '<!doctype html><title>Recovery fixture</title><script src="bundle.js"></script>'
    writeFileSync(c, oldShell)
    await ctx.addInitScript(() => { try { localStorage.setItem('bento-slideshow-started', '1') } catch {} })
    const editor = await ctx.newPage()
    const errors = []
    editor.on('pageerror', e => errors.push(e.message))
    await editor.goto(pathToFileURL(c).href)
    await editor.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-topbar .ed-title'))
    const original = await editor.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc)))
    assert(original.docId && original.slides.length, 'historical editor produced a real document')
    await editor.close()
    // The stock shell may generate a fresh docId on each boot. Freeze the
    // observed document into its normal plaintext doc block so the same
    // identity is used for the recovery and every subsequent editor boot.
    const block = /(<script\b[^>]*\bid=["']bento-doc["'][^>]*>)[\s\S]*?(<\/script>)/gi
    assert.equal([...oldShell.matchAll(block)].length, 1)
    const shell = oldShell.replace(block, (_all, start, end) => start + JSON.stringify(original).replace(/</g, '\\u003c') + end)
    writeFileSync(c, fixture)
    const seedPage = await open(c)
    const target = 'Historical editor restored edit'
    const seeded = await seedPage.evaluate(async ({ original, target }) => {
      const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
      const real = negotiatedRecoveryTransport(docStore())
      const status = await real.status()
      if (!status.ok || status.generation !== null) return false
      const doc = { ...original, title: target }
      const plan = planRecoveryChunks(doc, Date.now(), status.generation)
      return !!plan && (await transferRecoveryChunks(real, plan, () => false)).kind === 'stored'
    }, { original, target })
    assert(seeded, 'new client seeded recovery for historical editor document')
    await seedPage.close()
    writeFileSync(c, shell)
    const oldPage = await ctx.newPage()
    oldPage.on('pageerror', e => errors.push(e.message))
    oldPage.on('dialog', d => d.dismiss())
    await oldPage.goto(pathToFileURL(c).href)
    await oldPage.waitForFunction(id => window.bento?.doc?.docId === id, original.docId)
    const restore = oldPage.locator('.ed-recover').getByRole('button', { name: /^Restore(?: anyway)?$/ })
    await restore.click({ timeout: 20000 })
    await oldPage.waitForFunction(title => window.bento.doc.title === title, target)
    assert(await oldPage.evaluate(id => window.bento.doc.docId === id, original.docId))
    const next = 'Historical editor autosaved edit'
    // Observe only the successful host reply to the actual old editor's
    // checkpoint containing this edit, not an earlier restore checkpoint.
    await oldPage.evaluate(title => {
      const pending = new Set()
      window.oldCheckpointStored = false
      window.addEventListener('message', ev => {
        const d = ev.data
        if (ev.source !== window || !d?.__bento_tray__) return
        if (d.dir === 'req' && d.op === 'store.set' && d.payload?.name === 'recovery') {
          try {
            const snap = JSON.parse(new TextDecoder().decode(d.payload.bytes))
            if (snap.title === title) pending.add(d.id)
          } catch { /* not the target checkpoint */ }
        }
        if (d.dir === 'res' && pending.delete(d.id) && d.result?.ok) window.oldCheckpointStored = true
      })
    }, next)
    await oldPage.locator('.ed-topbar .ed-title').fill(next)
    await oldPage.locator('.ed-topbar .ed-title').press('Enter')
    await oldPage.waitForFunction(title => window.bento.doc.title === title, next)
    await oldPage.waitForFunction(() => window.oldCheckpointStored, null, { timeout: 15000 })
    await oldPage.close()
    writeFileSync(c, fixture)
    const verify = await open(c)
    const exact = await verify.evaluate(async ({ next, id }) => {
      const store = globalThis.rig.docStore()
      const snapshot = JSON.parse(new TextDecoder().decode(await store.get('recovery')))
      const doc = JSON.parse(snapshot.json)
      return snapshot.docId === id && doc.docId === id && doc.title === next && await store.delete('recovery')
    }, { next, id: original.docId })
    assert(exact, 'current client reads exact historical editor autosave')
    assert.deepEqual(errors, [], 'historical editor has no page errors')
    await verify.close()
    console.log('ok    historical packaged editor offers and restores new recovery, then autosaves an edit through its old lifecycle')
  }

  if (observeFile) {
    // Enable only this additional scenario in the disposable worker.
    // The real worker fetches its own browser-stamped path; no stub
    // or injected response stands in for the disk observation.
    worker = ctx.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'))
    assert(worker)
    await worker.evaluate(() => { globalThis.fixtureFileObservation = true })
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
