// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The caret, the clipboard and input methods beside what is drawn in place of
// text: formulas, footnotes, citations, cross-references and fields.
//
//   npm run build:single --prefix type && node scripts/test-type-caret-browser.mjs
//
// WHY. None of these is text the browser can put a caret in, and it looks for
// the next place that is. Ctrl+Delete on the last word before a footnote ran on
// into the next paragraph, which was then there twice. End went to the next
// line, or into the formula, where no key did anything. A formula cut by itself
// came back as letters. An input method over one was undone under its own
// hands, and tracked it left every step it went through in the file.
//
// What is compared, and how, is in lib/type-markers.mjs.
//
//   SEEDS (8)  STEPS (45)  SEED (1)   the random run
import { CAP, FRAC, KINDS, around, body, bold, clip, eq, finish, holds, layout, line, look, ok, open, part, press, save, sorted } from './lib/type-markers.mjs'

/** The document made this one, in the same page: a page of its own for each row takes minutes. */
const reset = (p, doc) => p.evaluate((d) => {
  const { store, editor } = window.bento
  store.breakRun()
  store.commit((x) => { x.body = d.body; x.track = d.track; x.comments = d.comments })
  store.breakRun(); editor.render()
}, { track: false, comments: {}, ...doc })
/** An input method: each step of what it shows, then what is chosen. */
const compose = async (p, ...steps) => {
  const c = await p.context().newCDPSession(p)
  for (const t of steps) await c.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length })
  await c.send('Input.insertText', { text: steps.at(-1) }); await c.detach()
}
const WORDS = ['n', 'に', 'にh', 'にほ', '日本']
const struck = (b, t = 'del') => (b.marks ?? []).filter((m) => m.t === t).map((m) => b.text.slice(m.from, m.to)).join('|')

