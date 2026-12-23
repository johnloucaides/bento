// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A file whose document cannot be read never opens as the built-in sample, and
// a save never writes a file that could not be opened again.
//
//   npm run build:single --prefix <app> && node scripts/test-unreadable-file-browser.mjs <app>
//   <app>: slides, spaces, dash, draw or type
//   BENTO_LARGE_OPEN=1   also opens a real 541 MB file (about 20 s, 2 GB of memory)
//
// Both losses were silent. Chromium answers `textContent` of a block past its
// longest string (536,870,888 characters) with '', so every app took a 541 MB
// document for an empty shell, opened its sample, and offered the real file's
// name on the next ⌘S. Slides did the same for a document with one brace missing.
//
// WHAT THIS PROVES, in the packaged app:
//   1. an empty block still opens the sample (the control), and saves;
//   2. a damaged document, and one too large to read, open as a refusal: no
//      document, one message, and ⌘S neither asks for a file nor writes one;
//   3. "Save an untouched copy" hands back the document block exactly, in a file
//      that still carries the app;
//   4. a document grown past the limit is refused before the open file is
//      touched, says so in a dialog, and saves again once it is smaller.
//
// The too-large block is simulated for (2) and (3): the one thing the page sees
// is `textContent` answering '' while the text node keeps its length, and that
// is what is put in place. BENTO_LARGE_OPEN runs the real thing.
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

