// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// THE WORKSPACE'S SAVE AND CLOSE, with work still inside its open apps.
//
// An app page runs its app in a frame, and what is typed there reaches the
// workspace only when the app saves. The workspace used to write its file
// without asking: it said "Saved" and cleared the dot over a file that lacked
// the edit on screen. It also closed without a word, and with a password (so
// no recovery copy) that work was gone. What each section proves:
//   1. for each bundled app: an edit made in the app turns the workspace's dot
//      on, and one Save of the workspace puts it in the file;
//   2. the same for an app on a page that is no longer in view, for a file's
//      own app (bento/type stands in for one), and for "Save as standalone";
//   3. an app that will not save is named, and the dot stays on;
//   4. closing asks first while anything is unsaved, password or not, and
//      asks nothing once it is saved;
//   3b. the same is said where the browser cannot save in place, and of a
//      stuck app that came with a file; an app that is gone does not hold up
//      a save, and saving during a slideshow opens no speaker window;
//   5. a whole document crosses between an app and the workspace as a Blob,
//      never as text. As text a 141 MB deck ran the tab out of memory.
//
// Needs the slides, dash, draw and type single files. Builds the workspace
// shell itself unless --no-build. --shell=<file> runs another build.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

const root = fileURLToPath(new URL('..', import.meta.url))
const other = process.argv.find((a) => a.startsWith('--shell='))?.slice(8)
if (!other && !process.argv.includes('--no-build')) execFileSync('npm', ['run', 'build:workspace-shell', '--prefix', 'spaces'], { cwd: root, stdio: 'inherit' })
const url = other ? 'file://' + other : new URL('../spaces/dist-workspace/Bento_Workspace.bento.html', import.meta.url).href
const typeFile = fileURLToPath(new URL('../type/dist-single/Bento_Type.bento.html', import.meta.url))

let failures = 0, checks = 0
const ok = (cond, what) => { checks++; if (cond) console.log('  ok    ' + what); else { failures++; console.log('  FAIL  ' + what) } }
const DOC = /<script type="application\/bento\+json" id="bento-doc">([\s\S]*?)<\/script>/

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
/** a workspace whose file is kept in memory */
async function open(pageUrl = url, inPlace = true) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, acceptDownloads: true })
  await ctx.route(/^https?:/, (r) => r.abort())
  await ctx.addInitScript((inPlace) => {
    if (window !== top) return
    if (!inPlace) { delete window.showSaveFilePicker; return }
    window.__file = ''; window.__writes = 0
    window.showSaveFilePicker = async () => ({
      name: 'w.bento.html',
      queryPermission: async () => 'granted', requestPermission: async () => 'granted',
      getFile: async () => new File([window.__file], 'w.bento.html', { lastModified: window.__writes }),
      createWritable: async () => {
        const parts = []
        return {
          write: async (d) => { parts.push(typeof d === 'string' ? d : await d.text()) },
          abort: async () => {}, close: async () => { window.__file = parts.join(''); window.__writes++ },
        }
      },
    })
  }, inPlace)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20000)
  page.asked = 0
  page.on('dialog', (d) => { if (d.type() === 'beforeunload') page.asked++; void d.accept() })
  await page.goto(pageUrl)
  await page.waitForFunction(() => window.bento?.doc)
  return page
}
const inner = (page) => page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html')
const show = async (page, title) => {
  await page.locator('.sp-side').getByText(title, { exact: true }).first().click()
  await page.locator('.sp-appwrap:visible .sp-appframe').waitFor()
  for (let i = 0; i < 100 && !(await inner(page).evaluate(() => !!window.bento?.doc).catch(() => false)); i++) await page.waitForTimeout(100)
  await page.waitForTimeout(400)
}
const type = {
  'A drawing': async (page, mark) => { await page.mouse.dblclick(900, 500); await page.keyboard.type(mark); await page.keyboard.press('Escape') },
  'A workbook': async (page, mark) => { await page.mouse.click(420, 200); await page.keyboard.type(mark); await page.keyboard.press('Enter') },
  'A deck': async (page, mark) => {
    await page.mouse.click(820, 450); await page.keyboard.press('t'); await page.mouse.click(700, 450)
    await page.waitForTimeout(400); await page.keyboard.type(mark); await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
  },
}
const dot = (page) => page.locator('.sp-dirty.sp-on').count().then((n) => n > 0)
const dotSoon = async (page) => { for (let i = 0; i < 20; i++) { if (await dot(page)) return true; await page.waitForTimeout(100) } return false }
/** the workspace's own Save button; what its file then holds */
const save = async (page) => {
  const n = await page.evaluate(() => window.__writes)
  await page.locator('.sp-dirty').locator('xpath=..').click()
  await page.waitForFunction((n) => window.__writes > n, n, { timeout: 40000 })
  await page.waitForTimeout(250)
  return page.evaluate(() => window.__file)
}
/** The block of the page called `title` in a saved workspace. */
const blockIn = (html, title) => JSON.parse(DOC.exec(html)[1]).pages.find((p) => p.title === title)?.app?.block ?? ''
const holds = (page, mark) => inner(page).evaluate((_h, m) => JSON.stringify(window.bento.doc).includes(m), mark)

