// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The PROTECTED entry (bento.tdf slice A0) end to end in Chromium:
//
//   node scripts/test-protected-full-editor-browser.mjs
//   (build first: npm run build:protected --prefix slides)
//
// Serves slides/dist-protected/ the way the Forge host shim does, from
// http://127.0.0.1:<port>/ with a fake /bento-tdf/rpc behind the capability
// header, and drives the real page:
//
//   - the capability is read from #cap=… and stripped from the URL at once;
//     missing, malformed or refused, the page shows a fatal error and makes
//     no further request
//   - the ordinary editor mounts on the slide CANVAS (elements measured in
//     pixels, not read back from styles), a text element is edited, ⌘S and the
//     debounced autosave reach the host as commits, the status line tells the
//     truth (saving, saved, error with a same-operation retry, conflict)
//   - present starts, renders the slide, steps and exits
//   - a view receipt opens read-only: typing, Delete and ⌘S change nothing
//     and send no commit
//   - through all of that NO legacy path is reached: native IndexedDB,
//     localStorage/sessionStorage writes, fetch other than the RPC, XHR,
//     sockets, beacons, BroadcastChannel, file pickers, downloads, print,
//     clipboard writes, popups; no CSP violation, no page error; the server
//     sees only the page, its assets and the RPC
//   - positive control: each of those APIs, called on purpose, is refused by
//     the lockdown and reaches nothing native
//
// Synthetic host only: no Forge shim, broker, OpenTDF or confinement here.
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'

register('./lib/ts-resolve-hooks.mjs', import.meta.url)
const { newDoc } = await import('../slides/src/model.ts')
const { starterDoc } = await import('../slides/src/starterdeck.ts')

let checks = 0
let failures = 0
const ok = (cond, msg) => {
  checks++
  if (cond) console.log(`  ok    ${msg}`)
  else { failures++; console.log(`  FAIL  ${msg}`) }
}

const dist = fileURLToPath(new URL('../slides/dist-protected/', import.meta.url))
if (!existsSync(join(dist, 'index.html'))) {
  console.log('FAIL  slides/dist-protected/index.html is missing: run npm run build:protected --prefix slides first')
  process.exit(1)
}

const hex = (n) => randomBytes(n).toString('hex')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }

/** A fake host shim: the static directory plus the scoped RPC for ONE document. */
function shim({ doc, mode, token }) {
  const state = {
    revision: hex(16), json: JSON.stringify(doc), commits: [], rpc: [], other: [], denied: 0,
    next: 'commit', // 'commit' | 'error' | 'conflict'
    operations: [],
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    if (req.method === 'POST' && url.pathname === '/bento-tdf/rpc') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        const entry = { headers: req.headers, body }
        state.rpc.push(entry)
        if (req.headers['x-bento-capability'] !== token || req.headers['content-type'] !== 'application/json' || req.headers.cookie) {
          state.denied++
          res.writeHead(403).end()
          return
        }
        const { id, method, params } = JSON.parse(body)
        entry.method = method
        const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ id, result })) }
        if (method === 'open') return reply({ revision: state.revision, documentId: doc.docId, json: state.json, mode })
        if (method === 'close') return reply('closed')
        if (method === 'commit') {
          state.operations.push(params.operation)
          if (state.next === 'error') { res.writeHead(500).end(); return }
          if (state.next === 'conflict') return reply({ kind: 'conflict' })
          if (params.base !== state.revision) return reply({ kind: 'conflict' })
          state.revision = hex(16)
          state.json = params.json
          state.commits.push({ operation: params.operation, json: params.json })
          return reply({ kind: 'committed', revision: state.revision, operation: params.operation })
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, error: 'unknown method' }))
      })
      return
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    const file = normalize(join(dist, path))
    if (req.method !== 'GET' || !file.startsWith(dist) || !existsSync(file)) {
      state.other.push(`${req.method} ${url.pathname}`)
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    state, origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)),
  })))
}

