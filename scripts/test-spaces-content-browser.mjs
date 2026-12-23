// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Content that used to be lost: big tables, structured pastes, find & replace.
//
//   npm run build:single --prefix spaces && node scripts/test-spaces-content-browser.mjs
//
// Driven the way a person does it (mouse, keyboard, the real clipboard) in the
// packaged document, and judged by THE FILE A SAVE WRITES, because every bug
// here looked fine on screen:
//   1. a table over the drawing caps (400 rows, 32 columns) was clipped to them
//      by the first keystroke in it, by an added row and by a column drag;
//   2. pasted lines ran together and a pasted table vanished at the first blur;
//   3. Replace all rewrote entities (`&` to `and` left `andamp;`), put markup in
//      from the replacement text, and reported table cells it never changed.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0
let failures = 0
function ok(cond, msg, got) {
  checks++
  if (cond) { console.log(`  ok    ${msg}`); return }
  failures++
  console.log(`  FAIL  ${msg}${got === undefined ? '' : `\n        got ${JSON.stringify(got).slice(0, 400)}`}`)
}
const same = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want), msg, got)

const SHELL = readFileSync(new URL('../spaces/dist-single/Bento_Spaces.bento.html', import.meta.url), 'utf8')
const BLOCK = /(<script[^>]*id="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/
const docOf = (html) => JSON.parse(BLOCK.exec(html)[2])
let file = ''
const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(file) })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const errors = []

