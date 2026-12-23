// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Editing beside what is drawn in place of text: formulas, footnotes,
// citations, cross-references and fields.
//
//   npm run build:single --prefix type && node scripts/test-type-markers-browser.mjs
//
// WHY. A formula shows glyphs and stands for its source; the others show a
// number or a name and stand for no text at all. Each part of the editor had
// its own idea of that, so one letter typed in a paragraph with a formula put
// the formula's glyphs in the document in place of its source, and Save wrote
// that, while the screen still showed it typeset. And a caret beside a marker
// was put back by its offset alone, which is on both sides of it: it crossed
// the marker by itself, and Ctrl+B took the marker into the selection.
//
// Real keys in the packaged editor. After every step the page and the document
// are read as the same list of tokens (characters and markers) and must agree
// with each other, with what the step should have done, and with where the
// caret should be; and the saved file must hold that document.
//
//   SEEDS (8)  STEPS (45)  SEED (1)   the random run
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SyncState } from '../type/src/sync/crdt.ts'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`) } else console.log(`  ok    ${m}`) }
const eq = (got, want, m) => { const g = JSON.stringify(got), w = JSON.stringify(want); ok(g === w, g === w ? m : `${m}\n          got  ${g}\n          want ${w}`) }
const MOD = 'ControlOrMeta'
const SHELL = process.env.TYPE_SHELL || new URL('../type/dist-single/Bento_Type.bento.html', import.meta.url).href
const tmp = mkdtempSync(join(tmpdir(), 'bento-type-markers-'))
const shellHtml = readFileSync(SHELL.startsWith('file:') ? fileURLToPath(SHELL) : SHELL, 'utf8')
const BLOCK = '<script type="application/bento+json" id="bento-doc"></script>'
if (!shellHtml.includes(BLOCK)) throw new Error('the shell has no empty #bento-doc block to seed')
const docOf = (html) => {
  const m = /<script\b[^>]*\bid="bento-doc"[^>]*>/.exec(html), s = m.index + m[0].length
  return JSON.parse(html.slice(s, html.indexOf('</script', s)))
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
let n = 0

/** In the page: the paper and the document as tokens, and points between them. */
function install() {
  const NAME = { note: (e) => e.dataset.note, cite: (e) => e.dataset.cite, field: (e) => e.dataset.field, xref: (e) => e.dataset.xref, math: (e) => e.dataset.tex }
  const unit = (n) => { for (const k in NAME) if (n.classList.contains('t-' + k)) return `<${k} ${NAME[k](n)}>`; return null }
  const heavy = (e, kind) => { const w = +getComputedStyle(e).fontWeight >= 600; return w && !/^(h[1-3]|caption)$/.test(kind) }
  /** [token, bold, the DOM point before it, the one after it] */
  const read = (el) => {
    const out = [], kind = el.dataset.kind
    const walk = (n) => {
      if (n.nodeType === 3) { for (let i = 0; i < n.length; i++) out.push([n.data[i].replace('\u00a0', ' '), heavy(n.parentElement, kind), [n, i], [n, i + 1]]); return }
      if (n.nodeType !== 1 || n.tagName === 'BR' || n.matches('[data-derived],.t-cap-num')) return
      const u = unit(n)
      if (u) { const i = [...n.parentNode.childNodes].indexOf(n); out.push([u, u.startsWith('<math') && heavy(n.parentElement, kind), [n.parentNode, i], [n.parentNode, i + 1]]); return }
      n.childNodes.forEach(walk)
    }
    el.childNodes.forEach(walk)
    return out
  }
  const els = () => [...document.querySelectorAll('#paper [data-id]')]
  const point = (b, i) => { const el = els()[b], t = read(el); return i ? t[i - 1][3] : t.length ? t[0][2] : [el, 0] }
  const where = (node, offset) => {
    const all = els(), b = all.findIndex((e) => e.contains(node))
    if (b < 0) return null
    const r = document.createRange(); r.setStart(node, offset)
    return [b, read(all[b]).filter((t) => r.comparePoint(...t[3]) <= 0).length]
  }
  window.__mk = {
    screen: () => els().map((e) => read(e).map((t) => [t[0], t[1]])),
    model: () => window.bento.doc.body.map((b) => {
      const out = [], on = (t, i) => (b.marks ?? []).some((m) => m.t === t && m.from <= i && m.to > i)
      for (let i = 0; i <= b.text.length; i++) {
        for (const [k, name] of [['notes', (x) => `<note ${x.id}>`], ['refs', (x) => `<xref ${x.to}>`], ['cites', (x) => `<cite ${x.keys.join(' ')}>`], ['fields', (x) => `<field ${x.name}>`]]) {
          for (const x of b[k] ?? []) if (x.at === i) out.push([name(x), false])
        }
        const m = (b.marks ?? []).find((m) => m.t === 'math' && m.from === i), bold = on('b', i) && b.kind !== 'caption'
        if (m) { out.push([`<math ${b.text.slice(m.from, m.to)}>`, bold]); i = m.to - 1 } else if (i < b.text.length) out.push([b.text[i].replace('\u00a0', ' '), bold])
      }
      return out
    }),
    caret: () => { const s = getSelection(); if (!s.rangeCount) return null; const r = s.getRangeAt(0); return r.collapsed ? where(r.startContainer, r.startOffset) : [where(r.startContainer, r.startOffset), where(r.endContainer, r.endOffset)] },
    select: (b, i, j = i) => { const a = point(b, i), z = point(b, j); document.getElementById('paper').focus(); getSelection().setBaseAndExtent(...a, ...z) },
  }
}
async function open(doc) {
  const f = join(tmp, `d${n++}.bento.html`)
  const json = JSON.stringify({ format: 'bento/type', version: 1, docId: `mk-${n}`, title: 'Markers', footnotes: { 1: 'one', 2: 'two' }, revisions: [], signatures: {}, ...doc })
  writeFileSync(f, shellHtml.replace(BLOCK, () => BLOCK.replace('></', `>${json.replace(/</g, '\\u003c')}</`)))
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] })
  await c.route(/^https?:/, (r) => r.abort())
  await c.routeWebSocket(/.*/, (ws) => ws.close())
  await c.addInitScript(() => { delete window.showSaveFilePicker })
  const p = await c.newPage()
  p.errors = []
  p.on('pageerror', (e) => p.errors.push(e.message))
  p.on('dialog', (d) => { p.errors.push(`dialog: ${d.message()}`); return d.dismiss() })
  await p.goto(pathToFileURL(f).href)
  await p.waitForFunction(() => window.bento?.editor && window.bento?.doc)
  await p.waitForTimeout(400)
  await p.evaluate(install)
  p.done = async () => { ok(!p.errors.length, `no page error ${p.errors.join(' | ')}`); await c.close() }
  return p
}
const clip = (p, text) => p.evaluate((t) => navigator.clipboard.writeText(t), text)
const layout = (p) => p.waitForTimeout(450)          // the page layout after an edit takes the caret and puts it back
const body = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc.body)))
const look = (p) => p.evaluate(() => ({ screen: window.__mk.screen(), model: window.__mk.model(), caret: window.__mk.caret() }))
const save = async (p) => {
  const [d] = await Promise.all([p.waitForEvent('download'), p.keyboard.press(`${MOD}+s`)])
  const f = join(tmp, `s${n++}.html`); await d.saveAs(f)
  return docOf(readFileSync(f, 'utf8'))
}
const line = (b) => b.map((t) => t[0]).join('')
const bold = (b) => b.filter((t) => t[1]).map((t) => t[0]).join('')
/** Markers of two kinds at one place have no order in the document; theirs are compared as a set. */
const sorted = (b) => {
  const out = []; let run = []
  const flush = () => { out.push(...run.sort((x, y) => (x[0] < y[0] ? -1 : 1))); run = [] }
  for (const t of b) if (/^<(?!math)./.test(t[0])) run.push(t); else { flush(); out.push(t) }
  flush(); return out
}
/** The page, the document and the saved file all hold these lines. */
async function holds(p, want, name, { caret, bolds, saved = true } = {}) {
  const s = await look(p)
  eq(s.screen.map(line), want, `${name}: on screen`)
  eq(s.model.map(line), want, `${name}: in the document`)
  if (bolds !== undefined) eq(s.model.map(bold).join(''), bolds, `${name}: what is bold`)
  if (caret) eq(s.caret, caret, `${name}: the caret`)
  if (saved) eq((await save(p)).body, await body(p), `${name}: in the saved file`)
}
async function part(name, fn) { try { await fn() } catch (e) { ok(false, `${name} runs to the end: ${String(e.message).split('\n')[0]}`) } }

const FRAC = '\\frac{a}{b}'
/** One of each, in `before` | it | `after`. */
const KINDS = {
  formula: { tok: `<math ${FRAC}>`, put: (a, z) => ({ text: a + FRAC + z, marks: [{ t: 'math', from: a.length, to: a.length + FRAC.length }] }) },
  footnote: { tok: '<note 1>', put: (a, z) => ({ text: a + z, notes: [{ id: '1', at: a.length }] }) },
  citation: { tok: '<cite k1>', put: (a, z) => ({ text: a + z, cites: [{ at: a.length, keys: ['k1'] }] }) },
  reference: { tok: '<xref cap>', put: (a, z) => ({ text: a + z, refs: [{ at: a.length, to: 'cap', style: 'label' }] }) },
  field: { tok: '<field f1>', put: (a, z) => ({ text: a + z, fields: [{ at: a.length, name: 'f1' }] }) },
}
const CAP = { id: 'cap', kind: 'caption', text: 'Fees', caption: { kind: 'table' } }
const around = (k, a, z, more = {}) => ({ body: [CAP, { id: 'u', kind: 'para', text: 'above' }, { id: 'b', kind: 'para', ...KINDS[k].put(a, z), ...more }, { id: 'c', kind: 'para', text: 'below' }] })
const press = async (p, ...keys) => { for (const k of keys) { if (k === 'wait') await layout(p); else await p.keyboard.press(k.replace('Mod', MOD)) } }

try {
  // ─────────────────────────────── one step, or a few, beside each kind
  for (const k in KINDS) {
    const { tok } = KINDS[k], doc = around(k, 'Let ', ' be the ratio.'), row = (mid) => ['Fees', 'above', mid, 'below']
    // caret: tokens before it. 'Let ' is 4, the marker 1, ' be the ' 8.
    const run = (name, at, keys, want, o = {}) => part(`${k}: ${name}`, async () => {
      const p = await open(o.doc ?? doc)
      await p.evaluate(([i, j]) => window.__mk.select(2, i, j), [at, o.to ?? at])
      if (o.clip) await clip(p, o.clip)
      await press(p, ...keys)
      await holds(p, want, `${k}: ${name}`, { ...o, saved: o.saved ?? true })
      await p.done()
    })
    await run('a letter elsewhere in the paragraph', 13, ['X'], row(`Let ${tok} be the Xratio.`), { caret: [2, 14] })
    await run('type, then Enter', 13, ['X', 'Enter'], ['Fees', 'above', `Let ${tok} be the X`, 'ratio.', 'below'], { caret: [3, 0] })
    await run('type, then paste', 13, ['X', 'Mod+v'], row(`Let ${tok} be the XPASTEDratio.`), { clip: 'PASTED', caret: [2, 20] })
    await run('type, then bold the next words', 13, ['X', ...Array(5).fill('Shift+ArrowRight'), 'Mod+b'], row(`Let ${tok} be the Xratio.`), { bolds: 'ratio', caret: [[2, 14], [2, 19]] })
    await run('type, then Delete', 13, ['X', 'Delete'], row(`Let ${tok} be the Xatio.`), { caret: [2, 14] })
    await run('bold the word after it, then type over it', 5, [...Array(4).fill('Shift+ArrowRight'), 'Mod+b', 'wait', 'Y'], row(`Let ${tok}Ythe ratio.`), { caret: [2, 6] })
    await run('bold it with the word before it, then Delete', 2, ['Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Mod+b', 'Delete'], row('Le be the ratio.'), { caret: [2, 2] })
    await run('type and take it back, wait, type', 5, ['X', 'Backspace', 'wait', 'Y'], row(`Let ${tok}Y be the ratio.`), { caret: [2, 6] })
    await run('delete the next letter, wait, type', 5, ['Delete', 'wait', 'Y'], row(`Let ${tok}Ybe the ratio.`), { caret: [2, 6] })
    await run('type, undo, type', 5, ['X', 'Mod+z', 'Y'], row(`Let ${tok}Y be the ratio.`), { caret: [2, 6] })
    await run('type in front of it, wait, type', 4, ['X', 'wait', 'Y'], row(`Let XY${tok} be the ratio.`), { caret: [2, 6] })
    const tight = around(k, 'Let', 'be.')            // no space where the paragraph is cut
    await run('Enter behind it', 4, ['Enter', 'Y'], ['Fees', 'above', `Let${tok}`, 'Ybe.', 'below'], { doc: tight, caret: [3, 1] })
    await run('Enter in front of it', 3, ['Enter', 'Y'], ['Fees', 'above', 'Let', `Y${tok}be.`, 'below'], { doc: tight, caret: [3, 1] })
    await run('Backspace takes it', 5, ['Backspace', 'Y'], row('Let Y be the ratio.'), { caret: [2, 5] })
    await run('Delete takes it', 4, ['Delete', 'Y'], row('Let Y be the ratio.'), { caret: [2, 5] })
    await run('typing over a stretch with it in', 2, ['X'], row('LeXbe the ratio.'), { to: 6, caret: [2, 3] })
    await run('Enter over a stretch with it in', 2, ['Enter'], ['Fees', 'above', 'Le', 'be the ratio.', 'below'], { to: 6, caret: [3, 0] })
    await run('Backspace, undo', 5, ['Backspace', 'Mod+z', 'Y'], row(`Let ${tok}Y be the ratio.`), { caret: [2, 6] })
    const alone = around(k, '', '')
    for (const key of ['Backspace', 'Control+Backspace']) {
      await run(`alone in its paragraph, ${key}`, 1, [key], row(''), { doc: alone, caret: [2, 0] })
      await run(`alone in its paragraph, ${key}, type`, 1, [key, 'Y'], row('Y'), { doc: alone, caret: [2, 1], saved: false })
    }
    await run('alone in its paragraph, Delete', 0, ['Delete'], row(''), { doc: alone, caret: [2, 0] })
    await run('alone in its paragraph, type each side', 0, ['X', 'ArrowRight', 'Y'], row(`X${tok}Y`), { doc: alone, caret: [2, 3] })

    await part(`${k}: a change of kind`, async () => {
      const p = await open(doc)
      await p.evaluate(() => { window.__mk.select(2, 5); window.bento.editor.setKind('ul') })
      await p.keyboard.press('Y')
      await holds(p, row(`Let ${tok}Y be the ratio.`), `${k}: made a list item, then type`, { caret: [2, 6], saved: false })
      await p.done()
    })

    // the same rule in a caption, a cell, a list item and a heading
    for (const [where, b] of [['caption', { kind: 'caption', caption: { kind: 'figure' } }], ['cell', { kind: 'cell', cell: { table: 't', cols: 1, head: true } }], ['list item', { kind: 'ul' }], ['heading', { kind: 'h2' }]]) {
      for (const track of [false, true]) {
        await part(`${k} in a ${where}`, async () => {
          const p = await open({ ...around(k, 'Let ', ' be the ratio.', b), ...(track ? { track: true } : {}) })
          await p.evaluate(() => window.__mk.select(2, 13))
          await press(p, 'X', 'wait')
          await p.evaluate(() => window.__mk.select(2, 5))
          await press(p, 'Y', 'wait', 'Z')
          await holds(p, row(`Let ${tok}YZ be the Xratio.`), `${k} in a ${where}${track ? ', tracked' : ''}`, { caret: [2, 7] })
          ok(await p.evaluate(() => { const e = document.querySelector('#paper [data-id=b]'), t = () => e.tagName + e.textContent; const a = t(); window.bento.editor.render(); const f = document.querySelector('#paper [data-id=b]'); return a === f.tagName + f.textContent }), `${k} in a ${where}${track ? ', tracked' : ''}: it shows what a redraw shows`)
          await p.done()
        })
      }
    }

    // tracked: what is deleted is struck out, itself and not its bare source
    await part(`${k}, tracked`, async () => {
      const p = await open({ ...doc, track: true })
      await p.evaluate(() => window.__mk.select(2, 6))
      await press(p, 'Backspace')
      await holds(p, row(`Let ${tok} be the ratio.`), `${k}, tracked: the letter behind it struck out`)
      const b = (await body(p))[2], del = b.marks.find((m) => m.t === 'del')
      eq(b.text.slice(del.from, del.to), ' ', `${k}, tracked: that letter and no other`)
      await p.evaluate(() => window.__mk.select(2, 0, 9))
      await press(p, 'Backspace')
      await holds(p, row(`Let ${tok} be the ratio.`), `${k}, tracked: a stretch with it in, struck out`)
      await p.done()
    })
  }

  // ─────────────────────────────── beside a letter like the one typed
  await part('the same letter', async () => {
    const p = await open({ track: true, body: [{ id: 'b', kind: 'para', text: 'foxx^2', marks: [{ t: 'math', from: 3, to: 6 }], notes: [{ id: '1', at: 2 }] }] })
    await p.evaluate(() => window.__mk.select(0, 4)); await press(p, 'x')         // in front of x^2
    await p.evaluate(() => window.__mk.select(0, 2)); await press(p, 'x')         // in front of the footnote, an x behind it
    const b = (await body(p))[0]
    eq([b.text, b.marks.filter((m) => m.t !== 'ins').map((m) => [m.t, m.from, m.to]), b.marks.filter((m) => m.t === 'ins').map((m) => [m.from, m.to]), b.notes[0].at],
      ['foxxxx^2', [['math', 5, 8]], [[2, 3], [4, 5]], 3], 'tracked: a letter like its neighbour is marked where it was typed')
    await p.done()
  })

  // ─────────────────────────────── two formulas side by side; a picture of a formula
  await part('two formulas', async () => {
    const p = await open({ body: [{ id: 'b', kind: 'para', text: 'x^2ay^2', marks: [{ t: 'math', from: 0, to: 3 }, { t: 'math', from: 4, to: 7 }] }] })
    await p.evaluate(() => window.__mk.select(0, 2)); await press(p, 'Backspace')
    await holds(p, ['<math x^2><math y^2>'], 'the letter between two formulas deleted: still two')
    await press(p, 'X')
    await holds(p, ['<math x^2>X<math y^2>'], 'and a letter between them again')
    await p.done()
  })
  await part('an equation of its own', async () => {
    const eqn = { id: 'e', kind: 'math', text: FRAC }
    const p = await open({ body: [{ id: 'u', kind: 'para', text: 'above' }, eqn, { id: 'c', kind: 'para', text: 'below' }] })
    await p.evaluate(() => { const e = document.querySelector('#paper [data-id=e]'), w = document.createTreeWalker(e, 4); let t, l; while ((t = w.nextNode())) l = t; document.getElementById('paper').focus(); getSelection().collapse(l, l.length) })
    await press(p, 'X', 'Backspace', 'Delete')
    eq((await body(p))[1], eqn, 'keys in an equation block leave its source as it was')
    ok(await p.evaluate(() => { const t = () => document.getElementById('paper').textContent; const a = t(); window.bento.editor.render(); return a === t() }), '  and the page shows it')
    await p.done()
  })

  // ─────────────────────────────── comments, links and find beside a formula; a collaborator
  await part('comments, links, find, sync', async () => {
    const text = `Let ${FRAC} be the ratio of parts.`, at = (w) => [text.indexOf(w), text.indexOf(w) + w.length]
    const [cf, ct] = at('ratio'), [lf, lt] = at('parts')
    const doc = { body: [{ id: 'b', kind: 'para', text, marks: [{ t: 'math', from: 4, to: 15 }, { t: 'link', from: lf, to: lt, href: 'https://x.test/' }] }],
      comments: { t1: { id: 't1', block: 'b', from: cf, to: ct, quote: 'ratio', messages: [{ id: 'm1', author: 'Ann', at: '2026-01-01T00:00:00Z', text: 'why' }] } } }
    const p = await open(doc)
    const before = await p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc)))
    await p.evaluate(() => window.__mk.select(0, 5)); await press(p, 'X', 'wait')
    const after = await p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc))), b = after.body[0], link = b.marks.find((m) => m.t === 'link')
    eq(b.text, `Let ${FRAC}X be the ratio of parts.`, 'a letter behind a formula')
    eq(b.text.slice(link.from, link.to), 'parts', 'the link stays on its word')
    const th = after.comments?.t1
    eq(th && b.text.slice(th.from, th.to), 'ratio', 'the comment stays on its word')
    await press(p, 'Mod+f'); await p.keyboard.type('ratio'); await p.waitForTimeout(300)
    const lit = await p.evaluate(() => [...(CSS.highlights ?? [])].flatMap(([k, h]) => [...h].map((r) => [k, r.toString()])))
    ok(lit.length === 0 || lit.every(([, s]) => s === 'ratio'), `what find and comments light up is the word: ${JSON.stringify(lit)}`)
    const A = new SyncState('a'), B = new SyncState('b'), da = JSON.parse(JSON.stringify(before)), db = JSON.parse(JSON.stringify(before))
    A.adopt(da); B.adopt(db)
    B.apply(db, A.diff(da, after, { text: true }))
    eq([db.body[0].text, db.body[0].marks], [b.text, b.marks], 'a collaborator gets the same paragraph, formula and link')
    await p.done()
  })

  // ─────────────────────────────── a table made to be slow
  await part('hostile table', async () => {
    const p = await open({ body: [{ id: 'b', kind: 'para', text: 'x' }] })
    await p.evaluate(() => document.addEventListener('copy', (e) => { e.preventDefault(); e.stopImmediatePropagation(); e.clipboardData.setData('text/html', `<table>${'<tr><td rowspan=65534>x</td></tr>'.repeat(15000)}</table>`); e.clipboardData.setData('text/plain', 'x') }, { capture: true, once: true }))
    await p.evaluate(() => window.__mk.select(0, 0, 1)); await press(p, 'Mod+c'); await p.evaluate(() => window.__mk.select(0, 1))
    // the reading alone: drawing thousands of paragraphs is the same for any paste
    await p.evaluate(() => {
      const parse = DOMParser.prototype.parseFromString, commit = window.bento.store.commit
      let t = 0
      DOMParser.prototype.parseFromString = function (...a) { const r = parse.apply(this, a); t = performance.now(); return r }
      window.bento.store.commit = function (...a) { window.__ms ??= performance.now() - t; return commit.apply(this, a) }
    })
    await press(p, 'Mod+v')
    await p.waitForFunction(() => window.__ms !== undefined, null, { timeout: 60000 })
    const ms = await p.evaluate(() => window.__ms)
    ok(ms >= 0 && ms < 2000, `15,000 rows that each claim every row below are read without a wait (${Math.round(ms)} ms)`)
    await p.done()
  })

  // ─────────────────────────────── random, beside all of them
  const SEEDS = +(process.env.SEEDS || 8), STEPS = +(process.env.STEPS || 45), FIRST = +(process.env.SEED || 1)
  const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  const seedDoc = () => ({ body: [CAP,
    { id: 'p1', kind: 'para', text: `abc${FRAC}defgh`, marks: [{ t: 'math', from: 3, to: 14 }, { t: 'b', from: 16, to: 18 }], notes: [{ id: '1', at: 2 }], cites: [{ at: 17, keys: ['k1'] }] },
    { id: 'p2', kind: 'ul', text: 'x^2', marks: [{ t: 'math', from: 0, to: 3 }] },
    { id: 'p3', kind: 'para', text: 'ijklmn', fields: [{ at: 0, name: 'f1' }], refs: [{ at: 6, to: 'cap', style: 'label' }], notes: [{ id: '2', at: 3 }] },
    { id: 'c1', kind: 'cell', text: 'opqy^3', marks: [{ t: 'math', from: 3, to: 6 }], cites: [{ at: 1, keys: ['k2'] }], cell: { table: 't', cols: 2 } },
    { id: 'c2', kind: 'cell', text: 'rst', fields: [{ at: 3, name: 'f2' }], cell: { table: 't', cols: 2 } },
    { id: 'p4', kind: 'para', text: 'uvwz_1', marks: [{ t: 'math', from: 3, to: 6 }] }] })
  const isUnit = (t) => t[0].length > 1, isMark = (t) => isUnit(t) && !t[0].startsWith('<math')
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) await part(`random ${seed}`, async () => {
    const r = rng(seed), pick = (k) => Math.min(k - 1, Math.floor(r() * k)), tracked = seed % 2 === 0
    const p = await open({ ...seedDoc(), ...(tracked ? { track: true } : {}) })
    const start = await body(p), log = []
    let { screen: want, caret } = await look(p), bad = null
    const letters = (d) => d.flat().filter((t) => /^[a-pr-z]$/.test(t[0])).map((t) => t[0]).sort().join(''), words = letters(want)   // not q, P, Q: typed here
    let units = want.flat().filter(isUnit).map((t) => t[0]).sort()
    await clip(p, 'PQ')
    for (let i = 0; i < STEPS && !bad; i++) {
      // half the time go on from where the last step left the caret
      let b, at
      if (r() < 0.5 && caret && typeof caret[0] === 'number') [b, at] = caret
      else {
        b = pick(want.length); at = pick(want[b].length + 1)
        const near = want[b].flatMap((t, k) => (isUnit(t) ? [k, k + 1] : []))
        if (near.length && r() < 0.6) at = near[pick(near.length)]
        await p.evaluate(([b, i]) => window.__mk.select(b, i), [b, at])
      }
      const kinds = (await body(p)).map((x) => x.kind), row = want[b], cell = kinds[b] === 'cell'
      let op = ['type', 'type', 'enter', 'paste', 'bold', 'backspace', 'delete', 'over'][pick(8)]
      if (op === 'enter' && (cell || (kinds[b] === 'ul' && !row.some((t) => !isMark(t))))) op = 'type'
      const next = want.map((x) => x.map((t) => [...t])), any = (c) => [c, null]
      let to = null
      if (op === 'type') { await press(p, 'q'); next[b].splice(at, 0, any('q')); to = [b, at + 1] }
      if (op === 'enter') { await press(p, 'Enter'); next.splice(b, 1, next[b].slice(0, at), next[b].slice(at)); to = [b + 1, 0] }
      if (op === 'paste') { await press(p, 'Mod+v'); next[b].splice(at, 0, any('P'), any('Q')); to = [b, at + 2] }
      if (op === 'backspace') {
        await press(p, 'Backspace')
        if (at) { next[b].splice(at - 1, 1); to = [b, at - 1] } else if (b && !cell && kinds[b - 1] !== 'cell') { next.splice(b - 1, 2, [...next[b - 1], ...next[b]]); to = [b - 1, want[b - 1].length] } else to = [b, at]
      }
      if (op === 'delete') {
        await press(p, 'Delete'); to = [b, at]
        if (at < row.length) next[b].splice(at, 1); else if (b + 1 < want.length && !cell && kinds[b + 1] !== 'cell') next.splice(b, 2, [...next[b], ...next[b + 1]])
      }
      if (op === 'bold' || op === 'over') {
        const end = pick(row.length + 1), [f, t] = at < end ? [at, end] : [end, at]
        await p.evaluate(([b, i, j]) => window.__mk.select(b, i, j), [b, f, t])
        if (f === t) { op = 'nothing'; to = [b, f] }
        else if (op === 'over') { await press(p, 'q'); next[b].splice(f, t - f, any('q')); to = [b, f + 1] }
        else {
          await press(p, 'Mod+b')
          const sel = next[b].slice(f, t).filter((x) => !isMark(x)), all = sel.every((x) => x[1])
          if (kinds[b] !== 'caption') for (const x of sel) x[1] = !all
          to = [[b, f], [b, t]]
        }
        at = `${f}-${t}`
      }
      log.push(`${op}@${b}:${at}`)
      // how a caption looks does not say what is bold in it
      if (kinds[b] === 'caption' || (op === 'backspace' && kinds[b - 1] === 'caption')) for (const x of [next[b - 1], next[b], next[b + 1]]) for (const t of x ?? []) t[1] = null
      if (r() < 0.25) { log.push('wait'); await layout(p) }
      const s = await look(p), text = (d) => JSON.stringify(d.map((x) => sorted(x)))
      const mixed = (d) => d.some((x) => x.some((t, k) => k && isMark(t) && isMark(x[k - 1])))
      if (text(s.screen) !== text(s.model)) bad = `the screen and the document differ\n    screen ${s.screen.map(line).join(' | ')}\n    doc    ${s.model.map(line).join(' | ')}`
      else if (tracked) {
        // a marker taken by itself is the exception: there are no words to strike out
        const span = op === 'backspace' ? row.slice(Math.max(0, at - 1), at) : op === 'delete' ? row.slice(at, at + 1) : op === 'over' ? row.slice(...at.split('-')) : []
        if (span.every(isMark)) for (const x of span) units = units.toSpliced(units.indexOf(x[0]), 1)
        // deletions stay, struck out: nothing drawn in place of text may go
        const now = s.model.flat().filter(isUnit).map((t) => t[0]).sort()
        if (JSON.stringify(now) !== JSON.stringify(units)) bad = `tracked, and a marker went: ${now.join('')}`
        else if (letters(s.model) !== words) bad = `tracked, and words went: ${letters(s.model)}, were ${words}`
      } else {
        const got = s.screen.map(sorted), exp = next.map(sorted)
        const same = got.length === exp.length && got.every((x, k) => x.length === exp[k].length && x.every((t, m) => t[0] === exp[k][m][0] && (exp[k][m][1] === null || exp[k][m][1] === t[1])))
        if (!same) bad = `not what ${log.at(-1)} should do\n    got  ${JSON.stringify(got.map((x) => line(x) + ' *' + bold(x)))}\n    want ${JSON.stringify(exp.map((x) => line(x) + ' *' + bold(x)))}`
        else if (JSON.stringify(s.caret) !== JSON.stringify(to) && !mixed(s.screen)) bad = `the caret is at ${JSON.stringify(s.caret)}, not ${JSON.stringify(to)}`
      }
      want = s.screen; caret = s.caret
      if (!bad && (i === STEPS - 1 || i % 15 === 14)) {
        if (JSON.stringify((await save(p)).body) !== JSON.stringify(await body(p))) bad = 'the saved file differs from the document'
      }
    }
    ok(!bad, `random ${seed}${tracked ? ' (tracked)' : ''}: ${STEPS} steps, screen, document and file agree${bad ? `: ${bad}\n    after ${log.join(' ')}` : ''}`)
    for (let i = 0; i < STEPS * 2 && await p.evaluate(() => window.bento.store.canUndo); i++) await press(p, 'Mod+z')
    eq(await body(p), start, `random ${seed}: undone, step by step, to where it began`)
    await p.done()
  })
} finally {
  await browser.close()
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
