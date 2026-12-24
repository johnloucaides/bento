#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large content in a live session: it reaches the others, or its author is told,
// and either way what is edited afterwards arrives.
//
//   node scripts/test-sync-large.ts
//
// Real slides stores, sessions and transports against the real relay Room
// (lib/relay-net.ts). The relay takes frames of 1.9 MB and keeps 96 MB for a room.

import { register } from 'node:module'
import { asksToClose, net } from './lib/relay-net.ts'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)

const online = await import('../kernel/src/sync/online.ts')
const { Store } = await import('../slides/src/store.ts')
const { SyncSession } = await import('../slides/src/sync/session.ts')
const { newDoc } = await import('../slides/src/model.ts')
const FROZEN = await import('./lib/sync-baseline-frozen.ts')

let failures = 0, checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) failures++
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${msg}`)
}
const H = (s: string) => console.log(`\n=== ${s} ===`)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** After a first failure nothing is worth a long wait: the rest is told quickly. */
const until = async (f: () => boolean, ms = 8000) => { for (let i = 0; i < ms / (failures ? 400 : 25) && !f(); i++) await wait(25); return f() }
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
console.warn = () => {}

type El = { id: string; type: string; html?: string; [k: string]: unknown }
type Doc = { docId: string; title: string; slides: Array<{ id: string; notes: string; elements: El[] }>; assets?: Record<string, string>; blobs?: Record<string, unknown>; collab: { room: string; key: string; on?: boolean; owner?: string; ownerPriv?: string; sync?: unknown } }
type Transport = InstanceType<typeof online.OnlineTransport>
type Inner = { roomBytes: number; seq: number; clear(): void; ws: { close(): void } | null }

const text = (id: string, html: string): El => ({ id, type: 'text', x: 0, y: 0, w: 100, h: 50, rot: 0, html })
/** words nobody compresses: `n` characters of them */
const words = (n: number, seed: string) => { let s = ''; for (let i = 0; s.length < n; i++) s += `${seed}${i.toString(36)} `; return s.slice(0, n) }

let made = 0
async function document(fill?: (d: Doc) => void): Promise<Doc> {
  const d = newDoc() as unknown as Doc
  d.docId = `large-${++made}`
  d.collab = await online.mintCollab('ws://relay.rig') as never
  d.collab.on = true
  d.slides[0].elements = [text('t', 'Hello')]
  fill?.(d)
  return d
}
/** Another person's copy, opened from `file` on a computer of its own. */
function open(file: Doc, on = true, computer = `pc-${Math.random()}`) {
  net.computer = computer
  const store = new Store(clone(file) as never)
  const session = new SyncSession(store)
  const doc = () => store.doc as unknown as Doc
  const told: Array<{ code: string; permanent: boolean; snapshot?: boolean }> = []
  session.onNotice((n) => { told.push(n as never) })
  let tr: Transport | undefined
  if (on) session.addTransport((docId, onFrame) => (tr = new online.OnlineTransport(file.collab.room, file.collab.key, docId, onFrame, online.sessionHooks(session), { kind: 'direct', pub: file.collab.owner!, priv: file.collab.ownerPriv! })) as never)
  return {
    doc, session, told,
    tr: () => tr as unknown as Transport & Inner,
    el: (id: string) => doc().slides.flatMap((s) => s.elements).find((e) => e.id === id),
    edit(fn: (d: Doc) => void) { store.commit(() => fn(doc())); session.flush() },
    save(): Doc { session.stampInto(store.doc as never); return clone(doc()) },
    up: () => until(() => tr?.status === 'open'),
    close() { for (const t of (session as unknown as { transports: Array<{ close(): void }> }).transports) t.close(); clearInterval((session as unknown as { heartbeat: never }).heartbeat) },
  }
}
type Copy = ReturnType<typeof open>
const name = (d: Doc) => d.collab.room.split('/d/')[1]
const biggest = () => Math.max(0, ...net.sent.map((f) => f.n))
const same = (a: Copy, b: Copy) => JSON.stringify(a.doc().slides) === JSON.stringify(b.doc().slides) && a.doc().title === b.doc().title

H('one long text, then a small edit')
{
  const file = await document()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  net.sent.length = 0
  const long = words(2_600_000, 'w')
  a.edit((d) => { d.slides[0].elements[0].html = long })
  a.edit((d) => { d.title = 'after it' })
  ok(await until(() => b.doc().title === 'after it', 20_000), `the edit after it arrives (${b.doc().title})`)
  ok(b.el('t')?.html === long, `and so does the text (${b.el('t')?.html?.length} of ${long.length} characters)`)
  ok(biggest() < 1_900_000 && a.told.length === 0, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify(a.told)})`)
  a.edit((d) => { d.slides.push({ ...clone(d.slides[0]), id: 'pasted', elements: [text('p1', words(900_000, 'p')), text('p2', words(900_000, 'q')), text('p3', 'short')] }) })
  ok(await until(() => b.doc().slides.length === 2 && same(a, b), 20_000), 'a pasted slide larger than a frame arrives whole')
  b.edit((d) => { d.slides[0].elements[0].html = `X${long}` })
  ok(await until(() => a.el('t')!.html!.startsWith('X')), 'and the long text stays editable on the other side')
  a.close(); b.close()
}

