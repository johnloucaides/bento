// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Undo that reverts only this person's own step.
//
// An undo step used to be the whole document as it was before the step, and
// undo put that whole document back. In a deck others edit live, that also
// took back whatever THEY had done since: their new elements, their property
// changes, their text. A step is now the set of values it changed, before and
// after, each at the place it lives:
//
//   D␟key            a document-level value (theme, title, …)
//   M␟map␟key        one entry of a per-key map (assets, blobs)
//   O                the slide order
//   S␟slide          a slide exists;   s␟slide␟key   one of its properties
//   o␟slide          the element order on that slide
//   E␟slide␟el       an element exists; P␟slide␟el␟key one of its properties
//
// Undo is three-way per place: a value still as the step left it goes back to
// what it was before; a value someone has changed since is left as it is. An
// element (or slide) the step ADDED is removed only if nobody has changed it
// since; otherwise it stays, and the caller says so. Orders are merged: what
// the step moved goes back unless someone reordered since, and anything
// restored goes back beside the neighbour it had. The document's identity
// (docId, collab, readonly, template) and `modified` are never in a step.
//
// DOM-free; scripts/test-slides-undo.ts drives it through the Store.

import type { BentoDoc } from './model'
import { FROM_LIVE } from './restoregate'

const SEP = '\u001f'
const SKIP_DOC = new Set<string>(['slides', 'modified', ...FROM_LIVE])
const MAPS = new Set(['assets', 'blobs'])

// A string is kept as itself, so a picture's data URI is never copied or
// re-read on each change (equal references compare at once); anything else,
// and any string that itself starts with NUL, is NUL + its JSON. So every
// value has exactly one encoding and decodes back to itself.
const enc = (v: unknown): string => (typeof v === 'string' && !v.startsWith('\u0000') ? v : '\u0000' + JSON.stringify(v))
const dec = (v: string): unknown => (v.startsWith('\u0000') ? JSON.parse(v.slice(1)) : v)

/** One step: the values it changed, before and after (undefined = absent). */
export interface Delta {
  before: Map<string, string | undefined>
  after: Map<string, string | undefined>
}

const J = JSON.stringify
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
type Rec = Record<string, unknown>

// ---------------------------------------------------------------- the index
//
// place -> the value there, encoded (enc); absent = not in the index. It is
// read like a Map (get, has, keys, size), and its keys come in the order the
// document has them: the document's values, the slide order, then each slide
// (its values, its element order, then each element's values).
//
// Indexing a large deck on every change used to cost the whole deck each time
// (#87): every place re-encoded into a new Map of hundreds of thousands of
// entries. The index is now kept in units, one per element, one per slide and
// one for the document, and indexDoc(doc, prev) takes from `prev` every unit
// whose values are still the same, so a change costs about what it changed
// plus a walk that compares, without encoding or allocating, what it did not.
// fold() skips the units two indexes share. A deck whose ids do not make each
// unit's places its own (a repeated slide id, an element id repeated on one
// slide, an id with SEP in it, an id that is not a string) is indexed as one
// flat Map, as before; the places and their order are the same either way.

/** The values of one unit: its own places, in order, and what to compare next time. */
interface Unit {
  /** place -> enc(value), in the document's order */
  readonly m: Map<string, string>
  /** the property names the places came from, in order (for the document: the places) */
  readonly names: string[]
  /** each value as it was: the string, the primitive, or a copy of the object */
  readonly raws: unknown[]
  /** each value encoded (the same strings as in `m`) */
  readonly encs: string[]
}
interface ElUnit extends Unit { readonly id: string }
interface SlideUnit extends Unit {
  readonly id: string
  readonly elIds: string[]
  readonly els: ElUnit[]
  readonly byId: Map<string, ElUnit>
}

export class Index {
  private constructor(
    private readonly head: Unit | null,
    private readonly order: string | null,
    private readonly slides: SlideUnit[],
    private readonly byId: Map<string, SlideUnit>,
    private readonly flat: Map<string, string> | null,
  ) {}

