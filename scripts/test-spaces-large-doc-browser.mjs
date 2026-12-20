// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large-space benchmark: a real packaged bento/spaces shell carrying a large
// generated space (hundreds of pages of text, each with a picture held once in
// the asset pool and referenced as `asset:<key>`, the way the editor stores an
// inserted image), then edits, recovery checkpoints, undo/redo and a native
// save, read back. Most of the size is the embedded pictures, as in a real
// handbook full of screenshots.
// Run after `npm run build:single` in spaces/:
//   node scripts/test-spaces-large-doc-browser.mjs
// BENTO_BENCH_EDITS (default 50, multiple of 10) sets the edit count.
import { runLargeDocBrowser, pngDataUri, prose } from './lib/large-doc-browser.mjs'

const PAGES = 300, PARAS = 20, TEXT = 1000, ASSETS = 120

await runLargeDocBrowser({
  name: 'spaces',
  minBodyBytes: 120_000_000,
  maxBodyBytes: 140_000_000,
  build(starter) {
    const pages = Array.from({ length: PAGES }, (_, p) => ({
      id: `pg-${p}`,
      title: `Chapter ${p + 1}`,
      blocks: [
        { id: `b-${p}-h`, type: 'h2', html: `Section ${p + 1}` },
        { id: `b-${p}-img`, type: 'image', src: `asset:pic-${p % ASSETS}`, alt: `Figure ${p + 1}` },
        ...Array.from({ length: PARAS }, (_, i) => ({ id: `b-${p}-${i}`, type: 'p', html: prose(p * PARAS + i, TEXT) })),
      ],
    }))
    const doc = { ...starter, title: 'Large space benchmark', home: pages[0].id, pages }
    delete doc.assets // streamed in by `assets` below
    return {
      doc,
      assets: (put) => { for (let i = 0; i < ASSETS; i++) put(`pic-${i}`, pngDataUri(i)); return ASSETS },
      expect: { pages: PAGES, images: PAGES, paras: PAGES * PARAS, textChars: PAGES * PARAS * TEXT, assets: ASSETS },
    }
  },
  loaded(expect, doc = window.bento.doc) {
    let images = 0, paras = 0, textChars = 0
    for (const p of doc.pages) for (const b of p.blocks) {
      if (b.type === 'image' && typeof b.src === 'string' && b.src.startsWith('asset:pic-')) images++
      if (b.type === 'p' && b.id.startsWith('b-')) { paras++; textChars += (b.html ?? '').length }
    }
    const assets = Object.keys(doc.assets ?? {}).filter(k => k.startsWith('pic-'))
    return {
      pages: doc.pages.filter(p => p.id.startsWith('pg-')).length, images, paras, textChars,
      assets: assets.length, mediaChars: assets.reduce((n, k) => n + doc.assets[k].length, 0),
    }
  },
  check(got, expect, where) {
    // The edited paragraph changes length by design; every other count is exact.
    for (const k of ['pages', 'images', 'paras', 'assets']) {
      if (got[k] !== expect[k]) throw new Error(`spaces ${where}: ${k} ${got[k]} !== ${expect[k]}`)
    }
    if (Math.abs(got.textChars - expect.textChars) > TEXT) throw new Error(`spaces ${where}: textChars ${got.textChars} vs ${expect.textChars}`)
    if (got.mediaChars < 115_000_000) throw new Error(`spaces ${where}: embedded media ${got.mediaChars} chars`)
  },
  // Rewrite one paragraph through the scripting API: one undo step, one
  // autosave trigger, the same path the editor's commit takes.
  edit(i) {
    const r = window.bento.updateBlock('b-0-0', { html: 'Edited paragraph ' + i })
    if (r && r.ok === false) throw new Error('updateBlock refused: ' + JSON.stringify(r))
  },
  probe: () => window.bento.doc.pages.find(p => p.id === 'pg-0').blocks.find(b => b.id === 'b-0-0').html,
  savedProbe: doc => doc.pages.find(p => p.id === 'pg-0').blocks.find(b => b.id === 'b-0-0').html,
  expected: i => 'Edited paragraph ' + i,
})
