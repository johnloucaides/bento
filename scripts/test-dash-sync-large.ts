#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Large content in a live workbook: it reaches the others, or its author is told,
// and either way what is edited afterwards arrives.
//
//   node scripts/test-dash-sync-large.ts
//
// Real dash stores, sessions and transports against the real relay Room
// (lib/relay-net.ts). BENTO_DASH=<checkout> runs another version of the app against
// it, and BENTO_DASH_PEER=<checkout> puts an older copy in the same rooms.

import { register } from 'node:module'
import { net } from './lib/relay-net.ts'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)

const load = async (root: string) => ({
  online: await import(`${root}/dash/src/sync/online.ts`),
  ...await import(`${root}/dash/src/store.ts`),
  ...await import(`${root}/dash/src/sync/session.ts`),
  ...await import(`${root}/dash/src/starter.ts`),
})
const APP = await load(process.env.BENTO_DASH ?? '..')
const PEER = process.env.BENTO_DASH_PEER ? await load(process.env.BENTO_DASH_PEER) : APP
// an older transport can still be uploading when it is closed
if (PEER !== APP) process.on('unhandledRejection', () => {})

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

type Col = { enc: string; v?: unknown[]; dict?: string[]; idx?: Array<number | null> }
type Sheet = { id: string; name: string; kind: string; rids: Array<[number, number]>; columns: Array<{ id: string }>; data: Record<string, Col>; cells: Record<string, { v?: unknown }> }
type Doc = { docId: string; title: string; sheets: Sheet[]; collab: { room: string; key: string; on?: boolean; owner?: string; ownerPriv?: string; sync?: unknown } }

let made = 0
async function workbook(fill?: (d: Doc) => void): Promise<Doc> {
  const d = clone(APP.starterDoc()) as Doc
  d.docId = `large-${++made}`
  d.sheets = [table('list', 3)]
  d.collab = await APP.online.mintCollab('ws://relay.rig')
  d.collab.on = true
  fill?.(d)
  return d
}
/** `n` rows of a number and a text of `w` characters */
const table = (id: string, n: number, w = 20): Sheet => ({
  id, name: id, kind: 'table', columns: [{ id: 'no', name: 'No', type: 'number' }, { id: 'txt', name: 'Text', type: 'text' }], rids: [[1, n]],
  data: { no: { enc: 'raw', v: Array.from({ length: n }, (_, i) => i + 1) }, txt: { enc: 'dict', dict: Array.from({ length: n }, (_, i) => `${i} ${'x'.repeat(w)}`), idx: Array.from({ length: n }, (_, i) => i) } },
} as never)