  /** @internal indexDoc builds these */
  static units(head: Unit, order: string, slides: SlideUnit[], byId: Map<string, SlideUnit>) { return new Index(head, order, slides, byId, null) }
  /** @internal */
  static flatMap(m: Map<string, string>) { return new Index(null, null, [], new Map(), m) }

  /** @internal */ get headUnit() { return this.head }
  /** @internal */ get slideUnits() { return this.slides }
  /** @internal */ slideUnit(id: string) { return this.byId.get(id) }
  /** @internal */ get isFlat() { return this.flat !== null }

  get(k: string): string | undefined {
    if (this.flat) return this.flat.get(k)
    const c = k.charCodeAt(0)
    if (k === 'O') return this.order!
    if (c === 68 /* D */ || c === 77 /* M */) return this.head!.m.get(k)
    const a = k.indexOf(SEP)
    if (a !== 1) return undefined
    const b = k.indexOf(SEP, 2)
    const sid = b < 0 ? k.slice(2) : k.slice(2, b)
    const s = this.byId.get(sid)
    if (!s) return undefined
    if (c === 83 /* S */ || c === 115 /* s */ || c === 111 /* o */) return s.m.get(k)
    if (c !== 69 /* E */ && c !== 80 /* P */) return undefined
    if (b < 0) return undefined
    const e3 = k.indexOf(SEP, b + 1)
    const e = s.byId.get(e3 < 0 ? k.slice(b + 1) : k.slice(b + 1, e3))
    return e?.m.get(k)
  }

  has(k: string): boolean { return this.get(k) !== undefined }

  *keys(): IterableIterator<string> {
    if (this.flat) { yield* this.flat.keys(); return }
    yield* this.head!.m.keys()
    yield 'O'
    for (const s of this.slides) yield* slideKeys(s)
  }

  get size(): number {
    if (this.flat) return this.flat.size
    let n = this.head!.m.size + 1
    for (const s of this.slides) { n += s.m.size; for (const e of s.els) n += e.m.size }
    return n
  }
}

function* slideKeys(s: SlideUnit): IterableIterator<string> {
  yield* s.m.keys()
  for (const e of s.els) yield* e.m.keys()
}

// A copy of a value to compare with next time, and the comparison. Only
// plain JSON shapes are copied; anything else never compares equal, so it is
// encoded again and compared by its encoding. Equal here means the same
// keys in the same order and the same primitives, so the same JSON.
const OPAQUE = Symbol('opaque')
/** A copied object: its keys in order and their values' copies. */
class Snap { constructor(readonly k: string[], readonly v: unknown[]) {} }
const plain = (v: object) => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null }
function snap(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint' ? OPAQUE : v
  if (Array.isArray(v)) return v.map(snap)
  if (!plain(v)) return OPAQUE
  const k = Object.keys(v)
  return new Snap(k, k.map((x) => snap((v as Rec)[x])))
}
// for…in visits own keys in Object.keys order, then any inherited ones; an
// inherited one only makes the count differ, which is "not the same"
function same(v: unknown, s: unknown): boolean {
  if (v === null || typeof v !== 'object') return v === s && s !== OPAQUE
  if (Array.isArray(v)) {
    if (!Array.isArray(s) || s.length !== v.length) return false
    for (let i = 0; i < v.length; i++) if (!same(v[i], s[i])) return false
    return true
  }
  if (!(s instanceof Snap) || !plain(v)) return false
  let i = 0
  for (const k in v) {
    if (k !== s.k[i] || !same((v as Rec)[k], s.v[i])) return false
    i++
  }
  return i === s.k.length
}
/** Does `v` encode to `e`, where `raw` is what it was when `e` was taken? Never true wrongly. */
const unchanged = (v: unknown, raw: unknown, e: string): boolean =>
  typeof v === 'string' ? enc(v) === e : same(v, raw) || enc(v) === e