/** Open a space of these pages in its own window. */
async function open(pages) {
  const doc = {
    format: 'bento/spaces', version: 1, docId: `content-${checks}`, title: 'Content', home: pages[0].id, pages,
    theme: { background: '#FFFFFF', color: '#1E2A3A', accent: '#F7A600', fontFamily: 'sans-serif', measure: 720 },
  }
  file = SHELL.replace(BLOCK, (_m, a, _b, c) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + c)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await ctx.route(/^https?:/, (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
  await ctx.addInitScript(() => {
    window.testSaves = []
    window.showSaveFilePicker = async () => ({
      name: 'content.bento.html',
      async createWritable() { let html = ''; return { async write(b) { html = await b.text() }, async close() { window.testSaves.push(html) } } },
    })
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(8000)
  page.asked = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => { page.asked.push(d.message()); void d.accept() })
  await page.goto(origin)
  await page.waitForFunction(() => window.bento?.doc)
  return page
}
/** ⌘S, and the document the file on disk now holds. */
async function saved(page) {
  const n = await page.evaluate(() => window.testSaves.length)
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction((k) => window.testSaves.length > k, n)
  return docOf(await page.evaluate(() => window.testSaves.at(-1)))
}
const blocksOf = (doc) => doc.pages[0].blocks
const shape = (doc) => blocksOf(doc).filter((b) => b.id !== 'z').map((b) => `${b.type}:${b.type === 'table' ? JSON.stringify(b.rows) : b.html ?? ''}`)
async function paste(page, clip, target = '[data-edit="a"]', key = 'End') {
  await page.evaluate((c) => navigator.clipboard.write([new ClipboardItem(Object.fromEntries(
    Object.entries(c).map(([type, s]) => [type, new Blob([s], { type })])))]), clip)
  await page.locator(target).click()
  if (key) await page.keyboard.press(key)
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForTimeout(250)
}
const leave = async (page) => { await page.locator('[data-edit="z"]').click(); await page.waitForTimeout(120) }
const grid = (h, w) => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => `r${r}c${c}`))
const cell = (r, c) => `[data-cell="t"][data-r="${r}"][data-c="${c}"]`
const last = { id: 'z', type: 'p', html: 'other' }
const onePage = (...blocks) => [{ id: 'p0', title: 'Page', blocks: [...blocks, last] }]

/** One scenario in its own window. A step that cannot be done (a control that is
 *  not there) is that scenario's failed row, not the end of the run. */
async function scene(pages, name, run) {
  const page = await open(pages)
  try { await run(page) } catch (e) { ok(false, `${name}: every step can be done`, String(e.message).split('\n')[0]) }
  await page.context().close()
}

console.log('tables past the drawing caps')
await scene(onePage({ id: 't', type: 'table', rows: grid(1000, 40), html: 'x' }), 'a big table', async (page) => {
  const note = async () => (await page.locator('.sp-tb-more').count()) ? page.locator('.sp-tb-more').innerText() : ''
  ok(/400 of 1000 rows/.test(await note()) && /32 of 40 columns/.test(await note()), 'the page says how much of the table is drawn, with the true size', await note())
  await page.locator(cell(1, 1)).click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')
  await leave(page)
  let t = blocksOf(await saved(page))[0]
  same([t.rows.length, t.rows[0].length, t.rows[1][1], t.rows[999]?.[39]], [1000, 40, 'r1c1!', 'r999c39'], 'one character typed: every row and column is still in the file')

  await page.locator(cell(2, 0)).click()
  await page.locator('.sp-b-table').hover()
  await page.locator('.sp-tb-tools button').nth(0).dispatchEvent('mousedown')
  await page.waitForTimeout(150)
  t = blocksOf(await saved(page))[0]
  same([t.rows.length, t.rows[3]?.[0], t.rows[4]?.[0], t.rows.at(-1)?.[39]], [1001, '', 'r3c0', 'r999c39'], 'a row added below row 3 lands there, and the last row stays')

  const grip = await page.locator('.sp-tb-grip').first().boundingBox()
  await page.mouse.move(grip.x + 3, grip.y + 12)
  await page.mouse.down()
  await page.mouse.move(grip.x + 60, grip.y + 12, { steps: 3 })
  await page.mouse.up()
  t = blocksOf(await saved(page))[0]
  ok(t.rows.length === 1001 && t.rows[0].length === 40 && t.cols?.length === 40 && t.cols[0] > t.cols[1], 'a column dragged wider keeps every row and column', [t.rows.length, t.cols?.slice(0, 3)])

  await page.locator(cell(399, 0)).click()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  await page.keyboard.type('here ')
  await page.waitForTimeout(100)
  const seat = await page.evaluate(() => window.bento.doc.pages[0].blocks[0].rows[400]?.[0])
  ok(/here/.test(seat), '⏎ off the last drawn row draws the next one and goes there', seat)
  if (await page.locator('[data-table-all]').count()) await page.locator('[data-table-all]').click()
  same([await page.locator('.sp-tb tr').count(), await note()], [1001, ''], '"Show all" draws every row, and the note goes')
})

console.log('paste')
const THREE = 'Alpha one\nBeta two\nGamma three'
for (const [name, block, clip, want] of [
  ['three plain lines', { type: 'p', html: 'start:' }, { 'text/plain': THREE }, ['p:start:Alpha one', 'p:Beta two', 'p:Gamma three']],
  ['lines after a trailing space', { type: 'p', html: 'start ' }, { 'text/plain': 'Alpha\nBeta' }, ['p:start Alpha', 'p:Beta']],
  ['web paragraphs and a list', { type: 'p', html: 'start:' },
    { 'text/html': '<h2>Head</h2><p>Alpha <b>one</b></p><ul><li>Gamma<ul><li>Deep</li></ul></li><li>Delta</li></ul><script>alert(1)</script>', 'text/plain': 'x' },
    ['p:start:', 'h2:Head', 'p:Alpha <strong>one</strong>', 'bullet:Gamma', 'bullet:Deep', 'bullet:Delta']],
  ['a web table', { type: 'p', html: '' },
    { 'text/html': '<table><tr><th>A1</th><th>B1</th></tr><tr><td>A2</td><td>B <i>2</i></td></tr></table>', 'text/plain': 'A1\tB1' },
    ['table:[["A1","B1"],["A2","B <em>2</em>"]]']],
  ['spreadsheet cells as text', { type: 'p', html: '' }, { 'text/plain': 'a\tb\n1\t2 & 3' }, ['table:[["a","b"],["1","2 &amp; 3"]]']],
  ['markdown', { type: 'p', html: '' }, { 'text/plain': '# Title\n\n- one\n- [x] two\n\n| A | B |\n| - | --- |\n| 1 | List<String> |\n' },
    ['h1:Title', 'bullet:one', 'todo:two', 'table:[["A","B"],["1","List&lt;String&gt;"]]']],
  ['lines in a list item', { type: 'bullet', html: 'start:' }, { 'text/plain': 'Alpha\nBeta' }, ['bullet:start:Alpha', 'bullet:Beta']],
  ['web paragraphs in code', { type: 'code', html: 'start:' }, { 'text/html': '<p>Alpha</p><p>Beta</p>', 'text/plain': 'Alpha\nBeta' }, ['code:start:Alpha\nBeta']],
  ['ONE line (as before)', { type: 'p', html: 'start:' }, { 'text/plain': 'Alpha **one**' }, ['p:start:Alpha **one**']],
  ['ONE web line (as before)', { type: 'p', html: 'start:' }, { 'text/html': '<b>Alpha</b> one', 'text/plain': 'Alpha one' }, ['p:start:<strong>Alpha</strong> one']],
]) await scene(onePage({ id: 'a', ...block }), name, async (page) => {
  await paste(page, clip)
  await leave(page)
  const got = shape(await saved(page)).map((s) => s.replace(/&nbsp;/g, ' ').replace(/ $/, '').replace(/<b>(.*?)<\/b>/g, '<strong>$1</strong>'))
  same(got, want, `${name}: the saved file has ${want.length} block(s)`)
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await page.evaluate(() => window.bento.doc.pages[0].blocks[0])
  same([undone.type, undone.html], [block.type, block.html], '…and one undo takes the whole paste back')
})
await scene(onePage({ id: 'a', type: 'p', html: 'keep <b>DROP</b> tail' }), 'a paste over a selection', async (page) => {
  await page.evaluate(() => navigator.clipboard.writeText('one\ntwo'))
  await page.locator('[data-edit="a"] :is(b,strong)').dblclick()
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForTimeout(250)
  await page.keyboard.type('+')
  await leave(page)
  same(shape(await saved(page)), ['p:keep one', 'p:two+ tail'], 'over a selection: it goes, the text after it follows, and the caret is after the paste')
})
await scene(onePage({ id: 'a', type: 'p', html: 'left right' }), 'a paste between two words', async (page) => {
  await paste(page, { 'text/plain': 'one\ntwo' }, '[data-edit="a"]', 'Home')
  await page.keyboard.press('ControlOrMeta+z')
  await page.locator('[data-edit="a"]').click()
  await page.keyboard.press('Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForTimeout(250)
  await leave(page)
  same(shape(await saved(page)), ['p:leftone', 'p:two right'], 'in the middle of a line: the words after the caret keep the space before them')
})
await scene(onePage({ id: 't', type: 'table', rows: grid(2, 2), html: 'x' }), 'pastes in cells and a title', async (page) => {
  await paste(page, { 'text/plain': THREE }, cell(0, 0))
  await leave(page)
  same(blocksOf(await saved(page))[0].rows[0], ['r0c0Alpha one<br>Beta two<br>Gamma three', 'r0c1'], 'lines in a table cell stay lines of that cell')
  await paste(page, { 'text/html': '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>', 'text/plain': 'A\tB\nC\tD' }, cell(1, 1))
  await leave(page)
  same(blocksOf(await saved(page))[0].rows.slice(1), [['r1c0', 'A', 'B'], ['', 'C', 'D']], 'cells pasted in a cell fill from there, and the table grows')
  await paste(page, { 'text/plain': THREE }, '[data-page-title]')
  await leave(page)
  ok((await saved(page)).pages[0].title === 'PageAlpha one Beta two Gamma three', 'lines in a page title become one line, words apart', (await saved(page)).pages[0].title)
})
// markup that gets in another way (a script, an older build's file)
await scene(onePage(
    { id: 'a', type: 'p', html: 'x<b><p>y</p></b>z' },
    { id: 'c', type: 'p', html: 'in<table><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td></tr></table>' },
    { id: 'd', type: 'p', html: 'one<small>word</small> <h5>five</h5>' }), 'block markup in a paragraph', async (page) => {
  const texts = []
  for (const id of ['a', 'c', 'd']) texts.push((await page.locator(`[data-edit="${id}"]`).textContent()).trim())
  same(texts, ['x y z', 'in A1 B1 A2', 'oneword five'], 'block markup inside a paragraph: every word is shown, none run together')
})

console.log('find and replace')
await scene([{ id: 'p0', title: 'Q&A stamp', blocks: [
    { id: 'a', type: 'p', html: 'R&amp;D &lt; 5&nbsp;stamp wid<b>get</b>' },
    { id: 'i', type: 'p', html: '\u0130\u0130 find target now' },
    { id: 't', type: 'table', rows: [...grid(450, 2), ['R&amp;D', '<b>stamp</b>']], html: 'x' }, last] }], 'find and replace', async (page) => {
  await page.locator('[data-edit="z"]').click()
  await page.keyboard.press('ControlOrMeta+f')
  const [find, put] = [page.locator('.sp-findbar input').nth(0), page.locator('.sp-findbar input').nth(1)]
  const count = async (q) => { await find.fill(q); return page.locator('.sp-findcount').innerText() }
  const all = async (q, w) => { await find.fill(q); await put.fill(w); await page.locator('.sp-findbar button').nth(2).click(); await page.waitForTimeout(100) }
  const counts = {}
  for (const q of ['amp', '&', 'widget', '5 s', 'r450', 'nbsp']) counts[q] = await count(q)
  same(counts, { amp: '3 found', '&': '3 found', widget: '1 found', '5 s': '1 found', r450: 'none', nbsp: 'none' }, 'Find counts what is on the page: titles and cells in, entities out')
  await count('stamp')
  for (let i = 0; i < 3; i++) await find.press('Enter')
  await page.waitForTimeout(700)
  ok(await page.locator('.sp-tb-cell[data-r="450"][data-c="1"]').isVisible(), 'stepping to a hit in a row not drawn yet draws it')

  await all('&', 'and')
  await all('stamp', 'a<b & c')
  await all('target', 'GOAL')
  await all('widget', 'gadget')
  const doc = await saved(page)
  const by = Object.fromEntries(blocksOf(doc).map((b) => [b.id, b]))
  same([doc.pages[0].title, by.a.html, by.i.html, by.t.rows?.[450]],
    ['QandA a<b & c', 'RandD &lt; 5&nbsp;a&lt;b &amp; c <b>gadget</b>'.replace(' <b>gadget</b>', ' gadget<b></b>'), '\u0130\u0130 find GOAL now', ['RandD', '<b>a&lt;b &amp; c</b>']],
    'Replace changes the words, escapes the new ones and leaves markup alone')
  ok(by.t.html.endsWith('RandD · <b>a&lt;b &amp; c</b>') && by.t.rows.length === 451, 'and a table’s fallback html says what its cells say')
  same(page.asked.map((m) => Number(/\d+/.exec(m)?.[0])), [3, 3, 1, 1], 'each question named the number that then changed')
})

same(errors, [], 'no errors on the page')
await browser.close()
server.close()
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