/** 1, one app: edit, dot, Save, file. */
async function each(title) {
  const page = await open(), mark = 'MARK' + title.slice(2).toUpperCase()
  await show(page, title)
  ok(!(await dot(page)), `${title}: opening it leaves the workspace saved`)
  await type[title](page, mark)
  const on = await dotSoon(page), inApp = await holds(page, mark)
  ok(on && inApp, `${title}: an edit inside the app turns on the workspace's unsaved dot`)
  const html = await save(page)
  ok(blockIn(html, title).includes(mark), `${title}: one Save of the workspace writes that edit to the file`)
  await page.waitForTimeout(900)
  ok(!(await dot(page)), `${title}: and only then is the dot off`)
  await page.context().close()
}

async function elsewhere() {
  const page = await open()
  await show(page, 'A drawing')
  await type['A drawing'](page, 'HIDDENMARK')
  await page.locator('.sp-side').getByText('Welcome', { exact: true }).first().click()
  const html = await save(page)
  ok(blockIn(html, 'A drawing').includes('HIDDENMARK'), 'an app on a page no longer in view is saved too')
  await show(page, 'A drawing')
  await type['A drawing'](page, 'ALONEMARK')
  const dl = page.waitForEvent('download')
  await page.locator('.sp-appwrap:visible').getByRole('button', { name: 'Save as standalone file' }).click()
  ok(readFileSync(await (await dl).path(), 'utf8').includes('ALONEMARK'), '"Save as standalone file" holds the edit just made')

  // 3: an app that will not take ⌘S (it is presenting, say)
  await inner(page).evaluate(() => { addEventListener('keydown', (e) => { if (e.key === 's') e.stopImmediatePropagation() }, true) })
  await type['A drawing'](page, 'STUCKMARK')
  const t = Date.now(), stuck = await save(page)
  ok(!blockIn(stuck, 'A drawing').includes('STUCKMARK') && Date.now() - t < 5000 &&
    /A drawing/.test(await page.locator('.sp-notice').innerText().catch(() => '')) && await dot(page),
  'an app that does not save is named in a notice at once, and the workspace stays marked unsaved')
  await page.context().close()
}

/** 2, a file's own app. */
async function kept() {
  // type's own start document, written into its file as a save would
  const src = await open('file://' + typeFile)
  const doc = JSON.stringify(await src.evaluate(() => window.bento.doc)).replace(/</g, '\\u003c')
  await src.context().close()
  const file = readFileSync(typeFile, 'utf8').replace(/(id="bento-doc">)[\s\S]*?(<\/script>)/, (_m, a, b) => a + doc + b)
  const page = await open()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.sp-newmenu').first().click()
  await page.getByRole('menuitem', { name: 'Import a Bento file' }).click()
  await (await chooser).setFiles({ name: 'note.bento.html', mimeType: 'text/html', buffer: Buffer.from(file) })
  for (let i = 0; i < 100 && !(await inner(page).evaluate(() => !!window.bento?.doc, null, { timeout: 2000 }).catch(() => false)); i++) await page.waitForTimeout(100)
  await page.waitForTimeout(500)
  await page.mouse.click(700, 500)
  await page.keyboard.type('TYPEMARK')
  const html = await save(page)
  ok(JSON.parse(DOC.exec(html)[1]).pages.some((p) => p.app?.format === 'bento/type' && p.app.block.includes('TYPEMARK')),
    'an app that came with a file is saved by the workspace too')
  // stuck: it never answers, nor hands anything over
  await page.mouse.click(700, 500)
  await page.keyboard.type('DEAFMARK')
  await inner(page).evaluate(() => { window.setTimeout = () => 0; window.__bentoTrayNative.postMessage = () => {} })
  const deaf = await save(page)
  ok(!deaf.includes('DEAFMARK') && await dot(page) && /Not included/.test(await page.locator('.sp-notice').innerText().catch(() => '')),
    'an app with a file that does not answer is taken to hold work: named, and never "Saved"')
  const t = Date.now()
  await save(page)
  ok(Date.now() - t < 4000 && await dot(page), `and the next save does not wait for it as long (${Date.now() - t} ms)`)
  await page.context().close()
}