/** The unit for `obj`'s own values (all but `id`, and a slide's `elements`), or null if `prev` still holds them all. */
function propsUnit(obj: Rec, slide: boolean, prev: Unit | undefined): Unit | null {
  if (!prev || !plain(obj)) return buildUnit
  let i = 0
  for (const k in obj) {
    if (k === 'id' || (slide && k === 'elements')) continue
    const v = obj[k]
    if (v === undefined) continue
    if (prev.names[i] !== k || !unchanged(v, prev.raws[i], prev.encs[i])) return buildUnit
    i++
  }
  return i === prev.names.length ? null : buildUnit
}
/** propsUnit's "build it again" (a marker, so the walk allocates nothing). */
const buildUnit: Unit = { m: new Map(), names: [], raws: [], encs: [] }

/** The unit for `obj`'s own values: `lead` (its existence), then a place per value. */
function makeUnit(obj: Rec, slide: boolean, lead: string, pre: string): Unit {
  const m = new Map<string, string>([[lead, '1']])
  const names: string[] = []
  const raws: unknown[] = []
  const encs: string[] = []
  for (const k of Object.keys(obj)) {
    if (k === 'id' || (slide && k === 'elements')) continue
    const v = obj[k]
    if (v === undefined) continue
    const e = enc(v)
    names.push(k)
    raws.push(typeof v === 'string' ? v : snap(v))
    encs.push(e)
    m.set(pre + k, e)
  }
  return { m, names, raws, encs }
}

const ownId = (id: unknown): id is string => typeof id === 'string' && !id.includes(SEP)
/** indexDoc's "index it flat" (thrown from inside the walk). */
const FLAT = Symbol('flat')

/** The places of `doc`. With `prev` (an index of an earlier state), every unit still the same is taken from it. */
export function indexDoc(doc: BentoDoc, prev?: Index): Index {
  const slides = Array.isArray(doc.slides) ? doc.slides : []
  const p = prev && !prev.isFlat ? prev : undefined
  try {
    const head = headUnit(doc as unknown as Rec, p?.headUnit ?? undefined)
    const units: SlideUnit[] = []
    const byId = new Map<string, SlideUnit>()
    const ids: string[] = []
    for (const s of slides) {
      // ids that keep each unit's places its own, or the flat index
      if (!ownId(s.id) || byId.has(s.id)) throw FLAT
      const u = slideUnit(s as unknown as Rec & { id: string }, p?.slideUnit(s.id))
      units.push(u)
      byId.set(s.id, u)
      ids.push(s.id)
    }
    return Index.units(head, enc(ids), units, byId)
  } catch (err) {
    if (err !== FLAT) throw err
    return Index.flatMap(flatIndex(doc))
  }
}

function headUnit(d: Rec, prev: Unit | undefined): Unit {
  // the document's places are few: name them in full and compare those
  const names: string[] = []
  const vals: unknown[] = []
  for (const [k, v] of Object.entries(d)) {
    if (SKIP_DOC.has(k) || v === undefined) continue
    if (MAPS.has(k) && isObj(v)) { for (const [mk, mv] of Object.entries(v)) { names.push(`M${SEP}${k}${SEP}${mk}`); vals.push(mv) } continue }
    names.push(`D${SEP}${k}`)
    vals.push(v)
  }
  if (prev && prev.names.length === names.length) {
    let ok = true
    for (let i = 0; i < names.length && ok; i++) ok = prev.names[i] === names[i] && unchanged(vals[i], prev.raws[i], prev.encs[i])
    if (ok) return prev
  }
  const m = new Map<string, string>()
  const raws: unknown[] = []
  const encs: string[] = []
  for (let i = 0; i < names.length; i++) {
    const v = vals[i]
    const e = enc(v)
    raws.push(typeof v === 'string' ? v : snap(v))
    encs.push(e)
    m.set(names[i], e)
  }
  return { m, names, raws, encs }
}

