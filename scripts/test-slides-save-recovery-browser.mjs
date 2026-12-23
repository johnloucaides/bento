// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// ⌘S never costs an edit its crash-recovery copy, and a save still records one.
//
//   npm run build:single --prefix slides && node scripts/test-slides-save-recovery-browser.mjs
//
// WHAT THIS PROVES, in the packaged document. An edit schedules an auto-save
// (2.5 s), which writes the deck's recovery copy to IndexedDB: the backstop if
// the tab dies. A save makes that pending write redundant, so it is cancelled —
// but only after a save that SUCCEEDED and left nothing unsaved. Cancelled at
// the start of every save, a save the user then dismissed (the picker closed)
// took the edit's only recovery copy with it. And the save's own recovery
// baseline and version checkpoint now run when the page is idle rather than in
// the save's path; they must still run.
//   1. edit, ⌘S, dismiss the save picker, wait past the debounce: the edit IS in
//      the recovery store (and in the version history);
//   2. edit, ⌘S that succeeds (a download here): the recovery copy and a
//      version hold the saved deck, written by the deferred checkpoint.
//   3. a recovery copy holding more than a pasted clip may (a note over 64 KiB, a
//      33 MB embedded video) comes back whole through Restore, reaches the saved
//      file, and one press of undo gives the opened deck back;
//   4. a copy with a part the gate refuses: Restore first names that part and
//      changes nothing; Cancel leaves deck and offer; going on restores the
//      rest, and the complete copy is in Version history.
// Mutation: cancel the timer at the start of save() again and 1 goes red.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0
let failures = 0
function ok(cond, msg) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) } else console.log(`  ok    ${msg}`)
}
const shell = readFileSync(new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'bento-save-recovery-'))
const SAVE = process.platform === 'darwin' ? 'Meta+s' : 'Control+s'