async function noFilePicker() {
  const page = await open(url, false)
  await show(page, 'A drawing')
  await inner(page).evaluate(() => { addEventListener('keydown', (e) => { if (e.key === 's') e.stopImmediatePropagation() }, true) })
  await type['A drawing'](page, 'STUCKMARK')
  const dl = page.waitForEvent('download')
  await page.locator('.sp-dirty').locator('xpath=..').click()
  await dl
  await page.waitForTimeout(300)
  ok(/A drawing/.test(await page.locator('.sp-notice').innerText().catch(() => '')) && await dot(page),
    'where a save is a download, an app left out of it is named as well')
  await page.context().close()
}
async function gone() {
  const page = await open()
  await show(page, 'A drawing')
  await inner(page).evaluate(() => { location.href = 'about:blank' }).catch(() => {})
  await page.waitForTimeout(500)
  const t = Date.now()
  await save(page)
  ok(Date.now() - t < 3000, `an app that has left its frame does not hold up a save (${Date.now() - t} ms)`)
  await page.context().close()
}
async function presenting() {
  const page = await open()
  await show(page, 'A deck')
  await type['A deck'](page, 'SHOWMARK')
  let popups = 0
  page.on('popup', () => popups++)
  await page.keyboard.press('F5')
  await page.waitForTimeout(400)
  const html = await save(page)
  ok(popups === 0 && blockIn(html, 'A deck').includes('SHOWMARK'), `saving during a slideshow opens no window (${popups}) and holds the edit`)
  await page.context().close()
}

const closing = async (page) => { page.asked = 0; await page.close({ runBeforeUnload: true }); await new Promise((r) => setTimeout(r, 700)); return page.asked }
const note = async (page) => {
  await page.locator('.sp-side').getByText('Welcome', { exact: true }).first().click()
  await page.locator('[contenteditable="true"][data-block], .sp-main [contenteditable="true"]').last().click()
  await page.keyboard.type('NOTEMARK')
}
async function closes() {
  let page = await open()
  await page.mouse.click(700, 400) // browsers ask only on a page that was used
  ok(await closing(page) === 0, 'closing an unchanged workspace asks nothing')
  page = await open()
  await note(page)
  ok(await closing(page) > 0, 'closing with an unsaved note asks first')
  page = await open()
  await page.locator('.sp-side').getByText('Welcome', { exact: true }).first().click()
  await note(page)
  await save(page)
  ok(await closing(page) === 0, 'closing after a save asks nothing')
}
async function closesSealed() {
  const page = await open()
  await page.locator('.sp-savemenu').click()
  await page.getByText('Encrypt with password…', { exact: true }).click()
  const pw = page.locator('input[type=password]')
  await pw.nth(0).fill('pass'); await pw.nth(1).fill('pass'); await pw.nth(1).press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('input[type=password]').length === 0)
  ok(/bento\/enc/.test(DOC.exec(await save(page))[1]), 'the workspace is saved with a password')
  await show(page, 'A drawing')
  await type['A drawing'](page, 'SEALEDMARK')
  await page.keyboard.press('Control+s') // draw's own save: its guard stands down
  await page.waitForFunction(() => window.bento.doc.pages.find((p) => p.title === 'A drawing').app.block.includes('SEALEDMARK'))
  await page.waitForTimeout(300)
  ok(await closing(page) > 0, 'closing a password-protected workspace asks first, once an app has saved into it and it is itself unsaved')
}

/** 5: what crosses, for a deck holding a 3 MB picture. */
async function crossing() {
  const page = await open()
  await page.evaluate(() => {
    const p = window.bento.doc.pages.find((x) => x.title === 'A deck'), d = JSON.parse(p.app.block)
    d.assets = { big: 'data:image/png;base64,' + 'A'.repeat(3e6) }
    d.collab = { room: 'r', ownerPriv: 'SECRETKEY' }
    d.slides[0].elements.push({ id: 'pic', type: 'image', x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, src: 'asset:big', fit: 'contain' })
    p.app.block = JSON.stringify(d).replace(/</g, '\\u003c')
    window.__long = 0; window.__blobs = 0
    addEventListener('message', (e) => {
      const m = e.data?.m, texts = [m, m?.text]
      for (const x of texts) if (typeof x === 'string') window.__long = Math.max(window.__long, x.length)
      if (m?.blob instanceof Blob) window.__blobs++
    })
  })
  await show(page, 'A deck')
  await type['A deck'](page, 'BLOBMARK')
  const block = blockIn(await save(page), 'A deck')
  const { long, blobs } = await page.evaluate(() => ({ long: window.__long, blobs: window.__blobs }))
  ok(block.includes('BLOBMARK') && block.length > 3e6 && !block.includes('SECRETKEY'), 'a deck with a large picture is saved whole, without its live-session keys')
  ok(blobs > 0 && long < 1e5, `the document crossed as a Blob (${blobs}), never as text (longest ${long})`)
  await page.context().close()
}

try {
  // two or three at a time: each is its own window on its own file
  const jobs = [() => each('A drawing'), () => each('A workbook'), () => each('A deck'), elsewhere, kept, closes, closesSealed, crossing, noFilePicker, gone, presenting]
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
  if (only) jobs.splice(0, jobs.length, ...jobs.filter((j) => j.name === only))
  const run = async () => { for (let j; (j = jobs.shift());) await j().catch((e) => ok(false, `${j.name || 'an app'} threw: ${String(e.message).split('\n').slice(0, 4).join(' | ')}`)) }
  await Promise.all([run(), run(), run()])
} finally { await browser.close() }
console.log(failures ? `\n${failures} of ${checks} checks FAILED` : `\nall ${checks} checks passed`)
process.exit(failures ? 1 : 0)