function slideUnit(s: Rec & { id: string }, prev: SlideUnit | undefined): SlideUnit {
  const sid = s.id
  const els = (Array.isArray(s.elements) ? s.elements : []) as (Rec & { id: string })[]
  let sameOrder = !!prev && prev.elIds.length === els.length
  for (let i = 0; sameOrder && i < els.length; i++) sameOrder = prev!.elIds[i] === els[i].id
  const props = propsUnit(s, true, prev) // null: prev holds the slide's own values
  if (sameOrder && props === null) {
    // the usual case: walk the elements, allocate only if one changed
    let i = 0
    for (; i < els.length; i++) if (propsUnit(els[i], false, prev!.els[i]) !== null) break
    if (i === els.length) return prev!
  }
  const elIds: string[] = []
  const units: ElUnit[] = []
  const byId = new Map<string, ElUnit>()
  for (const e of els) {
    if (!ownId(e.id) || byId.has(e.id)) throw FLAT
    const pe = prev?.byId.get(e.id)
    const u: ElUnit = pe && propsUnit(e, false, pe) === null ? pe
      : { ...makeUnit(e, false, `E${SEP}${sid}${SEP}${e.id}`, `P${SEP}${sid}${SEP}${e.id}${SEP}`), id: e.id }
    elIds.push(e.id)
    units.push(u)
    byId.set(e.id, u)
  }
  const base = props === null && prev ? prev : makeUnit(s, true, `S${SEP}${sid}`, `s${SEP}${sid}${SEP}`)
  let m = base.m
  if (base !== prev || !sameOrder) {
    // the slide's own places, then its element order (its elements follow, in their units)
    m = new Map(base === prev ? [...prev.m].filter(([k]) => k.charCodeAt(0) !== 111 /* o */) : base.m)
    m.set(`o${SEP}${sid}`, enc(elIds))
  }
  return { m, names: base.names, raws: base.raws, encs: base.encs, id: sid, elIds, els: units, byId }
}

/** The index as one Map, for a deck whose ids do not keep each unit's places its own. */
function flatIndex(doc: BentoDoc): Map<string, string> {
  const m = new Map<string, string>()
  const d = doc as unknown as Rec
  for (const [k, v] of Object.entries(d)) {
    if (SKIP_DOC.has(k) || v === undefined) continue
    if (MAPS.has(k) && isObj(v)) { for (const [mk, mv] of Object.entries(v)) m.set(`M${SEP}${k}${SEP}${mk}`, enc(mv)); continue }
    m.set(`D${SEP}${k}`, enc(v))
  }
  const slides = Array.isArray(doc.slides) ? doc.slides : []
  m.set('O', enc(slides.map((s) => s.id)))
  for (const s of slides) {
    m.set(`S${SEP}${s.id}`, '1')
    for (const [k, v] of Object.entries(s as unknown as Rec)) {
      if (k === 'id' || k === 'elements' || v === undefined) continue
      m.set(`s${SEP}${s.id}${SEP}${k}`, enc(v))
    }
    const els = Array.isArray(s.elements) ? s.elements : []
    m.set(`o${SEP}${s.id}`, enc(els.map((e) => e.id)))
    for (const e of els) {
      m.set(`E${SEP}${s.id}${SEP}${e.id}`, '1')
      for (const [k, v] of Object.entries(e as unknown as Rec)) {
        if (k === 'id' || v === undefined) continue
        m.set(`P${SEP}${s.id}${SEP}${e.id}${SEP}${k}`, enc(v))
      }
    }
  }
  return m
}

export const emptyDelta = (): Delta => ({ before: new Map(), after: new Map() })
export const isEmpty = (d: Delta) => d.after.size === 0

