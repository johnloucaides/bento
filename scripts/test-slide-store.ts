#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Slide-list/view-state regression rig. Runs without a DOM.

import { emptySlide, newDoc, defaultText } from '../slides/src/model.ts'
import { Store } from '../slides/src/store.ts'
import { ThumbnailChanges } from '../slides/src/editor/thumbchanges.ts'

let checks = 0
let failures = 0

function ok(condition: boolean, message: string) {
  checks++
  if (condition) console.log(`  ok    ${message}`)
  else {
    failures++
    console.error(`  FAIL  ${message}`)
  }
}

function makeStore(ids: string[]): Store {
  const doc = newDoc()
  doc.slides = ids.map((id) => emptySlide({ id, name: id }))
  return new Store(doc)
}

function observeDoc(store: Store) {
  let observed: string[] = []
  store.on('doc', () => { observed.push(store.slide.id) })
  return () => observed
}

console.log('\nslide view reconciliation')

{
  const store = makeStore(['a', 'b', 'c', 'd'])
  store.currentIndex = 3
  store.slide.elements.push(defaultText({ id: 'selected' }))
  store.selection = ['selected']
  const observed = observeDoc(store)
  store.commit(() => { store.doc.slides.splice(0, 1) }, 'slides')
  ok(store.slide.id === 'd' && store.currentIndex === 2, 'deleting before the current slide preserves it by id')
  ok(store.selection[0] === 'selected', 'selection survives when the current slide survives')
  ok(observed().join() === 'd', 'doc listeners only observe a valid reconciled slide')
}

{
  const store = makeStore(['a', 'b', 'c', 'd'])
  store.currentIndex = 1
  store.slide.elements.push(defaultText({ id: 'shared-morph-id' }))
  store.doc.slides[2].elements.push(defaultText({ id: 'shared-morph-id' }))
  store.selection = ['shared-morph-id']
  store.hoverPreview = 'details'
  let currentEvents = 0
  let selectionEvents = 0
  store.on('current', () => { currentEvents++ })
  store.on('selection', () => { selectionEvents++ })
  store.commit(() => { store.doc.slides.splice(1, 1) }, 'slides')
  ok(store.slide.id === 'c' && store.currentIndex === 1, 'deleting the current slide selects its next neighbour')
  ok(store.selection.length === 0 && store.hoverPreview == null, 'switching slides clears transient view state even when element ids repeat')
  ok(currentEvents === 1 && selectionEvents === 1, 'the reconciled slide switch emits current and selection once')
}

{
  const store = makeStore(['a', 'b', 'c', 'd'])
  store.currentIndex = 3
  store.commit(() => { store.doc.slides.pop() }, 'slides')
  ok(store.slide.id === 'c' && store.currentIndex === 2, 'deleting the last current slide selects the previous neighbour')
}

{
  const store = makeStore(['parent', 'state-1', 'state-2', 'next', 'tail'])
  store.currentIndex = 2
  const doomed = new Set(['parent', 'state-1', 'state-2'])
  store.commit(() => { store.doc.slides = store.doc.slides.filter((slide) => !doomed.has(slide.id)) }, 'slides')
  ok(store.slide.id === 'next' && store.currentIndex === 0, 'a deleted state selects the next survivor across a cascade')
}

{
  const store = makeStore(['parent', 'state-1', 'state-2', 'current', 'tail'])
  store.currentIndex = 3
  const doomed = new Set(['parent', 'state-1', 'state-2'])
  store.commit(() => { store.doc.slides = store.doc.slides.filter((slide) => !doomed.has(slide.id)) }, 'slides')
  ok(store.slide.id === 'current' && store.currentIndex === 0, 'a surviving current slide follows its id across a cascade')
}

{
  const store = makeStore(['a', 'b', 'c'])
  store.currentIndex = 1
  store.commit(() => {
    const [current] = store.doc.slides.splice(1, 1)
    store.doc.slides.push(current)
  }, 'slides')
  ok(store.slide.id === 'b' && store.currentIndex === 2, 'reordering preserves the current slide by id')
}

{
  const store = makeStore(['a', 'b', 'c'])
  store.currentIndex = 2
  store.slide.elements.push(defaultText({ id: 'shared-morph-id' }))
  store.doc.slides[0].elements.push(defaultText({ id: 'shared-morph-id' }))
  store.selection = ['shared-morph-id']
  store.hoverPreview = 'details'
  const movedId = store.doc.slides[0].id
  store.goTo(store.doc.slides.findIndex((slide) => slide.id === movedId))
  store.commit(() => {
    const [moved] = store.doc.slides.splice(0, 1)
    store.doc.slides.splice(1, 0, moved)
  }, 'slides')
  ok(store.slide.id === 'a', 'drag navigation selects the moved slide')
  ok(store.selection.length === 0 && store.hoverPreview == null, 'drag navigation clears transient state from the previous slide')
}

console.log('\nhistory reconciliation')

