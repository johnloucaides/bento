// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large-document benchmark for one packaged app, shared by the per-app rigs
// (test-<app>-large-doc-browser.mjs). The same shape as
// test-slides-large-deck-browser.mjs: a real packaged shell carrying a large
// generated document, booted in Chromium, then edits with recovery
// checkpoints, undo/redo, a native save to OPFS and a read-back of the saved
// file. The app wrapper supplies only what differs: how to build the document
// from the app's own starter, how to make and read one edit, and what must
// survive. Never skips when Chrome is absent.
//
// Assertions are correctness, not speed: every generated value survives boot
// and save, edits/undo/redo land, the recovery checkpoint of the full document
// is acknowledged, and the native save is bounded and sequential (the kernel's
// multipart writer, which every app's manual save uses). Timings and heap
// samples are reported as BENCH metrics, so a port can be measured against
// this baseline.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, appendFileSync, createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { deflateSync } from 'node:zlib'
import { performance } from 'node:perf_hooks'

// Valid, independently decodable, deterministic size×size RGB PNGs with
// high-entropy pixels (500 → about 1 MB as a data URI). The same generator as
// the slides rig: not dummy URIs, and never one string aliased N times.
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
export function pngDataUri(i, side = 500) {
  const stride = side * 3 + 1
  const pixels = Buffer.alloc(stride * side)
  let r = (i + 1) * 0x9e3779b1 | 0
  for (let y = 0; y < side; y++) {
    for (let x = 1; x < stride; x++) {
      r ^= r << 13; r ^= r >>> 17; r ^= r << 5
      pixels[y * stride + x] = r & 255
    }
  }
  const hdr = Buffer.alloc(13)
  hdr.writeUInt32BE(side, 0); hdr.writeUInt32BE(side, 4); hdr[8] = 8; hdr[9] = 2
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', hdr), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))])
  return 'data:image/png;base64,' + bytes.toString('base64')
}

/** Deterministic readable text of exactly `n` characters. */
export function prose(seed, n) {
  const words = ['ledger', 'quarter', 'forecast', 'margin', 'review', 'draft', 'owner', 'region',
    'policy', 'figure', 'note', 'outline', 'detail', 'summary', 'action', 'result']
  let s = '', r = (seed + 7) * 2654435761 >>> 0
  while (s.length < n) { r = (r * 1103515245 + 12345) >>> 0; s += words[r % words.length] + ' ' }
  return s.slice(0, n)
}

