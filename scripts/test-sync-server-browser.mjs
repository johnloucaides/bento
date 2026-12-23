#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/**
 * Choosing a sync server, in the built apps, in a real browser.
 *
 *   PLAYWRIGHT_MODULE=…/playwright/index.mjs node scripts/test-sync-server-browser.mjs
 *
 * Needs dist-single of slides, dash, spaces and type; an app that is not built
 * is skipped and named (all four must be there in CI: BENTO_REQUIRE_ALL=1).
 * Every WebSocket is routed: the server at ws://192.168.1.20:8787 is the real
 * relay Room (lib/relay-route.mjs), anything else is closed and counted.
 *
 * Each app: a new document opened from disk dials nobody, not at start, not by
 * script, not after its first save, and not the address another local file left
 * in the shared localStorage; its Live panel says there is no server; asking to
 * share asks for the server first; a bad address is explained; a good one goes
 * live and is shown; closing the dialog gives up a server still being tried;
 * Reset access and "save as new" keep it. Then slides: a saved copy opened by someone else and a
 * late third one meet there with the picture, a server that does not answer
 * leaves the old address in place, and the last RELEASED slides shell opens a
 * document that has no server without dialling anything. And dash: a sheet
 * added by one person is there for someone who joins later, and undoing it
 * takes it away under a person who is looking at it.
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
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(100) } return null }

const SERVER = 'ws://192.168.1.20:8787'
const APPS = {
  slides: { shell: 'slides/dist-single/Bento_Slides.bento.html', share: '.ed-btn-share', panel: '.ed-share-pop', asNew: 'Duplicate as new deck' },
  dash: { shell: 'dash/dist-single/Bento_Dash.bento.html', share: '.dx-share', panel: '.dx-share-pop', asNew: 'Save as new workbook' },
  spaces: { shell: 'spaces/dist-single/Bento_Spaces.bento.html', share: '.sp-live', panel: '.sp-people' },
  type: { shell: 'type/dist-single/Bento_Type.bento.html', share: '.tc-share-btn', panel: '.tc-pop' },
}
const relay = relayWorld({ origin: SERVER })
const dir = mkdtempSync(join(tmpdir(), 'bento-sync-server-'))
const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })

async function open(url, tag) {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1500, height: 950 }, locale: 'en-US' })
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('bento-auto-check', 'off')
      localStorage.setItem('bento-sync-url', 'ws://planted.example:1')
    } catch { /* no storage */ }
    delete window.showSaveFilePicker // saves download, so the rig can take them
  })
  await ctx.route(/^https?:/, (r) => r.abort())
  await relay.attach(ctx, tag)
  await relay.attachBlobs(ctx, tag)
  const p = await ctx.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => void d.accept())
  await p.goto(url)
  await p.waitForFunction(() => !!window.bento?.doc?.docId, null, { timeout: 20000 })
  return { ctx, p, errors }
}
const dials = () => relay.log.sockets.length + relay.log.other.length + relay.log.refused.length

/** Open the panel, press the server button, enter an address. */
async function enter(p, app, address) {
  if (!await p.locator(`${app.panel} [data-share="server"]`).isVisible().catch(() => false)) await p.locator(app.share).first().click()
  await p.locator(`${app.panel} [data-share="server"]`).click()
  await p.locator('.bks-field input').fill(address)
  await p.locator('.bks-field input').press('Enter')
}
const room = (p) => p.evaluate(() => window.bento.doc.collab?.room ?? '')

