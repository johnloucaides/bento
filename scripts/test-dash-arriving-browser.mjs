#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/**
 * A large sheet on its way to the others, in the built app, in a real browser:
 * its author sees that it is being sent and is asked before the window closes, and
 * whoever has only a part of it can see that. A file whose edit history was too
 * large to save says so when it is opened.
 *
 *   PLAYWRIGHT_MODULE=…/playwright/index.mjs node scripts/test-dash-arriving-browser.mjs
 *
 * Needs dash/dist-single. SHOT=<dir> keeps a picture. What travels, and when, is
 * test-dash-sync-large.ts.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { relayWorld } = await import(join(ROOT, 'scripts/lib/relay-route.mjs'))

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 50)) } return null }

const SERVER = 'ws://192.168.1.20:8787', ROWS = 90_000
const relay = relayWorld({ origin: SERVER })
const dir = mkdtempSync(join(tmpdir(), 'bento-dash-arriving-'))
const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
const DOC = /(<script[^>]*\bid="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/
let serial = 0

async function open(file, tag) {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 800 }, locale: 'en-US' })
  await ctx.addInitScript(() => { delete window.showSaveFilePicker; try { localStorage.setItem('bento-auto-check', 'off') } catch { /* no storage */ } })
  await ctx.route(/^https?:/, (r) => r.abort())
  await relay.attach(ctx, tag)
  const p = await ctx.newPage()
  p.asked = 0
  p.on('dialog', (d) => { if (d.type() === 'beforeunload') p.asked++; void d.accept() })
  await p.goto(pathToFileURL(file).href)
  await p.waitForFunction(() => !!window.bento?.doc?.collab?.room, null, { timeout: 20000 })
  return p
}
async function save(p) {
  const dl = p.waitForEvent('download', { timeout: 20000 })
  await p.evaluate(() => document.activeElement?.blur?.())
  await p.keyboard.press('Control+s')
  const file = join(dir, `${++serial}.bento.html`)
  await (await dl).saveAs(file)
  return file
}
const share = (p) => p.locator('.dx-share').first().innerText()
const strip = (p) => p.evaluate(() => { const e = document.querySelector('.dx-arriving'); return e && !e.hidden && e.getClientRects().length ? e.textContent : '' })
const rows = (p) => p.evaluate(() => window.bento.doc.sheets.find((s) => s.id === 'imp')?.rids.reduce((n, [, c]) => n + c, 0) ?? 0)

try {
  let ana = await open(join(ROOT, 'dash/dist-single/Bento_Dash.bento.html'), 'ana')
  await ana.locator('.dx-share').first().click()
  await ana.locator('.dx-share-pop [data-share="server"]').click()
  await ana.locator('.bkd-card input').fill(SERVER)
  await ana.locator('.bkd-card input').press('Enter')
  await until(async () => /Live/.test(await share(ana)))
  const file = await save(ana)
  const ben = await open(file, 'ben')
  await until(async () => /Live/.test(await share(ben)))
  ok(await strip(ben) === '', 'with nothing on its way there is no message')

  await ana.evaluate((n) => window.bento.commit({ op: 'setSheet', id: 'imp', sheet: { id: 'imp', name: 'Towns', kind: 'table', rids: [[1, n]], nextRid: n + 1, columns: [{ id: 't', name: 'Town', type: 'text' }], data: { t: { enc: 'raw', v: Array.from({ length: n }, (_, i) => `town ${i}, and what there is to say of it`) } }, steps: [] } }), ROWS)
  ok(await until(async () => /Sending…/.test(await share(ana))), `its author sees that it is being sent (${await share(ana)})`)
  await until(async () => await rows(ben) > 0)
  const said = await strip(ben)
  ok(/“Towns” is not complete here yet\. Rows still to come: [\d,]+\./.test(said), `the other sees that rows are still to come (${said})`)
  if (process.env.SHOT) await ben.screenshot({ path: join(process.env.SHOT, 'dash-arriving.png') })

  const saved = await save(ana)
  const gone = ana.waitForEvent('close')
  await ana.close({ runBeforeUnload: true })
  await gone
  ok(ana.asked === 1, `closing the window asks first, also after saving (${ana.asked})`)
  await until(async () => (await ben.locator('.dx-share-n').first().innerText()) === '')
  const part = await rows(ben)
  ok(part < ROWS && (await strip(ben)).includes((ROWS - part).toLocaleString('en-US')), `the other knows how many are missing (${part} here; ${await strip(ben)})`)
  const copy = await open(await save(ben), 'cy')
  ok(/Rows still to come/.test(await strip(copy)), 'and so does a copy saved now')
  await copy.context().close()

  ana = await open(saved, 'ana')
  ok(await until(async () => await rows(ben) === ROWS && await strip(ben) === '', 60000), `the rest comes when it is opened again, and the message goes (${await rows(ben)} rows)`)
  ok(await until(async () => /Live/.test(await share(ana))), 'its author is live again')
  await ana.context().close()

  const html = readFileSync(file, 'utf8')
  const doc = JSON.parse(html.match(DOC)[2])
  doc.collab.sync = { v: 'left-out' }
  const without = join(dir, 'without.bento.html')
  writeFileSync(without, html.replace(DOC, (_, a, _b, z) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + z))
  const dee = await open(without, 'dee')
  ok(await until(async () => /saved without its edit history/.test(await dee.evaluate(() => document.body.innerText)), 5000), 'a file saved without its history says so when it is opened')
} catch (e) { ok(false, `stopped: ${e.stack}`) } finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nALL PASS (${checks} checks)`)
process.exit(failures ? 1 : 0)
