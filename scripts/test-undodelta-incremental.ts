#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The slides undo index, kept incrementally (#87), against the one it replaced.
//
//   slides/node_modules/.bin/esbuild scripts/test-undodelta-incremental.ts --bundle \
//     --platform=node --format=esm --outfile=/tmp/t.mjs && node /tmp/t.mjs
//   SEEDS=2000 for a deeper run.
//
// slides/src/undodelta.ts indexes a deck in units and takes from the previous
// index every unit still the same; applyBack copies without a JSON round trip
// and takes the store's index. None of that may change what undo does. Each
// row runs the live module and the frozen reference
// (scripts/lib/undodelta-reference.ts, upstream's module as merged) over the
// same random decks and steps, others' changes in between, and requires the
// same places in the same order, the same folded steps (order included), the
// same undone documents, inverses, kept and skipped. Then the bounds: one
// change re-indexes one unit, and the undo and redo stacks keep to their
// byte budget however large the pictures swapped.

import * as live from '../slides/src/undodelta.ts'
import { applyBack, emptyDelta, fold, indexDoc, type Delta, type Index } from '../slides/src/undodelta.ts'
import * as ref from './lib/undodelta-reference.ts'
import { Store } from '../slides/src/store.ts'
import { newDoc } from '../slides/src/model.ts'
import type { BentoDoc } from '../slides/src/model.ts'

let checks = 0
let failures = 0
function ok(condition: boolean, message: string) {
  checks++
  if (condition) return
  failures++
  console.error(`  FAIL  ${message}`)
}
/** A row: a tree without what it checks (base, before #87) prints it red rather than crashing. */
function row(name: string, run: () => void) {
  console.log(`  ${name}`)
  try { run() } catch (err) { ok(false, `${name}: ${(err as Error).message}`) }
}

const SEEDS = Number(process.env.SEEDS ?? 200)
const SEP = '\u001f'

// ---------------------------------------------------------------- random decks

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 }
}
type R = () => number
const pick = <T>(r: R, xs: T[]): T => xs[Math.floor(r() * xs.length)]
const int = (r: R, n: number) => Math.floor(r() * n)

let uid = 0
const ids = (r: R, prefix: string, odd: boolean) => {
  // now and then an id that makes the index flat: repeated, with SEP, a number
  if (odd && r() < 0.04) return pick(r, [`${prefix}0`, `${prefix}${SEP}x`, 7 as unknown as string, `${prefix}1`])
  return `${prefix}${uid++}`
}

function value(r: R, depth = 0): unknown {
  switch (int(r, depth > 1 ? 5 : 8)) {
    case 0: return int(r, 1000)
    case 1: return pick(r, ['a', 'b', 'hello', '', '\u0000nul', 'x'.repeat(1500)])
    case 2: return r() < 0.5
    case 3: return null
    case 4: return pick(r, [0, -0, 1.5, NaN])
    case 5: return Array.from({ length: int(r, 4) }, () => value(r, depth + 1))
    case 6: { const o: Record<string, unknown> = {}; for (let i = int(r, 4); i-- > 0;) o[pick(r, ['k', 'color', 'at', 'z', 'u'])] = value(r, depth + 1); return o }
    default: return { stops: [{ at: 0, color: 'red' }, { at: 1, color: pick(r, ['blue', 'green']) }] }
  }
}

function element(r: R, odd: boolean): Record<string, unknown> {
  const e: Record<string, unknown> = { id: ids(r, 'e', odd), type: pick(r, ['text', 'shape', 'image']), x: int(r, 900), y: int(r, 500) }
  for (let i = int(r, 5); i-- > 0;) e[pick(r, ['w', 'h', 'fill', 'html', 'fx', 'style', 'src'])] = value(r)
  return e
}
function slide(r: R, odd: boolean): Record<string, unknown> {
  const s: Record<string, unknown> = { id: ids(r, 's', odd), elements: Array.from({ length: int(r, 5) }, () => element(r, odd)) }
  if (r() < 0.5) s.background = value(r)
  if (r() < 0.3) s.notes = pick(r, ['', 'note', 'n'])
  return s
}
function deck(r: R, odd: boolean): BentoDoc {
  const d = newDoc() as unknown as Record<string, unknown>
  d.slides = Array.from({ length: 1 + int(r, 5) }, () => slide(r, odd))
  d.assets = { a1: 'data:image/png;base64,' + 'A'.repeat(2000), a2: 'data:x' }
  d.theme = { bg: '#000', fonts: ['a', 'b'] }
  return d as unknown as BentoDoc
}