// Installed before any page script: wraps the NATIVE APIs so a call that gets
// past the lockdown (or happens before it) is counted. The lockdown then
// layers itself over these wrappers, so its own allowed RPC fetch shows here.
function spies() {
  const hits = []
  window.__spy = { hits, csp: [] }
  const hit = (what) => hits.push(what)
  const wrapProto = (proto, key, what) => {
    const orig = proto?.[key]
    if (typeof orig !== 'function') return
    proto[key] = function (...args) { hit(what(args, this)); return orig.apply(this, args) }
  }
  wrapProto(globalThis.IDBFactory?.prototype, 'open', () => 'indexedDB.open')
  wrapProto(globalThis.IDBFactory?.prototype, 'deleteDatabase', () => 'indexedDB.deleteDatabase')
  wrapProto(Storage.prototype, 'setItem', () => 'storage.setItem')
  wrapProto(Storage.prototype, 'removeItem', () => 'storage.removeItem')
  wrapProto(Storage.prototype, 'clear', () => 'storage.clear')
  wrapProto(globalThis.CacheStorage?.prototype, 'open', () => 'caches.open')
  wrapProto(globalThis.StorageManager?.prototype, 'getDirectory', () => 'opfs')
  wrapProto(globalThis.StorageManager?.prototype, 'persist', () => 'storage.persist')
  wrapProto(XMLHttpRequest.prototype, 'open', () => 'xhr')
  wrapProto(Navigator.prototype, 'sendBeacon', () => 'sendBeacon')
  wrapProto(globalThis.Clipboard?.prototype, 'writeText', () => 'clipboard.writeText')
  wrapProto(globalThis.Clipboard?.prototype, 'write', () => 'clipboard.write')
  wrapProto(Document.prototype, 'execCommand', ([c]) => /^(copy|cut)$/i.test(c) ? `execCommand.${c}` : 'execCommand.other')
  wrapProto(HTMLElement.prototype, 'click', (_a, el) => el instanceof HTMLAnchorElement && (el.hasAttribute('download') || /^(blob|data):/.test(el.getAttribute('href') ?? '')) ? 'download' : 'click')
  const nativeFetch = window.fetch
  window.fetch = function (input, init = {}) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    hit(`fetch ${String(init.method ?? 'GET').toUpperCase()} ${url.origin === location.origin ? url.pathname : url.href}`)
    return nativeFetch.call(this, input, init)
  }
  for (const key of ['WebSocket', 'EventSource', 'BroadcastChannel', 'Worker', 'SharedWorker']) {
    const C = window[key]
    if (!C) continue
    window[key] = new Proxy(C, { construct(t, args) { hit(key); return Reflect.construct(t, args) } })
  }
  const open = window.open, print = window.print
  window.open = function (...a) { hit('window.open'); return open.apply(this, a) }
  window.print = function () { hit('print'); return print.call(this) }
  for (const key of ['showSaveFilePicker', 'showOpenFilePicker', 'showDirectoryPicker']) {
    window[key] = async () => { hit(key); throw new DOMException('test', 'AbortError') }
  }
  document.addEventListener('securitypolicyviolation', (e) => window.__spy.csp.push(`${e.violatedDirective} ${e.blockedURI}`))
}

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })

async function pageFor(origin, fragment, { viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({ viewport })
  await context.addInitScript(spies)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => void d.dismiss())
  await page.goto(`${origin}/${fragment}`)
  return { page, errors, context }
}
const spyHits = (page) => page.evaluate(() => window.__spy.hits.filter((h) => !h.startsWith('fetch POST /bento-tdf/rpc') && h !== 'click' && h !== 'execCommand.other'))
const blocked = (page) => page.evaluate(() => [...(window.__bentoProtectedBlocked ?? [])])
const csp = (page) => page.evaluate(() => window.__spy.csp)
const status = (page) => page.locator('#bento-protected-status').textContent()
/** Wait for the status line to match; reports a FAIL (and carries on) when it never does. */
const waitStatus = (page, re, timeout = 8000) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById('bento-protected-status')?.textContent ?? ''), re.source, { timeout })
  .then(() => true, async () => { ok(false, `the status line reads ${re} (it reads "${await status(page)}")`); return false })
