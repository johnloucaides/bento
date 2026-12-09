#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Real Chromium IndexedDB, production chunk planner/client and host adapter.
// Test-only direct transport: NOT the extension relay, sender authentication,
// packaged editor, quota qualification, or production capability activation.
// BENTO_RECOVERY_LARGE=1 exercises synthetic 141 MB logical document payload.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'recovery-idb-browser-'))
const entry = join(dir, 'entry.ts'), out = join(dir, 'bundle.js')
const large = process.env.BENTO_RECOVERY_LARGE === '1'
let bundle
try {
  writeFileSync(entry, [
    'import * as store from ' + JSON.stringify(join(root, 'home/webext/src/store.js')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    'globalThis.rig = { store, planRecoveryChunks, transferRecoveryChunks }',
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + out])
  bundle = readFileSync(out, 'utf8')
} finally { rmSync(dir, { recursive: true, force: true }) }

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage()
  await page.route('**/*', r => {
    const url = r.request().url()
    if (url === 'https://recovery-idb.test/deck') return r.fulfill({
      contentType: 'text/html', body: '<!doctype html><script src="/bundle.js"></script>',
    })
    if (url === 'https://recovery-idb.test/bundle.js') return r.fulfill({ contentType: 'application/javascript', body: bundle })
    return r.abort()
  })
  await page.goto('https://recovery-idb.test/deck')
  const report = await page.evaluate(async large => {
    const { store, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const path = '/fixture/deck.bento.html'
    const deps = { db: store.idbAdapter('recovery-browser-rig'), now: () => Date.now(), txid: () => crypto.randomUUID() }
    const expect = (c, m) => { if (!c) throw Error(m) }
    const doc = {
      docId: 'browser-recovery', title: 'Initial', slides: Array.from({ length: large ? 1487 : 20 },
        (_, i) => ({ id: 's' + i, notes: 'N'.repeat(large ? 4000 : 100) })),
      assets: Object.fromEntries(Array.from({ length: large ? 135 : 3 }, (_, i) => [
        'media-' + i, 'A'.repeat((large ? 1_000_000 : 400_000) - 12) + String(i).padStart(12, '0'),
      ])),
      collab: { key: 'FIXTURE-NOT-FOR-STORAGE' },
    }
    let sent = 0, stages = 0, maxChunk = 0
    const transport = {
      begin: (expected, parts) => store.beginRecovery(path, { expected, parts }, deps),
      stage: (tx, i, bytes) => {
        sent += bytes.length; stages++; maxChunk = Math.max(maxChunk, bytes.length)
        return store.stageRecovery(path, { tx, i, data: store.toB64(bytes) }, deps)
      },
      commit: tx => store.commitRecovery(path, { tx }, deps),
      abort: tx => store.abortRecovery(path, { tx }, deps),
    }
    const write = async base => {
      sent = 0; stages = 0; maxChunk = 0
      const status = await store.recoveryStatus(path, {}, deps)
      expect(status.ok, 'host status')
      const plan = planRecoveryChunks(doc, Date.now(), status.generation, base)
      expect(plan, 'capture plan')
      const size = plan.sizes.reduce((a, b) => a + b, 0)
      const start = performance.now()
      const result = await transferRecoveryChunks(transport, plan, () => false)
      return { result, size, sent, stages, maxChunk, ms: performance.now() - start }
    }
    const first = await write()
    expect(first.result.kind === 'stored' && first.sent === first.size, 'initial complete commit')
    expect(first.maxChunk <= store.CHUNK, 'bounded chunks')
    doc.title = 'Edited'
    doc.slides[0].notes = 'edited notes'
    const second = await write(first.result.base)
    expect(second.result.kind === 'stored' && second.sent < first.sent * .2, 'metadata edit transfers under 20 percent')
    expect(second.maxChunk <= store.CHUNK, 'bounded incremental chunks')
    // A real IndexedDB abort at a staging write must not publish new data.
    // Keep the injection at the adapter boundary; no production flags changed.
    const proto = IDBObjectStore.prototype
    const original = proto.put
    let injected = false
    doc.title = 'Interrupted'
    proto.put = function(value, ...args) {
      const req = original.call(this, value, ...args)
      if (this.name === 'kv' && typeof value === 'string' && !injected) {
        injected = true
        const t = this.transaction
        req.addEventListener('success', () => t.abort(), { once: true })
      }
      return req
    }
    let failed
    try { failed = await write(second.result.base) } finally { proto.put = original }
    expect(injected && failed.result.kind !== 'stored', 'aborted staging is not acknowledged')
    const status = await store.recoveryStatus(path, {}, deps)
    expect(status.ok && status.generation === second.result.base.generation, 'prior generation survives abort')
    const unrelated = await store.get('/fixture/other.bento.html', { name: 'recovery' }, deps)
    expect(unrelated.ok && !unrelated.found, 'other partition is empty')
    // Return only counters; never send the fixture or recovery bodies over CDP.
    const measure = ({ result, ...m }) => m
    return { initial: measure(first), incremental: measure(second), aborted: injected }
  }, large)
  assert(report.initial.sent >= (large ? 140_000_000 : 1_200_000))
  console.log('RECOVERY BROWSER ' + JSON.stringify(report))
  // A fresh page has no cached client generation: use the existing legacy
  // get/chunk reader protocol and inspect the full recovered JSON there.
  await page.reload()
  const read = await page.evaluate(async large => {
    const { store } = globalThis.rig
    const deps = { db: store.idbAdapter('recovery-browser-rig'), now: () => Date.now() }
    const path = '/fixture/deck.bento.html', name = 'recovery'
    const head = await store.get(path, { name }, deps)
    if (!head.ok || !head.found) throw Error('missing committed recovery after reload')
    const bytes = new Uint8Array(head.size)
    if (head.inline !== undefined) bytes.set(store.fromB64(head.inline))
    else {
      let offset = 0
      for (let i = 0; i < head.n; i++) {
        const part = await store.chunk(path, { name, tx: head.tx, i }, deps)
        if (!part.ok) throw Error('legacy read failed')
        const data = store.fromB64(part.data)
        bytes.set(data, offset); offset += data.length
      }
      if (offset !== bytes.length) throw Error('legacy length mismatch')
    }
    const snap = JSON.parse(new TextDecoder().decode(bytes))
    const doc = JSON.parse(snap.json)
    const count = large ? 135 : 3
    const exact = Object.keys(doc.assets).length === count &&
      Array.from({ length: count }, (_, i) => doc.assets['media-' + i] ===
        'A'.repeat((large ? 1_000_000 : 400_000) - 12) + String(i).padStart(12, '0')).every(Boolean)
    return { exact, title: doc.title, note: doc.slides[0].notes, slides: doc.slides.length,
      secretAbsent: !Object.hasOwn(doc, 'collab'), docId: snap.docId, bytes: bytes.length }
  }, large)
  assert(read.exact && read.secretAbsent && read.title === 'Edited' && read.note === 'edited notes')
  assert.equal(read.docId, 'browser-recovery')
  assert.equal(read.slides, large ? 1487 : 20)
  assert.equal(read.bytes, report.incremental.size)
  console.log('ok    browser IndexedDB initial and incremental commits, abort rollback, exact legacy read after reload')
  const deleted = await page.evaluate(async () => {
    const { store } = globalThis.rig
    const db = store.idbAdapter('recovery-browser-rig')
    const deps = { db, now: () => Date.now(), txid: () => crypto.randomUUID() }
    const path = '/fixture/deck.bento.html', name = 'recovery'
    const before = await store.recoveryStatus(path, {}, deps)
    const removed = await store.remove(path, { name }, deps)
    const after = await store.recoveryStatus(path, {}, deps)
    const head = await store.get(path, { name }, deps)
    const keys = await db.keys('', '\uffff')
    // The isolated database held only this recovery. Deleting via the
    // ordinary reader API leaves its generation fence, not any media chunks.
    return removed.ok && head.ok && !head.found && before.ok && after.ok &&
      after.generation !== before.generation && after.sizes === null &&
      keys.length === 1 && keys[0].startsWith('f' + String.fromCharCode(0))
  })
  assert(deleted, 'legacy delete removes committed and staged bytes, retaining only generation fence')
  console.log('ok    legacy delete purges the recovery partition')
  const sealed = await page.evaluate(async () => {
    const { store } = globalThis.rig
    const db = store.idbAdapter('observed-seal-rig')
    const deps = { db, experimentalRecovery: true, now: () => Date.now(),
      txid: () => crypto.randomUUID(),
      sha256: async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        b => b.toString(16).padStart(2, '0')).join(''),
    }
    const path = '/fixture/observed.bento.html', name = 'recovery'
    const data = store.toB64(new TextEncoder().encode('fixture recovery'))
    if (!(await store.set(path, { name, data }, deps)).ok) return false
    const status = await store.recoveryStatus(path, {}, deps)
    const pending = await store.beginRecovery(path, { expected: status.generation, parts: [{ size: 3 }] }, deps)
    if (!pending.ok || !(await store.stageRecovery(path, { tx: pending.tx, i: 0, data: 'QUJD' }, deps)).ok) return false
    const html = body => '<script id="bento-doc" type="application/bento+json">' + JSON.stringify(body) + '</' + 'script>'
    await store.recordSaved(path, html({ format: 'bento/enc', v: 1, salt: 'fixture', iv: 'fixture', data: 'fixture' }), deps)
    await store.recordSaved(path, html({ format: 'bento/slides', title: 'later plain' }), deps)
    const keys = await db.keys('', '\uffff')
    return (await store.recoveryStatus(path, {}, deps)).reason === 'sealed' &&
      (await store.get(path, { name }, deps)).found === false &&
      (await store.commitRecovery(path, { tx: pending.tx }, deps)).reason === 'sealed' &&
      (await store.set(path, { name, data }, deps)).reason === 'sealed' &&
      keys.length === 3 && keys.every(k => ['s', 'f', 'h'].includes(k.split(String.fromCharCode(0))[0]))
  })
  assert(sealed, 'host-observed encrypted save purges committed and staged payload in real IndexedDB')
  console.log('ok    observed encrypted save latches seal in real IndexedDB')


} finally {
  await browser.close()
}
