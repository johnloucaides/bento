// A dataset sheet as CSV, and one CSV field, as dash writes them.
//
// THE FIELD has TWO jobs, and the second is the one that matters:
//
//   1. RFC 4180 quoting — a comma, quote, CR or LF puts the field in quotes and
//      doubles its quotes.
//   2. FORMULA INJECTION. A spreadsheet that opens a CSV evaluates any field
//      beginning with `=`, `+`, `-`, `@`, a tab or a CR as a formula — so a
//      text cell holding `=HYPERLINK("http://x","click")` (typed, pasted, or
//      submitted through a form by a stranger) becomes a live link, or worse,
//      the moment someone opens the export in Excel. TEXT that starts that way
//      gets a leading `'`, the convention Excel and Sheets both read as "this
//      is text". A NUMBER is never touched: `-5` stored as a number is data,
//      and prefixing it would turn every negative into a string.

import { shownColumns } from './cellformula.ts'
import { readCell } from './store.ts'
import type { DashDoc, TableSheet } from './model.ts'

const TRIGGER = /^[=+\-@\t\r]/
// Everything ELSE is escaped, not only strings: a file somebody made by hand can
// hold ['=x'] in a cell, and String() of that is the bare formula.
const SAFE = new Set(['number', 'bigint', 'boolean'])

export function csvField(v: unknown): string {
  if (v === null || v === undefined) return ''
  let s = typeof v === 'string' ? v : String(v)
  if (!SAFE.has(typeof v) && TRIGGER.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * The whole sheet: every column, every row in stored order, no filter or sort.
 *
 * FORMULAS GO OUT AS THE VALUES ON SCREEN. Reading only what is stored wrote
 * formula columns blank, and the old number under a per-cell formula.
 */
export function sheetCsv(doc: DashDoc, sheet: TableSheet): string {
  const shown = shownColumns(doc, sheet)
  const columns = sheet.columns.map((c) => ({ vec: shown.get(c.id), data: sheet.data[c.id] }))
  const lines = [sheet.columns.map((c) => csvField(c.name)).join(',')]
  const n = sheet.rids.reduce((k, [, count]) => k + count, 0)
  for (let r = 0; r < n; r++) {
    lines.push(columns.map((c) => csvField(c.vec ? c.vec[r] : readCell(c.data, r))).join(','))
  }
  return lines.join('\r\n')
}