const onlyPageAndRpc = (s) => s.other.length === 0

// ------------------------------------------------------------ capability
{
  const token = hex(32)
  const doc = newDoc()
  const host = await shim({ doc, mode: 'edit', token })
  console.log('capability')
  for (const [label, fragment] of [['missing', ''], ['malformed', '#cap=1234'], ['wrong key name', `#token=${token}`]]) {
    const { page, context } = await pageFor(host.origin, fragment)
    await page.waitForSelector('.bp-fatal', { timeout: 10000 })
    ok(await page.locator('.ed-root').count() === 0, `${label}: fatal error, no editor`)
    ok(await page.evaluate(() => location.hash) === '', `${label}: nothing left in the fragment`)
    await context.close()
  }
  ok(host.state.rpc.length === 0, 'missing or malformed capability: no RPC request at all')
  {
    const { page, context } = await pageFor(host.origin, `#cap=${hex(32)}`)
    await page.waitForSelector('.bp-fatal', { timeout: 10000 })
    // open is refused; the controller then asks the host to close the scope
    const methods = host.state.rpc.map((r) => JSON.parse(r.body).method)
    ok(host.state.denied === host.state.rpc.length && methods[0] === 'open' && methods.every((m) => m === 'open' || m === 'close') && methods.length <= 2,
      `a capability the host refuses: open (403), at most a close, then a fatal error (${methods.join(', ')})`)
    ok(await page.locator('.ed-root').count() === 0, 'refused capability: no editor')
    await context.close()
  }
  ok(await page0Banner(host.origin), 'the PLATFORM NOT VERIFIED banner is in the served page itself')
  await host.close()
}
async function page0Banner(origin) {
  const html = await (await fetch(`${origin}/`)).text()
  return /PLATFORM NOT VERIFIED/.test(html) && !/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)
    && /http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self';/.test(html)
}

