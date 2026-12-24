#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Opening a deck by dropping it on the window never costs a file its content.
//
//   npm run build:single --prefix slides && node scripts/test-slides-drop-open-browser.mjs
//
// Deck A is open with its file; deck B is dropped. Whatever is on its way, pressed or
// refused around that moment, A's file only ever holds A and B's file only ever B.
// BENTO_SLIDES_SHELL runs it against another build.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const shell = readFileSync(process.env.BENTO_SLIDES_SHELL || new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'bento-drop-open-'))
const at = shell.indexOf('>', shell.indexOf(' id="bento-doc"')) + 1, end = shell.indexOf('</scr' + 'ipt>', at)
const deck = (name) => `${shell.slice(0, at)}\n${JSON.stringify({
  format: 'bento/slides', version: 1, docId: `deck-${name}`, title: `Deck ${name}`, size: { width: 1280, height: 720 },
  theme: { background: '#ffffff', color: '#1e2a3a', accent: '#f7a600', fontFamily: 'system-ui' },
  slides: [{ id: 's1', background: '#ffffff', transition: 'none', notes: '', elements: [{ id: 't', type: 'text', x: 100, y: 100, w: 800, h: 120, html: `Text of ${name}` }] }],
})}\n${shell.slice(end)}`
const boot = join(dir, 'boot.bento.html')
writeFileSync(boot, deck('boot'))

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
/** A window with deck A open from its file, by a drop of its own. */
async function start() {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' })
  await ctx.route(/^https?:/, (r) => r.abort())
  await ctx.addInitScript(() => {
    const disk = window.disk = {}
    window.picked = 0
    window.showSaveFilePicker = async () => { window.picked++; throw new DOMException('closed', 'AbortError') }
    const handle = (name) => ({
      kind: 'file', name,
      isSameEntry: async (o) => o.name === name,
      queryPermission: async () => disk[name].allowed ? 'granted' : 'denied',
      requestPermission: async () => disk[name].allowed ? 'granted' : 'denied',
      getFile: async () => { await disk[name].reading; return new File([disk[name].text], name, { lastModified: disk[name].writes }) },
      createWritable: async () => { const parts = []; return { write: async (b) => { parts.push(b) }, abort: async () => {}, close: async () => { disk[name].text = await new Blob(parts).text(); disk[name].writes++ } } },
    })
    window.drop = (name) => {
      const ev = new Event('drop', { bubbles: true, cancelable: true })
      const file = new File([disk[name].text], name)
      Object.defineProperty(ev, 'dataTransfer', { value: { files: [file], types: ['Files'], items: [{ kind: 'file', getAsFileSystemHandle: async () => handle(name) }] } })
      document.body.dispatchEvent(ev)
    }
    // a save takes as long as `hold` says, whatever the machine: large decks take seconds here
    window.hold = null; window.held = 0
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    crypto.subtle.encrypt = async (...a) => { if (window.hold) { window.held++; await window.hold } return encrypt(...a) }
  })
  const p = await ctx.newPage()
  p.asked = []; p.answer = true
  p.on('dialog', (d) => { p.asked.push(d.message()); void (p.answer ? d.accept() : d.dismiss()) })
  p.on('pageerror', (e) => ok(false, `no error in the page: ${e.message}`))
  await p.goto(pathToFileURL(boot).href)
  await p.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-topbar .ed-title'))
  await p.evaluate(([a, b]) => { window.disk['a.bento.html'] = { text: a, writes: 0, allowed: true }; window.disk['b.bento.html'] = { text: b, writes: 0, allowed: true } }, [deck('A'), deck('B')])
  await p.evaluate(() => window.drop('a.bento.html'))
  await shows(p, 'A'); await quiet(p)
  p.asked = []
  return p
}
const shows = (p, name, ms = 15000) => p.waitForFunction((n) => window.bento.doc.docId === `deck-${n}` && window.bento.doc.title.startsWith(`Deck ${n}`), name, { timeout: ms }).then(() => true, () => false)
/** Until what an automatic save would write is written. */
const quiet = (p) => p.waitForTimeout(3600)
const retitle = async (p, title) => { await p.locator('.ed-topbar .ed-title').fill(title); await p.locator('.ed-topbar .ed-title').press('Enter') }
/** The deck a file holds: its title, or 'sealed'. */
const holds = (p, name) => p.evaluate((n) => { const d = JSON.parse(new DOMParser().parseFromString(window.disk[n].text, 'text/html').querySelector('#bento-doc').textContent); return d.format === 'bento/enc' ? 'sealed' : `${d.title} / ${d.slides[0].elements[0]?.html}` }, name)
const password = async (p) => {
  await p.locator('.ed-split .ed-dropdown > button').first().click()
  await p.getByText('Save with password').first().click()
  await p.fill('.pw1', 'horse'); await p.fill('.pw2', 'horse')
  await p.locator('dialog[open] .ok').click()
  await p.waitForFunction(() => window.picked > 0) // the copy it offers, closed
  await p.keyboard.press('Control+s')
  await p.waitForFunction(() => window.disk['a.bento.html'].text.includes('bento/enc'))
}