{
  const store = makeStore(['a', 'b', 'c', 'd'])
  store.currentIndex = 3
  store.slide.elements.push(defaultText({ id: 'shared-morph-id' }))
  store.doc.slides[2].elements.push(defaultText({ id: 'shared-morph-id' }))
  store.selection = ['shared-morph-id']
  store.commit(() => { store.doc.slides.splice(0, 1) }, 'slides')
  store.undo()
  ok(store.slide.id === 'd' && store.currentIndex === 3, 'undo restores the pre-edit slide by id rather than by shifted index')
  ok(store.selection[0] === 'shared-morph-id', 'undo keeps selection only on the same surviving slide')
  store.redo()
  ok(store.slide.id === 'd' && store.currentIndex === 2, 'redo restores the post-edit slide by id')
}

{
  const store = makeStore(['a', 'b', 'c'])
  store.currentIndex = 1
  store.selection = ['shared-morph-id']
  store.commit(() => { store.doc.slides.splice(1, 1) }, 'slides')
  store.undo()
  ok(store.slide.id === 'b' && store.selection.length === 0, 'undoing current-slide deletion restores that slide without carrying another slide selection onto it')
}

console.log('\nexternal mutation reconciliation')

{
  const store = makeStore(['a', 'b', 'c', 'd'])
  store.currentIndex = 2
  store.slide.elements.push(defaultText({ id: 'shared-morph-id' }))
  store.doc.slides[3].elements.push(defaultText({ id: 'shared-morph-id' }))
  store.selection = ['shared-morph-id']
  const view = store.captureView()
  store.doc.slides.splice(0, 1) // remote CRDT changes bypass commit()
  const change = store.reconcileView(view)
  ok(store.slide.id === 'c' && store.currentIndex === 1, 'external deletion before current preserves the current slide by id')
  ok(store.selection[0] === 'shared-morph-id' && !change.currentChanged, 'external reconciliation does not transfer selection to a repeated id on another slide')
}

{
  const store = makeStore(['a', 'b'])
  store.currentIndex = 1
  store.selection = ['selected']
  let currentEvents = 0
  let selectionEvents = 0
  store.on('current', () => { currentEvents++ })
  store.on('selection', () => { selectionEvents++ })
  store.commit(() => { store.doc.slides = [emptySlide({ id: 'blank' })] }, 'slides')
  ok(store.slide.id === 'blank' && store.currentIndex === 0, 'whole-deck replacement lands on its valid blank slide')
  ok(currentEvents === 1 && selectionEvents === 1, 'whole-deck replacement emits current and selection exactly once')
}


console.log('\nasset-sharing undo checkpoints')

