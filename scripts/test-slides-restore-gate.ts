#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A document kept in this browser is gated before it replaces the open one.
//
// BUNDLED, not run directly — untrusted.ts imports extensionless — and run
// from the repo root (it reads editor.ts from there):
//
//   slides/node_modules/.bin/esbuild scripts/test-slides-restore-gate.ts --bundle \
//     --platform=node --format=esm --outfile="$TMPDIR/test-slides-restore-gate.mjs" \
//     && node "$TMPDIR/test-slides-restore-gate.mjs"
//
// WHAT THIS PROVES. The "Restore your unsaved changes?" snapshot and every
// Version history entry live in IndexedDB under the deck's docId — and on
// file:// that store is shared by every local document. Restore used to hand
// the stored JSON straight to store.replaceDoc. Now (slides/src/restoregate.ts):
//   1. a snapshot never brings identity or capability: docId, collab and
//      readonly are the OPEN FILE's, present or absent, whatever it carries;
//   2. its content passes the untrusted gate a pasted clip does — unknown
//      keys, bad enums and malformed elements are dropped, not kept;
//   3. an honest snapshot of a real deck comes back as it went in, key for
//      key (nothing legitimate is lost to the gate);
//   4. something that is not a document, or has no slide left, is never
//      offered;
//   5. every restore path in the editor goes through the gate — no raw
//      replaceDoc of stored JSON remains;
//   6. no SIZE costs content: whatever a file can hold comes back whole, while
//      every shape, colour, URL and nesting check stays as strict, and the
//      checks stay linear on a value of megabytes, and on one long key with
//      many drops under it;
//   7. what is still left out is named (`lost`), by slide and element, and the
//      editor asks before it replaces the open document;
//   8. opening a deck does not run the gate: whatever is in the stored copy,
//      the banner needs a parse and a comparison, and a copy that cannot be
//      compared is still offered.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gateRestored } from '../slides/src/restoregate.ts'
import * as autosave from '../slides/src/autosave.ts'
const { docContentKey } = autosave
// The CI red-on-base check overlays this rig on the previous implementation.
const sameRecoveryContent: (a: BentoDoc, b: BentoDoc) => boolean = Reflect.get(autosave, 'sameRecoveryContent') ?? ((a, b) => docContentKey(a) === docContentKey(b))
import { LIMITS } from '../slides/src/untrusted.ts'
import { starterDoc } from '../slides/src/starterdeck.ts'
import { defaultChart, defaultCode, defaultImage, defaultMedia, defaultShape, defaultTable, defaultText, newDoc, type BentoDoc } from '../slides/src/model.ts'

let failures = 0
let checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) }
  else console.log(`  ok    ${msg}`)
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
// the same document regardless of key order (the gate rebuilds each element
// key by key, type first, as the paste gate does)
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)
const root = process.cwd()

const live = starterDoc()
live.collab = { v: 2, room: 'wLIVEROOM', key: 'live-key', on: true } as unknown as BentoDoc['collab']

console.log('identity and capability are the open file\'s\n')
{
  const snap = clone(live) as unknown as Record<string, unknown>
  snap.docId = 'some-other-deck'
  snap.collab = { v: 2, room: 'wOTHERROOM', key: 'other-key', on: true }
  snap.readonly = true
  const g = gateRestored(JSON.stringify(snap), live)
  ok(!!g && g.doc.docId === live.docId, `docId stays the open file's (${g?.doc.docId})`)
  ok(!!g && JSON.stringify(g.doc.collab) === JSON.stringify(live.collab), 'collab stays the open file\'s room and key')
  ok(!!g && g.doc.readonly === undefined, 'a snapshot cannot turn the deck into a present-only player')
}
{
  const noCollab = clone(live); delete noCollab.collab
  const snap = clone(live) as unknown as Record<string, unknown>
  snap.collab = { v: 2, room: 'wOTHERROOM', key: 'other-key', on: true }
  const g = gateRestored(JSON.stringify(snap), noCollab)
  ok(!!g && g.doc.collab === undefined, 'a deck with no live session does not gain one from a snapshot')
}
{
  // a snapshot that simply OMITS the identity still gets the open file's
  const snap = clone(live) as unknown as Record<string, unknown>
  delete snap.collab
  const g = gateRestored(JSON.stringify(snap), live)
  ok(!!g && JSON.stringify(g.doc.collab) === JSON.stringify(live.collab), 'a snapshot without collab still restores into the open file\'s live session')
}
{
  const snap = clone(live) as unknown as Record<string, unknown>
  snap.template = true
  const g = gateRestored(JSON.stringify(snap), live)
  ok(!!g && g.doc.docId === live.docId && !('template' in g.doc), 'a `template` flag does not re-mint the identity or survive')
}

