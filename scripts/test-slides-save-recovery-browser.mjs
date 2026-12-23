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
//      file, and one press of undo gives the opened deck back. Cut on the text
//      box, which is too long to paste, leaves it there and says so;
//   4. a copy with a part the gate refuses: Restore first names that part and
//      changes nothing; Cancel leaves deck and offer; going on restores the
//      rest, and the complete copy is in Version history;
//   5. the same in a sandboxed host frame, where Version history cannot keep a
//      copy and a download fails without a word: the complete copy travels
//      inside the recovery copy beside the current work, so neither costs the
//      other, also when the edit comes before the banner is answered. It ends
//      with a save that reached a file, not with a download. Where it cannot be
//      kept, Restore says so. In an ordinary browser an edit made before the
//      answer puts the offered copy in Version history, and it is put back when
//      newer versions push it out, at a save or at the press of Restore. Once the
//      copy came back whole, or the author kept the file, it is held no longer;
//   6. a planted copy that makes the gate throw does not cost the offer;
//   7. Version history, full: pressing an old entry with a part the gate refuses,
//      then Cancel, changes nothing in it, however often. Going on puts that
//      version among the newer ones before the restore.
// Mutation: cancel the timer at the start of save() again and 1 goes red.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
  writeFileSync(file, doc ? withDoc(doc) : shell)
  await p.goto('file://' + file)
  await p.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-topbar .ed-title'))
  await p.waitForTimeout(400)
  return { ctx, p, errors }
}
// a deck of our own: the shell with its document block replaced
const withDoc = (doc) => shell.replace(/(<script\b[^>]*\bid="bento-doc"[^>]*>)[\s\S]*?(<\/script)/, (_, a, b) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + b)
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
      { elements: [text('long', 'w'.repeat(NOTE)), box('media', 'v', { x: 800, kind: 'video', src: 'asset:clip', controls: true })] },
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
    // a text box too long to paste is not cut away: it would be gone
    await p.locator('.ed-sidebar .ed-thumb').nth(1).click()
    const at = await p.locator('.ed-stage-scale [data-el-id="long"]').boundingBox()
    await p.mouse.click(at.x + 20, at.y + 20, { button: 'right' })
    await p.getByText('Cut', { exact: true }).first().click()
    await p.waitForTimeout(400)
    const told = await p.locator('.ed-toast').allTextContents()
    ok(await held() === whole && /too much/.test(told.join()), `Cut on the long text says it is too much, and leaves it (${JSON.stringify(told)})`)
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
    // an edit while the offer is unanswered: its auto-save writes over the recovery copy
    await retitle(p, 'typed first')
    await p.waitForTimeout(3500)
    const early = await stores(p, 'MARK(1)')
    ok(early.includes('versions') && (await stores(p, 'typed first')).includes('recovery'), `an edit before the answer moves the offered copy to Version history (${early.join(', ') || 'nowhere'})`)
    // what 20 newer versions do to it
    const pushOut = () => p.evaluate(async () => {
      const db = await new Promise((res) => { const r = indexedDB.open('bento-slides-autosave'); r.onsuccess = () => res(r.result) })
      const t = db.transaction('versions', 'readwrite')
      t.objectStore('versions').clear()
      await new Promise((res) => { t.oncomplete = res })
      db.close()
    })
    await pushOut()
    await p.keyboard.press(SAVE)
    await p.waitForTimeout(1500)
    const again = await stores(p, 'MARK(1)')
    ok(again.includes('versions'), `pushed out of it while the offer stands, a save puts it back (${again.join(', ') || 'nowhere'})`)
    await pushOut()
    await retitle(p, 'part-lost')
    const restore = p.locator('.ed-recover button', { hasText: /^Restore/ })
    const dialog = p.locator('dialog.ed-restore-loss')
    const asked = () => dialog.waitFor({ timeout: 5000 }).then(() => true, () => false)
    await restore.click()
    ok(await asked(), 'Restore asks first')
    const said = await dialog.innerText({ timeout: 100 }).catch(() => '')
    ok(/Slide 2: Shape/.test(said) && /Version history keeps .* last 20 versions/.test(said), `and names what would be left out (${JSON.stringify(said)})`)
    const there = await stores(p, 'MARK(1)')
    ok(there.includes('versions'), `and it is there while the dialog says so, though it had been pushed out (${there.join(', ') || 'nowhere'})`)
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

  console.log('\nan old entry of a full Version history\n')
  {
    const { ctx, p, errors } = await open(false, deck('full-history', [{ elements: [text('t', 'first')] }]))
    const timeline = (fill) => p.evaluate(async (fill) => {
      const db = await new Promise((res) => { const r = indexedDB.open('bento-slides-autosave'); r.onsuccess = () => res(r.result) })
      const s = db.transaction('versions', 'readwrite').objectStore('versions')
      if (fill) s.clear()
      for (let i = 1; fill && i <= 20; i++) {
        const d = structuredClone(window.bento.doc)
        d.title = 'V' + i
        if (i === 5) d.slides[0].elements.push({ id: 'h', type: 'hologram', x: 1, y: 1, w: 1, h: 1 })
        s.add({ docId: d.docId, at: Date.now() - (21 - i) * 60000, title: d.title, json: JSON.stringify(d) })
      }
      const all = await new Promise((res) => { const r = s.getAll(); r.onsuccess = () => res(r.result) })
      db.close()
      return all.sort((a, b) => a.at - b.at).map((v) => JSON.parse(v.json).title).join(' ')
    }, fill)
    const full = await timeline(true)
    await p.locator('.ed-file [aria-haspopup="menu"]').first().click()
    await p.locator('.ed-file-menu [data-cmd="version-history"]').click()
    const fifth = p.locator('.ed-version-row').nth(15)
    const dialog = p.locator('dialog.ed-restore-loss')
    for (let i = 0; i < 3; i++) {
      await fifth.click()
      await dialog.locator('button.cancel').click()
    }
    const after = await timeline(false)
    ok(after === full, `three times Cancel, and all 20 versions are as they were (${after})`)
    await fifth.click()
    ok(/keeps the complete copy among the last 20/.test(await dialog.innerText()), 'the dialog says it is in Version history')
    await dialog.locator('button.ok').click()
    await p.waitForFunction(() => window.bento.doc.title === 'V5')
    const moved = (await timeline(false)).split(' ').slice(-10)
    ok(moved.filter((t) => t === 'V5').length >= 1, `going on restores the rest, with the complete version among the newer ones (${moved.join(' ')})`)
    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }

  console.log('\na copy planted to stall or break the check\n')
  {
    const { ctx, p, errors } = await open(false, deck('planted', [{ elements: [text('t', 'first')] }]))
    await p.evaluate(async () => {
      const d = structuredClone(window.bento.doc)
      d.title = 'planted title'
      d.theme['k'.repeat(30_000)] = Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => ['a' + i, [[1]]]))
      d.theme.brand = { logo: 'data:image/png' + ';a=b'.repeat(3_000_000) + ';base64,AA' }
      const db = await new Promise((res) => { const r = indexedDB.open('bento-slides-autosave'); r.onsuccess = () => res(r.result) })
      const t = db.transaction('recovery', 'readwrite')
      t.objectStore('recovery').put({ docId: 'planted', at: Date.now(), title: 'x', json: JSON.stringify(d) })
      await new Promise((res) => { t.oncomplete = res })
      db.close()
    })
    await p.reload()
    const button = p.locator('.ed-recover button', { hasText: /^Restore/ })
    const offered = await button.waitFor({ timeout: 20000 }).then(() => true, () => false)
    ok(offered, 'the deck opens and the copy is offered')
    if (offered) {
      await button.click()
      await p.locator('dialog.ed-restore-loss button.ok').click()
      ok(await p.waitForFunction(() => window.bento.doc.title === 'planted title', null, { timeout: 20000 }).then(() => true, () => false), 'and what is sound in it can be restored')
    }
    ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
    await ctx.close()
  }

  console.log('\na part that cannot be restored, in a host frame that can keep only the recovery copy\n')
  {
    // home/web's frame (library.ts): its sandbox, and its per-document store
    const root = fileURLToPath(new URL('..', import.meta.url))
    const entry = join(dir, 'host.ts'), out = join(dir, 'host.js')
    writeFileSync(entry, `export * from ${JSON.stringify(join(root, 'kernel/src/docstoreport.ts'))}`)
    execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--global-name=H', '--log-level=error', '--outfile=' + out])
    const doc = deck('hosted', [{ elements: [text('t', 'first')] }])
    const kept = structuredClone(doc)
    kept.slides[0].elements.push(text('u', 'unsaved'), { ...text('n', 'ONLY COPY'), type: 'hologram' })
    const whole = structuredClone(kept) // nothing in this one is refused
    whole.slides[0].elements.pop()
    const page = (cap, copy) => `<body style="margin:0"><script src="/host.js"></script><script>
      const mem = H.memoryBackend(), key = H.entryKey('e', 'recovery')
      const at = Date.now(), json = ${JSON.stringify(JSON.stringify(copy)).replace(/</g, '\\u003c')}
      mem.put(key, { docId: 'hosted', bytes: new TextEncoder().encode(JSON.stringify({ docId: 'hosted', at, title: 'x', json })) })
      window.stored = async () => { const r = await mem.get(key); return r ? new TextDecoder().decode(r.bytes) : '' }
      addEventListener('message', (e) => { if (e.data === 'store') H.serveDocStore(e.ports[0], { entry: 'e', docId: 'hosted', backend: mem, limits: { maxBytes: { recovery: ${cap || 32 * 1024 * 1024} } } }) })
    </script><iframe sandbox="allow-scripts allow-popups allow-modals" src="/deck${copy === whole ? '?newer' : ''}" style="border:0;width:1280px;height:840px"></iframe>`
    const srv = createServer((q, r) => {
      r.writeHead(200, { 'Content-Type': q.url === '/host.js' ? 'text/javascript' : 'text/html; charset=utf-8' })
      r.end(q.url === '/host.js' ? readFileSync(out) : q.url === '/deck' ? withDoc(doc)
        : q.url === '/deck?newer' ? withDoc({ ...doc, modified: '2099-01-01T00:00:00.000Z' }) : q.url === '/?whole' ? page(0, whole) : page(Number(q.url.slice(2)), kept))
    })
    await new Promise((res) => srv.listen(0, '127.0.0.1', res))
    const hosted = async (canWrite, cap = 0) => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
      await ctx.addInitScript((write) => {
        if (top === self) return
        const c = new MessageChannel()
        parent.postMessage('store', '*', [c.port1])
        Object.defineProperty(window, '__bentoDocStore', { value: { v: 1, take: () => c.port2 } })
        // the host's save: a handle that takes the bytes; without one, a download the frame drops
        if (write) window.showSaveFilePicker = async (o) => ({ kind: 'file', name: o?.suggestedName ?? 'a.bento.html', createWritable: async () => ({ write: async () => {}, close: async () => {} }) })
        else delete window.showSaveFilePicker
      }, canWrite)
      const p = await ctx.newPage()
      const errors = []
      p.on('pageerror', (e) => errors.push(e.message))
      await p.goto(`http://127.0.0.1:${srv.address().port}/?${cap || ''}`)
      const f = p.frameLocator('iframe')
      await f.locator('.ed-recover').waitFor()
      const title = async (s) => { await f.locator('.ed-topbar .ed-title').fill(s); await f.locator('.ed-topbar .ed-title').press('Enter') }
      const stored = () => p.evaluate(() => window.stored())
      const restore = async () => {
        await f.locator('.ed-recover button', { hasText: /^Restore/ }).click()
        const dialog = f.locator('dialog.ed-restore-loss')
        await dialog.waitFor({ timeout: 5000 }).catch(() => {})
        const said = await dialog.innerText({ timeout: 100 }).catch(() => '')
        if (said) await dialog.locator('button.ok').click()
        await f.locator('.ed-stage-scale [data-el-id="u"]').waitFor()
        return said
      }
      return { ctx, p, f, errors, title, stored, restore }
    }
    const PROMISE = /keeps the complete copy until you save/
    try {
      {
        const { ctx, p, f, errors, title, stored, restore } = await hosted(true)
        const said = await restore()
        ok(PROMISE.test(said) && !/download/.test(said), `Restore says how long the complete copy is kept, and promises no download (${JSON.stringify(said)})`)
        await title('after restore')
        await p.waitForTimeout(3500) // past the auto-save
        const now = await stored()
        ok(now.includes('ONLY COPY') && now.includes('after restore'), 'auto-save after the restore keeps the complete copy AND the work since')
        await f.locator('.ed-file [aria-haspopup="menu"]').first().click()
        await f.locator('.ed-file-menu [data-cmd="version-history"]').click()
        await f.locator('.ed-version-box').waitFor()
        const rows = await f.locator('.ed-version-row').count()
        ok(rows === 1, `the complete copy is listed in Version history (${rows})`)
        await p.keyboard.press('Escape')
        await p.keyboard.press(SAVE)
        await p.waitForTimeout(1200)
        const after = await stored()
        ok(after.includes('after restore') && !after.includes('ONLY COPY'), 'a save that reached a file ends it: the recovery copy is the saved deck, as ever')
        ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
        await ctx.close()
      }
      {
        // the banner is still up when the author edits, and the tab dies after the restore
        const { ctx, p, f, errors, title, stored, restore } = await hosted(false)
        await title('typed first')
        await p.waitForTimeout(3500)
        const now = await stored()
        ok(now.includes('ONLY COPY') && now.includes('typed first'), `an edit made while the offer is unanswered is backed up without costing the offered copy (${now.includes('ONLY COPY')}, ${now.includes('typed first')})`)
        ok(PROMISE.test(await restore()), 'and Restore then promises what is stored')
        await title('after restore')
        await p.waitForTimeout(3500)
        await p.keyboard.press(SAVE) // a download, which this frame drops without a word
        await p.waitForTimeout(1500)
        const later = await stored()
        ok(later.includes('ONLY COPY') && later.includes('after restore'), 'a save whose download may have been dropped does not end the promise')
        await p.frames()[1].evaluate(() => location.reload()).catch(() => {})
        await p.waitForTimeout(500)
        await f.locator('.ed-recover button', { hasText: /^Restore/ }).click()
        await f.locator('.ed-stage-scale [data-el-id="u"]').waitFor()
        ok(await f.locator('.ed-topbar .ed-title').inputValue() === 'after restore', 'after a crash the restored work and the edits since are offered back')
        await title('again')
        await p.waitForTimeout(3500)
        ok((await stored()).includes('ONLY COPY'), 'and the complete copy is still held')
        ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
        await ctx.close()
      }
      for (const [answer, keeps] of [['Restore anyway', 'unsaved'], ['Keep the file', 'typed first']]) {
        // held while the banner stood; answered, it only took room and was offered at every open
        const { ctx, p, f, errors, title, stored } = await hosted(false, 'whole')
        await title('typed first')
        await p.waitForTimeout(3500)
        const was = (await stored()).includes('heldCopies')
        await f.locator('.ed-recover button', { hasText: answer }).click()
        await p.waitForTimeout(3500)
        const now = await stored()
        ok(was && !now.includes('heldCopies') && now.includes(keeps), `"${answer}" ends the holding of a copy that lost nothing (held before: ${was}, after: ${now.includes('heldCopies')})`)
        ok(errors.length === 0, `no page error${errors.length ? ' — ' + errors[0] : ''}`)
        await ctx.close()
      }
      {
        // a host that will take nothing more: nothing can be kept, so nothing is promised
        const { ctx, p, restore } = await hosted(false, 200)
        const said = await restore()
        ok(/can’t be kept/.test(said) && !/keeps/.test(said), `where the copy cannot be kept, Restore says so (${JSON.stringify(said)})`)
        await ctx.close()
      }
    } finally { srv.close(); srv.closeAllConnections() }
  }
} finally {
  await browser.close()
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
