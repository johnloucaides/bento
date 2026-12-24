// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What bento/type puts on each printed page.
//
//   npm run build:single --prefix type && node scripts/test-type-print-pages-browser.mjs
//
// Every page used to hold a copy of the whole document behind a window. That
// put the right lines on the right page and cost pages x document: 400 pages of
// text ended the tab, and ten photos over 66 pages threw "Invalid string
// length", with no dialog and no word to the person. A page now holds the
// blocks that show on it. In the packaged document, through the real print
// button (window.print is stubbed in the frame):
//
//   1. every block is where it is in the whole document laid out once: on every
//      page that shows a part of it, at the same height and as tall (so its
//      lines break in the same places), with the same number if it is a list
//      item; the same goes for the HTML bento.printHtml() returns; and whatever
//      the document begins with, the pages are where the EDITOR has them (the
//      margin of a first heading was left out, and moved every page);
//   2. a page holds its own blocks and one on each side, and no more;
//   3. a report full of photos, and a long document, print, without a copy of
//      the document for each page (60 pages here; the old code ended the tab at 400);
//   4. pages are placed when their pictures have loaded, and one that never
//      loads does not keep the rest from being printed;
//   5. when it cannot be done the person is told, and no frame is left behind.
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`) } else console.log(`  ok    ${m}`) }
const SHELL = process.env.TYPE_SHELL || new URL('../type/dist-single/Bento_Type.bento.html', import.meta.url).href
const dir = mkdtempSync(join(tmpdir(), 'bento-type-print-'))

const WORDS = 'the parties agree that payment falls due within thirty days of an invoice unless either gives written notice to extend this term'.split(' ')
let seed = 11
const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n }
const prose = (n) => { const w = Array.from({ length: n }, () => WORDS[rnd(WORDS.length)]).join(' '); return w[0].toUpperCase() + w.slice(1) + '.' }
const svg = (w, h, fill) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${fill}"/></svg>`)

/** Something of everything, with lists, a table and contents that run over pages. */
function mixed() {
  const body = [], footnotes = {}
  let n = 0
  const P = (kind, words, more = {}) => body.push({ id: `b${n++}`, kind, text: prose(words), ...more })
  for (let i = 0; i < 12; i++) {
    P('h1', 3); P('para', 60, { notes: [{ id: `n${i}`, at: 30 }] }); footnotes[`n${i}`] = prose(12 + rnd(20))
    P('para', 90, { marks: [{ t: 'b', from: 10, to: 60 }, { t: 'i', from: 40, to: 90 }] }); P('h2', 5); P('para', 40, { align: 'left', sb: 20 })
    for (let k = 0; k < 9; k++) P('h3', 4)
    P('quote', 40); P('para', 30); P('para', 25, i % 4 ? {} : { breakBefore: true })
    body.push({ id: `im${i}`, kind: 'image', text: '', image: { src: svg(300 + i * 10, 120 + i * 9, 'teal'), ...(i % 3 ? { w: 0.4 } : {}), align: ['left', 'center', 'right'][i % 3] } })
    for (let k = 0; k < 14; k++) P(k % 7 === 3 ? 'ul' : 'ol', 6 + rnd(25), { level: [0, 0, 1, 1, 2, 0, 1][k % 7] })
  }
  for (let k = 0; k < 40; k++) P('ol', 5 + rnd(30))
  for (let k = 0; k < 240; k++) P('cell', 1 + rnd(9), { cell: { table: 't', cols: 4, head: true } })
  P('para', 700); P('para', 20)
  body.push({ id: 'toc', kind: 'toc', text: 'Contents' })
  return { format: 'bento/type', version: 1, docId: 'print-mixed', title: 'Mixed', body, footnotes }
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
const PLACES = (s) => {
  const f = s.querySelector('.t-flow').getBoundingClientRect()
  return [...s.querySelectorAll('.t-body [data-id]')].map((e) => {
    const r = e.getBoundingClientRect(), li = e.closest('li'), from = li?.parentElement.querySelector(':scope > li')
    return [e.dataset.id, r.top - f.top, r.left - f.left, r.height, li ? (from.value || 1) + [...li.parentElement.children].filter((x) => x.tagName === 'LI').indexOf(li) : 0]
  })
}
/** What each printed page shows, and how many blocks it holds out of sight. */
const printedPlaces = (p) => p.evaluate((places) => [...document.querySelectorAll('.t-page')].map((s) => {
  const h = s.querySelector('.t-flow').getBoundingClientRect().height, all = (0, eval)(places)(s)
  const on = all.filter(([, top, , tall]) => top + tall > 0.5 && top < h - 0.5)
  return { h, on: Object.fromEntries(on.map(([id, ...at]) => [id, at])), beside: all.length - on.length }
}), `(${PLACES})`)

async function open(doc, { never } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.route(/^https?:/, (r) => { if (r.request().url() === never) (open.asked ??= []).push(never); else r.abort() })
  await ctx.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++ }
    // the whole flow, as it was when the pages were made from it
    const remove = Element.prototype.remove
    Element.prototype.remove = function () { if (this.classList.contains('t-source')) window.__flow = this.outerHTML; return remove.call(this) } })
  const p = await ctx.newPage()
  p.errors = []
  p.on('pageerror', (e) => p.errors.push(e.message))
  await p.goto(SHELL)
  await p.waitForFunction(() => window.bento?.doc)
  await p.evaluate((j) => window.bento.loadDoc(j), JSON.stringify(doc))
  if (!never) await p.waitForFunction(() => [...document.querySelectorAll('#paper img')].every((i) => i.complete))
  await p.waitForTimeout(500)
  return p
}
/** What `look` finds in the page; nothing once the page has thrown (no dialog will come), or in `timeout`. */
const find = async (p, look, timeout) => {
  for (const by = Date.now() + timeout; Date.now() < by; await p.waitForTimeout(50)) { const x = await p.evaluate(look); if (x || p.errors.length) return x }
  return null
}
/** Press print, and wait for the dialog that would open: the frame as HTML. */
const print = async (p, timeout = 30000) => {
  await p.keyboard.press('ControlOrMeta+p')
  return find(p, () => [...document.querySelectorAll('iframe')].find((f) => f.contentWindow.__prints)?.contentDocument.documentElement.outerHTML ?? null, timeout)
}
const told = (p) => find(p, () => [...document.body.children].some((e) => e.style.opacity === '1' && /could not be printed/.test(e.textContent)), 8000)