const cases = {
  async 'a save of the open deck is on its way'() {
    const p = await start()
    await password(p)
    await p.evaluate(() => { window.hold = new Promise((r) => { window.release = r }); window.held = 0 })
    await retitle(p, 'Deck A changed')
    await p.waitForFunction(() => window.held > 0)
    await p.evaluate(() => window.drop('b.bento.html'))
    await p.waitForTimeout(800)
    await p.evaluate(() => { window.hold = null; window.release() })
    ok(await shows(p, 'B'), 'the dropped deck opens')
    await p.waitForTimeout(500)
    ok(await holds(p, 'b.bento.html') === 'Deck B / Text of B', `its file still holds it (${await holds(p, 'b.bento.html')})`)
    await quiet(p)
    ok(await holds(p, 'b.bento.html') === 'Deck B / Text of B', `also after the next automatic save, and without the other deck's password (${await holds(p, 'b.bento.html')})`)
    ok(await holds(p, 'a.bento.html') === 'sealed' && await p.evaluate(() => window.disk['a.bento.html'].writes) >= 2, 'the save that was on its way reached its own file')
    return p
  },
  async 'something is typed while the drop waits for that save'() {
    const p = await start()
    await password(p)
    await p.evaluate(() => { window.hold = new Promise((r) => { window.release = r }); window.held = 0 })
    await retitle(p, 'Deck A changed')
    await p.waitForFunction(() => window.held > 0)
    await p.evaluate(() => window.drop('b.bento.html'))
    await p.waitForTimeout(500)
    const before = p.asked.length
    p.answer = false
    await retitle(p, 'Deck A typed later')
    await p.evaluate(() => { window.hold = null; window.release() })
    await p.waitForTimeout(1500)
    ok(p.asked.length === before + 1 && await p.evaluate(() => window.bento.doc.title) === 'Deck A typed later', `it is asked again, and No keeps the deck (${p.asked.length - before} questions, ${await p.evaluate(() => window.bento.doc.title)})`)
    await quiet(p)
    ok(await holds(p, 'b.bento.html') === 'Deck B / Text of B' && await p.evaluate(() => window.disk['b.bento.html'].writes) === 0, 'the dropped file is not touched')
    return p
  },
  async 'writing to the dropped file is refused'() {
    const p = await start()
    await p.evaluate(() => { window.disk['b.bento.html'].allowed = false; window.picked = 0 })
    await p.evaluate(() => window.drop('b.bento.html'))
    ok(await shows(p, 'B'), 'the dropped deck opens')
    await retitle(p, 'Deck B edited'); await quiet(p)
    ok(await holds(p, 'a.bento.html') === 'Deck A / Text of A', `the file open before still holds its own deck (${await holds(p, 'a.bento.html')})`)
    await p.keyboard.press('Control+s')
    await p.waitForTimeout(500)
    ok(await p.evaluate(() => window.picked) === 1, 'saving asks where')
    ok(await holds(p, 'a.bento.html') === 'Deck A / Text of A', 'and writes nowhere else')
    return p
  },
  async 'undo after a drop'() {
    const p = await start()
    await retitle(p, 'Deck A renamed'); await quiet(p)
    await p.evaluate(() => window.drop('b.bento.html'))
    await shows(p, 'B')
    await p.mouse.click(700, 500)
    for (let i = 0; i < 4; i++) await p.keyboard.press('Control+z')
    await quiet(p)
    ok(await holds(p, 'b.bento.html') === 'Deck B / Text of B', `does not put the deck from before into the dropped file (${await holds(p, 'b.bento.html')})`)
    await retitle(p, 'Deck B two')
    await p.mouse.click(700, 500)
    await p.keyboard.press('Control+z')
    ok(await p.evaluate(() => window.bento.doc.title) === 'Deck B', 'and works for what was done since')
    ok(await holds(p, 'a.bento.html') === 'Deck A renamed / Text of A', 'the other file holds its deck')
    return p
  },
}
try {
  await Promise.all(Object.entries(cases).map(async ([name, run]) => {
    try { const p = await run(); await p.context().close() } catch (e) { ok(false, `${name}: ${e.message.split('\n')[0]}`) }
  }))
} finally { await browser.close(); rmSync(dir, { recursive: true, force: true }) }
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