/** One random change, in place, as the editor and a collaborator make them. */
function mutate(r: R, doc: BentoDoc, odd: boolean) {
  const d = doc as unknown as Record<string, unknown> & { slides: Record<string, unknown>[] }
  const slides = d.slides
  const s = slides.length ? pick(r, slides) : undefined
  const els = (s?.elements ?? []) as Record<string, unknown>[]
  const e = els.length ? pick(r, els) : undefined
  switch (int(r, 16)) {
    case 0: if (e) e.x = int(r, 900); break
    case 1: if (e) e[pick(r, ['w', 'fill', 'html', 'fx', 'new'])] = value(r); break
    case 2: if (e) { const k = pick(r, Object.keys(e).filter((x) => x !== 'id')); if (k) delete e[k] } break
    case 3: if (e) { const k = pick(r, Object.keys(e).filter((x) => x !== 'id')); if (k) { const v = e[k]; delete e[k]; e[k] = v } } break // same values, new key order
    case 4: { // a nested value changed in place
      const v = e && Object.values(e).find((x) => x && typeof x === 'object') as Record<string, unknown> | unknown[] | undefined
      if (Array.isArray(v)) v.push(1)
      else if (v) (v as Record<string, unknown>)[pick(r, ['k', 'color', 'stops'])] = value(r, 1)
      break
    }
    case 5: if (s) els.splice(int(r, els.length + 1), 0, element(r, odd)); break
    case 6: if (e) els.splice(els.indexOf(e), 1); break
    case 7: if (els.length > 1) els.push(els.splice(int(r, els.length), 1)[0]); break
    case 8: slides.splice(int(r, slides.length + 1), 0, slide(r, odd)); break
    case 9: if (s && slides.length > 1) slides.splice(slides.indexOf(s), 1); break
    case 10: if (slides.length > 1) slides.unshift(slides.splice(int(r, slides.length), 1)[0]); break
    case 11: if (s) s[pick(r, ['background', 'notes', 'layout'])] = value(r); break
    case 12: d.theme = r() < 0.5 ? value(r) : { ...(d.theme as object), bg: pick(r, ['#fff', '#111']) }; break
    case 13: (d.assets as Record<string, unknown>)[pick(r, ['a1', 'a3', 'a4'])] = 'data:image/png;base64,' + pick(r, ['B', 'C']).repeat(int(r, 3000)); break
    case 14: delete (d.assets as Record<string, unknown>)[pick(r, ['a1', 'a2', 'a3'])]; break
    default: if (e) e.x = undefined; break
  }
}

const copyDoc = (d: BentoDoc) => JSON.parse(JSON.stringify(d)) as BentoDoc
const entries = (m: { keys(): IterableIterator<string>; get(k: string): string | undefined }) => [...m.keys()].map((k) => [k, m.get(k)])
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const deltaJ = (d: Delta | ref.Delta) => JSON.stringify([[...d.before], [...d.after]])

// ------------------------------------------------------------ index and fold

row(`index, fold: ${SEEDS} seeds against the reference`, () => {
for (let seed = 1; seed <= SEEDS; seed++) {
  const r = rng(seed)
  const odd = seed % 3 === 0
  const doc = deck(r, odd)
  let idx: Index = indexDoc(doc)
  let rIdx = ref.indexDoc(doc)
  const d = emptyDelta()
  const rd = ref.emptyDelta()
  for (let step = 0; step < 25; step++) {
    mutate(r, doc, odd)
    const next = indexDoc(doc, idx)
    const rNext = ref.indexDoc(doc)
    const a = entries(next), b = entries(rNext)
    if (!same(a, b)) { ok(false, `seed ${seed} step ${step}: places differ from the reference`); break }
    ok(next.size === rNext.size, `seed ${seed} step ${step}: size`)
    // a fresh index agrees with the incremental one
    ok(same(entries(indexDoc(doc)), b), `seed ${seed} step ${step}: fresh index agrees`)
    // has/get on places that are not there
    ok(!next.has(`P${SEP}nope${SEP}x${SEP}y`) && !next.has('Q') && next.get(`E${SEP}`) === undefined, `seed ${seed}: absent places`)
    fold(d, idx, next)
    ref.fold(rd, rIdx, rNext)
    if (deltaJ(d) !== deltaJ(rd)) { ok(false, `seed ${seed} step ${step}: folded step differs (order included)`); break }
    idx = next
    rIdx = rNext
  }
}
})