try {
  for (const [name, app] of Object.entries(APPS)) {
    console.log(`\n${name}`)
    if (!existsSync(join(ROOT, app.shell))) {
      if (process.env.BENTO_REQUIRE_ALL) ok(false, `${app.shell} is not built`)
      else console.log(`  skipped: ${app.shell} is not built`)
      continue
    }
    const { ctx, p, errors } = await open(pathToFileURL(join(ROOT, app.shell)).href, name)
    const from = dials()
    await until(() => p.evaluate(() => !!window.bento.doc.collab?.room))
    const c = await p.evaluate(() => { const c = window.bento.doc.collab; return { room: c.room, on: c.on } })
    ok(/^\/d\/w/.test(c.room) && c.on === false, `a new document names no server and is off (${c.room.slice(0, 7)}…, on ${c.on})`)
    await p.evaluate(() => window.bento.sync?.share?.()) // slides and type have one
    // the first save is what makes a document live by default
    const dl = p.waitForEvent('download', { timeout: 15000 }).catch(() => null)
    await p.evaluate(() => { document.activeElement?.blur?.() })
    await p.keyboard.press('Control+s')
    const saved = await dl
    await sleep(700)
    ok(!!saved && dials() === from, `nothing is dialled at start, by script or after the first save (saved ${!!saved}, ${dials() - from} sockets)`)
    if (saved) {
      const file = join(dir, `${name}.bento.html`)
      await saved.saveAs(file)
      const again = await open(pathToFileURL(file).href, `${name}-again`)
      await sleep(700)
      ok(dials() === from, `nor when the saved file is opened again (${dials() - from} sockets)`)
      await again.ctx.close()
    }

    await p.locator(app.share).first().click()
    const panel = p.locator(app.panel).first()
    const text = await panel.innerText()
    ok(/Not live — no sync server is set/.test(text) && /No server set/.test(text) && /Set server…/.test(text), 'the Live panel says that there is no server, and offers to set one')
    await panel.getByRole('button', { name: /Go live/ }).click()
    const dlg = p.locator('.bkd-card')
    ok(await dlg.isVisible() && dials() === from, 'Go live asks for the server first')
    const input = dlg.locator('input')
    ok(await input.inputValue() === '' && !(await dlg.innerText()).includes('planted'), 'the field is empty: nothing is offered from storage')
    await input.fill('ws://sync.example.com')
    await dlg.getByRole('button', { name: 'Connect' }).click()
    const why = await dlg.locator('.bks-say').innerText()
    ok(/wss:\/\//.test(why) && dials() === from, `an unencrypted address outside the network is refused with the reason ("${why.slice(0, 60)}…")`)
    if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, `${name}-dialog.png`) })
    await input.fill('192.168.1.20:8787')
    await dlg.getByRole('button', { name: 'Connect' }).click()
    ok(await until(async () => !(await dlg.count()) && relay.open().some((s) => s.tag === name)), 'the right address closes the dialog and goes live')
    ok((await room(p)).startsWith(`${SERVER}/d/w`), 'and the document holds it')
    if (!await panel.isVisible()) await p.locator(app.share).first().click()
    await sleep(150)
    const live = await p.locator(app.panel).first().innerText()
    ok(live.includes(SERVER) && /Change…/.test(live) && /Stop sharing/.test(live), 'the panel shows which server is in use')
    if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, `${name}-panel.png`) })
    await p.keyboard.press('Escape')

    // nothing answers at .99: the dialog is closed while it is still being tried
    await enter(p, app, '192.168.1.99:8787')
    const told = await dlg.innerText()
    ok(!/Nothing is sent until/.test(told) && /Copies you have sent keep the address/.test(told), 'a live document is not told that nothing is sent yet')
    await p.keyboard.press('Escape')
    await until(async () => relay.log.other.length > 0, 2000)
    const tried = relay.log.other.length
    ok((await room(p)).startsWith(`${SERVER}/d/w`) && await p.evaluate(() => window.bento.doc.collab.on) === true, 'a server that has not answered is not in the document')
    await sleep(2500) // the first retry would come after 0.8 s
    ok(relay.log.other.length === tried && relay.open().some((s) => s.tag === name), 'closing the dialog gives it up, and the document stays live where it was')
    relay.log.other.length = 0

    // both make new credentials; neither changes the server the person chose
    let was = await room(p)
    if (!await p.locator(app.panel).first().isVisible()) await p.locator(app.share).first().click()
    await p.locator(app.panel).first().getByRole('button', { name: /Reset access/ }).click()
    const sure = p.locator('[role="dialog"] button, [role="alertdialog"] button, dialog button').filter({ hasText: /^Reset access/ })
    if (await until(() => sure.count(), 1500)) await sure.first().click()
    ok(await until(async () => await room(p) !== was) && (await room(p)).startsWith(`${SERVER}/d/w`), 'Reset access changes the room and keeps the server')
    if (app.asNew) {
      was = await room(p)
      const id = await p.evaluate(() => window.bento.doc.docId)
      const copy = p.waitForEvent('download', { timeout: 8000 }).catch(() => null)
      await p.evaluate(() => document.querySelector('.dxs-caret, .ed-split-caret').click()) // the Save menu
      await p.evaluate((label) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(label))?.click(), app.asNew)
      ok(await until(() => p.evaluate((id) => window.bento.doc.docId !== id, id)) && await room(p) !== was && (await room(p)).startsWith(`${SERVER}/d/w`), `"${app.asNew}…" gets its own room on the same server`)
      await copy
    }
    ok(errors.length === 0, `no page errors (${JSON.stringify(errors)})`)
    ok(relay.log.other.length === 0, `no socket ever went anywhere else (${JSON.stringify(relay.log.other)})`)

    if (name === 'slides') {
      console.log('\nslides: other copies')
      const pic = `data:image/png;base64,${Buffer.from(new Uint8Array(150 * 1024).map((_, i) => (i * 37 + (i >> 7)) & 255)).toString('base64')}`
      const file = join(dir, 'copy.bento.html')
      writeFileSync(file, await p.evaluate(() => window.bento.serialize()))
      const b = await open(pathToFileURL(file).href, 'b')
      ok(await until(() => p.evaluate(() => window.bento.sync.peers().length === 1)), 'a copy opened by someone else joins on its own')
      await p.evaluate((pic) => { const d = JSON.parse(JSON.stringify(window.bento.doc)); d.title = 'From A'; (d.assets ??= {}).pic = pic; window.bento.loadDoc(JSON.stringify(d)) }, pic)
      ok(await until(() => b.p.evaluate((pic) => window.bento.doc.title === 'From A' && window.bento.doc.assets?.pic === pic, pic)), 'an edit and a picture reach it')
      const late = await open(pathToFileURL(file).href, 'late')
      ok(await until(() => late.p.evaluate((pic) => window.bento.doc.title === 'From A' && window.bento.doc.assets?.pic === pic, pic)), 'a third copy, opened late, gets both')
      await b.ctx.close(); await late.ctx.close()

      const before = await room(p)
      await enter(p, app, 'sync.example.com')
      ok(await until(async () => /at wss:\/\/sync\.example\.com.*Without ws:\/\/ or wss:\/\/ in front.*numeric address/.test(await p.locator('.bks-say').innerText())), 'an address that was given wss:// and failed says so')
      await p.keyboard.press('Escape')
      await enter(p, app, '192.168.1.99:8787')
      ok(await until(async () => /No sync server answered at ws:\/\/192\.168\.1\.99:8787.*still uses ws:\/\/192\.168\.1\.20:8787/.test(await p.locator('.bks-say').innerText())), 'a server that does not answer is named, and so is the one still in use')
      ok(await room(p) === before && await until(() => p.evaluate(() => window.bento.sync.online() === 'open')), 'the old address is back and the deck is live')
      relay.log.other.length = 0
      await p.locator('.bkd-card').getByRole('button', { name: 'Use no server' }).click()
      ok(await until(async () => /^\/d\/w/.test(await room(p))) && await p.evaluate(() => window.bento.sync.online()) === 'off', 'Use no server disconnects and takes the address out')
      await p.locator(app.share).first().click()
      await p.locator(`${app.panel} [data-share="server"]`).click()
      const none = await dlg.innerText()
      ok(/Copies you have sent keep/.test(none) && /Someone you removed could join again/.test(none) && !/Audience copies/.test(none), 'with no server set, the warnings about copies and removed people are still there')
      await p.getByRole('button', { name: `Go back to ${SERVER}` }).click()
      ok(await until(async () => await room(p) === before && await p.evaluate(() => window.bento.sync.online()) === 'open'), 'and Go back returns to it')

      await p.evaluate(() => { window.bento.doc.collab.audience = { key: 'k', invite: {} } })
      await p.locator(app.share).first().click()
      await p.locator(`${app.panel} [data-share="server"]`).click()
      ok(/Audience copies you have handed out will not follow/.test(await dlg.innerText()), 'after audience copies were handed out, it says that they do not follow')
      await p.keyboard.press('Escape')
      await p.evaluate(() => { delete window.bento.doc.collab.audience })

      const released = join(ROOT, 'slides/public/releases/slides/Bento_Slides.bento.html')
      const DOC = /(<script[^>]*\bid="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/
      const bare = JSON.parse(readFileSync(join(dir, 'slides.bento.html'), 'utf8').match(DOC)[2])
      const old = (on) => readFileSync(released, 'utf8').replace(DOC, (_, a, _b, z) => a + JSON.stringify({ ...bare, collab: { ...bare.collab, on } }).replace(/</g, '\\u003c') + z)
      const visit = async (html) => {
        const ctx2 = await browser.newContext()
        await relay.attach(ctx2, 'old')
        // from a website: a relative room address would mean the site itself
        await ctx2.route('**/*', (r) => r.request().url() === 'https://site.test/old.html' ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort())
        const p2 = await ctx2.newPage()
        const n = dials()
        await p2.goto('https://site.test/old.html')
        await p2.waitForFunction(() => window.bento?.doc?.docId, null, { timeout: 20000 })
        await sleep(1200)
        const title = await p2.evaluate(() => window.bento.doc.title)
        await ctx2.close()
        return { n: dials() - n, title }
      }
      const quiet = await visit(old(false)), loud = await visit(old(true))
      ok(quiet.n === 0 && quiet.title === bare.title, `the released slides opens a document with no server and dials nothing (${quiet.n})`)
      relay.log.other.length = 0 // the control's own
      ok(loud.n > 0, `control: marked live it would have dialled the site it came from (${loud.n})`)
    }
    if (name === 'dash') {
      console.log('\ndash: a sheet added while somebody is away')
      const file = join(dir, 'dash-copy.bento.html')
      const doc = await p.evaluate(() => JSON.stringify(window.bento.doc))
      writeFileSync(file, readFileSync(join(ROOT, app.shell), 'utf8').replace(/(<script[^>]*\bid="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/, (_, a, _b, z) => a + doc.replace(/</g, '\\u003c') + z))
      // the workbook is a new one by now (Save as new), live like the one it came from
      const joined = (tag, id) => until(async () => relay.open().some((s) => s.tag === tag && s.url.includes(id)))
      const id = (await room(p)).split('/d/')[1]
      ok(await joined('dash', id), 'the new workbook is live in its own room')
      const names = (q) => q.evaluate(() => window.bento.doc.sheets.map((s) => s.name).join())
      const first = await names(p)
      await p.locator('.dx-tab-add').click()
      await p.locator('.dx-tab-menu-row').nth(1).click()
      ok(await until(async () => await names(p) !== first), 'one person adds a sheet')
      await sleep(500)
      const b = await open(pathToFileURL(file).href, 'dash-late')
      ok(await until(async () => await names(b.p) === await names(p)), `someone who opens their older copy later has it (${await names(b.p)})`)
      const added = (await names(p)).split(',').pop()
      await b.p.locator('.dx-tab', { hasText: added }).first().click()
      await sleep(300)
      await p.evaluate(() => document.activeElement?.blur?.())
      await p.keyboard.press('Control+z')
      ok(await until(async () => await names(p) === first && await names(b.p) === first), 'undo removes it for both')
      await sleep(500)
      if (process.env.SHOTS) await b.p.screenshot({ path: join(process.env.SHOTS, 'dash-removed.png') })
      ok(await b.p.locator('.dx-tab').count() === first.split(',').length && await b.p.locator('.dx-tab', { hasText: added }).count() === 0, 'its tab is gone too, and another sheet is on screen')
      const tab = b.p.locator('.dx-tab').first()
      await tab.click()
      ok(b.errors.length === 0 && await tab.isVisible(), `and the person who was looking at it goes on working (${JSON.stringify(b.errors)})`)
      await b.ctx.close()
    }
    await ctx.close()
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
