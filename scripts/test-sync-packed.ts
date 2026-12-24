#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A large text history in a saved file (kernel/src/sync/packed.ts): small, and the
// same history again when the file is opened.
//
//   node scripts/test-sync-packed.ts
//
// One Replace All used to make a file 30 times as large as its text. What is held
// here: the size; that the state read back is the state that was saved, token for
// token; that copies merge as they do with the plain form, also when something else
// changed the document; that a damaged file only costs the history of that text; and
// what an app from before this form does with such a file.

import { register } from 'node:module'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)
const { SyncState } = await import('../slides/src/sync/crdt.ts')
const OLD = (await import('./lib/sync-baseline-frozen.ts')).SyncState as unknown as typeof SyncState

let failures = 0, checks = 0
const ok = (c: boolean, m: string) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const H = (s: string) => console.log(`\n=== ${s} ===`)
const J = JSON.stringify
const clone = <T>(v: T): T => JSON.parse(J(v)) as T

type S = InstanceType<typeof SyncState>
type Saved = ReturnType<S['toFile']>
type Doc = { docId: string; title: string; slides: Array<{ id: string; elements: Array<{ id: string; html: string; [k: string]: unknown }> }> }
type D = Parameters<S['diff']>[0]
const d = (x: Doc) => x as unknown as D

let seed = 7
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const WORDS = 'the ledger of a small harbour town <b>counts</b> every boat &amp; crate that a "careful" clerk saw — 早い 🚢 per day'.split(' ')
const para = (n: number) => { let s = ''; while (s.length < n) s += `${s ? ' ' : ''}${WORDS[rnd(WORDS.length)]}`; return s }
const make = (paras: number, size: number): Doc => ({
  docId: 'packed', title: 'T',
  slides: Array.from({ length: Math.ceil(paras / 10) }, (_, i) => ({ id: `s${i}`, elements: Array.from({ length: 10 }, (_, k) => ({ id: `e${k}`, type: 'text', x: 0, html: para(size) })) })),
})
const each = (x: Doc, f: (html: string, i: number) => string) => { let i = 0; for (const s of x.slides) for (const e of s.elements) e.html = f(e.html, i++) }

/** The state as a saved file has it (a version from before runs: the plain one). */
const saved = (st: S, doc: Doc): Saved => (st.toFile ? (st.toFile as (doc?: unknown) => Saved)(d(doc)) : st.toJSON())

/** One person's copy, with what they send. */
class Copy {
  st: S; doc: Doc
  constructor(st: S, doc: Doc) { this.st = st; this.doc = doc }
  edit(f: (x: Doc) => void) { const was = clone(this.doc); f(this.doc); return clone(this.st.diff(d(was), d(this.doc), { text: true } as never)) }
  file(): { doc: Doc; sync: Saved } { return clone({ doc: this.doc, sync: saved(this.st, this.doc) }) }
  plain(): Saved { return clone(this.st.toJSON()) }
}
const fresh = (who: string, doc: Doc, E = SyncState) => { const c = new Copy(new E(who), clone(doc)); c.st.adopt(d(c.doc)); return c }
const read = (who: string, f: { doc: Doc; sync: Saved }, E = SyncState) => {
  const c = new Copy(E.fromJSON(who, clone(f.sync), d(f.doc)), clone(f.doc)); c.st.adopt(d(c.doc)); return c
}
const texts = (x: Doc) => J(x.slides.map((s) => s.elements.map((e) => e.html)))
/** What `b` holds goes into `a`, as a snapshot in a live session does it. */
const into = (a: Copy, b: Copy) => a.st.mergeSnapshot(d(a.doc), d(clone(b.doc)), b.plain())

H('a small document')
{
  const a = fresh('ann', make(20, 400))
  a.edit((x) => each(x, (h) => h.replaceAll('the', 'our')))
  ok(J(saved(a.st, a.doc)) === J(a.st.toJSON()), 'is written byte for byte as before')
}

