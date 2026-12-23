// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Pasted text keeps its runs of spaces, in the packaged editor (#750).
//
//   npm run build:single --prefix slides && node scripts/test-slides-paste-spaces-browser.mjs
//
// WHAT THIS PROVES, with real paste events into an editing text box:
//   1. plain text with runs of spaces keeps them, and in a monospace box the
//      columns line up (measured: the width of "a   b" is five characters,
//      not three), on the canvas and in the sidebar thumbnail, which paint the
//      same html as the show and the print view;
//   2. an html clipboard whose text sits in a <pre> or a `white-space: pre`
//      span keeps its spaces and its line breaks;
//   3. html that is NOT preformatted still collapses, as it always did;
//   4. pasting text with no box open makes a text element that keeps them;
//   5. and keeps ALL of a long text: 12,000 characters of prose in one box,
//      28,000 of fenced code in one Code element. Past what one box holds, the
//      box is filled and the toast says how much was pasted;
//   6. thousands of small fenced blocks become at most 500 Code elements and
//      one text box: one element each froze the editor. No character is lost.
//      A megabyte of code in 500 blocks becomes code up to about 200,000 characters;
//   7. a column of 12,000 short lines pastes whole, in proportion to its length,
//      with the box selected and no error from the panel; and the first-page
//      preview in the saved file states its text direction, both ways (left to
//      the browser, it was worked out again for every line as the file opened);
//   8. in such a box: typing over all of it, Delete, bold and a paste over all or
//      most of it, in proportion too (2,000 lines took 14 s, bold 40 s), with the
//      text, the formatting and the caret right, and one ⌘Z and ⇧⌘Z for each, also
//      once a link, a list or bold was converted after it: undo loses nothing typed;
//   9. long runs of formulas between fenced blocks: drawn up to a bound, and the
//      toast says how much was pasted. Plain prose between them stays whole.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
import { readFileSync } from 'node:fs'

