// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Text pasted or dropped into bento/type reaches the document, all of it.
//
//   npm run build:single --prefix type && node scripts/test-type-paste-browser.mjs
//
// WHY. Pasting two or more paragraphs showed them all on screen, put only the
// first in the document, and saved without the rest. The browser made an
// element for each further paragraph, and the editor read back only the block
// the caret was in. Nothing threw and the button said "Saved".
//
// So every row here uses the packaged editor, the system clipboard filled by a
// real copy, and the real shortcut, and reads `window.bento.doc`; and every
// row also redraws the page from the document and requires the same text, so
// screen and document cannot disagree. The save rows read the written file and
// open it again. The clipboard is filled with exactly the HTML given: the
// asynchronous clipboard API would sanitize the hostile rows first.
//
// The collaboration row puts the document before and after a real paste
// through two real sync engines.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SyncState } from '../type/src/sync/crdt.ts'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`) } else console.log(`  ok    ${m}`) }
const eq = (got, want, m) => { const g = JSON.stringify(got), w = JSON.stringify(want); ok(g === w, g === w ? m : `${m}\n          got  ${g?.slice(0, 700)}\n          want ${w.slice(0, 700)}`) }

const SHELL = process.env.TYPE_SHELL || new URL('../type/dist-single/Bento_Type.bento.html', import.meta.url).href
const MOD = 'ControlOrMeta'
const LONG = +(process.env.LONG || 5000)
const tmp = mkdtempSync(join(tmpdir(), 'bento-type-paste-'))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })

const shellHtml = readFileSync(SHELL.startsWith('file:') ? fileURLToPath(SHELL) : SHELL, 'utf8')
const BLOCK = '<script type="application/bento+json" id="bento-doc"></script>'
if (!shellHtml.includes(BLOCK)) throw new Error('the shell has no empty #bento-doc block to seed')
const docOf = (html) => {
  const m = /<script\b[^>]*\bid="bento-doc"[^>]*>/.exec(html), s = m.index + m[0].length
  return JSON.parse(html.slice(s, html.indexOf('</script', s)))
}
const file = (doc, name) => {
  const f = join(tmp, name)
  const json = JSON.stringify({ format: 'bento/type', version: 1, docId: `paste-${name}`, title: 'Paste', footnotes: {}, revisions: [], signatures: {}, ...doc })
  writeFileSync(f, shellHtml.replace(BLOCK, () => BLOCK.replace('></', `>${json.replace(/</g, '\\u003c')}</`)))
  return pathToFileURL(f).href
}

let n = 0
const requests = []
async function open(doc, url = file(doc, `d${n++}.bento.html`)) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] })
  await c.route(/^https?:/, (r) => { requests.push(r.request().url()); return r.abort() })
  await c.routeWebSocket(/.*/, (ws) => ws.close())
  await c.addInitScript(() => { delete window.showSaveFilePicker })
  const p = await c.newPage()
  p.errors = []
  p.on('pageerror', (e) => p.errors.push(e.message))
  p.on('dialog', (d) => { p.errors.push(`dialog: ${d.message()}`); return d.dismiss() })
  await p.goto(url)
  await p.waitForFunction(() => window.bento?.editor && window.bento?.doc)
  // the first page layout after opening puts the caret back, and takes a
  // selection across paragraphs down to its start: let it finish first
  await p.waitForTimeout(500)
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))))
  p.done = () => c.close()
  return p
}
/** Fill the system clipboard with a real copy in another page. */
async function clip(p, data) {
  const s = await p.context().newPage()
  await s.setContent('<textarea>x</textarea>')
  await s.evaluate((d) => {
    document.addEventListener('copy', (e) => { e.preventDefault(); for (const [k, v] of Object.entries(d)) e.clipboardData.setData(k, v) })
    document.querySelector('textarea').select()
  }, data)
  await s.keyboard.press(`${MOD}+c`)
  await s.close(); await p.bringToFront()
}
const text = (s) => ({ 'text/plain': s })
const html = (h, plain = 'PLAIN FALLBACK') => ({ 'text/html': h, 'text/plain': plain })
/** Caret or selection, in the document's coordinates, as a DOM selection. */
const select = (p, a, b = a) => p.evaluate(([a, b]) => {
  const e = window.bento.editor, r = document.createRange()
  e.host.focus()
  e.setCaret({ id: a[0], at: a[1] }); const s = getSelection().getRangeAt(0); r.setStart(s.startContainer, s.startOffset)
  e.setCaret({ id: b[0], at: b[1] }); const t = getSelection().getRangeAt(0); r.setEnd(t.startContainer, t.startOffset)
  getSelection().removeAllRanges(); getSelection().addRange(r)
}, [a, b])
/**
 * A selection whose ends are on a known side of a footnote, citation, reference
 * or field, which offsets cannot say: '<0' is just before the block's first
 * one, '>0' just after it, and a number is an offset in the text.
 */
const pick = (p, id, a, b = a) => p.evaluate(([id, a, b]) => {
  const e = window.bento.editor, el = document.querySelector(`#paper [data-id="${id}"]`), r = document.createRange()
  e.host.focus()
  const at = (x) => {
    if (typeof x === 'number') { e.setCaret({ id, at: x }); const s = getSelection().getRangeAt(0); return [s.startContainer, s.startOffset] }
    const atom = el.querySelectorAll('.t-note,.t-cite,.t-xref,.t-field')[+x.slice(1)]
    return [atom.parentNode, [...atom.parentNode.childNodes].indexOf(atom) + (x[0] === '>' ? 1 : 0)]
  }
  const s = at(a), t = at(b)
  r.setStart(...s); r.setEnd(...t); getSelection().removeAllRanges(); getSelection().addRange(r)
}, [id, a, b])
const paste = async (p, data, chord = `${MOD}+v`) => { await clip(p, data); await p.keyboard.press(chord); await p.waitForTimeout(60) }
const norm = (s) => s.replace(/\u00a0/g, ' ')
/** The document as "kind:text" lines, and its marks as "kind:text" runs. */
const body = (p) => p.evaluate(() => window.bento.doc.body)
const shape = (b) => b.map((x) => `${x.kind}${x.level ? x.level : ''}:${norm(x.text)}`)
const marks = (b) => b.flatMap((x) => (x.marks ?? []).map((m) => `${m.t}:${norm(x.text.slice(m.from, m.to))}${m.href ? '>' + m.href : ''}`))
/** The page shows what the document holds: ids once each, no text outside a block, same words after a redraw. */
async function sound(p) {
  return p.evaluate(() => {
    const paper = document.getElementById('paper')
    const pic = () => [...paper.querySelectorAll('[data-id]')].map((e) => e.dataset.id + '=' + e.textContent.replace(/\u00a0/g, ' ')).join('\n') + '\n#' + paper.textContent.replace(/\u00a0/g, ' ')
    const a = pic(), sel = window.bento.editor.caret()
    window.bento.editor.render()
    const same = pic() === a
    window.bento.editor.setCaret(sel)
    const ids = window.bento.doc.body.map((b) => b.id)
    return same && new Set(ids).size === ids.length && ids.every((i) => typeof i === 'string' && i)
  })
}
const caret = (p) => p.evaluate(() => { const c = window.bento.editor.caret(); return c && [window.bento.doc.body.findIndex((b) => b.id === c.id), c.at] })

/** A part that cannot finish is a failed check, not the end of the run. */
async function part(fn) { try { await fn() } catch (e) { ok(false, `it runs to the end: ${String(e.message).split('\n')[0]}`) } }

