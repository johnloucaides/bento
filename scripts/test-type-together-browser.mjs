// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Two people in one document: whose words go where, with formulas, footnotes,
// citations, references and fields in the paragraphs they share.
//
//   npm run build:single --prefix type && node scripts/test-type-together-browser.mjs
//
// WHY. An edit from elsewhere redraws the page, and the caret went back to the
// same NUMBER of characters. With words added in front of it that is another
// place: the rest of a word was typed into the middle of an earlier one, or,
// after the other person's Enter, into their paragraph.
//
// Two real tabs of one file, over the app's own live session.
//
//   SEEDS (4)  STEPS (24)  SEED (1)   the random run
import { CAP, FRAC, KINDS, around, body, clip, eq, finish, line, look, ok, open, part, press, save, sorted, tab } from './lib/type-markers.mjs'

/** A document's paragraphs, as text to compare: the order of a paragraph's fields says nothing. */
const flat = async (p) => JSON.stringify(await body(p), (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v))
const same = async (a, b) => {
  for (const by = Date.now() + 5000; Date.now() < by; await a.waitForTimeout(20)) if (await flat(a) === await flat(b)) return
}
/** Everything typed in one tab has reached the other. */
const settle = async (from, to) => { await from.evaluate(() => window.bento.sync.flush()); await to.waitForTimeout(60); await same(to, from) }
const at = (p, ...s) => p.evaluate((s) => window.__mk.select(...s), s)
const both = async (a, b, want, name, caret) => {
  await settle(a, b); await settle(b, a)
  const x = await look(a), y = await look(b)
  want ??= x.model.map(line)
  eq([x.screen, x.model, y.screen, y.model].map((d) => d.map(line)), [want, want, want, want], `${name}: on both screens and in both documents`)
  if (caret) eq(x.caret, caret, `${name}: the caret`)
  eq((await save(a)).body, await body(a), `${name}: in the saved file`)
}