console.log('\ncontent passes the untrusted gate\n')
{
  const snap = clone(live) as unknown as Record<string, any>
  snap.notAField = 'x'
  const el = snap.slides[0].elements[0]
  el.notAKey = 'x'
  snap.slides[0].transition = 'not-a-transition'
  snap.slides[1].elements.push({ type: 'no-such-type', id: 'junk', x: 0, y: 0, w: 10, h: 10 })
  snap.theme.nested = { deep: { deeper: 1 } }
  const g = gateRestored(JSON.stringify(snap), live)
  const s = g ? JSON.stringify(g.doc) : ''
  ok(!!g && !('notAField' in g.doc), 'an unknown document key is dropped')
  ok(!!g && !('notAKey' in (g.doc.slides[0].elements[0] as object)), 'an unknown element key is dropped')
  ok(!!g && g.doc.slides[0].transition !== 'not-a-transition', 'an enum outside the format\'s literals is dropped')
  ok(!!g && !s.includes('"junk"'), 'an element of an unknown type is dropped')
  ok(!!g && !('deep' in ((g.doc.theme as Record<string, object>).nested ?? {})), 'a settings object keeps plain values, one nested level at most')
  ok(!!g && g.dropped.length >= 5, `the drops are reported (${g?.dropped.length})`)
}

console.log('\nan honest snapshot round-trips\n')
{
  const g = gateRestored(JSON.stringify(live), live)
  ok(!!g && canon(g.doc) === canon(live), 'the starter deck (every feature it shows) comes back identical, key for key')
  ok(!!g && g.dropped.length === 0, `nothing is dropped from it (${g?.dropped.map((d) => d.path).join(', ') || 'none'})`)
}

