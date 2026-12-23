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
//      from the replacement text, and reported table cells it never changed;
//   4. html made of nested forms held the page for a minute (36 KB of it);
//   5. taking away a table's last column, with the caret in it, left an empty
//      cell behind in that row, and so an empty column in the whole table;
//   6. a table with one very wide row and many short ones was squared: a 200 KB
//      file, or 20 KB of pasted `colspan`s, was a billion cells and a dead tab.
//   7. the same came back when many small tables asked for blanks together, when
//      "Show all" was pressed on such a table, and when each column was measured
//      in turn: every limit here is on the whole page or paste, not on one table.
//   8. undoing a restored version brought back a picture's place and not the
//      picture, and any restore took the first indent off a code block.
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
  await page.goto(origin, { timeout: 60000 })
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
  let page
  try {
    page = await open(pages)
    await run(page)
  } catch (e) { ok(false, `${name}: every step can be done`, String(e.message).split('\n')[0]) }
  for (const ctx of browser.contexts()) await ctx.close()
}

console.log('tables past the drawing caps')
await scene(onePage({ id: 't', type: 'table', rows: grid(1000, 40), html: 'x' }), 'a big table', async (page) => {
  const note = async () => (await page.locator('.sp-tb-more').count()) ? page.locator('.sp-tb-more').innerText() : ''
  ok(/rows 1 to 400 of 1000/.test(await note()) && /32 of 40 columns/.test(await note()), 'the page says how much of the table is drawn, with the true size', await note())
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
  ok((await page.locator('.sp-tb-more').count()) === 2 && (await page.locator('.sp-tb tr').count()) === 401, '…with a note for the rows left out above and below, and the header row still there', await page.locator('.sp-tb-more').allInnerTexts())
  ok(/here/.test(seat), '⏎ off the last drawn row draws the next one and goes there', seat)
  if (await page.locator('[data-table-all]').count()) await page.locator('[data-table-all]').first().click()
  same([await page.locator('.sp-tb tr').count(), await note()], [1001, ''], '"Show all" draws every row, and the note goes')
})

await scene(onePage({ id: 't', type: 'table', rows: grid(5000, 3), html: 'x' }), 'a very long table', async (page) => {
  const drawn = () => page.locator('.sp-tb tr').count()
  const at = () => page.evaluate(() => `${document.activeElement.dataset.r}.${document.activeElement.dataset.c}`)
  await page.locator('[data-edit="z"]').click()
  await page.keyboard.press('ControlOrMeta+f')
  await page.locator('.sp-findbar input').nth(0).fill('r4999c2')
  await page.locator('.sp-findbar input').nth(0).press('Enter')
  await page.waitForTimeout(700)
  ok(await page.locator('.sp-tb-cell[data-r="4999"][data-c="2"]').isVisible() && await drawn() <= 401, 'Find goes to the last of 5,000 rows without drawing the ones before it', await drawn())
  await page.keyboard.press('Escape')
  await page.locator(cell(4999, 2)).click()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(300)
  await page.keyboard.type('new')
  same([await at(), await drawn() <= 401], ['5000.0', true], 'Tab off the last cell adds a row and goes there, drawing no more')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp')
  same(await at(), '4997.0', '↑ walks back up it')
  await page.locator(cell(4601, 0)).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(300)
  same(await at(), '4600.2', '← off the first cell drawn goes to the cell before it, not to the header')
  const rows = blocksOf(await saved(page))[0].rows
  same([rows.length, rows[5000], rows[4600][2]], [5001, ['new', '', ''], 'r4600c2'], '…and the file has every row, with the new one last')
})

