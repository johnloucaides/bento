// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What the marker rigs share (test-type-markers-browser.mjs,
// test-type-caret-browser.mjs and test-type-together-browser.mjs): the packaged editor opened on a document, and
// the page and the document read as the same list of tokens.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

let checks = 0, failures = 0
export const ok = (c, m) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`) } else console.log(`  ok    ${m}`) }
export const eq = (got, want, m) => { const g = JSON.stringify(got), w = JSON.stringify(want); ok(g === w, g === w ? m : `${m}\n          got  ${g}\n          want ${w}`) }
export const MOD = 'ControlOrMeta'
const SHELL = process.env.TYPE_SHELL || new URL('../../type/dist-single/Bento_Type.bento.html', import.meta.url).href
const tmp = mkdtempSync(join(tmpdir(), 'bento-type-markers-'))
const shellHtml = readFileSync(SHELL.startsWith('file:') ? fileURLToPath(SHELL) : SHELL, 'utf8')
const BLOCK = '<script type="application/bento+json" id="bento-doc"></script>'
if (!shellHtml.includes(BLOCK)) throw new Error('the shell has no empty #bento-doc block to seed')
const docOf = (html) => {
  const m = /<script\b[^>]*\bid="bento-doc"[^>]*>/.exec(html), s = m.index + m[0].length
  return JSON.parse(html.slice(s, html.indexOf('</script', s)))
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
let n = 0

/** In the page: the paper and the document as tokens, and points between them. */
function install() {
  const NAME = { note: (e) => e.dataset.note, cite: (e) => e.dataset.cite, field: (e) => e.dataset.field, xref: (e) => e.dataset.xref, math: (e) => e.dataset.tex }
  const unit = (n) => { for (const k in NAME) if (n.classList.contains('t-' + k)) return `<${k} ${NAME[k](n)}>`; return null }
  const heavy = (e, kind) => { const w = +getComputedStyle(e).fontWeight >= 600; return w && !/^(h[1-3]|caption)$/.test(kind) }
  /** [token, bold, the DOM point before it, the one after it] */
  const read = (el) => {
    const out = [], kind = el.dataset.kind
    const walk = (n) => {
      if (n.nodeType === 3) { for (let i = 0; i < n.length; i++) out.push([n.data[i].replace('\u00a0', ' '), heavy(n.parentElement, kind), [n, i], [n, i + 1]]); return }
      if (n.nodeType !== 1 || n.tagName === 'BR' || n.matches('[data-derived],.t-cap-num')) return
      const u = unit(n)
      if (u) { const i = [...n.parentNode.childNodes].indexOf(n); out.push([u, u.startsWith('<math') && heavy(n.parentElement, kind), [n.parentNode, i], [n.parentNode, i + 1]]); return }
      n.childNodes.forEach(walk)
    }
    el.childNodes.forEach(walk)
    return out
  }
  const els = () => [...document.querySelectorAll('#paper [data-id]')]
  const point = (b, i) => { const el = els()[b], t = read(el); return i ? t[i - 1][3] : t.length ? t[0][2] : [el, 0] }
  const where = (node, offset) => {
    const all = els(), b = all.findIndex((e) => e.contains(node))
    if (b < 0) return null
    const r = document.createRange(); r.setStart(node, offset)
    return [b, read(all[b]).filter((t) => r.comparePoint(...t[3]) <= 0).length]
  }
  window.__mk = {
    screen: () => els().map((e) => read(e).map((t) => [t[0], t[1]])),
    model: () => window.bento.doc.body.map((b) => {
      const out = [], on = (t, i) => (b.marks ?? []).some((m) => m.t === t && m.from <= i && m.to > i)
      for (let i = 0; i <= b.text.length; i++) {
        for (const [k, name] of [['notes', (x) => `<note ${x.id}>`], ['refs', (x) => `<xref ${x.to}>`], ['cites', (x) => `<cite ${x.keys.join(' ')}>`], ['fields', (x) => `<field ${x.name}>`]]) {
          for (const x of b[k] ?? []) if (x.at === i) out.push([name(x), false])
        }
        const m = (b.marks ?? []).find((m) => m.t === 'math' && m.from === i), bold = on('b', i) && b.kind !== 'caption'
        if (m) { out.push([`<math ${b.text.slice(m.from, m.to)}>`, bold]); i = m.to - 1 } else if (i < b.text.length) out.push([b.text[i].replace('\u00a0', ' '), bold])
      }
      return out
    }),
    caret: () => { const s = getSelection(); if (!s.rangeCount) return null; const r = s.getRangeAt(0); return r.collapsed ? where(r.startContainer, r.startOffset) : [where(r.startContainer, r.startOffset), where(r.endContainer, r.endOffset)] },
    select: (b, i, j = i) => { const a = point(b, i), z = point(b, j); document.getElementById('paper').focus(); getSelection().setBaseAndExtent(...a, ...z) },
  }
}
export async function open(doc) {
  const f = join(tmp, `d${n++}.bento.html`)
  const json = JSON.stringify({ format: 'bento/type', version: 1, docId: `mk-${n}`, title: 'Markers', footnotes: { 1: 'one', 2: 'two' }, revisions: [], signatures: {}, ...doc })
  writeFileSync(f, shellHtml.replace(BLOCK, () => BLOCK.replace('></', `>${json.replace(/</g, '\\u003c')}</`)))
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] })
  await c.route(/^https?:/, (r) => r.abort())
  await c.routeWebSocket(/.*/, (ws) => ws.close())
  await c.addInitScript(() => { delete window.showSaveFilePicker })
  const p = await c.newPage()
  p.errors = []
  p.on('pageerror', (e) => p.errors.push(e.message))
  p.on('dialog', (d) => { p.errors.push(`dialog: ${d.message()}`); return d.dismiss() })
  await p.goto(pathToFileURL(f).href)
  await p.waitForFunction(() => window.bento?.editor && window.bento?.doc)
  await p.waitForTimeout(400)
  await p.evaluate(install)
  p.done = async () => { ok(!p.errors.length, `no page error ${p.errors.join(' | ')}`); await c.close() }
  return p
}
/** The same file open in a second tab: another person, over the app's own live session. */
export async function tab(p) {
  const q = await p.context().newPage()
  q.errors = p.errors
  q.on('pageerror', (e) => q.errors.push(e.message))
  await q.goto(p.url())
  await q.waitForFunction(() => window.bento?.sync?.peers?.().length, null, { timeout: 15000 })
  await p.waitForFunction(() => window.bento.sync.peers().length, null, { timeout: 15000 })
  await q.evaluate(install)
  return q
}
export const clip = (p, text) => p.evaluate((t) => navigator.clipboard.writeText(t), text)
export const layout = (p) => p.waitForTimeout(450)          // the page layout after an edit takes the caret and puts it back
export const body = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.bento.doc.body)))
export const look = (p) => p.evaluate(() => ({ screen: window.__mk.screen(), model: window.__mk.model(), caret: window.__mk.caret() }))
export const save = async (p) => {
  const [d] = await Promise.all([p.waitForEvent('download'), p.keyboard.press(`${MOD}+s`)])
  const f = join(tmp, `s${n++}.html`); await d.saveAs(f)
  return docOf(readFileSync(f, 'utf8'))
}
export const line = (b) => b.map((t) => t[0]).join('')
export const bold = (b) => b.filter((t) => t[1]).map((t) => t[0]).join('')
/** Markers of two kinds at one place have no order in the document; theirs are compared as a set. */
export const sorted = (b) => {
  const out = []; let run = []
  const flush = () => { out.push(...run.sort((x, y) => (x[0] < y[0] ? -1 : 1))); run = [] }
  for (const t of b) if (/^<(?!math)./.test(t[0])) run.push(t); else { flush(); out.push(t) }
  flush(); return out
}
/** The page, the document and the saved file all hold these lines. */
export async function holds(p, want, name, { caret, bolds, saved = true } = {}) {
  const s = await look(p)
  eq(s.screen.map(line), want, `${name}: on screen`)
  eq(s.model.map(line), want, `${name}: in the document`)
  if (bolds !== undefined) eq(s.model.map(bold).join(''), bolds, `${name}: what is bold`)
  if (caret) eq(s.caret, caret, `${name}: the caret`)
  if (saved) eq((await save(p)).body, await body(p), `${name}: in the saved file`)
}
export async function part(name, fn) { try { await fn() } catch (e) { ok(false, `${name} runs to the end: ${String(e.message).split('\n')[0]}`) } }

export const FRAC = '\\frac{a}{b}'
/** One of each, in `before` | it | `after`. */
export const KINDS = {
  formula: { tok: `<math ${FRAC}>`, put: (a, z) => ({ text: a + FRAC + z, marks: [{ t: 'math', from: a.length, to: a.length + FRAC.length }] }) },
  footnote: { tok: '<note 1>', put: (a, z) => ({ text: a + z, notes: [{ id: '1', at: a.length }] }) },
  citation: { tok: '<cite k1>', put: (a, z) => ({ text: a + z, cites: [{ at: a.length, keys: ['k1'] }] }) },
  reference: { tok: '<xref cap>', put: (a, z) => ({ text: a + z, refs: [{ at: a.length, to: 'cap', style: 'label' }] }) },
  field: { tok: '<field f1>', put: (a, z) => ({ text: a + z, fields: [{ at: a.length, name: 'f1' }] }) },
}
export const CAP = { id: 'cap', kind: 'caption', text: 'Fees', caption: { kind: 'table' } }
export const around = (k, a, z, more = {}) => ({ body: [CAP, { id: 'u', kind: 'para', text: 'above' }, { id: 'b', kind: 'para', ...KINDS[k].put(a, z), ...more }, { id: 'c', kind: 'para', text: 'below' }] })
export const press = async (p, ...keys) => { for (const k of keys) { if (k === 'wait') await layout(p); else await p.keyboard.press(k.replace('Mod', MOD)) } }
/** Close the browser and say how it went. */
export async function finish() {
  await browser.close()
  rmSync(tmp, { recursive: true, force: true })
  console.log(`\n${checks - failures}/${checks} checks passed`)
  if (failures) process.exit(1)
}