{
  const differentlyOrdered = clone(live)
  const first = differentlyOrdered.slides[0].elements[0] as unknown as Record<string, unknown>
  differentlyOrdered.slides[0].elements[0] = Object.fromEntries(Object.entries(first).reverse()) as unknown as typeof differentlyOrdered.slides[0]['elements'][number]
  const g = gateRestored(JSON.stringify(differentlyOrdered), differentlyOrdered)
  ok(!!g && docContentKey(g.doc) === docContentKey(differentlyOrdered), 'recovery comparison ignores object key order after the gate rebuilds an element')
}
{
  // The case the user hit (#895): elements made the way the editor makes them
  // (id first), saved, reopened. The gate rebuilds each one type first, so a
  // key that minds property order offered Restore for an unchanged deck.
  const made = newDoc()
  made.slides[0].elements.push(
    defaultText(), defaultShape('rect'), defaultTable(), defaultCode(),
    defaultChart({ xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [1, 2] }] }),
    defaultImage('data:image/png;base64,iVBORw0KGgo='), defaultMedia('video', 'https://example.com/v.mp4'),
  )
  const g = gateRestored(JSON.stringify(made), made)
  ok(!!g && g.dropped.length === 0, `an editor-made element of every kind passes the gate whole (${g?.dropped.map((d) => d.path).join(', ') || 'none dropped'})`)
  ok(!!g && docContentKey(g.doc) === docContentKey(made), 'and the unchanged deck does not offer Restore')
}
console.log('\nmedia-aware recovery comparison\n')
{
  const a = newDoc(), b = clone(a)
  a.assets = { '2': 'two', '1': 'one', image: 'line\n"\\😀', other: 'same' }
  b.assets = { other: 'same', image: 'line\n"\\😀', '1': 'one', '2': 'two' }
  const agrees = (x: BentoDoc, y: BentoDoc) => sameRecoveryContent(x, y) === (docContentKey(x) === docContentKey(y))
  ok(sameRecoveryContent(a, b) && agrees(a, b), 'same media and reordered keys are equivalent')
  b.assets.image += '!'
  ok(!sameRecoveryContent(a, b) && agrees(a, b), 'one changed asset is detected')
  b.assets.image = a.assets.image
  delete b.assets.other
  ok(!sameRecoveryContent(a, b) && agrees(a, b), 'asset deletion is detected')
  b.assets.replacement = 'same'
  ok(!sameRecoveryContent(a, b) && agrees(a, b), 'different asset key with same value is detected')
  b.assets = { ...a.assets }
  b.title += '!'
  ok(!sameRecoveryContent(a, b) && agrees(a, b), 'metadata change is detected with unchanged assets')
  b.title = a.title
  b.modified = '2026-12-08T00:00:00Z'
  ok(sameRecoveryContent(a, b) && agrees(a, b), 'volatile metadata remains ignored')
  delete a.assets; delete b.assets
  ok(sameRecoveryContent(a, b) && agrees(a, b), 'absent assets are equivalent')
  b.assets = {}
  ok(!sameRecoveryContent(a, b) && agrees(a, b), 'absent and empty asset maps remain distinct')
  a.assets = { odd: 7 } as unknown as BentoDoc['assets']
  b.assets = { odd: 7 } as unknown as BentoDoc['assets']
  ok(sameRecoveryContent(a, b) && agrees(a, b), 'non-string map conservatively uses legacy comparison')
}
{
  const a = newDoc(), b = clone(a)
  const payload = 'A'.repeat(999_980)
  a.assets = Object.fromEntries(Array.from({ length: 135 }, (_, i) => ['asset-' + i, payload + String(i).padStart(20, '0')]))
  b.assets = Object.fromEntries(Object.entries(a.assets).reverse())
  const original = JSON.stringify
  let serializedChars = 0
  JSON.stringify = ((...args: any[]) => {
    const result = (original as any)(...args)
    if (typeof result === 'string') serializedChars += result.length
    return result
  }) as typeof JSON.stringify
  try {
    ok(sameRecoveryContent(a, b), '135 MB media maps compare equal without whole-map serialization')
    ok(serializedChars < 1_000_000, 'large-media recovery comparison encodes less than 1 MB of metadata rather than 270 MB of media')
  } finally { JSON.stringify = original }
  console.log('Recovery comparison JSON characters: ' + serializedChars + '; avoided media characters: 270000000')
}