H('a change no frame can carry')
{
  const file = await document()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  a.edit((d) => { d.slides[0].elements.push({ ...text('big', ''), type: 'chart', data: words(3_000_000, 'c') }) })
  a.edit((d) => { d.title = 'after it' })
  ok(await until(() => b.doc().title === 'after it'), `later changes do not wait for it (${b.doc().title})`)
  ok(a.told.length === 1 && a.told[0].code === 'too-large' && a.told[0].permanent, `its author is told, once (${JSON.stringify(a.told)})`)
  ok(b.told.length === 0 && !b.el('big'), 'nobody else is')
  const file2 = await document()
  const w1 = open(file2, true, 'shared-pc')
  await w1.up()
  w1.edit((d) => { d.slides[0].elements.push({ ...text('big', ''), type: 'chart', data: words(3_000_000, 'c') }) })
  await until(() => w1.told.length > 0)
  const w2 = open(file2, false, 'shared-pc')
  ok(await until(() => !!w2.el('big')), 'another window on the same computer, opened afterwards, has it')
  w1.close(); w2.close()
  a.edit((d) => { d.slides[0].elements.find((e) => e.id === 'big')!.data = 'small now' })
  ok(await until(() => b.el('big')?.data === 'small now'), 'made small enough, it reaches the others')
  a.close(); b.close()
}

const LARGE = (d: Doc) => { d.slides = Array.from({ length: 180 }, (_, i) => ({ ...clone(d.slides[0]), id: `s${i}`, notes: '', elements: [text('t', words(i < 50 ? 2_000 : 11_000, `s${i}_`))] })) }

H('a large document, edited offline in two copies')
{
  const file = await document(LARGE)
  // and a history larger than a frame too
  const first = open(file, false)
  for (let i = 0; i < 50; i++) first.edit((d) => { d.slides[i].elements[0].html = `${d.slides[i].elements[0].html}!` })
  const sent = first.save(); first.close()
  const offline = (fn: (d: Doc) => void) => { const x = open(sent, false); x.edit(fn); const f = x.save(); x.close(); return f }
  const fa = offline((d) => { d.slides[5].elements[0].html = 'from A'; d.title = 'title from A'; d.slides.splice(9, 1) })
  const fb = offline((d) => { d.slides[7].elements[0].html = 'from B'; d.slides.push({ ...clone(d.slides[0]), id: 'new-b', elements: [text('n', 'new from B')] }) })
  net.sent.length = 0
  const a = open(fa), b = open(fb)
  const both = (x: Copy) => x.doc().title === 'title from A' && x.doc().slides.find((s) => s.id === 's5')!.elements[0].html === 'from A' &&
    x.doc().slides.find((s) => s.id === 's7')!.elements[0].html === 'from B' && x.doc().slides.some((s) => s.id === 'new-b') && !x.doc().slides.some((s) => s.id === 's9')
  ok(await until(() => both(a) && both(b), 6_000), `both have both (A ${both(a)}, B ${both(b)})`)
  ok(same(a, b), 'and the same document')
  ok(biggest() < 1_900_000, `in frames the relay takes (longest ${biggest()})`)
  await until(() => !a.tr().owes && !b.tr().owes, 20_000)
  a.close(); b.close()
  const c = open(sent)
  ok(await until(() => both(c), 10_000), 'a third copy gets it from the relay alone')
  await until(() => !c.tr().owes, 20_000); await wait(300)
  const n = net.stored(name(file)), saved = c.save()
  c.close()
  const again = open(saved)
  await again.up(); await wait(1500)
  ok(net.stored(name(file)) === n, `opening it once more adds nothing to the room (${net.stored(name(file)) - n} frames)`)

  // the room grows, and is cleared: the pieces, and a marker that covers the rest
  const t = again.tr()
  for (let i = 0; i < 5; i++) { again.edit((d) => { d.title = `more ${i}` }); await wait(120) }
  t.roomBytes = 40 * 1024 * 1024
  const before = net.stored(name(file))

  t.clear()
  await until(() => net.stored(name(file)) < before, 30_000)
  await wait(300)
  ok(net.stored(name(file)) < before && net.rooms.get(name(file))!.state.store.has('snap'), `a room that holds much is cleared (${before} frames, then ${net.stored(name(file))})`)
  const d = open(sent)
  ok(await until(() => d.doc().title === 'more 4' && same(d, again), 10_000), 'and a copy that joins then has everything')
  again.edit((x) => { x.slides[0].elements[0].html = 'on' })
  ok(await until(() => d.doc().slides[0].elements[0].html === 'on'), 'and goes on live')

  // a released copy: the engine as shipped, given every frame as its session gives it
  const old = new (FROZEN as unknown as { SyncState: new (a: string) => { adopt(d: unknown): void; apply(d: unknown, o: unknown): void; mergeSnapshot(d: unknown, r: unknown, s: unknown): void; gappedActors: string[] } }).SyncState('released')
  const od = clone(sent)
  old.adopt(od)
  const merge = (d2: unknown, s: unknown) => { old.mergeSnapshot(od, d2, s) }
  const tr = new online.OnlineTransport(file.collab.room, file.collab.key, file.docId, (f) => {
    if (f.t === 'ops') old.apply(od, f.ops)
    else if (f.t === 'snap') merge(f.doc, f.state)
  }, { onSnap: merge, getSnapshot: () => ({}) as never, onOpen() {}, onReady: () => false } as never)
  ok(await until(() => JSON.stringify(od.slides) === JSON.stringify(d.doc().slides) && od.title === d.doc().title, 10_000), 'a released copy reads the pieces and ends with the same document')
  tr.close(); again.close(); d.close()
}