// ------------------------------------------------------------ edit: canvas, save, autosave, present
{
  const token = hex(32)
  const doc = newDoc()
  doc.title = 'Protected deck'
  const text = (id, y, html) => ({ id, type: 'text', x: 120, y, w: 900, h: 110, rotation: 0, opacity: 1, html, fontSize: 40, color: '#1E2A3A', align: 'left' })
  doc.slides = [
    { id: 's1', background: '#FFFFFF', notes: 'note one', elements: [text('a', 80, 'Alpha heading'), text('b', 300, 'Beta body'),
      { id: 'r', type: 'shape', shape: 'rect', x: 120, y: 500, w: 400, h: 120, rotation: 0, opacity: 1, fill: '#F7A600' }] },
    { id: 's2', background: '#16273E', elements: [text('c', 200, 'Second slide')] },
  ]
  const host = await shim({ doc, mode: 'edit', token })
  console.log('edit mode')
  const { page, errors, context } = await pageFor(host.origin, `#cap=${token}`)
  await page.waitForSelector('.ed-stage-scale [data-el-id="a"]', { timeout: 20000 })
  ok(await page.evaluate(() => location.hash === '' && !location.href.includes('cap=')), 'the capability is stripped from the URL')
  ok(!(await page.evaluate(() => history.state)) && await page.evaluate(() => !document.URL.includes('#')), 'and from the current history entry')
  const rpc0 = host.state.rpc[0]
  ok(rpc0 && rpc0.headers['x-bento-capability'] === token && rpc0.headers['content-type'] === 'application/json' && !rpc0.headers.cookie,
    'the RPC carries the capability header, JSON and no cookie')
  ok(/^[a-f0-9]{32}$/.test(JSON.parse(rpc0.body).id) && JSON.parse(rpc0.body).method === 'open', 'the first request is a correlated open')

  // the canvas: real geometry and real pixels, not a style read-back
  const geo = await page.evaluate(() => [...document.querySelectorAll('.ed-stage-scale [data-el-id]')].map((n) => {
    const r = n.getBoundingClientRect(); return { id: n.getAttribute('data-el-id'), w: r.width, h: r.height }
  }))
  ok(['a', 'b', 'r'].every((id) => geo.some((g) => g.id === id && g.w > 50 && g.h > 20)), `the slide canvas renders its elements with real size (${geo.length} elements)`)
  const slide = page.locator('.ed-stage-scale .bento-slide').first()
  const withContent = await slide.screenshot()
  await page.evaluate(() => document.querySelectorAll('.ed-stage-scale [data-el-id]').forEach((n) => { n.style.visibility = 'hidden' }))
  const without = await slide.screenshot()
  await page.evaluate(() => document.querySelectorAll('.ed-stage-scale [data-el-id]').forEach((n) => { n.style.visibility = '' }))
  ok(!withContent.equals(without), 'the elements paint pixels on the canvas (screenshot differs with them hidden)')
  ok(await page.locator('.ed-thumbs .bento-slide, .ed-thumbs [data-el-id]').count() > 0, 'the slide list renders thumbnails')
  ok(/PLATFORM NOT VERIFIED/.test(await page.locator('#bento-protected-banner').textContent()), 'the banner says PLATFORM NOT VERIFIED')
  ok(/no KAS, no encryption/.test(await page.locator('#bento-protected-banner').textContent()), 'the banner says there is no KAS and no encryption')
  ok(/not protected/.test(await page.locator('#bento-protected-banner').textContent()), 'the banner says the preview is not protected')
  ok(/not protected/.test(await page.title()), `the window title says not protected (${await page.title()})`)
  ok(/not protected, not encrypted/.test(await page.locator('#bento-protected-mode').textContent()), 'the mode label does not claim protected editing')
  ok(await page.locator('[data-cmd="export-pdf"], .ed-save-menu, .ed-help-menu, [data-cmd="preferences"]').count() === 0, 'no Print, save-as, Help links or Preferences in the bar')

  // edit a text element on the canvas
  const retype = async (id, words) => {
    const b = await page.locator(`.ed-stage-scale [data-el-id="${id}"]`).boundingBox()
    await page.mouse.dblclick(b.x + 30, b.y + 20)
    await page.waitForTimeout(200)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(words)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
  }
  await retype('a', 'Edited under protection')
  ok(/Edited under protection/.test(await page.locator('.ed-stage-scale [data-el-id="a"]').textContent()), 'a text element is edited on the canvas')
  await waitStatus(page, /Unsaved changes|Saving/)
  await page.keyboard.press('ControlOrMeta+s')
  await waitStatus(page, /^Saved \(acknowledged by the host\)$/)
  ok(host.state.commits.length === 1 && JSON.parse(host.state.commits[0].json).slides[0].elements.find((e) => e.id === 'a').html === 'Edited under protection',
    '⌘S commits the edited document through the channel')
  ok(!!host.state.commits[0] && JSON.parse(host.state.commits[0].json).docId === doc.docId, 'the commit keeps the document identity')
  ok(await page.locator('.ed-dirty.on').count() === 0, 'the unsaved dot goes out after the host acknowledged')

  // autosave: no key pressed
  await retype('b', 'Autosaved line')
  await page.waitForFunction(() => /Saved \(durable/.test(document.getElementById('bento-protected-status').textContent) &&
    !document.querySelector('.ed-dirty.on'), null, { timeout: 10000 }).catch(() => {})
  ok(host.state.commits.length === 2 && JSON.parse(host.state.commits[1].json).slides[0].elements.find((e) => e.id === 'b').html === 'Autosaved line',
    'the debounced autosave commits without ⌘S')

  // truthful status: an error, a same-operation retry, then a conflict
  host.state.next = 'error'
  await retype('b', 'Failing save')
  await page.keyboard.press('ControlOrMeta+s')
  await waitStatus(page, /^Error: not saved/)
  ok(host.state.commits.length === 2, 'a 500 from the host is shown as an error, and nothing claims saved')
  host.state.next = 'commit'
  await page.keyboard.press('ControlOrMeta+s')
  await waitStatus(page, /^Saved \(acknowledged by the host\)$/)
  const ops = host.state.operations
  ok(host.state.commits.length === 3 && ops.at(-1) === ops.at(-2), 'the retry resends the same operation id and is then saved')
  host.state.next = 'conflict'
  await retype('b', 'Conflicting save')
  await page.keyboard.press('ControlOrMeta+s')
  await waitStatus(page, /^Conflict/)
  ok(host.state.commits.length === 3, 'a conflict is shown as a conflict and nothing is written')
  host.state.next = 'commit'

  // copy is refused by the editor itself, before any clipboard API
  await page.locator('.ed-stage-scale [data-el-id="r"]').click()
  await page.keyboard.press('ControlOrMeta+c')
  await page.waitForTimeout(100)
  ok(/Copy to the clipboard is off/.test(await status(page)), '⌘C on a selection is refused and says so')

  // present: render, step, exit
  await page.keyboard.press('Escape')
  await page.locator('.ed-pill-main').click()
  await page.waitForSelector('.bento-present-overlay', { timeout: 10000 })
  await page.waitForTimeout(600)
  const shown = await page.evaluate(() => {
    const live = [...document.querySelectorAll('.bento-present-overlay [data-el-id]')].filter((n) => { const r = n.getBoundingClientRect(); return r.width > 50 && r.height > 20 })
    return { n: live.length, text: document.querySelector('.bento-present-overlay section.present')?.textContent ?? '' }
  })
  ok(shown.n > 0 && /Edited under protection/.test(shown.text), `present mode shows the edited slide (${shown.n} visible elements)`)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(900)
  ok(/Second slide/.test(await page.evaluate(() => document.querySelector('.bento-present-overlay section.present')?.textContent ?? '')), 'present mode steps to the next slide')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.bento-present-overlay'), null, { timeout: 5000 })
  ok(true, 'present mode exits back to the editor')

  ok((await spyHits(page)).length === 0, `edit, save, autosave, copy and present reached no native storage, network, file, print, clipboard or popup API (${JSON.stringify(await spyHits(page))})`)
  ok((await blocked(page)).length === 0, `the editor itself never tried a blocked path (lockdown log ${JSON.stringify(await blocked(page))})`)
  ok((await csp(page)).length === 0, `no CSP violation (${JSON.stringify(await csp(page))})`)
  ok(errors.length === 0, `no page errors (${errors.join(' | ')})`)
  ok(onlyPageAndRpc(host.state), `the host saw only the page, its assets and the RPC (${host.state.other.join(', ')})`)

  // positive control: each blocked path, tried on purpose, reaches nothing native
  const tried = await page.evaluate(async () => {
    const out = []
    const attempt = async (name, fn) => { try { await fn() } catch { /* refused */ } out.push(name) }
    await attempt('print', () => window.print())
    await attempt('open', () => window.open('https://example.com/'))
    await attempt('clipboard', () => navigator.clipboard.writeText('secret'))
    await attempt('execCommand', () => document.execCommand('copy'))
    await attempt('idb', () => indexedDB.open('x'))
    await attempt('fetch-remote', () => fetch('https://example.com/'))
    await attempt('fetch-other', () => fetch('/elsewhere', { method: 'POST' }))
    await attempt('fetch-get-rpc', () => fetch('/bento-tdf/rpc'))
    await attempt('ws', () => new WebSocket('ws://127.0.0.1:9/'))
    await attempt('xhr', () => new XMLHttpRequest())
    await attempt('beacon', () => navigator.sendBeacon('/x', 'y'))
    await attempt('bc', () => new BroadcastChannel('bento'))
    await attempt('storage', () => { localStorage.setItem('k', 'secret'); sessionStorage.setItem('k', 'secret') })
    await attempt('cookie', () => { document.cookie = 'k=secret' })
    await attempt('download', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['secret'])); a.download = 'x.html'; a.click() })
    await attempt('pickers', () => window.showSaveFilePicker())
    await attempt('share', () => navigator.share({ text: 'secret' }))
    return { out, ls: localStorage.getItem('k'), cookie: document.cookie, picker: typeof window.showSaveFilePicker }
  })
  const after = await blocked(page)
  ok((await spyHits(page)).length === 0, `positive control: ${tried.out.length} deliberate attempts reached nothing native (${JSON.stringify(await spyHits(page))})`)
  for (const name of ['print', 'window.open', 'clipboard.writeText', 'execCommand.copy', 'indexedDB.open', 'fetch', 'WebSocket', 'XMLHttpRequest', 'sendBeacon', 'BroadcastChannel', 'document.cookie', 'download', 'navigator.share']) {
    ok(after.includes(name), `the lockdown refused and logged ${name}`)
  }
  ok(after.filter((x) => x === 'fetch').length === 3, 'all three non-RPC fetches were refused')
  ok(tried.ls === 'secret' && tried.cookie === '' && tried.picker === 'undefined', 'storage is per-page memory, cookies are refused, file pickers are absent')
  ok(onlyPageAndRpc(host.state), 'and the host still saw nothing but the page and the RPC')
  await context.close()
  await host.close()
}

