#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Relay codec A/B benchmark in a disposable Chromium profile.
// Only the copied extension's dependency opt-in and advertisement change.
// Real page-world client, isolated relay, browser-stamped sender, service
// worker dispatch and extension-origin IndexedDB. Synthetic local files only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sampler } from './lib/job-memory.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// Separate child processes and profiles avoid a previous run's retained
// JS heap affecting the next run. Force only the old codec feature branch.
const mode = process.env.BENTO_CODEC_MODE
const ownership = process.env.BENTO_RECOVERY_COMPARE === 'ownership'
const directDecode = process.env.BENTO_RECOVERY_COMPARE === 'decode'
const readPairs = process.env.BENTO_RECOVERY_COMPARE === 'pairs'
const streamRestore = process.env.BENTO_RECOVERY_COMPARE === 'stream'
const boundedEncoding = process.env.BENTO_RECOVERY_COMPARE === 'bounded-ascii'
const writeEncoding = boundedEncoding || process.env.BENTO_RECOVERY_COMPARE === 'write-encoding'
const modes = boundedEncoding ? ['eager-write', 'bounded-ascii-write'] : writeEncoding ? ['eager-write', 'deferred-write'] : streamRestore ? ['assembled', 'streamed'] : readPairs ? ['single', 'paired'] : directDecode ? ['allocating', 'direct'] : ownership ? ['clone', 'transfer'] : ['fallback', 'native']
if (!mode) {
  for (const codec of modes) {
    const row = 'actual Chromium ' + codec + ' relay round trip preserves complete recovery'
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        stdio: 'inherit', env: { ...process.env, BENTO_CODEC_MODE: codec },
      })
      console.log('ok    ' + row)
    } catch (e) {
      console.log('FAIL  ' + row)
      throw e
    }
  }
  process.exit(0)
}
assert(modes.includes(mode))
const large = process.env.BENTO_RECOVERY_LARGE === '1'
const measure = sampler(100)
const phase = async fn => {
  const watch = measure.watch(process.pid), start = performance.now()
  try {
    const result = await fn()
    return { result, ms: performance.now() - start, peakMiB: Math.round(watch.stop()) }
  } catch (e) { watch.stop(); throw e }
}
const work = mkdtempSync(join(tmpdir(), 'bento-codec-extension-'))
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
  const relay = join(ext, 'src/relay.js')
  const prefix = mode === 'fallback'
    ? "Object.defineProperty(Uint8Array.prototype, 'toBase64', { value: undefined }); Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined });\n"
    : "if (typeof Uint8Array.prototype.toBase64 !== 'function' || typeof Uint8Array.fromBase64 !== 'function') throw Error('native relay codec unavailable'); globalThis.btoa = globalThis.atob = () => { throw Error('old codec called in native fixture') };\n"
  // Hold the previously qualified comparisons at their original allocating
  // decode path. Only the new direct variant enables setFromBase64.
  const decodePrefix = mode === 'direct' || readPairs || streamRestore || writeEncoding
    ? "if (typeof Uint8Array.prototype.setFromBase64 !== 'function') throw Error('direct relay decoder unavailable'); Uint8Array.fromBase64 = () => { throw Error('allocating decoder called in direct fixture') };\n"
    : "Object.defineProperty(Uint8Array.prototype, 'setFromBase64', { value: undefined });\n"
  // Count actual worker messages and decoded chunks in the isolated relay
  // without retaining response bodies or changing the request/response.
  const countsPrefix = [
    'let fixtureReadMessages = 0, fixtureReadChunks = 0, fixturePairMessages = 0',
    'const fixtureSend = chrome.runtime.sendMessage.bind(chrome.runtime)',
    'chrome.runtime.sendMessage = async function(message, ...args) {',
    '  const result = await fixtureSend(message, ...args)',
    '  if (message?.op === "store.chunk") { fixtureReadMessages++; if (message.payload?.count === 2) fixturePairMessages++; if (result?.ok) fixtureReadChunks += Array.isArray(result.chunks) ? result.chunks.length : 1 }',
    '  return result',
    '}',
    'const fixturePost = window.postMessage.bind(window)',
    'window.postMessage = function(message, ...args) {',
    '  if (message?.result?.bytes instanceof Uint8Array) fixturePost({ fixtureReadCounts: { messages: fixtureReadMessages, chunks: fixtureReadChunks, pairs: fixturePairMessages } }, "*")',
    '  return fixturePost(message, ...args)',
    '}',
  ].join('\n') + '\n'
  writeFileSync(relay, prefix + decodePrefix + (readPairs ? countsPrefix : '') + readFileSync(relay, 'utf8'))
  // Both ownership variants use the same native codec and current worker.
  // Revert only the response transfer list in the disposable clone variant.
  if (mode === 'clone') {
    patch(relay, "window.postMessage(response, '*', [result.bytes.buffer])",
      "window.postMessage(response, '*')")
  }
  patch(join(ext, 'src/background.js'), '      db: docstore.idbAdapter(),',
    '      db: docstore.idbAdapter(),\n      experimentalRecovery: true,\n      experimentalFileObservation: true,' + (mode === 'paired' ? '\n      experimentalReadBatch: true,' : '') +
    (streamRestore || writeEncoding ? '\n      experimentalHostWriteCoordination: true,' : '') +
    (mode === 'streamed' ? '\n      experimentalStreamRead: true,' : ''))
  patch(join(ext, 'src/page-bridge.js'), "'saveas', 'store']", (mode === 'streamed' ? "'saveas', 'store', 'recovery-delta-v1', 'recovery-stream-read-v1']" : "'saveas', 'store', 'recovery-delta-v1']"))
  const entry = join(work, 'entry.ts'), bundle = join(work, 'bundle.js')
  writeFileSync(entry, [
    'import { docStore, negotiatedRecoveryTransport } from ' + JSON.stringify(join(root, 'kernel/src/docstore.ts')),
    'import { planRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-chunks.ts')),
    'import { transferRecoveryChunks } from ' + JSON.stringify(join(root, 'kernel/src/recovery-transfer.ts')),
    ...(streamRestore ? [
      'import { configureApp } from ' + JSON.stringify(join(root, 'kernel/src/app.ts')),
      'import { getRecovery } from ' + JSON.stringify(join(root, 'kernel/src/autosave.ts')),
      'configureApp({appId:"bento-slides",appName:"bento/slides",manifestUrl:"https://example.invalid/m.json"})',
    ] : []),
    'globalThis.rig = { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks' + (streamRestore ? ', getRecovery' : '') + ' }',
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
  const file = join(work, 'codec.bento.html')
  writeFileSync(file, '<!doctype html><script id="bento-doc">{"format":"bento/slides","docId":"codec-fixture"}</' +
    'script><script src="bundle.js"></script>')
  let p = await open(file)
  const initial = await phase(() => p.evaluate(async ({ large, writeEncoding, mode }) => {
    const { docStore, negotiatedRecoveryTransport, planRecoveryChunks, transferRecoveryChunks } = globalThis.rig
    const real = negotiatedRecoveryTransport(docStore())
    const doc = { docId: 'codec-fixture', title: 'initial',
      assets: Object.fromEntries(Array.from({ length: large ? 135 : 4 }, (_, i) => [
        'media-' + i, 'A'.repeat(999988) + String(i).padStart(12, '0'),
      ])),
      slides: Array.from({ length: large ? 1487 : 20 }, (_, i) => ({
        id: 's' + i, notes: 'N'.repeat(large ? 4000 : 100),
      })),
    }
    const write = async base => {
      const status = await real.status()
      if (!status.ok) throw Error('status refused: ' + status.reason)
      const planStart = performance.now()
      const plan = planRecoveryChunks(doc, Date.now(), status.generation, base, mode === 'deferred-write' ? 'deferred' : mode === 'bounded-ascii-write' ? 'bounded-ascii' : 'eager')
      const planMs = performance.now() - planStart
      if (!plan) throw Error('planner refused fixture')
      // Report logical retained bytes, not guessed heap usage. Neither
      // counting pass materializes text or copies any byte arrays.
      const retainedEncoded = writeEncoding ? [...plan.fresh.values()].reduce((n, bytes) => n + bytes.byteLength, 0) : 0
      const capturedChars = writeEncoding && plan.deferred ? [...plan.deferred.values()].reduce((n, text) => n + text.length, 0) : 0
      let sent = 0, stages = 0, maxStageBytes = 0, exactStages = true
      const transport = { ...real, stage: (tx, i, bytes) => {
        sent += bytes.length
        stages++
        maxStageBytes = Math.max(maxStageBytes, bytes.byteLength)
        exactStages &&= bytes.byteLength === plan.sizes[i]
        return real.stage(tx, i, bytes)
      } }
      const transferStart = performance.now()
      const result = await transferRecoveryChunks(transport, plan, () => false)
      const transferMs = performance.now() - transferStart
      if (result.kind !== 'stored') throw Error('transfer refused: ' + result.kind)
      if (writeEncoding) {
        if (!exactStages || stages !== (plan.deferred ?? plan.fresh).size) throw Error('stage manifest mismatch')
        if (mode === 'deferred-write' ? (!plan.deferred || retainedEncoded !== 0) :
          (plan.deferred || retainedEncoded !== sent)) throw Error('incorrect write encoding path')
      }
      return { base: result.base, sent, size: plan.sizes.reduce((a, b) => a + b, 0),
        ...(writeEncoding ? { writeMetrics: { planMs, transferMs, retainedEncoded, capturedChars, stages, maxStageBytes } } : {}) }
    }
    const first = await write()
    globalThis.codecFixture = { doc, write, base: first.base }
    return { sent: first.sent, size: first.size, ...(writeEncoding ? { writeMetrics: first.writeMetrics } : {}) }
  }, { large, writeEncoding, mode }))
  assert(initial.result.sent >= (large ? 140000000 : 4000000))
  assert.equal(initial.result.sent, initial.result.size)
  const incremental = await phase(() => p.evaluate(async () => {
    const { doc, write, base } = globalThis.codecFixture
    doc.title = 'edited'; doc.slides[0].notes = 'new'
    const result = await write(base)
    return { sent: result.sent, size: result.size, ...(result.writeMetrics ? { writeMetrics: result.writeMetrics } : {}) }
  }))
  assert(incremental.result.sent < initial.result.sent * 0.2)
  if (writeEncoding) for (const phaseResult of [initial.result, incremental.result]) {
    const m = phaseResult.writeMetrics
    assert(m && m.stages > 0 && m.maxStageBytes <= 3 * 1024 * 1024)
    assert.equal(m.retainedEncoded, mode === 'deferred-write' ? 0 : phaseResult.sent)
    assert(mode !== 'deferred-write' || m.capturedChars > 0)
  }
  await p.close()
  p = await open(file)
  const restored = await phase(() => p.evaluate(async ({ large, readPairs, streamRestore }) => {
    let counts
    if (readPairs) counts = new Promise(resolve => {
      const listener = ev => {
        if (ev.source !== window || !ev.data?.fixtureReadCounts) return
        window.removeEventListener('message', listener)
        resolve(ev.data.fixtureReadCounts)
      }
      window.addEventListener('message', listener)
      setTimeout(() => { window.removeEventListener('message', listener); resolve(null) }, 20000)
    })
    const start = performance.now()
    let snapshot, byteCount, timings, streamCounts
    if (streamRestore) {
      // Observe the real page protocol, counting only metadata and byte
      // lengths. Do not retain the response buffers or instrument parsing.
      const outstanding = new Map()
      streamCounts = { status: 0, parts: 0, assembled: 0, responses: 0, bytes: 0, maxResponseBytes: 0 }
      const listener = ev => {
        const d = ev.data
        if (ev.source !== window || !d?.__bento_tray__) return
        if (d.dir === 'req') {
          if (d.op === 'store.recovery.status') streamCounts.status++
          else if (d.op === 'store.recovery.readPart' || d.op === 'store.get') {
            if (d.op === 'store.get') streamCounts.assembled++
            else streamCounts.parts++
            outstanding.set(d.id, d.op)
          }
        } else if (d.dir === 'res' && outstanding.delete(d.id)) {
          const bytes = d.result?.bytes
          if (d.result?.ok && bytes instanceof Uint8Array) {
            streamCounts.responses++
            streamCounts.bytes += bytes.byteLength
            streamCounts.maxResponseBytes = Math.max(streamCounts.maxResponseBytes, bytes.byteLength)
          }
        }
      }
      window.addEventListener('message', listener)
      try { snapshot = await globalThis.rig.getRecovery('codec-fixture') }
      finally { window.removeEventListener('message', listener) }
      if (!snapshot || outstanding.size) throw Error('autosave restore refused or incomplete responses')
      byteCount = streamCounts.bytes
      timings = { autosaveMs: performance.now() - start }
    } else {
      const bytes = await globalThis.rig.docStore().get('recovery')
      const got = performance.now()
      const text = new TextDecoder().decode(bytes)
      const decoded = performance.now()
      snapshot = JSON.parse(text)
      const outer = performance.now()
      byteCount = bytes.length
      timings = { getMs: got - start, decodeMs: decoded - got, outerParseMs: outer - decoded }
    }
    const parseStart = performance.now()
    const doc = JSON.parse(snapshot.json)
    timings.innerParseMs = performance.now() - parseStart
    const count = large ? 135 : 4
    return { bytes: byteCount, ...(readPairs ? { readCounts: await counts } : {}),
      ...(streamRestore ? { streamCounts } : {}), timings, exact: snapshot.docId === 'codec-fixture' && doc.docId === 'codec-fixture' && doc.title === 'edited' &&
      Object.keys(doc.assets).length === count &&
      Array.from({ length: count }, (_, i) => doc.assets['media-' + i] === 'A'.repeat(999988) + String(i).padStart(12, '0')).every(Boolean) &&
      doc.slides.length === (large ? 1487 : 20) &&
      doc.slides.every((s, i) => s.id === 's' + i && s.notes === (i === 0 ? 'new' : 'N'.repeat(large ? 4000 : 100))) }
  }, { large, readPairs, streamRestore }))
  assert(restored.result.exact)
  assert.equal(restored.result.bytes, incremental.result.size)
  if (readPairs) {
    const c = restored.result.readCounts
    assert(c && Number.isSafeInteger(c.chunks) && c.chunks > 2)
    assert.equal(c.chunks, mode === 'paired' ? c.messages + c.pairs : c.messages)
    assert.equal(c.messages, mode === 'paired' ? Math.ceil(c.chunks / 2) : c.chunks)
    assert.equal(c.pairs, mode === 'paired' ? Math.floor(c.chunks / 2) : 0)
  }
  if (streamRestore) {
    const c = restored.result.streamCounts
    assert(c && c.bytes === restored.result.bytes)
    if (mode === 'streamed') {
      assert(c.parts > 1 && c.assembled === 0 && c.responses === c.parts && c.status === 2)
      assert(c.maxResponseBytes <= 3 * 1024 * 1024)
    } else {
      assert(c.parts === 0 && c.assembled === 1 && c.responses === 1 && c.status === 1)
      assert.equal(c.maxResponseBytes, c.bytes)
    }
  }
  console.log('RELAY CODEC BENCH ' + JSON.stringify({ mode, large, initial, incremental, restored }))
  await p.close()
} finally {
  try { await ctx?.close() } finally { rmSync(work, { recursive: true, force: true }) }
}