try {
  for (const k in KINDS) await part(k, async () => {
    const { tok, put } = KINDS[k], rows = (...mid) => ['Fees', 'above', ...mid, 'below'], src = k === 'formula' ? FRAC : ''
    const p = await open(around(k, '', ''))
    const run = async (name, doc, at, act, want, o = {}) => {
      await reset(p, doc)
      await p.evaluate(([i, j]) => window.__mk.select(2, i, j), [at, o.to ?? at])
      if (typeof act === 'function') await act(); else await press(p, ...act)
      await holds(p, want, `${k}: ${name}`, { saved: false, ...o })
    }
    const end = around(k, 'See the report', ''), start = around(k, '', 'here it is')

    // a word at the edge, the marker between it and the next paragraph
    await run('Ctrl+Delete on the last word before it', end, 8, ['Control+Delete'], rows('See the '), { caret: [2, 8], saved: true })
    await run('and undone', end, 8, ['Control+Delete', 'Mod+z'], rows(`See the report${tok}`))
    await run('Ctrl+Delete right before it, at the end', end, 14, ['Control+Delete', 'Y'], rows('See the reportY'), { caret: [2, 15] })
    await run('Ctrl+Delete behind it, at the end', end, 15, ['Control+Delete'], ['Fees', 'above', `See the report${tok}below`], { caret: [2, 15] })
    await run('Ctrl+Backspace right behind it, at the start', start, 1, ['Control+Backspace', 'Y'], rows('Yhere it is'), { caret: [2, 1] })
    await run('Ctrl+Backspace in front of it, at the start', start, 0, ['Control+Backspace'], ['Fees', `above${tok}here it is`, 'below'], { caret: [1, 5] })
    await run('tracked, Ctrl+Delete on the last word before it', { ...end, track: true }, 8, ['Control+Delete'], rows(`See the report${tok}`), { saved: true })
    eq(struck((await body(p))[2]).replaceAll('|', ''), 'report' + src, `${k}: tracked, the word is struck out and nothing else`)

    // to the end and the start of the line, and on from there
    for (const [name, a, z] of [['ends in it', 'It is ', ''], ['starts with it', '', ' is it'], ['is only it', '', '']]) {
      const doc = around(k, a, z), whole = a + tok + z, len = a.length + 1 + z.length, mid = Math.min(2, len)
      const go = (s, key) => run(`the paragraph ${name}, ${s}`, doc, mid, ...key)
      await go('End, type', [['End', 'Y'], rows(whole + 'Y'), { caret: [2, len + 1], saved: true }])
      await go('End, Enter', [['End', 'Enter'], rows(whole, ''), { caret: [3, 0] }])
      await go('End, Delete', [['End', 'Delete'], ['Fees', 'above', whole + 'below'], { caret: [2, len] }])
      await clip(p, 'PQ')
      await go('End, paste', [['End', 'Mod+v'], rows(whole + 'PQ'), { caret: [2, len + 2] }])
      await go('Home, type', [['Home', 'Y'], rows('Y' + whole), { caret: [2, 1] }])
      await go('Home, Enter', [['Home', 'Enter'], rows('', whole), { caret: [3, 0] }])
      await go('Home, Shift+End, type', [['Home', 'Shift+End', 'Y'], rows('Y'), { caret: [2, 1] }])
      await go('End, Shift+Home, type', [['End', 'Shift+Home', 'Y'], rows('Y'), { caret: [2, 1] }])
    }
    await run('the paragraph ends in it, End, Backspace', around(k, 'It is ', ''), 2, ['End', 'Backspace'], rows('It is '), { caret: [2, 6] })

    // a click on it: beside it, never in it. (A footnote, a citation and a reference open something.)
    if (k === 'formula' || k === 'field') {
      const click = async (part) => {
        const box = await p.locator(`#paper [data-id=b] .t-${k === 'formula' ? 'math' : k}`).boundingBox()
        await p.mouse.click(box.x + box.width * part, box.y + box.height / 2)
        await p.keyboard.press('Y')
      }
      await run('a click on its right half, type', around(k, 'It is ', ' so'), 0, () => click(0.8), rows(`It is ${tok}Y so`), { caret: [2, 8] })
      await run('a click on its left half, type', around(k, 'It is ', ' so'), 0, () => click(0.2), rows(`It is Y${tok} so`), { caret: [2, 7] })
    }

    // by itself on the clipboard
    for (const [name, from, sel] of [['Shift+ArrowRight', 4, 'Shift+ArrowRight'], ['Shift+ArrowLeft', 5, 'Shift+ArrowLeft']]) {
      const paste = async (key) => { await press(p, sel, key); await p.evaluate(() => window.__mk.select(3, 2)); await press(p, 'Mod+v') }
      const doc = around(k, 'Let ', ' be')
      await run(`cut alone (${name}) and pasted`, doc, from, () => paste('Mod+x'), ['Fees', 'above', 'Let  be', `be${tok}low`], { caret: [3, 3], saved: true })
      await run(`copied alone (${name}) and pasted`, doc, from, () => paste('Mod+c'), ['Fees', 'above', `Let ${tok} be`, `be${tok}low`], { caret: [3, 3] })
    }
    if (k === 'formula') {
      await run('copied with words', around(k, 'Let ', ' be'), 2, ['Mod+c'], rows(`Let ${tok} be`), { to: 7 })
      eq(await p.evaluate(() => navigator.clipboard.readText()), `t ${FRAC} b`, 'formula: as plain text it is its source')
    }

    // an input method
    for (const track of [false, true]) {
      const doc = { ...around(k, 'one ', ' two'), track }, t = track ? ', tracked' : ''
      await run(`composed in front of it${t}`, doc, 4, async () => { await compose(p, ...WORDS); await layout(p); await press(p, 'Y') }, rows(`one 日本Y${tok} two`), { caret: [2, 7], saved: true })
      if (track) eq([struck((await body(p))[2]), struck((await body(p))[2], 'ins')], ['', '日本Y'], `${k}: composed, tracked: what was chosen, and none of the steps`)
      await run(`composed behind it${t}`, doc, 5, async () => { await compose(p, ...WORDS); await layout(p); await press(p, 'Y') }, rows(`one ${tok}日本Y two`), { caret: [2, 8] })
      if (track) eq([struck((await body(p))[2]), struck((await body(p))[2], 'ins')], ['', '日本Y'], `${k}: composed behind it, tracked: the same`)
    }
    await run('composed over it', around(k, 'one ', ' two'), 4, () => compose(p, ...WORDS), rows('one 日本 two'), { to: 5, caret: [2, 6], saved: true })
    await press(p, 'Mod+z')
    await holds(p, rows(`one ${tok} two`), `${k}: composed over it, undone at once`, { saved: false })
    await run('composed over it and words', around(k, 'one ', ' two'), 2, () => compose(p, ...WORDS), rows('on日本wo'), { to: 7, caret: [2, 4] })

    // a comment behind it stays on its words
    for (const track of [false, true]) {
      const { text } = put('Let ', ' be the ratio'), at = text.indexOf('ratio')
      const comments = { t1: { id: 't1', block: 'b', from: at, to: at + 5, quote: 'ratio', messages: [{ id: 'm1', author: 'Ann', at: '2026-01-01T00:00:00Z', text: 'why' }] } }
      const doc = { ...around(k, 'Let ', ' be the ratio'), track, comments }
      for (const [name, from, to] of [['a word', 6, 8], ['it', 4, 5], ['it and a word', 4, 8]]) {
        await reset(p, doc)
        await p.evaluate(([i, j]) => window.__mk.select(2, i, j), [from, to]); await press(p, 'Backspace')
        eq(await p.evaluate(() => { const c = window.bento.doc.comments.t1; return window.bento.doc.body[2].text.slice(c.from, c.to) }), 'ratio', `${k}: ${name} deleted before a comment${track ? ', tracked' : ''}: the comment is on its word`)
      }
    }
    await p.done()
  })

  // ─────────────────────────────── without any marker, the same input method
  await part('composition', async () => {
    const p = await open({ body: [{ id: 'a', kind: 'para', text: 'one two' }, { id: 'm', kind: 'para', text: 'middle' }, { id: 'z', kind: 'para', text: 'after' }] })
    await p.evaluate(() => { const s = getSelection(), t = (i) => document.querySelectorAll('#paper [data-id]')[i].firstChild; document.getElementById('paper').focus(); s.setBaseAndExtent(t(0), 4, t(2), 2) })
    await compose(p, ...WORDS)
    await holds(p, ['one 日本ter'], 'composed over several paragraphs', { caret: [0, 6] })
    await press(p, 'Mod+z')
    await holds(p, ['one two', 'middle', 'after'], 'and undone at once')
    await reset(p, { track: true, body: [{ id: 'a', kind: 'para', text: 'one two' }] })
    await p.evaluate(() => window.__mk.select(0, 3)); await compose(p, ...WORDS); await layout(p)
    await holds(p, ['one日本 two'], 'tracked, composed between words')
    const b = (await body(p))[0]
    eq([struck(b), struck(b, 'ins')], ['', '日本'], 'tracked: what was chosen, and none of the steps')
    // a paste while half a word is still composed: behind it, not at the start of the paragraph
    await p.evaluate(() => navigator.clipboard.writeText('PASTED'))
    for (const track of [true, false]) {
      await reset(p, { track, body: [{ id: 'a', kind: 'para', text: 'one two' }] })
      await p.evaluate(() => window.__mk.select(0, 3))
      const c = await p.context().newCDPSession(p)
      await c.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 }); await c.detach()
      await press(p, 'Mod+v')
      await holds(p, ['oneにPASTED two'], `${track ? '' : 'not '}tracked, pasted while composing`)
    }
    await p.done()
  })

  await part('composition and a collaborator', async () => {
    const p = await open({ track: true, body: [{ id: 'a', kind: 'para', text: 'one two' }] })
    await p.evaluate(() => window.__mk.select(0, 7))
    const c = await p.context().newCDPSession(p)
    await c.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
    // what the session does with an edit from elsewhere: the document, then the page
    await p.evaluate(() => { const d = window.bento.doc; d.body[0] = { ...d.body[0], text: 'one new two' }; window.bento.editor.redraw() })
    await p.waitForTimeout(200)
    await holds(p, ['one new twoにほ'], 'tracked, their words arrive while one is composed: both are kept', { caret: [0, 13] })
    eq(struck((await body(p))[0]), '', 'and nothing is struck out')

    // Chrome dropped the composition with the page and never said it ended. A
    // tracked document then took no typing at all, in any paragraph.
    const three = { track: true, body: ['up here', 'one two', 'below it'].map((text, i) => ({ id: 'abc'[i], kind: 'para', text })) }
    const begin = async (doc, b, at, text = 'にほ') => {
      await reset(p, doc); await p.evaluate(([b, i]) => window.__mk.select(b, i), [b, at])
      await c.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    }
    const theirs = async () => { await p.evaluate(() => { const d = window.bento.doc; d.body[2] = { ...d.body[2], text: 'below it, says Bo' }; window.bento.editor.redraw() }); await p.waitForTimeout(200) }
    const rest = (...mid) => ['up here', ...mid, 'below it, says Bo']
    for (const track of [true, false]) {
      const doc = { ...three, track }, t = track ? 'tracked' : 'not tracked'
      await begin(doc, 1, 3); await theirs(); await p.keyboard.type('abc def')
      await holds(p, rest('oneにほabc def two'), `${t}, their edit elsewhere drops a composition, then typing on`, { caret: [1, 12] })
      await p.evaluate(() => window.__mk.select(0, 2)); await p.keyboard.type('yes')
      await holds(p, ['upyes here', ...rest('oneにほabc def two').slice(1)], `${t}, and in another paragraph`, { caret: [0, 5] })
      await begin(doc, 1, 7); await theirs(); await p.keyboard.type('x'); await press(p, 'Enter'); await p.keyboard.type('y')
      await holds(p, rest('one twoにほx', 'y'), `${t}, and Enter`, { caret: [2, 1] })
      await begin(doc, 1, 3); await theirs(); await c.send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 }); await c.send('Input.insertText', { text: 'か' }); await p.keyboard.type('z')
      await holds(p, rest('oneにほかz two'), `${t}, and the next composition`, { caret: [1, 7] })

      // the caret goes elsewhere before the composition ends, as a phone's keyboard may do it
      for (const [where, b, i, want] of [['another paragraph', 2, 3, ['up here', 'one日本 two', 'belQow it']], ['the same one', 1, 6, ['up here', 'one日本 Qtwo', 'below it']]]) {
        await begin(doc, 1, 3, '日本')
        const [x, y] = await p.evaluate(([b, i]) => { const w = document.createTreeWalker(document.querySelectorAll('#paper [data-id]')[b], 4), r = document.createRange(); let n = w.nextNode(), k = i; while (n.length <= k) { k -= n.length; n = w.nextNode() } r.setStart(n, k); r.setEnd(n, k + 1); const q = r.getBoundingClientRect(); return [q.left + 1, q.top + q.height / 2] }, [b, i])
        await p.mouse.click(x, y)
        await p.keyboard.type('Q')
        const s = await look(p)
        eq([s.screen.map(line), s.caret], [want, [b, i + 1]], `${t}, the caret moves to ${where} while composing: on screen`)
        await holds(p, want, `${t}, the caret moves to ${where} while composing`)
      }
      await begin(doc, 1, 3); eq((await save(p)).body.map((b) => b.text), ['up here', 'oneにほ two', 'below it'], `${t}, saved half way through a word: in the file`)
      await holds(p, ['up here', 'oneにほ two', 'below it'], `${t}, saved half way through a word`)
      await begin(doc, 1, 3); await p.locator('#undo').dispatchEvent('mousedown')
      await holds(p, ['up here', 'one two', 'below it'], `${t}, the Undo button half way through a word`)
    }
    await p.done()
  })

  // ─────────────────────────────── comments, and undoing the edit under them
  await part('comments and undo', async () => {
    const p = await open({ body: [{ id: 'b', kind: 'para', text: 'x' }] })
    const on = () => p.evaluate(() => { const c = window.bento.doc.comments.t1; return [window.bento.doc.body.find((b) => b.id === c.block).text.slice(c.from, c.to), !!c.orphan] })
    for (const track of [false, true]) for (const k of ['', 'footnote', 'formula']) {
      const text = 'See report here', b = k ? { text, ...KINDS[k].put('See report', ' here') } : { text }
      const doc = { track, body: [{ id: 'u', kind: 'para', text: 'up' }, { id: 'b', kind: 'para', ...b }], comments: { t1: { id: 't1', block: 'b', from: 4, to: 10, quote: 'report', messages: [{ id: 'm', author: 'Ann', at: '2026-01-01T00:00:00Z', text: 'why' }] } } }
      const rows = [['Backspace', 4, 10, () => press(p, 'Backspace')], ['Ctrl+Delete', 4, 4, () => press(p, 'Control+Delete')], ['cut', 4, k ? 11 : 10, () => press(p, 'Mod+x')],
        ['typed over', 4, 10, () => p.keyboard.type('new')], ['typed in front', 0, 0, () => p.keyboard.type('ab')], ['composed in front', 0, 0, () => compose(p, ...WORDS)], ['composed over', 4, k ? 11 : 10, () => compose(p, ...WORDS)]]
      for (const [name, from, to, act] of rows) {
        await reset(p, doc); await p.evaluate(([i, j]) => window.__mk.select(1, i, j), [from, to])
        await act(); const after = await on()
        await press(p, 'Mod+z'); eq(await on(), ['report', false], `${track ? 'tracked, ' : ''}${k || 'words'}: ${name}, undone: the comment is on its word again`)
        await press(p, 'Mod+Shift+z'); eq(await on(), after, `and redone: where it was`)
      }
    }
    await p.done()
  })

  // ─────────────────────────────── a formula of its own
  await part('cut a display formula', async () => {
    const M = { id: 'm', kind: 'math', text: 'x^2' }, up = { id: 'u', kind: 'para', text: 'up' }, on = { id: 'd', kind: 'para', text: 'below' }
    const p = await open({ body: [up, M, on] })
    const texts = async () => (await body(p)).map((b) => `${b.kind} ${b.text}`)
    for (const [name, list, caret, left] of [['between', [up, M, on], [1, 0], ['para up', 'para below']], ['last', [up, M], [0, 2], ['para up']], ['alone', [M], [0, 0], ['para ']]]) {
      await reset(p, { body: list })
      await p.locator('#paper [data-id=m]').click(); await press(p, 'Shift+End', 'Mod+x')
      eq([await texts(), (await look(p)).caret], [left, caret], `${name}: it is taken out, and the caret is beside where it was`)
      eq(await p.evaluate(() => navigator.clipboard.readText()), 'x^2', `${name}: its source is on the clipboard`)
      await press(p, 'Mod+z'); eq(await body(p), list, `${name}: one undo puts it back`)
    }
    await reset(p, { body: [up, M, on] })
    await p.locator('#paper [data-id=m]').click(); await press(p, 'Shift+End', 'Mod+x')
    await p.evaluate(() => window.__mk.select(1, 5)); await press(p, 'Mod+v')
    eq((await body(p)).filter((b) => b.kind === 'math').length, 1, 'cut and pasted: there is one of it')
    eq((await save(p)).body, await body(p), 'and in the file')
    await p.done()
  })

  // ─────────────────────────────── the source of a formula, in the panel
  await part('Math panel', async () => {
    const p = await open({ body: [{ id: 'a', kind: 'para', text: 'one x^2 two', marks: [{ t: 'math', from: 4, to: 7 }] }, { id: 'z', kind: 'para', text: 'after' }] })
    const box = p.locator('textarea.t-mathsrc')
    await p.evaluate(() => window.__mk.select(0, 5)); await p.waitForTimeout(300)
    if (await p.locator('.t-main.t-props-off').count()) { await p.locator('button[title^="Format"]').first().click(); await p.evaluate(() => window.__mk.select(0, 5)); await p.waitForTimeout(300) }
    await box.click(); await p.waitForTimeout(300)
    ok(await box.isVisible() && await box.evaluate((e) => e === document.activeElement), 'its source can be clicked into')
    await press(p, 'Mod+a'); await p.keyboard.type('y^3')
    const at = await p.locator('#paper [data-id=z]').boundingBox()
    await p.mouse.click(at.x + 1, at.y + at.height / 2); await p.waitForTimeout(300)
    await press(p, 'Q')
    await holds(p, ['one <math y^3> two', 'Qafter'], 'and changed, by a click back in the text, which is where typing goes on', { caret: [1, 1] })
    // saved, or closed, with the cursor still in the box
    await p.evaluate(() => window.__mk.select(0, 5)); await p.waitForTimeout(300)
    await box.click(); await press(p, 'Mod+a'); await p.keyboard.type('z^4')
    eq((await save(p)).body[0].text, 'one z^4 two', 'saved from inside the box: the file has what the box shows')
    ok(await box.evaluate((e) => e === document.activeElement), 'and the cursor is still in it')
    const steps = await p.evaluate(() => window.bento.store.undoDepth)
    await p.waitForTimeout(100); await box.evaluate((e) => e.blur()); await p.waitForTimeout(100)
    eq(await p.evaluate(() => window.bento.store.undoDepth), steps, 'left without another change: nothing more to undo')
    await box.click(); await press(p, 'End'); await p.keyboard.type('4')
    ok(await p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }), 'closing with a change only in the box warns')
    eq((await body(p))[0].text, 'one z^44 two', 'and the document has it')
    // a comment behind the formula, and its source gets longer
    await reset(p, { body: [{ id: 'a', kind: 'para', text: 'one x^2 two', marks: [{ t: 'math', from: 4, to: 7 }] }], comments: { t1: { id: 't1', block: 'a', from: 8, to: 11, quote: 'two', messages: [{ id: 'm', author: 'Ann', at: '2026-01-01T00:00:00Z', text: 'why' }] } } })
    await p.evaluate(() => window.__mk.select(0, 5)); await p.waitForTimeout(300)
    await box.click(); await press(p, 'Mod+a'); await p.keyboard.type('x^{10}'); await save(p)
    eq(await p.evaluate(() => { const c = window.bento.doc.comments.t1; return window.bento.doc.body[0].text.slice(c.from, c.to) }), 'two', 'a comment behind the formula stays on its word')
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
      let op = ['type', 'type', 'enter', 'paste', 'bold', 'backspace', 'delete', 'over', 'word back', 'word on', 'home', 'end', 'move'][pick(13)]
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
      if (op === 'home' || op === 'end') { await press(p, op === 'home' ? 'Home' : 'End'); to = [b, op === 'home' ? 0 : row.length] }
      if (op === 'word back' || op === 'word on') {
        // what a word is is the browser's to say: some of this paragraph, on that side of the caret
        const back = op === 'word back', edge = back ? !at : at === row.length, other = b + (back ? -1 : 1)
        await press(p, back ? 'Control+Backspace' : 'Control+Delete')
        const now = (await look(p)).screen
        to = [b, at]
        if (!edge) {
          const took = row.length - (now[b]?.length ?? 0)
          if (!tracked && took < 1) bad = `${op} took nothing`
          if (took > 0) { next[b].splice(back ? Math.max(0, at - took) : at, took); if (back) to = [b, at - took] }
        } else if (want[other] && !cell && kinds[other] !== 'cell') {
          const top = Math.min(b, other)
          next.splice(top, 2, [...next[top], ...next[top + 1]]); to = [top, want[top].length]
        }
      }
      if (op === 'move') {
        const end = pick(row.length + 1), [f, t] = at < end ? [at, end] : [end, at]
        to = [b, f]
        await p.evaluate(([b, i, j]) => window.__mk.select(b, i, j), [b, f, t])
        // tracked, the words would be there twice, and be counted twice
        if (f < t && !tracked) {
          await press(p, 'Mod+x')
          const cut = next[b].splice(f, t - f), into = pick(next[b].length + 1)
          await p.evaluate(([b, i]) => window.__mk.select(b, i), [b, into])
          await press(p, 'Mod+v'); await clip(p, 'PQ')
          next[b].splice(into, 0, ...cut.map((x) => [x[0], null])); to = [b, into + cut.length]
        }
        at = `${f}-${t}`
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
        if (op.startsWith('word')) {
          const left = s.model.flat().filter(isUnit).map((t) => t[0])
          const side = op === 'word back' ? row.slice(0, at).reverse() : row.slice(at)
          for (const x of side.slice(0, side.findIndex((t) => !isMark(t)) < 0 ? side.length : side.findIndex((t) => !isMark(t)))) if (!left.includes(x[0])) units = units.toSpliced(units.indexOf(x[0]), 1)
        }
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
  await finish()
}