/** Add the change prev -> next to `d` (the step goes on: first `before` wins, last `after` wins). */
export function fold(d: Delta, prev: Index, next: Index): void {
  const visit = (k: string) => {
    const a = prev.get(k), b = next.get(k)
    if (a === b) return
    if (!d.before.has(k)) d.before.set(k, a)
    d.after.set(k, b)
    if (d.before.get(k) === b) { d.before.delete(k); d.after.delete(k) }
  }
  if (prev.isFlat || next.isFlat) {
    for (const k of prev.keys()) visit(k)
    for (const k of next.keys()) if (!prev.has(k)) visit(k)
    return
  }
  // The same visits in the same order as over every place, less the units
  // both indexes share, whose places all compare equal.
  const ph = prev.headUnit!, nh = next.headUnit!
  if (ph !== nh) for (const k of ph.m.keys()) visit(k)
  visit('O')
  for (const s of prev.slideUnits) {
    const n = next.slideUnit(s.id)
    if (n === s) continue
    for (const k of s.m.keys()) visit(k)
    for (const e of s.els) if (n?.byId.get(e.id) !== e) for (const k of e.m.keys()) visit(k)
  }
  if (ph !== nh) for (const k of nh.m.keys()) if (!ph.m.has(k)) visit(k)
  for (const s of next.slideUnits) {
    const p = prev.slideUnit(s.id)
    if (p === s) continue
    for (const k of s.m.keys()) if (!p?.m.has(k)) visit(k)
    for (const e of s.els) {
      const pe = p?.byId.get(e.id)
      if (pe === e) continue
      for (const k of e.m.keys()) if (!pe?.m.has(k)) visit(k)
    }
  }
}

const parts = (k: string) => k.split(SEP)

export interface Applied {
  doc: BentoDoc
  /** the step that puts back what this one changed (for redo, or undo of the redo) */
  inverse: Delta
  /** elements (or slides) the step added that stay, because someone changed them since */
  kept: number
  /** values left as they are, because someone changed them since */
  skipped: number
  /** the index of `doc` as `finish` left it */
  index: Index
}

// A copy of the document as JSON would make it (no undefined values, no
// functions, NaN as null), without writing out and reading back every
// picture: strings are shared, as they cannot change.
function jsonCopy(v: unknown): unknown {
  if (v === null) return null
  if (typeof v !== 'object') {
    if (typeof v === 'number') return Number.isFinite(v) ? (v === 0 ? 0 : v) : null
    if (typeof v === 'bigint') return JSON.stringify(v) // throws, as the round trip did
    return typeof v === 'string' || typeof v === 'boolean' ? v : undefined
  }
  if (Array.isArray(v)) {
    // a hole is null too, as JSON makes it (map would keep the hole)
    const a = new Array<unknown>(v.length)
    for (let i = 0; i < v.length; i++) { const c = jsonCopy(v[i]); a[i] = c === undefined ? null : c }
    return a
  }
  if (!plain(v) || typeof (v as Rec).toJSON === 'function') return JSON.parse(JSON.stringify(v)) as unknown
  const o: Rec = {}
  for (const k of Object.keys(v)) {
    const c = jsonCopy((v as Rec)[k])
    if (c === undefined) continue
    // an own "__proto__" (JSON.parse makes one) stays a value, never the prototype
    if (k === '__proto__') Object.defineProperty(o, k, { value: c, enumerable: true, writable: true, configurable: true })
    else o[k] = c
  }
  return o
}

/**
 * Take `d` back on `live`: each place still as the step left it goes back to
 * its `before` value. Returns a new document; `live` is not touched.
 * `finish` runs on the result before the inverse is taken (the store's carry).
 * `liveIndex`, if given, is indexDoc(live) (the store keeps it).
 */