H('joining and reconnecting add nothing to the room')
{
  const file = await document()
  const a = open(file)
  await a.up(); await wait(100)
  for (let i = 0; i < 30; i++) { a.edit((d) => { d.title = `t${i}`; d.slides[0].notes = words(20_000, `n${i}`) }); await wait(10) }
  await wait(300); await until(() => !((a.session as unknown as { unstored: Set<string> }).unstored).size); await wait(300)
  const n = net.stored(name(file)), bytes = net.bytes(name(file))
  const more: Copy[] = []
  for (let i = 0; i < 4; i++) { const c = open(file); more.push(c); await c.up(); await wait(150) }
  ok(more.every((c) => c.doc().title === 't29'), 'four more copies join and have everything')
  ok(net.stored(name(file)) === n, `the room holds what it held (${n} frames, now ${net.stored(name(file))}; ${bytes} bytes, now ${net.bytes(name(file))})`)
  a.tr().ws!.close()
  await until(() => a.tr().status !== 'open'); await a.up(); await wait(400)
  ok(net.stored(name(file)) === n, `also after a reconnect (${net.stored(name(file))})`)
  // the relay forgets rooms nobody used for a month
  net.rooms.delete(name(file))
  for (const s of [...net.sockets]) s.close()
  await wait(3000)
  a.edit((d) => { d.title = 'a new room' })
  ok(await until(() => more.every((c) => c.doc().title === 'a new room')), 'a room made anew is filled again')
  const late = open(file)
  ok(await until(() => late.doc().slides[0].notes === a.doc().slides[0].notes && late.doc().title === 'a new room'), 'and a copy that joins it has the edits from before')
  for (const c of [a, late, ...more]) c.close()
}

H('a full room')
{
  const file = await document()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  a.edit((d) => { d.title = 'before' })
  await until(() => b.doc().title === 'before')
  net.fill(name(file), 96 * 1024 * 1024)
  a.edit((d) => { d.title = 'in a full room' })
  ok(await until(() => b.doc().title === 'in a full room', 4000), `makes room, and the edit arrives (${b.doc().title}, told ${JSON.stringify(a.told)})`)
  ok(!a.told.length, 'nobody has to be told')
  a.close(); b.close()
}

const picture = (bytes: number, fill = 'A') => `data:image/png;base64,${fill.repeat(Math.ceil(bytes / 3) * 4)}`

