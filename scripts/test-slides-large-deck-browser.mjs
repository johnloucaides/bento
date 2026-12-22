// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Representative large-deck benchmark. Real packaged editor and OPFS writes.
// Run after building slides: node scripts/test-slides-large-deck-browser.mjs
// BENTO_BENCH_EDITS=1000 enables the extended endurance run.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, appendFileSync, createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { deflateSync } from 'node:zlib'
import { performance } from 'node:perf_hooks'
import { sampler, treeMb } from './lib/job-memory.mjs'
import { phaseMemory } from './lib/phase-memory.mjs'

const N = 1487, ASSETS = 135, batch = 10
const edits = Number(process.env.BENTO_BENCH_EDITS ?? 100)
assert(Number.isSafeInteger(edits) && edits >= 10 && edits <= 1000 && edits % batch === 0)
const dir = mkdtempSync(join(tmpdir(), 'bento-large-deck-'))
const file = join(dir, 'benchmark.bento.html')
// Comparative mode accepts an externally built pinned shell. The original
// qualification retains all fork-specific performance assertions.
const compare = process.env.BENTO_BENCH_COMPARE === '1'
const profile = process.env.BENTO_BENCH_PHASE_MEMORY === '1'
const saveDetail = profile && process.env.BENTO_BENCH_SAVE_DETAIL === '1'
const scheduleMode = process.env.BENTO_BENCH_SAVE_SCHEDULE ?? ''
assert(!scheduleMode || (saveDetail && !compare && ['immediate', 'drained'].includes(scheduleMode)))
const saveMarkers = ['save-picker', 'save-open', 'save-write', 'save-close', 'save-complete']
const observedSaveMarkers = []
const shell = readFileSync(compare && process.env.BENTO_BENCH_SHELL
  ? process.env.BENTO_BENCH_SHELL
  : new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url), 'utf8')
// Match actual script opening markup regardless of attribute order, quote
// style, or whitespace. Do not accidentally match a string in a loader.
const openings = [...shell.matchAll(/<script\b(?=[^>]*\bid\s*=\s*["']bento-doc["'])(?=[^>]*\btype\s*=\s*["']application\/bento\+json["'])[^>]*>/gi)]
assert.equal(openings.length, 1, 'packaged shell must contain exactly one document block; candidate ids: ' +
  [...shell.matchAll(/<script\b[^>]{0,250}>/gi)].map(m => m[0].slice(0, 160)).slice(0, 12).join(' | '))
const start = openings[0].index + openings[0][0].length
const closing = /<\/script\s*>/gi
closing.lastIndex = start
const close = closing.exec(shell)
assert(close && close.index >= start, 'document block closing tag missing: opening=' +
  JSON.stringify(openings[0][0]) + ', offset=' + start + ', shellLength=' + shell.length +
  ', following=' + JSON.stringify(shell.slice(start, start + 120)))
const end = close.index

// Valid, independently decodable, deterministic 500x500 RGB PNGs with
// high-entropy pixels: about 1 MB each after base64. Not invalid dummy URIs,
// huge decoded dimensions, or 135 aliases of the same immutable string.
const crcTable = Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = (i & 1) ? 0xedb88320 ^ (i >>> 1) : i >>> 1
  return i >>> 0
})
function pngChunk(name, bytes) {
  const type = Buffer.from(name), size = Buffer.alloc(4), crc = Buffer.alloc(4)
  size.writeUInt32BE(bytes.length)
  let c = 0xffffffff
  for (const b of type) c = crcTable[(c ^ b) & 255] ^ (c >>> 8)
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8)
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0)
  return Buffer.concat([size, type, bytes, crc])
}
function image(i) {
  const w = 500, h = 500, stride = w * 3 + 1
  const pixels = Buffer.alloc(stride * h)
  let r = (i + 1) * 0x9e3779b1 | 0
  for (let y = 0; y < h; y++) {
    for (let x = 1; x < stride; x++) {
      r ^= r << 13; r ^= r >>> 17; r ^= r << 5
      pixels[y * stride + x] = r & 255
    }
  }
  const hdr = Buffer.alloc(13)
  hdr.writeUInt32BE(w, 0); hdr.writeUInt32BE(h, 4); hdr[8] = 8; hdr[9] = 2
  const bytes = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    pngChunk('IHDR', hdr), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))])
  return 'data:image/png;base64,' + bytes.toString('base64')
}
const fixture = {
  format: 'bento/slides', version: 1, docId: 'large-deck-benchmark', title: 'Large deck benchmark',
  size: { width: 1280, height: 720 },
  theme: { background: '#ffffff', color: '#1e2a3a', accent: '#f7a600', fontFamily: 'system-ui' },
  slides: Array.from({ length: N }, (_, i) => ({
    id: 's-' + i, background: '#ffffff', transition: 'none', notes: 'N'.repeat(3800),
    elements: [
      { id: 'text-' + i, type: 'text', x: 100, y: 100, w: 800, h: 120, html: '<p>Slide ' + i + '</p>' },
      { id: 'pic-' + i, type: 'image', x: 100, y: 300, w: 160, h: 160, src: 'asset:pic-' + (i % ASSETS) },
    ],
  })),
}
const header = JSON.stringify(fixture).replace(/</g, '\\u003c').slice(0, -1) + ',"assets":{'
writeFileSync(file, shell.slice(0, start) + '\n' + header)
let mediaChars = 0
for (let i = 0; i < ASSETS; i++) {
  const uri = image(i)
  mediaChars += uri.length
  appendFileSync(file, (i ? ',' : '') + JSON.stringify('pic-' + i) + ':' + JSON.stringify(uri))
}
appendFileSync(file, '}}\n' + shell.slice(end))
const bodyBytes = statSync(file).size - Buffer.byteLength(shell.slice(0, start) + shell.slice(end)) - 2
assert(bodyBytes > 140_000_000 && bodyBytes < 144_000_000, 'representative 141 MB body')
assert(mediaChars > 135_000_000 && mediaChars < 137_000_000, 'representative 135 MB embedded media')