// which IndexedDB stores hold `marker` (recovery and version history live in IndexedDB)
const stores = (p, marker) => p.evaluate(async (m) => {
  const hits = []
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
    for (const store of Array.from(db.objectStoreNames)) {
      const all = await new Promise((res) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => res([]) })
      if (JSON.stringify(all).includes(m)) hits.push(store)
    }
    db.close()
  }
  return hits
}, marker)
async function open(withPicker, doc) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true })
  await ctx.route(/^https?:/, (r) => r.abort())
  await ctx.addInitScript((keep) => { if (!keep) delete window.showSaveFilePicker; try { localStorage.setItem('bento-slideshow-started', '1') } catch {} }, withPicker)
  const p = await ctx.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => (d.type() === 'beforeunload' ? d.accept() : d.dismiss())) // a reload leaves unsaved work behind on purpose
  const file = join(dir, `deck-${Math.random().toString(36).slice(2)}.bento.html`)
  // a deck of our own: the shell with its document block replaced
  writeFileSync(file, doc ? shell.replace(/(<script\b[^>]*\bid="bento-doc"[^>]*>)[\s\S]*?(<\/script)/, (_, a, b) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + b) : shell)
  await p.goto('file://' + file)
  await p.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-topbar .ed-title'))
  await p.waitForTimeout(400)
  return { ctx, p, errors }
}
const box = (type, id, o) => ({ id, type, x: 80, y: 60, w: 400, h: 90, rotation: 0, opacity: 1, ...o })
const text = (id, html) => box('text', id, { html, fontSize: 24, fontFamily: 'sans-serif', fontWeight: 400, color: '#111111', align: 'left', valign: 'top', lineHeight: 1.2 })
const shape = (id, fill) => box('shape', id, { y: 300, shape: 'rect', fill, stroke: 'transparent', strokeWidth: 0, radius: 0 })
const deck = (docId, slides, o = {}) => ({
  format: 'bento/slides', version: 1, docId, title: docId, size: { width: 1280, height: 720 },
  theme: { background: '#ffffff', color: '#111111', accent: '#336699', fontFamily: 'sans-serif' },
  slides: slides.map((s, i) => ({ id: 's' + i, background: '#ffffff', transition: 'none', notes: '', ...s })), ...o,
})
const reopen = async (p) => {
  await p.reload()
  await p.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-topbar .ed-title'))
  await p.locator('.ed-recover').waitFor()
}
const retitle = async (p, title) => {
  await p.locator('.ed-topbar .ed-title').fill(title)
  await p.locator('.ed-topbar .ed-title').press('Enter')
  await p.waitForFunction((t) => window.bento.doc.title === t, title)
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  console.log('a save the user dismisses\n')
  {
    const { ctx, p, errors } = await open(true)
    ok(await p.evaluate(() => typeof window.showSaveFilePicker === 'function'), 'this browser has a save picker (left unanswered, the save is cancelled)')
    const MARK = 'Cancelled save ' + Date.now()
    await retitle(p, MARK)
    await p.waitForTimeout(300) // well inside the 2.5 s debounce
    await p.keyboard.press(SAVE)
    await p.waitForTimeout(500)
    await p.keyboard.press('Escape') // nobody picks a file
    await p.waitForTimeout(4000) // past the debounce
    const hits = await stores(p, MARK)
    ok(hits.includes('recovery'), `the edit is in the recovery store after the dismissed save (${hits.join(', ') || 'nowhere'})`)
    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }

  console.log('\na save that succeeds\n')
  {
    const { ctx, p, errors } = await open(false)
    const MARK = 'Saved deck ' + Date.now()
    await retitle(p, MARK)
    const dl = p.waitForEvent('download', { timeout: 15000 }).catch(() => null)
    await p.keyboard.press(SAVE)
    ok(!!(await dl), 'the save went through (a download: this browser cannot write in place)')
    await p.waitForTimeout(1200) // the deferred checkpoint runs when idle, at most 200 ms later
    const hits = await stores(p, MARK)
    ok(hits.includes('recovery') && hits.includes('versions'), `the save recorded a recovery baseline and a version (${hits.join(', ') || 'nowhere'})`)
    // The packaged history dialog must load only the chosen version by key.
    await retitle(p, MARK + ' changed')
    await p.evaluate(() => {
      window.versionGets = 0
      const native = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function(...args) {
        if (this.name === 'versions') window.versionGets++
        return native.apply(this, args)
      }
    })
    await p.locator('.ed-file [aria-haspopup="menu"]').first().click()
    await p.locator('.ed-file-menu [data-cmd="version-history"]').click()
    const row = p.locator('.ed-version-row').first()
    await row.waitFor()
    ok(await p.evaluate(() => window.versionGets === 0), 'opening version history does not fetch a selected body')
    await row.click()
    await p.waitForFunction(title => window.bento.doc.title === title, MARK)
    ok(await p.evaluate(() => window.versionGets === 1), 'restore fetches exactly one selected version by key')

    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }

  console.log('\nlarge content of the author\'s own\n')
  {
    const NOTE = 70_000, VIDEO = 33 * 1024 * 1024
    const { ctx, p, errors } = await open(false, deck('large-own', [
      { elements: [text('t', 'first')], notes: 'n'.repeat(NOTE) },
      { elements: [text('long', 'w'.repeat(NOTE)), box('media', 'v', { kind: 'video', src: 'asset:clip', controls: true })] },
    ], { assets: { clip: 'data:video/mp4;base64,' + 'A'.repeat(VIDEO) } }))
    const sizes = (d) => [d.slides[0].notes?.length, d.slides[1]?.elements.map((e) => e.html?.length ?? e.type).join(), Object.values(d.assets ?? {}).map((a) => a.length).join()].join(' / ')
    const held = async () => sizes(await p.evaluate(() => window.bento.doc))
    const whole = `${NOTE} / ${NOTE},media / ${VIDEO + 22}`
    const EDIT = 'Edited ' + Date.now()
    await retitle(p, EDIT)
    await p.waitForTimeout(6000)
    await reopen(p)
    ok(await p.evaluate(() => window.bento.doc.title) === 'large-own', 'the file reopens without the unsaved edit, and Restore is offered')
    await p.locator('.ed-recover button', { hasText: /^Restore/ }).click()
    await p.waitForFunction((t) => window.bento.doc.title === t, EDIT)
    ok(await held() === whole, `Restore keeps the long notes, the long text and the video (${await held()})`)
    ok(await p.locator('dialog[open]').count() === 0, 'nothing was left out, so nothing is asked')
    const dl = p.waitForEvent('download', { timeout: 30000 })
    await p.keyboard.press(SAVE)
    const saved = /<script\b[^>]*\bid="bento-doc"[^>]*>([\s\S]*?)<\/script/.exec(readFileSync(await (await dl).path(), 'utf8'))
    ok(!!saved && sizes(JSON.parse(saved[1])) === whole, 'and the saved file holds them')
    await p.locator('.ed-canvas-wrap').click({ position: { x: 4, y: 4 } })
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    ok(await p.evaluate(() => window.bento.doc.title) === 'large-own' && await held() === whole, 'undo gives the opened deck back, complete')
    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }

  console.log('\na copy with a part that cannot be restored\n')
  {
    const { ctx, p, errors } = await open(false, deck('part-lost', [{ elements: [text('t', 'first')] }, { elements: [text('u', 'second'), shape('s', '#336699')] }]))
    const EDIT = 'Edited ' + Date.now()
    await retitle(p, EDIT)
    await p.waitForTimeout(3500)
    // damage one shape in the stored copy; the version timeline keeps no trace of it
    await p.evaluate(async () => {
      const db = await new Promise((res) => { const r = indexedDB.open('bento-slides-autosave'); r.onsuccess = () => res(r.result) })
      const t = db.transaction(['recovery', 'versions'], 'readwrite')
      const s = t.objectStore('recovery')
      s.get('part-lost').onsuccess = (e) => { const v = e.target.result; v.json = v.json.replace('#336699","stroke', 'MARK(1);","stroke'); s.put(v) }
      t.objectStore('versions').clear()
      await new Promise((res) => { t.oncomplete = res })
      db.close()
    })
    await reopen(p)
    const restore = p.locator('.ed-recover button', { hasText: /^Restore/ })
    const dialog = p.locator('dialog.ed-restore-loss')
    const asked = () => dialog.waitFor({ timeout: 5000 }).then(() => true, () => false)
    await restore.click()
    ok(await asked(), 'Restore asks first')
    const said = await dialog.innerText({ timeout: 100 }).catch(() => '')
    ok(/Slide 2: Shape/.test(said) && /Version history/.test(said), `and names what would be left out (${JSON.stringify(said)})`)
    ok(await p.evaluate(() => window.bento.doc.title) === 'part-lost', 'the open deck is untouched while it asks')
    if (said) {
      await p.keyboard.press('Escape')
      ok(await dialog.count() === 0 && await p.evaluate(() => window.bento.doc.title) === 'part-lost' && await restore.isVisible(), 'Escape restores nothing and keeps the offer')
      await restore.click()
      await dialog.locator('button.ok').click()
      await p.waitForFunction((t) => window.bento.doc.title === t, EDIT)
      const els = await p.evaluate(() => window.bento.doc.slides[1].elements.map((e) => e.id).join())
      ok(els === 'u', `going on restores the rest (${els})`)
    }
    await p.waitForTimeout(3500) // the restore's own auto-save writes over the recovery copy
    const hits = await stores(p, 'MARK(1)')
    ok(hits.includes('versions'), `the complete copy is still in Version history (${hits.join(', ') || 'nowhere'})`)
    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
