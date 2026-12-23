#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The way a person uses the sync server on their own computer, in Chromium:
// start it, point a document at it on its page, open the copy twice.
//
//   npm run build:single --prefix slides && npm run build:single --prefix dash
//   node scripts/test-local-sync-browser.mjs
//
// The server is the built file, started with --lan, so where this computer has
// a network address the documents use that one, as another computer would.
// Documents are opened as files (file://), the way they are kept, and the
// browser can find nothing but this computer: whatever reaches the other window
// went through this server.
//
//   [page]    the page makes a copy that uses this server, changes nothing
//             else, and runs under its own policy without a complaint
//   [slides]  two windows converge, a picture too large for an edit crosses,
//             and both come back after the server was killed
//   [dash]    the same for a workbook, without the picture

import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { guardBrowser } from './lib/browser-guard.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const shells = { slides: join(root, 'slides/dist-single/Bento_Slides.bento.html'), dash: join(root, 'dash/dist-single/Bento_Dash.bento.html') }
const { lanAddresses } = await import('../server/local-sync/src/host.mjs')
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0, guard = null
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`); guard?.progress(m) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(100) } }

const tmp = mkdtempSync(join(tmpdir(), 'bento-local-browser-'))
execFileSync(process.execPath, [join(root, 'scripts/build-local-sync.mjs'), '--out', tmp], { stdio: ['ignore', 'ignore', 'inherit'] })
const file = join(tmp, readdirSync(tmp).find((f) => f.endsWith('.mjs')))
const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)) }) })
let server = null
// stopped from outside (a time limit, Ctrl+C): do not leave the server running
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(tmp, { recursive: true, force: true }) })
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130))
async function up() {
  server = spawn(process.execPath, [file, '--lan', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  server.stdout.on('data', (d) => { out += d })
  if (!(await until(() => out.includes('press Ctrl+C')))) throw new Error('the server did not start: ' + out)
}
const kill = () => new Promise((r) => { server.once('exit', r); server.kill('SIGKILL') })

const browser = await pw.chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost' + lanAddresses().map((a) => ` , EXCLUDE ${a}`).join('')],
})
guard = guardBrowser(browser, { rig: 'local sync', stallMs: 60000 })
try {
  await up()
  /** a separate browser profile: nothing is shared between two of them but the server */
  const window_ = async (path) => {
    const ctx = await browser.newContext()
    await ctx.addInitScript(() => { try { localStorage.setItem('bento-auto-check', 'off') } catch { /* none */ } })
    const page = await ctx.newPage()
    const sockets = []
    page.on('websocket', (w) => { const s = { to: new URL(w.url()).origin, heard: 0 }; sockets.push(s); w.on('framereceived', () => { s.heard++ }) })
    await page.goto(pathToFileURL(path).href)
    await page.waitForFunction(() => window.bento?.doc)
    return { ctx, page, sockets }
  }
  const collabOf = (html) => JSON.parse(/<script[^>]*\bid="bento-doc"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]).collab

  // a deck shared from the editor, the ordinary way: its address is the public relay
  copyFileSync(shells.slides, join(tmp, 'new.bento.html'))
  const share = async () => {
    const maker = await window_(join(tmp, 'new.bento.html'))
    await maker.page.evaluate(() => window.bento.sync.share())
    await until(() => maker.page.evaluate(() => !!window.bento.doc.collab?.room))
    const html = await maker.page.evaluate(() => window.bento.serialize())
    await maker.ctx.close()
    return html
  }
  const deck = await share()
  const files = { slides: join(tmp, 'Deck.bento.html'), dash: join(tmp, 'Book.bento.html') }
  writeFileSync(files.slides, deck)
  // and a workbook, with another deck's keys: they are made the same way, and the room's
  // name is a hash of one of them, so they cannot be made up here
  const keys = collabOf(await share())
  const fresh = await window_(shells.dash)
  const book = await fresh.page.evaluate(() => window.bento.serialize())
  await fresh.ctx.close()
  writeFileSync(files.dash, book.replace(/(<script[^>]*\bid="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/, (_, a, body, z) => {
    return a + JSON.stringify({ ...JSON.parse(body), docId: 'local-browser-book', collab: keys }).replace(/</g, '\\u003c') + z
  }))

  guard.section('[page]'); console.log('\n[page]')
  const ctx = await browser.newContext({ acceptDownloads: true })
  const page = await ctx.newPage()
  const said = []
  page.on('console', (m) => said.push(m.text())); page.on('pageerror', (e) => said.push(String(e)))
  await page.goto(`http://localhost:${port}/`)
  const addresses = await page.locator('select option').evaluateAll((o) => o.map((x) => x.value))
  const HERE = addresses.find((a) => /^ws:\/\/\d/.test(a)) ?? addresses[0]
  console.log(`  note  the documents use ${HERE.includes('localhost') ? 'localhost: this computer has no network address' : 'this computer’s network address'}`)
  const local = {}
  for (const app of ['slides', 'dash']) {
    await page.setInputFiles('input[type=file]', files[app])
    await page.selectOption('select', HERE)
    const [down] = await Promise.all([page.waitForEvent('download'), page.click('button')])
    local[app] = join(tmp, down.suggestedFilename())
    await down.saveAs(local[app])
    const [was, is] = [readFileSync(files[app], 'utf8'), readFileSync(local[app], 'utf8')]
    ok(collabOf(is).room.startsWith(HERE + '/d/w') && is === was.replace(`"room":"wss://sync.bento.page/`, `"room":"${HERE}/`), `${app}: ${down.suggestedFilename()} uses this server, and nothing else in it changed`)
  }
  await page.setInputFiles('input[type=file]', local.slides)
  await page.click('button')
  ok(await until(async () => (await page.locator('output').textContent()).includes('already uses this server')), 'choosing the copy again says there is nothing to change')
  ok(said.length === 0, `the page has no complaint of its own ${said.join(' | ').slice(0, 200)}`)
  await ctx.close()

  for (const app of ['slides', 'dash']) {
    guard.section(`[${app}]`); console.log(`\n[${app}]`)
    const a = await window_(local[app]), b = await window_(local[app])
    const title = (w, t) => w.page.evaluate(([app, t]) => app === 'dash' ? window.bento.commit({ op: 'setTitle', title: t }) : void window.bento.loadDoc(JSON.stringify({ ...window.bento.doc, title: t })), [app, t])
    const reads = (w, t) => until(() => w.page.evaluate((t) => window.bento.doc.title === t, t), 25000)
    const joined = await until(() => [a, b].every((w) => w.sockets.some((s) => s.heard)))
    ok(joined && [...a.sockets, ...b.sockets].every((s) => s.to === HERE), 'both windows connect to this server and to nothing else')
    // an edit before the connection is ready goes when it is
    await title(a, 'From the first window')
    ok(await reads(b, 'From the first window'), 'the second window gets what the first one wrote')
    await title(b, 'From the second window')
    ok(await reads(a, 'From the second window'), 'and the other way round')
    if (app === 'slides') {
      const sent = await a.page.evaluate(() => {
        const c = document.createElement('canvas'); c.width = c.height = 400
        const g = c.getContext('2d'), d = g.createImageData(400, 400)
        for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 256
        g.putImageData(d, 0, 0)
        const uri = c.toDataURL('image/png'), doc = JSON.parse(JSON.stringify(window.bento.doc))
        ;(doc.assets ??= {}).noise = uri
        doc.slides[0].elements.push({ id: 'pic1', type: 'image', x: 10, y: 10, w: 200, h: 200, src: 'asset:noise' })
        window.bento.loadDoc(JSON.stringify(doc))
        return uri.length
      })
      const got = await until(() => b.page.evaluate(() => window.bento.doc.assets?.noise?.length ?? 0), 25000)
      ok(got === sent && sent > 400_000 && await b.page.evaluate(() => !!window.bento.doc.blobs?.noise), `a picture of ${Math.round(sent / 1000)} KB reaches it, by the picture store`)
      ok(await until(() => b.page.evaluate(() => [...document.images].some((i) => i.src === window.bento.doc.assets.noise && i.naturalWidth === 400) || document.documentElement.innerHTML.includes(window.bento.doc.assets.noise.slice(0, 200)))), 'and is on its slide')
    }
    await kill()
    await title(a, 'While it was away')
    await sleep(300)
    await up()
    ok(await reads(b, 'While it was away'), 'the server is killed and started again: the edit made meanwhile arrives')
    await a.ctx.close(); await b.ctx.close()
  }
} catch (e) {
  ok(false, `the rig ran to its end (${e.stack})`)
} finally {
  await guard.close()
  server?.kill('SIGKILL')
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
