// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Two people in one space: nothing typed is lost, and undo gets past a picture.
//
//   npm run build:single --prefix spaces && node scripts/test-spaces-together-browser.mjs
//
// WHY. Every change from somebody else drew the page again, and the caret went
// with the element it was in: the rest of the word was typed nowhere. And the
// session wrote where it had uploaded a picture as a step to undo, so undo took
// that back, the session wrote it again, and no press got any further.
//
// Two browser profiles of one file, on the real relay code (lib/relay-route.mjs).
// The other person's change is sent after EACH key here, so a caret that is lost
// or put a letter off shows every time.
//
//   SEEDS (3)  SEED (1)   the random run
import { randomBytes, webcrypto as wc } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { relayWorld } from './lib/relay-route.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (cond, msg, got) => {
  checks++
  if (!cond) failures++
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${msg}${cond || got === undefined ? '' : `\n        got ${JSON.stringify(got)?.slice(0, 500)}`}`)
}
const eq = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want), msg, got)
const part = async (name, fn) => { try { await fn() } catch (e) { ok(false, `${name}: ran to its end`, String(e.stack).slice(0, 400)) } }

const SHELL = readFileSync(new URL('../spaces/dist-single/Bento_Spaces.bento.html', import.meta.url), 'utf8')
const BLOCK = /(<script[^>]*id="bento-doc"[^>]*>)([\s\S]*?)(<\/script>)/
let file = ''
const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(file) })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const home = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const world = relayWorld()
const errors = []

const b64 = (b) => Buffer.from(b).toString('base64url')
async function room() {
  const k = await wc.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = await wc.subtle.exportKey('raw', k.publicKey)
  return {
    room: `${world.origin}/d/w${b64(await wc.subtle.digest('SHA-256', pub))}`, key: b64(randomBytes(32)), on: true, v: 2,
    owner: b64(pub), ownerPriv: b64(await wc.subtle.exportKey('pkcs8', k.privateKey)), role: 'writer',
  }
}

/** One shared space, open at two people. */
async function two(blocks, extra = {}) {
  const doc = {
    format: 'bento/spaces', version: 1, docId: `together-${checks}`, title: 'T', home: 'g', assets: {},
    pages: [{ id: 'g', title: 'Home', blocks }, { id: 'h', title: 'Other', blocks: [{ id: 'far', type: 'p', html: 'far' }] }], ...extra, collab: await room(),
  }
  file = SHELL.replace(BLOCK, (_m, a, _b, c) => a + JSON.stringify(doc).replace(/</g, '\\u003c') + c)
  const people = []
  for (const who of ['a', 'b']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 700 } })
    await ctx.route(/^https?:/, (r) => (r.request().url().startsWith(home) ? r.continue() : r.abort()))
    await world.attach(ctx, who)
    await world.attachBlobs(ctx, who)
    // a pause ends a run of typing, and then it is sent: 0.6 s and 0.09 s, for
    // each key here
    await ctx.addInitScript(() => {
      const real = window.setTimeout
      window.setTimeout = (fn, ms, ...rest) => real(fn, ms === 600 || ms === 90 ? 15 : ms, ...rest)
    })
    const p = await ctx.newPage()
    p.setDefaultTimeout(8000)
    p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`))
    p.on('console', (m) => { if (/a view failed|diff failed/.test(m.text())) errors.push(`${who}: ${m.text()}`) })
    await p.goto(home)
    await p.waitForFunction(() => window.bento?.doc)
    people.push(p)
  }
  const name = doc.collab.room.split('/').pop()
  const joined = () => world.log.frames.filter((f) => f.name === name && f.dir === 'out' && f.text.startsWith('{"ctl":"wt"')).length
  if (!await until(() => joined() >= 2)) throw Error('the two did not join')
  await people[0].waitForTimeout(250)
  return people
}
const done = (...ps) => Promise.all(ps.map((p) => p.context().close()))
/** A table's `html` is the plain text of its `rows`, for readers without tables; the rows are the content. */
const pages = (p) => p.evaluate(() => window.bento.doc.pages.map((g) => ({ ...g, blocks: g.blocks.map((x) => (x.rows ? { ...x, html: '' } : x)) })))
const S = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))
const html = async (p, id) => (await pages(p)).flatMap((g) => g.blocks).find((x) => x.id === id)?.html
const until = async (fn, ms = 6000) => { for (const by = Date.now() + ms; Date.now() < by; await new Promise((r) => setTimeout(r, 15))) if (await fn()) return true; return false }
/** What `from` typed has reached `to`. */
const sent = async (from, to) => {
  const want = S(await pages(from))
  return until(async () => S(await pages(to)) === want)
}
const seat = (id) => `[data-edit="${id}"]`
/** The caret, by mouse and keys, `n` characters from the start of `sel` (from the end when negative). */
const sit = async (p, sel, n) => {
  await p.locator(sel).click({ position: { x: 3, y: 8 } }) // its first line
  await p.keyboard.press(n < 0 ? 'End' : 'Home')
  for (let i = n < 0 ? n + 1 : n; i; i += i < 0 ? 1 : -1) await p.keyboard.press(i < 0 ? 'ArrowLeft' : 'ArrowRight')
}
/** `a` types `text`; after each key `b` does one more thing and it arrives. */
async function typeWhile(a, b, text, each) {
  let i = 0
  for (const ch of text) {
    await a.keyboard.press(ch === ' ' ? 'Space' : ch)
    await sent(a, b)
    await each(i++)
    await sent(b, a)
  }
}
const letters = 'stuvwxyz'