console.log('\nno size costs the author content\n')
{
  const big = (n: number) => 'The quick brown fox. '.repeat(Math.ceil(n / 21)).slice(0, n)
  // one over-size item per deck, so one failure never hides another
  const cases: Array<[string, (d: BentoDoc) => void]> = [
    ['a slide of 5,001 shapes', (d) => { d.slides[0].elements = Array.from({ length: LIMITS.elements + 1 }, (_, i) => defaultShape('rect', { id: 'r' + i })) }],
    ['a text box over 64 KiB', (d) => { d.slides[0].elements = [defaultText({ html: big(LIMITS.html + 1) })] }],
    ['a code block over 64 KiB', (d) => { d.slides[0].elements = [defaultCode({ content: big(LIMITS.html + 1) })] }],
    ['speaker notes over 64 KiB', (d) => { d.slides[0].notes = big(LIMITS.html + 1) }],
    ['a table of 2,001 rows', (d) => { const t = defaultTable(); t.rows = Array.from({ length: LIMITS.rows + 1 }, () => ({ cells: t.columns.map(() => ({ html: 'x' })) })); d.slides[0].elements = [t] }],
    ['a line chart of 10,001 points', (d) => { d.slides[0].elements = [defaultChart({ xAxis: { type: 'category', data: Array.from({ length: 10_001 }, (_, i) => 'p' + i) }, yAxis: { type: 'value' }, series: [{ type: 'line', data: Array.from({ length: 10_001 }, (_, i) => i) }] })] }],
    ['501 comments, one over 4,000 characters', (d) => { d.slides[0].comments = Array.from({ length: LIMITS.comments + 1 }, (_, i) => ({ id: 'c' + i, author: 'A', text: i ? 'x' : big(LIMITS.prose + 1), at: '2026-01-01' })) as BentoDoc['slides'][number]['comments'] }],
    ['a video over 32 MiB as base64', (d) => { d.assets = { clip: 'data:video/mp4;base64,' + 'A'.repeat(LIMITS.asset) }; d.slides[0].elements = [defaultMedia('video', 'asset:clip')] }],
    ['2,001 assets', (d) => { d.assets = Object.fromEntries(Array.from({ length: LIMITS.assets + 1 }, (_, i) => ['a' + i, 'data:,x'])) }],
    ['a title over 1,000 characters', (d) => { d.title = big(1001) }],
    ['501 design tokens', (d) => { d.theme.tokens = { set: Object.fromEntries(Array.from({ length: 501 }, (_, i) => ['c' + i, { type: 'color', values: { default: '#123456' } }])) } as BentoDoc['theme']['tokens'] }],
    ['501 slides', (d) => { d.slides = Array.from({ length: LIMITS.slides + 1 }, (_, i) => ({ ...clone(d.slides[0]), id: 's' + i })) }],
  ]
  for (const [what, make] of cases) {
    const d = newDoc()
    make(d)
    const g = gateRestored(JSON.stringify(d), d)
    ok(!!g && sameRecoveryContent(g.doc, d) && g.dropped.length === 0, `${what} comes back whole`)
  }
}
{
  // The strictness that is not about size is untouched, at any size.
  const d = newDoc()
  const pad = 'x'.repeat(LIMITS.html)
  let deep: unknown = 1
  for (let i = 0; i < 200; i++) deep = { a: deep }
  d.slides[0].elements = [
    defaultText({ id: 'keep' }), defaultShape('rect', { id: 'url', fill: 'url(https://evil.example/' + pad + ')' }),
    defaultShape('rect', { id: 'css', fill: 'red;}' + pad }), defaultImage('javascript:' + pad), defaultChart(deep as never),
    defaultShape('rect', { id: 'stroke', stroke: '" onmouseover="' + pad }),
  ]
  d.assets = { ['a">' + pad]: 'data:,x' }
  const g = gateRestored(JSON.stringify(d), d)
  const els = g?.doc.slides[0].elements ?? []
  ok(els.map((e) => e.id).join() === 'keep,stroke' && !('stroke' in els[1]) && !Object.keys(g!.doc.assets ?? {}).length,
    `a remote paint, a css break-out, a javascript: source and a bottomless option are still refused (kept: ${els.map((e) => e.id).join() || 'nothing'})`)
}
{
  // A ceiling that is gone must not leave a pattern that goes quadratic.
  const N = 4_000_000
  const d = newDoc()
  d.slides[0].elements = [
    defaultShape('rect', { id: 'a', fill: 'url' + ' '.repeat(N) + 'x' }), defaultShape('rect', { id: 'b', fill: 'url('.repeat(N / 4) }),
    defaultShape('rect', { id: 'c', fill: 'url(#' + 'a'.repeat(N) }), defaultText({ id: 'd', html: '<'.repeat(N), fontFamily: ' '.repeat(N) + ';' }),
    { ...defaultShape('path'), d: 'M0 0' + ' '.repeat(N) + '!' }, defaultImage('a'.repeat(N) + '"'),
  ]
  const t0 = performance.now()
  gateRestored(JSON.stringify(d), d)
  const ms = performance.now() - t0
  ok(ms < 10_000, `28 MB of values written to stall a pattern pass the gate in ${Math.round(ms)} ms`)
}
{
  // a palette reference allows white space in five places; 4,000 spaces took 7 s
  const long = (n: number) => {
    const d = newDoc()
    d.slides[0].elements = [{ ...defaultShape('rect', { id: 'r' }), themeRefs: { fill: 'accent1' + ' '.repeat(n) + 'x' } }]
    d.slides[0].themeRefs = { background: 'accent1 +' + ' '.repeat(n) + '10' + ' '.repeat(n) + 'x' }
    const t0 = performance.now()
    gateRestored(JSON.stringify(d), d)
    return performance.now() - t0
  }
  const ms = long(4_000)
  ok(ms < 1_000, `a palette reference with 4,000 spaces inside passes the gate in ${Math.round(ms)} ms`)
  if (ms < 1_000) ok(long(4_000_000) < 5_000, 'and one with 4 million')
}
{
  // One long key with many refused values under it: every report path repeated
  // the key, so 48 KB took 2 s and 95 KB took 24 s. Compared at two sizes, so a
  // slow machine cannot fail it.
  const ms = (n: number, make: (key: string, many: Record<string, unknown>) => object) => {
    const json = JSON.stringify({ ...live, ...make('k'.repeat(n / 2), Object.fromEntries(Array.from({ length: n / 20 }, (_, i) => ['a' + i, [[1]]]))) })
    const t0 = performance.now()
    gateRestored(json, live)
    return performance.now() - t0
  }
  const shapes: Array<[string, (key: string, many: Record<string, unknown>) => object]> = [
    ['theme', (k, many) => ({ theme: { ...live.theme, [k]: many } })],
    ['meta', (k, many) => ({ meta: { [k]: many } })],
  ]
  for (const [name, make] of shapes) {
    const small = Math.max(25, ms(12_000, make)), large = ms(48_000, make)
    const linear = large < small * 12
    ok(linear, `a long key under ${name} costs in proportion to the copy (12 KB ${Math.round(small)} ms, 48 KB ${Math.round(large)} ms)`)
    if (linear) ok(ms(2_000_000, make) < 20_000, 'and 2 MB of it passes too')
  }
  const d = { ...clone(live), meta: Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => ['m' + i, [[1]]])) }
  d.slides[0].elements = Array.from({ length: 30_000 }, () => ({ type: 'none' })) as never
  const g = gateRestored(JSON.stringify(d), live)
  ok(!!g && g.dropped.length <= 10_002 && g.lost?.length <= 10_002 && g.lost.at(-1)?.field === '…', `60,000 refused parts are listed up to a bound, and the list says it goes on (${g?.lost?.length})`)
}
{
  // Paths name a long key by its first 80 characters, so many drops can point at
  // one real key. Each looked it up and listed what it holds: 989 KB took 74 s.
  const K = 'k'.repeat(80)
  const theme = (drops: number, zeros: number) => ({ ...live.theme, ...Object.fromEntries(Array.from({ length: drops }, (_, i) => [K + i, [[1]]])), [K + '…']: Array(zeros).fill(0) })
  const ms = (n: number) => {
    const json = JSON.stringify({ ...live, theme: theme(n / 200, n / 4) })
    const t0 = performance.now()
    gateRestored(json, live)
    return performance.now() - t0
  }
  ms(10_000)
  const small = Math.max(25, ms(50_000)), large = ms(200_000)
  const linear = large < small * 12
  ok(linear, `many drops that name one big value cost in proportion (50 KB ${Math.round(small)} ms, 200 KB ${Math.round(large)} ms)`)
  if (linear) ok(ms(2_000_000) < 20_000, 'and 2 MB of it passes too')
  const g = gateRestored(JSON.stringify({ ...live, theme: { ...live.theme, [K + 'a']: [['work']], [K + '…']: [] } }), live)
  ok(g?.lost?.length === 1, `a real key that equals a shortened one does not hide the loss (${JSON.stringify(g?.lost?.map((l) => l.field?.slice(-3)))})`)
  let more: unknown[] | undefined
  try { more = gateRestored(JSON.stringify({ ...live, 'slides/99/elements/0/x': 1 }), live)?.lost } catch { /* judged below */ }
  ok(more?.length === 1, 'a key written to look like a path past the last slide is named, not thrown on')
}
{
  // a pattern repeated over megabytes ran out of stack, and the throw lost the offer
  const d = newDoc()
  d.theme.brand = { logo: 'data:image/png' + ';a=b'.repeat(3_000_000) + ';base64,AA', name: 'Acme' }
  let g: ReturnType<typeof gateRestored> = null, err = ''
  try { g = gateRestored(JSON.stringify(d), d) } catch (e) { err = String(e) }
  ok(!!g && g.doc.theme.brand?.name === 'Acme' && !g.doc.theme.brand.logo, `12 million characters of logo parameters are refused, and the rest restored (${err || 'no error'})`)
}
{
  // Nesting keeps a ceiling, for the call stack, but one no real deck reaches.
  const nested = (n: number) => {
    let bool = defaultShape('rect', { id: 'b0' }) as ReturnType<typeof defaultShape>
    let option: unknown = 1
    for (let i = 1; i <= n; i++) {
      bool = { ...defaultShape('rect', { id: 'b' + i }), bool: { op: 'union', shapes: [bool, defaultShape('rect', { id: 'c' + i })] } } as typeof bool
      option = { a: option }
    }
    const d = newDoc()
    d.slides[0].elements = [bool, defaultChart(option as never)]
    return { d, g: gateRestored(JSON.stringify(d), d) }
  }
  const real = nested(20)
  ok(!!real.g && sameRecoveryContent(real.g.doc, real.d), 'a boolean and a chart option nested 20 deep come back whole')
  const wild = nested(80).g as { doc: BentoDoc; lost?: Array<{ type?: string; field?: string }> } | null
  ok(!!wild && wild.doc.slides[0].elements.length === 1 && wild.lost?.map((l) => [l.type, l.field].join(' ')).join() === 'shape bool,chart ',
    `80 deep is refused and named (${JSON.stringify(wild?.lost)})`)
}