/** as the app wires them; released versions do it inside joinFromDoc */
const hooksOf = (app: typeof APP, session: any) => app.online.sessionHooks?.(session) ?? {
  onSnap: (d: unknown, s: unknown) => session.applySnapshot(d, s), getSnapshot: () => session.snapshot(), onOpen: () => session.hello(),
  onReady: (seen: unknown, _q: unknown, upTo: unknown) => session.onRelayReady(seen, upTo), onStored: (ops: unknown) => session.stored?.(ops),
  onSnapshot: () => session.snapshotCovers?.() ?? (() => {}), onRefused: (c: unknown, o: unknown, x: unknown) => session.refused(c, o, x),
}
/** Another person's copy, opened from `file` on a computer of its own. */
function open(file: Doc, on = true, app = APP, computer = `pc-${Math.random()}`) {
  net.computer = computer
  const store = new app.Store(clone(file))
  const session = new app.SyncSession(store)
  const told: Array<{ code: string; permanent: boolean; snapshot?: boolean }> = []
  session.onNotice((n: never) => { told.push(n) })
  let tr: { status: string; close(): void; owes?: boolean; ws: { close(): void } | null } | undefined
  const connect = () => session.addTransport((docId: string, onFrame: unknown) => (tr = new app.online.OnlineTransport(file.collab.room, file.collab.key, docId, onFrame, hooksOf(app, session), { kind: 'direct', pub: file.collab.owner!, priv: file.collab.ownerPriv! })))
  if (on) connect()
  const doc = () => store.doc as Doc
  const sheet = (id: string) => doc().sheets.find((s) => s.id === id)
  return {
    store, session, told, doc, sheet, connect,
    tr: () => tr!,
    rows: (id: string) => sheet(id)?.rids.reduce((n, [, c]) => n + c, 0) ?? 0,
    /** what a reader sees, row by row */
    read(id: string): string {
      const s = sheet(id)
      if (!s) return 'no sheet'
      if (s.kind !== 'table') return JSON.stringify(cellsOf(s.cells))
      const rids = s.rids.flatMap(([a, n]) => Array.from({ length: n }, (_, i) => a + i))
      return JSON.stringify([rids, s.columns.map((c) => rids.map((_, i) => app.readCell(s.data[c.id], i))), cellsOf(s.cells)])
    },
    commit: (p: unknown) => store.commit(p),
    save(): Doc { session.stampInto(store.doc); return clone(doc()) },
    up: () => until(() => tr?.status === 'open'),
    /** rows of this sheet the copy knows are still to come */
    missing: (id: string): number => session.state.missing?.(id) ?? 0,
    tooLarge: (id: string): number => session.state.tooLarge?.(id) ?? 0,
    /** it says that `n` are to come; an older version says nothing */
    lacks: (id: string, n: number): boolean => (app === APP ? session.state.missing?.(id) === n : true),
    close() { for (const t of session.transports) t.close(); clearInterval(session.heartbeat) },
  }
}
type Copy = ReturnType<typeof open>
const name = (d: Doc) => d.collab.room.split('/d/')[1]
const biggest = () => Math.max(0, ...net.sent.map((f) => f.n))
/** cells by address, their fields in one order */
const cellsOf = (c: Record<string, object>) => Object.entries(c ?? {}).sort().map(([k, v]) => [k, Object.entries(v).sort()])
const same = (a: Copy, b: Copy) => a.doc().title === b.doc().title && a.doc().sheets.map((s) => s.id).join() === b.doc().sheets.map((s) => s.id).join() && a.doc().sheets.every((s) => a.read(s.id) === b.read(s.id))

H('a large sheet imported into a live workbook')
{
  const file = await workbook()
  const a = open(file), b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  net.sent.length = 0
  a.commit({ op: 'setSheet', id: 'imp', sheet: table('imp', 30_000, 100) })
  a.commit({ op: 'setTitle', title: 'after it' })
  a.commit({ op: 'setCells', sheet: 'imp', col: 'txt', rids: [29_990], v: ['typed at once'] })
  ok(await until(() => b.doc().title === 'after it', 5000), `the edit after it arrives (${b.doc().title})`)
  ok(await until(() => b.rows('imp') === 30_000 && same(a, b), 30_000), `the sheet arrives whole, with what was typed into it at once (${b.rows('imp')} of 30000 rows)`)
  ok(biggest() < 1_900_000 && !a.told.length, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify(a.told)})`)
  b.commit({ op: 'setCells', sheet: 'imp', col: 'no', rids: [15_000], v: [-1] })
  b.commit({ op: 'insertRows', sheet: 'imp', rids: [900_001], at: [10], values: { txt: ['new row'] } })
  ok(await until(() => a.rows('imp') === 30_001 && same(a, b)), 'and can be edited on the other side')
  const c = open(file)
  ok(await until(() => same(a, c), 30_000), `someone who joins later gets it too (${c.rows('imp')} rows)`)
  const state = JSON.stringify(a.save().collab.sync ?? '')
  ok(state.length > 10 && state.length < 100_000, `and it costs the file little (${state.length} bytes of history)`)
  a.commit({ op: 'setSheet', id: 'two', sheet: { id: 'two', name: 'two', kind: 'canvas', cells: Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`A${i + 1}`, { v: `${i} ${'y'.repeat(250)}` }])) } })
  ok(await until(() => same(a, b) && same(a, c), 30_000), 'a large spreadsheet too')
  a.commit({ op: 'setSheet', id: 'imp', sheet: undefined })
  ok(await until(() => !b.sheet('imp')), 'taken out again, it goes everywhere')
  a.store.undo()
  ok(await until(() => same(a, b) && b.rows('imp') === 30_001, 30_000), `and undo brings it back everywhere (${b.rows('imp')} rows)`)
  a.close(); b.close(); c.close()
}

H('one gesture larger than a frame')
{
  const file = await workbook((d) => { d.sheets = [table('list', 20_000, 5)] })
  const a = open(file), b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  net.sent.length = 0
  const rids = Array.from({ length: 20_000 }, (_, i) => i + 1)
  a.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids, v: rids.map((i) => `${i} ${'z'.repeat(120)}`) })
  a.commit({ op: 'insertRows', sheet: 'list', rids: rids.map((i) => 100_000 + i), values: { txt: rids.map((i) => `${i} ${'n'.repeat(100)}`) } })
  a.commit({ op: 'setTitle', title: 'after it' })
  ok(await until(() => b.doc().title === 'after it', 30_000), `the edit after a large paste arrives (${b.doc().title})`)
  ok(same(a, b), `and so does the paste (${b.rows('list')} rows)`)
  ok(biggest() < 1_900_000 && !a.told.length, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify(a.told)})`)
  a.close(); b.close()
}

