// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// "Review changes…" while the document goes on being edited.
//
//   npm run build:single --prefix type && node scripts/test-type-review-browser.mjs
//
// Accept and Reject put back the text of the moment the review was opened, so
// everything typed since was deleted, with a toast saying "All changes
// resolved". What a decision may touch is checked in test-type-redline-live.ts;
// this is the panel in the packaged document: its buttons, its words, undo, and
// an edit that comes in from another tab.
import { body, eq, finish, ok, open, part, press, save, tab, MOD } from './lib/type-markers.mjs'

const P = (id, text) => ({ id, kind: 'para', text })
const texts = async (p) => (await body(p)).map((b) => b.text)
const type = async (p, block, at, s) => { await p.evaluate(([b, i]) => window.__mk.select(b, i), [block, at]); await p.keyboard.type(s); await p.waitForTimeout(50) }
const press1 = (p, id) => p.evaluate((id) => document.getElementById(id).click(), id)
const cards = (p) => p.evaluate(() => [...document.querySelectorAll('#redlinePanel .t-card')].map((c) => [c.querySelector('.what').textContent, c.classList.contains('done')]))
const button = async (p, text, n = 0) => {
  await p.evaluate(([text, n]) => { const b = [...document.querySelectorAll('#redlinePanel button')].filter((b) => b.textContent === text)[n]; if (b.disabled) throw new Error(`${text} is disabled`); b.click() }, [text, n])
  await p.waitForTimeout(50)
}
const said = (p) => p.evaluate(() => [...document.querySelectorAll('body > div')].filter((e) => e.style.opacity === '1').map((e) => e.textContent).join(' | '))
/** A document with a snapshot, one edit in each of the first two paragraphs, and the review open. */
const reviewed = async () => {
  const p = await open({ body: [P('a', 'The rent is due monthly.'), P('b', 'The tenant pays for water.'), P('c', 'Signed below.')] })
  await press1(p, 'snap')
  await type(p, 0, 23, ' in advance'); await type(p, 1, 25, ' and heat')
  await press1(p, 'review')
  return p
}
const A = 'The rent is due monthly in advance.', B = 'The tenant pays for water and heat.'