try {
  for (const track of [false, true]) await part('words', async () => {
    const t = track ? 'tracked, ' : ''
    const go = async (name, texts, act, want, caret) => {
      const a = await open({ track, body: texts.map((x, i) => ({ id: 'bcd'[i], kind: 'para', text: x })) }), b = await tab(a)
      await a.bringToFront()
      await act(a, b)
      await both(a, b, want, t + name, caret)
      await a.done()
    }
    await go('words typed in front of the caret', ['The quick brown fox'], async (a, b) => {
      await at(a, 0, 19); await a.keyboard.type(' ju'); await settle(a, b)
      await at(b, 0, 0); await b.keyboard.type('Well, '); await settle(b, a)
      await a.keyboard.type('mps')
    }, ['Well, The quick brown fox jumps'], [0, 31])
    await go('a paragraph made in front of the caret', ['The quick brown fox'], async (a, b) => {
      await at(a, 0, 19); await a.keyboard.type(' ju'); await settle(a, b)
      await at(b, 0, 0); await b.keyboard.type('New'); await press(b, 'Enter'); await settle(b, a)
      await a.keyboard.type('mps')
    }, ['New', 'The quick brown fox jumps'], [1, 25])
    await go('Enter in the middle, a selection behind it', ['The quick brown fox'], async (a, b) => {
      await at(a, 0, 10, 15); await at(b, 0, 4); await press(b, 'Enter'); await settle(b, a)
      eq((await look(a)).caret, [[1, 6], [1, 11]], `${t}the selection is on its word`)
      await a.keyboard.type('red')
    }, track ? ['The ', 'quick redbrown fox'] : ['The ', 'quick red fox'], [1, 9])
    await go('typing right in front of a selection', ['one two three'], async (a, b) => {
      await at(a, 0, 4, 7); await at(b, 0, 4); await b.keyboard.type('and '); await settle(b, a)
      eq((await look(a)).caret, [[0, 8], [0, 11]], `${t}the selection does not take in their words`)
    }, ['one and two three'])
    if (!track) {
      await go('the paragraph joined onto the one before', ['up', 'one two'], async (a, b) => {
        await at(a, 1, 3); await at(b, 1, 0); await press(b, 'Backspace'); await settle(b, a)
        await a.keyboard.type('X')
      }, ['uponeX two'], [0, 6])
      await go('the paragraph deleted', ['up', 'one two', 'below'], async (a, b) => {
        await at(a, 1, 3); await b.evaluate(() => { const r = document.createRange(), e = document.querySelectorAll('#paper [data-id]'); r.setStart(e[0].firstChild, 2); r.setEnd(e[1].firstChild, 7); getSelection().removeAllRanges(); getSelection().addRange(r) })
        await press(b, 'Backspace'); await settle(b, a)
        await a.keyboard.type('X')
      }, ['upX', 'below'], [0, 3])
    }
    await go('both typing at one place', ['one two'], async (a, b) => {
      await at(a, 0, 3); await at(b, 0, 3)
      for (const k of 'abcdef') { await Promise.all([a.keyboard.type(k), b.keyboard.type(k.toUpperCase())]); if (k === 'c') await a.waitForTimeout(150) }
      await settle(a, b); await settle(b, a)
      // whose go first is decided by the tabs' random names
      ok(/^one(abcdefABCDEF|ABCDEFabcdef) two$/.test((await body(a))[0].text), `${t}each one's letters are together: ${(await body(a))[0].text}`)
    }, null)
  })

  // the caret keeps its side of a marker while the paragraph moves under it
  for (const k in KINDS) await part(k, async () => {
    const { tok } = KINDS[k], a = await open(around(k, 'see ', ' so')), b = await tab(a)
    await a.bringToFront()
    await at(a, 2, 5); await at(b, 2, 0); await b.keyboard.type('Do '); await settle(b, a)
    await a.keyboard.type('X')
    await both(a, b, ['Fees', 'above', `Do see ${tok}X so`, 'below'], `${k}: behind it, their words in front`, [2, 9])
    await at(a, 2, 7); await at(b, 2, 3); await press(b, 'Enter'); await settle(b, a)
    await a.keyboard.type('Y')
    await both(a, b, ['Fees', 'above', 'Do ', `see Y${tok}X so`, 'below'], `${k}: in front of it, their Enter before that`, [3, 5])
    await at(a, 3, 6); await press(b, 'Backspace'); await settle(b, a)
    await a.keyboard.type('Z')
    await both(a, b, ['Fees', 'above', `Do see Y${tok}ZX so`, 'below'], `${k}: behind it, their Backspace joining the two`, [2, 10])
    await a.done()
  })

  // an input method, and an edit from the other tab in the middle of the word
  for (const track of [true, false]) await part('composing', async () => {
    const a = await open({ track, body: [{ id: 'u', kind: 'para', text: 'up here' }, { id: 'b', kind: 'para', ...KINDS.formula.put('one ', ' two') }, { id: 'c', kind: 'para', text: 'below it' }] }), b = await tab(a), t = track ? 'tracked, ' : ''
    await a.bringToFront()
    const c = await a.context().newCDPSession(a), tok = KINDS.formula.tok
    await at(a, 1, 3); await c.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
    await at(b, 0, 2); await b.keyboard.type('Q'); await settle(b, a)
    await a.keyboard.type('abc'); await at(a, 2, 5); await a.keyboard.type('yes')
    await both(a, b, ['upQ here', `oneにほabc ${tok} two`, 'belowyes it'], `${t}half a word composed, their edit elsewhere, typing on, here and in another paragraph`, [2, 8])
    await at(a, 1, 0); await c.send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 })
    await at(b, 1, 10); await press(b, 'Enter'); await settle(b, a)
    await a.keyboard.type('d')
    await both(a, b, ['upQ here', `かdoneにほabc ${tok}`, ' two', 'belowyes it'], `${t}half a word composed, their Enter in the same paragraph`, [1, 2])
    await a.done()
  })

  // ─────────────────────────────── random: one edits, the other's caret stays on its character
  const SEEDS = +(process.env.SEEDS || 4), STEPS = +(process.env.STEPS || 24), FIRST = +(process.env.SEED || 1)
  const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) await part(`random ${seed}`, async () => {
    const r = rng(seed), pick = (k) => Math.min(k - 1, Math.floor(r() * k)), track = seed % 2 === 0
    const a = await open({ track, body: [CAP,
      { id: 'p1', kind: 'para', text: `abc${FRAC}defgh`, marks: [{ t: 'math', from: 3, to: 14 }], notes: [{ id: '1', at: 2 }], cites: [{ at: 17, keys: ['k1'] }] },
      { id: 'p2', kind: 'para', text: 'ijklmn', fields: [{ at: 1, name: 'f1' }], refs: [{ at: 5, to: 'cap', style: 'label' }], notes: [{ id: '2', at: 3 }] },
      { id: 'p3', kind: 'para', text: 'uvwz_1', marks: [{ t: 'math', from: 3, to: 6 }] }] }), b = await tab(a)
    await clip(a, 'PQ')
    const pair = [a, b], log = []
    let bad = null, typed = 0
    for (let i = 0; i < STEPS && !bad; i++) {
      const [me, you] = r() < 0.5 ? pair : pair.toReversed()
      const mine = (await look(me)).screen, k = 1 + pick(mine.length - 1), row = mine[k]
      // mine rests between two characters; what is beside it is what it must still be beside
      const rest = pick(row.length + 1), left = row[rest - 1]?.[0], right = row[rest]?.[0]
      await me.bringToFront(); await at(me, k, rest)
      const j = 1 + pick(mine.length - 1), n = pick(mine[j].length + 1), op = ['type', 'type', 'enter', 'paste', 'bold', 'delete', 'join'][pick(7)]
      await you.bringToFront(); await at(you, j, op === 'bold' ? 0 : n, n)
      let took = null
      if (op === 'type') await you.keyboard.type(String.fromCharCode(0x410 + typed++ % 32))
      if (op === 'enter') await press(you, 'Enter')
      if (op === 'paste') await press(you, 'Mod+v')
      if (op === 'bold') await press(you, 'Mod+b')
      if (op === 'delete') { took = j === k ? n : null; if (n < mine[j].length) await press(you, 'Delete') }
      if (op === 'join' && j > 1) { await at(you, j, 0); await press(you, 'Backspace') }
      log.push(`${op}@${j}:${n} rest ${k}:${rest}`)
      await settle(you, me)
      const s = await look(me), c = s.caret
      const text = (d) => JSON.stringify(d.map((x) => sorted(x)))
      if (text(s.screen) !== text(s.model)) { bad = `screen and document differ\n    ${s.screen.map(line).join(' | ')}\n    ${s.model.map(line).join(' | ')}`; break }
      const l = s.screen[c?.[0]]?.[c?.[1] - 1]?.[0], q = s.screen[c?.[0]]?.[c?.[1]]?.[0]
      const wasLeft = left !== undefined && !(took === rest - 1), wasRight = right !== undefined && took !== rest
      if (left !== undefined ? wasLeft && l !== left : wasRight && q !== right) bad = `the caret was between ${left} and ${right}, and is between ${l} and ${q}`
      // and what is typed there is typed there, for both
      await me.bringToFront()
      const letter = String.fromCharCode(0x430 + typed++ % 32)
      await me.keyboard.type(letter); await settle(me, you)
      const now = await look(me), k2 = now.screen.findIndex((x) => x.some((t) => t[0] === letter))
      if (!bad && now.screen[c[0]]?.[c[1]]?.[0] !== letter) bad = `${letter} was typed at ${c}, and is at ${k2}`
      if (!bad && await flat(you) !== await flat(me)) bad = 'the two copies differ'
      if (!bad && i % 12 === 11 && JSON.stringify((await save(me)).body) !== JSON.stringify(await body(me))) bad = 'the saved file differs from the document'
    }
    ok(!bad, `random ${seed}${track ? ' (tracked)' : ''}: ${STEPS} steps, each caret stays on its character and both copies agree${bad ? `: ${bad}\n    after ${log.join(', ')}` : ''}`)
    await a.done()
  })
} finally {
  await finish()
}