H('a long text history, saved and opened beside an older copy')
{
  const file = await document((d) => { d.slides[0].elements = Array.from({ length: 60 }, (_, i) => text(`e${i}`, words(4000, 'cat '))) })
  const author = open(file, false)
  author.edit((d) => { for (const e of d.slides[0].elements) e.html = e.html!.replaceAll('cat', 'horse') })
  const saved = author.save()
  author.close()
  ok(!!(saved.collab.sync as { runs?: unknown }).runs, 'control: the file holds the history in runs')
  const older = open(file, false, 'desk')
  await wait(200)
  older.edit((d) => { d.slides[0].elements[3].html += ' mine' })
  const later = open(saved, false, 'desk')
  ok(await until(() => same(older, later) && !!later.el('e3')!.html!.endsWith(' mine') && later.el('e3')!.html!.includes('horse')), 'both windows end with both changes')
  for (const c of [older, later]) c.close()
}

H('a text too long for one piece, for somebody who joins')
{
  // Such a text goes as an op of its own, which gets a number of its own. The marker
  // may only claim what was there before it, or whoever joins takes the op for old and
  // shows the text cut off until the last piece is in.
  const file = await document((d) => { d.slides[0].elements = [text('long', words(30_000, 'w'))] })
  const a = open(file, false)
  a.edit((d) => { d.slides[0].elements[0].html += ' end' })
  const vv = () => JSON.stringify((a.session as unknown as { state: { vv: unknown } }).state.vv)
  const before = vv(), got = a.session.pieces(true)!, says = JSON.stringify(got.mark!.state.vv), pieces = JSON.stringify(got.frames)
  ok(vv() !== before, 'control: the op took a number')
  ok(says === before, `the marker claims only what was there before it (${says}, ${before})`)
  a.edit((d) => { d.slides[0].elements[0].html += ' more'; d.title = 'Later' })
  ok(JSON.stringify(got.mark!.state.vv) === before && JSON.stringify(got.frames) === pieces, 'and an edit made while they are on their way changes nothing in them')
  a.close()
}