try {
  console.log('\n1. every block is where it is in the whole document\n')
  {
    const p = await open(mixed())
    const html = await print(p), starts = await p.evaluate(() => window.bento.pages.map((x) => x.start))
    // (a build that has the whole document in every page: its first page is the reference)
    const flow = await p.evaluate(() => { const w = [...document.querySelectorAll('iframe')].find((f) => f.contentWindow.__prints).contentWindow; return w.__flow ?? w.document.querySelector('.t-page').outerHTML })
    const ref = await browser.newPage()
    writeFileSync(join(dir, 'flow.html'), `<!doctype html>${html.slice(0, html.indexOf('<body>') + 6)}${flow}`)
    await ref.goto('file://' + join(dir, 'flow.html'))
    const whole = await ref.evaluate((places) => (0, eval)(places)(document.querySelector('.t-page')), `(${PLACES})`)
    await ref.close()
    const text = await p.evaluate(() => window.bento.printHtml())
    for (const [name, h] of [['the printed document', html], ['printHtml()', text]]) {
      const f = join(dir, 'frame.html'); writeFileSync(f, `<!doctype html>${h}`)
      const q = await browser.newPage(); await q.goto('file://' + f)
      const got = await printedPlaces(q), wrong = []
      const want = starts.map((start, i) => Object.fromEntries(whole.map(([id, top, ...rest]) => [id, [top - start, ...rest]]).filter(([, [top, , tall]]) => top + tall > 0.5 && top < got[i]?.h - 0.5)))
      want.forEach((w, i) => {
        const g = got[i]?.on ?? {}
        for (const id of new Set([...Object.keys(w), ...Object.keys(g)])) {
          if (id === 'toc') continue   // below
          if (!w[id] || !g[id] || w[id].some((v, k) => Math.abs(v - g[id][k]) > 0.1)) wrong.push(`page ${i + 1} ${id}: ${w[id]} / ${g[id]}`)
        }
      })
      const n = want.reduce((s, w) => s + Object.keys(w).length, 0)
      ok(want.length > 15 && got.length === want.length && wrong.length === 0, `${name}: ${got.length} pages of ${want.length}, ${n} blocks each at its place, size and number (${wrong.length} wrong${wrong.length ? ': ' + wrong.slice(0, 4).join('; ') : ''})`)
      const most = Math.max(...got.map((g) => g.beside))
      ok(most <= 8, `${name}: a page holds its own blocks and the row or paragraph on each side (${most} blocks out of sight at most)`)
      // the contents: each entry that shows, at the height it has in the whole list
      const rows = await q.evaluate((starts) => [...document.querySelectorAll('.t-page')].map((s, i) => {
        const f = s.querySelector('.t-flow').getBoundingClientRect()
        return [...s.querySelectorAll('.t-toc-e')].map((e) => [e.textContent, e.getBoundingClientRect(), e.dataset.goto])
          .filter(([, r]) => r.bottom > f.top + 0.5 && r.top < f.bottom - 0.5).map(([, r, id]) => [id, r.top - f.top + starts[i], r.height])
      }), starts)
      const heads = await p.evaluate(() => window.bento.doc.body.filter((b) => /^h[123]$/.test(b.kind)).map((b) => b.id))
      const at = new Map(); let same = true
      for (const [id, top] of rows.flat()) { if (at.has(id) && Math.abs(at.get(id) - top) > 0.6) same = false; at.set(id, top) }
      const step = rows.flat()[0][2]
      const even = heads.every((id, i) => at.has(id) && Math.abs(at.get(id) - at.get(heads[0]) - i * step) < 0.6)
      const kept = await q.evaluate(() => [...document.querySelectorAll('.t-page')].map((s) => s.querySelectorAll('.t-toc-e').length).filter(Boolean))
      ok(same && even && [...at.keys()].join() === heads.join(), `${name}: every entry of the contents is on a page, in line with the others (${at.size} of ${heads.length})`)
      ok(kept.length > 2 && Math.max(...kept) < 60, `${name}: and each page has only its own entries (${kept})`)
      await q.close()
    }
    ok(p.errors.length === 0, `no page error (${p.errors})`)
    await p.context().close()
  }

  console.log('\nwhatever comes first\n')
  {
    const FIRST = {
      'a title': { kind: 'h1' }, 'a heading': { kind: 'h2' }, 'a small heading': { kind: 'h3' }, 'a quotation': { kind: 'quote' }, 'a paragraph': { kind: 'para' },
      'a paragraph with space before it': { kind: 'para', sb: 40 }, 'a list': { kind: 'ol' },
      'a table': { kind: 'cell', cell: { table: 't', cols: 1, head: true } }, 'a picture': { kind: 'image', text: '', image: { src: svg(300, 200, 'teal') } },
    }
    const wide = { width: 1123, height: 794, marginX: 96, marginTop: 96, marginBottom: 96 }
    const p = await open({ format: 'bento/type', version: 1, docId: 'first', title: 'First', body: [] })
    for (const [name, block] of Object.entries(FIRST)) {
      const wrong = []
      let pages = 0
      for (const [page, notes] of [[undefined, false], [wide, true]]) {
        const body = [{ id: 'first', text: prose(6), ...block }, ...Array.from({ length: 16 }, (_, i) => ({ id: `p${i}`, kind: 'para', text: prose(70), ...(notes ? { notes: [{ id: `n${i}`, at: 20 }] } : {}) }))]
        await p.evaluate((j) => window.bento.loadDoc(j), JSON.stringify({ format: 'bento/type', version: 1, docId: 'first', title: 'First', body, ...(page ? { page } : {}), footnotes: notes ? Object.fromEntries(body.slice(1).map((_, i) => [`n${i}`, prose(12)])) : {} }))
        await p.waitForFunction(() => [...document.querySelectorAll('#paper img')].every((i) => i.complete))
        await p.waitForTimeout(200)
        const where = `${page ? 'landscape' : 'portrait'}${notes ? ' with notes' : ''}`
        const html = await print(p), text = await p.evaluate(() => window.bento.printHtml())
        // read off the screen: each block from the top of the text, less where its page starts
        const want = await p.evaluate(() => {
          const top = document.getElementById('paper').getBoundingClientRect().top + window.bento.doc.page.marginTop
          const all = [...document.querySelectorAll('#paper [data-id]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.id, r.top - top, r.height] })
          return window.bento.pages.map((pg) => Object.fromEntries(all.map(([id, y, h]) => [id, [y - pg.start, h]])))
        })
        for (const [way, h] of [['printed', html], ['printHtml()', text]]) {
          const f = join(dir, 'first.html'); writeFileSync(f, `<!doctype html>${h}`)
          const q = await browser.newPage(); await q.goto('file://' + f)
          const got = await printedPlaces(q)
          pages += got.length
          if (got.length !== want.length) wrong.push(`${where}, ${way}: ${got.length} pages of ${want.length}`)
          // print sets a picture 2 px higher than the editor does, and 4.5 px taller: only the picture itself is compared there
          got.forEach((g, i) => { for (const [id, at] of Object.entries(g.on)) if ((name !== 'a picture' || id === 'first') && Math.abs(at[0] - want[i]?.[id]?.[0]) > (id === 'first' && name === 'a picture' ? 2.5 : 0.6)) wrong.push(`${where}, ${way}, page ${i + 1} ${id}: ${at[0]} for ${want[i]?.[id]?.[0]}`) })
          await q.close()
        }
        await p.evaluate(() => document.querySelectorAll('iframe').forEach((f) => f.remove()))
      }
      ok(pages > 8 && !wrong.length, `${name} first: every block on ${pages} pages is where the editor has it (${wrong.length} wrong${wrong.length ? ': ' + wrong.slice(0, 2).join('; ') : ''})`)
    }
    await p.context().close()
  }

  console.log('\n2. a photo report, and a long document\n')
  {
    // 10 pictures of 3 MB over 60 pages: "Invalid string length" before
    const body = []
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < 5; k++) body.push({ id: `p${i}-${k}`, kind: 'para', text: prose(85) })
      if (i % 6 === 0) body.push({ id: `im${i}`, kind: 'image', text: '', image: { w: 0.5, src: svg(400, 300, 'teal') + encodeURIComponent(`<!--${String(i).padStart(3)}${'x'.repeat(3e6)}-->`) } })
    }
    const p = await open({ format: 'bento/type', version: 1, docId: 'print-photos', title: 'Photos', body })
    const html = await print(p), n = await p.evaluate(() => window.bento.pages.length)
    ok(!!html && html.split('class="t-page"').length - 1 === n && n > 50, `${n} pages with 30 MB of pictures print (${html ? 'printed' : 'no dialog'}; ${p.errors[0] ?? 'no error'})`)
    await p.context().close()
  }
  {
    const body = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, kind: i % 5 ? 'para' : 'h2', text: prose(i % 5 ? 105 : 5) }))
    const p = await open({ format: 'bento/type', version: 1, docId: 'print-long', title: 'Long', body })
    const n = await p.evaluate(() => window.bento.pages.length), size = JSON.stringify(body).length
    const html = await print(p)
    ok(!!html && n > 55 && html.split('class="t-page"').length - 1 === n, `${n} pages of text print (${html ? 'printed' : 'no dialog'})`)
    ok(!!html && html.length < size * 4, `from ${(html?.length / 1e6).toFixed(1)} MB of HTML for a ${(size / 1e6).toFixed(1)} MB document`)
    await p.context().close()
  }

  console.log('\n3. pictures that take their time\n')
  {
    const body = Array.from({ length: 60 }, (_, i) => (i % 4 === 2 ? { id: `im${i}`, kind: 'image', text: '', image: { w: 0.3 + (i % 3) / 10, src: svg(300, 100 + i * 3, 'teal') } } : { id: `p${i}`, kind: 'para', text: prose(60) }))
    const p = await open({ format: 'bento/type', version: 1, docId: 'print-late', title: 'Late', body })
    const places = async () => {
      if (!await print(p)) return null
      await p.waitForTimeout(500)
      const at = await p.evaluate((places) => { const f = [...document.querySelectorAll('iframe')].find((f) => f.contentWindow.__prints), d = f.contentDocument
        const all = [...d.querySelectorAll('.t-page')].map((s) => { const h = s.querySelector('.t-flow').getBoundingClientRect().height; return (0, eval)(places)(s).filter(([, top, , tall]) => top + tall > 0.5 && top < h - 0.5) })
        f.remove(); return { at: all, held: Math.max(...[...d.querySelectorAll('.t-page')].map((s) => s.querySelectorAll('.t-body [data-id]').length)) } }, `(${PLACES})`)
      return at
    }
    const { at: want, held } = await places() ?? {}
    await p.evaluate(() => { const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get
      window.__late = 0
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() { const w = d.call(this)
        if (w && !w.__slow) { w.__slow = true; const clone = w.Node.prototype.cloneNode
          w.Node.prototype.cloneNode = function (deep) { const n = clone.call(this, deep)
            for (const i of n.querySelectorAll?.('img') ?? []) { const src = i.src; window.__late++; i.src = 'data:image/svg+xml,'; i.removeAttribute('src'); const at = Object.getOwnPropertyDescriptor(w.HTMLImageElement.prototype, 'complete').get; Object.defineProperty(i, 'complete', { configurable: true, get() { return !!this.getAttribute('src') && at.call(this) } }); setTimeout(() => { i.src = src }, 200) }
            return n } }
        return w } }) })
    const { at: got, held: now } = await places() ?? {}, late = await p.evaluate(() => window.__late)
    const off = (want ?? []).flatMap((pg, i) => pg.filter(([id, top], k) => got?.[i]?.[k]?.[0] !== id || Math.abs(got[i][k][1] - top) > 0.6).map(([id]) => `page ${i + 1} ${id}`))
    ok(want?.length > 5 && got?.length === want.length && late > 10 && !off.length, `${late} pictures that load after the pages were made: every block at its place all the same (${off.length} wrong${off.length ? ': ' + off.slice(0, 4).join('; ') : ''})`)
    ok(now === held && now < 20, `and no page was given the whole document to make up for it (${now} blocks at most, ${held} when they load at once)`)
    await p.context().close()
  }
  {
    const never = 'https://pictures.test/never.png'
    const p = await open({ format: 'bento/type', version: 1, docId: 'print-never', title: 'Never', body: [{ id: 'a', kind: 'para', text: 'Before.' }, { id: 'i', kind: 'image', text: '', image: { src: never, alt: 'A missing picture' } },
      { id: 'j', kind: 'image', text: '', image: { src: svg(300, 100, 'teal') } }, { id: 'z', kind: 'para', text: 'After.' }] }, { never })
    await p.evaluate(() => { window.__frames = 0; new MutationObserver((l) => { for (const m of l) for (const n of m.addedNodes) if (n.nodeName === 'IFRAME') window.__frames++ }).observe(document.body, { childList: true }) })
    setTimeout(() => void p.keyboard.press('ControlOrMeta+p').catch(() => {}), 2000)
    const from = Date.now(), html = await print(p, 16000), took = Date.now() - from
    ok(open.asked?.length > 0, 'a picture whose server never answers')
    ok(!!html && /Before\./.test(html) && /After\./.test(html) && html.includes('A missing picture') && html.includes('teal'), `the rest is printed (${html ? `after ${(took / 1000).toFixed(1)} s` : 'no dialog'})`)
    ok(await p.evaluate(() => window.__frames) === 1, 'print pressed again during the wait does not make a second dialog')
    await p.waitForTimeout(1500)
    ok(await p.evaluate(() => document.querySelectorAll('iframe').length) === 0, 'and no frame is left behind')
    await p.keyboard.press('ControlOrMeta+p')
    await p.waitForTimeout(300)
    ok(await p.evaluate(() => window.__frames) === 2, 'and afterwards it prints again')
    await p.context().close()
  }

  console.log('\n4. a failure is told\n')
  for (const [what, brk] of [
    ['the frame cannot be written', () => { Document.prototype.write = () => { throw new RangeError('Invalid string length') } }],
    ['the pages cannot be filled', () => { HTMLIFrameElement.prototype.__p = 1; const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() { const w = d.call(this); w.Element.prototype.cloneNode = w.Node.prototype.cloneNode = () => { throw new Error('out of memory') }; return w } }) }],
  ]) {
    const p = await open({ format: 'bento/type', version: 1, docId: 'print-fail', title: 'Fail', body: [{ id: 'a', kind: 'para', text: 'Hello.' }] })
    // break the frame's own copies too: it is a realm of its own
    await p.evaluate(`(${brk})()`)
    if (what.includes('written')) await p.evaluate(() => { const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get; Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() { const w = d.call(this); w.Document.prototype.write = Document.prototype.write; return w } }) })
    await p.keyboard.press('ControlOrMeta+p')
    ok(await told(p), `${what}: the person is told`)
    ok(await p.evaluate(() => document.querySelectorAll('iframe').length) === 0, 'and no frame is left behind')
    await p.context().close()
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
