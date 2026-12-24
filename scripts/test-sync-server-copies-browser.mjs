#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/**
 * What happens to the OTHER copies of a document when a sync server is chosen,
 * in the built apps, in a real browser.
 *
 *   PLAYWRIGHT_MODULE=…/playwright/index.mjs node scripts/test-sync-server-copies-browser.mjs
 *
 * Needs dist-single of slides, dash, spaces and type; an app that is not built
 * is skipped and named (all four must be there in CI: BENTO_REQUIRE_ALL=1).
 *
 * dash: two people edit cells in their own copies, save with ⌘S and close, and
 * give the reopened files the same server: each gets the other's cells. The
 * same after dash's automatic save to the file. A workbook saved by a version
 * that kept no edit history is told to send new copies. Live together, "Start
 * from scratch" and its undo reach the other person, and undoing a reply leaves
 * the replies of others.
 * Each app: a file that arrived without credentials says that copies of it do
 * not meet; the dialog warns about a second window; a view-only copy without a
 * server does not claim to follow a session.
 * The same for a file whose server was set and sharing stopped before its first
 * save; and changes restored after a crash say that the move to another server
 * was not in the file.
 * slides: a duplicate of a deck that is not live is not live.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { relayWorld } = await import(join(ROOT, 'scripts/lib/relay-route.mjs'))

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(100) } return null }

const SERVER = 'ws://192.168.1.20:8787'
const APPS = {
  slides: { title: '.ed-title', shell: 'slides/dist-single/Bento_Slides.bento.html', share: '.ed-btn-share', panel: '.ed-share-pop' },
  dash: { title: '.dx-title', shell: 'dash/dist-single/Bento_Dash.bento.html', share: '.dx-share', panel: '.dx-share-pop' },
  spaces: { title: '.sp-doctitle', shell: 'spaces/dist-single/Bento_Spaces.bento.html', share: '.sp-live', panel: '.sp-people' },
  type: { title: '#doctitle', shell: 'type/dist-single/Bento_Type.bento.html', share: '.tc-share-btn', panel: '.tc-pop' },
}
const relay = relayWorld({ origin: SERVER })
const dir = mkdtempSync(join(tmpdir(), 'bento-sync-copies-'))
const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })

let serial = 0
const DOC = /(<script[^>]*\bid="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/
const docOf = (file) => JSON.parse(readFileSync(file, 'utf8').match(DOC)[2])
const fileWith = (app, doc) => {
  const file = join(dir, `${++serial}.bento.html`)
  writeFileSync(file, readFileSync(join(ROOT, app.shell), 'utf8').replace(DOC, (_, a, _b, z) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + z))
  return file
}
/** A person on a computer of their own. `disk` keeps what an in-place save wrote. */
async function open(file, tag, { disk = false } = {}) {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1500, height: 950 }, locale: 'en-US' })
  await ctx.addInitScript((disk) => {
    try { localStorage.setItem('bento-auto-check', 'off') } catch { /* no storage */ }
    if (!disk) { delete window.showSaveFilePicker; return } // saves download
    window.__disk = []
    window.showSaveFilePicker = async () => ({
      kind: 'file', name: 'saved.bento.html', queryPermission: async () => 'granted', requestPermission: async () => 'granted',
      getFile: async () => new File([window.__disk.at(-1) ?? ''], 'saved.bento.html', { lastModified: window.__disk.length }),
      createWritable: async () => { let all = ''; return { write: async (d) => { all += typeof d === 'string' ? d : await new Response(d).text() }, close: async () => { window.__disk.push(all) }, abort: async () => {} } },
    })
  }, disk)
  await ctx.route(/^https?:/, (r) => r.abort())
  await relay.attach(ctx, tag)
  await relay.attachBlobs(ctx, tag)
  return start(ctx, file)
}
async function start(ctx, file) {
  const p = await ctx.newPage()
  p.on('dialog', (d) => void d.accept())
  await p.goto(pathToFileURL(file).href)
  await p.waitForFunction(() => !!window.bento?.doc?.collab?.room, null, { timeout: 20000 })
  return p
}
const close = (p) => p.context().close()
async function save(p) {
  const dl = p.waitForEvent('download', { timeout: 15000 })
  await p.evaluate(() => document.activeElement?.blur?.())
  await p.keyboard.press('Control+s')
  const file = join(dir, `${++serial}.bento.html`)
  await (await dl).saveAs(file)
  return file
}
async function panel(p, app) {
  const x = p.locator(app.panel).first()
  if (!await x.isVisible().catch(() => false)) await p.locator(app.share).first().click()
  await x.locator('[data-share="server"]').waitFor({ timeout: 5000 })
  return x
}
const dialog = async (p, app) => { await (await panel(p, app)).locator('[data-share="server"]').click(); return p.locator('.bkd-card') }
async function setServer(p, app) {
  const d = await dialog(p, app)
  await d.locator('input').fill(SERVER)
  await d.locator('input').press('Enter')
  return until(async () => !(await d.count()))
}