// Going to a cell keeps its table drawn, and must not fix it at the size it had.
for (const [name, at, clip, want] of [
  ['rows', [11, 0], grid(20, 2), [31, 3]],
  ['columns', [0, 1], grid(2, 5), [12, 6]],
  ['a row put back by redo', null, null, [13, 3]],
]) await scene(onePage({ id: 't', type: 'table', rows: grid(12, 3), html: 'x' }), `a small table that grows: ${name}`, async (page) => {
  if (!clip) {
    await page.locator(cell(8, 0)).click()
    await page.locator('.sp-b-table').hover()
    await page.locator('.sp-tb-tools button').nth(0).dispatchEvent('mousedown')
    await page.waitForTimeout(150)
    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(200)
  }
  await page.locator(cell(10, 2)).click()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  if (clip) await paste(page, { 'text/plain': clip.map((r) => r.join('\t')).join('\n') }, cell(...at))
  else await page.keyboard.press('ControlOrMeta+Shift+z')
  await page.waitForTimeout(250)
  const [inDoc, drawn] = await page.evaluate(() => {
    const { rows } = window.bento.doc.pages[0].blocks[0]
    const tr = [...document.querySelectorAll('.sp-tb tr')]
    return [[rows.length, rows[0].length], [tr.length, tr[0].querySelectorAll('.sp-tb-cell').length]]
  })
  same([inDoc, drawn, await page.locator('.sp-tb-more').count()], [want, want, 0], `a small table that grows after Tab to its last row (${name}) is drawn whole`)
})

// The page is redrawn while the caret is still in a cell that has just gone.
await scene(onePage({ id: 't', type: 'table', rows: grid(5, 3), html: 'x' }), 'the last column and row', async (page) => {
  const tool = async (n) => { await page.locator('.sp-b-table').hover(); await page.locator('.sp-tb-tools button').nth(n).click(); await page.waitForTimeout(200) }
  const widths = async () => [blocksOf(await saved(page))[0].rows.map((r) => r.length), await page.locator('.sp-tb tr').first().locator('.sp-tb-cell').count()]
  await page.locator(cell(4, 2)).click()
  await tool(1)
  same(await widths(), [[4, 4, 4, 4, 4], 4], 'a column added after the last one is in every row')
  await page.locator(cell(4, 3)).click()
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(250)
  same(await widths(), [[3, 3, 3, 3, 3], 3], '…and undone with the caret in it, it is gone from every row')
  await page.locator(cell(4, 2)).click()
  await tool(3)
  same(await widths(), [[2, 2, 2, 2, 2], 2], 'the last column, removed with the caret in it, is gone from every row')
  await page.locator(cell(4, 1)).click()
  await tool(2)
  same([await widths(), blocksOf(await saved(page))[0].rows.at(-1)], [[[2, 2, 2, 2], 2], ['r3c0', 'r3c1']], 'the last row too')
  same(errors.splice(0), [], '…with no error on the page')
})

// 30,000 cells over 30,000 rows of none: 210 KB, and 900 million cells if every
// row is filled out to the width of the first.
await scene(onePage({ id: 't', type: 'table', rows: [['wide', ...Array(29998).fill(''), 'far'], ...Array.from({ length: 30000 }, () => [])], html: 'x' }), 'one very wide row over many empty ones', async (page) => {
  const table = async () => blocksOf(await saved(page))[0].rows
  const said = await page.locator('.sp-tb-more').innerText()
  ok(/of 30001\./.test(said) && /of 30000 columns/.test(said), 'one wide row over many empty ones: the file opens and says its true size', said)
  await page.locator(cell(7, 3)).click()
  await page.keyboard.type('typed')
  await leave(page)
  let rows = await table()
  same([rows.length, rows[0].length, rows[0][29999], rows[7]?.[3]], [30001, 30000, 'far', 'typed'], '…a cell its row had not stored takes what is typed in it, and the rest is as it was')
  await page.locator(cell(0, 0)).click()
  await page.locator('.sp-b-table').hover()
  await page.locator('.sp-tb-tools button').nth(2).dispatchEvent('mousedown')
  await page.waitForTimeout(300)
  rows = await table()
  same([rows.length, Math.max(...rows.map((r) => r.length)), rows[6]?.[3]], [30000, 30000, 'typed'], '…and with the wide row removed the table keeps its columns')
})