console.log('\nwhat is left out is named\n')
{
  type Lost = { slide?: number; type?: string; field?: string }
  const lostOf = (d: unknown) => ((gateRestored(JSON.stringify(d), live) as unknown as { lost?: Lost[] } | null)?.lost ?? [{ field: 'no report' }])
    .map((l) => [l.slide, l.type, l.field].filter((x) => x !== undefined).join(' '))
  ok(lostOf(live).join() === '', 'nothing, for an honest snapshot')
  const d = clone(live) as unknown as Record<string, any>
  d.slides[1].elements = [{ ...defaultShape('rect'), fill: 'expression(1)' }, { ...defaultText(), color: 'url(x)', align: 'sideways' }, { type: 'text', id: 'nohtml' }]
  d.slides[2].notes = 7
  d.slides[2].transition = 'spin'
  d.assets = { ...d.assets, broken: 7 }
  d.slides[0].background = ''
  const lost = lostOf(d)
  ok(lost.join(' | ') === '2 shape | 2 text color | 2 text align | 3 transition | assets/broken | 2 elements', `by slide, element and field; an empty value is not a loss (${lost.join(' | ')})`)
}

console.log('\nnot a document → never offered\n')
ok(gateRestored('not json', live) === null, 'unparseable text')
ok(gateRestored('[]', live) === null, 'a JSON array')
ok(gateRestored(JSON.stringify({ format: 'something/else', slides: [{ id: 's' }] }), live) === null, 'another format')
ok(gateRestored(JSON.stringify({ ...clone(live), slides: [{ no: 'id' }] }), live) === null, 'a document with no slide that survives the gate')

