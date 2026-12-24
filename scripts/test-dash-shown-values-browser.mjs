// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What the grid shows is what every total, pivot, dashboard and filter uses,
// and unticking one value in a pivot filter leaves out one value — measured in
// the packaged document.
//
//   npm run build:single --prefix dash && node scripts/test-dash-shown-values-browser.mjs
//   (PLAYWRIGHT_MODULE / CHROME_PATH as the other dash browser rigs take them;
//    DASH_SHELL points it at another build)
//
//   CELL FORMULAS  type `=1000+A2` over an amount: the footer, a pivot, a KPI
//                  tile and the column filter follow; so they do when the
//                  formula's input changes, on undo and redo, from another
//                  sheet, and after a row above it is deleted. A total of the
//                  formula's own column is #CYCLE! and nothing hangs.
//   PIVOT FILTER   a column of 400 values, of which the list shows 300. Untick
//                  one: one is left out. Tick it again: "All". Saved and
//                  reopened it is the same, and stored as `notEquals`, which
//                  every earlier version reads.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let checks = 0
let failures = 0
function ok(cond, msg) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) } else console.log(`  ok    ${msg}`)
}
const eq = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want), `${msg} (${JSON.stringify(got)}${JSON.stringify(got) === JSON.stringify(want) ? '' : `, want ${JSON.stringify(want)}`})`)
async function section(name, fn) {
  console.log(`\n${name}`)
  try { await fn() } catch (e) { ok(false, `${name}: the section could not run — ${String(e.message).split('\n')[0]}`) }
}

const shell = readFileSync(process.env.DASH_SHELL || new URL('../dash/dist-single/Bento_Dash.bento.html', import.meta.url), 'utf8')
const BLOCK = /<script type="application\/bento\+json" id="bento-doc">[\s\S]*?<\/script>/
const tmp = mkdtempSync(join(tmpdir(), 'dash-shown-'))
let files = 0
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const N = 800
const KEYS = 400
const amounts = Array.from({ length: N }, (_, i) => i % 10)
const SUM = amounts.reduce((a, b) => a + b, 0)
const raw = (v) => ({ enc: 'raw', v })
const DOC = {
  format: 'bento/dash', version: 1, policy: 'bento-dash-1', docId: 'shown-values', title: 'Shown',
  sheets: [
    {
      id: 't1', name: 'Big', kind: 'table', rids: [[1, N]], nextRid: N + 1, steps: [], totals: { amount: 'sum' },
      columns: [
        { id: 'n', name: 'N', type: 'number' }, { id: 'region', name: 'Region', type: 'text' },
        { id: 'k', name: 'Key', type: 'text' }, { id: 'amount', name: 'Amount', type: 'number' },
      ],
      data: {
        n: raw(amounts.map((_, i) => i + 1)), region: raw(amounts.map((_, i) => ['North', 'South'][i % 2])),
        k: raw(amounts.map((_, i) => `key${i % KEYS}`)), amount: raw(amounts),
      },
    },
    { id: 'p1', name: 'Piv', kind: 'pivot', pivot: { from: 't1', rows: ['region'], cols: [], values: [{ col: 'amount', fn: 'sum' }], filters: [{ col: 'k' }] } },
    { id: 'c1', name: 'Calc', kind: 'canvas', cells: { A1: { v: 5 } } },
  ],
  views: [{ id: 'v', name: 'D', w: 12, h: 5, tiles: [{ id: 'k', kind: 'kpi', x: 0, y: 0, w: 3, h: 1, title: 'Kpi', bind: { sheet: 't1', col: 'amount', agg: 'sum' } }] }],
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const errors = []
async function open(json) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.route(/^https?:/, (r) => r.abort())
  const p = await ctx.newPage()
  p.setDefaultTimeout(5000)
  p.on('dialog', (d) => d.accept())
  p.on('pageerror', (e) => errors.push(e.message))
  const file = join(tmp, `${++files}.bento.html`)
  writeFileSync(file, shell.replace(BLOCK, () => '<script type="application/bento+json" id="bento-doc">\n' + json.replace(/</g, '\\u003c') + '\n</scr' + 'ipt>'))
  await p.goto(pathToFileURL(file).href)
  await p.waitForFunction(() => window.bento?.doc)
  await p.waitForFunction(() => document.querySelector('.dg-tot, .dxp-grand'))
  await p.waitForTimeout(200)
  return p
}
const num = (s) => Number(String(s).replace(/[^0-9.-]/g, ''))
const footer = async (p) => num(await p.evaluate(() => [...document.querySelectorAll('.dg-tot')].map((x) => x.innerText).join(' ')))
const cell = (p, row, ci) => p.locator('.dg-row').nth(row).locator(`[data-ci="${ci}"]`)
const tab = async (p, name) => { await p.locator('.dx-tab', { hasText: name }).first().click(); await p.waitForTimeout(150) }
const type = async (p, row, ci, text) => {
  await cell(p, row, ci).click()
  await p.keyboard.type(text)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(150)
}
const grand = async (p) => num(await p.evaluate(() => [...document.querySelectorAll('.dxp-grand td')].pop()?.textContent))
const pivot = async (p) => { await tab(p, 'Piv'); const v = await grand(p); await tab(p, 'Big'); return v }
const kpi = async (p) => {
  await p.locator('[data-act="dashboard"]').evaluate((e) => e.click())
  await p.waitForTimeout(200)
  const v = num(await p.evaluate(() => document.querySelector('.dbx-kpi').innerText.split('\n')[1] ?? ''))
  await p.locator('[data-act="dashboard"]').evaluate((e) => e.click())
  await p.waitForTimeout(100)
  return v
}