/** One paste: where, what, and what the document then holds. */
const row = (name, o) => part(() => paste1(name, o))
async function paste1(name, { doc, at, to, all, picked, data, want, wantMarks, end, chord, keep }) {
  const p = await open(doc)
  try {
    const before = JSON.stringify(await body(p))
    if (at) await select(p, at, to ?? at)
    if (picked) await pick(p, 'a', ...picked)
    if (all) { await select(p, [doc.body[0].id, 0]); await p.keyboard.press(`${MOD}+a`) }
    const depth = await p.evaluate(() => window.bento.store.undoDepth)
    await paste(p, data, chord)
    const b = await body(p)
    eq(shape(b), want, `${name}: the document holds it`)
    if (wantMarks) eq(marks(b), wantMarks, `${name}: formatting`)
    if (end) eq(await caret(p), end, `${name}: the caret is after the pasted text`)
    ok(await sound(p), `${name}: the page shows the document, ids unique`)
    if (keep) await keep(p, b)
    ok((await p.evaluate(() => window.bento.store.undoDepth)) === depth + 1, `${name}: one undo step`)
    await p.keyboard.press(`${MOD}+z`)
    ok(JSON.stringify(await body(p)) === before, `${name}: undo gives back the document as it was`)
    ok(p.errors.length === 0, `${name}: no error ${p.errors.join(' | ')}`)
  } finally { await p.done() }
}

const three = { body: [{ id: 'a', kind: 'para', text: 'Start here.' }, { id: 'b', kind: 'para', text: 'Middle words.' }, { id: 'z', kind: 'para', text: 'End.' }] }
const one = (kind, text, more = {}) => ({ body: [{ id: 'a', kind, text, ...more }] })
const table = { body: [{ id: 'p', kind: 'para', text: 'Before.' },
  ...['A', 'B', 'C', 'D'].map((t, i) => ({ id: `c${i}`, kind: 'cell', text: t, cell: { table: 't', cols: 2 } })), { id: 'q', kind: 'para', text: 'After.' }] }