await part('one block', async () => {
  const [a, b] = await two([{ id: 'x', type: 'p', html: 'middle' }, { id: 'y', type: 'p', html: 'other' }])
  await sit(a, seat('x'), -1); await sit(b, seat('x'), 0)
  await typeWhile(a, b, 'ABCDEFGH', (i) => b.keyboard.press(letters[i]))
  eq([await html(a, 'x'), await html(b, 'x')], ['stuvwxyzmiddleABCDEFGH', 'stuvwxyzmiddleABCDEFGH'], 'both type in one paragraph, one at each end: every letter, in its place')
  await sit(a, seat('x'), 0); await sit(b, seat('x'), -1)
  await typeWhile(a, b, 'JKLM', (i) => b.keyboard.press(letters[i]))
  eq(await html(b, 'x'), 'JKLMstuvwxyzmiddleABCDEFGHstuv', 'and the other way round')
  await sit(a, seat('y'), -1); await sit(b, seat('x'), 0)
  await typeWhile(a, b, ' more words', () => b.keyboard.press('q'))
  eq((await html(b, 'y')).replace(/&nbsp;/g, ' '), 'other more words', 'one in another paragraph, with spaces')
  await done(a, b)
})

await part('marks and lines', async () => {
  const [a, b] = await two([{ id: 'x', type: 'p', html: 'one <b>two</b> three<br>four' }, { id: 'l', type: 'code', lang: 'js', html: 'const a = 1' }])
  await sit(a, seat('x'), 6); await sit(b, seat('x'), 0)
  await typeWhile(a, b, 'AB', (i) => b.keyboard.press(letters[i]))
  eq(await html(b, 'x'), 'stone <b>twABo</b> three<br>four', 'inside bold words')
  await a.keyboard.press('ControlOrMeta+End'); await a.keyboard.press('Home')
  await typeWhile(a, b, 'CD', (i) => b.keyboard.press(letters[i]))
  eq(await html(b, 'x'), 'ststone <b>twABo</b> three<br>CDfour', 'at the start of a second line')
  await sit(a, seat('l'), -1); await sit(b, seat('l'), 0)
  await typeWhile(a, b, 'AB', (i) => b.keyboard.press(letters[i]))
  eq(await html(b, 'l'), 'stconst a = 1AB', 'in source code')
  await sit(a, seat('x'), 0); await a.keyboard.press('ControlOrMeta+End')
  for (let i = 0; i < 3; i++) await a.keyboard.press('Shift+ArrowLeft')
  await b.keyboard.press('u'); await sent(b, a)
  await b.locator(seat('x')).click(); await b.keyboard.press('ControlOrMeta+Home'); await b.keyboard.press('v'); await sent(b, a)
  eq(await a.evaluate(() => { const s = getSelection(); return [s.toString(), s.anchorOffset > s.focusOffset] }), ['our', true], 'a selection stays on its words, and which end moves')
  await done(a, b)
  const [c, d] = await two([{ id: 'x', type: 'p', html: 'a <b>bold</b> word' }, { id: 'y', type: 'p', html: 'other' }])
  await sit(c, seat('x'), 0); await sit(d, seat('x'), 0)
  await c.keyboard.press('A'); await sent(c, d); await d.keyboard.press('s'); await sent(d, c)
  await Promise.all([c, d].map((p) => p.locator(seat('y')).click()))
  await c.keyboard.press('q'); await d.keyboard.press('r')
  ok(await until(async () => S(await pages(c)) === S(await pages(d)) && /q/.test(await html(d, 'y')) && /r/.test(await html(d, 'y'))), 'control: both went to another paragraph')
  eq((await html(c, 'x')).replace(/<[^>]*>/g, ''), 'Asa bold word', 'two people leaving a paragraph do not double its bold words')
  await done(c, d)
})

