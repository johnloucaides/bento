// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large-drawing benchmark: a real packaged bento/draw shell carrying a large
// generated drawing (pages of labelled shapes joined by connectors), then
// edits, recovery checkpoints, undo/redo and a native save, read back.
// Draw keeps no embedded media today (model.ts declares `assets` but nothing
// writes it), so the size comes from shapes and their text.
// Run after `npm run build:single` in draw/:
//   node scripts/test-draw-large-doc-browser.mjs
// BENTO_BENCH_EDITS (default 50, multiple of 10) sets the edit count.
import { runLargeDocBrowser, prose } from './lib/large-doc-browser.mjs'

const PAGES = 20, SHAPES = 2000, TEXT = 420

await runLargeDocBrowser({
  name: 'draw',
  minBodyBytes: 20_000_000,
  maxBodyBytes: 30_000_000,
  build(starter) {
    const template = starter.pages?.[0] ?? { id: 'p0', name: 'Page 1', shapes: [] }
    const pages = Array.from({ length: PAGES }, (_, p) => {
      const shapes = []
      for (let i = 0; i < SHAPES; i++) {
        const id = `s-${p}-${i}`
        shapes.push({ id, kind: 'rect', x: (i % 50) * 220, y: Math.floor(i / 50) * 160, w: 180, h: 120,
          text: prose(p * SHAPES + i, TEXT) })
        // every other shape is joined to the next by a connector
        if (i % 2 === 1) shapes.push({ id: `e-${p}-${i}`, kind: 'edge', from: { el: `s-${p}-${i - 1}` }, to: { el: id } })
      }
      return { ...template, id: `p-${p}`, name: `Page ${p + 1}`, shapes }
    })
    const doc = { ...starter, title: 'Large drawing benchmark', pages }
    delete doc.assets
    return { doc, expect: { pages: PAGES, shapes: SHAPES, edges: SHAPES / 2, textChars: PAGES * SHAPES * TEXT } }
  },
  loaded(expect, doc = window.bento.doc) {
    let shapes = 0, edges = 0, textChars = 0
    for (const p of doc.pages) for (const s of p.shapes) {
      if (s.kind === 'edge') edges++
      else { shapes++; textChars += (s.text ?? '').length }
    }
    return { pages: doc.pages.length, shapes, edges, textChars, firstX: doc.pages[0].shapes[0].x }
  },
  check(got, expect, where) {
    const want = { pages: expect.pages, shapes: expect.pages * expect.shapes, edges: expect.pages * expect.edges, textChars: expect.textChars }
    for (const k of Object.keys(want)) if (got[k] !== want[k]) throw new Error(`draw ${where}: ${k} ${got[k]} !== ${want[k]}`)
  },
  // Move the first shape one pixel right, through the store's own change path
  // (one undo step, one autosave trigger), as a nudge from the keyboard would.
  edit(i) {
    const store = window.bento.store
    store.change(() => { store.doc.pages[0].shapes[0].x = 10_000 + i })
  },
  probe: () => window.bento.doc.pages[0].shapes[0].x,
  savedProbe: doc => doc.pages[0].shapes[0].x,
  expected: i => 10_000 + i,
})
