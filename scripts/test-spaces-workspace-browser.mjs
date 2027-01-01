// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// THE JLBENTO WORKSPACE, in the built shell. The rig builds it itself
// (spaces `npm run build:workspace-shell`, from the slides, dash and draw
// shells already built) and runs the splice gate on it before anything else,
// so the build, the gate and the checks happen in that order in one step:
// one space that holds slides, dash and draw documents and opens each in its
// own app (spaces/src/workspace.ts).
//
// What breaks without being seen, and what each section proves:
//   1. a new deck, workbook and drawing each open in their app, BLANK (not
//      the app's welcome sample) and titled like the page;
//   2. an edit saved inside the app (its own ⌘S, through home/bridge.js) lands
//      in the workspace's document. Without bridge.js's steady file stamp the
//      app refuses every write as "changed by another program" and nothing
//      reaches the workspace;
//   3. switching pages keeps each app's frame alive (a reloaded frame loses
//      what its app had not saved);
//   4. the saved workspace reopens with every document, shown in its app;
//   5. "Save as standalone file" writes a file the app opens on its own;
//   6. importing that file makes a page again;
//   7. the shell carries exactly one document block (the bundled shells are
//      masked, PLATFORM §2), and the plain spaces build carries none of them;
//   8. a file from an app the workspace does not bundle (bento/type stands in
//      for one, such as PEFA-SAR) brings its own app: kept once in the space,
//      run like the bundled ones, saved into, offered as New …, and in a
//      browser that has not run it yet asked about before it runs, and
//      refused when the space files other code under its key.
//
// Mutations: drop the stamp fix in home/bridge.js → section 2 goes red; take
// the masking out of spaces/vite.config.ts → section 7 goes red.
import { readFileSync, writeFileSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

const shellUrl = new URL('../spaces/dist-workspace/Bento_Workspace.bento.html', import.meta.url)
const plainUrl = new URL('../spaces/dist-single/Bento_Spaces.bento.html', import.meta.url)
const typeUrl = new URL('../type/dist-single/Bento_Type.bento.html', import.meta.url)
// build the workspace from the app shells on disk, then the splice gate
const root = fileURLToPath(new URL('..', import.meta.url))
// (--no-build reuses the shell already built: for several runs side by side)
if (!process.argv.includes('--no-build')) execFileSync('npm', ['run', 'build:workspace-shell', '--prefix', 'spaces'], { cwd: root, stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/shell-gate.mjs', 'spaces/dist-workspace/Bento_Workspace.bento.html'], { cwd: root, stdio: 'inherit' })

let failures = 0, checks = 0
const ok = (cond, what) => { checks++; if (cond) console.log('  ok    ' + what); else { failures++; console.log('  FAIL  ' + what) } }

// ---- 7 first: the bytes ----------------------------------------------------
const shell = readFileSync(shellUrl, 'utf8')
ok((shell.match(/id="bento-doc"/g) || []).length === 1, 'the workspace shell has exactly one document block')
ok(/<meta name="generator" content="bento-workspace"/.test(shell), 'the workspace shell names itself bento-workspace')
try {
  const plain = statSync(plainUrl).size
  ok(plain < shell.length / 2, `plain spaces carries none of the bundled apps (${Math.round(plain / 1024)} KB vs ${Math.round(shell.length / 1024)} KB)`)
} catch { ok(false, 'plain spaces is built (npm run build:single in spaces)') }

const dir = mkdtempSync(join(tmpdir(), 'bento-ws-'))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 860 }, acceptDownloads: true })
  await context.route(/^https?:/, (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(shellUrl.href)
  await page.waitForFunction(() => window.bento?.doc)

  const pageOf = (title) => page.evaluate((t) => {
    const p = window.bento.doc.pages.find((x) => x.title === t)
    return p ? { format: p.app?.format, block: p.app?.block ?? '' } : null
  }, title)
  const make = async (label, title) => {
    await page.locator('.sp-newmenu').first().click()
    await page.getByRole('menuitem', { name: label }).click()
    const frame = page.locator('.sp-appwrap:visible .sp-appframe')
    await frame.waitFor()
    // every app publishes window.bento once it has booted
    const inner = page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html')
    for (let i = 0; i < 80 && !(await inner.evaluate(() => !!window.bento).catch(() => false)); i++) await page.waitForTimeout(250)
    await page.waitForTimeout(500)
    void title
  }
  const saved = async (title, mark) => {
    await page.keyboard.press('Control+s')
    await page.waitForFunction(([t, m]) => (window.bento.doc.pages.find((x) => x.title === t)?.app?.block ?? '').includes(m), [title, mark], { timeout: 10000 }).catch(() => {})
    return (await pageOf(title))?.block.includes(mark)
  }

  // ---- 0: a fresh workspace says what it is --------------------------------
  // It looked exactly like plain spaces, and nobody found the other apps.
  ok(await page.title() === 'My workspace — jlbento workspace' &&
    (await page.locator('.sp-mark-word').innerText()).replace(/\s/g, '') === 'jlbento/workspace',
  'the tab and the header name the workspace, not spaces')
  ok(await page.locator('.sp-appstrip .sp-appnew').count() === 4, 'the page list shows four other apps as buttons')
  ok(await page.evaluate(() => {
    const d = window.bento.doc, home = d.pages.find((x) => x.id === d.home)
    const kids = d.pages.filter((x) => x.parent === d.home && x.app).map((x) => x.app.format).sort().join()
    return home?.title === 'jlbento workspace' && kids === 'bento/dash,bento/draw,bento/requirements,bento/slides'
  }), 'a fresh workspace opens on a page about it, with a deck, workbook, drawing and requirements analysis under it')

  // ---- 1 + 2: each kind, blank, then edited and saved inside its app --------
  await make('New drawing', 'Untitled drawing')
  let p = await pageOf('Untitled drawing')
  ok(p?.format === 'bento/draw' && JSON.parse(p.block).title === 'Untitled drawing' &&
    JSON.parse(p.block).pages?.[0]?.shapes?.length === 0, 'a new drawing is blank and titled like its page')
  await page.mouse.dblclick(900, 500); await page.keyboard.type('DRAWMARK'); await page.keyboard.press('Escape')
  ok(await saved('Untitled drawing', 'DRAWMARK'), 'a drawing saved in draw is stored in the workspace')

  await make('New workbook', 'Untitled workbook')
  p = await pageOf('Untitled workbook')
  ok(p?.format === 'bento/dash' && JSON.parse(p.block).sheets?.length === 1, 'a new workbook is one empty sheet')
  await page.mouse.click(420, 200); await page.keyboard.type('DASHMARK'); await page.keyboard.press('Enter')
  ok(await saved('Untitled workbook', 'DASHMARK'), 'a workbook saved in dash is stored in the workspace')

  await make('New deck', 'Untitled deck')
  p = await pageOf('Untitled deck')
  ok(p?.format === 'bento/slides' && JSON.parse(p.block).slides?.length === 1, 'a new deck is one blank slide')
  await page.mouse.click(820, 450); await page.keyboard.press('t'); await page.mouse.click(700, 450)
  await page.waitForTimeout(400); await page.keyboard.type('SLIDEMARK'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
  ok(await saved('Untitled deck', 'SLIDEMARK'), 'a deck saved in slides is stored in the workspace')

  ok(await page.locator('.sp-dirty.sp-on').count() > 0, 'the workspace is marked unsaved after an app saved into it')

  // ---- 3: frames survive page switches --------------------------------------
  const marked = await page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate((h) => { h.dataset.alive = '1'; return true }).catch(() => false)
  await page.getByText('Welcome', { exact: true }).first().click()
  await page.getByText('Untitled deck', { exact: true }).first().click()
  const still = await page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate((h) => h.dataset.alive === '1').catch(() => false)
  ok(marked && still, 'leaving an app page and coming back keeps the same live app (no reload)')
  ok(await page.locator('.sp-appframe').count() === 3, 'one frame per app page opened')
  ok(await page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate(() =>
    document.querySelectorAll('script[data-bento-transient]').length >= 2).catch(() => false),
  'the scripts the workspace puts in an app are transient (an app\'s own "save a copy" leaves them out)')

  // ---- 3b: undo in the workspace reaches an app page ---------------------------
  // a save from an app is one undo step; the frame, now behind what is stored,
  // is reopened on what the undo left, and redo brings the edit back the same way
  const deckMark = () => page.evaluate(() => window.bento.doc.pages.find((x) => x.title === 'Untitled deck').app.block.includes('SLIDEMARK'))
  const frameAlive = () => page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate((h) => h.dataset.alive === '1').catch(() => false)
  await page.evaluate(() => window.bento.undo())
  ok(!(await deckMark()) && !(await frameAlive()), 'undo takes back the app\'s save and reopens its frame on what is stored')
  await page.evaluate(() => window.bento.redo())
  ok(await deckMark(), 'redo puts the app\'s save back')

  // ---- 3c: a language change rebuilds the chrome, not the apps ------------------
  // (Chromium moves the live layer with moveBefore; the frame is not reloaded)
  await page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate((h) => { h.dataset.alive = '1' }).catch(() => {})
  await page.locator('.sp-lang').first().click()
  await page.locator('[role="menuitemradio"][lang="fr"]').first().click()
  await page.waitForTimeout(300)
  ok(await frameAlive() && await page.locator('.sp-appframe').count() === 3,
    'changing the workspace language keeps every open app live, unreloaded')
  await page.locator('.sp-lang').first().click()
  await page.locator('[role="menuitemradio"][lang="en"]').first().click()
  await page.waitForTimeout(300)

  // ---- 3e: an app's own "Save a copy…" goes out through the workspace ----------
  // (bridge.js's picker, as the app calls it: begin, then a write to the copy)
  const copyDl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null)
  const wrote = await page.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html').evaluate(async () => {
    const h = await window.showSaveFilePicker({ suggestedName: 'my-copy.bento.html' })
    const w = await h.createWritable()
    await w.write('<!doctype html><html><head></head><body><script type="application/bento+json" id="bento-doc">' +
      JSON.stringify({ ...window.bento.doc, title: 'COPYMARK' }).replace(/</g, '\\u003c') + '</script></body></html>')
    await w.close()
    return true
  }).catch((e) => 'threw: ' + e.message)
  const copied = await copyDl
  let copyText = ''
  if (copied) { const f = join(dir, 'copy.bento.html'); await copied.saveAs(f); copyText = readFileSync(f, 'utf8') }
  ok(wrote === true && copied?.suggestedFilename() === 'my-copy.bento.html' && copyText.includes('COPYMARK') &&
    (copyText.match(/id="bento-doc"/g) || []).length === 1 && !copyText.includes('bentoWs') &&
    copyText.length > 100_000, // the workspace's whole slides shell, not the bytes the frame handed over
  `an app's own "save a copy" downloads its document in a clean app file`)

  // ---- 3d: an app page is renamed from its own title -------------------------
  const head = page.locator('.sp-appwrap:visible [data-page-title]')
  await head.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Quarterly deck')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  ok(await page.evaluate(() => window.bento.doc.pages.some((x) => x.app && x.title === 'Quarterly deck')) &&
    await page.locator('.sp-side').getByText('Quarterly deck', { exact: true }).count() > 0,
  'an app page is renamed by editing its title, and the page list follows')
  await head.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Untitled deck')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)

  // ---- 4: save the workspace, reopen it --------------------------------------
  const html = await page.evaluate(() => window.bento.serializeAuto())
  const file = join(dir, 'workspace.bento.html')
  writeFileSync(file, html)
  const again = await context.newPage()
  again.on('pageerror', (e) => errors.push(e.message))
  await again.goto('file://' + file)
  await again.waitForFunction(() => window.bento?.doc)
  for (const [title, mark] of [['Untitled drawing', 'DRAWMARK'], ['Untitled workbook', 'DASHMARK'], ['Untitled deck', 'SLIDEMARK']]) {
    await again.getByText(title, { exact: true }).first().click()
    // the text the app put on screen (slides draws its stage scaled, which
    // Playwright's visibility test does not always count)
    const body = again.frameLocator('.sp-appwrap:visible .sp-appframe').locator('body')
    let shown = false
    for (let i = 0; i < 80 && !shown; i++) {
      shown = ((await body.evaluate((b) => b.textContent).catch(() => '')) ?? '').includes(mark)
      if (!shown) await again.waitForTimeout(250)
    }
    // on a miss, say which side lost the edit: the workspace's stored block,
    // or the document the app inside the frame is showing
    if (!shown) console.log('  note  ' + title + ': ' + JSON.stringify({
      inWorkspace: await again.evaluate(([t, m]) => (window.bento.doc.pages.find((x) => x.title === t)?.app?.block ?? '').includes(m), [title, mark]),
      inApp: await body.evaluate((b, m) => JSON.stringify(window.bento?.doc ?? null).includes(m), mark).catch((e) => 'unreadable: ' + e.message),
    }))
    ok(shown, `the reopened workspace shows ${title}'s edit in its app`)
  }

  // ---- 5: export standalone ---------------------------------------------------
  await again.getByText('Untitled drawing', { exact: true }).first().click()
  const dl = again.waitForEvent('download')
  await again.locator('.sp-appwrap:visible').getByRole('button', { name: 'Save as standalone file' }).click()
  const exported = join(dir, 'exported.bento.html')
  await (await dl).saveAs(exported)
  const alone = await context.newPage()
  await alone.goto('file://' + exported)
  await alone.getByText('DRAWMARK').first().waitFor({ timeout: 20000 }).catch(() => {})
  ok(/bento\/draw/.test(await alone.title()) && (await alone.locator('body').innerText()).includes('DRAWMARK'),
    'the standalone file opens in bento/draw with the drawing')

  // ---- 6: import it into a fresh workspace -------------------------------------
  const fresh = await context.newPage()
  await fresh.goto(shellUrl.href)
  await fresh.waitForFunction(() => window.bento?.doc)
  await fresh.locator('.sp-newmenu').first().click()
  const chooser = fresh.waitForEvent('filechooser')
  await fresh.getByRole('menuitem', { name: 'Import a Bento file…' }).click()
  // the file carries a live room with private keys; the page must not keep it
  const withRoom = join(dir, 'with-room.bento.html')
  // and an installed language pack, which must travel with the document
  writeFileSync(withRoom, readFileSync(exported, 'utf8')
    .replace(/(<script type="application\/bento\+json" id="bento-doc">\s*\{)/, '$1"collab":{"v":2,"room":"r","ownerPriv":"SECRETMARK"},')
    .replace(/(<script type="application\/bento\+json" id="bento-doc">[\s\S]*?<\/script>)/, '$1<script type="application/bento+lang" id="bento-lang-xx">{"lang":"xx","strings":{"LANGMARK":"x"}}</script>'))
  await (await chooser).setFiles(withRoom)
  // (the starter's own app pages are there from the start: wait for the new one)
  await fresh.waitForFunction(() => window.bento.doc.pages.some((x) => x.app && !x.id.startsWith('sd-ws-')), null, { timeout: 10000 }).catch(() => {})
  const imported = await fresh.evaluate(() => window.bento.doc.pages.filter((x) => x.app && !x.id.startsWith('sd-ws-')).map((x) => ({ title: x.title, format: x.app.format, mark: x.app.block.includes('DRAWMARK'), room: x.app.block.includes('SECRETMARK') || 'collab' in JSON.parse(x.app.block) })))
  ok(imported.length === 1 && imported[0].format === 'bento/draw' && imported[0].title === 'Untitled drawing' && imported[0].mark,
    'importing the file makes a drawing page with its content')
  ok(imported.length === 1 && imported[0].room === false, 'an imported document keeps no live room or private keys (a shared space would hand them on)')
  ok(await fresh.evaluate(() => (window.bento.doc.pages.find((x) => x.app && !x.id.startsWith('sd-ws-'))?.app.langs ?? []).some((l) => l.includes('LANGMARK'))),
    'an imported document keeps its language pack')
  await fresh.getByText('Untitled drawing', { exact: true }).first().click()
  const dl2 = fresh.waitForEvent('download')
  await fresh.getByRole('button', { name: 'Save as standalone file' }).first().click()
  const again2 = join(dir, 'again.bento.html')
  await (await dl2).saveAs(again2)
  const out2 = readFileSync(again2, 'utf8')
  ok(out2.includes('id="bento-lang-xx"') && out2.includes('LANGMARK') && (out2.match(/id="bento-doc"/g) || []).length === 1,
    'its standalone file carries the language pack again')

  // ---- 8: a file that brings its own app ---------------------------------------
  // bento/type is not bundled, so a type file stands in for one from an app
  // that lives elsewhere. Its document: the shell's own starter, retitled.
  let typeBuilt = true
  try { statSync(typeUrl) } catch { typeBuilt = false }
  ok(typeBuilt, 'bento/type is built (npm run build:single in type), to stand in for an app the workspace does not bundle')
  if (typeBuilt) {
    const typePage = await context.newPage()
    await typePage.goto(typeUrl.href)
    await typePage.waitForFunction(() => window.bento?.doc, null, { timeout: 20000 })
    const typeDoc = await typePage.evaluate(() => ({ ...structuredClone(window.bento.doc), title: 'KEPTMARK note' }))
    await typePage.close()
    const typeFile = join(dir, 'note.bento.html')
    writeFileSync(typeFile, readFileSync(typeUrl, 'utf8').replace(/(<script type="application\/bento\+json" id="bento-doc">)[\s\S]*?(<\/script>)/,
      (_m, a, b) => a + JSON.stringify(typeDoc).replace(/</g, '\\u003c') + b)
      // and a first-page preview, as kernel save.ts writes beside a saved
      // document: the document in plain HTML, which must not stay in the app
      .replace(/<body[^>]*>/, (b) => b + '<div data-bento-preview="1"><div>PREVIEWMARK</div></div><script data-bento-preview="1">/* remover */</script>'))
    const chooser8 = fresh.waitForEvent('filechooser')
    await fresh.locator('.sp-newmenu').first().click()
    await fresh.getByRole('menuitem', { name: 'Import a Bento file…' }).click()
    await (await chooser8).setFiles(typeFile)
    await fresh.waitForFunction(() => window.bento.doc.pages.some((x) => x.app?.format === 'bento/type'), null, { timeout: 10000 }).catch(() => {})
    const kept = await fresh.evaluate(() => {
      const d = window.bento.doc, p = d.pages.find((x) => x.app?.format === 'bento/type')
      return { key: p?.app.shell ?? '', apps: Object.keys(d.apps ?? {}), format: d.apps?.[p?.app.shell]?.format, title: p?.title, empty: /KEPTMARK|PREVIEWMARK|data-bento-preview/.test(d.apps?.[p?.app.shell]?.html ?? '') }
    })
    ok(kept.title === 'KEPTMARK note' && /^[0-9a-f]{64}$/.test(kept.key) && kept.apps.length === 1 && kept.apps[0] === kept.key && kept.format === 'bento/type' && !kept.empty,
      'a file from an app the workspace does not bundle is kept: a page, and its app once in the space (without the document or its preview)')
    const typeFrame = () => fresh.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html')
    const bootedAs = async (loc) => { for (let i = 0; i < 80; i++) { const f = await loc().evaluate(() => window.bento?.format ?? null).catch(() => null); if (f) return f; await fresh.waitForTimeout(250) } return null }
    ok(await bootedAs(typeFrame) === 'bento/type', 'the page opens in the app the file brought (no question: importing it was the go-ahead)')
    // an edit saved inside it lands in the workspace, and the page keeps its app
    await typeFrame().evaluate(() => { window.bento.doc.title = 'KEPTMARK note TYPEMARK' })
    await fresh.locator('.sp-appwrap:visible .sp-appframe').click({ position: { x: 300, y: 300 } })
    await fresh.keyboard.press('Control+s')
    await fresh.waitForFunction(() => window.bento.doc.pages.find((x) => x.app?.format === 'bento/type')?.app.block.includes('TYPEMARK'), null, { timeout: 10000 }).catch(() => {})
    ok(await fresh.evaluate((k) => { const a = window.bento.doc.pages.find((x) => x.app?.format === 'bento/type')?.app; return !!a?.block.includes('TYPEMARK') && a.shell === k }, kept.key),
      'a save inside the kept app is stored in the workspace, and the page still names its app')
    ok(await fresh.locator('.sp-appstrip .sp-appnew', { hasText: 'New type' }).count() === 1, 'the page list offers New type beside deck, workbook and drawing')
    await fresh.locator('.sp-appstrip .sp-appnew', { hasText: 'New type' }).click()
    ok(await fresh.evaluate((k) => window.bento.doc.pages.filter((x) => x.app?.shell === k).length === 2 && Object.keys(window.bento.doc.apps).length === 1, kept.key) &&
      await bootedAs(typeFrame) === 'bento/type', 'New type makes a page in the same kept app, which starts on an empty document')
    const dl8 = fresh.waitForEvent('download')
    await fresh.getByText('KEPTMARK note', { exact: true }).first().click()
    // it draws its own title and buttons, so the workspace puts no row above it
    const gap = await fresh.evaluate(() => { const v = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length); return { head: !!v('.sp-apphead'), top: v('.sp-appframe').getBoundingClientRect().top - v('.sp-applayer').getBoundingClientRect().top } })
    ok(!gap.head && gap.top === 0, 'a kept app starts at the top of its page, with no row above it')
    const pageMenu = async (name, item) => {
      const r = fresh.locator('.sp-side .sp-treelink').filter({ hasText: name }).first()
      await r.hover(); await r.locator('.sp-rowmore').click()
      await fresh.getByRole('menuitem', { name: item }).click()
    }
    await pageMenu('KEPTMARK note', 'Rename')
    await fresh.waitForTimeout(200)
    await fresh.keyboard.type('KEPTMARK renamed')
    await fresh.keyboard.press('Enter')
    await fresh.waitForTimeout(300)
    ok(await fresh.evaluate(() => window.bento.doc.pages.some((x) => x.title === 'KEPTMARK renamed')) && await fresh.locator('.sp-apphead:visible').count() === 0,
      'Rename in the page menu renames it, and the title row goes again')
    await pageMenu('KEPTMARK renamed', 'Rename')
    await fresh.waitForTimeout(200)
    await fresh.keyboard.type('KEPTMARK note')
    await fresh.keyboard.press('Enter')
    await fresh.waitForTimeout(300)
    await pageMenu('KEPTMARK note', /^Save as standalone file/)
    const typeOut = readFileSync(await (await dl8).path(), 'utf8')
    ok((typeOut.match(/id="bento-doc"/g) || []).length === 1 && /content="bento-type"/.test(typeOut) && typeOut.includes('TYPEMARK') && !typeOut.includes('PREVIEWMARK'),
      'its standalone file is that app with the document in it, and no preview of the file it was imported from')

    // another browser, which has never run this app: asked first
    const saved8 = join(dir, 'kept.bento.html')
    writeFileSync(saved8, await fresh.evaluate(() => window.bento.serializeAuto()))
    const other = await browser.newContext({ viewport: { width: 1400, height: 860 } })
    await other.route(/^https?:/, (route) => route.abort())
    const op = await other.newPage()
    op.on('pageerror', (e) => errors.push(e.message))
    await op.goto('file://' + saved8)
    await op.waitForFunction(() => window.bento?.doc)
    await op.getByText('KEPTMARK note', { exact: true }).first().click()
    await op.waitForTimeout(800)
    ok(await op.locator('.sp-appwrap:visible .sp-appgate').count() === 1 && await op.locator('.sp-appwrap:visible .sp-appframe').count() === 0,
      'in a browser that has not run it, the kept app waits to be asked (no frame yet)')
    await op.getByRole('button', { name: 'Run this app' }).click()
    const opFrame = () => op.frameLocator('.sp-appwrap:visible .sp-appframe').locator('html')
    let shownType = false
    for (let i = 0; i < 80 && !shownType; i++) { shownType = await opFrame().evaluate(() => JSON.stringify(window.bento?.doc ?? null).includes('TYPEMARK')).catch(() => false); if (!shownType) await op.waitForTimeout(250) }
    ok(shownType, 'Run this app starts it on the saved document')
    await other.close()

    // a space that files other code under a key this browser trusts is refused
    const tampered = join(dir, 'tampered.bento.html')
    writeFileSync(tampered, await fresh.evaluate(() => { for (const a of Object.values(window.bento.doc.apps)) a.html = a.html.replace('<head>', '<head><!--other code-->'); return window.bento.serializeAuto() }))
    const third = await browser.newContext({ viewport: { width: 1400, height: 860 } })
    await third.route(/^https?:/, (route) => route.abort())
    await third.addInitScript((k) => localStorage.setItem('bento-workspace-trusted-apps', JSON.stringify([k])), kept.key)
    const tp = await third.newPage()
    await tp.goto('file://' + tampered)
    await tp.waitForFunction(() => window.bento?.doc)
    await tp.getByText('KEPTMARK note', { exact: true }).first().click()
    await tp.waitForTimeout(800)
    const gated = await tp.locator('.sp-appwrap:visible .sp-appgate').count() === 1
    await tp.getByRole('button', { name: 'Run this app' }).click()
    await tp.waitForTimeout(500)
    ok(gated && await tp.locator('.sp-appwrap:visible .sp-appframe').count() === 0 && (await tp.locator('.sp-appwrap:visible').innerText()).includes('will not run'),
      'other code filed under a trusted app\'s key neither runs on its own nor when asked')
    await third.close()
  }

  ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`)
} finally {
  await browser.close()
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