H('a change no frame can carry')
{
  const file = await workbook()
  const a = open(file), b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  a.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [1], v: ['q'.repeat(2_500_000)] })
  a.commit({ op: 'setTitle', title: 'after it' })
  ok(await until(() => b.doc().title === 'after it'), `later changes do not wait for it (${b.doc().title})`)
  ok(a.told.length === 1 && a.told[0].code === 'too-large' && a.told[0].permanent, `its author is told, once (${JSON.stringify(a.told)})`)
  net.sent.length = 0
  await wait(1500)
  ok(net.sent.filter((f) => f.stored).length === 0, `and it is not sent again and again (${net.sent.length} frames after)`)
  a.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [1], v: ['short now'] })
  ok(await until(() => same(a, b)), 'made small enough, it reaches the others')
  a.close(); b.close()
}

H('edits made while the connection is gone')
{
  const file = await workbook()
  const a = open(file), b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  for (let i = 0; i < 5; i++) a.commit({ op: 'setTitle', title: `before ${i}` })
  await until(() => b.doc().title === 'before 4')
  net.offline = true
  a.tr().ws?.close()
  await until(() => a.tr().status !== 'open')
  for (let i = 0; i < 700; i++) a.commit({ op: 'setCells', sheet: 'list', col: 'no', rids: [1 + i % 3], v: [i] })
  net.offline = false
  net.sent.length = 0
  ok(await until(() => a.tr().status === 'open' && same(a, b), 15_000), `all of them arrive after a reconnect (${b.read('list').slice(0, 40)})`)
  await wait(500)
  const stored = net.sent.filter((f) => f.stored).length
  ok(stored > 0 && stored < 10, `and each is sent once (${stored} frames stored)`)
  const c = open(file)
  ok(await until(() => same(a, c)), 'someone who joins now has them too')
  net.sent.length = 0
  await wait(1000)
  ok(net.sent.filter((f) => f.stored).length === 0, 'and their arrival makes nobody store anything again')
  a.close(); b.close(); c.close()
}