await part('the other things typed in', async () => {
  const [a, b] = await two([{ id: 'x', type: 'p', html: 'note[^1]' }, { id: 't', type: 'table', cols: [1, 1], rows: [['a', 'b'], ['c', 'd']] }, { id: 'y', type: 'p', html: '' }], { footnotes: { 1: 'foot' } })
  await sit(b, seat('y'), 0)
  const by = (i) => b.keyboard.press(letters[i])
  await sit(a, '[data-page-title="g"]', -1); await typeWhile(a, b, 'ABCD', by)
  eq((await pages(b))[0].title, 'HomeABCD', 'the page title')
  await sit(a, '[data-cell="t"][data-r="1"][data-c="0"]', -1); await typeWhile(a, b, 'ABCD', by)
  const rows = async (p) => (await pages(p))[0].blocks.find((x) => x.id === 't').rows
  eq(await rows(b), [['a', 'b'], ['cABCD', 'd']], 'a table cell')
  await sit(a, '[data-edit-note="1"]', -1); await typeWhile(a, b, 'AB', by)
  eq(await b.evaluate(() => window.bento.doc.footnotes['1']), 'footAB', 'a footnote')
  await sit(a, '[data-cell="t"][data-r="1"][data-c="0"]', -1); await sent(a, b)
  await b.evaluate(() => { const d = JSON.parse(JSON.stringify(window.bento.doc)); d.pages[0].blocks.find((x) => x.id === 't').rows.unshift(['new', 'row']); window.bento.loadDoc(JSON.stringify(d)) }); await sent(b, a)
  await a.keyboard.type('EF'); await sent(a, b)
  eq(await rows(b), [['new', 'row'], ['a', 'b'], ['cABCDEF', 'd']], 'a table cell, after a row came above it')
  await done(a, b)
})

await part('a side panel field', async () => {
  const [a, b] = await two([{ id: 'c', type: 'callout', html: 'note' }, { id: 'y', type: 'p', html: '' }])
  await sit(b, seat('y'), 0); await sit(a, seat('c'), 0)
  const field = a.getByPlaceholder('Leave it empty to use the')
  if (!await field.isVisible()) await a.getByRole('button', { name: /propert/i }).first().click()
  await field.click()
  for (const k of 'ABCD') { await a.keyboard.press(k); await b.keyboard.press('q'); await sent(b, a) }
  ok(await field.inputValue() === 'ABCD' && await field.evaluate((e) => e === document.activeElement), 'a side panel field keeps its caret and what is typed', await field.inputValue())
  await a.keyboard.press('Tab')
  ok(await until(async () => (await pages(b))[0].blocks[0].icon === 'ABCD'), 'and it reaches the other person', (await pages(b))[0].blocks[0])
  await done(a, b)
})

await part('an input method', async () => {
  const [a, b] = await two([{ id: 'x', type: 'p', html: 'mid' }, { id: 'y', type: 'p', html: 'other' }])
  const ime = await a.context().newCDPSession(a)
  const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await sit(a, seat('x'), -1); await sit(b, seat('x'), 0)
  let i = 0
  for (const step of ['に', 'にほ', 'にほん']) { await compose(step); await sent(a, b); await b.keyboard.press(letters[i++]); await sent(b, a) }
  await ime.send('Input.insertText', { text: '日本' })
  ok(await until(async () => (await a.locator(seat('x')).textContent()) === 'stumid日本'), 'a word being composed keeps going, and then the page has both', await a.locator(seat('x')).textContent())
  await a.keyboard.type('AB'); await sent(a, b)
  eq([await html(a, 'x'), await html(b, 'x')], ['stumid日本AB', 'stumid日本AB'], 'both people’s words are in both documents')
  await done(a, b)
})