H('one Replace All in a large one')
const base = make(240, 1000)
const A = fresh('ann', base)
A.edit((x) => each(x, (h) => h.replaceAll('a', 'uu')))
const file = A.file()
{
  const size = J(texts(A.doc)).length, was = J(A.plain().txt).length, now = J([file.sync.txt, file.sync.runs]).length
  ok(was > 15 * size, `control: the plain history is ${(was / size).toFixed(1)} times the text`)
  ok(now < 2.3 * size, `in the file it is ${(now / size).toFixed(2)} times the text (${now} of ${size})`)
  ok(!!file.sync.runs && !Object.keys(file.sync.txt ?? {}).length, 'every text is in runs')
  const b = read('ann', file)
  ok(J(saved(b.st, b.doc)) === J(file.sync), 'opened and saved again it is the same file')
  ok(J(b.plain()) === J(A.plain()), 'and the history is the same, token for token')
}

H('many people, many small edits, and removed text')
{
  const people = ['ann', 'bob', 'c.d', 'w<1'].map((n) => fresh(n, base))
  for (let round = 0; round < 12; round++) for (const p of people) {
    const ops = p.edit((x) => { for (let k = 0; k < 12; k++) { const s = x.slides[rnd(x.slides.length)], e = s.elements[rnd(10)], at = rnd(e.html.length + 1); e.html = rnd(3) ? e.html.slice(0, at) + para(3 + rnd(30)) + e.html.slice(at) : e.html.slice(0, at) + e.html.slice(at + rnd(40)) } })
    for (const q of people) if (q !== p) q.st.apply(d(q.doc), clone(ops))
  }
  ok(people.every((p) => texts(p.doc) === texts(people[0].doc)), 'control: live, all have the same')
  const f = people[0].file(), b = read('eve', f)
  ok(!!f.sync.runs && J(b.plain()) === J(people[0].plain()), 'the history is the same after opening')
  const again = read('eve', f)
  again.edit((x) => { x.slides[3].elements[3].html += ' more' })
  const third = read('fay', again.file())
  ok(J(third.plain()) === J(again.plain()), 'also after a change to one text, saved and opened once more')
}

H('two copies, changed while apart')
for (const E of [SyncState, OLD]) {
  // B has the document from before the Replace All and edits the same paragraphs
  const run = (packed: boolean) => {
    const b = fresh('bob', base, E)
    b.edit((x) => each(x, (h, i) => (i % 3 ? h : `${h} and Bob`)))
    const a = packed ? read('cat', file) : read('cat', { doc: file.doc, sync: A.plain() })
    a.edit((x) => each(x, (h, i) => (i % 2 ? h : `Cat ${h}`)))
    const b2 = new Copy(E.fromJSON('bob', b.plain()), clone(b.doc)), a2 = packed ? read('cat', a.file()) : a
    into(a2, b); into(b2, a)
    return [a2, b2]
  }
  const [a, b] = run(true), [pa, pb] = run(false)
  const n = (x: Doc, w: string) => texts(x).split(w).length - 1
  const who = E === OLD ? 'with an app from before runs' : 'both of this version'
  ok(texts(a.doc) === texts(b.doc) && n(a.doc, ' and Bob') === 80 && n(a.doc, 'Cat ') === 120, `${who}: both have every edit (${n(a.doc, ' and Bob')}, ${n(a.doc, 'Cat ')})`)
  ok(texts(a.doc) === texts(pa.doc) && texts(b.doc) === texts(pb.doc) && J(a.plain()) === J(pa.plain()), `${who}: exactly as with the plain history`)
}

H('live, after opening')
{
  const a = read('cat', file), b = read('dan', { doc: file.doc, sync: A.plain() })
  const x = a.edit((y) => each(y, (h, i) => (i % 5 ? h : h.slice(0, 100) + 'CAT' + h.slice(120))))
  const y = b.edit((z) => each(z, (h, i) => (i % 4 ? h : h.slice(0, 50) + 'DAN' + h.slice(60))))
  a.st.apply(d(a.doc), y); b.st.apply(d(b.doc), x)
  ok(texts(a.doc) === texts(b.doc) && J(a.plain().txt) === J(b.plain().txt), 'edits both ways end the same as with the plain history')
}

