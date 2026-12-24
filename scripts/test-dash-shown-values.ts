#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Every reader of a dataset column reads what the grid shows.
//
//   node scripts/test-dash-shown-values.ts
//
// A formula typed into a dataset cell is kept beside the column (`sheet.cells`)
// and leaves the old number in it. Totals, pivots, dashboards, filters, queries,
// joins and Find read the column, so they went on using the old number while the
// cell showed the new one. `shownColumns` is the one map they all take now; this
// checks the map, and the readers that build it themselves. The ones only a
// running app has are in test-dash-shown-values-browser.mjs.

import { registerHooks } from 'node:module'
import * as cellformula from '../dash/src/cellformula.ts'
import { recalc, isErr, type Vec } from '../dash/src/formula.ts'
import { sourceOf } from '../dash/src/steps.ts'
import { runSql, sqlRows } from '../dash/src/sql.ts'
import { sheetCsv } from '../dash/src/csvout.ts'
import { exportXlsx } from '../dash/src/xlsx.ts'
import { previewMarkup } from '../dash/src/preview.ts'
import { planTableSplit } from '../dash/src/tocolumns.ts'
import type { DashDoc, TableSheet } from '../dash/src/model.ts'

registerHooks({
  load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)
  },
})
const { buildTarget } = await import('../dash/src/find.ts')
const { runPivot } = await import('../dash/src/pivot.ts')

// Red-on-base runs this over the old code, where readers took `recalc`'s map.
const shownColumns: (doc: DashDoc, sheet: TableSheet) => Map<string, Vec> =
  Reflect.get(cellformula, 'shownColumns') ?? ((_: DashDoc, s: TableSheet) => recalc(s).values)

let failures = 0
let checks = 0
function ok(cond: boolean, msg: string): void {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) } else console.log(`  ok    ${msg}`)
}
const eq = (got: unknown, want: unknown, msg: string): void =>
  ok(JSON.stringify(got) === JSON.stringify(want), `${msg} (${JSON.stringify(got)})`)

type Col = [name: string, values: unknown[], formula?: string]
function table(name: string, cols: Col[], cells: Record<string, unknown> = {}): TableSheet {
  return {
    id: name.toLowerCase(), name, kind: 'table', rids: [[1, cols[0][1].length]],
    columns: cols.map(([n, v, formula]) => ({
      id: n.toLowerCase(), name: n, type: typeof v[0] === 'string' ? 'text' : 'number', ...(formula ? { formula } : {}),
    })),
    data: Object.fromEntries(cols.map(([n, v]) => [n.toLowerCase(), { enc: 'raw', v }])),
    cells, steps: [],
  } as unknown as TableSheet
}
const book = (...sheets: unknown[]): DashDoc =>
  ({ format: 'bento/dash', version: 1, policy: 'bento-dash-1', docId: 'd', title: 'T', sheets }) as unknown as DashDoc
/** A column as shown, errors as their codes. */
const shown = (doc: DashDoc, sheet: TableSheet, col: string): unknown[] => {
  const v = shownColumns(doc, sheet).get(col) ?? (sheet.data[col] as { v: unknown[] }).v
  return Array.from(v, (x) => (isErr(x) ? String(x) : x))
}
const one = (cols: Col[], cells: Record<string, unknown>, col: string): unknown[] => {
  const t = table('T', cols, cells)
  return shown(book(t), t, col)
}