await part('around the caret', async () => {
  const [a, b] = await two([...Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, type: 'p', html: `line ${i}` })), { id: 'e', type: 'p', html: '' }])
  await sit(a, seat('e'), 0); await sit(b, seat('p0'), 0)
  const top = () => a.evaluate(() => document.querySelector('.sp-main').scrollTop)
  const was = await top()
  await b.keyboard.press('q'); await sent(b, a)
  ok(was > 300 && Math.abs(await top() - was) < 2, 'the page does not jump', [was, await top()])
  await a.keyboard.press('/')
  const menu = a.locator('.sp-slash, .sp-menu, [role="menu"], [role="listbox"]').last()
  await menu.waitFor()
  await b.keyboard.press('q'); await sent(b, a)
  ok(await menu.isVisible(), 'the block menu stays open')
  await a.keyboard.type('Heading 1'); await a.keyboard.press('Enter')
  ok(await until(async () => /^h/.test((await pages(a))[0].blocks.find((x) => x.id === 'e')?.type ?? '')), 'and works', (await pages(a))[0].blocks.at(-1))
  await sit(a, seat('p3'), -1)
  await b.evaluate(() => { const d = JSON.parse(JSON.stringify(window.bento.doc)); d.pages[0].blocks = d.pages[0].blocks.filter((x) => x.id !== 'p3'); window.bento.loadDoc(JSON.stringify(d)) }); await sent(b, a); await a.keyboard.type('ZZ')
  ok(!S(await pages(a)).includes('ZZ'), 'a paragraph somebody deleted: nothing is typed into another one')
  await done(a, b)
})

await part('undo of a picture', async () => {
  const [a, b] = await two([{ id: 'x', type: 'p', html: 'first' }])
  await sit(a, seat('x'), -1); await a.keyboard.type(' step'); await sent(a, b)
  const png = await a.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 220
    const g = c.getContext('2d'), d = g.createImageData(220, 220)
    let n = 7
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (n = (n * 48271) % 2147483647) & 255
    g.putImageData(d, 0, 0)
    return c.toDataURL('image/png')
  })
  await a.evaluate((src) => { const d = JSON.parse(JSON.stringify(window.bento.doc)); delete d.collab; d.assets = { big: src }; d.pages[0].blocks.push({ id: 'pic', type: 'image', src: 'asset:big' }); window.bento.loadDoc(JSON.stringify(d)) }, png)
  const has = (p) => p.evaluate(() => [window.bento.doc.pages[0].blocks.some((x) => x.id === 'pic'), !!window.bento.doc.blobs?.big])
  const shown = (p) => p.evaluate(() => (window.bento.doc.assets?.big ?? '').length)
  ok(png.length > 100_000 && await until(async () => (await shown(b)) === png.length), 'control: a large picture is uploaded, and reaches the other person')
  await a.waitForTimeout(400)
  await a.evaluate(() => window.bento.undo())
  // long enough for the session to write anything again
  await a.waitForTimeout(700)
  eq(await has(a), [false, true], 'one undo takes the picture away, and leaves where its bytes are')
  await a.evaluate(() => window.bento.redo())
  await a.waitForTimeout(400)
  eq([await has(a), await shown(a) === png.length], [[true, true], true], 'redo brings it back')
  await a.evaluate(() => window.bento.undo()); await a.waitForTimeout(700); await a.evaluate(() => window.bento.undo())
  ok(await until(async () => (await html(a, 'x')) === 'first' && (await html(b, 'x')) === 'first' && !(await has(b))[0]), 'and the steps before it can be undone, at both people', [await html(a, 'x'), await html(b, 'x'), await has(b)])
  await done(a, b)
})

const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const first = Number(process.env.SEED ?? 1)
for (let seed = first; seed < first + Number(process.env.SEEDS ?? 3); seed++) await part(`seed ${seed}`, async () => {
  const [a, b] = await two(Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, type: 'p', html: 'word word' })))
  // each at their own pace, with nobody waiting for anybody
  const go = async (p, set, r) => {
    for (let k = 0; k < 6; k++) {
      await sit(p, seat(`r${Math.floor(r() * 3)}`), Math.floor(r() * 5))
      for (let i = 0; i < 6; i++) { await p.keyboard.press(set[(k * 6 + i) % set.length]); await p.waitForTimeout(r() * 60) }
    }
  }
  await Promise.all([go(a, 'ABCDEFGHIJ', rng(seed)), go(b, '0123456789', rng(seed + 1000))])
  ok(await until(async () => S(await pages(a)) === S(await pages(b))), `seed ${seed}: both have the same`, [await pages(a), await pages(b)].map((x) => S(x[0].blocks)))
  const text = (await pages(a))[0].blocks.map((x) => x.html).join('|')
  const count = (re) => (text.match(re) ?? []).length
  eq([count(/[A-J]/g), count(/[0-9]/g), count(/[word]/g)], [36, 36, 24], `seed ${seed}: every letter both typed is there`)
  await done(a, b)
})

ok(errors.length === 0, 'no error on any page', errors)
await browser.close()
server.close()
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