// ------------------------------------------------------------ view: no edits, no commits
{
  const token = hex(32)
  const doc = starterDoc()
  const host = await shim({ doc, mode: 'view', token })
  console.log('view mode (the starter deck: fonts as assets, morphs, charts)')
  const { page, errors, context } = await pageFor(host.origin, `#cap=${token}`)
  await page.waitForSelector('.ed-stage-scale [data-el-id="sd-title"]', { timeout: 20000 })
  await waitStatus(page, /^View only/)
  ok(await page.locator('.ed-stage-scale [data-el-id]').count() > 3, 'a view receipt still renders the canvas')
  ok(await page.locator('.ed-props').isHidden(), 'the inspector is hidden in view mode')
  ok(await page.locator('.ed-title').evaluate((n) => n.readOnly), 'the deck title is read-only')
  const before = await page.locator('.ed-stage-scale [data-el-id="sd-title"]').textContent()
  const b = await page.locator('.ed-stage-scale [data-el-id="sd-title"]').boundingBox()
  await page.mouse.dblclick(b.x + 20, b.y + 20)
  await page.keyboard.type('changed')
  await page.keyboard.press('Escape')
  await page.mouse.click(b.x + 20, b.y + 20)
  await page.keyboard.press('Delete')
  await page.keyboard.press('ControlOrMeta+d')
  await page.locator('.ed-title').fill('renamed').catch(() => {})
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(3500) // past the autosave delay
  ok(await page.locator('.ed-stage-scale [data-el-id="sd-title"]').textContent() === before, 'typing, Delete and ⌘D change nothing on the canvas')
  ok(await page.locator('.ed-title').inputValue() === doc.title, 'the title cannot be changed')
  ok(host.state.rpc.every((r) => r.method !== 'commit'), 'no commit request is ever sent in view mode')
  await page.locator('.ed-pill-main').click()
  await page.waitForSelector('.bento-present-overlay', { timeout: 10000 })
  await page.waitForTimeout(600)
  ok(await page.evaluate(() => [...document.querySelectorAll('.bento-present-overlay section.present [data-el-id]')].some((n) => n.getBoundingClientRect().width > 50)), 'view mode presents')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.bento-present-overlay'), null, { timeout: 5000 })
  ok((await spyHits(page)).length === 0, `view mode reached no native storage, network, file, print, clipboard or popup API (${JSON.stringify(await spyHits(page))})`)
  ok((await blocked(page)).length === 0, `and never tried a blocked path (${JSON.stringify(await blocked(page))})`)
  ok((await csp(page)).length === 0, `no CSP violation, embedded fonts included (${JSON.stringify(await csp(page))})`)
  ok(errors.length === 0, `no page errors (${errors.join(' | ')})`)
  ok(onlyPageAndRpc(host.state), `the host saw only the page, its assets and the RPC (${host.state.other.join(', ')})`)
  await context.close()
  await host.close()
}

await browser.close()
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