const app = process.argv[2]
if (!['slides', 'spaces', 'dash', 'draw', 'type'].includes(app)) { console.error('which app? slides, spaces, dash, draw or type'); process.exit(2) }
let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`) } else console.log(`  ok    ${m}`) }

const shell = readFileSync(new URL(`../${app}/dist-single/Bento_${app[0].toUpperCase() + app.slice(1)}.bento.html`, import.meta.url), 'utf8')
const dir = mkdtempSync(join(tmpdir(), `bento-unreadable-${app}-`))
const at = shell.indexOf('>', shell.indexOf(' id="bento-doc"')) + 1
const end = shell.indexOf('</script>', at)
const file = (name, block) => { const f = join(dir, name); writeFileSync(f, shell.slice(0, at) + block + shell.slice(end)); return 'file://' + f }
const SAVE = 'ControlOrMeta+s'

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const open = async (url, { tooLarge = false } = {}) => {
  const p = await browser.newPage({ acceptDownloads: true })
  await p.route(/^https?:/, (r) => r.abort())
  p.on('dialog', (d) => void d.accept())
  await p.addInitScript((tooLarge) => {
    window.__picks = 0; window.__opened = 0; window.__files = []
    window.showSaveFilePicker = async () => {
      window.__picks++
      return { name: 'mine.bento.html', async createWritable() {
        window.__opened++
        const parts = []
        return { async write(b) { parts.push(b) }, async close() { window.__files.push(await new Blob(parts).text()) } }
      } }
    }
    if (!tooLarge) return
    // on HTMLScriptElement too: Trusted Types gave it a textContent of its own
    for (const proto of [Node.prototype, HTMLScriptElement.prototype]) {
      const real = Object.getOwnPropertyDescriptor(proto, 'textContent')
      if (real) Object.defineProperty(proto, 'textContent', { ...real, get() {
        return this.id === 'bento-doc' && this.ownerDocument === document ? '' : real.get.call(this)
      } })
    }
  }, tooLarge)
  await p.goto(url, { timeout: 90000 })
  await p.waitForFunction(() => window.bento && (window.bento.doc || window.bento.refused), null, { timeout: 60000 }).catch(() => {})
  await p.waitForTimeout(300)
  return p
}
const state = (p) => p.evaluate(() => ({
  refused: window.bento?.refused === true, doc: window.bento?.doc?.title ?? null,
  heads: [...document.querySelectorAll('h1')].map((h) => h.textContent).filter((x) => /could not be opened|could not start/.test(x)),
  text: document.body.innerText,
}))

/** The rows for one file that must be refused. */
async function refusal(name, url, says, block, opts) {
  const p = await open(url, opts)
  const s = await state(p)
  ok(s.refused && s.doc === null, `${name}: refused, and no document is open (${s.doc === null ? 'none' : `opened "${s.doc}"`})`)
  ok(s.heads.length === 1 && s.heads[0].startsWith('This file could not be opened'), `${name}: exactly one message says so (${JSON.stringify(s.heads)})`)
  ok(says.test(s.text), `${name}: it says what is wrong (${says})`)
  await p.keyboard.press(SAVE)
  await p.waitForTimeout(400)
  const wrote = await p.evaluate(() => [window.__picks, window.__opened])
  ok(wrote[0] === 0 && wrote[1] === 0, `${name}: ⌘S asks for no file and writes none (${wrote})`)
  const keep = p.getByRole('button', { name: /^Save an untouched copy/ })
  if (await keep.count() !== 1) ok(false, `${name}: an untouched copy is offered`)
  else if (block !== null) {
    const [dl] = await Promise.all([p.waitForEvent('download'), keep.click()])
    const got = readFileSync(await dl.path(), 'utf8')
    const a = got.indexOf('>', got.indexOf(' id="bento-doc"')) + 1
    ok(got.slice(a, got.indexOf('</script>', a)) === block, `${name}: the untouched copy holds the document block exactly`)
    ok(got.length > shell.length * 0.9 && !got.includes('This file could not be opened</h1>'), `${name}: and still carries the app, not this message (${got.length} of ${shell.length})`)
  }
  await p.close()
}

try {
  // 1. the control, and the document the damaged files are made from
  const p = await open(file('empty.bento.html', ''))
  const doc = await p.evaluate(() => window.bento?.doc ? JSON.stringify({ ...window.bento.doc, title: 'My real work' }) : null)
  ok(doc !== null, 'an empty block opens the sample')

  // 4. on that same page: a first save, then grown past the limit, then small again
  await p.keyboard.press(SAVE)
  await p.waitForFunction(() => window.__files.length === 1, null, { timeout: 15000 }).catch(() => {})
  ok(await p.evaluate(() => window.__files.length) === 1, 'the sample saves')
  await p.evaluate((app) => {
    const d = window.bento.doc, big = 'A'.repeat(90e6)
    window.__was = d.assets
    d.assets = { ...d.assets }
    // six names for one string: 540 MB of document for 90 MB of memory
    for (let i = 0; i < 6; i++) d.assets['big' + i] = big
    if (app === 'slides') { // which saves only the pictures a slide uses
      for (let i = 0; i < 6; i++) d.slides.at(-1).elements.push({ id: 'big' + i, type: 'image', x: 0, y: 0, w: 9, h: 9, rotation: 0, opacity: 1, src: 'asset:big' + i })
    }
  }, app)
  await p.keyboard.press(SAVE)
  await p.waitForFunction(() => document.querySelector('.bkd-card') || window.__opened > 1, null, { timeout: 40000 }).catch(() => {})
  await p.waitForTimeout(300)
  const grown = await p.evaluate(() => ({ opened: window.__opened, files: window.__files.length, says: document.querySelector('.bkd-card')?.innerText ?? '' }))
  ok(grown.opened === 1 && grown.files === 1, `grown past the limit: the open file is not touched (opened for writing ${grown.opened} time(s), 1 before)`)
  ok(/Not saved/.test(grown.says) && /too large to save/.test(grown.says), `grown past the limit: a dialog says so ("${grown.says.slice(0, 70).replace(/\s+/g, ' ')}")`)
  if (grown.says) await p.locator('.bkd-card button').click()
  await p.evaluate((app) => {
    const d = window.bento.doc
    if (app === 'slides') d.slides.at(-1).elements = d.slides.at(-1).elements.filter((e) => !String(e.id).startsWith('big'))
    if (window.__was) d.assets = window.__was; else delete d.assets
  }, app)
  await p.keyboard.press(SAVE)
  await p.waitForFunction((n) => window.__files.length > n, grown.files, { timeout: 15000 }).catch(() => {})
  ok(await p.evaluate(() => window.__files.length) === grown.files + 1, 'small again: it saves')
  await p.close()

  // 2 and 3
  const block = '\n' + doc.replace(/</g, '\\u003c') + '\n'
  const cut = block.trimEnd().slice(0, -1) + '\n'
  await refusal('one brace missing', file('damaged.bento.html', cut), /JSON/, cut)
  await refusal('too large to read', file('large.bento.html', block), /too large for this browser/, block, { tooLarge: true })

  if (process.env.BENTO_LARGE_OPEN) {
    const f = join(dir, 'real.bento.html'), fd = openSync(f, 'w')
    writeSync(fd, shell.slice(0, at) + '\n' + doc.replace(/</g, '\\u003c').replace(/\}$/, ',"zz":{"big":"'))
    const chunk = 'A'.repeat(10e6)
    for (let i = 0; i < 54; i++) writeSync(fd, chunk)
    writeSync(fd, '"}}\n' + shell.slice(end)); closeSync(fd)
    await refusal('a real 541 MB file', 'file://' + f, /about 54\d MB/, null)
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${app}: ${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
