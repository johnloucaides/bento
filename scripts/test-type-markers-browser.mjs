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
import { SyncState } from '../type/src/sync/crdt.ts'
import { CAP, FRAC, KINDS, MOD, around, body, clip, eq, finish, holds, layout, line, ok, open, part, press } from './lib/type-markers.mjs'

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
} finally {
  await finish()
}