try {
  await section('formulas typed into cells', async () => {
    const p = await open(JSON.stringify(DOC))
    eq([await footer(p), await pivot(p), await kpi(p)], [SUM, SUM, SUM], 'to begin with, the footer, the pivot and the tile agree')

    // row 2 (index 1) stores 1
    await type(p, 1, 3, '=1000+A1')
    const one = SUM - 1 + 1001
    eq(await cell(p, 1, 3).innerText(), '1001', 'the cell shows the result')
    eq(await footer(p), one, 'the footer counts it')
    eq(await pivot(p), one, 'the pivot counts it')
    eq(await kpi(p), one, 'the dashboard counts it')

    await type(p, 0, 0, '500')
    const two = SUM - 1 + 1500
    eq([await footer(p), await pivot(p), await kpi(p)], [two, two, two], 'change the formula’s input and all three follow')
    await p.keyboard.press(`${MOD}+z`); await p.waitForTimeout(150)
    eq([await footer(p), await pivot(p)], [one, one], 'undo takes them back')
    await p.keyboard.press(`${MOD}+Shift+z`); await p.waitForTimeout(150)
    eq(await footer(p), two, 'and redo forward')

    await p.locator('.dg-h[data-col="amount"] .dg-filter').click()
    await p.locator('.dfx-op').selectOption('>')
    await p.locator('.dfx-a').fill('900')
    await p.locator('.dfx [data-a="apply"]').click()
    await p.waitForTimeout(200)
    eq(await p.evaluate(() => [...document.querySelectorAll('.dg-row')].map((r) => r.innerText.split('\n')).filter((x) => x.includes('1500')).length), 1, 'a filter for "greater than 900" finds the row')
    await p.locator('.dg-h[data-col="amount"] .dg-filter').click()
    await p.locator('.dfx [data-a="clearcol"]').click()
    await p.keyboard.press('Escape'); await p.waitForTimeout(150)

    await type(p, 3, 3, '=Calc!A1*100')
    const three = two - 3 + 500
    eq(await footer(p), three, 'a formula that reads another sheet counts')
    await p.evaluate(() => window.bento.commit({ op: 'setCanvasCells', sheet: 'c1', cells: { A1: { v: 6 } } }))
    await p.waitForTimeout(150)
    eq([await footer(p), await pivot(p)], [three + 100, three + 100], 'and follows when that sheet changes')

    await type(p, 5, 3, '=1/0')
    eq([await footer(p), await pivot(p)], [three + 100 - 5, three + 100 - 5], 'an error is left out of a total, as it is in a formula column')

    const at = Date.now()
    await type(p, 6, 3, '=Amount*2')
    eq(await cell(p, 6, 3).innerText(), '#CYCLE!', 'a formula that uses its own column row by row says so')
    ok(Date.now() - at < 4000, 'at once')
    await p.keyboard.press(`${MOD}+z`); await p.waitForTimeout(150)
    eq(await cell(p, 6, 3).innerText(), '6', 'and undo restores the number')

    const q = await open(await p.evaluate(() => JSON.stringify(window.bento.doc)))
    eq(await footer(q), three + 100 - 5, 'the reopened file says the same')
  })

  await section('one value unticked in a pivot filter', async () => {
    const p = await open(JSON.stringify(DOC))
    await tab(p, 'Piv')
    const boxes = () => p.locator('.dpf-check .dpf-check-item:not(.dpf-check-all) input')
    const pick = async (key) => { await p.locator(`.dpf-check input[data-k="t:${key}"]`).click(); await p.waitForTimeout(150) }
    const all = () => p.evaluate(() => document.querySelector('.dpf-check-all input').checked)
    const saved = () => p.evaluate(() => window.bento.doc.sheets[1].pivot.filters)
    const label = () => p.locator('.dpf-filter-btn').innerText()
    // every value of `keyN` is N % 10, on N/KEYS rows
    const per = N / KEYS
    await p.locator('.dpf-filter-btn').click()
    eq([await boxes().count(), await grand(p)], [300, SUM], 'the list shows 300 of the 400 values, and all are counted')
    await pick('key1')
    eq(await grand(p), SUM - 1 * per, 'untick one, and one is left out')
    await pick('key12')
    eq(await grand(p), SUM - 3 * per, 'untick another, and two are')
    eq(await all(), false, '"(Select all)" is no longer ticked')
    ok(/2/.test(await label()), `the field says how many (${await label()})`)
    eq(await saved(), [{ col: 'k', pred: { op: 'notEquals', v: 'key1' } }, { col: 'k', pred: { op: 'notEquals', v: 'key12' } }],
      'the file says it in a filter every earlier version reads')

    const q = await open(await p.evaluate(() => JSON.stringify(window.bento.doc)))
    await tab(q, 'Piv')
    eq(await grand(q), SUM - 3 * per, 'the reopened file has the same total')
    eq(await q.locator('.dpf-filter-btn').count(), 1, 'and one field in Filters, not one per value')
    await q.locator('.dpf-filter-btn').click()
    eq(await q.evaluate(() => [...document.querySelectorAll('.dpf-check .dpf-check-item:not(.dpf-check-all) input')].filter((x) => !x.checked).map((x) => x.dataset.k)), ['t:key1', 't:key12'], 'with those two boxes empty')

    await pick('key1')
    await pick('key12')
    eq([await grand(p), await all(), await saved()], [SUM, true, [{ col: 'k' }]], 'tick both again and it is "All"')

    await p.locator('.dpf-check-all input').click(); await p.waitForTimeout(150)
    await pick('key3')
    eq([await grand(p), await saved()], [3 * per, [{ col: 'k', pred: { op: 'isOneOf', values: ['key3'] } }]], 'from none, ticking one keeps only that one')
  })

  await section('a saved list keeps its meaning', async () => {
    const doc = structuredClone(DOC)
    // key399 is past the 300 listed
    doc.sheets[1].pivot.filters = [{ col: 'k', pred: { op: 'isOneOf', values: ['key3', 'key399'] } }]
    const p = await open(JSON.stringify(doc))
    await tab(p, 'Piv')
    eq(await grand(p), 2 * (3 + 9), '"only these two" is only those two')
    await p.locator('.dpf-filter-btn').click()
    await p.locator('.dpf-check input[data-k="t:key4"]').click(); await p.waitForTimeout(150)
    eq(await grand(p), 2 * (3 + 9 + 4), 'ticking a third keeps the one the list does not show')
  })

  await section('Find and an edit', async () => {
    const p = await open(JSON.stringify({ ...DOC, views: [], sheets: [{
      id: 's', name: 'S', kind: 'table', rids: [[1, 4]], nextRid: 5, steps: [], totals: { n: 'sum' }, cells: { 'a:4': { f: '=B4' } },
      columns: [{ id: 'a', name: 'A', type: 'text' }, { id: 'b', name: 'B', type: 'text' }, { id: 'n', name: 'N', type: 'number' }],
      data: { a: raw(['foo', 'foo', 'x', 'y']), b: raw(['q', 'r', 's', 'foo2']), n: raw([1, 2, 3, 4]) },
    }] }))
    const hits = () => p.evaluate(() => window.__find.results().map((h) => `${h.row}:${h.colId}=${h.text}`).sort())
    await p.evaluate(() => window.__find.setQuery('foo'))
    eq(await hits(), ['0:a=foo', '1:a=foo', '3:a=foo2', '3:b=foo2'], 'Find sees the plain cells and the result of a formula')
    await p.locator('.dx-find-rt').click()
    await p.locator('.dx-find-r').fill('bar')
    await p.locator('.dx-find-ra').first().click()
    await p.waitForTimeout(300)
    eq(await hits(), [], 'after Replace all it lists nothing that has been replaced')
    await p.evaluate(() => window.__find.setQuery('zed'))
    await type(p, 3, 1, 'zed')
    eq(await hits(), ['3:a=zed', '3:b=zed'], 'and an edit brings up the formula that shows it, too')
  })
  eq(errors, [], 'no page errors')
} finally {
  await browser.close()
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