{
  const store = makeStore(['a', 'b'])
  const picture = 'data:image/png;base64,' + 'A'.repeat(100_000)
  const video = 'data:video/mp4;base64,' + 'B'.repeat(100_000)
  const original = { picture, video }
  store.doc.assets = original
  const before = JSON.parse(JSON.stringify(store.doc))
  store.commit(() => {
    store.doc.assets!.picture = 'replacement'
    delete store.doc.assets!.video
    store.doc.assets!.font = 'data:font/woff2;base64,Zm9udA=='
    store.slide.name = 'edited'
  })
  const after = JSON.parse(JSON.stringify(store.doc))
  // Per-value undo (undodelta.ts) never takes back `modified`, and never
  // drops a map entry the step ADDED ("never drop a picture's bytes"): undo
  // restores what was replaced or deleted and leaves the added font in place.
  const content = (d: any) => { const { modified: _m, ...rest } = d; return rest }
  const sameRaw = (a: unknown, b: unknown) => JSON.stringify(a, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
    === JSON.stringify(b, (_k, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  const same = (a: unknown, b: unknown) => sameRaw(content(a), content(b))
  const beforeKeptFont = { ...before, assets: { ...before.assets, font: 'data:font/woff2;base64,Zm9udA==' } }
  for (let i = 0; i < 3; i++) {
    store.undo()
    ok(same(store.doc, beforeKeptFont), 'undo restores media replacement, deletion and metadata; keeps added media')
    ok(store.doc.assets !== original, 'undo installs an independent asset dictionary')
    store.redo()
    // the same rule on redo: the deleted video that undo brought back is not
    // dropped again, so the redone deck keeps it alongside every redone change
    ok(same(store.doc, { ...after, assets: { ...after.assets, video } }), 'redo restores every edit; keeps media undo brought back')
  }
  store.undo()
  store.commit(() => { store.doc.assets!.picture = 'new branch' })
  store.redo()
  ok(store.doc.assets!.picture === 'new branch', 'a new edit invalidates redo')
  store.undo()
  ok(same(store.doc, beforeKeptFont), 'mutating a restored asset map does not corrupt history')
}

{
  const store = makeStore(['a'])
  // Per-value undo tracks map ENTRIES; an added entry is never dropped, so
  // group edits that replace an existing entry.
  store.doc.assets = { one: 'zero' }
  store.checkpoint()
  store.doc.assets!.one = 'first'
  store.touch()
  store.doc.assets!.one = 'second'
  store.touch()
  store.undo()
  ok(store.doc.assets!.one === 'zero', 'grouped in-place edits undo together')
  store.redo()
  ok(store.doc.assets!.one === 'second', 'grouped in-place edits redo together')
}

{
  const store = makeStore(['a'])
  store.doc.assets = { old: 'old asset' }
  const replacement = newDoc()
  replacement.slides = [emptySlide({ id: 'replacement' })]
  replacement.assets = { next: 'new asset' }
  store.replaceDoc(replacement)
  const liveId = store.doc.docId
  const liveCollab = { room: 'live', key: 'live-key', on: false } as NonNullable<typeof store.doc.collab>
  store.doc.collab = liveCollab
  store.doc.readonly = true
  store.undo()
  ok(store.slide.id === 'a' && store.doc.assets?.old === 'old asset', 'undo of document replacement restores original media')
  ok(store.doc.docId === liveId && JSON.stringify(store.doc.collab) === JSON.stringify(liveCollab) && store.doc.readonly === true, 'undo retains live identity, credentials and read-only mode')
  store.redo()
  ok(store.slide.id === 'replacement' && store.doc.assets?.next === 'new asset', 'redo of document replacement restores replacement media')
  ok(store.doc.docId === liveId && JSON.stringify(store.doc.collab) === JSON.stringify(liveCollab), 'redo retains live identity and credentials')
}


console.log('\nincremental thumbnail invalidation on 1,487 slides')
{
  const store = makeStore(Array.from({ length: 1487 }, (_, i) => 's' + i))
  const doc = store.doc
  doc.slides.forEach((s, i) => s.elements.push(defaultText({ id: 't' + i, html: '<p>original</p>' })))
  doc.assets = { picture: 'data:image/png;base64,' + 'A'.repeat(100_000) }
  const tracker = new ThumbnailChanges()
  const scan = () => tracker.scan(doc, 180, false)
  tracker.reset(doc, 180, false)
  ok(scan().dirty.length === 0, 'unchanged 1487-slide deck regenerates zero previews')
  doc.slides[471].elements[0].x += 5
  const one = scan()
  ok(!one.rebuild && one.dirty.join() === '471', 'ordinary edit invalidates exactly 1 of 1487 thumbnails')
  console.log('  render count: baseline 1487, candidate ' + one.dirty.length)
  doc.slides[1].elements[0].y += 4
  doc.slides[900].elements[0].x += 10
  ok(scan().dirty.join() === '1,900', 'in-place edits on other slides are detected')
  doc.slides[471].notes = 'notes only'
  ok(scan().dirty.length === 0, 'notes-only change leaves visual previews intact')
  doc.assets.picture = 'data:image/png;base64,' + 'B'.repeat(100_000)
  ok(scan().dirty.length === 1487, 'replacing shared asset invalidates all dependent previews conservatively')
  delete doc.assets.picture
  ok(scan().dirty.length === 1487, 'deleting shared asset invalidates previews')
  doc.theme.fontFamily = 'serif'
  ok(scan().dirty.length === 1487, 'theme change invalidates previews')
  doc.title = 'changed title'
  ok(scan().dirty.length === 1487, 'document fields invalidate previews')
  ok(tracker.scan(doc, 200, false).dirty.length === 1487, 'width change invalidates previews')
  ok(tracker.scan(doc, 200, true).dirty.length === 1487, 'offline mode change invalidates previews')
  tracker.reset(doc, 180, false)
  doc.slides[5].hidden = true
  ok(scan().rebuild, 'visibility/numbering change rebuilds index-bound sidebar controls')
  tracker.reset(doc, 180, false)
  const moved = doc.slides.pop()!
  doc.slides.unshift(moved)
  ok(scan().rebuild, 'reordering rebuilds sidebar controls even with same slide count')
  tracker.reset(doc, 180, false)
  doc.slides[0].elements = [defaultText({ html: '<p>{{time}}</p>' })]
  ok(scan().dirty.join() === '0', 'dynamic clock field change detected')
  ok(scan().dirty.join() === '0', 'clock fields retain refresh-on-edit semantics')
  doc.slides[0].elements = [defaultText({ html: '<p>' + 'a'.repeat(5000) + '</p>' })]
  scan()
  doc.slides[0].elements = [defaultText({ id: doc.slides[0].elements[0].id, html: '<p>' + 'b'.repeat(5000) + '</p>' })]
  ok(scan().dirty.join() === '0', 'large inline strings are compared without including bytes in JSON fingerprint')
  ok(scan().dirty.length === 0, 'unchanged large inline value does not trigger redraw')
}


console.log('\nundo of a reorder with an edit')
{
  const store = makeStore(['a', 'b'])
  store.doc.slides[0].notes = 'original'
  store.commit(() => { store.doc.slides[0].notes = 'edited' })
  store.commit(() => { store.doc.slides.reverse() }, 'slides')
  store.undo()
  ok(store.doc.slides[0].id === 'a' && store.doc.slides[0].notes === 'edited', 'undo reorder preserves edit')
  store.undo()
  ok(store.doc.slides[0].notes === 'original', 'undo edit restores original')
  store.redo()
  store.redo()
  ok(store.doc.slides[1].id === 'a' && store.doc.slides[1].notes === 'edited', 'redo restores edit and order')
}

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