/** Do this in the page, and the ms until it has been painted. */
const painted = (page, what) => page.evaluate((what) => new Promise((done) => {
  const t = performance.now()
  if (what === 'more') document.querySelector('[data-table-all]').click()
  else window.bento.updateBlock('z', { html: what })
  requestAnimationFrame(() => setTimeout(() => done(Math.round(performance.now() - t)), 0))
}), what)
const drawnOf = (page) => page.evaluate(() => [document.querySelectorAll('.sp-tb tr').length, document.querySelectorAll('.sp-tb col').length])
// "Show all" on a table bigger than a browser lays out at a go
await scene(onePage({ id: 't', type: 'table', rows: [['wide', ...Array(2998).fill(''), 'far'], ...Array.from({ length: 3000 }, () => [])], html: 'x' }), 'more and more of a very big table', async (page) => {
  const label = () => page.locator('[data-table-all]').first().innerText()
  same(await label(), 'Show more', 'the button under a table of nine million cells offers more of it, not all')
  await painted(page, 'more')
  const [r1, c1] = await drawnOf(page)
  ok(r1 > 400 && c1 > 32 && r1 * c1 < 150000, '…and draws more rows and more columns, few enough to lay out', [r1, c1])
  await painted(page, 'more')
  const [r2, c2] = await drawnOf(page)
  ok(r2 > r1 && c2 > c1 && r2 * c2 < 300000, '…and more again when pressed again', [r2, c2])
})
await scene(onePage({ id: 't', type: 'table', rows: [['wide', ...Array(2998).fill(''), 'far'], ...Array.from({ length: 3000 }, () => [])], html: 'x' }), 'a word far along a very wide row', async (page) => {
  await page.locator('[data-edit="z"]').click()
  await page.keyboard.press('ControlOrMeta+f')
  await page.locator('.sp-findbar input').nth(0).fill('far')
  await page.locator('.sp-findbar input').nth(0).press('Enter', { timeout: 40000 })
  await page.locator('.sp-tb-cell[data-r="0"][data-c="2999"]').waitFor({ timeout: 40000 })
  const [rows, cols] = await drawnOf(page)
  ok(rows * cols < 150000, 'Find goes to the last column of a very wide table without laying out 400 rows of it', [rows, cols])
})
// Every column has a grip placed over its edge. Measured one at a time, each
// had the whole table laid out again.
for (const [name, of, press] of [
  ['columns of a wide table', (n) => [{ id: 't', type: 'table', rows: [Array.from({ length: n }, (_, i) => `a${i}`), ['z']], html: 'x' }], true],
  ['small tables on a page', (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, type: 'table', rows: [['a', 'b']], html: 'a' })), false],
]) {
  const took = []
  for (const n of [300, 2400]) await scene(onePage(...of(n)), name, async (page) => {
    took.push(await painted(page, press ? 'more' : 'drawn again'))
    const off = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.sp-tb-wrap')].slice(-3).flatMap((w) => {
      const cells = w.querySelector('tr').children
      return [...w.querySelectorAll('.sp-tb-grip')].map((g, c) => Math.abs(g.offsetLeft - (cells[c].offsetLeft + cells[c].offsetWidth - 3)))
    })))
    ok(off <= 1, `${n} ${name}: every grip is over its column's edge`, off)
  })
  ok(took[1] < took[0] * 20 + 300, `${name}: eight times as many do not take many times as long`, `${took[0]} ms, then ${took[1]} ms`)
}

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
  ['a web table with merged cells', { type: 'p', html: '' },
    { 'text/html': '<table><tr><td colspan=2>AB</td><td>C</td></tr><tr><td colspan=1000>rule</td></tr><tr><td rowspan=2>a</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>', 'text/plain': 'x' },
    ['table:[["AB","","C"],["rule","",""],["a","b","c"],["","d","e"]]']],
  ['a web list with to-dos', { type: 'p', html: '' },
    { 'text/html': '<ul><li><label><input type=checkbox checked> done</label></li><li><input type=checkbox> open<ul><li>plain<ul><li><p><input type=checkbox checked>deep</p></li></ul></li></ul></li></ul>', 'text/plain': 'x' },
    ['todo:done', 'todo:open', 'bullet:plain', 'todo:deep']],
  ['spreadsheet cells as text', { type: 'p', html: '' }, { 'text/plain': 'a\tb\n1\t2 & 3' }, ['table:[["a","b"],["1","2 &amp; 3"]]']],
  ['markdown', { type: 'p', html: '' }, { 'text/plain': '# Title\n\n- one\n- [x] two\n\n| A | B |\n| - | --- |\n| 1 | List<String> |\n' },
    ['h1:Title', 'bullet:one', 'todo:two', 'table:[["A","B"],["1","List&lt;String&gt;"]]']],
  ['source code with a comment', { type: 'p', html: '' }, { 'text/plain': '# setup\ndef __init__(self, *args, **kw):\n    self.x = a*b*c\n    return __all__' },
    ['h1:setup', 'p:def __init__(self, *args, **kw):', 'p:    self.x = a*b*c', 'p:    return __all__']],
  ['a log', { type: 'p', html: '' }, { 'text/plain': '- run step\nPATH is C:\\_tmp\\*new\nkeep {#anchor}\n<details>\n2024. was good\n1. one\n2. two\n7. seven' },
    ['bullet:run step', 'p:PATH is C:\\_tmp\\*new', 'p:keep {#anchor}', 'p:&lt;details&gt;', 'p:2024. was good', 'number:one', 'number:two', 'p:7. seven']],
  ['a list with to-dos and levels', { type: 'p', html: '' }, { 'text/plain': 'Buy:\n- milk\n  - oat *or* soy\n- [x] eggs\n> so\n> it goes' },
    ['p:Buy:', 'bullet:milk', 'bullet:oat *or* soy', 'todo:eggs', 'quote:so<br>it goes']],
  ['markdown that says more than it means', { type: 'p', html: '' },
    { 'text/plain': '| A | B |\n|---|---|\n| 1 | 2 | extra |\n\n**Note** {#anchor}\n\nin C:\\_tmp\\*new, def __init__(*args, **kw)\n\n2024. was good\n\n</details>' },
    ['table:[["A","B",""],["1","2","extra"]]', 'p:<strong>Note</strong> {#anchor}', 'p:in C:\\_tmp\\*new, def __init__(*args, **kw)', 'p:2024. was good', 'p:&lt;/details&gt;']],
  ['struck-out words', { type: 'p', html: '' }, { 'text/html': '<p>We do <del>not</del> agree</p><p>two</p>', 'text/plain': 'x' }, ['p:We do <s>not</s> agree', 'p:two']],
  ['a list in an empty bullet', { type: 'bullet', html: '' }, { 'text/plain': '- one\n- two' }, ['bullet:one', 'bullet:two']],
  ['a heading over an empty heading', { type: 'h1', html: '' }, { 'text/html': '<h2>H</h2><p>t</p>', 'text/plain': 'x' }, ['h2:H', 'p:t']],
  ['lines in a list item', { type: 'bullet', html: 'start:' }, { 'text/plain': 'Alpha\nBeta' }, ['bullet:start:Alpha', 'bullet:Beta']],
  ['web paragraphs in code', { type: 'code', html: 'start:' }, { 'text/html': '<p>Alpha</p><p>Beta</p>', 'text/plain': 'Alpha\nBeta' }, ['code:start:Alpha\nBeta']],
  ['ONE line (as before)', { type: 'p', html: 'start:' }, { 'text/plain': 'Alpha **one**' }, ['p:start:Alpha **one**']],
  ['ONE web line (as before)', { type: 'p', html: 'start:' }, { 'text/html': '<b>Alpha</b> one', 'text/plain': 'Alpha one' }, ['p:start:<strong>Alpha</strong> one']],
]) await scene(onePage({ id: 'a', ...block }), name, async (page) => {
  await paste(page, clip)
  await leave(page)
  const got = shape(await saved(page)).map((s) => s.replace(/&nbsp;|\u00a0/g, ' ').replace(/ $/, '').replace(/<b>(.*?)<\/b>/g, '<strong>$1</strong>'))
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
// A page chooses how many columns and rows its cells span, and copying is all it
// takes. 20 KB each: half a million columns by 900 rows, and 900 by 1,100.
for (const [name, span] of [['colspan', 1000], ['rowspan', 65534]]) await scene(onePage({ id: 'a', type: 'p', html: 'start' }), `a paste of many ${name}s`, async (page) => {
  await page.locator('[data-edit="z"]').click()
  await page.keyboard.type('unsaved ')
  await paste(page, { 'text/html': `<table><tr>${`<td ${name}=${span}>x`.repeat(500)}${'<tr><td>y'.repeat(900)}</table>`, 'text/plain': 'x' })
  const [cells, xs, ys, z] = await page.evaluate(() => {
    const b = window.bento.doc.pages[0].blocks
    const all = (b.find((x) => x.type === 'table')?.rows ?? []).flat()
    return [all.length, all.filter((c) => c === 'x').length, all.filter((c) => c === 'y').length, b.at(-1).html]
  })
  ok(cells < 250000, `many cells with ${name}=${span}: the blanks between them are kept few`, cells)
  same([xs, ys, /unsaved/.test(z)], [500, 900, true], '…every word of it is there, and so is what was typed before')
})
// …and one table after another, each asking for a little less than is too much
for (const [name, table, xs, ys] of [
  ['tables of merged cells', `<table>${'<tr><td colspan=1000>x<td>y'.repeat(195)}</table>`, 195, 195],
  ['tables with one wide row', `<table><tr>${'<td>'.repeat(440)}x${'<tr><td>y'.repeat(440)}</table>`, 1, 440],
]) await scene(onePage({ id: 'a', type: 'p', html: 'start' }), `a paste of many ${name}`, async (page) => {
  const N = 15
  await paste(page, { 'text/html': table.repeat(N), 'text/plain': 'x' })
  const [tables, cells, x, y] = await page.evaluate(() => {
    const of = window.bento.doc.pages[0].blocks.filter((b) => b.type === 'table').map((b) => b.rows.flat())
    return [of.length, of.reduce((n, c) => n + c.length, 0), ...['x', 'y'].map((w) => of.reduce((n, c) => n + c.filter((v) => v === w).length, 0))]
  })
  ok(cells < 250000, `${N} ${name}: the blanks of all of them together are kept few`, cells)
  same([tables, x, y], [N, xs * N, ys * N], '…and every table and word is there')
  const drawn = await page.locator('.sp-tb-cell').count()
  ok(drawn < 120000, '…and the page draws no more of them than it can lay out', drawn)
  if (xs === 1) {
    const rows = () => page.locator('.sp-b-table').last().locator('tr').count()
    const before = await rows()
    await page.locator('[data-table-all]').last().click({ timeout: 40000 })
    const after = await rows()
    ok(before < 400 && after > before, '…with more of the last one under its button', [before, after])
  }
})
// a picture's file beside html: the cells win only when there are cells
for (const [name, html, want] of [
  ['a mail picture laid out in a table', '<table><tr><td><img src="cid:x"></td><td>&nbsp;</td></tr></table>', ['p:start', 'image:']],
  ['spreadsheet cells with their picture', '<table><tr><td>1</td><td>2</td></tr></table>', ['p:start', 'table:[["1","2"]]']],
]) await scene(onePage({ id: 'a', type: 'p', html: 'start' }), name, async (page) => {
  await page.locator('[data-edit="a"]').click()
  await page.keyboard.press('End')
  await page.evaluate(async (h) => {
    const c = Object.assign(document.createElement('canvas'), { width: 60, height: 60 })
    c.getContext('2d').fillRect(0, 0, 60, 60)
    const d = new DataTransfer()
    d.items.add(new File([await new Promise((r) => c.toBlob(r))], 'i.png', { type: 'image/png' }))
    d.setData('text/html', h)
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))
  }, html)
  await page.waitForTimeout(600)
  same(shape(await saved(page)), want, `${name}: ${want[1].split(':')[0]}`)
})
// A form and a document answer to the names of what is inside them, so a walk
// over `form.childNodes` can be handed a list of its own choosing.
const NAMES = ['childNodes', 'firstChild', 'parentNode', 'attributes', 'remove', 'textContent', 'after', 'replaceWith', 'querySelectorAll', 'tagName']
const evil = (id, names) => `hi <form id=${id}>words<img src=x onerror="window.ran=1"></form>${names.map((n) => `<input form=${id} name=${n}><input form=${id} name=${n}>`).join('')} end`
const evilDoc = '<form name=body id=d>hi<img src=x onerror="window.ran=1"></form><input form=d name=childNodes><input form=d name=childNodes>'
for (const [name, html, want] of [
  ['childNodes', evil('f', ['childNodes']), 'hi words end'],
  ['body', evilDoc, 'hi'],
  ['every other name', evil('g', NAMES), 'hi words end'],
]) await scene(onePage({ id: 'a', type: 'p', html }, { id: 't', type: 'table', rows: [[html.replace(/=[fg]\b/g, '=c')]], html: '' },
    { id: 'i', type: 'image', src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', caption: html.replace(/=[fg]\b/g, '=e') }), `a form hiding its ${name}`, async (page) => {
  await page.waitForTimeout(300)
  same(await page.evaluate(() => [window.ran ?? 0, [...document.querySelectorAll('.sp-page-inner [data-block-id] *')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length]),
    [0, 0], `a form that hides its contents behind the name ${name}: nothing in it runs or reaches the page`)
  const said = (await page.locator('[data-edit="a"]').innerText()).trim()
  ok(said === want, '…and its words are shown', said)
})
await scene(onePage({ id: 'a', type: 'p', html: 'x<img name=createTextNode><img name=createElement><div>y</div><form>z</form>' }), 'a file that hides the document’s methods', async (page) => {
  const said = await page.locator('[data-edit="a"]').innerText()
  ok(said.trim() === 'x y z', 'pictures named after the document’s methods do not stop the file from opening', said)
})
// Reading html must cost what its length costs, however it is nested. Each of
// these took the square of it or worse. Eight times the html, timed twice and the
// quicker taken: about 8 times as long now, 60 times or far more before.
for (const [name, n, unit, tail] of [
  ['nested forms', 75, '<form><div></form>', ''],
  ['forms round many marks', 25, '<form><div></form>', '<i></i>'],
  ['empty paragraphs between empty marks', 2500, '<i></i><p></p>', ''],
  ['tags', 2500, '#a ', ''],
]) await scene(onePage({ id: 'a', type: 'p', html: '' }), name, async (page) => {
  const time = (n) => page.evaluate(({ unit, tail, n }) => {
    const html = unit.repeat(n) + tail.repeat(n) + 'hi'
    const once = () => { const t = performance.now(); window.bento.updateBlock('a', { html }); return performance.now() - t }
    return Math.round(Math.min(once(), once()))
  }, { unit, tail, n })
  const [small, big] = [await time(n), await time(n * 8)]
  ok(big < small * 20 + 300, `${name}: eight times the html does not take many times as long`, `${small} ms, then ${big} ms`)
  const words = (await page.locator('[data-edit="a"]').textContent()).trim()
  ok(words === (/</.test(unit) ? '' : unit.repeat(n * 8)) + 'hi', '…and its words are shown', words)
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

await scene([{ id: 'p0', title: 'Page', blocks: [
    { id: 'k', type: 'p', html: '<kbd>K</kbd>1 x<del>gone</del>y' },
    { id: 'l', type: 'pagelink', page: 'p1', html: '<a href="#p/p1">Two</a>' },
    { id: 'e', type: 'embed', page: 'p1', html: '<a href="#p/p1">Two</a>' }, last] },
    { id: 'p1', title: 'Two', blocks: [{ id: 'q', type: 'p', html: 'body' }] }], 'a page renamed by Replace', async (page) => {
  await page.locator('[data-edit="z"]').click()
  await page.keyboard.press('ControlOrMeta+f')
  const [find, put] = [page.locator('.sp-findbar input').nth(0), page.locator('.sp-findbar input').nth(1)]
  const count = async (q) => { await find.fill(q); return page.locator('.sp-findcount').innerText() }
  same([await count('K1'), await count('xgoney'), await count('Two')], ['1 found', '1 found', '3 found'], 'words a small tag runs through are found as they read')
  await put.fill('Dos')
  await page.locator('.sp-findbar button').nth(2).click()
  await page.waitForTimeout(150)
  same([page.asked.map((m) => Number(/\d+/.exec(m)?.[0])), await count('Two'), await count('Dos')], [[1], 'none', '3 found'], 'one title is changed, and every card for it with it')
  const doc = await saved(page)
  same([doc.pages[1].title, ...doc.pages[0].blocks.slice(1, 3).map((b) => b.html)], ['Dos', '<a href="#p/p1">Dos</a>', '<a href="#p/p1">Dos</a>'], '…and so is what an older version shows for them')
})

console.log('splitting a block before a space')
await scene(onePage({ id: 'a', type: 'p', html: 'hello world' }), 'split and join', async (page) => {
  const blocks = () => page.evaluate(() => window.bento.doc.pages[0].blocks.map((b) => b.html))
  await page.locator('[data-edit="a"]').click()
  await page.keyboard.press('Home')
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  same(await blocks(), ['hello', 'world', 'other'], 'Enter before a space leaves none at the start of the new block')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  same(await blocks(), ['helloworld', 'other'], '…and Backspace joins the two again')
})

console.log('restoring an earlier version')
await scene(onePage({ id: 'a', type: 'p', html: 'first' }, { id: 'c', type: 'code', html: '\n    def f(x):\n        return x' }), 'a restored version', async (page) => {
  const state = async () => page.evaluate(() => ({
    kept: Object.keys(window.bento.doc.assets ?? {}).length,
    used: window.bento.doc.pages[0].blocks.filter((b) => b.type === 'image').length,
    shown: [...document.querySelectorAll('.sp-b-image img')].filter((i) => i.naturalWidth > 0).length,
  }))
  await page.locator('[data-edit="a"]').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' one')
  await saved(page)
  await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = c.height = 80
    c.getContext('2d').fillRect(0, 0, 40, 40)
    const png = await new Promise((r) => c.toBlob(r))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  })
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForSelector('.sp-b-image img')
  await page.waitForTimeout(300)
  await saved(page)
  same(await state(), { kept: 1, used: 1, shown: 1 }, 'control: a picture is pasted, kept and shown')

  for (const button of await page.locator('button[aria-haspopup]').filter({ visible: true }).all()) {
    await button.click()
    const item = page.getByText('Version history…').filter({ visible: true })
    if (await item.count()) { await item.first().click(); break }
    await page.keyboard.press('Escape')
  }
  await page.locator('.sp-ab-version').last().click()
  await page.waitForTimeout(400)
  same((await state()).used, 0, 'the version from before it has no picture')
  const code = () => page.evaluate(() => window.bento.doc.pages[0].blocks.find((b) => b.id === 'c').html)
  const want = '\n    def f(x):\n        return x'
  same(await code(), want, 'a restored code block keeps its first line’s indent and the blank line above it')
  same(await page.locator('[data-block-id="c"] code').textContent(), want, '…and shows them')

  await page.evaluate(() => document.activeElement?.blur())
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(400)
  same(await state(), { kept: 1, used: 1, shown: 1 }, '⌘Z brings the picture back, not only the place it was in')
  const doc = await saved(page)
  same(Object.keys(doc.assets ?? {}).length, 1, '…and the file saved after it holds the picture')

  await page.locator('[data-block-id="c"] code').click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('1')
  await leave(page)
  same(blocksOf(await saved(page)).find((b) => b.id === 'c').html, `${want}1`, 'typing at the end of a code block keeps how it starts')
})

same(errors, [], 'no errors on the page')
await browser.close()
server.close()
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