// ------------------------------------------------------------------- applyBack

row(`applyBack: ${SEEDS} seeds, others' changes between the step and its undo`, () => {
for (let seed = 1; seed <= SEEDS; seed++) {
  const r = rng(10_000 + seed)
  const odd = seed % 4 === 0
  const start = deck(r, odd)
  const doc = copyDoc(start)
  const i0 = indexDoc(doc)
  for (let n = 1 + int(r, 4); n-- > 0;) mutate(r, doc, odd)
  const i1 = indexDoc(doc, i0)
  const d = emptyDelta(); fold(d, i0, i1)
  const rd = ref.emptyDelta(); ref.fold(rd, ref.indexDoc(start), ref.indexDoc(doc))
  ok(deltaJ(d) === deltaJ(rd), `seed ${seed}: the step`)
  // others, now and then
  for (let n = r() < 0.4 ? 0 : int(r, 4); n-- > 0;) mutate(r, doc, odd)
  const live = doc
  const liveJ = JSON.stringify(live)
  // the store's carry: a change `finish` makes is in the inverse
  const rr = r()
  const fin = (x: BentoDoc) => { if (rr < 0.2) (x as unknown as Record<string, unknown>).title = 'finished' }
  const got = applyBack(live, d, fin, r() < 0.5 ? indexDoc(live, i1) : undefined)
  const want = ref.applyBack(JSON.parse(liveJ), rd, fin)
  ok(JSON.stringify(live) === liveJ, `seed ${seed}: live is not touched`)
  ok(JSON.stringify(got.doc) === JSON.stringify(want.doc), `seed ${seed}: the undone document`)
  ok(deltaJ(got.inverse) === deltaJ(want.inverse), `seed ${seed}: the inverse (order included)`)
  ok(got.kept === want.kept && got.skipped === want.skipped, `seed ${seed}: kept ${got.kept}/${want.kept}, skipped ${got.skipped}/${want.skipped}`)
  ok(same(entries(got.index), entries(ref.indexDoc(want.doc))), `seed ${seed}: the index it returns`)
  // and the redo: the inverse taken back on the undone document
  const redo = applyBack(got.doc, got.inverse, undefined, got.index)
  const rRedo = ref.applyBack(JSON.parse(JSON.stringify(want.doc)), want.inverse)
  ok(JSON.stringify(redo.doc) === JSON.stringify(rRedo.doc) && deltaJ(redo.inverse) === deltaJ(rRedo.inverse), `seed ${seed}: the redo`)
}
})

// ------------------------------------------------------- what JSON would copy

row('applyBack copies as JSON did', () => {
  const doc = newDoc() as unknown as Record<string, unknown>
  doc.slides = [{ id: 's', elements: [{ id: 'e', x: 1, gone: undefined, neg: -0, nan: NaN, list: [1, undefined, () => 1], when: new Date(0) }] }]
  const d = emptyDelta()
  const got = applyBack(doc as unknown as BentoDoc, d)
  const want = ref.applyBack(doc as unknown as BentoDoc, ref.emptyDelta())
  ok(JSON.stringify(got.doc) === JSON.stringify(want.doc), 'the same JSON')
  const e = (got.doc.slides[0].elements[0] as unknown as Record<string, unknown>)
  ok(!('gone' in e) && Object.is(e.neg, 0) && e.nan === null && JSON.stringify(e.list) === '[1,null,null]' && e.when === '1970-01-01T00:00:00.000Z', 'no undefined, -0 as 0, NaN as null, a Date as its string')
})