let failures = 0
function ok(cond, msg) {
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) } else console.log(`  ok    ${msg}`)
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  await p.route(/^https?:/, (r) => r.abort())
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url).href)
  await p.waitForFunction(() => window.bento?.doc && document.querySelector('.ed-stage-scale'))
  await p.evaluate(() => {
    const d = JSON.parse(JSON.stringify(window.bento.doc))
    d.slides = [{ id: 's1', background: '#ffffff', elements: ['a', 'b', 'c'].map((id, i) => (
      { id, type: 'text', x: 120, y: 60 + i * 180, w: 800, h: 120, rotation: 0, opacity: 1, html: 'x', fontSize: 28, fontFamily: 'monospace', color: '#1E2A3A', align: 'left' })) }]
    window.bento.loadDoc(JSON.stringify(d))
  })
  await p.waitForTimeout(400)
  const html = (id) => p.evaluate((i) => window.bento.doc.slides[0].elements.find((e) => e.id === i).html, id).then((h) => h.replaceAll('&nbsp;', '\u00a0'))
  const open = async (id) => {
    const b = await p.locator(`.ed-stage-scale [data-el-id="${id}"]`).boundingBox()
    await p.mouse.dblclick(b.x + 30, b.y + 20)
    await p.waitForTimeout(200)
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.press('Delete')
  }
  const paste = (data) => p.evaluate((d) => {
    const dt = new DataTransfer()
    for (const [k, v] of Object.entries(d)) dt.setData(k, v)
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, data)
  const leave = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(250) }
  const N = ' '
  const widthOf = (sel, needle) => p.evaluate(([s, n]) => {
    const root = document.querySelector(s)
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const i = t.data.indexOf(n)
      if (i >= 0) { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + n.length); return r.getBoundingClientRect().width }
    }
    return -1
  }, [sel, needle])

  // 1. plain text
  await open('a')
  await paste({ 'text/plain': 'a   b\n    deep' })
  await leave()
  const a = await html('a')
  ok(a === `a${N}${N} b<br>${N}${N}${N}${N}deep`, `plain paste keeps the runs (${JSON.stringify(a)})`)
  const canvas = '.ed-stage-scale [data-el-id="a"]'
  const full = await widthOf(canvas, `a${N}${N} b`)
  const one = await widthOf(canvas, 'a')
  ok(full > 0 && Math.abs(full / one - 5) < 0.2, `monospace: "a   b" is five cells wide on the canvas (${(full / one).toFixed(2)})`)
  const thumb = await p.evaluate(() => [...document.querySelectorAll('[data-el-id="a"]')].filter((e) => !e.closest('.ed-stage-scale')).map((e) => e.textContent).join('|'))
  ok(thumb.includes(`a${N}${N} b`), 'the sidebar thumbnail paints the same spaces')

  // 2. preformatted html
  await open('b')
  await paste({ 'text/plain': 'ignored', 'text/html': '<pre>x   y\n  z\n</pre>' })
  await leave()
  const b = await html('b')
  ok(b === `x${N}${N} y<br>${N}${N}z`, `a <pre> keeps spaces and line breaks (${JSON.stringify(b)})`)
  await open('b')
  await paste({ 'text/html': '<span style="white-space: pre-wrap">p   q</span>' })
  await leave()
  ok(await html('b') === `p${N}${N} q`, `white-space: pre-wrap keeps spaces (${JSON.stringify(await html('b'))})`)

  // 3. ordinary html still collapses
  await open('c')
  await paste({ 'text/html': '<p>m   n</p>' })
  await leave()
  const c = await html('c')
  ok(!c.includes(N) && /m +n/.test(c), `non-preformatted html is untouched (${JSON.stringify(c)})`)

  // 4. paste with nothing open
  await p.mouse.click(1300, 900)
  await p.evaluate(() => document.activeElement?.blur?.())
  const pasteOnCanvas = async (text) => {
    await p.evaluate((d) => {
      const dt = new DataTransfer(); dt.setData('text/plain', d)
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, text)
    await p.waitForTimeout(300)
  }
  await pasteOnCanvas('k    v')
  const added = await p.evaluate(() => window.bento.doc.slides[0].elements.map((e) => e.html).find((h) => h && h.startsWith('k')))
  ok(added === `k${N}${N}${N} v`, `pasting with no box open keeps them (${JSON.stringify(added)})`)

  // 5. a long text
  const lines = (n) => Array.from({ length: Math.ceil(n / 40) }, (_, i) => (`${i} <a & b> ` + 'word '.repeat(9)).slice(0, 39)).join('\n').trimEnd()
  const last = () => p.evaluate(() => {
    const e = window.bento.doc.slides[0].elements.at(-1)
    const d = document.createElement('div')
    d.innerHTML = (e.html ?? '').replace(/<br>/g, '\n')
    return { type: e.type, text: e.content ?? d.textContent.replaceAll('\u00a0', ' '), stored: (e.content ?? e.html).length, toast: [...document.querySelectorAll('.ed-toast')].at(-1)?.textContent ?? '' }
  })
  const prose = lines(12_000)
  await pasteOnCanvas(prose)
  let r = await last()
  ok(r.type === 'text' && r.text === prose, `${prose.length} characters of prose are all in the box (${r.text.length})`)
  const code = lines(28_000)
  await pasteOnCanvas('```js\n' + code + '\n```')
  r = await last()
  ok(r.type === 'code' && r.text === code, `${code.length} characters of fenced code are one Code element (${r.type}, ${r.text.length})`)
  const t0 = Date.now()
  const slow = lines(60_000)
  await pasteOnCanvas('```js\n' + slow + '\n```')
  r = await last()
  const ms = Date.now() - t0
  ok(r.type === 'code' && r.text === slow && ms < 3500, `${slow.length} characters of code are drawn without a freeze (${r.type}, ${ms} ms)`)
  const tome = lines(90_000)
  await pasteOnCanvas(tome)
  r = await last()
  ok(r.stored > 62_000 && tome.startsWith(r.text) && r.stored <= 64 * 1024, `past what one box holds, the box is filled from the start (${r.text.length} of ${tome.length})`)
  ok(r.toast.includes(r.text.length.toLocaleString('en')) && r.toast.includes(tome.length.toLocaleString('en')), `and the toast says so ("${r.toast}")`)

  // 6. many small fenced blocks
  const count = () => p.evaluate(() => window.bento.doc.slides[0].elements.length)
  const had = await count()
  await pasteOnCanvas(Array.from({ length: 2_500 }, (_, i) => '```\n' + i + '\n```\n').join(''))
  const made = await count() - had
  r = await last()
  ok(made <= 501 && r.text === Array.from({ length: 2_000 }, (_, i) => '```\n' + (i + 500) + '\n```').join('\n'), `2,500 fenced blocks make ${made} elements, and what is past 500 is in the last one (${r.type}, ${r.text.length} characters)`)

  const block = '```js\n' + 'const a = foo(1, "x") // c\n'.repeat(74) + '```\n'
  const before = await count()
  await pasteOnCanvas(block.repeat(500))
  const drawn = await p.evaluate((n) => window.bento.doc.slides[0].elements.slice(n).filter((e) => e.type === 'code').reduce((s, e) => s + e.content.length, 0), before)
  ok(drawn > 150_000 && drawn < 270_000, `a megabyte of fenced code becomes Code elements up to a bound (${drawn} characters)`)

  // 7. many short lines
  await p.evaluate(() => { delete window.showSaveFilePicker })
  const blank = async () => {
    await p.evaluate(() => { const d = structuredClone(window.bento.doc); d.slides[0].elements = []; window.bento.loadDoc(JSON.stringify(d)) })
    await p.waitForTimeout(400)
  }
  const column = async (n) => {
    await blank()
    const s = Array.from({ length: n }, (_, i) => String(i % 10)).join('\n')
    const t = Date.now()
    await pasteOnCanvas(s)
    r = await last()
    return { ms: Date.now() - t - 300, whole: r.text === s, toast: r.toast }
  }
  await column(100)
  const few = await column(3_000), many = await column(12_000)
  ok(many.whole && /Text pasted/.test(many.toast) && !errors.length, `12,000 short lines are all in the box, selected, and it says so (${many.whole}, "${many.toast}", ${errors.length} errors)`)
  ok(many.ms < Math.max(150, few.ms) * 10, `at a cost in proportion (3,000 lines ${few.ms} ms, 12,000 lines ${many.ms} ms)`)
  const firstPage = async () => {
    const dl = p.waitForEvent('download', { timeout: 30_000 })
    await p.keyboard.press('ControlOrMeta+s')
    const file = readFileSync(await (await dl).path(), 'utf8')
    return [...file.matchAll(/ dir="(\w+)"[^>]*>[^<]*<br>/g)].map((m) => m[1]).join()
  }
  await column(3_000)
  let dir = await firstPage()
  ok(dir === 'ltr', `the saved first page states its direction (${dir})`)
  await blank()
  await pasteOnCanvas('1\n' + 'שלום\n'.repeat(1_500))
  dir = await firstPage()
  ok(dir === 'rtl', `right to left for Hebrew (${dir})`)

  // 8. edits over a long selection
  const typed = async (n) => {
    await leave()
    await column(n)
    const t = Date.now()
    await p.keyboard.type('z')
    await p.evaluate(() => new Promise((f) => requestAnimationFrame(() => setTimeout(f))))
    return Date.now() - t
  }
  const inner = () => p.evaluate(() => document.activeElement.isContentEditable ? document.activeElement.innerHTML.replace(/\u200b/g, '') : null)
  const some = await typed(500), lots = await typed(2_000)
  ok(await inner() === 'z' && lots < Math.max(400, some) * 6, `a letter typed over 2,000 lines replaces them, at a cost in proportion (500 lines ${some} ms, 2,000 lines ${lots} ms)`)
  const all = Array.from({ length: 2_000 }, (_, i) => String(i % 10)).join('<br>')
  const press = async (key) => { const t = Date.now(); await p.keyboard.press(key); const h = await inner(); return { h, ms: Date.now() - t } }
  const steps = async (name, keys, want) => {
    let e, ms = 0
    for (const k of keys) { e = await press(k); ms += e.ms }
    const u = await press('ControlOrMeta+z'), y = await press('ControlOrMeta+Shift+z'), z = await press('ControlOrMeta+z')
    ok(want(e.h) && ms < 4_000, `${name} does it (${ms} ms, ${JSON.stringify(e.h.slice(0, 40))})`)
    ok(u.h === all && want(y.h) && z.h === all, `  and one undo, redo and undo take it back and forth (${[u.h === all, want(y.h), z.h === all]})`)
  }
  ok((await press('ControlOrMeta+z')).h === all, 'one undo brings the 2,000 lines back')
  if (lots < 6_000) { // past that every row below fails too, a minute each
    await steps('Delete over everything', ['ControlOrMeta+a', 'Delete'], (h) => h === '' || h === '<br>')
    await steps('bold over everything', ['ControlOrMeta+a', 'ControlOrMeta+b'], (h) => h === `<b>${all}</b>`)
    // from the third line to the middle of nowhere: all but the first two and the last two
    const most = () => p.evaluate(() => { const c = document.activeElement.childNodes; getSelection().setBaseAndExtent(c[4], 0, c[c.length - 3], 0) })
    await most()
    await steps('Delete over most of it', ['Delete'], (h) => h === '0<br>1<br>8<br>9')
    await most()
    await steps('italic over most of it', ['ControlOrMeta+i'], (h) => h.startsWith('0<br>1<br><i>2<br>3<br>') && h.endsWith('7<br></i>8<br>9'))
    await most()
    await press('ControlOrMeta+x')
    await p.keyboard.type('new ')
    await leave()
    ok((await last()).text === '0\n1\nnew 8\n9', `what is typed after a cut lands where the text was (${JSON.stringify((await last()).text)})`)
    await typed(2_000)
    await press('ControlOrMeta+z')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+b')
    await press('ControlOrMeta+a')
    await p.keyboard.type('bold')
    ok(await inner() === '<b>bold</b>', `what is typed over bold text is bold (${await inner()})`)
    await press('ControlOrMeta+z')
    await press('ControlOrMeta+a')
    await paste({ 'text/plain': 'p\nq' })
    ok(await inner() === 'p<br>q', `a paste over everything replaces it (${await inner()})`)
    // what the editor converts as it is typed is not in the browser's own undo
    const rows = Array.from({ length: 400 }, (_, i) => String(i % 10)).join('<br>')
    const bottom = async (key) => { // until it changes nothing; every state on the way
      const seen = [await inner()]
      for (let i = 0; i < 15; i++) seen.push((await press(key)).h)
      return seen
    }
    for (const [what, text] of Object.entries({ 'a link': 'see https://a.example/x now', 'a list': '- item', 'bold': '**bb** next' })) {
      await leave()
      await column(400)
      const at = await p.locator('.ed-stage-scale .bento-el-text').boundingBox(), top = await p.locator('.ed-canvas-wrap').boundingBox()
      await p.mouse.dblclick(at.x + 20, Math.max(at.y, top.y) + 60)
      await press('ControlOrMeta+Home')
      await p.keyboard.type('Mine. ')
      await press('ControlOrMeta+a')
      await press('Delete')
      await p.keyboard.type(text)
      const end = await inner()
      const back = await bottom('ControlOrMeta+z')
      ok(back.some((h) => h.replace('&nbsp;', ' ') === 'Mine. ' + rows) && back.at(-1) === rows, `${what} typed after Delete: undo brings back the text typed before it, then the first text (${JSON.stringify(back.at(-1).slice(0, 40))})`)
      const forth = await bottom('ControlOrMeta+Shift+z')
      ok(forth.at(-1) === end, `  and redo goes all the way to the end (${JSON.stringify(forth.at(-1).slice(0, 60))})`)
    }
    // a box emptied twice looks the same both times: no step may be skipped
    await leave()
    await column(400)
    await p.keyboard.type('hey you')
    await press('ControlOrMeta+a')
    await press('Delete')
    await paste({ 'text/plain': 'p\nq' })
    const back = await bottom('ControlOrMeta+z'), forth = await bottom('ControlOrMeta+Shift+z')
    ok(back.includes('hey you') && back.at(-1) === rows && forth.at(-1) === 'p<br>q', `typed over, deleted, pasted: undo passes every step and redo gets to the end (${[back.includes('hey you'), back.at(-1) === rows, JSON.stringify(forth.at(-1).slice(0, 40))]})`)
    // the same keys on a layout with no Latin letters
    await leave()
    await column(400)
    const at = await p.locator('.ed-stage-scale .bento-el-text').boundingBox(), top = await p.locator('.ed-canvas-wrap').boundingBox()
    await p.mouse.dblclick(at.x + 20, Math.max(at.y, top.y) + 60) // nothing typed: the browser has no step of its own
    await press('ControlOrMeta+a')
    await press('Delete')
    const cdp = await p.context().newCDPSession(p)
    const mod = process.platform === 'darwin' ? 4 : 2
    const ya = async (shift) => {
      for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: shift ? 'Я' : 'я', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: mod | (shift ? 8 : 0) })
      return inner()
    }
    const gone = await inner(), undone = await ya(false), redone = await ya(true)
    ok(undone === rows && gone !== rows && redone === gone, `Ctrl+Z and Ctrl+Shift+Z on a Cyrillic layout take back a long delete and put it back (${JSON.stringify([gone, undone.slice(0, 20), redone])})`)
  }
  await leave()

  // 9. what stands between fenced blocks
  await blank()
  const maths = ('```\nx\n```\n' + '$x^2$ '.repeat(330) + '\n').repeat(500)
  await pasteOnCanvas(maths)
  const formulas = await p.evaluate(() => window.bento.doc.slides[0].elements.reduce((s, e) => s + (e.html ?? '').split('$x^2$').length - 1, 0))
  r = await last()
  ok(formulas > 10_000 && formulas < 40_000 && /Pasted only the first/.test(r.toast), `165,000 formulas between fenced blocks: a bounded number is drawn (${formulas}), and it says so ("${r.toast}")`)
  await blank()
  await pasteOnCanvas(('```\nx\n```\n' + 'word word word word word word word word word word \n'.repeat(38)).repeat(500))
  const codes = await p.evaluate(() => window.bento.doc.slides[0].elements.filter((e) => e.type === 'code').length)
  r = await last()
  ok(codes === 500 && !/only/.test(r.toast), `a megabyte of prose between them is pasted whole (${codes}, "${r.toast}")`)

  ok(errors.length === 0, `no page errors ${errors.join('; ')}`)
} finally {
  await browser.close()
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