const server = createServer((req, res) => {
  if (req.url !== '/benchmark.bento.html') { res.writeHead(404).end(); return }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': statSync(file).size })
  createReadStream(file).pipe(res)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
let context
const report = { bodyBytes, mediaChars, slides: N, assets: ASSETS, edits, samples: [], editMs: [], recovery: [], native: null }
const rss = compare && !profile ? sampler(100).watch(process.pid) : null
const phases = profile ? phaseMemory({ read: () => treeMb([process.pid]).get(process.pid) }) : null
const mark = name => phases?.mark(name)
let benchmarkPhase = 'boot'
try {
  mark('boot')
  // An ordinary on-disk profile. Playwright's default context is a private
  // window, where Chromium keeps storage in memory and refuses any one value past
  // 127 MiB: recovery of a document this size can only fail there.
  context = await chromium.launchPersistentContext(join(dir, 'profile'), { executablePath: process.env.CHROME_PATH, headless: true, viewport: { width: 1440, height: 800 } })
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', ws => ws.close())
  await context.addInitScript(saveDetail => {
    localStorage.setItem('bento-slideshow-started', '1')
    window.benchRecovery = []
    window.benchAborts = [] // recovery or version writes the browser refused
    const saveMark = phase => { if (saveDetail) console.log('BENCH save-phase ' + phase) }
    window.benchIdbWindows = []
    const proto = IDBObjectStore.prototype
    for (const method of ['put', 'add']) {
      const original = proto[method]
      proto[method] = function(value, ...args) {
        const tracked = saveDetail && (this.name === 'recovery' || this.name === 'versions') && typeof value?.json === 'string'
        const started = tracked ? performance.now() : 0
        const request = original.call(this, value, ...args)
        if (tracked) {
          const row = { store: this.name, at: value.at, chars: value.json.length, start: started, end: null, outcome: 'pending' }
          window.benchIdbWindows.push(row)
          this.transaction.addEventListener('complete', () => { row.end = performance.now(); row.outcome = 'complete' }, { once: true })
          this.transaction.addEventListener('abort', () => { row.end = performance.now(); row.outcome = 'abort' }, { once: true })
        }
        if ((this.name === 'recovery' || this.name === 'versions') && typeof value?.json === 'string') {
          const row = { store: this.name, chars: value.json.length, at: value.at, start: performance.now() }
          this.transaction.addEventListener('complete', () => {
            window.benchRecovery.push({ ...row, ackMs: performance.now() - row.start })
          }, { once: true })
          this.transaction.addEventListener('abort', () => {
            window.benchAborts.push(`${row.store}, ${row.chars} characters: ${this.transaction.error?.message || this.transaction.error?.name}`)
          }, { once: true })
        }
        return request
      }
    }
    window.benchWrites = []
    window.showSaveFilePicker = async () => {
      saveMark('save-picker')
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle('saved.bento.html', { create: true })
      window.benchHandle = handle
      const open = handle.createWritable.bind(handle)
      handle.createWritable = async (...args) => {
        saveMark('save-open')
        const stream = await open(...args)
        saveMark('save-write')
        const info = { writes: 0, maxBytes: 0, bytes: 0, active: 0, maxActive: 0, start: performance.now() }
        return {
          async write(blob) {
            const size = typeof blob === 'string' ? new TextEncoder().encode(blob).byteLength :
              blob instanceof Blob ? blob.size : ArrayBuffer.isView(blob) || blob instanceof ArrayBuffer ? blob.byteLength : NaN
            if (!Number.isFinite(size)) throw Error('unsupported benchmark write type')
            info.writes++; info.bytes += size; info.maxBytes = Math.max(info.maxBytes, size)
            info.active++; info.maxActive = Math.max(info.maxActive, info.active)
            try { await stream.write(blob) } finally { info.active-- }
          },
          async close() {
            saveMark('save-close')
            await stream.close()
            if (saveDetail && window.benchFirstCloseAt === undefined) window.benchFirstCloseAt = performance.now()
            saveMark('save-complete')
            window.benchWrites.push({ ...info, elapsedMs: performance.now() - info.start })
          },
          async abort() { await stream.abort() },
        }
      }
      return handle
    }
  }, saveDetail)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  if (compare) page.on('console', message => {
    if (['BENCH phase verify-read', 'BENCH phase verify-parse', 'BENCH phase verify-assets', 'BENCH phase verify-complete'].includes(message.text())) console.log(message.text())
  })
  if (saveDetail) page.on('console', message => {
    const prefix = 'BENCH save-phase '
    const text = message.text()
    if (benchmarkPhase !== 'save' || !text.startsWith(prefix)) return
    const name = text.slice(prefix.length)
    if (!saveMarkers.includes(name)) return
    observedSaveMarkers.push(name)
    mark(name)
  })
  page.on('crash', () => errors.push('renderer crashed'))
  const cdp = await context.newCDPSession(page)
  const sample = async (label) => {
    const beforeGc = await cdp.send('Runtime.getHeapUsage')
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdp.send('Runtime.getHeapUsage')
    const dom = await cdp.send('Memory.getDOMCounters')
    const ui = await page.evaluate(() => ({
      rows: document.querySelectorAll('.ed-sidebar .ed-thumb').length,
      previews: document.querySelectorAll('.ed-sidebar .bento-thumb-surface > .bento-slide').length,
      x: window.bento.doc.slides[0].elements[0].x,
    }))
    assert.equal(ui.rows, N, 'all slide rows retained')
    assert(ui.previews > 0, 'visible preview is mounted')
    if (!compare) assert(ui.previews <= 24, 'bounded mounted previews')
    report.samples.push({ label, beforeGcUsedSize: beforeGc.usedSize, ...heap, ...dom, ...ui })
    console.log('BENCH sample ' + JSON.stringify(report.samples.at(-1)))
  }
  const boot = performance.now()
  await page.goto(origin + '/benchmark.bento.html', { timeout: 90000 })
  await page.waitForFunction(n => window.bento?.doc?.slides.length === n &&
    document.querySelectorAll('.ed-sidebar .ed-thumb').length === n &&
    !!document.querySelector('.ed-thumb[data-index="0"] .bento-slide'), N, { timeout: 90000 })
  report.bootMs = performance.now() - boot
  const loaded = await page.evaluate(() => ({
    assets: Object.keys(window.bento.doc.assets ?? {}).length,
    chars: Object.values(window.bento.doc.assets ?? {}).reduce((n, v) => n + v.length, 0),
  }))
  assert.equal(loaded.assets, ASSETS)
  assert.equal(loaded.chars, mediaChars, 'all embedded bytes survive actual boot')
  const imageDecoded = await page.locator('.ed-thumb[data-index="0"] img').first().evaluate(async img => {
    await img.decode(); return [img.naturalWidth, img.naturalHeight]
  })
  assert.deepEqual(imageDecoded, [500, 500])
  await page.locator('.ed-stage-scale [data-el-id="text-0"]').click()
  await page.waitForFunction(() => window.bento.selection.includes('text-0'))
  const initialX = await page.evaluate(() => window.bento.doc.slides[0].elements[0].x)
  await sample('boot')
  benchmarkPhase = 'edit'
  mark('edit')
  for (let i = 1; i <= edits; i++) {
    const before = performance.now()
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(x => window.bento.doc.slides[0].elements[0].x === x, initialX + i, { timeout: 15000 })
    report.editMs.push(performance.now() - before)
    if (i % batch === 0) {
      mark('recovery-wait')
      const at = await page.evaluate(() => Date.now())
      await page.waitForFunction(at => window.benchAborts.length || window.benchRecovery.some(row => row.store === 'recovery' && row.at >= at - 100),
        at, { timeout: 45000 })
      assert.deepEqual(await page.evaluate(() => window.benchAborts), [], 'the browser keeps every recovery and version write')
      mark('heap-sample')
      await sample('edit-' + i)
      assert.equal(errors.length, 0, errors.join('; '))
      if (i < edits) mark('edit')
    }
  }
  benchmarkPhase = 'undo-redo'
  mark('undo-redo')
  const undoStart = performance.now()
  await page.evaluate(() => window.bento.undo())
  await page.waitForFunction(x => window.bento.doc.slides[0].elements[0].x === x, initialX + edits - 1)
  report.undoMs = performance.now() - undoStart
  const redoAt = scheduleMode ? await page.evaluate(() => Date.now()) : null
  const redoStart = performance.now()
  await page.evaluate(() => window.bento.redo())
  await page.waitForFunction(x => window.bento.doc.slides[0].elements[0].x === x, initialX + edits)
  report.redoMs = performance.now() - redoStart
  const scheduleStart = performance.now()
  if (scheduleMode === 'drained') {
    mark('pre-save-recovery-drain')
    // Wait for the real debounced checkpoint triggered by redo. Do not
    // suppress timers, storage writes, or version history in either arm.
    await page.waitForFunction(at => window.benchIdbWindows.some(r =>
      r.store === 'recovery' && r.at >= at && r.outcome === 'complete'), redoAt, { timeout: 45000 })
  }
  const preSaveWaitMs = performance.now() - scheduleStart
  benchmarkPhase = 'save'
  mark(saveDetail ? 'save-before-picker' : 'save')
  const browserSaveStart = saveDetail ? await page.evaluate(() => performance.now()) : null
  const saveStart = performance.now()
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.benchWrites.length > 0, undefined, { timeout: 90000 })
  await page.waitForFunction(() => !document.querySelector('.ed-dirty.on'), undefined, { timeout: 45000 })
  report.saveRoundTripMs = performance.now() - saveStart
  if (saveDetail) {
    assert.deepEqual(observedSaveMarkers, saveMarkers, 'native save phase order')
    // Freeze both endpoints before the optional post-save checkpoint wait.
    // Native close and UI acknowledgement are different boundaries.
    const browserSaveEnd = await page.evaluate(() => ({ close: window.benchFirstCloseAt, ack: performance.now() }))
    assert(browserSaveEnd.close >= browserSaveStart && browserSaveEnd.ack >= browserSaveEnd.close)
    benchmarkPhase = 'save-post-ack'
    if (scheduleMode) {
      mark('post-save-checkpoint')
      // The manual save schedules a paired recovery+version checkpoint
      // after file close. Require both acknowledged with matching capture
      // timestamp, rather than ending the sample before deferred work.
      await page.waitForFunction(() => {
        const close = window.benchFirstCloseAt
        const rows = window.benchIdbWindows.filter(r => r.start >= close && r.outcome === 'complete' && r.chars > 140_000_000)
        return rows.some(v => v.store === 'versions' && rows.some(r => r.store === 'recovery' && r.at === v.at))
      }, undefined, { timeout: 45000 })
      report.schedule = { mode: scheduleMode, preSaveWaitMs, redoToCheckpointMs: performance.now() - scheduleStart,
        manualPairAcknowledged: true, saveRoundTripMs: report.saveRoundTripMs }
    }
    mark('save-diagnostics')
    const overlaps = await page.evaluate(({ start, close, ack }) => {
      const count = end => {
        const rows = window.benchIdbWindows.filter(r => r.start < end && (r.end === null || r.end > start))
        return { recovery: rows.filter(r => r.store === 'recovery').length,
          versions: rows.filter(r => r.store === 'versions').length,
          pending: rows.filter(r => r.end === null || r.end > end).length,
          aborted: rows.filter(r => r.outcome === 'abort' && r.end <= end).length }
      }
      return { native: count(close), acknowledgement: count(ack) }
    }, { start: browserSaveStart, ...browserSaveEnd })
    report.saveRecoveryOverlap = overlaps.native
    report.saveAcknowledgementOverlap = overlaps.acknowledgement
  }
  report.native = await page.evaluate(() => window.benchWrites[0])
  if (!compare) assert(report.native.writes > 1 && report.native.maxBytes <= 1024 * 1024 && report.native.maxActive === 1,
    'native save uses bounded sequential writes')
  assert(report.native.bytes > 140_000_000, 'full media payload reached native file')
  await sample('saved')
  report.recovery = await page.evaluate(() => window.benchRecovery)
  assert(report.recovery.some(row => row.store === 'recovery' && row.chars > 140_000_000), 'full standalone recovery checkpoint acknowledged')
  const phasePeaks = phases?.stop()
  if (profile) {
    const savePhases = saveDetail ? ['save-before-picker', ...saveMarkers, ...(scheduleMode ? ['post-save-checkpoint'] : []), 'save-diagnostics'] : ['save']
    assert.deepEqual(phasePeaks.map(r => r.phase), ['boot', 'edit', 'recovery-wait', 'heap-sample', 'undo-redo', ...(scheduleMode === 'drained' ? ['pre-save-recovery-drain'] : []), ...savePhases])
    assert(phasePeaks.every(r => r.samples > 0 && r.peakMiB > 0 && r.durationMs >= 0))
    report.phasePeaks = phasePeaks
  }
  const workloadPeakMiB = profile ? Math.max(...phasePeaks.map(r => r.peakMiB)) : rss?.stop()
  benchmarkPhase = 'verify'
  if (compare) console.log('BENCH phase verify-start')
  // Verification allocates a complete saved body deliberately, AFTER the heap samples.
  const saved = await page.evaluate(async compare => {
    const f = await window.benchHandle.getFile()
    if (compare) console.log('BENCH phase verify-read')
    const html = await f.text()
    if (compare) console.log('BENCH phase verify-parse')
    const open = /<script\b[^>]*\bid\s*=\s*["']bento-doc["'][^>]*>/i.exec(html)
    if (!open) throw Error('saved document block missing')
    const i = open.index + open[0].length
    const doc = JSON.parse(html.slice(i, html.indexOf('</' + 'script>', i)))
    if (compare) console.log('BENCH phase verify-assets')
    // Read the live map once, then compare every asset against it. This
    // keeps verification independent of repeated public API getter calls.
    const liveAssets = window.bento.doc.assets
    const result = { size: f.size, slides: doc.slides.length, x: doc.slides[0].elements[0].x,
      assets: Object.keys(doc.assets).length, chars: Object.values(doc.assets).reduce((n, v) => n + v.length, 0),
      sameAssets: Object.entries(doc.assets).every(([k,v]) => liveAssets[k] === v) }
    if (compare) console.log('BENCH phase verify-complete')
    return result
  }, compare)
  assert.equal(saved.size, report.native.bytes)
  assert.equal(saved.slides, N); assert.equal(saved.x, initialX + edits)
  assert.equal(saved.assets, ASSETS); assert.equal(saved.chars, mediaChars); assert(saved.sameAssets)
  assert.deepEqual(errors, [])
  const sorted = report.editMs.slice().sort((a,b) => a-b)
  report.p95EditRoundTripMs = sorted[Math.ceil(sorted.length * 0.95) - 1]
  report.retainedJsHeapGrowthBytes = report.samples.at(-1).usedSize - report.samples[0].usedSize
  report.saved = saved
  // Compact machine-readable record for the check's successful-run log.
  // Report samples, not a claim of continuously monitored renderer peak.
  const metrics = {
    bodyBytes, mediaChars, slides: N, edits, bootMs: report.bootMs,
    p95EditRoundTripMs: report.p95EditRoundTripMs, undoMs: report.undoMs,
    initialHeapBytes: report.samples[0].usedSize,
    finalHeapBytes: report.samples.at(-1).usedSize,
    maxSampledHeapBytes: Math.max(...report.samples.map(s => s.beforeGcUsedSize)),
    retainedJsHeapGrowthBytes: report.retainedJsHeapGrowthBytes,
    retainedHeapSamples: report.samples.map(s => ({ label: s.label, bytes: s.usedSize })),
    maxMountedPreviews: Math.max(...report.samples.map(s => s.previews)),
    recoveryCount: report.recovery.filter(r => r.store === 'recovery').length,
    recoveryBytes: report.recovery.filter(r => r.store === 'recovery').reduce((n,r) => n + r.chars, 0),
    versionCount: report.recovery.filter(r => r.store === 'versions').length,
    maxRecoveryAckMs: Math.max(0, ...report.recovery.filter(r => r.store === 'recovery').map(r => r.ackMs)),
    nativeWriteCount: report.native.writes, nativeMaxWriteBytes: report.native.maxBytes,
    nativeWriteMs: report.native.elapsedMs, savedBytes: saved.size,
    ...(profile ? { phasePeaks, workloadPeakMiB } : {}),
    ...(saveDetail ? { saveRecoveryOverlap: report.saveRecoveryOverlap, saveAcknowledgementOverlap: report.saveAcknowledgementOverlap } : {}),
    ...(scheduleMode ? { schedule: report.schedule } : {}),
  }
  if (compare) console.log('UPSTREAM BENCH ' + JSON.stringify({
    ...metrics, status: 'passed', completedEdits: report.editMs.length,
    editEndHeapBytes: report.samples.find(s => s.label === 'edit-' + edits).usedSize,
    editHeapGrowthBytes: report.samples.find(s => s.label === 'edit-' + edits).usedSize - report.samples[0].usedSize,
    redoMs: report.redoMs, saveRoundTripMs: report.saveRoundTripMs, workloadPeakMiB,
  }))
  console.log('BENCH metrics ' + JSON.stringify(metrics))
  console.log('BENCH result ' + JSON.stringify(report))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    '\n### Bento large-deck benchmark\n\n' + '~~~json\n' + JSON.stringify(report, null, 2) + '\n~~~\n')
  await context.close()
} catch (err) {
  if (profile) report.phasePeaks = phases.stop()
  if (compare) console.log('UPSTREAM BENCH ' + JSON.stringify({
    status: 'failed', phase: benchmarkPhase, completedEdits: report.editMs.length,
    edits, bodyBytes, mediaChars, bootMs: report.bootMs ?? null,
    workloadPeakMiB: rss?.stop(), samples: report.samples.map(s => ({ label: s.label, bytes: s.usedSize, previews: s.previews })),
    error: String(err?.message ?? err).slice(0, 300),
  }))
  console.error('BENCH partial ' + JSON.stringify(report))
  throw err
} finally {
  phases?.stop()
  await context?.close()
  await new Promise(resolve => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