try {
  for (const [name, app] of Object.entries(APPS)) {
    console.log(`\n${name}`)
    if (!existsSync(join(ROOT, app.shell))) {
      if (process.env.BENTO_REQUIRE_ALL) ok(false, `${app.shell} is not built`)
      else console.log(`  skipped: ${app.shell} is not built`)
      continue
    }
    const fresh = await open(join(ROOT, app.shell), name)
    ok(!/Copies|another window|sharing keys/.test(await (await dialog(fresh, app)).innerText()), 'a new document is not told about copies it cannot have')
    await fresh.keyboard.press('Escape')
    const first = await save(fresh)
    await close(fresh)
    const doc = docOf(first)

    const saved = await open(first, name)
    const said = await (await dialog(saved, app)).innerText()
    ok(/everyone enters the same address/.test(said) && /open in another window, close that window first/.test(said), 'a saved one is, and about a second window that would put the old server back')
    await close(saved)

    {
      let p = await open(first, name)
      await setServer(p, app)
      await (await panel(p, app)).getByText('Stop sharing', { exact: true }).click()
      await until(() => p.evaluate(() => window.bento.doc.collab.on === false))
      await p.keyboard.press('Escape')
      const stopped = docOf(await save(p))
      await close(p)
      ok(stopped.collab.on === false && !!stopped.collab.sync, 'saved with sharing stopped, a file keeps the history that merging needs')
      delete stopped.collab.sync // as saved by an earlier version
      p = await open(fileWith(app, stopped), name)
      const why = await (await dialog(p, app)).innerText()
      ok(/without the record that merging needs.*Send everyone a new copy/s.test(why) && !/everyone enters the same address/.test(why), 'one saved without it says to send new copies')
      await p.keyboard.press('Escape')
      const resaved = docOf(await save(p))
      ok(!!resaved.collab.sync?.untracked, 'the next save keeps a history, and remembers that')
      await close(p)
    }
    {
      const p = await open(first, name)
      await setServer(p, app)
      await p.keyboard.press('Escape')
      await p.locator(app.title).first().fill('After the move')
      await p.evaluate(() => document.activeElement.blur())
      await sleep(4500) // the crash-recovery copy
      const ctx = p.context()
      await p.close()
      const again = await start(ctx, first)
      const n = relay.log.sockets.length
      await again.getByRole('button', { name: 'Restore', exact: true }).first().click({ timeout: 8000 })
      const card = again.locator('.bkd-card')
      await card.waitFor({ timeout: 4000 }).catch(() => {})
      const note = await card.count() ? await card.innerText() : ''
      ok(/was changed on this computer, but the change was not saved/.test(note) && /still has no server/.test(note), `restoring what was written after an unsaved move says so (${note.replace(/\s+/g, ' ').slice(0, 90)})`)
      ok(await again.evaluate(() => window.bento.doc.title) === 'After the move' && await again.evaluate(() => window.bento.doc.collab.room[0]) === '/' && relay.log.sockets.length === n, 'the changes are back, the address is not, and nothing is called')
      const kept = await again.evaluate(async () => {
        const all = { ...localStorage }
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise((ok) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result) })
          for (const s of db.objectStoreNames) all[`${name}/${s}`] = await new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result) })
          db.close()
        }
        return JSON.stringify(all)
      })
      ok(kept.includes('bento-moved-') && !kept.includes('192.168.1.20'), 'the browser kept no address')
      if (note) {
        await card.getByRole('button', { name: 'Set server…' }).click()
        ok(await until(async () => await again.locator('.bkd-card input').inputValue() === ''), 'and the server can be set from there')
      }
      await close(again)
    }

    const { collab, ...bare } = doc
    const keyless = await open(fileWith(app, bare), name)
    const told = await (await dialog(keyless, app)).innerText()
    ok(/had no sharing keys.*send everyone a new copy/s.test(told) && !/everyone enters the same address/.test(told), 'a file that arrived without credentials says that its copies cannot meet')
    await close(keyless)

    const { ownerPriv: _o, sync: _s, invite: _i, ...read } = collab
    const viewer = await open(fileWith(app, { ...doc, ...(name !== 'slides' && { readonly: true }), collab: { ...read, role: 'reader' } }), name)
    const text = await (await panel(viewer, app)).innerText()
    ok(/view-only copy\. To follow the live session, set the server/.test(text) && !/it follows the live session/.test(await viewer.evaluate(() => document.body.innerText)), 'a view-only copy with no server says how to follow, not that it does')
    await setServer(viewer, app)
    ok(/it follows the live session/.test(await (await panel(viewer, app)).innerText()), 'and with one, that it does')
    await close(viewer)

    if (name === 'slides') {
      const d = structuredClone(doc)
      d.collab.room = SERVER + d.collab.room; d.collab.on = false
      const p = await open(fileWith(app, d), 'stopped')
      const n = relay.log.sockets.length
      const copy = p.waitForEvent('download', { timeout: 8000 }).catch(() => null)
      await p.evaluate(() => document.querySelector('.ed-split-caret').click())
      await p.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Duplicate as new deck'))?.click())
      const made = await copy
      ok(await until(() => p.evaluate((id) => window.bento.doc.docId !== id, d.docId)), 'a deck with sharing stopped is duplicated')
      await sleep(700)
      ok(await p.evaluate(() => window.bento.doc.collab.on) === false && relay.log.sockets.length === n, `and the duplicate is not live (${relay.log.sockets.length - n} sockets)`)
      const f = join(dir, 'duplicate.bento.html')
      await made?.saveAs(f)
      const { sync } = made ? docOf(f).collab : {}
      ok(!!sync && !sync.untracked, 'its file holds the history that merging needs')
      await close(p)
    }

    if (name === 'dash') {
      const cells = (p, c) => p.evaluate((c) => window.bento.commit({ op: 'setCanvasCells', sheet: 'pad', cells: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { v }])) }), c)
      const has = (p) => p.evaluate(() => { const c = window.bento.doc.sheets.find((s) => s.id === 'pad').cells; return ['B1', 'C1', 'D1'].map((k) => c[k]?.v).join() })
      const meet = async (fa, fb, what) => {
        const a = await open(fa, 'A'), b = await open(fb, 'B')
        ok(await setServer(a, app) && await setServer(b, app), `${what}: both enter the same address`)
        const want = 'new B,from A,new A'
        await until(async () => await has(a) === want && await has(b) === want)
        ok(await has(a) === want && await has(b) === want, `and each has what the other wrote (A ${await has(a)} / B ${await has(b)})`)
        await close(a); await close(b)
      }
      const withPad = (doc) => ({ ...doc, sheets: [...doc.sheets, { id: 'pad', name: 'pad', kind: 'canvas', cells: { C1: { v: 'old' } } }] })
      const other = async (start) => { const b = await open(start, 'B'); await cells(b, { B1: 'new B' }); const f = await save(b); await close(b); return f }
      const sent = withPad(doc)
      let start = fileWith(app, sent)
      let a = await open(start, 'A')
      await cells(a, { C1: 'from A', D1: 'new A' })
      const byHand = await save(a)
      await close(a)
      await meet(byHand, await other(start), 'edited, saved with ⌘S and closed')

      // another workbook, so that the room does not hold the edits already
      const second = await open(join(ROOT, app.shell), 'A')
      start = fileWith(app, withPad(docOf(await save(second))))
      await close(second)
      a = await open(start, 'A', { disk: true })
      await a.keyboard.press('Control+s')
      await until(() => a.evaluate(() => window.__disk.length === 1))
      await cells(a, { C1: 'from A', D1: 'new A' })
      ok(await until(() => a.evaluate(() => window.__disk.length > 1), 8000), 'dash writes later edits to the file on its own')
      const auto = join(dir, 'auto.bento.html')
      writeFileSync(auto, await a.evaluate(() => window.__disk.at(-1)))
      await close(a)
      await meet(auto, await other(start), 'edited and saved automatically')

      // live together, in a workbook of their own
      const third = await open(join(ROOT, app.shell), 'A')
      await setServer(third, app)
      await third.keyboard.press('Escape')
      start = await save(third)
      await close(third)
      a = await open(start, 'A')
      const b = await open(start, 'B')
      const errors = []
      for (const [who, p] of [['A', a], ['B', b]]) p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`))
      const sheets = (p) => p.evaluate(() => JSON.stringify(window.bento.doc.sheets))
      const same = (...ps) => until(async () => new Set(await Promise.all(ps.map(sheets))).size === 1, 5000)
      const ids = (p) => p.evaluate(() => window.bento.doc.sheets.map((s) => s.id).join())
      const was = await sheets(a), wasIds = await ids(a)
      await until(() => b.evaluate(() => /2|connected/i.test(document.querySelector('.dx-share')?.textContent ?? '')), 3000)
      await a.locator('.dxs-caret').click()
      await a.locator('.dxs-item', { hasText: 'Start from scratch…' }).click()
      ok(await until(async () => await ids(a) !== wasIds && await ids(b) === await ids(a)) && await same(a, b), `"Start from scratch" reaches the other person (${await ids(b)})`)
      ok(await b.evaluate(() => [...document.querySelectorAll('.dg-row .dg-cell[data-ci]')].filter((c) => c.textContent.trim()).length === 0), 'whose screen shows the blank sheet')
      const late = await open(start, 'late')
      ok(await until(async () => await ids(late) === await ids(a)) && await same(a, late), 'and someone who opens their copy later')
      await close(late)
      await a.keyboard.press('Control+z')
      ok(await until(async () => await ids(a) === wasIds) && await sheets(a) === was, 'undo brings the whole workbook back')
      ok(await same(a, b), `for the other person too (${await ids(b)})`)
      await a.keyboard.press('Control+y')
      ok(await until(async () => await ids(a) !== wasIds) && await same(a, b), 'and redo clears both')
      await a.keyboard.press('Control+z')
      await same(a, b)

      const table = (p) => p.evaluate(() => window.bento.doc.sheets.find((s) => s.kind === 'table').id)
      const thread = { id: 'th', anchor: { kind: 'sheet' }, author: 'A', at: '2026-01-01T00:00:00Z', text: 'here' }
      const write = (p, sheet, comment) => p.evaluate(([sheet, comment]) => window.bento.commit({ op: 'setComment', sheet, id: 'th', comment }), [sheet, comment])
      const now = (p) => p.evaluate(() => { const c = window.bento.doc.sheets.flatMap((s) => s.comments ?? []).find((c) => c.id === 'th'); return c ? [c.resolved ? 'resolved' : 'open', ...(c.replies ?? []).map((r) => r.text)].join() : 'none' })
      const reply = async (p, sheet, text, at) => {
        const c = await p.evaluate(() => window.bento.doc.sheets.flatMap((s) => s.comments ?? []).find((c) => c.id === 'th'))
        await write(p, sheet, { ...c, replies: [...(c.replies ?? []), { id: `r${text}`, author: text, at, text }] })
      }
      const both = (want) => until(async () => await now(a) === want && await now(b) === want)
      const sheet = await table(a)
      await write(a, sheet, thread)
      await both('open')
      await reply(a, sheet, 'ra', '2026-01-01T00:01:00Z')
      await both('open,ra')
      await reply(b, sheet, 'rb', '2026-01-01T00:02:00Z')
      await both('open,ra,rb')
      await a.keyboard.press('Control+z')
      ok(await both('open,rb'), `undoing your reply leaves the reply of someone else (A ${await now(a)} / B ${await now(b)})`)
      await a.keyboard.press('Control+y')
      ok(await both('open,ra,rb'), `and redo puts it back in its place (${await now(b)})`)
      ok(!errors.length, `no page errors (${errors.join(' | ')})`)
      await close(a); await close(b)

      const before = structuredClone(sent); delete before.collab.sync
      const old = await open(fileWith(app, before), 'old')
      const why = await (await dialog(old, app)).innerText()
      ok(/without the record that merging needs.*Send everyone a new copy/s.test(why) && !/everyone enters the same address/.test(why), 'a workbook saved by an earlier version says to send new copies')
      await close(old)
    }
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