console.log('\nthe map')
{
  const cols: Col[] = [['Region', ['N', 'S', 'N']], ['Amount', [10, 20, 30]], ['Double', [], 'Amount*2']]
  eq(one(cols, { 'amount:2': { f: '=B1+90' } }, 'amount'), [10, 100, 30], 'a formula in a cell is in its column')
  eq(one(cols, { 'amount:2': { f: '=B1+90' } }, 'double'), [20, 200, 60], 'and a formula column computes from it')
  eq(one(cols, { 'amount:2': { v: 5 } }, 'double'), [20, 10, 60], 'as it does from a corrected value')
  eq(one(cols, { 'amount:3': { f: '=C1' } }, 'amount'), [10, 20, 20], 'a cell may read the formula column on another row')
  eq(one(cols, { 'amount:1': { f: '=B2*2' }, 'amount:3': { f: '=C1' } }, 'amount'), [40, 20, 80],
    'and gets that row with ITS cell formula counted')
  eq(one(cols, { 'amount:2': { f: '=1/0' } }, 'amount'), [10, '#DIV/0!', 30], 'an error is the error, not 0')
  eq(one([['Amount', [1, 2]], ['Note', [0, 0]]], { 'amount:1': { f: '=9' }, 'note:1': { f: '=SUM(Amount)' } }, 'note'), [11, 0],
    'a formula that NAMES a column counts the formulas in it')
  eq(one([['Amount', [1, 2]], ['Share', [], 'Amount/SUM(Amount)'], ['Note', [0, 0]]],
    { 'amount:1': { f: '=6' }, 'note:2': { f: '=B1' } }, 'note'), [0, 0.75],
    'so does one that reads a formula column which looks down the column')
  const plain = table('P', [['Amount', [1, 2]]])
  ok(shownColumns(book(plain), plain).size === 0, 'a sheet with no formula has nothing in the map, and costs nothing')
}

console.log('\na formula that depends on itself')
{
  const by: Col = ['Region', ['x', 'y', 'x', '', '']], own = (cells: Record<string, unknown>, col = 'amount', more: Col[] = []): unknown[] =>
    one([by, ['Amount', [1, 20, 2, 99, null]], ...more], cells, col)
  eq(own({ 'amount:4': { f: '=SUM(Amount)' } }), [1, 20, 2, 23, null], 'a total typed into its own column adds up the rest of it, not the old number')
  eq(own({ 'amount:4': { f: '=SUMIF(Region,"x",Amount)' }, 'amount:5': { f: '=SUM(Amount)' } }), [1, 20, 2, 3, 23],
    'nor another total typed there')
  eq(own({ 'amount:4': { f: '=XLOOKUP("y",Region,Amount)*2' } }), [1, 20, 2, 40, null], 'a lookup in its own column works the same')
  eq(own({ 'amount:1': { f: '=B2*2' }, 'amount:4': { f: '=SUM(Amount)' } }), [40, 20, 2, 62, null], 'the other formulas in the column count')
  eq(own({ 'amount:4': { f: '=SUM(Amount)' } }, 'share', [['Share', [], 'Amount/MAX(Amount)']]), [1 / 23, 20 / 23, 2 / 23, 1, 0],
    'and a formula column over it is not circular')
  eq(own({ 'amount:4': { f: '=Amount*2' } }), [1, 20, 2, '#CYCLE!', null], 'used row by row, its own column is circular')
  eq(own({ 'amount:4': { f: '=SUM(Amount)+Amount' } }), [1, 20, 2, '#CYCLE!', null], 'also beside a total')
  eq(own({ 'amount:4': { f: '=SUM(Amount)' }, 'amount:1': { f: '=B4/2' } }), ['#CYCLE!', 20, 2, '#CYCLE!', null], 'a total and a cell that reads it are')
  eq(own({ 'amount:4': { f: '=SUM(B1:B4)' } }), [1, 20, 2, '#CYCLE!', null], 'and so is a range that holds its own cell')
  {
    const read = Reflect.get(cellformula, 'shownReader') as ((d: DashDoc) => (s: TableSheet) => Map<string, Vec>) | undefined
    const ts = ['P', 'Q', 'R'].map((n) => table(n, [['A', [1, 2]]], { 'a:1': { f: '=B9+5' } }))
    const get = read?.(book(...ts))
    ok(!!get && ts.every((t) => JSON.stringify(get(t).get('a')) === '[5,2]'), 'several sheets can be read from one evaluation')
  }
  eq(one([['Amount', [1, 2]], ['Double', [], 'Amount*2']], { 'amount:1': { f: '=SUM(Double)' } }, 'amount'), ['#CYCLE!', 2],
    'and so is the total of a column computed from it')
  eq(one([['Amount', [1, 2]], ['Double', [], 'Amount*2']], { 'amount:1': { f: '=B1' } }, 'amount'), ['#CYCLE!', 2],
    'and its own row of that column')
  eq(one([['Amount', [1, 2]], ['Double', [], 'Amount*2']], { 'amount:1': { f: '=B2' } }, 'amount'), [4, 2],
    'but another row of it is not')
}