H('the text was changed outside the app, or not stamped after the last edit')
{
  // The engine has to see that history and text differ, and send the whole text. If the
  // history were gone, two copies would each start a new one, and one of them loses.
  const f = clone(file)
  f.doc.slides[0].elements[0].html += ' by hand'
  const say = (sync: Saved) => {
    const c = read('cat', { doc: f.doc, sync }), ops = c.edit((x) => { x.slides[0].elements[0].html += ' cat' }), bob = fresh('bob', base)
    bob.edit((x) => each(x, (h) => `${h} Bob`))
    into(c, bob); into(bob, c)
    return J([c.st.untracked, ops, c.plain(), c.doc, bob.doc])
  }
  ok(!!f.sync.runs && say(f.sync) === say(A.plain()), 'an edit there, and a merge after it, do the same as with the plain history')
}
{
  // The same people do the same things, once with the plain history on the engine as it
  // was released, once with runs in every file. After each step all texts are equal, so
  // no edit is lost that the plain form keeps.
  class Runs extends SyncState { get longHistory() { return true } }
  let seed = 0
  const r = (n: number) => { seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0; return ((seed ^ (seed >>> 13)) >>> 0) % n }
  const ROUNDS = 150
  let steps = 0, outside = 0, kept = 0, first = ''
  const small = make(3, 60)
  const play = (from: number, E: typeof SyncState): string[] => {
    seed = from
    const log: string[] = [], start = clone(small)
    each(start, (h, i) => h + '😀'.repeat(i % 2) + ' <b>x</b> &amp;')
    const all = ['ann', 'bob', 'cat'].map((n) => fresh(n, start, E))
    let n = 0
    const change = (c: Copy) => c.edit((x) => each(x, (h) => {
      const at = r(h.length + 1), what = r(5)
      return what === 0 ? h.replaceAll('a', `u${n++}`) : what === 1 ? h.slice(0, at) + h.slice(at + r(20)) : what < 4 ? `${h.slice(0, at)}[${n++}]${h.slice(at)}` : h
    }))
    for (let k = 0; k < 14; k++) {
      const i = r(3), j = (i + 1 + r(2)) % 3, c = all[i], what = r(6)
      if (what < 2) { const ops = change(c); if (r(2)) for (const o of all) if (o !== c) o.st.apply(d(o.doc), clone(ops)) }
      else if (what < 4) {
        const f = { doc: clone(c.doc), sync: clone(E === (OLD as never) ? c.st.toJSON() : saved(c.st, c.doc)) }
        if (what === 3) { outside++; each(f.doc, (h) => (r(2) ? h : r(2) ? `${h.slice(0, r(h.length))}(${n++})` : h.replace('b', 'b<!---->'))) }
        all[i] = read(['ann', 'bob', 'cat'][i] + k, f, E)
      } else if (what === 4) into(all[j], c)
      else { into(all[j], c); into(c, all[j]) }
      log.push(J([what, all.map((o) => o.doc), all.map((o) => o.st.toJSON().txt)]))
    }
    return log
  }
  for (let round = 1; round <= ROUNDS; round++) {
    const plain = play(round, OLD as unknown as typeof SyncState), runs = play(round, Runs as never)
    const at = plain.findIndex((x, i) => x !== runs[i])
    steps += plain.length
    if (at < 0) kept++
    else first ||= `round ${round}, step ${at}`
  }
  ok(kept === ROUNDS, `${ROUNDS} random stories of three people, ${steps} steps, ${outside / 2} changes from outside: the same texts and history as with the plain form (${kept}${first && `, first difference: ${first}`})`)
}

H('a damaged file')
{
  const nodes = Object.keys(file.sync.runs!.txt)
  let threw = 0, wrong = 0
  const bad: unknown[] = [null, 1, 'x', [], {}, [1, 2], [0, 0, 0, 1e15], [0, 0, 0, -1e15], [9, 1, 0, 5], [0, 0, -5, 5], [0.5, 0, 0, 5], [null, null, null, null]]
  for (const k of ['sd', 'r', 't', 'x', 'pd', 'who', 'txt']) for (const v of bad) {
    const g = clone(file) as unknown as { doc: Doc; sync: { runs: Record<string, unknown> & { txt: Record<string, Record<string, unknown>> } } }
    if (k === 'who' || k === 'txt') g.sync.runs[k] = v
    else g.sync.runs.txt[nodes[0]][k] = v
    try { const c = read('cat', g as never); J(c.st.txt[nodes[0]]); if (texts(c.doc) !== texts(file.doc)) wrong++; c.edit((x) => { x.slides[0].elements[0].html += '!' }); c.file() } catch (e) { threw++; if (threw < 4) console.log(`        ${k} ${J(v)}: ${(e as Error).message}`) }
  }
  ok(!threw && !wrong, `a damaged one opens with its text (${threw} threw, ${wrong} changed)`)
  const g = clone(file)
  g.sync.runs!.txt[nodes[0]].r = [0, 0, 0, 5]
  const a = read('cat', g)
  ok(Object.keys(a.st.txt).length === 239 && a.st.untracked, 'only the damaged text loses its history, and the app says that copies can differ')
}

