#!/usr/bin/env node
// CSV export: quoting, and formula injection.
//
//   node scripts/test-dash-csv-export.ts
//
// A spreadsheet opening a CSV evaluates any field starting = + - @ tab or CR.
// Dash's text cells can hold such text from a paste, a typo, or a stranger's
// form submission, so TEXT that starts that way is exported with a leading
// `'` (read as "text" by Excel and Sheets). Numbers are never touched.
//
// And the whole sheet: a formula goes out as the value on screen, never as a
// blank or as the old number stored under it.

import * as csvout from '../dash/src/csvout.ts'
import { parseDoc } from '../dash/src/model.ts'
import type { DashDoc, TableSheet } from '../dash/src/model.ts'

const { csvField } = csvout
// Red-on-base runs this over the old code, where main.ts read the stored columns inline.
const sheetCsv: (doc: DashDoc, sheet: TableSheet) => string = Reflect.get(csvout, 'sheetCsv') ?? ((_: DashDoc, s: TableSheet) => {
  const n = s.rids.reduce((a, [, c]) => a + c, 0)
  return [s.columns.map((c) => csvField(c.name)).join(','), ...Array.from({ length: n }, (_x, i) => s.columns.map((c) => {
    const d = s.data[c.id]
    return csvField(d?.enc === 'raw' ? d.v[i] : d?.enc === 'dict' ? (d.idx[i] == null ? null : d.dict[d.idx[i]!]) : null)
  }).join(','))].join('\r\n')
})

let failures = 0
let checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) }
  else console.log(`  ok    ${msg}`)
}

console.log('\nformula-leading text is escaped')
for (const [v, want] of [
  ['=HYPERLINK("http://x","click")', `"'=HYPERLINK(""http://x"",""click"")"`],
  ['=IMPORTXML("http://x","//a")', `"'=IMPORTXML(""http://x"",""//a"")"`],
  ['+1+1', "'+1+1"],
  ['-2+3', "'-2+3"],
  ['@SUM(A1)', "'@SUM(A1)"],
  ['\t=1', "'\t=1"],
  ['\r=1', `"'\r=1"`],
  // not text, but it exports as text: only a file made by hand holds one
  [['=cmd|calc'], "'=cmd|calc"],
] as const) {
  ok(csvField(v) === want, `${JSON.stringify(v)} → ${JSON.stringify(csvField(v))}`)
}

console.log('\nCONTROLS: ordinary values are untouched')
for (const [v, want] of [
  [-5, '-5'],
  [3.25, '3.25'],
  [true, 'true'],
  ['plain', 'plain'],
  ['a=b', 'a=b'],
  ['', ''],
  [null, ''],
  ['has, comma', '"has, comma"'],
  ['say "hi"', '"say ""hi"""'],
  ['two\nlines', '"two\nlines"'],
] as const) {
  ok(csvField(v) === want, `${JSON.stringify(v)} → ${JSON.stringify(csvField(v))}`)
}

console.log('\na sheet is written as the grid shows it')
const book = (sheet: Record<string, unknown>, ...more: unknown[]): DashDoc => {
  const r = parseDoc(JSON.stringify({
    format: 'bento/dash', version: 1, policy: 'bento-dash-1', docId: 'd', title: 't', modified: '2026-03-04T00:00:00Z',
    sheets: [{ id: 's', name: 'Sales', kind: 'table', steps: [], ...sheet }, ...more],
  }))
  if (!r.ok) throw new Error('fixture')
  return r.doc
}
{
  const d = book({
    // two runs of row ids, so a row's id is not its position
    rids: [[1, 2], [10, 2]],
    columns: [
      { id: 'who', name: 'Who', type: 'text' }, { id: 'qty', name: 'Qty', type: 'number' },
      { id: 'day', name: 'Day', type: 'date', parsed: 'iso' }, { id: 'ok', name: 'OK', type: 'bool' },
      { id: 'tot', name: 'Total', type: 'number', formula: 'Qty * 2' },
      { id: 'inv', name: 'Inverse', type: 'number', formula: '6 / Qty' },
      { id: 'tag', name: 'Tag', type: 'text', formula: '"=" & Who' },
    ],
    data: {
      who: { enc: 'dict', dict: ['Ann', '=evil()'], idx: [0, 1, null, 0] }, qty: { enc: 'raw', v: [1, 2, 3, 0] },
      day: { enc: 'raw', v: ['2026-01-02', null, '2026-01-04 09:30', '2026-01-05'] }, ok: { enc: 'raw', v: [true, false, null, true] },
    },
    cells: { 'qty:10': { f: '=B1+1000' }, 'who:11': { v: 'Bob, Jr' }, 'who:1': { note: 'only a note' }, 'day:2': { f: '=Other!A1' } },
  }, {
    id: 'o', name: 'Other', kind: 'table', rids: [[1, 1]], steps: [],
    columns: [{ id: 'x', name: 'X', type: 'number' }], data: { x: { enc: 'raw', v: [77] } },
  })
  const rows = sheetCsv(d, d.sheets[0] as TableSheet).split('\r\n')
  const col = (i: number) => rows.slice(1).map((l) => l.match(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)![i].replace(/,$/, ''))
  ok(rows.length === 5 && rows[0] === 'Who,Qty,Day,OK,Total,Inverse,Tag', `a header and one line per row (${rows.length})`)
  ok(col(4)[0] === '2' && col(4)[1] === '4', `a formula column writes its values (${col(4)})`)
  ok(col(1)[2] === '1001', `a cell formula writes its result, not the 3 stored under it (${col(1)})`)
  ok(col(2)[1] === '77', `and one that reads another sheet does too (${col(2)})`)
  ok(col(0)[3] === '"Bob, Jr"', `a corrected cell writes the correction (${col(0)})`)
  ok(col(5)[3] === '#DIV/0!', `an error writes its code (${col(5)})`)
  ok(col(6)[0] === "'=Ann", `computed TEXT that starts with = is escaped like any other (${col(6)})`)
  ok(col(0)[1] === "'=evil()" && col(0)[0] === 'Ann', 'CONTROL: stored text is written as before, guard and all')
  ok(col(2)[0] === '2026-01-02' && col(2)[2] === '2026-01-04 09:30' && col(3).join() === 'true,false,,true',
    `CONTROL: dates and yes/no as stored (${col(2)} / ${col(3)})`)
}
{
  const n = 100_000
  const d = book({
    rids: [[1, n]],
    columns: [...Array.from({ length: 8 }, (_, c) => ({ id: `c${c}`, name: `C${c}`, type: 'number' })), { id: 'f', name: 'F', type: 'number', formula: 'C0 * 2' }],
    data: Object.fromEntries(Array.from({ length: 8 }, (_, c) => [`c${c}`, { enc: 'raw', v: Array.from({ length: n }, (_x, i) => i + c) }])),
    cells: { [`c1:${n}`]: { f: '=A1+5' } },
  })
  const t = performance.now()
  const rows = sheetCsv(d, d.sheets[0] as TableSheet).split('\r\n')
  const ms = Math.round(performance.now() - t)
  ok(rows[n].endsWith(`,${(n - 1) * 2}`) && rows[n].split(',')[1] === '5', `the last of ${n} rows carries both kinds of formula`)
  // generous: it takes well under a second, and a per-row scan takes minutes
  ok(ms < 15_000, `${n} rows by 9 columns took ${ms} ms`)
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