console.log('\nwhat opening a deck asks of a stored copy\n')
{
  const offered: ((json: string, live: BentoDoc) => boolean) | undefined = Reflect.get(autosave, 'recoveryOffered')
  ok(!!offered, 'there is a check for the banner alone')
  if (offered) {
    const with_ = (o: object) => JSON.stringify({ ...clone(live), ...o })
    ok(!offered(JSON.stringify(live), live), 'the deck that is open is not offered back')
    ok(offered(with_({ title: 'edited' }), live), 'a deck with other content is')
    for (const [what, json] of [['unparseable text', 'x'], ['another format', with_({ format: 'other' })], ['a deck with no slide of ours', with_({ slides: [{ no: 'id' }] })]]) {
      ok(!offered(json, live), `${what} is not`)
    }
    const deep = `{"theme":${'{"a":'.repeat(200_000)}1${'}'.repeat(200_000)},${with_({ theme: undefined }).slice(1)}`
    let r: unknown
    try { r = offered(deep, live) } catch (e) { r = String(e) }
    ok(r === true, `a copy nested too deep to compare is still offered (${r})`)
  }
}
{
  // Complete copies held inside a recovery copy (autosave.ts HELD) are not document data.
  const g = gateRestored(JSON.stringify({ ...clone(live), heldCopies: [{ at: 1, doc: clone(live) }] }), live)
  ok(!!g && !g.dropped.length && !('heldCopies' in g.doc), 'a held copy beside the document is neither restored into it nor called lost')
}