console.log('\nthe readers')
{
  const sales = table('Sales', [['Region', ['N', 'S', 'N']], ['Amount', [10, 20, 30]]], { 'amount:2': { f: '=Rates!A1' } })
  const rates = { id: 'rates', name: 'Rates', kind: 'canvas', cells: { A1: { v: 100 } } }
  const doc = book(sales, rates)
  const computed = shownColumns(doc, sales) as Map<string, unknown[]>
  const spec = { from: 'sales', rows: [], cols: [], values: [{ col: 'amount', fn: 'sum' }] }
  ok(JSON.stringify(runPivot(sales, spec as never, { computed })).includes('140'), 'a pivot totals it')
  const find = buildTarget(doc, sales, null)
  eq(find.valueAt('amount', 1), 100, 'Find reads it, across sheets')
  eq((sourceOf as (s: TableSheet, d?: DashDoc) => { vec(c: string): Vec })(sales, doc).vec('amount'), [10, 100, 30], 'a pipeline steps over it')
  const q = runSql('SELECT region, SUM(amount) AS s FROM Sales GROUP BY region ORDER BY region', { doc } as never)
  eq(q.frame ? sqlRows(q.frame as never).map((r) => Object.values(r)) : q.issues, [['N', 40], ['S', 100]], 'a query groups it')
  const other = table('Other', [['Region', ['S']]])
  const price = table('Prices', [['Region', ['N', 'S']], ['Amount', [1, 2]]], { 'amount:2': { f: '=Rates!A1' } })
  const j = runSql('SELECT o.region, s.amount FROM Other o JOIN Prices s ON o.region = s.region', { doc: book(other, price, rates) } as never)
  ok(JSON.stringify(j.frame ? sqlRows(j.frame as never) : j.issues).includes('100'), `a join brings it over (${JSON.stringify(j.frame ? sqlRows(j.frame as never) : j.issues)})`)
  eq(sheetCsv(doc, sales).split('\r\n')[2], 'S,100', 'CSV writes it')
  const xlsx = await exportXlsx(doc, { store: true, computed: { sales: computed } } as never)
  const text = new TextDecoder().decode(xlsx.bytes)
  ok(text.includes('<v>100</v>') && !text.includes('<v>20</v>'), 'the Excel file carries it as the cell’s value, not the old number')
  const html = previewMarkup(book({ ...sales, totals: { amount: 'sum' } }, rates))!
  ok(html.includes('140') && html.includes('100') && !/>20</.test(html), 'the picture saved in the file shows it, and the total of it')
  const names = table('Names', [['Full', ['a b', 'c d']]], { 'full:2': { f: '="x y"' } })
  const plan = (planTableSplit as (...a: unknown[]) => { patches: unknown[] })(names, 'full', { by: ' ' }, { computed: shownColumns(book(names), names) })
  ok(JSON.stringify(plan.patches).includes('"y"'), 'Split column splits the text on screen')
}

console.log('\na sheet too large to compute for its picture')
{
  const n = 6000
  const big = table('Big', [['Amount', Array.from({ length: n }, () => 7)]], { 'amount:2': { f: '=123456' } })
  ;(big as { totals?: unknown }).totals = { amount: 'sum' }
  const html = previewMarkup(book(big))!
  ok(!html.includes('42000') && !html.includes('42,000'), 'draws no total rather than one over the old numbers')
  ok((html.match(/>7</g) ?? []).length < 60 && html.includes('>7<'), 'and still draws the cells that are only data')
}

console.log('\nthe cost')
{
  // 100,000 rows, five formulas. Generous: it is a guard against evaluating a
  // column once per row, which takes minutes, and not a benchmark.
  const n = 100_000
  const cells: Record<string, unknown> = {}
  for (let i = 1; i <= 5; i++) cells[`amount:${i * 1000}`] = { f: `=C${i * 1000 + 1}+SUM(Other)` }
  const t = table('T', [['Amount', Array.from({ length: n }, (_, i) => i)], ['Other', Array.from({ length: n }, () => 1)], ['Double', [], 'Amount*2']], cells)
  const at = performance.now()
  const v = shown(book(t), t, 'double')
  const ms = performance.now() - at
  eq(v[999], 2 * (2 * 1000 + n), 'right at 100,000 rows')
  ok(ms < 5000, `in ${Math.round(ms)} ms`)
}

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