try {
  // ──────────────────────────────────────────────────────── plain text
  await row('three lines inside a paragraph', { doc: three, at: ['a', 5], data: text('One\nTwo\nThree'),
    want: ['para:StartOne', 'para:Two', 'para:Three here.', 'para:Middle words.', 'para:End.'], end: [2, 5] })
  await row('Windows line ends and a blank line', { doc: three, at: ['z', 4], data: text('One\r\n\r\nTwo\r\n'),
    want: ['para:Start here.', 'para:Middle words.', 'para:End.One', 'para:', 'para:Two', 'para:'] })
  await row('at the start of a paragraph', { doc: three, at: ['b', 0], data: text('One\nTwo '),
    want: ['para:Start here.', 'para:One', 'para:Two Middle words.', 'para:End.'], end: [2, 4],
    keep: async (p, b) => ok(b[2].id === 'b', 'at the start of a paragraph: its words keep their id') })
  await row('over words in one paragraph', { doc: three, at: ['b', 0], to: ['b', 6], data: text('One\nTwo'),
    want: ['para:Start here.', 'para:One', 'para:Two words.', 'para:End.'], end: [2, 3] })
  await row('over a selection across paragraphs', { doc: three, at: ['a', 6], to: ['z', 0], data: text('One\nTwo'),
    want: ['para:Start One', 'para:TwoEnd.'], end: [1, 3] })
  await row('over Select All', { doc: three, all: true, data: text('One\nTwo\nThree'), want: ['para:One', 'para:Two', 'para:Three'], end: [2, 5] })
  await row('Select All in a document that ends in a table', { doc: { body: table.body.slice(0, 5) }, all: true, data: text('One\nTwo'),
    want: ['para:One', 'para:Two', 'cell:', 'cell:', 'cell:', 'cell:'] })
  await row('inside a heading', { doc: one('h1', 'The title'), at: ['a', 3], data: text('One\nTwo\nThree'), want: ['h1:TheOne', 'para:Two', 'para:Three title'] })
  await row('at the start of a heading', { doc: one('h1', 'Title'), at: ['a', 0], data: text('One\nTwo '), want: ['para:One', 'h1:Two Title'] })
  await row('in a list', { doc: one('ul', 'First', { level: 0 }), at: ['a', 5], data: text('!\nTwo\n\nThree'), want: ['ul:First!', 'ul:Two', 'ul:Three'] })
  await row('in a nested list item', { doc: { body: [{ id: 'x', kind: 'ol', text: 'Top' }, { id: 'a', kind: 'ol', text: 'In', level: 1 }] },
    at: ['a', 2], data: text('ner\nTwo'), want: ['ol:Top', 'ol1:Inner', 'ol1:Two'] })
  await row('in a table cell', { doc: table, at: ['c1', 1], data: text('One\nTwo\n\nThree'),
    want: ['para:Before.', 'cell:A', 'cell:BOne Two Three', 'cell:C', 'cell:D', 'para:After.'], end: [2, 14] })
  await row('rich text in a table cell', { doc: table, at: ['c1', 1], data: html('<p>One</p><ul><li><b>Two</b></li></ul><table><tr><td>x</td><td>y</td></tr></table>'),
    want: ['para:Before.', 'cell:A', 'cell:BOne Two x y', 'cell:C', 'cell:D', 'para:After.'], wantMarks: ['b:Two'] })
  await row('in a caption', { doc: { body: [{ id: 'a', kind: 'caption', text: 'Fees', caption: { kind: 'table' } }] }, at: ['a', 4], data: text(' due\nOne'),
    want: ['caption:Fees due', 'para:One'] })
  await row('paste as plain text', { doc: three, at: ['a', 5], chord: `${MOD}+Shift+v`, data: html('<h1>One</h1><p>Two</p>', 'One\nTwo'),
    want: ['para:StartOne', 'para:Two here.', 'para:Middle words.', 'para:End.'] })
  await row('spaces kept', { doc: one('para', 'ab'), at: ['a', 1], data: text('  x  y\n    z '), want: ['para:a  x  y', 'para:    z b'] })
  await row('markup in plain text stays text', { doc: one('para', ''), at: ['a', 0], data: text('<b>x</b>\n<img src=x onerror=alert(1)>'),
    want: ['para:<b>x</b>', 'para:<img src=x onerror=alert(1)>'], wantMarks: [] })

  // one line: joins the text, in the formatting typing there would have
  await row('one line', { doc: one('para', 'Bold words end', { marks: [{ t: 'b', from: 0, to: 4 }] }), at: ['a', 4], data: text('er'),
    want: ['para:Bolder words end'], wantMarks: ['b:Bolder'], end: [0, 6] })
  await row('one line that ends in a line break', { doc: three, at: ['a', 5], data: text('ed\n'), want: ['para:Started here.', 'para:Middle words.', 'para:End.'] })
  await row('one line over a selection', { doc: three, at: ['a', 0], to: ['a', 5], data: text('Go'), want: ['para:Go here.', 'para:Middle words.', 'para:End.'] })
  await row('one rich paragraph', { doc: three, at: ['a', 5], data: html('<p>ed <i>up</i></p>'), want: ['para:Started up here.', 'para:Middle words.', 'para:End.'], wantMarks: ['i:up'] })

  // what is anchored in the paragraph stays with its words
  await part(async () => {
    const doc = { body: [{ id: 'a', kind: 'para', text: 'Pay now or later.', notes: [{ id: 'n1', at: 3 }, { id: 'n2', at: 17 }], marks: [{ t: 'b', from: 0, to: 3 }, { t: 'i', from: 11, to: 16 }] }],
      footnotes: { n1: 'one', n2: 'two' }, comments: { c: { id: 'c', block: 'a', from: 11, to: 16, quote: 'later', messages: [{ id: 'm', author: 'A', at: '2026-01-01T00:00:00Z', text: 'when?' }] } } }
    await row('footnotes, formatting and comments around the caret', { doc, at: ['a', 7], data: text('One\nTwo'), want: ['para:Pay nowOne', 'para:Two or later.'], wantMarks: ['b:Pay', 'i:later'],
      keep: async (p, b) => {
        eq(b.map((x) => (x.notes ?? []).map((q) => [q.id, q.at])), [[['n1', 3]], [['n2', 13]]], 'footnotes stay at their words')
        const c = await p.evaluate(() => Object.values(window.bento.doc.comments)[0])
        ok(c.block === b[1]?.id && b[1].text.slice(c.from, c.to) === 'later' && !c.orphan, `the comment follows its word (${JSON.stringify(c)})`)
      } })
  })

  // a marker goes with a selection that holds it, and stays beside one that does not
  const noted = { ...one('para', 'Pay now or later.', { notes: [{ id: 'n1', at: 7 }] }), footnotes: { n1: 'one' } }
  const cited = one('para', 'See Smith for more.', { cites: [{ at: 9, keys: ['k'] }] })
  const atoms = (b) => b.map((x) => ['notes', 'refs', 'cites', 'fields'].flatMap((k) => (x[k] ?? []).map((q) => `${k}@${q.at}`)))
  const holds = (want, m) => async (_p, b) => eq(atoms(b), want, m)
  await row('over a selected footnote marker', { doc: noted, picked: ['<0', '>0'], data: text('One\nTwo'),
    want: ['para:Pay nowOne', 'para:Two or later.'], keep: holds([[], []], 'over a selected footnote marker: the marker is replaced') })
  await row('one line over a word and its footnote marker', { doc: noted, picked: [4, '>0'], data: text('soon'), want: ['para:Pay soon or later.'], end: [0, 8],
    keep: holds([[]], 'one line over a word and its footnote marker: both are replaced') })
  await row('lines over a word and its footnote marker', { doc: noted, picked: [4, '>0'], data: text('One\nTwo'), want: ['para:Pay One', 'para:Two or later.'],
    keep: holds([[], []], 'lines over a word and its footnote marker: both are replaced') })
  await row('one line over a word before a footnote marker', { doc: noted, picked: [4, '<0'], data: text('soon'), want: ['para:Pay soon or later.'],
    keep: holds([['notes@8']], 'one line over a word before a footnote marker: the marker stays') })
  await row('one line over a word after a citation', { doc: cited, picked: ['>0', 13], data: text(' and'), want: ['para:See Smith and more.'],
    keep: holds([['cites@9']], 'one line over a word after a citation: the citation stays') })
  await row('tracked: one line over a word before a footnote marker', { doc: { ...noted, track: true }, picked: [4, '<0'], data: text('soon'), want: ['para:Pay soonnow or later.'],
    wantMarks: ['ins:soon', 'del:now'], keep: holds([['notes@11']], 'tracked: the marker stays') })
  for (const [how, data, want, at] of [['one line', '-', ['para:See Smith- for more.'], [['cites@9']]], ['lines', '-\nthen', ['para:See Smith-', 'para:then for more.'], [['cites@9'], []]]]) {
    await row(`tracked: ${how} over the space after a citation`, { doc: { ...cited, track: true }, picked: ['>0', 10], data: text(data), want,
      keep: holds(at, `tracked: ${how} over the space after a citation: the citation stays`) })
  }
  // the caret after something at the very start of a paragraph is not at its start
  for (const [what, more] of [['citation', { cites: [{ at: 0, keys: ['k'] }] }], ['field', { fields: [{ at: 0, name: 'title' }] }]]) {
    await row(`lines after a leading ${what}`, { doc: one('para', ' says so.', more), picked: ['>0'], data: text('One\nTwo'), want: ['para:One', 'para:Two says so.'], end: [1, 3],
      keep: holds([[`${what === 'field' ? 'fields' : 'cites'}@0`], []], `lines after a leading ${what}: it stays in front of them`) })
  }
  await row('lines before a leading citation', { doc: one('para', ' says so.', { cites: [{ at: 0, keys: ['k'] }] }), picked: ['<0'], data: text('One\nTwo'), want: ['para:One', 'para:Two says so.'],
    keep: holds([[], ['cites@3']], 'lines before a leading citation: it stays behind them') })
  await row('lines at the start of a caption', { doc: { body: [{ id: 'a', kind: 'caption', text: 'Fees', caption: { kind: 'table' } }] }, at: ['a', 0], data: text('One\nTwo '),
    want: ['para:One', 'caption:Two Fees'], keep: async (_p, b) => ok(b[1].id === 'a', 'lines at the start of a caption: it keeps its id') })

  // a comment on the words a paste replaces stays with what replaced them, as when they are typed over
  for (const [how, more, data, want] of [
    ['one line', {}, 'later', 'a:later'], ['lines', {}, 'later\nnot', 'a:later'], ['tracked, one line', { track: true }, 'later', 'a:laternow'],
  ]) await part(async () => {
    const p = await open({ ...three, ...more, body: [{ id: 'a', kind: 'para', text: 'Pay now please.' }], comments: { c: { id: 'c', block: 'a', from: 4, to: 7, quote: 'now', messages: [{ id: 'm', author: 'A', at: '2026-01-01T00:00:00Z', text: 'when?' }] } } })
    await select(p, ['a', 4], ['a', 7]); await paste(p, text(data))
    eq(await p.evaluate(() => { const c = window.bento.doc.comments.c, b = window.bento.doc.body.find((x) => x.id === c.block); return c.orphan ? 'detached' : `${c.block}:${b?.text.slice(c.from, c.to)}` }), want, `a comment on replaced words (${how}): still attached`)
    await p.done()
  })
  await part(async () => {
    const p = await open({ body: [{ id: 'a', kind: 'para', text: 'Pay now' }, { id: 'b', kind: 'para', text: 'or later.' }],
      comments: Object.fromEntries([['c', 'a', 4, 7], ['e', 'b', 3, 8]].map(([id, block, from, to]) => [id, { id, block, from, to, quote: 'x', messages: [{ id: 'm', author: 'A', at: '2026-01-01T00:00:00Z', text: '?' }] }])) })
    await select(p, ['a', 4], ['b', 2]); await paste(p, text('One\nTwo'))
    eq(await p.evaluate(() => Object.values(window.bento.doc.comments).map((c) => (c.orphan ? 'detached' : window.bento.doc.body.find((x) => x.id === c.block)?.text.slice(c.from, c.to)))), ['One', 'later'], 'comments around a replaced selection across paragraphs: still attached')
    await p.done()
  })

  // a citation, a reference and a field show text that is not the paragraph's
  await row('after a citation, a reference and a field', { doc: { body: [{ id: 'cap', kind: 'caption', text: 'Fees', caption: { kind: 'table' } },
    { id: 'a', kind: 'para', text: 'See and then more.', cites: [{ at: 4, keys: ['k'] }], refs: [{ to: 'cap', at: 7 }], fields: [{ at: 7, name: 'title' }] }] },
    at: ['a', 12], data: text('One\nTwo'), want: ['caption:Fees', 'para:See and thenOne', 'para:Two more.'], end: [2, 3],
    keep: async (_p, b) => eq([b[1].cites, b[1].refs, b[1].fields], [[{ at: 4, keys: ['k'] }], [{ to: 'cap', at: 7 }], [{ at: 7, name: 'title' }]], 'after a citation, a reference and a field: they stay') })
  await row('one line after a citation', { doc: one('para', 'See and more.', { cites: [{ at: 4, keys: ['k'] }] }), at: ['a', 7], data: text(' One'), want: ['para:See and One more.'], end: [0, 11] })

  // ───────────────────────────── a marker beside the caret, and nothing else
  // Backspace behind the first thing in a paragraph takes that, not the
  // paragraph break: by the offset alone the caret is at the paragraph's start.
  const tail = ' agrees to pay.', KINDS = [['field', 'fields', { name: 'title' }], ['citation', 'cites', { keys: ['k'] }], ['reference', 'refs', { to: 'cap' }], ['footnote', 'notes', { id: 'n1' }]]
  const cap = { id: 'cap', kind: 'caption', text: 'Fees', caption: { kind: 'table' } }, intro = { id: 'p', kind: 'para', text: 'Intro.' }
  const gone = (name, o) => part(async () => {
    const p = await open({ footnotes: { n1: 'one', n2: 'two' }, ...o.doc })
    const before = JSON.stringify(await body(p)), depth = await p.evaluate(() => window.bento.store.undoDepth)
    await pick(p, 'a', ...o.picked)
    for (const k of o.press) await p.keyboard.press(k)
    const b = await body(p)
    eq([shape(b), atoms(b)], [o.want, o.held], `${name}: in the document at once`)
    if (o.marks) eq(marks(b), o.marks, `${name}: formatting`)
    ok(await sound(p), `${name}: the page shows it`)
    await p.keyboard.type('Q')
    if (o.typed) eq(norm((await body(p)).find((x) => x.id === 'a')?.text ?? ''), o.typed, `${name}: typing goes on there`)
    await p.keyboard.press(`${MOD}+z`)
    for (let i = (await p.evaluate(() => window.bento.store.undoDepth)) - depth; i > 0; i--) await p.keyboard.press(`${MOD}+z`)
    ok(JSON.stringify(await body(p)) === before && p.errors.length === 0, `${name}: undone`)
    await p.done()
  })
  for (const [what, key, more] of KINDS) {
    const lead = { id: 'a', kind: 'para', text: tail, [key]: [{ at: 0, ...more }] }, end = { id: 'a', kind: 'para', text: 'Pay ', [key]: [{ at: 4, ...more }] }
    const none = { want: ['caption:Fees', 'para:Intro.', `para:${tail}`], held: [[], [], []], typed: 'Q' + tail, doc: { body: [cap, intro, lead] } }
    await gone(`Backspace behind a leading ${what}`, { ...none, picked: ['>0'], press: ['Backspace'] })
    await gone(`Backspace over a selected leading ${what}`, { ...none, picked: ['<0', '>0'], press: ['Backspace'] })
    await gone(`Delete before a ${what} at the end`, { doc: { body: [cap, end, intro] }, picked: ['<0'], press: ['Delete'],
      want: ['caption:Fees', 'para:Pay ', 'para:Intro.'], held: [[], [], []], typed: 'Pay Q' })
  }
  const field = (at, name = 'title') => ({ at, name })
  const lead = { id: 'a', kind: 'para', text: tail, fields: [field(0)] }
  await gone('Backspace behind a field that starts the document', { doc: { body: [lead, intro] }, picked: ['>0'], press: ['Backspace'], want: [`para:${tail}`, 'para:Intro.'], held: [[], []], typed: 'Q' + tail })
  await gone('Backspace behind a field that starts a table cell', { doc: { body: [intro, { ...lead, kind: 'cell', cell: { table: 't', cols: 2 } }, { id: 'c', kind: 'cell', text: 'B', cell: { table: 't', cols: 2 } }] },
    picked: ['>0'], press: ['Backspace'], want: ['para:Intro.', `cell:${tail}`, 'cell:B'], held: [[], [], []], typed: 'Q' + tail })
  await gone('Backspace by word behind a leading field', { doc: { body: [intro, lead] }, picked: ['>0'], press: ['Control+Backspace'], want: ['para:Intro.', `para:${tail}`], held: [[], []], typed: 'Q' + tail })
  await gone('tracked: Backspace behind a leading field', { doc: { track: true, body: [intro, lead] }, picked: ['>0'], press: ['Backspace'], want: ['para:Intro.', `para:${tail}`], held: [[], []] })
  await gone('Backspace behind a field inside bold words', { doc: one('para', 'Pay now', { fields: [field(4)], marks: [{ t: 'b', from: 0, to: 7 }] }), picked: ['>0'], press: ['Backspace'], want: ['para:Pay now'], held: [[]], marks: ['b:Pay now'], typed: 'Pay Qnow' })
  await gone('Backspace twice behind two footnotes', { doc: one('para', 'Pay now', { notes: [{ id: 'n1', at: 4 }, { id: 'n2', at: 4 }] }), picked: ['>1'], press: ['Backspace', 'Backspace'], want: ['para:Pay now'], held: [[]], typed: 'Pay Qnow' })
  await gone('Backspace three times behind a leading field: it, then the break, then a letter', { doc: { body: [{ ...intro, id: 'a' }, { ...lead, id: 'b' }] }, picked: [6], press: ['ArrowRight', 'ArrowRight', 'Backspace', 'Backspace', 'Backspace'],
    want: [`para:Intro${tail}`], held: [[]], typed: `IntroQ${tail}` })
  await gone('Backspace before a leading field joins the paragraphs', { doc: { body: [{ ...intro, id: 'a' }, { ...lead, id: 'b' }] }, picked: [6], press: ['ArrowRight', 'Backspace'],
    want: [`para:Intro.${tail}`], held: [['fields@6']], typed: `Intro.Q${tail}` })
  await gone('a selected citation is cut', { doc: cited, picked: ['<0', '>0'], press: [`${MOD}+x`], want: ['para:See Smith for more.'], held: [[]], typed: 'See SmithQ for more.' })

  // ───────────────── what is highlighted is what was selected, after a marker
  await part(async () => {
    const S = 'As shown by Smith the tenant pays rent each month in advance.'
    const doc = { body: [cap, { id: 'a', kind: 'para', text: S, cites: [{ at: 17, keys: ['smith2020'] }], refs: [{ to: 'cap', at: 12 }], fields: [field(3)], marks: [{ t: 'link', from: 34, to: 38, href: 'https://a.example/' }, { t: 'link', from: 39, to: 43, href: 'https://b.example/' }] }] }
    const p = await open(doc)
    p.removeAllListeners('dialog'); p.on('dialog', (d) => d.accept('note'))
    // the word itself, found on the page and not by an offset
    const word = (w) => p.evaluate((w) => { const t = document.createTreeWalker(document.querySelector('#paper [data-id="a"]'), 4); let q
      while ((q = t.nextNode())) { const i = q.data.indexOf(w); if (i < 0) continue; const r = document.createRange(); document.getElementById('paper').focus(); r.setStart(q, i); r.setEnd(q, i + w.length); getSelection().removeAllRanges(); getSelection().addRange(r); const x = r.getBoundingClientRect(); return [x.left, x.right].map(Math.round) } }, w)
    const at = await word('pays')
    await p.keyboard.press(`${MOD}+Shift+m`); await p.waitForSelector('.t-cmt-hl')
    eq(await p.evaluate(() => Object.values(window.bento.doc.comments).map((c) => [c.from, c.to, c.quote])), [[29, 33, 'pays']], 'a comment after a citation, a reference and a field: on the selected word')
    eq(await p.evaluate(() => [...document.querySelectorAll('.t-cmt-hl')].map((e) => { const x = e.getBoundingClientRect(); return [x.left, x.right].map(Math.round) })), [at], '  and drawn over it')
    const rent = await word('rent')
    await p.keyboard.press(`${MOD}+f`); await p.waitForTimeout(150); await p.keyboard.type('rent'); await p.waitForTimeout(400)
    eq(await p.evaluate(() => [...CSS.highlights.get('t-find-cur')].map((r) => { const x = r.getBoundingClientRect(); return [r.toString(), Math.round(x.left), Math.round(x.right)] })), [['rent', ...rent]], 'find after a citation: the word found is the one highlighted')
    await p.evaluate(() => { const e = window.bento.editor; e.host.focus(); e.setCaret({ id: 'a', at: 36 }) })
    await p.keyboard.press(`${MOD}+k`); await p.waitForTimeout(150)
    eq(await p.evaluate(() => [document.querySelector('.t-link-on')?.textContent, document.querySelector('.t-link-url')?.value]), ['rent', 'https://a.example/'], 'the link being edited after a citation is the one marked')
    await p.done()
  })
  await part(async () => {
    const S = 'See Smith on rent and on tax.', words = { r: 'rent', t: 'tax' }
    const p = await open({ body: [{ id: 'a', kind: 'para', text: S, cites: [{ at: 9, keys: ['a-long-citation-key'] }] }],
      comments: Object.fromEntries(Object.entries(words).map(([id, w]) => [id, { id, block: 'a', from: S.indexOf(w), to: S.indexOf(w) + w.length, quote: w, messages: [{ id: 'm', author: 'A', at: '2026-01-01T00:00:00Z', text: '?' }] }])) })
    for (const w of ['tax', 'rent', 'tax']) {
      const q = await p.evaluate((w) => { const t = document.createTreeWalker(document.querySelector('#paper [data-id="a"]'), 4); let n
        while ((n = t.nextNode())) { const i = n.data.indexOf(w); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length); const x = r.getBoundingClientRect(); return [x.left, x.right, x.top + x.height / 2].map(Math.round) } }, w)
      await p.mouse.click((q[0] + q[1]) / 2, q[2]); await p.waitForTimeout(200)
      eq(await p.evaluate(() => [...document.querySelectorAll('.t-cmt-hl.on')].map((e) => { const x = e.getBoundingClientRect(); return [x.left, x.right].map(Math.round) })), [q.slice(0, 2)], `clicking "${w}" after a citation opens the comment on it`)
    }
    await p.done()
  })
  await part(async () => {
    const p = await open({ body: [{ id: 'a', kind: 'para', text: 'See x^2 then more.', cites: [{ at: 4, keys: ['k'] }], marks: [{ t: 'math', from: 4, to: 7 }] }] })
    const found = async (q) => { await p.keyboard.press(`${MOD}+f`); await p.waitForTimeout(150); await p.keyboard.press(`${MOD}+a`); await p.keyboard.type(q); await p.waitForTimeout(400)
      return p.evaluate(() => { const r = [...CSS.highlights.get('t-find-cur')][0].cloneContents(); return [r.textContent.trim(), !!r.querySelector?.('.t-math'), !!r.querySelector?.('.t-cite')] }) }
    eq(await found('then'), ['then', false, false], 'find after a formula: the word found is the one highlighted')
    eq((await found('x^2')).slice(1), [true, false], 'find what is in a formula: the formula is highlighted')
    await p.done()
  })

  // ──────────────────────────────────────────────────────── rich text
  await row('headings, lists, quotes, links and marks', { doc: one('para', ''), at: ['a', 0], data: html(
    '<!--StartFragment--><h2>Terms</h2><p>Pay <b>in <i>full</i></b> by <a href="https://example.com/x">Friday</a>.</p>' +
    '<ul><li>One</li><li>Two<ol><li>Inner</li></ol></li></ul><blockquote><p>Said</p></blockquote><p><span style="font-weight:700">Heavy</span> <s>gone</s><br>next line</p><!--EndFragment-->'),
    want: ['h2:Terms', 'para:Pay in full by Friday.', 'ul:One', 'ul:Two', 'ol1:Inner', 'quote:Said', 'para:Heavy gone', 'para:next line'],
    wantMarks: ['b:in full', 'i:full', 'link:Friday>https://example.com/x', 'b:Heavy', 's:gone'], end: [7, 9] })
  await row('rich text joins at both ends', { doc: three, at: ['a', 5], data: html('<p>One</p><h2>Two</h2><p>Three</p>'),
    want: ['para:StartOne', 'h2:Two', 'para:Three here.', 'para:Middle words.', 'para:End.'], end: [2, 5] })
  await row('one heading in an empty paragraph', { doc: one('para', ''), at: ['a', 0], data: html('<h2>Title</h2>'), want: ['h2:Title'], end: [0, 5] })
  await row('one list item in an empty paragraph', { doc: one('para', ''), at: ['a', 0], data: html('<ol><li>Item</li></ol>'), want: ['ol:Item'] })
  await row('one heading into words', { doc: three, at: ['a', 5], data: html('<h2>ed</h2>'), want: ['para:Started here.', 'para:Middle words.', 'para:End.'] })
  await row('a display formula in a table cell', { doc: table, at: ['c1', 1], data: html('<p>One</p><div class="t-mathblock" data-tex="x^2">drawn</div>'),
    want: ['para:Before.', 'cell:A', 'cell:BOne x^2', 'cell:C', 'cell:D', 'para:After.'], wantMarks: ['math:x^2'] })
  await row('a table', { doc: three, at: ['a', 5], data: html('<table><thead><tr><th>Item</th><th>Fee</th></tr></thead><tbody><tr><td>Rent</td><td><b>10</b></td></tr><tr><td colspan="2">Total</td></tr></tbody></table>'),
    want: ['para:Start', 'cell:Item', 'cell:Fee', 'cell:Rent', 'cell:10', 'cell:Total', 'cell:', 'para: here.', 'para:Middle words.', 'para:End.'], wantMarks: ['b:10'],
    keep: async (_p, b) => ok(b.slice(1, 7).every((c) => c.cell?.cols === 2 && c.cell.table === b[1].cell.table) && b[1].cell.head === true && !b[3].cell.head, 'the cells are one two-column table with a head') })
  await row('Google Docs', { doc: one('para', ''), at: ['a', 0], data: html('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr" style="line-height:1.38;"><span style="font-weight:400;white-space:pre-wrap;">Plain </span><span style="font-weight:700;font-style:italic;white-space:pre-wrap;">both</span></p><ul><li dir="ltr" aria-level="1"><p role="presentation"><span style="white-space:pre-wrap;">item</span></p></li></ul></b>'),
    want: ['para:Plain both', 'ul:item'], wantMarks: ['b:both', 'i:both'] })
  await row('Word', { doc: one('para', ''), at: ['a', 0], data: html('<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p{color:red}</style></head><body><p class=MsoNormal>Intro\r\ntext<o:p></o:p></p><p class=MsoListParagraph style=\'text-indent:-.25in;mso-list:l0 level1 lfo1\'><![if !supportLists]><span style=\'font-family:Symbol\'><span style=\'mso-list:Ignore\'>·<span style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp;</span></span></span><![endif]>Point</p><p class=MsoListParagraph style=\'mso-list:l0 level2 lfo1\'><span style=\'mso-list:Ignore\'>1.</span>Sub</p></body></html>'),
    want: ['para:Intro text', 'ul:Point', 'ol1:Sub'] })
  await row('code, line by line', { doc: one('para', ''), at: ['a', 0], data: html('<pre>if (x) {\n  y()\n\n}</pre>'), want: ['para:if (x) {', 'para:  y()', 'para:', 'para:}'] })
  await row('text with no block of its own', { doc: three, at: ['a', 0], data: html('loose <b>bold</b><div>block</div>tail'),
    want: ['para:loose bold', 'para:block', 'para:tailStart here.', 'para:Middle words.', 'para:End.'] })

  // nothing executable, nothing loaded, no unsafe link
  requests.length = 0
  await row('hostile HTML', { doc: one('para', ''), at: ['a', 0], data: html(
    '<p onclick="alert(1)">One<script>alert(2)</script><img src="https://evil.example/pixel.png" onerror="alert(3)"></p>' +
    '<style>@import url(https://evil.example/x.css)</style><iframe src="https://evil.example/f"></iframe><svg onload="alert(4)"><text>no</text></svg>' +
    '<p style="background:url(https://evil.example/bg.png)"><a href="javascript:alert(5)">Two</a> <a href=" java\tscript:alert(6)">Three</a> <a href="data:text/html,x">Four</a></p>' +
    '<sup class="t-note" data-note="x&quot; onmouseover=&quot;alert(7)">9</sup><p><span class="t-font" data-family="x;background:url(https://evil.example/)">Five</span></p>'),
    want: ['para:One', 'para:Two Three Four', 'para:Five'], wantMarks: [],
    keep: async (p) => {
      const bad = await p.evaluate(() => [...document.querySelectorAll('#paper *')].filter((e) => /^(SCRIPT|IMG|IFRAME|STYLE|SVG|OBJECT)$/i.test(e.tagName) || [...e.attributes].some((a) => /^on/i.test(a.name) || /evil|javascript/i.test(a.value))).length)
      await p.waitForTimeout(200)
      ok(bad === 0 && !requests.some((u) => u.includes('evil')), `hostile HTML: nothing of it on the page, nothing fetched (${bad}, ${requests.filter((u) => u.includes('evil'))})`)
    } })

  // a copy of the document's own text comes back as it was
  await part(async () => {
    const doc = { body: [{ id: 'h', kind: 'h2', text: 'Fees' }, { id: 'a', kind: 'para', text: 'Pay now please.', notes: [{ id: 'n1', at: 7 }], marks: [{ t: 'b', from: 0, to: 3 }] }, { id: 'l', kind: 'ul', text: 'Item' }, { id: 'e', kind: 'para', text: '' }], footnotes: { n1: 'one' } }
    const p = await open(doc)
    await select(p, ['h', 0], ['l', 4]); await p.keyboard.press(`${MOD}+c`)
    await select(p, ['e', 0]); await p.keyboard.press(`${MOD}+v`); await p.waitForTimeout(60)
    const b = await body(p)
    eq([shape(b.slice(3)), b[4]?.notes, marks(b.slice(3))], [['h2:Fees', 'para:Pay now please.', 'ul:Item'], [{ id: 'n1', at: 7 }], ['b:Pay']], 'copied from the document and pasted back: kinds, footnote and bold')
    ok(await sound(p), 'copied from the document and pasted back: the page shows it')
    await p.done()
  })

  // what only shows on the page (a caption's number, a quotation's slant, how a
  // tracked change is drawn) is not text or formatting when it is copied
  await part(async () => {
    const by = { by: 'Ann', at: '2026-01-01T00:00:00Z' }
    const p = await open({ body: [{ id: 'c', kind: 'caption', text: 'Cap', caption: { kind: 'figure' } }, { id: 'q', kind: 'quote', text: 'Said so' },
      { id: 't', kind: 'para', text: 'old new end', marks: [{ t: 'del', from: 0, to: 4, ...by }, { t: 'ins', from: 4, to: 8, ...by }] }, { id: 'e', kind: 'para', text: '' }] })
    await select(p, ['c', 0], ['t', 11]); await p.keyboard.press(`${MOD}+c`)
    await select(p, ['e', 0]); await p.keyboard.press(`${MOD}+v`); await p.waitForTimeout(60)
    const b = (await body(p)).slice(3)
    eq([shape(b), marks(b), b[0]?.caption], [['caption:Cap', 'quote:Said so', 'para:new end'], [], { kind: 'figure' }], 'a caption, a quotation and tracked changes copied and pasted back')
    ok(await sound(p), 'a caption, a quotation and tracked changes copied and pasted back: the page shows them')
    await p.done()
  })

  // ─────────────────────────────────────────── undo
  await part(async () => {
    const p = await open(three)
    await select(p, ['b', 6]); await paste(p, text('One'))
    // as the live session delivers a collaborator's edit
    await p.evaluate(() => { window.bento.doc.body[0].text = 'Changed by somebody else.'; window.bento.store.touch() })
    await p.keyboard.press(`${MOD}+z`)
    eq(shape(await body(p)), ['para:Changed by somebody else.', 'para:Middle words.', 'para:End.'], 'undoing a one-line paste keeps what a collaborator did to another paragraph meanwhile')
    await p.done()
  })
  await part(async () => {
    const p = await open(three)
    await select(p, ['b', 6]); await paste(p, text('One\nTwo'))
    await p.keyboard.press(`${MOD}+z`); await p.keyboard.type('XY')
    eq(shape(await body(p)), ['para:Start here.', 'para:MiddleXY words.', 'para:End.'], 'typing after undoing a paste goes where the paste was')
    await p.keyboard.press(`${MOD}+z`); await select(p, ['b', 6]); await paste(p, text('One\nTwo'))
    await p.keyboard.press(`${MOD}+z`); await p.keyboard.press(`${MOD}+v`); await p.waitForTimeout(60)
    eq(shape(await body(p)), ['para:Start here.', 'para:MiddleOne', 'para:Two words.', 'para:End.'], 'pasting again after undoing a paste goes where the paste was')
    await p.keyboard.press(`${MOD}+z`); await p.keyboard.press(`${MOD}+Shift+z`); await p.keyboard.type('XY')
    eq(shape(await body(p)), ['para:Start here.', 'para:MiddleOne', 'para:TwoXY words.', 'para:End.'], 'typing after redoing a paste goes after the pasted text')
    await p.done()
  })

  // ──────────────────────────────────────────── other ways in with line breaks
  await part(async () => {
    const p = await open(three)
    const cdp = await p.context().newCDPSession(p)
    const want = ['para:StartOne', 'para:Two', 'para:Three here.', 'para:Middle words.', 'para:End.']
    const back = async (m) => { await p.keyboard.press(`${MOD}+z`); eq(shape(await body(p)), shape(three.body), m) }
    await select(p, ['a', 5]); await cdp.send('Input.insertText', { text: 'One\nTwo\nThree' })
    eq(shape(await body(p)), want, 'inserted text with line breaks (dictation, a mobile keyboard)'); ok(await sound(p), '  and the page shows it'); await back('  one undo step')
    await select(p, ['a', 5])
    await cdp.send('Input.imeSetComposition', { text: 'One\nTwo\nThree', selectionStart: 13, selectionEnd: 13 }); await cdp.send('Input.insertText', { text: 'One\nTwo\nThree' })
    eq(shape(await body(p)), want, 'an input method that commits several lines'); ok(await sound(p), '  and the page shows it'); await back('  one undo step')
    await select(p, ['a', 5]); await p.evaluate(() => document.execCommand('insertText', false, 'One\nTwo\nThree'))
    eq(shape(await body(p)), want, 'a script or extension inserting several lines'); ok(await sound(p), '  and the page shows it')
    await p.keyboard.press('End'); await p.keyboard.type('!')
    eq(shape(await body(p))[2], 'para:Three here.!', '  and typing goes on in the last of them')
    await p.done()
  })
  await part(async () => {
    // spellcheck replaces the selection through dataTransfer; the event is the browser's own shape
    const p = await open(three)
    await select(p, ['b', 0], ['b', 6])
    await p.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'One\nTwo')
      document.getElementById('paper').dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertReplacementText', dataTransfer: dt, bubbles: true, cancelable: true })) })
    eq(shape(await body(p)), ['para:Start here.', 'para:One', 'para:Two words.', 'para:End.'], 'a replacement with a line break')
    await p.done()
  })

  // ──────────────────────────────────────────────────────── drop
  const point = (p, id, at) => p.evaluate(([id, at]) => { const t = document.createTreeWalker(document.querySelector(`#paper [data-id="${id}"]`), 4).nextNode(), r = document.createRange()
    r.setStart(t, at); r.setEnd(t, at + 1); const q = r.getBoundingClientRect(); return [q.left + 1, q.top + q.height / 2] }, [id, at])
  // On a busy machine the browser sometimes ends a simulated drag with no `drop`
  // at all, so the page is told nothing. Only that is tried again.
  const drag = async (p, [x, y], [u, v], key) => {
    await p.evaluate(() => { window.__drops = 0; document.addEventListener('drop', () => { window.__drops++ }, true) })
    for (let i = 0; i < 6; i++) {
      if (key) await p.keyboard.down(key)
      await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 8, y + 2, { steps: 3 }); await p.mouse.move(u, v, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(80)
      if (key) await p.keyboard.up(key)
      if (await p.evaluate(() => window.__drops)) return
    }
    ok(false, 'the browser delivered the drop')
  }
  for (const [name, from, to, target, want] of [
    ['a selection dragged across paragraphs, later in the document', ['a', 6], ['b', 6], ['z', 3], ['para:Start  words.', 'para:Endhere.', 'para:Middle.']],
    ['words dragged earlier in the document', ['b', 0], ['b', 6], ['a', 5], ['para:StartMiddle here.', 'para: words.', 'para:End.']],
    ['words dragged within a paragraph', ['a', 0], ['a', 5], ['a', 10], ['para: hereStart.', 'para:Middle words.', 'para:End.']],
  ]) {
  await part(async () => {
    const p = await open(three)
    await select(p, from, to)
    await drag(p, await point(p, from[0], from[1] + 1), await point(p, ...target))
    eq(shape(await body(p)), want, `${name}: moved in the document`)
    ok(await sound(p), `${name}: the page shows it`)
    await p.keyboard.press(`${MOD}+z`)
    eq(shape(await body(p)), shape(three.body), `${name}: one undo step`)
    await p.done()
  })
  }
  // what is dragged takes exactly the markers inside it, and none is ever in two places
  const other = { id: 'b', kind: 'para', text: 'Other text here.' }
  const saveOf = async (p) => { const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.keyboard.press(`${MOD}+s`)]); const f = join(tmp, `drag-${n++}`); await dl.saveAs(f); return docOf(readFileSync(f, 'utf8')).body }
  for (const [name, doc, from, want, held] of [
    ['a word before a footnote marker', noted, [4, '<0'], ['para:Pay  or later.', 'para:Other nowtext here.'], [['notes@4'], []]],
    ['a word with its footnote marker', noted, [4, '>0'], ['para:Pay  or later.', 'para:Other nowtext here.'], [[], ['notes@9']]],
    ['words around a footnote marker', noted, [4, 10], ['para:Pay  later.', 'para:Other now ortext here.'], [[], ['notes@9']]],
    ['a word before a citation', cited, [4, '<0'], ['para:See  for more.', 'para:Other Smithtext here.'], [['cites@4'], []]],
    ['a word after a citation', cited, ['>0', 13], ['para:See Smith more.', 'para:Other  fortext here.'], [['cites@9'], []]],
    ['a word with the citation before it', cited, ['<0', 13], ['para:See Smith more.', 'para:Other  fortext here.'], [[], ['cites@6']]],
  ]) await part(async () => {
    const p = await open({ ...doc, body: [...doc.body, other] })
    await pick(p, 'a', ...from)
    const mid = await p.evaluate(() => { const q = getSelection().getRangeAt(0).getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2] })
    await drag(p, mid, await point(p, 'b', 6))
    ok(await sound(p), `${name} dragged: the page shows it`)
    const b = await saveOf(p)
    eq([shape(b), atoms(b)], [want, held], `${name} dragged: words and marker, in the saved file`)
    await p.done()
  })
  await part(async () => {
    const p = await open(three)
    await select(p, ['b', 0], ['b', 6]); await drag(p, await point(p, 'b', 1), await point(p, 'a', 5), 'Control')
    eq(shape(await body(p)), ['para:StartMiddle here.', 'para:Middle words.', 'para:End.'], 'words dragged with Ctrl held: copied')
    await p.done()
  })
  await part(async () => {
    const cells = ['A cell', 'B cell'].map((t, i) => ({ id: `c${i}`, kind: 'cell', text: t, cell: { table: 't', cols: 2 } }))
    const formula = { id: 'm', kind: 'math', text: 'x^2' }, picture = { id: 'i', kind: 'image', text: '', image: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=' } }
    for (const [name, mid, want] of [
      ['a formula', formula, ['para:before ter', 'cell:A cell', 'cell:B text x^2 afcell']],
      // it would be gone from the document: the drop is refused
      ['a picture', picture, ['para:before text', 'image:', 'para:after', 'cell:A cell', 'cell:B cell']],
    ]) {
      const p = await open({ body: [{ id: 's', kind: 'para', text: 'before text' }, mid, { id: 'e', kind: 'para', text: 'after' }, ...cells] })
      await select(p, ['s', 7], ['e', 2]); await drag(p, await point(p, 's', 9), await point(p, 'c1', 2))
      eq(shape(await body(p)), want, `paragraphs with ${name} between them dragged into a table cell: nothing is lost`)
      ok(await sound(p), '  and the page shows it')
      await p.done()
    }
  })
  await part(async () => {
    const src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60"/></svg>')
    for (const track of [false, true]) for (const [how, id, at, want] of [
      ['later', 'b', 6, ['para:First words here.', 'para:Second', 'image:', 'para: words here.']], ['earlier', 'a', 5, ['para:First', 'image:', 'para: words here.', 'para:Second words here.']],
    ]) {
      const p = await open({ track, body: [{ id: 'a', kind: 'para', text: 'First words here.' }, { id: 'i', kind: 'image', text: '', image: { src } }, { id: 'b', kind: 'para', text: 'Second words here.' }] })
      const q = await p.locator('#paper figure img').boundingBox()
      await drag(p, [q.x + q.width / 2, q.y + q.height / 2], await point(p, id, at))
      eq(shape(await body(p)), want, `${track ? 'tracked: ' : ''}a picture dragged ${how} in the document: moved, with nothing left in its place`)
      ok(await sound(p), '  and the page shows it')
      await p.keyboard.press(`${MOD}+z`)
      eq(shape(await body(p)), ['para:First words here.', 'image:', 'para:Second words here.'], '  one undo step')
      await p.done()
    }
  })
  await part(async () => {
    // from another element: a real drag of real text from outside the paper
    const p = await open(three)
    await p.evaluate(() => { const t = document.createElement('textarea'); t.value = 'One\nTwo\nThree'; t.id = 'src'; t.style.cssText = 'position:fixed;left:300px;bottom:10px;width:200px;height:80px;z-index:99;font:16px monospace'; document.body.append(t); t.focus(); t.select() })
    const q = await p.locator('#src').boundingBox()
    await drag(p, [q.x + 12, q.y + 12], await point(p, 'a', 5))
    eq(shape(await body(p)), ['para:StartOne', 'para:Two', 'para:Three here.', 'para:Middle words.', 'para:End.'], 'lines dragged in from outside')
    ok(await sound(p), 'lines dragged in from outside: the page shows them')
    await p.done()
  })

  // beside what holds no text: nothing pasted there may be lost
  await part(async () => {
    const cells = ['A', 'B', 'C'].map((t, i) => ({ id: `c${i}`, kind: 'cell', text: t, cell: { table: 't', cols: 2 } }))
    const p = await open({ body: [{ id: 'i', kind: 'image', text: '', image: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=' } }, ...cells] })
    const put = (sel) => p.evaluate((q) => { document.getElementById('paper').focus(); getSelection().collapse(document.querySelector(q), 0) }, sel)
    await put('#paper td[data-pad]'); await paste(p, text('One\nTwo'))
    eq(shape(await body(p)), ['image:', 'cell:A', 'cell:B', 'cell:COne Two'], 'in the empty cell that pads a short row: in the cell before it')
    await put('#paper figure'); await paste(p, text('Three\nFour'))
    eq(shape(await body(p)), ['image:', 'para:Three', 'para:Four', 'cell:A', 'cell:B', 'cell:COne Two'], 'on a picture: after it')
    ok(await sound(p), 'the page shows both')
    await p.done()
  })

  // ─────────────────────────────────────────── tracked, view-only
  await part(async () => {
    const p = await open({ ...three, track: true })
    const cdp = await p.context().newCDPSession(p)
    await select(p, ['a', 5])
    await cdp.send('Input.imeSetComposition', { text: 'One\nTwo', selectionStart: 7, selectionEnd: 7 }); await cdp.send('Input.insertText', { text: 'One\nTwo' })
    eq([shape(await body(p)).slice(0, 2), marks(await body(p))], [['para:StartOne', 'para:Two here.'], ['ins:One', 'ins:Two']], 'tracked: an input method that commits several lines')
    await select(p, ['z', 3]); await p.evaluate(() => document.execCommand('insertText', false, 'One\nTwo'))
    const b = await body(p)
    eq([shape(b).slice(3), marks(b).slice(2)], [['para:EndOne', 'para:Two.'], ['ins:One', 'ins:Two']], 'tracked: a script inserting several lines')
    ok(await sound(p), 'tracked: the page shows both')
    await p.done()
  })
  await part(async () => {
    const p = await open({ ...three, track: true })
    await select(p, ['a', 6], ['a', 10]); await paste(p, text('One\nTwo\nThree'))
    const b = await body(p)
    eq(shape(b), ['para:Start One', 'para:Two', 'para:Threehere.', 'para:Middle words.', 'para:End.'], 'tracked: the pasted lines are in, the replaced word is kept')
    eq(marks(b), ['ins:One', 'ins:Two', 'ins:Three', 'del:here'], 'tracked: inserted lines and the deleted word are marked as changes')
    ok(await sound(p), 'tracked: the page shows it')
    await p.done()
  })
  await part(async () => {
    const p = await open({ ...three, collab: { room: 'wss://sync.bento.page/r/x', key: 'k', on: false, role: 'reader' } })
    const before = JSON.stringify(await body(p))
    await select(p, ['a', 5]); await paste(p, text('One\nTwo'))
    await p.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'One\nTwo'); document.getElementById('paper').dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true })) })
    ok(JSON.stringify(await body(p)) === before && await sound(p), 'a view-only copy takes no paste, on screen or in the document')
    await p.done()
  })

  // ─────────────────────────────────────────── a long paste, saved and reopened
  // a few first: where those are lost, thousands show nothing more and take a minute
  let lost = false
  for (const size of [3, LONG]) for (const [name, data] of [
    ['plain', (ps) => text(ps.join('\n'))],
    ['rich', (ps) => html(ps.map((s) => `<p>${s}</p>`).join(''))],
  ]) {
  if (size > 3 && lost) { ok(false, `${size} ${name} paragraphs: not tried, 3 were lost`); continue }
  await part(async () => {
    const ps = Array.from({ length: size }, (_, i) => `PARA-${i} The quick brown fox jumps over the lazy dog.`)
    const p = await open(three)
    const before = await p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc)))
    await select(p, ['a', 11]); await clip(p, data(ps))
    // the time the paste holds the page: the shortcut to the next frame
    const ms = await (async () => { const t = Date.now(); await p.keyboard.press(`${MOD}+v`); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r()))); return Date.now() - t })()
    const want = ['Start here.' + ps[0], ...ps.slice(1), 'Middle words.', 'End.']
    const same = (b) => b.length === want.length && b.every((x, i) => norm(x.text) === want[i])
    const doc = await p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc)))
    if (!same(doc.body)) lost = true
    ok(same(doc.body), `${size} ${name} paragraphs reach the document (${doc.body.length} blocks of ${want.length})`)
    ok(new Set(doc.body.map((b) => b.id)).size === doc.body.length, `${size} ${name} paragraphs: every id is unique`)
    ok(ms < 8000, `${size} ${name} paragraphs: the paste took ${ms} ms`)
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.keyboard.press(`${MOD}+s`)])
    const saved = join(tmp, `saved-${name}.bento.html`)
    await dl.saveAs(saved); await p.done()
    const onDisk = docOf(readFileSync(saved, 'utf8'))
    ok(same(onDisk.body), `${size} ${name} paragraphs are in the saved file (${onDisk.body.length} blocks)`)
    const r = await open(null, pathToFileURL(saved).href)
    ok(same(await body(r)) && (await r.evaluate(() => document.getElementById('paper').textContent)).includes(`PARA-${size - 1} `), `${size} ${name} paragraphs are there when the file is opened again`)
    await r.done()

    // two replicas: one gets the paste as ops from the other, which is typing meanwhile
    const clone = (v) => JSON.parse(JSON.stringify(v))
    const A = new SyncState('a'), B = new SyncState('b')
    const da = clone(before), db = clone(before)
    A.adopt(da); B.adopt(db)
    const was = clone(db); db.body[2].text = 'The end.'
    const typed = B.diff(was, db, { text: true })
    const ops = A.diff(da, doc, { text: true })
    B.apply(db, ops); A.apply(doc, typed)
    const flat = (d) => d.body.map((b) => [b.id, b.kind, b.text])
    ok(JSON.stringify(flat(doc)) === JSON.stringify(flat(db)) && db.body.length === want.length && norm(db.body[1].text) === ps[1] && db.body.at(-1).text === 'The end.',
      `${size} ${name} paragraphs reach a collaborator, beside what they typed (${db.body.length} blocks there)`)
  })
  }

  // made to be slow, or to bring the page down
  await part(async () => {
    const p = await open(one('para', 'x'))
    const took = async (data) => { await clip(p, data); await select(p, ['a', 1]); const t = Date.now(); await p.keyboard.press(`${MOD}+v`); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r()))); return Date.now() - t }
    const mso = await took(html(`<p style="${'mso-list:'.repeat(60000)}">One</p>`))
    ok(norm((await body(p))[0].text) === 'xOne' && mso < 2500, `a paragraph with a hostile Word list style is pasted without a wait (${mso} ms)`)
    const pad = await took(text(`a${' '.repeat(200000)}b\nc`))
    ok(pad < 2500, `a line with a very long run of spaces is pasted without a wait (${pad} ms)`)
    await p.done()
  })
  await part(async () => {
    const p = await open(one('para', 'x'))
    let crashed = false
    p.on('crash', () => { crashed = true })
    const tex = '\\frac'.repeat(3000)
    await clip(p, html(`<p>a</p><p>q<span class="t-math" contenteditable="false" data-tex="${tex}">f</span></p>`)); await select(p, ['a', 1])
    await p.keyboard.press(`${MOD}+v`).catch(() => {})
    await p.waitForTimeout(500)
    ok(!crashed, 'a formula nested thousands deep does not crash the page')
    if (!crashed) { eq(shape(await body(p)), ['para:xa', `para:q${tex}`], '  and it is in the document'); ok(await p.evaluate(() => document.querySelector('#paper .t-merr')?.textContent.startsWith('\\frac\\frac')), '  shown as its source') }
    p.done().catch(() => {})
  })

  // last: much deeper, and a browser inserting it itself hangs its page
  await row('HTML nested far too deep', { doc: one('para', 'x'), at: ['a', 1], data: html('<div>'.repeat(600) + 'deep' + '</div>'.repeat(600), 'deep'), want: ['para:xdeep'] })
} finally {
  await browser.close()
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