export function applyBack(live: BentoDoc, d: Delta, finish?: (doc: BentoDoc) => void, liveIndex?: Index): Applied {
  const L = liveIndex ?? indexDoc(live)
  const doc = jsonCopy(live) as BentoDoc
  let kept = 0
  let skipped = 0

  // the step's places by the slide (and element) they are under
  const bySlide = new Map<string, string[]>()
  const byEl = new Map<string, string[]>()
  for (const k of d.after.keys()) {
    const p = parts(k)
    if (p[0] === 'O' || p[0] === 'D' || p[0] === 'M') continue
    let l = bySlide.get(p[1]); if (!l) bySlide.set(p[1], (l = [])); l.push(k)
    if (p[0] === 'E' || p[0] === 'P') { const u = `${p[1]}${SEP}${p[2]}`; let m = byEl.get(u); if (!m) byEl.set(u, (m = [])); m.push(k) }
  }
  // the live places under a slide (or an element)
  const liveUnder = (p: string[]): Iterable<string> => {
    if (!L.isFlat) {
      const s = L.slideUnit(p[1])
      if (!s) return []
      if (p[0] === 'S') return slideKeys(s)
      return s.byId.get(p[2])?.m.keys() ?? []
    }
    return [...L.keys()].filter((x) => {
      const q = parts(x)
      if (p[0] === 'S') return q[1] === p[1] && q[0] !== 'O' && q[0] !== 'D' && q[0] !== 'M'
      return (q[0] === 'E' || q[0] === 'P') && q[1] === p[1] && q[2] === p[2]
    })
  }

  // units the step ADDED: removed only if nothing in them changed since
  const keptUnits = new Set<string>()
  const keptSlides = new Set<string>()
  for (const [k, after] of d.after) {
    const p = parts(k)
    if ((p[0] !== 'S' && p[0] !== 'E') || d.before.get(k) !== undefined || after === undefined) continue
    if (!L.has(k)) continue // gone already
    const mine = (p[0] === 'S' ? bySlide.get(p[1]) : byEl.get(`${p[1]}${SEP}${p[2]}`)) ?? []
    let changed = mine.some((x) => parts(x)[0] !== 'o' && L.get(x) !== d.after.get(x))
    if (!changed) for (const x of liveUnder(p)) if (parts(x)[0] !== 'o' && !d.after.has(x)) { changed = true; break }
    if (changed) { keptUnits.add(k); if (p[0] === 'S') keptSlides.add(p[1]); kept++ }
  }
  const unitOf = (p: string[]): string | null => {
    if (p[0] === 'S' || p[0] === 's' || p[0] === 'o') return `S${SEP}${p[1]}`
    if (p[0] === 'E' || p[0] === 'P') return `E${SEP}${p[1]}${SEP}${p[2]}`
    return null
  }
  const inKept = (p: string[]) => { const u = unitOf(p); return !!u && (keptUnits.has(u) || keptSlides.has(p[1])) }

  // the target value of every other place the step changed
  const target = new Map<string, string | undefined>()
  for (const [k, after] of d.after) {
    const p = parts(k)
    if (p[0] === 'O' || p[0] === 'o' || inKept(p)) continue
    const before = d.before.get(k)
    if (p[0] === 'M' && before === undefined) continue // never drop a picture's bytes
    if (L.get(k) !== after) { skipped++; continue } // someone changed it since: theirs stays
    target.set(k, before)
  }

  type SlideT = BentoDoc['slides'][number]
  type ElT = SlideT['elements'][number]
  // 1. slides that come or go
  const present = new Set(doc.slides.map((s) => s.id))
  // (removals are filtered out together, before anything with an id they name is added)
  const goneSlides = new Set<string>()
  const dropSlides = () => { if (goneSlides.size) doc.slides = doc.slides.filter((s) => !goneSlides.has(s.id)); goneSlides.clear() }
  for (const [k, v] of target) {
    const p = parts(k)
    if (p[0] !== 'S') continue
    if (v === undefined) { goneSlides.add(p[1]); present.delete(p[1]) }
    else if (!present.has(p[1])) {
      if (goneSlides.has(p[1])) dropSlides()
      doc.slides.push({ id: p[1], elements: [] } as unknown as SlideT)
      present.add(p[1])
    }
  }
  dropSlides()
  // lookups by id, as find() would answer; a value written to a place named
  // `id` or `elements` (a name with SEP in it splits that way) drops them
  let slides: Map<string, SlideT> | null = null
  const slideOf = (id: string) => {
    if (!slides) { slides = new Map(); for (const s of doc.slides) if (!slides.has(s.id)) slides.set(s.id, s) }
    return slides.get(id)
  }
  // 2. elements that come or go
  const elsOf = new Map<SlideT, Set<string>>()
  const goneEls = new Map<SlideT, Set<string>>()
  for (const [k, v] of target) {
    const p = parts(k)
    if (p[0] !== 'E') continue
    const s = slideOf(p[1])
    if (!s) { if (v !== undefined) skipped++; continue }
    let ids = elsOf.get(s); if (!ids) elsOf.set(s, (ids = new Set(s.elements.map((e) => e.id))))
    if (v === undefined) { let g = goneEls.get(s); if (!g) goneEls.set(s, (g = new Set())); g.add(p[2]); ids.delete(p[2]) }
    else if (!ids.has(p[2])) {
      const g = goneEls.get(s)
      if (g?.has(p[2])) { s.elements = s.elements.filter((e) => !g.has(e.id)); goneEls.delete(s) }
      s.elements.push({ id: p[2] } as unknown as ElT)
      ids.add(p[2])
    }
  }
  for (const [s, g] of goneEls) s.elements = s.elements.filter((e) => !g.has(e.id))
  const els = new Map<SlideT, Map<string, ElT>>()
  const elOf = (s: SlideT, id: string) => {
    let m = els.get(s)
    if (!m) { m = new Map(); for (const e of s.elements) if (!m.has(e.id)) m.set(e.id, e); els.set(s, m) }
    return m.get(id)
  }
  // 3. values
  for (const [k, v] of target) {
    const p = parts(k)
    if (p[0] === 'D') { const r = doc as unknown as Rec; if (v === undefined) delete r[p[1]]; else r[p[1]] = dec(v); continue }
    if (p[0] === 'M') { const r = doc as unknown as Rec; const m = (isObj(r[p[1]]) ? r[p[1]] : (r[p[1]] = {})) as Rec; if (v === undefined) delete m[p[2]]; else m[p[2]] = dec(v); continue }
    if (p[0] === 's') {
      const s = slideOf(p[1]) as unknown as Rec | undefined
      if (!s) continue
      if (v === undefined) delete s[p[2]]; else s[p[2]] = dec(v)
      if (p[2] === 'id' || p[2] === 'elements') { slides = null; els.clear() }
      continue
    }
    if (p[0] === 'P') {
      const s = slideOf(p[1])
      const e = (s && elOf(s, p[2])) as unknown as Rec | undefined
      if (!e) continue
      if (v === undefined) delete e[p[3]]; else e[p[3]] = dec(v)
      if (p[3] === 'id') els.delete(s!)
    }
  }
  // 4. orders: what the step moved goes back unless someone reordered since;
  // anything restored goes back beside the neighbour it had
  const order = <T extends { id: string }>(items: T[], k: string): T[] => {
    const beforeIds = d.before.get(k) ? (dec(d.before.get(k)!) as string[]) : null
    if (!beforeIds) return items
    const byId = new Map(items.map((x) => [x.id, x]))
    const liveIds = L.get(k) ? (dec(L.get(k)!) as string[]) : []
    const afterIds = d.after.get(k) ? (dec(d.after.get(k)!) as string[]) : []
    // nobody reordered since if what the step left and what is here now
    // agree on the ids they share (others may have added or removed some)
    const inLive = new Set(liveIds), inAfter = new Set(afterIds)
    const untouched = J(afterIds.filter((id) => inLive.has(id))) === J(liveIds.filter((id) => inAfter.has(id)))
    let ids: string[]
    const has = new Set<string>()
    const put = (at: number, id: string) => { ids.splice(at, 0, id); has.add(id) }
    if (untouched) {
      ids = beforeIds.filter((id) => byId.has(id))
      for (const id of ids) has.add(id)
      // others' additions: last stays last, otherwise after the one before it
      liveIds.forEach((id, at) => {
        if (has.has(id) || !byId.has(id)) return
        if (at === liveIds.length - 1) { ids.push(id); has.add(id); return }
        let prevId: string | undefined
        for (let j = at - 1; j >= 0; j--) if (has.has(liveIds[j])) { prevId = liveIds[j]; break }
        put(prevId ? ids.indexOf(prevId) + 1 : 0, id)
      })
      for (const x of items) if (!has.has(x.id)) { ids.push(x.id); has.add(x.id) }
    } else {
      ids = items.filter((x) => inLive.has(x.id)).map((x) => x.id)
      for (const id of ids) has.add(id)
      beforeIds.forEach((id, bi) => {
        if (!byId.has(id) || has.has(id)) return
        // the first time it occurs, as indexOf found it
        if (beforeIds.indexOf(id) !== bi) bi = beforeIds.indexOf(id)
        let prevId: string | undefined
        for (let j = bi - 1; j >= 0; j--) if (has.has(beforeIds[j])) { prevId = beforeIds[j]; break }
        put(prevId ? ids.indexOf(prevId) + 1 : 0, id)
      })
      for (const x of items) if (!has.has(x.id)) { ids.push(x.id); has.add(x.id) }
    }
    return ids.map((id) => byId.get(id)!)
  }
  doc.slides = order(doc.slides, 'O')
  for (const s of doc.slides) s.elements = order(s.elements, `o${SEP}${s.id}`)

  finish?.(doc)
  const index = indexDoc(doc, L)
  const inverse = emptyDelta()
  fold(inverse, L, index)
  return { doc, inverse, kept, skipped, index }
}