// An id with SEP in it indexes flat, and its places split as the reference
// splits them: a step that added slide "a␟b" and then deleted slide "a" (and
// on one slide, element "x␟y" then "x") is undone as the reference undoes it.
row('ids with SEP: a removal before a re-add of the same first part', () => {
  const mk = () => {
    const d = newDoc() as unknown as { slides: { id: string; elements: { id: string }[] }[] }
    d.slides = [{ id: 'a', elements: [] }, { id: 'k', elements: [{ id: 'x' }] }]
    return d
  }
  const doc = mk()
  const i0 = indexDoc(doc as unknown as BentoDoc), r0 = ref.indexDoc(doc as unknown as BentoDoc)
  doc.slides.push({ id: `a${SEP}b`, elements: [] })
  doc.slides[1].elements.push({ id: `x${SEP}y` })
  const i1 = indexDoc(doc as unknown as BentoDoc, i0), r1 = ref.indexDoc(doc as unknown as BentoDoc)
  doc.slides.splice(0, 1)
  doc.slides[0].elements.splice(0, 1)
  const i2 = indexDoc(doc as unknown as BentoDoc, i1), r2 = ref.indexDoc(doc as unknown as BentoDoc)
  const d = emptyDelta(); fold(d, i0, i1); fold(d, i1, i2)
  const rd = ref.emptyDelta(); ref.fold(rd, r0, r1); ref.fold(rd, r1, r2)
  ok(deltaJ(d) === deltaJ(rd), 'the step')
  const got = applyBack(doc as unknown as BentoDoc, d)
  const want = ref.applyBack(JSON.parse(JSON.stringify(doc)), rd)
  ok(JSON.stringify(got.doc) === JSON.stringify(want.doc), `the undone document: ${JSON.stringify(got.doc.slides)}`)
  ok(deltaJ(got.inverse) === deltaJ(want.inverse) && got.kept === want.kept && got.skipped === want.skipped, 'the inverse, kept, skipped')
})

// Found in review: an own "__proto__" key (JSON.parse makes one) stays a
// value in every undo, an array hole is null as JSON makes it, and a property
// name with SEP that splits as `id` (or `elements`) renames what later places
// of the same step still find, as find() did.
row('applyBack: __proto__, holes, a place that renames', () => {
  const run = (prevJ: string, nextJ: string) => {
    const prev = JSON.parse(prevJ) as BentoDoc, next = JSON.parse(nextJ) as BentoDoc
    const d = emptyDelta(); fold(d, indexDoc(prev), indexDoc(next))
    const rd = ref.emptyDelta(); ref.fold(rd, ref.indexDoc(prev), ref.indexDoc(next))
    const got = applyBack(next, d), want = ref.applyBack(JSON.parse(nextJ) as BentoDoc, rd)
    return { got, want, same: JSON.stringify(got.doc) === JSON.stringify(want.doc) && deltaJ(got.inverse) === deltaJ(want.inverse) }
  }
  const base = (e2x: number, meta = '{"__proto__":{"admin":true},"k":1}') =>
    `{"slides":[{"id":"s1","elements":[{"id":"e1","meta":${meta}},{"id":"e2","x":${e2x}}]}]}`
  const p = run(base(5), base(99))
  const meta = (p.got.doc.slides[0].elements[0] as unknown as { meta: Record<string, unknown> }).meta
  ok(p.same && Object.keys(meta).includes('__proto__') && meta.admin === undefined, 'an own __proto__ stays an own value, and is not in the inverse')
  const holes = newDoc() as unknown as { slides: unknown[] }
  // eslint-disable-next-line no-sparse-arrays
  holes.slides = [{ id: 's', elements: [{ id: 'e', list: [1, , 3] }] }]
  const h = applyBack(holes as unknown as BentoDoc, emptyDelta())
  ok(1 in ((h.doc.slides[0].elements[0] as unknown as { list: unknown[] }).list), 'a hole is copied as null')
  const r1 = run(`{"slides":[{"id":"s1","elements":[{"id":"e","id\\u001fk":"z","x":1}]}]}`, `{"slides":[{"id":"s1","elements":[{"id":"e","id\\u001fk":"w","x":2}]}]}`)
  ok(r1.same, `an element place that renames: ${JSON.stringify(r1.got.doc.slides)}`)
  const r2 = run(`{"slides":[{"id":"s1","id\\u001fk":"z","bg":1,"elements":[{"id":"e","x":1}]}]}`, `{"slides":[{"id":"s1","id\\u001fk":"w","bg":2,"elements":[{"id":"e","x":2}]}]}`)
  ok(r2.same, `a slide place that renames: ${JSON.stringify(r2.got.doc.slides)}`)
})

// -------------------------------------------------------------- the bounds