H('names a program could trip over')
{
  const x = make(240, 1000)
  x.slides[0].id = '__proto__'; x.slides[1].id = 'constructor'
  const a = fresh('__proto__', x)
  a.edit((y) => each(y, (h) => h.replaceAll('a', 'uu')))
  const f = JSON.parse(J({ doc: a.doc, sync: saved(a.st, a.doc) })) as { doc: Doc; sync: Saved }
  ok(J(read('bob', f).plain().txt) === J(a.plain().txt), 'are only names')
}

H('an app from before runs opens the file')
{
  const a = read('old', file, OLD)
  ok(texts(a.doc) === texts(file.doc) && file.sync.untracked === true, 'it shows the text, and says that copies can differ')
  a.edit((x) => { x.title = 'Old'; x.slides[2].elements[0].x = 5; x.slides[4].elements[4].html += ' old' })
  const mine = read('ann', file)
  into(mine, a)
  ok(mine.doc.title === 'Old' && mine.doc.slides[2].elements[0].x === 5, 'what it changes besides text comes back')
  // To such an app these texts have no history, so what it hands on as a snapshot lacks
  // the Replace All. As long as it edits none of them, that costs the others nothing.
  const bob = fresh('bob', base)
  bob.edit((x) => each(x, (h, i) => (i % 2 ? h : `${h} and Bob`)))
  into(bob, read('old', file, OLD))
  const kept = texts(bob.doc).split(' and Bob').length - 1
  into(bob, read('ann', file))
  const both = bob.doc.slides.flatMap((s) => s.elements).every((e, i) => e.html === file.doc.slides[Math.floor(i / 10)].elements[i % 10].html + (i % 2 ? '' : ' and Bob'))
  ok(kept === 120 && both, `reunited with an older copy it takes nobody's edits, and the author's own app brings the rest (${kept}, ${both})`)
  const live = read('old', file, OLD), peer = read('ann', file)
  into(live, peer)
  const ops = live.edit((x) => { x.slides[4].elements[4].html += ' old' })
  peer.st.apply(d(peer.doc), ops)
  ok(texts(live.doc) === texts(peer.doc) && peer.doc.slides[4].elements[4].html.endsWith(' old'), 'and live, where it gets the history first, text too')

  // Known limit. Edited there, such a text starts a second history, and of two histories
  // every version keeps one, by their hashes. The app is released, and nothing in what it
  // sends tells its new history from a real one, so this row only says what happens.
  const alone = read('old', file, OLD), mate = fresh('bob', base), own = read('ann', file)
  alone.edit((x) => each(x, (h) => `${h} Old`))
  mate.edit((x) => each(x, (h) => `${h} Bob`))
  into(own, mate); into(mate, own)
  into(mate, alone); into(own, alone); into(alone, mate)
  const has = (w: string) => mate.doc.slides.flatMap((s) => s.elements).filter((e) => e.html.endsWith(w)).length
  ok(texts(mate.doc) === texts(own.doc) && texts(alone.doc) === texts(own.doc) && has(' Old') + has(' Bob') === 240 && has(' Old') > 0 && has(' Bob') > 0,
    `known limit: a text edited there meanwhile ends as one version, theirs (${has(' Old')}) or the others' (${has(' Bob')}), and the same for all`)
}

console.log(`\n${failures ? `${failures} FAILED of` : 'ALL PASS:'} ${checks} checks`)
process.exit(failures ? 1 : 0)