/** The one bento-doc block of a packaged shell: [start, end) of its content. */
function docBlock(shell) {
  const openings = [...shell.matchAll(/<script\b(?=[^>]*\bid\s*=\s*["']bento-doc["'])(?=[^>]*\btype\s*=\s*["']application\/bento\+json["'])[^>]*>/gi)]
  assert.equal(openings.length, 1, 'packaged shell must contain exactly one document block')
  const start = openings[0].index + openings[0][0].length
  const closing = /<\/script\s*>/gi
  closing.lastIndex = start
  const close = closing.exec(shell)
  assert(close && close.index >= start, 'document block closing tag missing')
  return [start, close.index]
}

/** JSON for the document block: `<` escaped, as the kernel writes it. */
const blockJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c')

/**
 * Run the benchmark for one app.
 *
 * app: {
 *   name: 'dash' | 'spaces' | 'draw' — the folder; the shell is
 *         <name>/dist-single/Bento_<Name>.bento.html (run build:single first),
 *   build(starter) → { doc, assets?: (append) => count, expect } — the large
 *         document, made from the app's own starter document. `assets`, when
 *         present, streams a large map into doc.assets so no 100 MB string is
 *         built in Node; `expect` is handed to loaded/saved checks.
 *   loaded(expect, doc = window.bento.doc) — a summary of a document: run in
 *         the PAGE after boot (doc defaults to the live one), and in Node on
 *         the saved file's document. Must be self-contained (no closures).
 *   check(summary, expect, where) — asserts in Node ('boot' or 'saved').
 *   edit(i) — runs in the page: make edit number i (1-based).
 *   probe() — runs in the page: the value the last edit set.
 *   savedProbe(doc) — optional, in Node: the same value read from a document.
 *   expected(i) — what probe() must read after edit i.
 *   minBodyBytes, maxBodyBytes — the document's size band.
 * }
 */
export async function runLargeDocBrowser(app) {
  const batch = 10
  const edits = Number(process.env.BENTO_BENCH_EDITS ?? 50)
  assert(Number.isSafeInteger(edits) && edits >= batch && edits <= 1000 && edits % batch === 0, 'BENTO_BENCH_EDITS: a multiple of 10, 10–1000')
  const Name = app.name[0].toUpperCase() + app.name.slice(1)
  const shellPath = new URL(`../../${app.name}/dist-single/Bento_${Name}.bento.html`, import.meta.url)
  const shell = readFileSync(shellPath, 'utf8')
  const [start, end] = docBlock(shell)
  const dir = mkdtempSync(join(tmpdir(), `bento-large-${app.name}-`))
  const file = join(dir, 'large.bento.html')
  const empty = join(dir, 'empty.bento.html')
  writeFileSync(empty, shell)

  const server = createServer((req, res) => {
    const path = req.url === '/large.bento.html' ? file : req.url === '/empty.bento.html' ? empty : null
    if (!path) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': statSync(path).size })
    createReadStream(path).pipe(res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
  let browser, context, phase = 'starter'
  const report = { app: app.name, edits, samples: [], editMs: [], recovery: [] }
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })

    // 1. The app's own starter document, so the fixture carries every field
    //    this build expects rather than a hand-written guess at the schema.
    const starterContext = await browser.newContext()
    await starterContext.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const starterPage = await starterContext.newPage()
    await starterPage.goto(origin + '/empty.bento.html', { timeout: 60000 })
    await starterPage.waitForFunction(() => window.bento?.doc, undefined, { timeout: 60000 })
    const starter = JSON.parse(await starterPage.evaluate(() => JSON.stringify(window.bento.doc)))
    await starterContext.close()
    // Never carry the starter's collaboration keys or identity into the fixture.
    delete starter.collab
    starter.docId = `large-${app.name}-benchmark`

    // 2. The large document, spliced into the shell exactly where a save puts it.
    phase = 'fixture'
    const { doc, assets, expect } = app.build(starter)
    let json = blockJson(doc)
    let mediaChars = 0, assetCount = 0
    if (assets) {
      assert.equal(json.at(-1), '}')
      json = json.slice(0, -1) + (Object.keys(doc).length ? ',' : '') + '"assets":{'
      writeFileSync(file, shell.slice(0, start) + '\n' + json)
      assetCount = assets((key, uri) => {
        appendFileSync(file, (mediaChars ? ',' : '') + JSON.stringify(key) + ':' + JSON.stringify(uri))
        mediaChars += uri.length
      })
      appendFileSync(file, '}}\n' + shell.slice(end))
    } else {
      writeFileSync(file, shell.slice(0, start) + '\n' + json + '\n' + shell.slice(end))
    }
    const bodyBytes = statSync(file).size - Buffer.byteLength(shell.slice(0, start) + shell.slice(end)) - 2
    assert(bodyBytes >= app.minBodyBytes && bodyBytes <= app.maxBodyBytes,
      `${app.name} document body ${bodyBytes} bytes, expected ${app.minBodyBytes}–${app.maxBodyBytes}`)
    Object.assign(report, { bodyBytes, mediaChars, assets: assetCount })
    console.log(`${app.name}: generated ${(bodyBytes / 1e6).toFixed(1)} MB document (${(mediaChars / 1e6).toFixed(1)} MB embedded media, ${assetCount} assets)`)

    // 3. Boot it in the packaged app, with recovery and native writes observed.
    phase = 'boot'
    // An ordinary on-disk profile. Playwright's default context is a private
    // window, where Chromium keeps storage in memory and refuses any one value past
    // 127 MiB: recovery of a document this size can only fail there.
    context = await chromium.launchPersistentContext(join(dir, 'profile'), { executablePath: process.env.CHROME_PATH, headless: true, viewport: { width: 1440, height: 900 } })
    await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.routeWebSocket('**/*', ws => ws.close())
    await context.addInitScript(() => {
      window.benchRecovery = []
      window.benchAborts = [] // recovery or version writes the browser refused
      // Recovery/version writes still running, and when the last one began:
      // the settle step after the save waits for both to go quiet.
      window.benchPending = 0
      window.benchLastPut = performance.now()
      const proto = IDBObjectStore.prototype
      for (const method of ['put', 'add']) {
        const original = proto[method]
        proto[method] = function (value, ...args) {
          const request = original.call(this, value, ...args)
          if ((this.name === 'recovery' || this.name === 'versions') && typeof value?.json === 'string') {
            const row = { store: this.name, chars: value.json.length, at: value.at, start: performance.now() }
            window.benchPending++
            window.benchLastPut = row.start
            const done = () => { window.benchPending-- }
            this.transaction.addEventListener('complete', () => {
              done()
              window.benchRecovery.push({ ...row, ackMs: performance.now() - row.start })
            }, { once: true })
            this.transaction.addEventListener('abort', () => {
              done()
              window.benchAborts.push(`${row.store}, ${row.chars} characters: ${this.transaction.error?.message || this.transaction.error?.name}`)
            }, { once: true })
          }
          return request
        }
      }
      window.benchWrites = []
      window.showSaveFilePicker = async () => {
        const root = await navigator.storage.getDirectory()
        const handle = await root.getFileHandle('saved.bento.html', { create: true })
        window.benchHandle = handle
        const open = handle.createWritable.bind(handle)
        handle.createWritable = async (...args) => {
          const stream = await open(...args)
          const info = { writes: 0, maxBytes: 0, bytes: 0, active: 0, maxActive: 0, start: performance.now() }
          return {
            async write(chunk) {
              const size = typeof chunk === 'string' ? new TextEncoder().encode(chunk).byteLength
                : chunk instanceof Blob ? chunk.size
                : ArrayBuffer.isView(chunk) || chunk instanceof ArrayBuffer ? chunk.byteLength : NaN
              if (!Number.isFinite(size)) throw Error('unsupported benchmark write type')
              info.writes++; info.bytes += size; info.maxBytes = Math.max(info.maxBytes, size)
              info.active++; info.maxActive = Math.max(info.maxActive, info.active)
              try { await stream.write(chunk) } finally { info.active-- }
            },
            async close() { await stream.close(); window.benchWrites.push({ ...info, elapsedMs: performance.now() - info.start }) },
            async abort() { await stream.abort() },
            async truncate(n) { await stream.truncate(n) },
            async seek(n) { await stream.seek(n) },
          }
        }
        return handle
      }
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('crash', () => errors.push('renderer crashed'))
    page.on('dialog', d => d.accept())
    const cdp = await context.newCDPSession(page)
    const sample = async (label) => {
      const beforeGc = await cdp.send('Runtime.getHeapUsage')
      await cdp.send('HeapProfiler.collectGarbage')
      const heap = await cdp.send('Runtime.getHeapUsage')
      const dom = await cdp.send('Memory.getDOMCounters')
      report.samples.push({ label, beforeGcUsedSize: beforeGc.usedSize, ...heap, ...dom })
      console.log('BENCH sample ' + JSON.stringify(report.samples.at(-1)))
    }
    // Poll the page's probe from Node: no eval in the page, so a strict CSP
    // in the shell cannot get in the way.
    const until = async (want, ms = 30000) => {
      const deadline = Date.now() + ms
      let got
      while (Date.now() < deadline) {
        got = await page.evaluate(app.probe)
        if (got === want) return
        await new Promise(r => setTimeout(r, 25))
      }
      assert.equal(got, want, `${app.name}: probe after ${ms} ms`)
    }
    const boot = performance.now()
    await page.goto(origin + '/large.bento.html', { timeout: 120000 })
    await page.waitForFunction(id => window.bento?.doc?.docId === id, starter.docId, { timeout: 120000 })
    report.bootMs = performance.now() - boot
    app.check(await page.evaluate(app.loaded, expect), expect, 'boot')
    assert.deepEqual(errors, [], `${app.name} boots without runtime errors`)
    await sample('boot')

    // 4. Edits, each confirmed in the live document; a recovery checkpoint of
    //    the whole document must be acknowledged after every batch.
    phase = 'edit'
    for (let i = 1; i <= edits; i++) {
      const before = performance.now()
      await page.evaluate(app.edit, i)
      await until(app.expected(i))
      report.editMs.push(performance.now() - before)
      if (i % batch === 0) {
        const at = await page.evaluate(() => Date.now())
        await page.waitForFunction(({ at, min }) => window.benchAborts.length || window.benchRecovery.some(r => r.store === 'recovery' && r.at >= at - 100 && r.chars >= min),
          { at, min: app.minBodyBytes * 0.9 }, { timeout: 90000 })
        assert.deepEqual(await page.evaluate(() => window.benchAborts), [], `${app.name}: the browser keeps every recovery and version write`)
        await sample('edit-' + i)
        assert.deepEqual(errors, [], errors.join('; '))
      }
    }

    // 5. Undo and redo the last edit.
    phase = 'undo-redo'
    const undoStart = performance.now()
    await page.evaluate(() => window.bento.undo ? window.bento.undo() : window.bento.store.undo())
    await until(app.expected(edits - 1))
    report.undoMs = performance.now() - undoStart
    const redoStart = performance.now()
    await page.evaluate(() => window.bento.redo ? window.bento.redo() : window.bento.store.redo())
    await until(app.expected(edits))
    report.redoMs = performance.now() - redoStart

    // 6. A manual save to a native handle: bounded, sequential writes.
    phase = 'save'
    const saveStart = performance.now()
    await page.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => {})
    await page.keyboard.press('ControlOrMeta+s')
    await page.waitForFunction(() => window.benchWrites.length > 0, undefined, { timeout: 120000 })
    report.saveRoundTripMs = performance.now() - saveStart
    report.native = await page.evaluate(() => window.benchWrites[0])
    assert(report.native.bytes >= app.minBodyBytes, `${app.name}: the whole document reached the native file`)
    assert(report.native.writes > 1 && report.native.maxBytes <= 1024 * 1024 && report.native.maxActive === 1,
      `${app.name}: native save uses bounded sequential writes: ` + JSON.stringify(report.native))
    await sample('saved')
    report.recovery = await page.evaluate(() => window.benchRecovery)
    assert(report.recovery.some(r => r.store === 'recovery' && r.chars >= app.minBodyBytes * 0.9),
      `${app.name}: a full recovery checkpoint was acknowledged`)

    // 7. Read the saved file back: the same document, with the last edit.
    phase = 'verify'
    const savedText = await page.evaluate(async () => {
      const f = await window.benchHandle.getFile()
      return { size: f.size, html: await f.text() }
    })
    assert.equal(savedText.size, report.native.bytes)
    const [s, e] = docBlock(savedText.html)
    const saved = JSON.parse(savedText.html.slice(s, e))
    app.check(app.loaded(expect, saved), expect, 'saved')
    if (app.savedProbe) assert.equal(app.savedProbe(saved), app.expected(edits), `${app.name}: the saved file carries the last edit`)
    // 8. Let the session settle. Right after a save the app may still be
    //    writing a recovery copy or a version to IndexedDB, and each write
    //    holds a whole snapshot of the document until it completes — so the
    //    'saved' sample can show a copy in flight as if it were retained.
    //    Wait until no write is running and none has started for longer than
    //    the apps' 2.5 s checkpoint debounce, then sample again.
    phase = 'settle'
    const settleStart = performance.now()
    for (;;) {
      const s = await page.evaluate(() => ({ pending: window.benchPending, idleMs: performance.now() - window.benchLastPut }))
      if (s.pending === 0 && s.idleMs >= 4000) break
      assert(performance.now() - settleStart < 120000, `${app.name}: recovery writes settle within 2 minutes: ` + JSON.stringify(s))
      await new Promise(r => setTimeout(r, 250))
    }
    await sample('settled')
    const postSave = (await page.evaluate(() => window.benchRecovery)).slice(report.recovery.length)
    assert.deepEqual(errors, [], `${app.name} has no runtime errors`)

    const sorted = report.editMs.slice().sort((a, b) => a - b)
    const sampled = (label) => report.samples.find(s => s.label === label).usedSize
    const recoveryRows = report.recovery.filter(r => r.store === 'recovery')
    const metrics = {
      app: app.name, bodyBytes, mediaChars, assets: assetCount, edits,
      bootMs: Math.round(report.bootMs),
      p95EditRoundTripMs: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
      undoMs: Math.round(report.undoMs), redoMs: Math.round(report.redoMs),
      saveRoundTripMs: Math.round(report.saveRoundTripMs),
      initialHeapBytes: report.samples[0].usedSize,
      finalHeapBytes: report.samples.at(-1).usedSize,
      maxSampledHeapBytes: Math.max(...report.samples.map(s => s.beforeGcUsedSize)),
      // Edit-phase growth and what a save leaves behind are different
      // questions: report them apart, so a save transient never reads as a
      // per-edit leak (or hides one). `afterSave` is sampled the moment the
      // save's file write closes, and so includes any recovery or version
      // write still in flight; `settled` is sampled once those have finished,
      // and is what the session actually holds.
      editHeapGrowthBytes: sampled('edit-' + edits) - report.samples[0].usedSize,
      afterSaveHeapGrowthBytes: sampled('saved') - sampled('edit-' + edits),
      settledHeapGrowthBytes: sampled('settled') - report.samples[0].usedSize,
      postSaveRecoveryWrites: postSave.map(r => r.store).join(',') || 'none',
      recoveryCount: recoveryRows.length,
      recoveryBytes: recoveryRows.reduce((n, r) => n + r.chars, 0),
      versionCount: report.recovery.filter(r => r.store === 'versions').length,
      maxRecoveryAckMs: Math.round(Math.max(0, ...recoveryRows.map(r => r.ackMs))),
      nativeWriteCount: report.native.writes, nativeMaxWriteBytes: report.native.maxBytes,
      nativeWriteMs: Math.round(report.native.elapsedMs), savedBytes: savedText.size,
    }
    console.log('BENCH metrics ' + JSON.stringify(metrics))
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `\n### bento/${app.name} large-document benchmark\n\n~~~json\n${JSON.stringify(metrics, null, 2)}\n~~~\n`)
    console.log(`${app.name}: large document boots, edits, checkpoints, undoes and saves intact`)
    await context.close()
  } catch (err) {
    console.error(`BENCH partial (${app.name}, phase ${phase}) ` + JSON.stringify({ ...report, samples: report.samples.length }))
    throw err
  } finally {
    await context?.close()
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
}