H('a large workbook, edited in two copies before sharing')
{
  const file = await workbook((d) => { d.sheets = [table('list', 25_000, 80), table('small', 3)] })
  const born = open(file, false)
  born.commit({ op: 'setTitle', title: 'shared' })
  const sent = born.save(); born.close()
  const a1 = open(sent, false), b1 = open(sent, false)
  a1.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [20_000], v: ['from A'] })
  a1.commit({ op: 'deleteRows', sheet: 'list', rids: [7, 8] })
  a1.commit({ op: 'insertRows', sheet: 'list', rids: [700_001], at: [100], values: { txt: ['row of A'] } })
  a1.commit({ op: 'addColumn', sheet: 'small', column: { id: 'extra', name: 'Extra', type: 'number' }, data: { enc: 'raw', v: [7, null, 9] } })
  b1.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [5], v: ['from B'] })
  b1.commit({ op: 'setOverrides', sheet: 'list', keys: ['txt:19000'], v: [{ bold: true }] })
  b1.commit({ op: 'setMeasure', name: 'm', measure: { formula: '1' } })
  const fa = a1.save(), fb = b1.save(); a1.close(); b1.close()
  net.sent.length = 0
  const a = open(fa), b = open(fb)
  ok(await until(() => a.sheet('list')!.cells?.['txt:19000'] !== undefined && same(a, b), 20_000), 'both have the edits of both')
  ok(/from A/.test(b.read('list')) && /from B/.test(a.read('list')) && /row of A/.test(b.read('list')), 'cells and rows')
  ok(biggest() < 1_900_000 && !a.told.length && !b.told.length, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify([...a.told, ...b.told])})`)
  const late = open(sent, true, PEER)
  ok(await until(() => same(a, late), 20_000), 'and so has a third that opens later')
  a.close(); b.close(); late.close()
}

H('a filled column, then edits offline')
{
  const file = await workbook((d) => { d.sheets = [table('list', 45_000, 5), table('small', 3)] })
  const a = open(file)
  let b = open(file)
  await a.up(); await b.up(); await wait(100)
  const rids = Array.from({ length: 45_000 }, (_, i) => i + 1)
  a.commit({ op: 'setCells', sheet: 'list', col: 'no', rids, v: rids.map((i) => i * 3) })
  const more = rids.slice(0, 3000)
  a.commit({ op: 'insertRows', sheet: 'list', rids: more.map((i) => 100_000 + i), at: more.map((i) => 45_000 + i - 1), values: { txt: more.map((i) => `new ${i}`) } })
  await until(() => same(a, b), 20_000)
  const kept = b.save(); b.close()
  const bytes = JSON.stringify(kept.collab.sync ?? '').length
  ok(bytes > 100 && bytes < 600_000, `the history of 45,000 cells and 3,000 rows is small in the file (${bytes} bytes)`)
  const off = open(kept, false)
  off.commit({ op: 'setCells', sheet: 'list', col: 'no', rids: [8, 9], v: [888888, 999999] })
  off.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [100_005], v: ['offline'] })
  const edited = off.save(); off.close()
  a.commit({ op: 'setCells', sheet: 'list', col: 'no', rids: [10], v: [-10] })
  b = open(edited)
  ok(await until(() => same(a, b), 15_000), 'both end the same')
  const no = (x: Copy) => APP.readCell(x.sheet('list')!.data.no, 7) + ' ' + APP.readCell(x.sheet('list')!.data.no, 8) + ' ' + APP.readCell(x.sheet('list')!.data.no, 9)
  ok(no(a) === '888888 999999 -10' && no(b) === no(a) && /offline/.test(a.read('list')), `with the edits of both (${no(a)}, ${no(b)})`)
  ok(!a.told.length && !b.told.length, 'and there is nothing to tell')
  b.close()

  // so large that it is left out all the same
  const c = open(file)
  await until(() => same(a, c), 15_000)
  c.session.stampInto(c.store.doc, 1000, 1000); c.session.stampInto(c.store.doc, 1000, 1000)
  ok(c.told.filter((n) => n.code === 'history-not-saved').length === 1, `a history that does not fit the file is said when it is saved, once (${JSON.stringify(c.told)})`)
  const without = clone(c.doc()); c.close()
  const d = open(without, false)
  ok(d.told.some((n) => n.code === 'history-missing'), `and when the file is opened again (${JSON.stringify(d.told)})`)
  a.close(); d.close()
}

H('an import with one row no frame can carry')
{
  const file = await workbook()
  const a = open(file), b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  net.sent.length = 0
  const big = table('imp', 30_000, 40)
  big.data.txt.dict![15_000] = 'q'.repeat(1_500_000)
  big.data.txt.dict![20_000] = 'q'.repeat(1_250_000)
  a.commit({ op: 'setSheet', id: 'imp', sheet: big })
  ok(await until(() => b.rows('imp') === 29_999, 25_000), `all the others arrive (${b.rows('imp')} of 29999 rows)`)
  await until(() => !a.tr().owes)
  ok(biggest() < 1_900_000 && a.told.length === 1, `in frames the relay takes (longest ${biggest()}, told ${JSON.stringify(a.told)})`)
  ok(!b.missing('imp') && (PEER !== APP || b.tooLarge('imp') === 1), `the other side knows of the one, and does not wait for it (${b.missing('imp')} to come, ${b.tooLarge('imp')} too large)`)
  a.commit({ op: 'setCells', sheet: 'imp', col: 'txt', rids: [15_001], v: ['small now'] })
  ok(await until(() => b.rows('imp') === 30_000 && same(a, b), 10_000), `made smaller, it arrives in its place (${b.rows('imp')} rows)`)
  ok(!b.missing('imp') && !b.tooLarge('imp'), 'and nothing is missing')
  a.close(); b.close()
}

H('a large import, and its author closes the window')
{
  const file = await workbook()
  let a = open(file)
  const b = open(file, true, PEER)
  await a.up(); await b.up(); await wait(100)
  a.commit({ op: 'setSheet', id: 'imp', sheet: table('imp', 60_000, 60) })
  await until(() => b.rows('imp') > 0)
  ok(a.session.sending, 'while it is on its way, its author is told so')
  const saved = a.save(); a.close(); await wait(500)
  const part = b.rows('imp')
  ok(part > 0 && part < 60_000 && b.lacks('imp', 60_000 - part), `the others know what is missing (${part} rows here, ${b.missing('imp')} to come)`)
  const c = open(file)
  ok(await until(() => c.rows('imp') === part && c.missing('imp') === 60_000 - part), `one who joins later too (${c.missing('imp')})`)
  const copy = open(c.save(), false)
  ok(copy.lacks('imp', 60_000 - part), 'and a copy saved now says it as well')
  b.commit({ op: 'deleteRows', sheet: 'imp', rids: [1] })
  // a whole snapshot from a copy that has only a part must not pass for the whole sheet
  const inner = b.tr() as unknown as { uploadSnapshot(): Promise<void> }
  await inner.uploadSnapshot(); await wait(200)
  if (PEER === APP) ok(net.rooms.get(name(file))!.state.store.has('snap'), 'the room holds a snapshot of such a copy')
  a = open(saved)
  ok(await until(() => same(a, b) && b.rows('imp') === 59_999, 20_000), `opened again, it sends the rest (${b.rows('imp')} rows)`)
  await until(() => !a.tr().owes && !c.missing('imp'))
  ok(!b.missing('imp') && !c.missing('imp') && !a.missing('imp') && !a.session.sending, `and nobody waits any more (${b.missing('imp')}, ${c.missing('imp')})`)
  // a spreadsheet, whose cells are its rows
  a.commit({ op: 'setSheet', id: 'grid', sheet: { id: 'grid', name: 'grid', kind: 'canvas', cells: Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`${'ABC'[i % 3]}${i + 1}`, { v: `${i} ${'y'.repeat(200)}` }])) } })
  await until(() => Object.keys(b.sheet('grid')?.cells ?? {}).length > 0)
  const had = Object.keys(b.sheet('grid')?.cells ?? {}).length
  ok(had > 0 && had < 9000 && b.lacks('grid', 9000 - had), `a spreadsheet the same (${had} cells here, ${b.missing('grid')} to come)`)
  ok(await until(() => same(a, b) && !b.missing('grid'), 20_000), 'until it is whole')
  for (const x of [a, b, c, copy]) x.close()
}

H('a large import with rows taken out everywhere')
{
  const file = await workbook()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  const s = table('imp', 20_000, 150)
  s.rids = Array.from({ length: 20_000 }, (_, i) => [i * 2 + 1, 1]); s.nextRid = 40_001
  net.sent.length = 0
  a.commit({ op: 'setSheet', id: 'imp', sheet: s })
  await until(() => !!b.sheet('imp') && b.rows('imp') > 0)
  const part = b.rows('imp')
  ok(part < 20_000 && b.missing('imp') === 20_000 - part, `is known to be incomplete as well (${part} here, ${b.missing('imp')} to come)`)
  ok(await until(() => b.rows('imp') === 20_000 && !b.missing('imp') && same(a, b), 20_000) && biggest() < 1_900_000, `and arrives (longest ${biggest()})`)
  a.close(); b.close()
}

if (PEER === APP) {
  H('a new sheet in place of all others, and it does not get through')
  const start = async (sheet: Sheet, max = Infinity) => {
    const file = await workbook()
    const a = open(file), b = open(file)
    await a.up(); await b.up(); await wait(100)
    net.frameMax = max
    a.commit([{ op: 'setSheet', id: 'imp', sheet }, { op: 'setSheet', id: 'list' }])
    await until(() => a.told.length > 0 || b.rows('imp') === 20_000); await until(() => !a.tr().owes); await wait(500)
    net.frameMax = Infinity
    return [a, b]
  }
  const [a, b] = await start({ ...table('imp', 20_000, 80), notes: 'x'.repeat(900_000) } as Sheet)
  ok(b.doc().sheets.map((s) => s.id).join() === 'list' && a.told.length === 1, 'the others keep what they had, and its author is told')
  a.close(); b.close()
  const [c, d] = await start(table('imp', 20_000, 80), 100_000)
  ok(d.doc().sheets.length > 0, 'nobody is left without a sheet by a relay that refuses the parts')
  c.close(); d.close()
  const [e, f] = await start(table('imp', 20_000, 80))
  ok(await until(() => same(e, f) && f.doc().sheets.length === 1), 'once it does get through, the others are gone')
  e.close(); f.close()

  H('a sheet that is half here, deleted by somebody else')
  const file = await workbook()
  const g = open(file), h = open(file)
  await g.up(); await h.up(); await wait(100)
  g.commit({ op: 'setSheet', id: 'imp', sheet: table('imp', 60_000, 60) })
  await until(() => h.rows('imp') > 0)
  h.commit({ op: 'setSheet', id: 'imp' })
  ok(!!h.sheet('imp') && h.told.at(-1)?.code === 'still-arriving', 'stays, and they are told')
  ok(await until(() => same(g, h) && h.rows('imp') === 60_000, 20_000), 'and arrives whole')
  h.commit({ op: 'setSheet', id: 'imp' })
  ok(await until(() => !g.sheet('imp')), 'then it can be deleted')
  g.close(); h.close()

  H('a row whose value was too large when it was added')
  const file2 = await workbook()
  const k = open(file2), m = open(file2)
  await k.up(); await m.up(); await wait(100)
  const rid = 9001
  k.commit({ op: 'insertRows', sheet: 'list', at: [1], rids: [rid], values: { txt: ['q'.repeat(2_500_000)], no: [5] } })
  await until(() => k.told.length > 0)
  k.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [rid], v: ['small now'] })
  ok(await until(() => same(k, m) && m.rows('list') === k.rows('list'), 10_000), `arrives when it is small (${m.rows('list')} of ${k.rows('list')} rows)`)
  k.close(); m.close()
}

H('a relay that takes less')
{
  const file = await workbook()
  const a = open(file), b = open(file)
  await a.up(); await b.up(); await wait(100)
  net.frameMax = 800_000; net.refused = 0
  const s = table('imp', 20_000, 60)
  s.data.txt.dict![9_000] = 'q'.repeat(700_000)
  a.commit({ op: 'setSheet', id: 'imp', sheet: s })
  await until(() => a.tr().owes === false && b.rows('imp') >= 19_990, 20_000)
  ok(net.refused === 1 && b.rows('imp') >= 19_990, `loses one piece, not the rest (${b.rows('imp')} of 20000 rows, ${net.refused} refused)`)
  ok(a.told.length === 1 && b.missing('imp') === 20_000 - b.rows('imp'), `and both sides are told (${JSON.stringify(a.told)}, ${b.missing('imp')} to come)`)
  net.frameMax = Infinity
  a.close(); b.close()
}

H('a room that has grown')
{
  const file = await workbook((d) => { d.sheets = [table('list', 25_000, 80)] })
  const a = open(file)
  await a.up(); await wait(100)
  a.commit({ op: 'setSheet', id: 'imp', sheet: table('imp', 20_000, 60) })
  a.commit({ op: 'setCells', sheet: 'list', col: 'txt', rids: [3], v: ['kept'] })
  await until(() => !!a.tr() && a.tr().owes === false, 20_000)
  await wait(300)
  net.fill(name(file), 40_000_000)
  const inner = a.tr() as unknown as { roomBytes: number; clear(): void }
  inner.roomBytes = 40_000_000
  a.commit({ op: 'setTitle', title: 'one more' })
  await wait(400)
  inner.clear()
  ok(await until(() => net.bytes(name(file)) < 12_000_000, 20_000), `is cleared once a snapshot in pieces is there (${net.bytes(name(file))} bytes)`)
  const c = open(file, true, PEER)
  ok(await until(() => same(a, c), 30_000), `and holds everything (${c.rows('imp')} rows, ${c.doc().title})`)
  a.commit({ op: 'setTitle', title: 'and after' })
  ok(await until(() => c.doc().title === 'and after'), 'edits go on')
  a.close(); c.close()
}

if (!process.env.BENTO_DASH) {
  H('pieces in any order say what the whole snapshot says')
  const { planPieces, buildPiece } = await import('../dash/src/sync/parts.ts')
  const { packState, unpackState } = await import('../dash/src/sync/packed.ts')
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v)
  let lost = 0
  let seed = 7
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n }
  let bad = 0, parts = 0, first = ''
  for (let run = 0; run < 150; run++) {
    seed = run * 7919 + 1
    const file = await workbook((d) => { d.sheets = [table('list', 12), { id: 'grid', name: 'grid', kind: 'canvas', cells: { A1: { v: 1 }, B2: { v: 2 } } } as never] })
    const a = open(file, false), c = open(file, false), w = open(file, false)
    let next = 100
    for (let i = 0; i < 40; i++) {
      const s = a.doc().sheets[rnd(a.doc().sheets.length)]
      const rids = s?.kind === 'table' ? s.rids.flatMap(([x, n]) => Array.from({ length: n }, (_, k) => x + k)) : []
      const rid = rids[rnd(rids.length || 1)], a1 = `${'ABC'[rnd(3)]}${1 + rnd(5)}`
      switch (rnd(12)) {
        case 0: a.store.undo(); break
        case 1: a.commit({ op: 'setTitle', title: `t${i}` }); break
        case 2: a.commit({ op: 'setSheet', id: `n${i}`, sheet: rnd(2) ? table(`n${i}`, 9) : { id: `n${i}`, name: 'n', kind: 'canvas', cells: { A1: { v: i }, C3: { v: i, bold: true } } } }); break
        case 3: if (a.doc().sheets.length > 1) a.commit({ op: 'setSheet', id: s.id, sheet: undefined }); break
        case 4: a.commit({ op: 'setView', id: `v${a1[1]}`, view: rnd(3) ? { id: `v${a1[1]}`, name: `view ${i}` } : undefined }); break
        case 5: a.commit({ op: 'setComment', sheet: s.id, id: `k${a1[1]}`, comment: rnd(3) ? { id: `k${a1[1]}`, at: `2026-01-0${1 + rnd(9)}`, text: `c${i}` } : undefined }); break
        default:
          if (s.kind === 'canvas') { a.commit({ op: 'setCanvasCells', sheet: s.id, cells: { [a1]: rnd(4) ? { v: i, ...(rnd(2) ? { bold: true } : {}) } : null } }); break }
          if (rid === undefined) break
          if (rnd(5) === 0) a.commit({ op: 'insertRows', sheet: s.id, rids: [next++, next++], at: [rnd(rids.length), rnd(rids.length)], values: { no: [i, -i], txt: ['new', null] } })
          else if (rnd(5) === 0) a.commit({ op: 'deleteRows', sheet: s.id, rids: [rid] })
          else if (rnd(5) === 0) a.commit({ op: 'setOverrides', sheet: s.id, keys: [`txt:${rid}`], v: [{ v: `o${i}`, bold: true }] })
          else a.commit({ op: 'setCells', sheet: s.id, col: rnd(2) ? 'no' : 'txt', rids: [rid], v: [rnd(9) ? i : null] })
      }
    }
    const full = a.session.state.toFile()
    if (JSON.stringify(sorted(unpackState(clone(packState(clone(full)))))) !== JSON.stringify(sorted(full))) lost++
    const { plans } = planPieces(a.session.state, a.doc() as never, null, 600)
    const pieces = plans.map((p) => clone(buildPiece(a.session.state, a.doc() as never, p)))
    parts += pieces.length
    for (let i = pieces.length - 1; i > 0; i--) { const j = rnd(i + 1); [pieces[i], pieces[j]] = [pieces[j], pieces[i]] }
    for (const p of pieces) c.session.applySnapshot(p.doc, p.state)
    const whole = a.session.snapshot()
    w.session.applySnapshot(whole.doc, whole.state)
    const all = (x: Copy) => JSON.stringify([x.doc().title, (x.doc() as never as { views: unknown }).views ?? [], x.doc().sheets.map((s) => [s.id, (s as never as { comments: unknown }).comments ?? [], x.read(s.id)])])
    // the whole one loses an edit to a sheet or row that was deleted and brought back,
    // which the pieces of a spreadsheet do not
    if (all(c) !== all(w) && all(c) !== all(a)) { bad++; first ||= `run ${run}\n      pieces ${all(c)}\n      whole  ${all(w)}\n      author ${all(a)}` }
    for (const x of [a, c, w]) x.close()
  }
  ok(!lost, `a history written in runs is the same history (${lost} of 150 differ)`)
  ok(!bad, `150 random histories, ${parts} pieces: ${bad} differ ${first}`)
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