console.log('\nevery restore path uses the gate\n')
{
  const src = readFileSync(join(root, 'slides/src/editor/editor.ts'), 'utf8')
  const check = src.slice(src.indexOf('private async checkRecovery()'), src.indexOf('private async checkRecovery()') + 1400)
  // to the end of the method (its closing brace at class indent), not a fixed byte count that goes stale as the banner grows
  const bannerAt = src.indexOf('private showRecoveryBanner(')
  const banner = src.slice(bannerAt, src.indexOf('\n  }\n', bannerAt))
  const historyAt = src.indexOf('private async openVersionHistory()')
  const history = src.slice(historyAt, src.indexOf('\n  }\n', historyAt))
  ok(/recoveryOffered\(snap\.json, doc\)/.test(check) && !/gateRestored\(/.test(check), 'opening a deck asks only whether to offer the copy; the gate waits for Restore')
  ok(/!sameRecoveryContent\(/.test(readFileSync(join(root, 'slides/src/autosave.ts'), 'utf8')), 'the recovery offer uses the media-aware comparison')
  ok(/gateRestored\(snap\.json, this\.store\.doc\)[\s\S]*replaceDoc\(gated\.doc\)/.test(banner), 'Restore gates against the CURRENT document, then applies the gated one')
  ok(/gateRestored\((?:v|snapshot)\.json, this\.store\.doc\)[\s\S]*replaceDoc\(gated\.doc\)/.test(history), 'Version history restore gates the same way')
  ok(/listVersionSummaries\(doc\.docId\)/.test(history) && /await readVersion\(doc\.docId, v\.id\)/.test(history), 'Version history loads only the selected version body')
  const askAt = src.indexOf('private async askPartialRestore(')
  ok(/await this\.confirmPartialRestore\(lost, kept\)\) return false[\s\S]*now === kept/.test(src.slice(askAt, src.indexOf('\n  }\n', askAt))), 'a No restores nothing, and a yes counts only while the copy is where the dialog said')
  for (const [name, body] of [['Restore', banner], ['Version history', history]] as const) {
    ok(/gated\.lost\.length[\s\S]*askPartialRestore\(gated\.lost[\s\S]*replaceDoc\(gated\.doc\)/.test(body), `${name} names a loss and asks before it replaces the document`)
  }
  ok(!/replaceDoc\((recovered|JSON\.parse\(v\.json\)|JSON\.parse\(snap\.json\))\)/.test(src), 'no raw replaceDoc of stored JSON remains')
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