H('pictures in two windows on one computer, no server')
{
  const file = await document()
  file.collab.on = false
  const a = open(file, false, 'desk'), b = open(file, false, 'desk')
  await wait(50)
  const put = (x: Copy, k: string, v: string) => x.edit((d) => { (d.assets ??= {})[k] = v; d.slides[0].elements.push({ ...text(`i-${k}`, ''), type: 'image', src: `asset:${k}` }) })
  put(a, 'pic', picture(200_000))
  ok(await until(() => !!b.el('i-pic') && b.doc().assets?.pic === a.doc().assets!.pic, 2000), `a large picture shows in the other window (${b.doc().assets?.pic?.length ?? 'missing'})`)
  a.edit((d) => { d.assets!.pic = picture(200_000, 'B') })
  ok(await until(() => b.doc().assets?.pic === a.doc().assets!.pic, 2000), 'also after it was replaced')
  const late = open(file, false, 'desk')
  ok(await until(() => late.doc().assets?.pic === a.doc().assets!.pic, 2000), 'and in a window opened later from the older file')
  b.edit((d) => { delete d.assets!.pic })
  ok(await until(() => !a.doc().assets?.pic && !late.doc().assets?.pic, 2000), 'removed in one, it goes from all')
  const elsewhere = open(file, false, 'laptop')
  await wait(200)
  ok(!elsewhere.doc().assets?.pic, 'control: another computer is not reached this way')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${words(120_000, 'g')}</svg>`
  put(a, 'draw', svg)
  ok(await until(() => b.doc().assets?.draw === svg, 2000), 'a large drawing kept as SVG text arrives too')
  for (const x of [a, b, late, elsewhere]) x.close()
}

H('a picture the relay does not store')
{
  const file = await document()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  a.edit((d) => { (d.assets ??= {}).huge = picture(9_000_000) })
  a.edit((d) => { d.title = 'after it' })
  ok(await until(() => a.told.some((n) => n.code === 'picture-too-large'), 3000), `its author is told (${JSON.stringify(a.told)})`)
  net.blobStatus = 507
  a.edit((d) => { d.assets!.more = picture(300_000) })
  ok(await until(() => a.told.some((n) => n.code === 'picture-room-full'), 3000), `also when the room has no space for pictures (${JSON.stringify(a.told)})`)
  for (let i = 0; i < 5; i++) { a.edit((d) => { d.title = `go on ${i}` }); await wait(30) }
  ok(a.told.length === 2, `once for each picture (${a.told.length})`)
  ok(await until(() => b.doc().title === 'go on 4'), 'and later changes arrive')
  net.blobStatus = null
  a.close(); b.close()
}

H('a picture that was in the file already')
{
  const file = await document((d) => { d.assets = { huge: picture(9_000_000) } })
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  a.edit((d) => { d.title = 'one' })
  await until(() => b.doc().title === 'one')
  b.edit((d) => { d.title = 'two' })
  await until(() => a.doc().title === 'two'); await wait(500)
  ok(!a.told.length && !b.told.length, `is no news to anybody (${JSON.stringify([...a.told, ...b.told])})`)
  a.edit((d) => { d.assets!.huge = picture(9_000_000, 'B') })
  ok(await until(() => a.told.length === 1 && a.told[0].code === 'picture-too-large', 3000), `but one that takes its place is (${JSON.stringify(a.told)})`)
  a.close(); b.close()
}

const chart = (id: string, n: number): El => ({ ...text(id, ''), type: 'chart', data: words(n, 'c') })

H('a large change, saved and opened again before it was made smaller')
{
  const file = await document()
  let a = open(file)
  const b = open(file)
  await a.up(); await b.up(); await wait(100)
  a.edit((d) => { d.slides[0].elements.push(chart('big', 2_400_000)) })
  a.edit((d) => { d.slides.push({ ...clone(d.slides[0]), id: 'noted', notes: words(2_400_000, 'n'), elements: [text('kid', 'on it')] }) })
  await until(() => a.told.length === 2); await wait(300)
  const saved = a.save()
  a.close()
  a = open(saved)
  await a.up(); await wait(1000)
  a.edit((d) => { d.slides[0].elements.find((e) => e.id === 'big')!.data = 'small now' })
  ok(await until(() => b.el('big')?.data === 'small now', 4000), 'an element reaches the others once it is small')
  a.edit((d) => { d.slides[1].notes = 'short' })
  ok(await until(() => b.doc().slides[1]?.notes === 'short' && same(a, b), 4000), 'a slide too')
  a.close(); b.close()
}

H('a slide and an element that fit a frame each, but not together')
{
  const file = await document((d) => { d.slides.push({ ...clone(d.slides[0]), id: 'two' }) })
  const off = open(file, false)
  off.edit((d) => { d.slides[0].notes = words(900_000, 'n') })
  off.edit((d) => { d.slides[0].elements.push(chart('c', 900_000)); d.title = 'both' })
  off.edit((d) => { d.slides.push({ ...clone(d.slides[1]), id: 'new', notes: words(900_000, 'm'), elements: [chart('d', 900_000), text('e', 'small')] }) })
  const saved = off.save(); off.close()
  net.sent.length = 0
  const a = open(saved), b = open(file)
  ok(await until(() => same(a, b), 10_000), `arrive (${b.doc().slides.map((s) => `${s.notes.length}/${s.elements.length}`)})`)
  ok(biggest() < 1_900_000 && !a.told.length, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify(a.told)})`)
  const old = new (FROZEN as unknown as { SyncState: new (a: string) => { adopt(d: unknown): void; apply(d: unknown, o: unknown): void; mergeSnapshot(d: unknown, r: unknown, s: unknown): void } }).SyncState('released')
  const od = clone(file)
  old.adopt(od)
  const tr = new online.OnlineTransport(file.collab.room, file.collab.key, file.docId, (f) => {
    if (f.t === 'ops') old.apply(od, f.ops)
    else if (f.t === 'snap') old.mergeSnapshot(od, f.doc, f.state)
  }, { onSnap: (d: unknown, s: unknown) => old.mergeSnapshot(od, d, s), getSnapshot: () => ({}) as never, onOpen() {}, onReady: () => false } as never)
  ok(await until(() => JSON.stringify(od.slides) === JSON.stringify(a.doc().slides), 10_000), 'also at a released copy')
  tr.close(); a.close(); b.close()
}

H('closing the window while parts are on their way')
{
  const file = await document(LARGE)
  const off = open(file, false)
  off.edit((d) => { for (const s of d.slides) s.notes = words(12_000, s.id) })
  const saved = off.save(); off.close()
  ok(!asksToClose(), 'nothing is on its way: it just closes')
  const a = open(saved), b = open(file)
  ok(await until(() => b.doc().slides.some((s) => s.notes)) && !same(a, b) && asksToClose(), 'the others have a part: the browser asks')
  ok(await until(() => same(a, b) && !a.tr().owes, 15_000) && !asksToClose(), 'they have it all: it just closes')
  a.close(); b.close()
}