try {
  for (const yes of [true, false]) await part(yes ? 'accept' : 'reject', async () => {
    const word = yes ? 'Accept' : 'Reject', p = await reviewed()
    eq((await cards(p)).map((c) => c[1]), [false, false], `${word}: two changes to decide`)
    await type(p, 2, 13, ' Thank you.'); await type(p, 0, 0, 'First: ')
    await button(p, word)
    eq(await texts(p), [yes ? `First: ${A}` : 'First: The rent is due monthly.', B, 'Signed below. Thank you.'], `${word}: words typed since stay, in the same paragraph and in another`)
    eq((await cards(p)).map((c) => c[1]), [true, false], `${word}: that change is decided, the other is not`)
    ok(/1 of 2/.test(await said(p)), `${word}: "${await said(p)}"`)
    await type(p, 1, 0, 'Also: ')
    await button(p, `${word} all`)
    eq(await texts(p), [yes ? `First: ${A}` : 'First: The rent is due monthly.', yes ? `Also: ${B}` : 'Also: The tenant pays for water.', 'Signed below. Thank you.'], `${word} all: and so do they here`)
    ok(/All changes resolved/.test(await said(p)), `${word} all: "${await said(p)}"`)
    eq((await save(p)).body.map((b) => b.text), await texts(p), `${word} all: in the saved file`)
    await p.done()
  })

  await part('undo', async () => {
    const p = await reviewed()
    await type(p, 2, 13, ' Later.')
    await button(p, 'Reject')
    await press(p, `${MOD}+z`)
    eq([await texts(p), (await cards(p)).map((c) => c[1])], [[A, B, 'Signed below. Later.'], [false, false]], 'undo takes back the Reject alone, and the change can be decided again')
    await press(p, `${MOD}+Shift+z`)
    eq([await texts(p), (await cards(p)).map((c) => c[1])], [['The rent is due monthly.', B, 'Signed below. Later.'], [true, false]], 'redo rejects it again')
    await press(p, `${MOD}+z`); await button(p, 'Accept')
    eq([await texts(p), (await cards(p)).map((c) => c[1])], [[A, B, 'Signed below. Later.'], [true, false]], 'and after an undo it can be accepted instead')
    await p.done()
  })

  await part('refused', async () => {
    const p = await reviewed()
    await type(p, 0, 26, 'full ')   // inside the words under review
    const before = await texts(p)
    await button(p, 'Reject')
    eq([await texts(p), (await cards(p)).map((c) => c[1])], [before, [false, false]], 'a change that was edited since is left as it is, undecided')
    ok(/edited after you opened the review/.test(await said(p)), `and the person is told: "${await said(p)}"`)
    await button(p, 'Reject all')
    eq(await texts(p), [before[0], 'The tenant pays for water.', 'Signed below.'], 'Reject all still rejects the others')
    ok(/edited after you opened the review/.test(await said(p)), 'and says that one was left')
    await p.done()
  })

  await part('undone, then edited', async () => {
    const p = await reviewed()
    await button(p, 'Reject'); await press(p, `${MOD}+z`)
    await type(p, 0, 26, 'full ')
    eq((await cards(p)).map((c) => c[1]), [false, false], 'a Reject that was undone is to be decided again, also when its words are edited then')
    await p.done()
  })

  await part('table', async () => {
    const cell = (id, head) => ({ id, kind: 'cell', text: id, cell: { table: 't', cols: 2, ...(head ? { head: true } : {}) } })
    const rows = (p) => p.evaluate(() => [...document.querySelectorAll('#paper tr')].map((r) => [...r.cells].map((c) => c.textContent)))
    const was = [['a1', 'b1'], ['a2', 'b2'], ['a3', 'b3']], cells = [cell('a1', true), cell('b1', true), cell('a2'), cell('b2'), cell('a3'), cell('b3')]
    const p = await open({ body: [P('a', 'Fees'), ...cells, P('z', 'end')] })
    const before = await body(p)
    const add = async (what) => { await p.evaluate(() => window.__mk.select(1, 1)); await p.waitForFunction((t) => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === t && b.offsetParent); b?.click(); return !!b }, what); await p.waitForTimeout(50) }
    await press1(p, 'snap')
    await add('Add column'); await add('Add row')
    await press1(p, 'review')
    eq((await rows(p)).map((r) => r.length), [3, 3, 3, 3], 'a column and a row added')
    const added = await body(p)
    await button(p, 'Reject')
    ok(new Set((await rows(p)).map((r) => r.length)).size === 1, 'rejecting one cell leaves full rows')
    await press(p, `${MOD}+z`)
    eq(await body(p), added, 'and is undone in one step')
    await button(p, 'Reject all')
    eq([await rows(p), await body(p)], [was, before], "Reject all gives the snapshot's table")
    ok(/All changes resolved/.test(await said(p)), `and says so: "${await said(p)}"`)
    eq((await save(p)).body.filter((b) => b.cell).map((b) => [b.text, b.cell.cols]), cells.map((b) => [b.text, 2]), 'in the saved file')
    await p.done()
  })

  await part('one cell', async () => {
    const cell = (id, head) => ({ id, kind: 'cell', text: id, cell: { table: 't', cols: 2, ...(head ? { head: true } : {}) } })
    const rows = (p) => p.evaluate(() => [...document.querySelectorAll('#paper tr')].map((r) => [...r.cells].map((c) => c.textContent)))
    for (const first of ['Accept', 'Reject']) {
      const p = await open({ body: [P('a', 'Shopping'), cell('Item', true), cell('Price', true), cell('Tea'), cell('2'), P('z', 'end')] })
      await press1(p, 'snap')
      await p.evaluate(() => window.__mk.select(3, 1))
      await p.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add row' && b.offsetParent); b?.click(); return !!b })
      await type(p, 5, 0, 'Milk'); await type(p, 6, 0, '4')
      await press1(p, 'review')
      if (first === 'Accept') {
        await button(p, 'Accept', 0); await button(p, 'Reject', 1)
        eq(await rows(p), [['Item', 'Price'], ['Tea', '2'], ['Milk', '']], 'Accept “Milk”, Reject “4”: the row stays, with “Milk” in it')
        ok(/All changes resolved/.test(await said(p)), `"${await said(p)}"`)
        await press(p, `${MOD}+z`)
        eq([(await rows(p))[2], (await cards(p)).map((c) => c[1])], [['Milk', '4'], [true, false]], 'undone, “4” is there to be decided again')
      } else {
        await button(p, 'Reject', 1)
        eq(await rows(p), [['Item', 'Price'], ['Tea', '2']], 'Reject “4” first: the row goes')
        await press(p, `${MOD}+z`)
        eq([(await rows(p))[2], (await cards(p)).map((c) => c[1])], [['Milk', '4'], [false, false]], 'undone, both are there to be decided: “Milk” was never accepted')
      }
      await p.done()
    }
  })

  await part('header row', async () => {
    const cell = (id, head) => ({ id, kind: 'cell', text: id, cell: { table: 't', cols: 2, ...(head ? { head: true } : {}) } })
    const a = await open({ body: [P('a', 'Fees'), cell('a1', true), cell('b1', true), cell('a2'), cell('b2'), P('y', 'Notes'), P('z', 'end')] })
    const heads = (p) => p.evaluate(() => document.querySelectorAll('#paper th').length)
    await press1(a, 'snap')
    await a.evaluate(() => window.__mk.select(1, 1))
    await a.waitForFunction(() => { const l = [...document.querySelectorAll('.t-row')].find((r) => /Header row/.test(r.textContent)); l?.querySelector('input').click(); return !!l })
    await type(a, 0, 4, ' due'); await type(a, 5, 5, ' below')
    await press1(a, 'review')
    const b = await tab(a), settle = async (from, to) => {
      await from.evaluate(() => window.bento.sync.flush())
      for (const by = Date.now() + 5000; Date.now() < by; await to.waitForTimeout(20)) if (JSON.stringify(await texts(from)) === JSON.stringify(await texts(to))) return
    }
    await a.bringToFront()
    await button(a, 'Reject', 0); await settle(a, b)
    await type(b, 6, 0, 'The '); await settle(b, a)
    await press(a, `${MOD}+z`); await settle(a, b)
    const want = ['Fees due', 'a1', 'b1', 'a2', 'b2', 'Notes below', 'The end']
    eq([await texts(a), await texts(b)], [want, want], "with the header row turned off, undoing a Reject still leaves another person's words")
    await button(a, 'Accept', 0); await button(a, 'Reject', 1)
    eq([await texts(a), await heads(a)], [['Fees due', 'a1', 'b1', 'a2', 'b2', 'Notes', 'The end'], 0], 'and one Accept and one Reject elsewhere leave the header row off')
    await a.done()
  })

  await part('together', async () => {
    const a = await reviewed(), b = await tab(a)
    const settle = async (from, to) => {
      await from.evaluate(() => window.bento.sync.flush())
      for (const by = Date.now() + 5000; Date.now() < by; await to.waitForTimeout(20)) if (JSON.stringify(await texts(from)) === JSON.stringify(await texts(to))) return
    }
    await a.bringToFront()
    await type(b, 0, 0, 'Theirs: '); await type(b, 2, 0, 'Both. '); await settle(b, a)
    await button(a, 'Reject')
    await settle(a, b)
    const want = ['Theirs: The rent is due monthly.', B, 'Both. Signed below.']
    eq([await texts(a), await texts(b)], [want, want], "another person's words, come in during the review, stay in both copies")
    await type(b, 1, 0, 'Too: '); await settle(b, a)
    await press(a, `${MOD}+z`); await settle(a, b)
    const back = [`Theirs: ${A}`, `Too: ${B}`, 'Both. Signed below.']
    eq([await texts(a), await texts(b)], [back, back], 'and so they do when the Reject is undone')
    await a.done()
  })
} finally { await finish() }
