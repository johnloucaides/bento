#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Saving a large deck with a password, in the built app: the page keeps answering, the
// file opens again, and a save that fails leaves the file as it was.
//
//   npm run build:single --prefix slides && node scripts/test-slides-sealed-save-browser.mjs
//
// 40 MB of pictures used to freeze the page for over 4 s and take 1.9 GB; 200 MB ended
// the tab. BENTO_SEALED_MB sets another size. Time is held loosely (a busy machine is
// slower), the freeze and the memory to about half of what they were.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const MB = Number(process.env.BENTO_SEALED_MB || 40)
const shell = readFileSync(new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'bento-sealed-save-'))
const at = shell.indexOf('>', shell.indexOf(' id="bento-doc"')) + 1, end = shell.indexOf('</scr' + 'ipt>', at)
const n = Math.max(1, Math.round(MB / 4))
const deck = {
  format: 'bento/slides', version: 1, docId: 'sealed-save', title: 'Large', size: { width: 1280, height: 720 },
  theme: { background: '#ffffff', color: '#1e2a3a', accent: '#f7a600', fontFamily: 'system-ui' },
  slides: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, background: '#ffffff', transition: 'none', notes: '', elements: [{ id: 't', type: 'text', x: 100, y: 100, w: 800, h: 120, html: `Slide ${i} 早い 🚢` }] })),
  assets: Object.fromEntries(Array.from({ length: n }, (_, i) => [`pic-${i}`, `data:application/octet-stream;base64,${randomBytes(3e6).toString('base64')}`])),
}
// used by a slide each, so that nothing clears them away
deck.slides.forEach((s, i) => s.elements.push({ id: 'p', type: 'image', x: 100, y: 300, w: 160, h: 160, src: `asset:pic-${i}` }))
const file = join(dir, 'large.bento.html')
writeFileSync(file, `${shell.slice(0, at)}\n${JSON.stringify(deck).replace(/</g, '\\u003c')}\n${shell.slice(end)}`)

/** Most memory a page of this browser took, on Linux; elsewhere it is not measured. */
let peak = 0
const mine = (pid) => { for (let i = 0; i < 6 && pid > 1; i++) { pid = Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[1]); if (pid === process.pid) return true } return false }
const timer = process.platform !== 'linux' ? null : setInterval(() => {
  for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) try {
    if (readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('--type=renderer') && mine(Number(p))) peak = Math.max(peak, Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'utf8'))[1]) / 1000)
  } catch { /* it has ended */ }
}, 100)

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true, locale: 'en-US' })
await ctx.route(/^https?:/, (r) => r.abort())
await ctx.addInitScript(() => {
  window.longest = 0
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.longest = Math.max(window.longest, e.duration) }).observe({ type: 'longtask' })
  // a file on disk, as the browser gives it: what is written counts once it is closed
  window.disk = { parts: null, closed: 0, aborted: 0, failAfter: Infinity }
  window.showSaveFilePicker = async () => ({
    kind: 'file', name: 'large.bento.html',
    queryPermission: async () => 'granted', requestPermission: async () => 'granted',
    getFile: async () => new File(window.disk.parts ?? [], 'large.bento.html'),
    createWritable: async () => {
      const parts = []; let size = 0
      return {
        write: async (b) => { size += b.size ?? b.length; if (size > window.disk.failAfter) throw new DOMException('disk full', 'QuotaExceededError'); parts.push(b) },
        close: async () => { window.disk.parts = parts; window.disk.closed++ },
        abort: async () => { window.disk.aborted++ },
      }
    },
  })
})
const open = async (f) => { const p = await ctx.newPage(); p.crashed = false; p.on('crash', () => { p.crashed = true }); p.on('dialog', (d) => void d.accept()); await p.goto(pathToFileURL(f).href); return p }
const saveWithPassword = async (p, word) => {
  await p.locator('.ed-split .ed-dropdown > button').first().click()
  await p.getByText('Save with password').first().click()
  await p.fill('.pw1', word); await p.fill('.pw2', word)
  await p.evaluate(() => { window.longest = 0 })
  await p.locator('dialog[open] .ok').click()
}
try {
  const p = await open(file)
  await p.waitForFunction(() => window.bento?.doc, null, { timeout: 60000 })
  await p.waitForTimeout(1000)
  const before = peak; peak = 0
  const t = Date.now()
  await saveWithPassword(p, 'horse')
  await p.waitForFunction(() => window.disk.closed === 1, null, { timeout: 90000 })
  await p.waitForTimeout(300)
  const longest = await p.evaluate(() => window.longest)
  ok(longest < 2000, `the page answers while ${MB} MB are saved (${Date.now() - t} ms, longest pause ${Math.round(longest)} ms)`)
  if (timer) ok(peak < 400 + MB * 16, `and the memory stays within bounds (${Math.round(before)} MB before, ${Math.round(peak)} at most)`)
  // The disk is full at the next save: told, and the file is the one from before.
  await p.evaluate(() => { window.disk.failAfter = 5e6; window.was = window.disk.parts })
  await p.keyboard.press('Control+s')
  await p.waitForFunction(() => window.disk.aborted > 0, null, { timeout: 60000 })
  ok(await p.evaluate(() => window.disk.closed === 1 && window.disk.parts === window.was), 'a save that fails half way leaves the file on disk as it was')
  ok(await p.waitForFunction(() => /fail|could not|couldn.t|disk full/i.test(document.body.innerText), null, { timeout: 10000 }).then(() => true, () => false), 'and the person is told')
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(window.disk.parts)); a.download = 'x.html'; a.click() })])
  const saved = join(dir, 'saved.bento.html'); await dl.saveAs(saved)
  ok(!readFileSync(saved, 'utf8').includes('Slide 0'), 'no text of the deck is readable in the file')
  await p.close()
  const q = await open(saved)
  await q.waitForSelector('.ed-pwgate input', { timeout: 60000 })
  await q.fill('.ed-pwgate input', 'horse'); await q.keyboard.press('Enter')
  await q.waitForFunction(() => window.bento?.doc, null, { timeout: 60000 })
  const got = await q.evaluate(() => JSON.stringify({ s: window.bento.doc.slides.map((s) => s.elements[0].html), a: window.bento.doc.assets }))
  ok(got === JSON.stringify({ s: deck.slides.map((s) => s.elements[0].html), a: deck.assets }), 'it opens again with every slide and picture')
} catch (e) { ok(false, e.message.split('\n')[0]) } finally { clearInterval(timer); await browser.close(); rmSync(dir, { recursive: true, force: true }) }
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
