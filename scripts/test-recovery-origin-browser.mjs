#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Browser-origin recovery and version authorization qualification in a disposable Chromium profile.
// Only the copied extension's dependency opt-in and advertisement change.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'bento-origin-cleanup-extension-'))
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
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,\n      experimentalFileObservation: true,\n      experimentalHostWriteCoordination: true,\n      experimentalReadBatch: true,\n      experimentalStreamRead: true,')
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", "'saveas', 'store', 'recovery-delta-v1', 'recovery-stream-read-v1']")
  // Observe the real isolated-world sender buffer after the browser posts
  // it. This instrumentation neither modifies the transfer list nor mocks
  // postMessage. Only the disposable extension copy is changed.
  const relay = join(ext, 'src/relay.js')
  const observe = [
    'const fixturePost = window.postMessage.bind(window)',
    'const fixtureDirect = Uint8Array.prototype.setFromBase64',
    'let fixtureDecoded = 0, fixtureCalls = 0, fixtureChunkMessages = 0, fixturePairs = 0',
    'const fixtureSend = chrome.runtime.sendMessage.bind(chrome.runtime)',
    'chrome.runtime.sendMessage = function(message, ...args) { if (message?.op === "store.chunk") { fixtureChunkMessages++; if (message.payload?.count === 2) fixturePairs++ } return fixtureSend(message, ...args) }',
    'if (typeof fixtureDirect === "function") Uint8Array.prototype.setFromBase64 = function(...args) { const result = fixtureDirect.apply(this, args); fixtureDecoded += result.written; fixtureCalls++; return result }',
    'window.postMessage = function(message, ...args) {',
    '  const bytes = message?.result?.bytes',
    '  const size = bytes instanceof Uint8Array ? bytes.byteLength : 0',
    '  const answer = fixturePost(message, ...args)',
    '  if (size) fixturePost({ fixtureTransfer: { size, detached: bytes.buffer.byteLength === 0, decoded: fixtureDecoded, calls: fixtureCalls, chunkMessages: fixtureChunkMessages, pairs: fixturePairs, native: typeof fixtureDirect === "function" } }, "*")',
    '  return answer',
    '}',
  ].join('\n')
  writeFileSync(relay, observe + '\n' + readFileSync(relay, 'utf8'))
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { configureApp } from ' + JSON.stringify(join(root, 'kernel/src/app.ts')),
    'import * as autosave from ' + JSON.stringify(join(root, 'kernel/src/autosave.ts')),
    'import * as stores from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    existsSync(join(root, 'kernel/src/recovery-restore.ts'))
      ? 'import * as restore from ' + JSON.stringify(join(root, 'kernel/src/recovery-restore.ts'))
      : 'const restore = {}',
    'configureApp({appId:"bento-slides",appName:"bento/slides",manifestUrl:"https://example.invalid/m.json"})',
    'globalThis.rig = { autosave, ...stores, ...restore }',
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
  const file = join(work, 'origin-cleanup.bento.html')
  const docId = 'origin-cleanup-fixture', other = 'unrelated-origin-fixture'
  const html = body => '<!doctype html><script id="bento-doc" type="application/bento+json">' +
    JSON.stringify(body) + '</' + 'script><script src="bundle.js"></script>'
  const plain = html({ format: 'bento/slides', docId, title: 'fixture' })
  writeFileSync(file, plain)
  const p = await open(file)
  const initial = await p.evaluate(async ({ docId, other }) => {
    const { autosave } = globalThis.rig
    const doc = { docId, title: 'host recovery', assets: { fixture: 'A'.repeat(3200001) } }
    const stored = await autosave.putRecovery(doc)
    // Seed genuine page-origin stores, not the extension's separate database.
    const names = ['bento-slides-autosave', 'bento-autosave']
    const db = name => new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('recovery')) db.createObjectStore('recovery', { keyPath: 'docId' })
        if (!db.objectStoreNames.contains('versions')) {
          const store = db.createObjectStore('versions', { keyPath: 'id', autoIncrement: true })
          store.createIndex('docId', 'docId')
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const seed = async name => {
      const d = await db(name)
      try {
        return await new Promise((resolve, reject) => {
          const tx = d.transaction(['recovery', 'versions'], 'readwrite')
          let key
          for (const id of [docId, other]) {
            const row = { docId: id, title: 'origin fixture', at: Date.now(), json: '{"title":"origin fixture"}' }
            tx.objectStore('recovery').put(row)
            const req = tx.objectStore('versions').add(row)
            if (id === docId) req.onsuccess = () => { key = req.result }
          }
          tx.oncomplete = () => resolve(key)
          tx.onabort = tx.onerror = () => reject(tx.error)
        })
      } finally { d.close() }
    }
    const counts = async () => {
      const result = []
      for (const name of names) {
        const d = await db(name)
        try {
          result.push(await new Promise((resolve, reject) => {
            const tx = d.transaction(['recovery', 'versions'], 'readonly')
            const recovery = tx.objectStore('recovery'), versions = tx.objectStore('versions').index('docId')
            const reqs = [recovery.count(docId), versions.count(docId), recovery.count(other), versions.count(other)]
            tx.oncomplete = () => resolve(reqs.map(r => r.result))
            tx.onabort = tx.onerror = () => reject(tx.error)
          }))
        } finally { d.close() }
      }
      return result
    }
    const key = await seed(names[0])
    await seed(names[1])
    // Keep fixture helpers entirely in the synthetic test page.
    globalThis.fixture = { doc, key, counts }
    const summaries = await autosave.listVersionSummaries(docId)
    const version = await autosave.readVersion(docId, key)
    const transfer = new Promise(resolve => {
      const listener = ev => {
        if (ev.source !== window || !ev.data?.fixtureTransfer) return
        window.removeEventListener('message', listener)
        resolve(ev.data.fixtureTransfer)
      }
      window.addEventListener('message', listener)
      setTimeout(() => { window.removeEventListener('message', listener); resolve(null) }, 5000)
    })
    // Keep the earlier assembled-buffer regression independent of the
    // negotiated streaming path, which is exercised separately below.
    const recovery = await globalThis.rig.getJSON(globalThis.rig.docStore(), 'recovery')
    const observedTransfer = await transfer
    return { stored, authorized: summaries.some(v => v.id === key) && version?.docId === docId && recovery?.title === doc.title && JSON.parse(recovery.json).assets.fixture === doc.assets.fixture,
      counts: await counts(), observedTransfer }
  }, { docId, other })
  assert(initial.stored && initial.authorized, 'plain host status allows actual version and recovery reads: ' + JSON.stringify(initial))
  assert.deepEqual(initial.counts, [[1,1,1,1],[1,1,1,1]], 'initial page-origin rows exist in both databases')
  const row = (ok, name) => {
    console.log((ok ? 'ok    ' : 'FAIL  ') + name)
    assert(ok, name)
  }
  row(initial.observedTransfer?.size > 10000 && initial.observedTransfer.detached === true,
    'actual Chromium isolated-world recovery response transfers and detaches its complete buffer')
  row(initial.observedTransfer?.native && initial.observedTransfer.calls > 1 &&
    initial.observedTransfer.decoded === initial.observedTransfer.size,
    'actual Chromium native decoder writes every chunk directly into the transferred response buffer')
  row(initial.observedTransfer?.pairs > 0 &&
    initial.observedTransfer.chunkMessages === Math.ceil(initial.observedTransfer.calls / 2),
    'actual Chromium recovery halves worker read messages with bounded pairs and exact restored content')
  const pinned = await p.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, negotiatedRecoveryPartReader } = globalThis.rig
    if (!negotiatedRecoveryPartReader) return null
    const ds = docStore(), reader = negotiatedRecoveryPartReader(ds)
    const status = await negotiatedRecoveryTransport(ds).status()
    if (!reader || !status.ok || !status.generation || !status.sizes?.length) return null
    const first = await reader.readPart(status.generation, 0, status.sizes[0])
    const wrong = await reader.readPart(status.generation, 0, status.sizes[0] + 1)
    return first.ok && first.bytes.length === status.sizes[0] && !wrong.ok
      ? { generation: status.generation, sizes: status.sizes } : null
  })
  row(pinned?.sizes.length > 1, 'actual Chromium separately negotiated pinned reader returns exact part and rejects wrong size')
  row(await p.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, negotiatedRecoveryPartReader, restoreRecoveryStream } = globalThis.rig
    if (!restoreRecoveryStream) return false
    const ds = docStore(), transport = negotiatedRecoveryTransport(ds), reader = negotiatedRecoveryPartReader(ds)
    const { doc } = globalThis.fixture
    let reads = 0, statuses = 0
    const result = await restoreRecoveryStream(doc.docId, () => { statuses++; return transport.status() }, {
      readPart: (...args) => { reads++; return reader.readPart(...args) },
    }, () => docStore() !== ds)
    return result.kind === 'snapshot' && result.snapshot.docId === doc.docId &&
      JSON.parse(result.snapshot.json).assets.fixture === doc.assets.fixture && reads > 1 && statuses === 2
  }), 'actual Chromium streaming orchestration restores exact asset with pinned reads and final status')
  row(await p.evaluate(async () => {
    const { autosave } = globalThis.rig, { doc } = globalThis.fixture
    const ops = []
    const listener = ev => {
      if (ev.source === window && ev.data?.__bento_tray__ && ev.data.dir === 'req') ops.push(ev.data.op)
    }
    window.addEventListener('message', listener)
    try {
      const held = await autosave.getRecovery(doc.docId)
      return held?.docId === doc.docId && JSON.parse(held.json).assets.fixture === doc.assets.fixture &&
        ops.filter(op => op === 'store.recovery.readPart').length > 1 &&
        ops.filter(op => op === 'store.recovery.status').length === 2 &&
        !ops.includes('store.get')
    } finally { window.removeEventListener('message', listener) }
  }), 'actual autosave selects negotiated streaming restore without assembling host value')
  // Unknown file evidence must not expose, capture or erase origin history.
  writeFileSync(file, '<!doctype html><title>Unknown external fixture</title>')
  const unknown = await p.evaluate(async () => {
    const { autosave } = globalThis.rig, { doc, key, counts } = globalThis.fixture
    let captures = 0
    await autosave.addVersion({ docId: doc.docId, title: 'denied version', get assets() { captures++; return {} } })
    const full = await autosave.listVersions(doc.docId)
    const summaries = await autosave.listVersionSummaries(doc.docId)
    const selected = await autosave.readVersion(doc.docId, key)
    const recovery = await autosave.getRecovery(doc.docId)
    return { captures, denied: !full.length && !summaries.length && selected === null && recovery === null, counts: await counts() }
  })
  row(await p.evaluate(async pin => {
    const { docStore, negotiatedRecoveryPartReader } = globalThis.rig
    const part = await negotiatedRecoveryPartReader(docStore()).readPart(pin.generation, 1, pin.sizes[1])
    return !part.ok && part.reason === 'recovery file state unknown'
  }, pinned), 'actual Chromium pinned reader refuses next part after unknown external file change')
  row(await p.evaluate(async () => {
    const { docStore, negotiatedRecoveryTransport, negotiatedRecoveryPartReader, restoreRecoveryStream } = globalThis.rig
    const ds = docStore()
    const result = await restoreRecoveryStream(globalThis.fixture.doc.docId,
      () => negotiatedRecoveryTransport(ds).status(), negotiatedRecoveryPartReader(ds), () => false)
    return result.kind === 'refused' && result.reason === 'recovery file state unknown'
  }), 'actual Chromium streaming orchestration refuses unknown external state without snapshot')
  row(unknown.denied && unknown.captures === 0 && JSON.stringify(unknown.counts) === JSON.stringify(initial.counts),
    'actual negotiated client refuses unknown-state version access without capture or origin deletion')
  writeFileSync(file, plain)
  assert(await p.evaluate(async () => (await globalThis.rig.autosave.listVersionSummaries(globalThis.fixture.doc.docId)).length === 1),
    'known plain observation restores access to retained history')
  // No recovery call first: the independent version operation must observe
  // the new encrypted state and perform the browser-origin purge itself.
  const salt = randomBytes(16), iv = randomBytes(12), it = 600_000
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync('fixture-only-password', salt, it, 32, 'sha256'), iv)
  const data = Buffer.concat([cipher.update(JSON.stringify({ format: 'bento/slides', docId, title: 'encrypted fixture' })), cipher.final(), cipher.getAuthTag()])
  const encrypted = html({ format: 'bento/enc', v: 1, it, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') })
  writeFileSync(file, encrypted)
  const sealed = await p.evaluate(async () => {
    const { autosave, docStore, negotiatedRecoveryTransport } = globalThis.rig, { doc, key, counts } = globalThis.fixture
    let captures = 0
    await autosave.addVersion({ docId: doc.docId, title: 'must not capture', get assets() { captures++; return {} } })
    const afterVersion = await counts()
    const status = await negotiatedRecoveryTransport(docStore()).status()
    const recovery = await docStore().get('recovery')
    return { captures, afterVersion, sealed: status.reason === 'sealed' && recovery === null,
      denied: !(await autosave.listVersions(doc.docId)).length &&
        !(await autosave.listVersionSummaries(doc.docId)).length && await autosave.readVersion(doc.docId, key) === null }
  })
  row(sealed.captures === 0 && sealed.sealed && sealed.denied &&
    JSON.stringify(sealed.afterVersion) === JSON.stringify([[0,0,1,1],[0,0,1,1]]),
    'actual independent version request observes seal and purges scoped current and legacy origin rows')
  row(await p.evaluate(async pin => {
    const { docStore, negotiatedRecoveryPartReader } = globalThis.rig
    const part = await negotiatedRecoveryPartReader(docStore()).readPart(pin.generation, 1, pin.sizes[1])
    return !part.ok && part.reason === 'sealed'
  }, pinned), 'actual Chromium sealed generation refuses further streaming reads')
  // The original document is still sealed if its disk content changes back.
  writeFileSync(file, plain)
  row(await p.evaluate(async () => {
    const { autosave, docStore, negotiatedRecoveryTransport } = globalThis.rig
    const status = await negotiatedRecoveryTransport(docStore()).status()
    return status.reason === 'sealed' && await autosave.getRecovery(globalThis.fixture.doc.docId) === null
  }), 'later plaintext observation does not reopen sealed recovery')
  await p.close()
} finally {
  try { await ctx?.close() } finally { rmSync(work, { recursive: true, force: true }) }
}
