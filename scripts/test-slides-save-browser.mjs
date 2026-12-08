// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The packaged slides editor, real ⌘S and auto-save, file writes held open:
// an edit made during a write stays dirty, writes never overlap, and the dot
// goes out only once the deck on screen is the one on disk. Same helper as
// spaces and dash (scripts/lib/savequeue-browser.mjs).
import { runSaveQueueBrowser } from './lib/savequeue-browser.mjs'
await runSaveQueueBrowser({ app: 'slides', title: '.ed-title', dirty: '.ed-dirty.on', multipart: true })


// Exercise a genuine FileSystemFileHandle via the origin-private filesystem.
// Only the picker is substituted; every write/close goes to Chromium's native
// writable. Serve the packaged file in an isolated secure origin, no network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const shell = readFileSync(new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url), 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const url = 'https://native-stream.test/deck.bento.html'
  await context.route('**/*', r => r.request().url() === url
    ? r.fulfill({ body: shell, contentType: 'text/html' }) : r.abort())
  await context.addInitScript(() => {
    window.nativeWrites = []
    window.nativeCurrent = null
    window.nativeFail = false
    window.nativeAborted = 0
    window.showSaveFilePicker = async () => {
      const dir = await navigator.storage.getDirectory()
      const handle = await dir.getFileHandle('native-stream.bento.html', { create: true })
      window.nativeHandle = handle
      const open = handle.createWritable.bind(handle)
      handle.createWritable = async (...args) => {
        const stream = await open(...args)
        const stats = { writes: 0, max: 0, bytes: 0, outstanding: 0, maxOutstanding: 0 }
        window.nativeCurrent = stats
        return {
          async write(part) {
            stats.writes++
            stats.max = Math.max(stats.max, part.size)
            stats.bytes += part.size
            stats.outstanding++
            stats.maxOutstanding = Math.max(stats.maxOutstanding, stats.outstanding)
            try {
              if (window.nativeFail && stats.writes === 2) throw Error('injected write failure')
              await stream.write(part)
            } finally { stats.outstanding-- }
          },
          async close() {
            await stream.close()
            window.nativeWrites.push(stats)
          },
          async abort() { await stream.abort(); window.nativeAborted++ },
        }
      }
      return handle
    }
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', d => d.accept())
  await page.goto(url)
  await page.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-title'))
  await page.locator('.ed-title').fill('Native first revision')
  await page.locator('.ed-title').press('Tab')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.nativeWrites.length === 1)
  await page.waitForFunction(() => !document.querySelector('.ed-dirty.on'))
  const inspect = () => page.evaluate(async () => {
    const file = await window.nativeHandle.getFile()
    const html = await file.text()
    const doc = new DOMParser().parseFromString(html, 'text/html').getElementById('bento-doc')
    return { title: JSON.parse(doc.textContent).title, size: file.size, stats: window.nativeWrites.at(-1),
      realHandle: window.nativeHandle instanceof FileSystemFileHandle }
  })
  const first = await inspect()
  assert(first.realHandle && first.stats.writes > 1, 'manual save uses native handle and multiple writes')
  assert(first.stats.max <= 4 * 256 * 1024, 'native write fragment within UTF-8 bound')
  assert(first.stats.maxOutstanding === 1 && first.stats.bytes === first.size, 'sequential acknowledged writes cover whole file')
  assert.equal(first.title, 'Native first revision')
  // A real edit arms silent write-back, without another picker or explicit save.
  await page.locator('.ed-title').fill('Native autosaved revision')
  await page.locator('.ed-title').press('Tab')
  await page.waitForFunction(() => window.nativeWrites.length >= 2, undefined, { timeout: 15000 })
  await page.waitForFunction(() => !document.querySelector('.ed-dirty.on'))
  const second = await inspect()
  assert(second.stats.writes > 1 && second.stats.maxOutstanding === 1, 'automatic write-back uses bounded native writer')
  assert.equal(second.title, 'Native autosaved revision')
  // Write failure after the first fragment must abort the native transaction.
  await page.evaluate(() => { window.nativeFail = true })
  await page.locator('.ed-title').fill('Interrupted revision')
  await page.locator('.ed-title').press('Tab')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.nativeAborted > 0)
  const failed = await inspect()
  assert.equal(failed.title, second.title, 'aborted native write preserves prior file')
  assert(await page.locator('.ed-dirty.on').count() > 0, 'interrupted revision remains dirty')
  // Reopen the actual committed file as an HTML page, not just a JSON parse.
  const saved = await page.evaluate(async () => (await window.nativeHandle.getFile()).text())
  const reopenedUrl = 'https://native-stream.test/reopened.bento.html'
  // Fresh storage: the original tab deliberately has a newer unsaved
  // recovery snapshot. Do not let it influence the committed-file reopen.
  const reopenContext = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await reopenContext.route('**/*', r => r.request().url() === reopenedUrl
    ? r.fulfill({ body: saved, contentType: 'text/html' }) : r.abort())
  const reopened = await reopenContext.newPage()
  const reopenErrors = []
  reopened.on('pageerror', e => reopenErrors.push(e.message))
  await reopened.goto(reopenedUrl)
  try {
    await reopened.waitForFunction(() => window.bento?.doc?.title === 'Native autosaved revision', undefined, { timeout: 15000 })
  } catch (err) {
    console.error('reopen diagnostic', await reopened.evaluate(() => ({
      title: window.bento?.doc?.title, locked: window.bento?.locked,
      splash: document.getElementById('bento-splash')?.textContent?.slice(0, 200),
      ready: document.readyState })), reopenErrors)
    throw err
  }
  assert.deepEqual(reopenErrors, [], 'saved file reopens without runtime errors')
  await reopenContext.close()
  assert.deepEqual(errors, [], 'no uncaught runtime errors')
  console.log('native streaming: manual and automatic writes, abort preserves original, saved file reopens; first ' +
    first.stats.writes + ' writes, max ' + first.stats.max + ' bytes, total ' + first.size + ' bytes')
  await context.close()
} finally { await browser.close() }