// ------------------------------------------------------------ what it holds
//
// The undo and redo stacks used to be capped at 100 steps and nothing else
// (#87): 60 swaps of a 20 MB picture kept every version, over a gigabyte. A
// step is now counted in the bytes it keeps: each place's name and value at
// two bytes a character plus a little for the entry, and a value of 1 KiB or
// more (a picture's data URI, a large table) once however many steps hold the
// same string, as a string is shared, never copied, between the document,
// the steps and their inverses. It is an estimate, made from the values the
// steps hold and never from the heap.

const BIG = 1024
const ENTRY = 64

interface Cost { small: number; big: string[] }

export class HistoryBudget {
  private readonly costs = new WeakMap<Delta, Cost>()
  private readonly big = new Map<string, number>()
  private total = 0

  get bytes() { return this.total }

  /** Count `d` (again, if it has grown since it was counted). */
  add(d: Delta) {
    this.remove(d)
    const c: Cost = { small: 0, big: [] }
    const scan = (m: Map<string, string | undefined>) => {
      for (const [k, v] of m) {
        c.small += ENTRY + 2 * k.length
        if (v === undefined) continue
        if (v.length < BIG) c.small += 2 * v.length
        else c.big.push(v)
      }
    }
    scan(d.before)
    scan(d.after)
    this.costs.set(d, c)
    this.total += c.small
    for (const v of c.big) {
      const n = this.big.get(v) ?? 0
      if (n === 0) this.total += 2 * v.length
      this.big.set(v, n + 1)
    }
  }

  /** Stop counting `d`. */
  remove(d: Delta) {
    const c = this.costs.get(d)
    if (!c) return
    this.costs.delete(d)
    this.total -= c.small
    for (const v of c.big) {
      const n = this.big.get(v)!
      if (n === 1) { this.big.delete(v); this.total -= 2 * v.length }
      else this.big.set(v, n - 1)
    }
  }
}
