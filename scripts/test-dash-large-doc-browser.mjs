// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large-workbook benchmark: a real packaged bento/dash shell carrying a large
// generated table (150,000 rows: numbers, repeated labels and a free-text
// column), then cell edits, recovery checkpoints, undo/redo and a native save,
// read back. Dash keeps no embedded media (column data never goes in
// `assets`), so the size is column data, as in a real exported dataset.
// Run after `npm run build:single` in dash/:
//   node scripts/test-dash-large-doc-browser.mjs
// BENTO_BENCH_EDITS (default 50, multiple of 10) sets the edit count.
import { runLargeDocBrowser, prose } from './lib/large-doc-browser.mjs'

const ROWS = 150_000, NOTE = 200
const REGIONS = ['North', 'South', 'East', 'West', 'Central']
const OWNERS = ['Priya', 'Sam', 'Lee', 'Ana', 'Kofi', 'Mei', 'Omar', 'Ruth']

await runLargeDocBrowser({
  name: 'dash',
  minBodyBytes: 30_000_000,
  maxBodyBytes: 45_000_000,
  build(starter) {
    const sheet = {
      id: 'large', name: 'Large', kind: 'table',
      rids: [[1, ROWS]], nextRid: ROWS + 1,
      columns: [
        { id: 'n', name: 'Number', type: 'number' },
        { id: 'region', name: 'Region', type: 'text', role: 'label' },
        { id: 'owner', name: 'Owner', type: 'text' },
        { id: 'amount', name: 'Amount', type: 'number' },
        { id: 'note', name: 'Note', type: 'text' },
      ],
      data: {
        n: { enc: 'raw', v: Array.from({ length: ROWS }, (_, i) => i + 1) },
        region: { enc: 'dict', dict: REGIONS, idx: Array.from({ length: ROWS }, (_, i) => i % REGIONS.length) },
        owner: { enc: 'dict', dict: OWNERS, idx: Array.from({ length: ROWS }, (_, i) => (i * 7) % OWNERS.length) },
        amount: { enc: 'raw', v: Array.from({ length: ROWS }, (_, i) => Math.round(((i * 7919) % 100000) * 1.37) / 100) },
        note: { enc: 'raw', v: Array.from({ length: ROWS }, (_, i) => prose(i, NOTE)) },
      },
      steps: [],
    }
    const doc = { ...starter, title: 'Large workbook benchmark', sheets: [sheet] }
    // the starter's measures, story and views point at its own sheets
    for (const k of ['measures', 'story', 'views', 'chart', 'names', 'assets', 'blobs']) delete doc[k]
    return { doc, expect: { rows: ROWS, columns: 5, noteChars: ROWS * NOTE } }
  },
  loaded(expect, doc = window.bento.doc) {
    const sheet = doc.sheets.find(s => s.id === 'large')
    const rows = sheet.rids.reduce((n, [, c]) => n + c, 0)
    const cell = (col, row) => {
      const d = sheet.data[col]
      if (d.enc === 'raw') return d.v[row]
      if (d.enc === 'dict') return d.idx[row] == null ? null : d.dict[d.idx[row]]
      return undefined // packed: not read here
    }
    let noteChars = 0
    for (let r = 0; r < rows; r++) noteChars += String(cell('note', r) ?? '').length
    return { rows, columns: sheet.columns.length, noteChars, last: cell('n', rows - 1), region9: cell('region', 9) }
  },
  check(got, expect, where) {
    if (got.rows !== expect.rows) throw new Error(`dash ${where}: rows ${got.rows} !== ${expect.rows}`)
    if (got.columns !== expect.columns) throw new Error(`dash ${where}: columns ${got.columns}`)
    // the edited note changes one cell's length by design
    if (Math.abs(got.noteChars - expect.noteChars) > NOTE) throw new Error(`dash ${where}: noteChars ${got.noteChars} vs ${expect.noteChars}`)
    if (got.last !== undefined && got.last !== expect.rows) throw new Error(`dash ${where}: last number ${got.last}`)
    if (got.region9 !== undefined && got.region9 !== REGIONS[9 % REGIONS.length]) throw new Error(`dash ${where}: region ${got.region9}`)
  },
  // Rewrite the first note through the store's patch path: one undo step,
  // one autosave trigger, the same op a typed cell edit commits.
  edit(i) {
    window.bento.commit({ op: 'setCells', sheet: 'large', col: 'note', rids: [1], v: ['Edited note ' + i] })
  },
  probe() {
    const d = window.bento.doc.sheets.find(s => s.id === 'large').data.note
    return d.enc === 'raw' ? d.v[0] : d.enc === 'dict' ? d.dict[d.idx[0]] : null
  },
  savedProbe(doc) {
    const d = doc.sheets.find(s => s.id === 'large').data.note
    return d.enc === 'raw' ? d.v[0] : d.enc === 'dict' ? d.dict[d.idx[0]] : null
  },
  expected: i => 'Edited note ' + i,
})