row('one change re-indexes one unit', () => {
  const doc = newDoc()
  doc.slides = Array.from({ length: 300 }, (_, i) => ({ id: `s${i}`, elements: Array.from({ length: 10 }, (_, j) => ({ id: `e${j}`, type: 'shape', x: j, fill: { stops: [{ at: 0, color: 'red' }] } })) })) as unknown as BentoDoc['slides']
  const a = indexDoc(doc)
  const unitsOf = (ix: Index) => ix.slideUnits
  const b = indexDoc(doc, a)
  ok(unitsOf(b).every((u, i) => u === unitsOf(a)[i]) && b.headUnit === a.headUnit, 'nothing changed: every unit is the previous one')
  ;(doc.slides[150].elements[3] as unknown as { fill: { stops: { color: string }[] } }).fill.stops[0].color = 'blue' // in place, deep
  const c = indexDoc(doc, b)
  ok(unitsOf(c).filter((u, i) => u !== unitsOf(b)[i]).length === 1, 'a deep change in place: one slide unit is new')
  const s = c.slideUnit('s150')!, p = b.slideUnit('s150')!
  ok(s.els.filter((e, i) => e !== p.els[i]).length === 1, '… and in it one element unit')
  ok(c.get(`P${SEP}s150${SEP}e3${SEP}fill`) === '\u0000' + JSON.stringify({ stops: [{ at: 0, color: 'blue' }] }), '… with the new value')
  const step = emptyDelta(); fold(step, b, c)
  ok(step.after.size === 1, 'the fold visits only what changed')
})

row('the undo and redo stacks keep to their byte budget', () => {
  const MB = 1024 * 1024
  const doc = newDoc()
  doc.slides = [{ id: 's', elements: [] }] as unknown as BentoDoc['slides']
  ;(doc as unknown as { assets: Record<string, string> }).assets = { a: 'x' }
  const st = new Store(doc, 64 * MB)
  for (let i = 0; i < 30; i++) st.commit(() => { (st.doc as unknown as { assets: Record<string, string> }).assets.a = String.fromCharCode(65 + i).repeat(4 * MB) })
  const u = st.historyUsage()
  ok(u.bytes <= u.limit, `30 swaps of a 4 MB picture: ${(u.bytes / MB).toFixed(1)} MB held, limit ${u.limit / MB} MB`)
  ok(u.undo > 3 && u.undo < 30, `the oldest steps went first (${u.undo} kept)`)
  ok(st.undo() !== null, 'the newest step still undoes')
  ok(st.undo() !== null && st.redo() !== null, 'and the one before, and its redo')
  const big = new Store(newDoc(), 1 * MB)
  big.commit(() => { (big.doc as unknown as { assets: Record<string, string> }).assets = { a: 'y'.repeat(4 * MB) } })
  ok(big.historyUsage().undo === 1 && big.historyUsage().bytes > MB, 'one step over the limit by itself stays')
  ok(big.undo() !== null, 'and undoes')
  // counted once however many steps hold the same string
  if (!live.HistoryBudget) throw new Error('no HistoryBudget')
  const budget = new live.HistoryBudget()
  const pic = 'p'.repeat(10 * 1024)
  const s1: Delta = { before: new Map([['M\u001fassets\u001fa', undefined]]), after: new Map([['M\u001fassets\u001fa', pic]]) }
  const s2: Delta = { before: new Map([['M\u001fassets\u001fa', pic]]), after: new Map([['M\u001fassets\u001fa', undefined]]) }
  budget.add(s1); const one = budget.bytes
  budget.add(s2)
  ok(budget.bytes < one * 2 - pic.length, 'a picture two steps hold is counted once')
  budget.remove(s1); budget.remove(s2)
  ok(budget.bytes === 0, 'nothing held, nothing counted')
  // redo after the budget dropped the oldest: the stack still pairs
  const st2 = new Store(newDoc(), 16 * MB)
  for (let i = 0; i < 10; i++) st2.commit(() => { (st2.doc as unknown as { title: string }).title = `t${i}`; (st2.doc as unknown as { assets: Record<string, string> }).assets = { a: String(i).repeat(3 * MB) } })
  while (st2.undo()) { /* to the bottom */ }
  const back = st2.historyUsage()
  ok(back.bytes <= back.limit && back.redo >= 1, `undone to the bottom, redo kept within the limit (${back.redo} steps)`)
  while (st2.redo()) { /* to the top */ }
  ok((st2.doc as unknown as { title: string }).title === 't9', 'redone to the top')
})

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