H('a room that has grown, with several people in it')
{
  const T = online.OnlineTransport as unknown as { CLEAR_WAIT_MS: number; CLEAR_QUIET_MS: number }
  const was = [T.CLEAR_WAIT_MS, T.CLEAR_QUIET_MS]
  T.CLEAR_WAIT_MS = 300; T.CLEAR_QUIET_MS = 1500
  const file = await document(LARGE)
  const off = open(file, false)
  off.edit((d) => { for (const s of d.slides) s.notes = words(9_000, s.id) })
  const saved = off.save(); off.close()
  const one = open(saved); await one.up(); await until(() => !one.tr().owes && net.stored(name(file)) > 0, 20_000)
  const all = [one, open(saved), open(saved)]
  for (const x of all) await x.up()
  await wait(300)
  const room = net.rooms.get(name(file))!.state.store, before = net.bytes(name(file))
  let most = before
  for (const x of all) x.tr().roomBytes = 40 * 1024 * 1024
  for (const x of all) x.tr().clear() // all at the same moment
  await until(() => { most = Math.max(most, net.bytes(name(file))); return room.has('snap') }, 30_000)
  await wait(300)
  ok(room.has('snap') && most < 2.7 * before, `one of them clears it, the others stop (${before} bytes, at most ${most})`)
  // one that stopped looks once more at what the room lacks, which can take some seconds
  ok(await until(() => all.every((x) => x.tr().roomBytes < 20 * 1024 * 1024 && !x.tr().owes), 15_000), `and all know that it is done (${all.map((x) => x.tr().roomBytes)})`)
  const late = open(file)
  ok(await until(() => same(late, one), 15_000), 'who joins then has everything')
  late.close()
  // nobody asks for it: an edit is enough
  room.delete('snap')
  one.tr().roomBytes = 40 * 1024 * 1024
  one.edit((d) => { d.title = 'one more' })
  ok(await until(() => room.has('snap'), 30_000), 'and it is cleared when it has grown, whatever the number of edits')
  for (const x of all) x.close()

  // while somebody is half way with a long text, whose later parts need the first
  const w = open(file, false)
  w.edit((d) => { d.slides[0].elements[0].html = 'start end' }); w.edit((d) => { d.slides[0].elements[0].html = 'start middle end' })
  const sent = w.save(); w.close()
  const writer = open(sent, false)
  writer.edit((d) => { d.slides[0].elements[0].html = `start ${words(60_000, 'L')} middle end` })
  const long = writer.save(); writer.close()
  net.rooms.delete(name(file))
  const a = open(sent); await a.up(); await wait(300)
  a.edit((d) => { for (const s of d.slides.slice(1, 60)) s.notes = words(9_000, s.id) }); await wait(1500)
  const b = open(long); await b.up()
  await until(() => a.doc().slides[0].elements[0].html!.length > 15_000)
  a.tr().roomBytes = 40 * 1024 * 1024; a.tr().clear()
  await until(() => !b.tr().owes && !!net.rooms.get(name(file))!.state.store.has('snap'), 30_000); await wait(300)
  const c = open(sent)
  ok(await until(() => same(a, c) && same(b, c), 15_000), 'a text on its way in parts stays in order for who joins later')
  for (const x of [a, b, c]) x.close()
  ;[T.CLEAR_WAIT_MS, T.CLEAR_QUIET_MS] = was
}

H('a relay that takes one piece less')
{
  const file = await document(LARGE)
  const off = open(file, false)
  off.edit((d) => { for (const s of d.slides) s.notes = words(12_000, s.id) })
  off.edit((d) => { d.slides[3].elements.push(chart('c', 700_000)) })
  const saved = off.save(); off.close()
  net.frameMax = 800_000; net.refused = 0
  const a = open(saved), b = open(file)
  const got = () => b.doc().slides.filter((s) => s.notes.length === 12_000).length
  ok(await until(() => got() >= 179, 15_000), `the rest goes on (${got()} of 180 slides, ${net.refused} refused)`)
  ok(net.refused === 1 && a.told.length === 1, `and its sender is told once (${JSON.stringify(a.told)})`)
  ok(await until(() => !a.tr().owes, 5000), 'nothing is left waiting')
  net.frameMax = Infinity
  a.close(); b.close()
}

console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nALL PASS (${checks} checks)`)
process.exit(failures ? 1 : 0)
