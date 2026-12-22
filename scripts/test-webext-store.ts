#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// home/webext DocStore rig.
//
//   node scripts/test-webext-store.ts
//
// WHAT THIS PROVES. A document's sidecar data (crash recovery and the collab
// member key — nothing else; version history lives in the file) is kept in the
// extension's origin, partitioned by the file path the BROWSER reports for the
// sender. One document can never read, list, overwrite or delete another's
// entries; nothing in the payload can name a different partition; bytes
// survive the base64 hop and the chunked path intact; a half-sent value is
// never visible. And for a MOVED file (security ruling 2026-10-10): its
// recovery follows only when the old path is gone as a grant sees it, the new
// file's #bento-doc hashes to what the extension last wrote, and the recovery
// is under a week old; it moves once; the member key never follows. Includes
// the ruling's two required mutations (drop the hash check; carry the member
// key), both red.
// The real store.js, background.js and relay.js run here.

import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { createHash } from 'node:crypto'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(root, 'home/webext')
const st = await import('../home/webext/src/store.js')
const bg = await import('../home/webext/src/background.js')

let failures = 0
let checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) }
  else console.log(`  ok    ${msg}`)
}

/** An ordered in-memory key/value store with the adapter's shape. */
function memory() {
  const m = new Map<string, any>()
  return {
    m,
    get: async (k: string) => (m.has(k) ? m.get(k) : null),
    put: async (k: string, v: any) => { m.set(k, v) },
    del: async (k: string) => { m.delete(k) },
    range: async (lo: string, hi: string) => [...m.entries()].filter(([k]) => k >= lo && k <= hi).sort(([a], [b]) => (a < b ? -1 : 1)),
  }
}
let clock = Date.UTC(2026, 9, 4)
let txn = 0
const sha256 = async (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
/** A store with no grants (nothing is ever "gone") and no readable files, unless a test says otherwise. */
const deps = (db = memory(), over: any = {}) => ({ db, now: () => clock, txid: () => `tx-${String(++txn).padStart(8, '0')}`, sha256, gone: async (_p: string) => 'unknown', fileBlockHash: async (_p: string) => null, ...over })

const A = { url: 'file:///Users/you/Decks/Q3.bento.html', frameId: 0 }
const B = { url: 'file:///Users/you/Decks/Other.bento.html', frameId: 0 }
const enc = (s: string) => st.toB64(new TextEncoder().encode(s))
const dec = (b: string) => new TextDecoder().decode(st.fromB64(b))

console.log('\n— partitions: the sender\'s path, never the payload\'s')
{
  const d = deps()
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('A-recovery') }, d)).ok, 'set from A')
  ok((await bg.storeOp('store.set', B, { name: 'recovery', data: enc('B-recovery') }, d)).ok, 'set from B, same name')
  const ga = await bg.storeOp('store.get', A, { name: 'recovery' }, d)
  const gb = await bg.storeOp('store.get', B, { name: 'recovery' }, d)
  ok(dec(ga.inline) === 'A-recovery' && dec(gb.inline) === 'B-recovery', 'each document reads only its own value under the same name')
  ok((await bg.storeOp('store.list', A, { prefix: '' }, d)).names.join() === 'recovery', 'list sees only the sender\'s partition')
  // the payload cannot redirect: extra fields naming a path are ignored
  await bg.storeOp('store.set', A, { name: 'recovery', data: enc('evil'), path: '/Users/you/Decks/Other.bento.html', url: B.url }, d)
  ok(dec((await bg.storeOp('store.get', B, { name: 'recovery' }, d)).inline) === 'B-recovery', 'a payload naming another path changes nothing there')
  await bg.storeOp('store.delete', A, { name: 'recovery' }, d)
  ok((await bg.storeOp('store.get', B, { name: 'recovery' }, d)).found === true, 'A deleting its entry leaves B\'s')
  for (const [label, s] of [['a sub-frame', { ...A, frameId: 2 }], ['an https page', { url: 'https://bento.page/slides/', frameId: 0 }], ['no sender', undefined]] as const) {
    const r = await bg.storeOp('store.get', s, { name: 'recovery' }, d)
    ok(!r.ok && r.reason === 'not a document', `${label} has no partition`)
  }
  for (const n of ['../x', 'a\u0000b', 'ver/0001', 'recovery/x', 'Recovery', 'other'])
    ok((await bg.storeOp('store.set', A, { name: n, data: enc('x') }, d)).reason === 'bad request' && (await bg.storeOp('store.get', A, { name: n }, d)).reason === 'bad name', `name ${JSON.stringify(n)} refused — only ${st.NAMES.join(' and ')} (version history lives in the file)`)
  ok((await bg.storeOp('store.list', A, { prefix: 'x\u0000' }, d)).reason === 'bad prefix', 'a list prefix cannot carry the key separator')
  ok((await bg.storeOp('store.nope', A, {}, d)).ok === false, 'an unknown store op is refused')
}

console.log('\n— chunked values: committed whole or not at all')
{
  const d = deps()
  const tx = 'tx-chunked-1'
  await bg.storeOp('store.put', A, { name: 'recovery', tx, i: 0, data: enc('part0-') }, d)
  ok((await bg.storeOp('store.get', A, { name: 'recovery' }, d)).found === false, 'before commit, nothing is visible')
  ok((await bg.storeOp('store.commit', A, { name: 'recovery', tx, n: 2 }, d)).reason === 'incomplete', 'a commit with a chunk missing is refused')
  await bg.storeOp('store.put', A, { name: 'recovery', tx, i: 1, data: enc('part1') }, d)
  ok((await bg.storeOp('store.commit', A, { name: 'recovery', tx, n: 2 }, d)).ok, 'all chunks present → committed')
  const m = await bg.storeOp('store.get', A, { name: 'recovery' }, d)
  const parts = [await bg.storeOp('store.chunk', A, { name: 'recovery', tx: m.tx, i: 0 }, d), await bg.storeOp('store.chunk', A, { name: 'recovery', tx: m.tx, i: 1 }, d)]
  ok(m.n === 2 && m.size === 11 && parts.map((p: any) => dec(p.data)).join('') === 'part0-part1', 'read back chunk by chunk, size exact')
  ok((await bg.storeOp('store.chunk', B, { name: 'recovery', tx: m.tx, i: 0 }, d)).reason === 'gone', 'another document cannot read A\'s chunks even with the tx id')
  // replacing the value retires the old chunks
  await bg.storeOp('store.set', A, { name: 'recovery', data: enc('new') }, d)
  ok(![...d.db.m.keys()].some((k) => k.includes(m.tx)), 'a replaced value leaves no chunks behind')
  ok((await bg.storeOp('store.put', A, { name: 'memberkey', tx, i: 0, data: st.toB64(new Uint8Array(st.CHUNK + 1)) }, d)).reason === 'chunk too large', 'a chunk over CHUNK is refused')
}

console.log('\n— late and interleaved writes (a page that gave up waiting sends again)')
{
  const d = deps()
  // a slow transfer begins, the page times out and sends a fresh value, which commits first
  await bg.storeOp('store.put', A, { name: 'recovery', tx: 'tx-slow-0001', i: 0, data: enc('OLD ') }, d)
  clock += 1000
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('NEW') }, d)).ok, 'the resend commits')
  clock += 1000
  await bg.storeOp('store.put', A, { name: 'recovery', tx: 'tx-slow-0001', i: 1, data: enc('VALUE') }, d)
  const late = await bg.storeOp('store.commit', A, { name: 'recovery', tx: 'tx-slow-0001', n: 2 }, d)
  ok(late.ok === false && late.reason === 'superseded', 'the late transfer, begun before the committed value, is refused as superseded')
  ok(dec((await bg.storeOp('store.get', A, { name: 'recovery' }, d)).inline) === 'NEW', 'and the newer value stands')
  ok(![...d.db.m.keys()].some((k) => k.includes('tx-slow-0001')), 'the refused transfer leaves no chunks')
  clock += 1000
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('NEWER') }, d)).ok && dec((await bg.storeOp('store.get', A, { name: 'recovery' }, d)).inline) === 'NEWER', 'ordinary successive writes still replace each other')
}
{
  // two commits that read the same "old" value: each drops that one, neither the other's
  const d = deps()
  await bg.storeOp('store.set', A, { name: 'recovery', data: enc('X') }, d)
  const db = d.db
  const realGet = db.get
  let held: any = null
  // make commit #1 read the manifest, then let commit #2 run to completion before #1 continues
  for (const tx of ['tx-race-aaaa', 'tx-race-bbbb']) await bg.storeOp('store.put', A, { name: 'recovery', tx, i: 0, data: enc(tx) }, d)
  let gate: any
  const paused = new Promise((r) => { gate = r })
  db.get = async (k: string) => { const v = await realGet(k); if (!held && k.startsWith('m\u0000') && k.endsWith('recovery')) { held = v; await paused } return v }
  const first = bg.storeOp('store.commit', A, { name: 'recovery', tx: 'tx-race-aaaa', n: 1 }, d)
  await new Promise((r) => setTimeout(r, 0))
  db.get = realGet
  await bg.storeOp('store.commit', A, { name: 'recovery', tx: 'tx-race-bbbb', n: 1 }, d)
  gate()
  await first
  clock += 2 * 3600 * 1000
  await st.gc(d)
  const m = await db.get(`m\u0000${'/Users/you/Decks/Q3.bento.html'}\u0000recovery`)
  const chunks = [...db.m.keys()].filter((k) => k.startsWith('c\u0000'))
  ok(chunks.length === m.n && chunks.every((k) => k.includes(m.tx)), `after the sweep, only the committed value's chunks remain (${chunks.length})`)
}

console.log('\n— the sweep')
{
  const DAY = 24 * 3600 * 1000
  const d = deps(memory(), { gone: async (p: string) => (p.endsWith('Other.bento.html') || p.endsWith('Recent.bento.html') ? 'gone' : 'unknown') })
  await bg.storeOp('store.set', A, { name: 'recovery', data: enc('r') }, d)
  clock -= 10 * DAY
  await bg.storeOp('store.set', B, { name: 'recovery', data: enc('b') }, d)           // gone, recovery 10 days old
  clock += 8 * DAY
  const R = { url: 'file:///Users/you/Decks/Recent.bento.html', frameId: 0 }
  await bg.storeOp('store.set', R, { name: 'recovery', data: enc('r2') }, d)          // gone, recovery 2 days old
  const C = { url: 'file:///Users/you/Old/C.bento.html', frameId: 0 }
  clock -= 40 * DAY
  await bg.storeOp('store.set', C, { name: 'recovery', data: enc('c') }, d)           // untouched 40 days
  await bg.storeOp('store.put', A, { name: 'recovery', tx: 'tx-abandoned', i: 0, data: enc('half') }, d)
  clock += 42 * DAY
  const dropped = await st.gc(d)
  ok(dropped.some((x: any) => x.path.endsWith('Other.bento.html') && x.why === 'gone'), 'a gone file whose recovery is too old to carry is dropped')
  ok(!dropped.some((x: any) => x.path.endsWith('Recent.bento.html')), `a gone file whose recovery could still carry (< ${st.CARRY_DAYS} days) is kept`)
  ok(dropped.some((x: any) => x.path.endsWith('C.bento.html') && x.why === 'age'), `a partition untouched for ${st.MAX_AGE_DAYS} days is dropped`)
  ok(!dropped.some((x: any) => x.path.endsWith('Q3.bento.html')), '"unknown" (no grant covers it) is never treated as gone')
  ok(![...d.db.m.keys()].some((k) => k.includes('tx-abandoned')), 'a transfer that never committed is swept')
}

console.log('\n— a moved file: what follows it, and what never does (security ruling 2026-10-10)')
{
  const DAY = 24 * 3600 * 1000
  const OLD = '/Users/you/Decks/Q3.bento.html'
  const NEW = '/Users/you/Archive/Q3 final.bento.html'
  const NEWs = { url: 'file:///Users/you/Archive/Q3%20final.bento.html', frameId: 0 }
  const saved = '<!doctype html><script type="application/json" id="bento-doc">{"docId":"V",\n"title":"Q3"}</' + 'script><p>shell</p>'
  // the same document with CRLF line endings INSIDE the block (where trim cannot hide them)
  const savedCRLF = saved.replace(',\n"title"', ',\r\n"title"')
  /** V: saved once by the extension, then edited (recovery), with a member key; a world where OLD is `oldState`. */
  const world = async (opts: { oldState?: string; newFile?: string; recoveryAge?: number } = {}) => {
    const files: Record<string, string> = { [NEW]: opts.newFile ?? saved }
    const d = deps(memory(), {
      gone: async (p: string) => (p === OLD ? (opts.oldState ?? 'gone') : 'unknown'),
      fileBlockHash: async (p: string) => (files[p] ? st.blockHash(files[p], { sha256 }) : null),
    })
    clock -= (opts.recoveryAge ?? 1) * DAY
    await st.recordSaved(OLD, saved, d)
    await bg.storeOp('store.set', A, { name: 'recovery', data: enc('UNSAVED DELTA') }, d)
    await bg.storeOp('store.set', A, { name: 'memberkey', data: enc('V-MEMBER-KEY') }, d)
    clock += (opts.recoveryAge ?? 1) * DAY
    return d
  }
  const at = async (d: any, s: any, name: string) => { const r = await bg.storeOp('store.get', s, { name }, d); return r.found ? dec(r.inline) : null }

  {
    const d = await world()
    ok(await at(d, NEWs, 'recovery') === 'UNSAVED DELTA', 'the same saved file, moved (old path gone, block hash equal): its recovery follows')
    ok(await at(d, NEWs, 'memberkey') === null, 'the member key does NOT follow — the moved file re-enrols through its own invite chain')
    ok(!(await d.db.get(`m\u0000${OLD}\u0000recovery`)) && !(await d.db.get(`h\u0000${OLD}`)), 'carried once: the old record itself is gone (moved, not copied), so two files can never both claim it')
    ok((await d.db.get(`x\u0000${NEW}`))?.from === OLD, 'the carry is noted against the new path (for the restore prompt)')
  }
  {
    const d = await world({ newFile: saved.replace('"title":"Q3"', '"title":"Q3, edited elsewhere"') })
    ok(await at(d, NEWs, 'recovery') === null && await at(d, A, 'recovery') === 'UNSAVED DELTA', 'a hostile or edited file with the same docId, old path gone, different content: nothing carries')
    ok(await at(d, NEWs, 'memberkey') === null, 'and the member key never moves')
  }
  {
    const d = await world({ oldState: 'present' })
    ok(await at(d, NEWs, 'recovery') === null, 'old path still present (a copy, not a move): nothing carries')
  }
  {
    const d = await world({ oldState: 'unknown' })
    ok(await at(d, NEWs, 'recovery') === null, 'old path not checkable through a grant: nothing carries')
  }
  {
    const d = await world({ recoveryAge: st.CARRY_DAYS + 1 })
    ok(await at(d, NEWs, 'recovery') === null, `a recovery older than ${st.CARRY_DAYS} days never carries`)
  }
  {
    // Every save clears recovery (spaces after each one, slides on dismiss), so
    // a path that was ever saved to has been purged once. A file moved onto it
    // later must still bring its unsaved work.
    const d = await world()
    await st.remove(NEW, { name: 'recovery' }, d)
    ok((await st.carry(NEW, d)).carried === OLD && await at(d, NEWs, 'recovery') === 'UNSAVED DELTA', 'a file moved onto a path saved to before still brings its recovery')
  }
  {
    // but a purge that lands WHILE the carry is deciding still wins
    const d = await world()
    await st.remove(NEW, { name: 'recovery' }, d)
    const gone = d.gone
    d.gone = async (p: string) => { if (p === OLD) await st.remove(NEW, { name: 'recovery' }, d); return gone(p) }
    ok(!(await st.carry(NEW, d)).carried && await at(d, A, 'recovery') === 'UNSAVED DELTA', 'a purge during the carry is not undone by it')
  }
  {
    // the marks a purge leaves do not pile up, one per document ever saved
    const d = await world()
    for (let i = 0; i < 5; i++) await st.remove(`/Users/you/Decks/${i}.bento.html`, { name: 'recovery' }, d)
    const fences = async () => (await d.db.range('f\u0000', 'f\u0000\uffff')).length
    const before = await fences()
    await st.gc(d)
    ok(before >= 5 && await fences() === 0, 'the sweep removes purge marks')
    ok(await at(d, A, 'recovery') === 'UNSAVED DELTA', 'and leaves the recovery copies alone')
  }
  {
    // with the delta protocol on, marks order its writers: only a swept path's goes
    const mem = memory()
    const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), { experimentalRecovery: true, gone: async (p: string) => (p.endsWith('Gone.bento.html') ? 'gone' : 'unknown') })
    const GONE = '/Users/you/Decks/Gone.bento.html', KEPT = '/Users/you/Decks/Kept.bento.html'
    await st.remove(KEPT, { name: 'recovery' }, d)
    clock -= (st.CARRY_DAYS + 1) * DAY
    await st.set(GONE, { name: 'recovery', data: enc('OLD') }, d)
    clock += (st.CARRY_DAYS + 1) * DAY
    const dropped = await st.gc(d)
    const marked = async (p: string) => (await d.db.get(`f\u0000${p}\u0000recovery`)) != null
    ok(dropped.some((x: any) => x.path === GONE) && !(await marked(GONE)) && await marked(KEPT), 'delta protocol on: the sweep takes the mark of a path it sweeps, and no other')
  }
  {
    const d = await world({ newFile: savedCRLF })
    ok(await at(d, NEWs, 'recovery') === 'UNSAVED DELTA', 'CRLF line endings do not make it a different document (kernel embeddedDocBlock rule)')
  }
  {
    // two gone partitions both match: ambiguous, so neither carries
    const d = await world()
    const OLD2 = '/Users/you/Decks/Q3 copy.bento.html'
    await st.recordSaved(OLD2, saved, d)
    await bg.storeOp('store.set', { url: 'file:///Users/you/Decks/Q3%20copy.bento.html', frameId: 0 }, { name: 'recovery', data: enc('OTHER') }, d)
    d.gone = async (p: string) => (p === OLD || p === OLD2 ? 'gone' : 'unknown')
    ok(await at(d, NEWs, 'recovery') === null, 'two moved copies both match: neither carries')
  }
  {
    // the page cannot vouch for its own content: only the extension's read of the file counts
    // everything else would carry; the new path already has an entry of its own
    const d = await world()
    await st.set(NEW, { name: 'memberkey', data: enc('NEW-OWN') }, d)
    ok(await at(d, NEWs, 'recovery') === null && await at(d, NEWs, 'memberkey') === 'NEW-OWN', 'a partition that already has entries never receives a carry')
  }
  {
    // the hash recorded is the bytes the extension WROTE
    const d = deps()
    await st.recordSaved(OLD, saved, d)
    ok((await d.db.get(`h\u0000${OLD}`))?.hash === createHash('sha256').update(st.docBlock(saved)!).digest('hex'), 'recordSaved stores sha-256 of the #bento-doc block of the bytes written')
    await st.recordSaved(OLD, '<p>no block</p>', d)
    ok(!(await d.db.get(`h\u0000${OLD}`)), 'a write with no block clears the record')
  }
  {
    // gone, as only a grant can see it
    const dir = (tree: any): any => ({ name: 'Decks', queryPermission: async () => 'granted',
      getDirectoryHandle: async (n: string) => { if (!tree[n] || typeof tree[n] !== 'object') { const e: any = new Error(); e.name = 'NotFoundError'; throw e } return dir(tree[n]) },
      getFileHandle: async (n: string) => { if (tree[n] !== 1) { const e: any = new Error(); e.name = 'NotFoundError'; throw e } return {} } })
    const g = [{ dir: dir({ 'Q3.bento.html': 1, Sub: {} }), prefix: '/Users/you/Decks' }]
    ok(await st.goneVia('/Users/you/Decks/Q3.bento.html', g) === 'present', 'goneVia: a file the grant reaches is present')
    ok(await st.goneVia('/Users/you/Decks/Old.bento.html', g) === 'gone' && await st.goneVia('/Users/you/Decks/Nope/x.bento.html', g) === 'gone', 'goneVia: a definite NotFound is gone')
    ok(await st.goneVia('/Users/you/Elsewhere/Q3.bento.html', g) === 'unknown', 'goneVia: outside every grant is unknown')
    const lapsed = [{ dir: { ...g[0].dir, queryPermission: async () => 'prompt' }, prefix: '/Users/you/Decks' }]
    ok(await st.goneVia('/Users/you/Decks/Old.bento.html', lapsed) === 'unknown', 'goneVia: a lapsed grant is unknown, not gone')
    const denied = [{ dir: { ...g[0].dir, getFileHandle: async () => { const e: any = new Error(); e.name = 'NotAllowedError'; throw e } }, prefix: '/Users/you/Decks' }]
    ok(await st.goneVia('/Users/you/Decks/Old.bento.html', denied) === 'unknown', 'goneVia: any error but NotFound is unknown')
  }
}

console.log('\n— the relay: bytes in, bytes out, chunked above CHUNK')
{
  const d = deps()
  const posted: any[] = []
  const listeners: any[] = []
  const transfers: { bytes: number; detached: boolean }[] = []
  const win: any = {
    addEventListener: (_: string, f: any) => listeners.push(f),
    postMessage: (m: any, _origin: string, transfer?: ArrayBuffer[]) => {
      const source = m.result?.bytes
      const size = source instanceof Uint8Array ? source.byteLength : 0
      const delivered = structuredClone(m, { transfer: transfer ?? [] })
      if (source instanceof Uint8Array) transfers.push({ bytes: size, detached: source.buffer.byteLength === 0 })
      posted.push(delivered)
    },
  }
  let sent = 0
  const chrome = { runtime: { sendMessage: async (m: any) => { if (m.op === 'hello') return {}; sent++; return bg.storeOp(m.op, A, m.payload, d) } } }
  const ctx: any = createContext({ window: win, chrome, btoa, atob, crypto: { randomUUID: () => 'relay-tx-0001' }, Uint8Array, String, console })
  runInContext(readFileSync(join(SRC, 'src/relay.js'), 'utf8'), ctx)
  const CH = '__bento_tray__'
  const call = async (op: string, payload: any) => {
    const id = `s-${posted.length}-${Math.random()}`
    for (const f of listeners) f({ data: { [CH]: true, dir: 'req', id, op, payload }, source: win })
    for (let i = 0; i < 500 && !posted.some((p) => p.id === id); i++) await new Promise((r) => setTimeout(r, 0))
    return posted.find((p) => p.id === id).result
  }
  const small = new Uint8Array([0, 1, 2, 250, 255])
  ok((await call('store.set', { name: 'memberkey', bytes: new ctx.Uint8Array(small) })).ok, 'set small bytes through the relay')
  const back = await call('store.get', { name: 'memberkey' })
  ok(back.ok && back.bytes.length === 5 && [...back.bytes].join() === '0,1,2,250,255', 'get returns the exact bytes (binary-safe base64 hop)')
  const big = new ctx.Uint8Array(7 * 1024 * 1024 + 123)
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255
  sent = 0
  ok((await call('store.set', { name: 'recovery', bytes: big })).ok && sent === 4, `a 7 MB value travels as 3 chunks + a commit (${sent} messages)`)
  const bigBack = await call('store.get', { name: 'recovery' })
  let same = bigBack.ok && bigBack.bytes.length === big.length
  for (let i = 0; same && i < big.length; i += 4099) same = bigBack.bytes[i] === big[i]
  ok(same, 'and comes back whole, byte for byte')
  ok(transfers.length === 2 && transfers[0].bytes === small.length && transfers[1].bytes === big.length &&
    transfers.every(t => t.detached), 'inline and chunked store.get transfer ownership of the complete response buffer')
  ok((await call('store.get', { name: 'nothing' })).reason === 'bad name', 'a name outside NAMES is refused through the relay too')
  ok((await call('store.set', { name: 'recovery', bytes: 'not bytes' })).reason === 'bytes must be a Uint8Array', 'non-bytes refused at the relay')
  ok((await call('store.list', { prefix: 'rec' })).names.join() === 'recovery', 'list through the relay')
  ok((await call('store.delete', { name: 'memberkey' })).ok && (await call('store.get', { name: 'memberkey' })).bytes === null, 'delete through the relay')
  for (const f of listeners) f({ data: { [CH]: true, dir: 'req', id: 'frame', op: 'store.get', payload: { name: 'recovery' } }, source: { other: true } })
  await new Promise((r) => setTimeout(r, 5))
  ok(!posted.some((p) => p.id === 'frame'), 'a request posted from another window (an iframe) is dropped')
}
{
  const bgSrc = readFileSync(join(SRC, 'src/background.js'), 'utf8')
  ok(/op === 'write' \? write\(sender, msg\.payload\?\.text \?\? '', \{ recoveryStore: docstoreDeps\(\) \}\)\.then\(\(r\) => \{ if \(r\?\.ok\) noteSaved\(sender/.test(bgSrc), 'the saved hash is recorded after a SUCCESSFUL extension write, from the bytes written')
  ok(/const r = await write\(as, text, \{ recoveryStore: docstoreDeps\(\) \}\)\s*\n\s*if \(r\?\.ok\) noteSaved\(as, text\)/.test(bgSrc), 'served-document saves use the worker-owned recovery gate before recording the written hash')
  ok((bgSrc.match(/recordSaved\(/g) ?? []).length === 1 && !/'store\.[a-z]+': docstore\.recordSaved/.test(bgSrc), 'and from nowhere else: no store op lets a page set it')
  ok(/if \(path\) await ensureCarried\(path, deps\)\s*\n\s*return fn\(path/.test(bgSrc), 'the carry is decided before the page\'s first store op is answered')
  ok(/fileBlockHash: async \(path\) => \{\s*\n\s*const r = await fetch\(`file:\/\//.test(bgSrc), 'the new file\'s hash is read by the extension from disk, not reported by the page')
  ok(/'store'/.test(readFileSync(join(SRC, 'src/page-bridge.js'), 'utf8')), 'page-bridge.js announces the store capability')
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'))
  // the tripwire's observer runs in the frame site's frame too; it carries no store bridge (scripts/test-webext-tripwire.ts)
  ok(manifest.content_scripts.filter((cs: any) => cs.js.join() !== 'src/tripwire-observe.js').every((cs: any) => cs.all_frames === false || cs.all_frames === undefined), 'content scripts that bridge the store stay top-frame only')
}


console.log('\n— experimental recovery transport: kernel, relay, worker')
{
  const { ExtensionBackend, negotiatedRecoveryTransport } = await import('../kernel/src/docstore.ts')
  const { planRecoveryChunks } = await import('../kernel/src/recovery-chunks.ts')
  const { transferRecoveryChunks } = await import('../kernel/src/recovery-transfer.ts')
  // The production IndexedDB transaction adapter is exercised separately in
  // test-autosave.ts. This rig verifies the actual message routing and codec.
  const mem = memory()
  const d = deps(Object.assign(mem, { atomic: async fn => fn(mem) }), { experimentalRecovery: true })
  const ordinary = deps()
  ok((await bg.storeOp('store.recovery.status', A, {}, ordinary)).reason === 'unsupported',
    'production-default worker refuses experimental operations')
  ok((await bg.storeOp('store.recovery.status', { ...A, frameId: 1 }, {}, d)).reason === 'not a document',
    'experimental worker refuses subframes')
  ok((await bg.storeOp('store.recovery.status', A, { path: B.url }, d)).reason === 'bad request',
    'experimental worker refuses caller-chosen paths')
  ok((await bg.storeOp('store.recovery.status', A, { name: 'memberkey' }, d)).reason === 'bad request',
    'experimental worker refuses caller-chosen store names')
  const listeners = new Set<any>()
  const win: any = {
    addEventListener: (_: string, fn: any) => listeners.add(fn),
    removeEventListener: (_: string, fn: any) => listeners.delete(fn),
    postMessage: (m: any) => {
      const cloned = structuredClone(m)
      setTimeout(() => { for (const fn of [...listeners]) fn({ data: cloned, source: win }) }, 0)
    },
  }
  let stageBytes = 0
  const chrome = { runtime: { sendMessage: async (m: any) => {
    if (m.op === 'hello') return {}
    if (m.op === 'store.recovery.stage') stageBytes += st.fromB64(m.payload.data).length
    return bg.storeOp(m.op, A, m.payload, d)
  } } }
  const ctx = createContext({ window: win, chrome, btoa, atob, crypto, Uint8Array, String, console })
  runInContext(readFileSync(join(SRC, 'src/relay.js'), 'utf8'), ctx)
  const globals = globalThis as any
  const savedWindow = globals.window, savedHost = globals.__bentoHost
  globals.window = win
  try {
    const client = new ExtensionBackend({ firstProbe: 2000, small: 2000, setBase: 2000, setPerChunk: 2000 })
    globals.__bentoHost = { ops: ['store'] }
    ok(negotiatedRecoveryTransport(client) === null, 'old host capability does not opt into delta recovery')
    globals.__bentoHost = { ops: ['store', 'recovery-delta-v1'] }
    const transport = negotiatedRecoveryTransport(client)!
    const initial = await transport.status()
    ok(initial.ok && initial.generation === null && initial.sizes === null, 'explicit capability probes empty generation through relay')
    const doc = { docId: 'wire-fixture', title: 'before', assets: { media: 'A'.repeat(2_000_000) }, collab: { key: 'secret' } }
    const p = planRecoveryChunks(doc, clock, null)!
    const first = await transferRecoveryChunks(transport, p, () => false)
    if (first.kind !== 'stored') throw Error('initial wire transfer failed: ' + first.kind)
    const baselineBytes = stageBytes
    doc.title = 'after'
    stageBytes = 0
    const second = await transferRecoveryChunks(transport, planRecoveryChunks(doc, clock + 1, first.base.generation, first.base)!, () => false)
    if (second.kind !== 'stored') throw Error('delta wire transfer failed: ' + second.kind)
    ok(baselineBytes > 2_000_000 && stageBytes < 1000, 'ordinary edit transfers metadata only through actual relay')
    const bytes = await client.get('recovery')
    const snap = JSON.parse(new TextDecoder().decode(bytes!))
    const restored = JSON.parse(snap.json)
    ok(restored.title === 'after' && restored.assets.media === doc.assets.media && !('collab' in restored),
      'old get API reconstructs complete updated snapshot')
    ok((await transport.begin(first.base.generation, [{ size: 1 }])).ok === false, 'stale generation refused through wire')
    ok((await transport.stage('invalid-tx', 0, new Uint8Array(st.CHUNK + 1))).ok === false, 'oversize chunk rejected client-side')
    ok(await client.delete('recovery') && await client.get('recovery') === null, 'legacy delete removes incremental recovery')
    const deleted = await transport.status()
    ok(deleted.ok && deleted.generation !== second.base.generation && deleted.sizes === null, 'purge exposes a new empty generation')
    ok((await bg.storeOp('store.recovery.status', B, {}, d)).generation === null, 'other file partition does not see the generation')
    ok((await bg.storeOp('store.recovery.seal', A, { sealed: true }, ordinary)).reason === 'unsupported',
      'production worker refuses experimental seal operation')
    ok((await bg.storeOp('store.recovery.seal', A, { sealed: true }, d)).ok, 'opted-in host latches seal')
    ok((await transport.status()).ok === false && (await client.set('recovery', new Uint8Array([1]))) === 'refused',
      'kernel legacy and delta paths both honor host seal')
    ok((await bg.storeOp('store.recovery.seal', A, { sealed: false }, d)).reason === 'bad request',
      'unsealed announcement cannot remove host protection')

  } finally {
    if (savedWindow === undefined) delete globals.window; else globals.window = savedWindow
    if (savedHost === undefined) delete globals.__bentoHost; else globals.__bentoHost = savedHost
  }
}

console.log('\n— host-observed encrypted save')
{
  const mem = memory()
  const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), { experimentalRecovery: true })
  const path = bg.pathFromSender(A)!
  const html = (body: object) => '<script id="bento-doc" type="application/bento+json">' + JSON.stringify(body) + '</' + 'script>'
  const ordinary = html({ format: 'bento/slides', title: 'plain' })
  const encrypted = html({ format: 'bento/enc', v: 1, salt: 'fixture', iv: 'fixture', data: 'fixture' })
  await st.recordSaved(path, ordinary, d)
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('old plaintext') }, d)).ok,
    'ordinary host save allows legacy recovery before observed seal')
  await bg.storeOp('store.set', A, { name: 'memberkey', data: enc('member') }, d)
  await bg.storeOp('store.set', B, { name: 'recovery', data: enc('other') }, d)
  const status = await bg.storeOp('store.recovery.status', A, {}, d)
  const pending = await bg.storeOp('store.recovery.begin', A, { expected: status.generation, parts: [{ size: 3 }] }, d)
  await bg.storeOp('store.recovery.stage', A, { tx: pending.tx, i: 0, data: enc('new') }, d)
  await st.recordSaved(path, encrypted, d)
  ok((await bg.storeOp('store.recovery.status', A, {}, d)).reason === 'sealed' &&
    (await bg.storeOp('store.get', A, { name: 'recovery' }, d)).found === false,
    'observed encrypted save latches recovery seal and removes old committed value')
  ok((await bg.storeOp('store.recovery.commit', A, { tx: pending.tx }, d)).reason === 'sealed',
    'observed encrypted save refuses already staged checkpoint')
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('late') }, d)).reason === 'sealed',
    'observed encrypted save refuses subsequent legacy writes')
  ok([...mem.m.values()].every(v => v !== enc('old plaintext') && v !== enc('new')),
    'observed encrypted save removes committed and staged payload bytes')
  ok((await bg.storeOp('store.get', A, { name: 'memberkey' }, d)).found &&
    (await bg.storeOp('store.get', B, { name: 'recovery' }, d)).found,
    'observed seal preserves member key and other document')
  await st.recordSaved(path, ordinary, d)
  ok((await bg.storeOp('store.recovery.status', A, {}, d)).reason === 'sealed',
    'later plaintext save is not authorization to unseal')
  const normal = deps()
  await st.recordSaved(path, encrypted, normal)
  ok((await bg.storeOp('store.set', A, { name: 'recovery', data: enc('legacy') }, normal)).ok,
    'ordinary production dependency behavior remains unchanged')
}

console.log('\n— bounded on-disk seal evidence')
{
  const available = typeof st.probeRecoveryFile === 'function' && typeof st.observeRecoveryFile === 'function'
  ok(available, 'bounded independent file observation primitive is available')
  if (available) {
    const mem = memory()
    const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), { experimentalRecovery: true })
    const path = bg.pathFromSender(A)!
    const header = '<!doctype html><script id="bento-doc" type="application/bento+json">'
    const prefix = header + '{"format":"bento/enc","v":1,"data":"'
    const bytes = new TextEncoder()
    let pulls = 0, cancelled = false
    const response = new Response(new ReadableStream({
      pull(controller) {
        pulls++
        if (pulls === 1) controller.enqueue(bytes.encode(prefix.slice(0, 35)))
        else if (pulls === 2) controller.enqueue(bytes.encode(prefix.slice(35)))
        else controller.enqueue(bytes.encode('X'.repeat(4096)))
      },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 }))
    await st.set(path, { name: 'recovery', data: enc('old') }, d)
    const observed = await st.observeRecoveryFile(path, response, d)
    ok(observed.ok && observed.observed === 'encrypted' && pulls === 2 && cancelled,
      'split encrypted format marker seals without reading ciphertext body')
    ok((await st.recoveryStatus(path, {}, d)).reason === 'sealed' &&
      (await st.get(path, { name: 'recovery' }, d)).found === false,
      'positive bounded disk evidence purges prior recovery')
    const plain = await st.observeRecoveryFile(path, new Response(header + '{"format":"bento/slides"}'), d)
    ok(plain.ok && plain.observed === 'plain' && (await st.recoveryStatus(path, {}, d)).reason === 'sealed',
      'recognized plaintext observation cannot clear seal')
    let read = 0, ended = false
    const long = new Response(new ReadableStream({
      pull(controller) { read += 4096; controller.enqueue(bytes.encode(' '.repeat(4096))) },
      cancel() { ended = true },
    }, { highWaterMark: 0 }))
    ok(await st.probeRecoveryFile(long) === 'unknown' && read === 64 * 1024 && ended,
      'unrecognized stream stops at 64 KiB and cancels unread body')
    ok(await st.probeRecoveryFile(new Response(header + '{"v":1,"format":"bento/enc"}')) === 'unknown',
      'noncanonical field order remains inconclusive rather than asserted plaintext')
    ok(await st.probeRecoveryFile(new Response('missing', { status: 404 })) === 'unknown',
      'unavailable file remains inconclusive')
    const disabled = await st.observeRecoveryFile(path, new Response(prefix), deps())
    ok(!disabled.ok && disabled.reason === 'unsupported', 'ordinary production path cannot invoke experimental file observation')
  }
}

console.log('\n— experimental worker disk observation boundaries')
{
  const mem = memory()
  const path = bg.pathFromSender(A)!
  const header = '<!doctype html><script id="bento-doc" type="application/bento+json">'
  const plain = header + '{"format":"bento/slides","title":"fixture"}</' + 'script>'
  const encrypted = header + '{"format":"bento/enc","v":1,"data":"fixture"}</' + 'script>'
  let file = plain, reads: string[] = []
  const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), {
    experimentalRecovery: true, experimentalFileObservation: true,
    readRecoveryFile: async (p: string) => { reads.push(p); return new Response(file) },
  })
  const seeded = await bg.storeOp('store.set', A, { name: 'recovery', data: enc('prior') }, d)
  ok(seeded.ok && reads.length === 2 && reads.every(p => p === path), 'first legacy recovery checks sender file again after carry')
  const beforeBoundaries = reads.length
  const status = await bg.storeOp('store.recovery.status', A, {}, d)
  const pending = await bg.storeOp('store.recovery.begin', A, { expected: status.generation, parts: [{ size: 3 }] }, d)
  ok(reads.length === beforeBoundaries + 2, 'completed carry needs only one probe per subsequent boundary')
  const before = reads.length
  const staged = await bg.storeOp('store.recovery.stage', A, { tx: pending.tx, i: 0, data: enc('new') }, d)
  ok(pending.ok && staged.ok && reads.length === before, 'stage does not reread file per chunk')
  file = 'unrecognized document'
  const unknown = await bg.storeOp('store.recovery.commit', A, { tx: pending.tx }, d)
  ok(!unknown.ok && unknown.reason === 'recovery file state unknown', 'unknown disk state refuses publication')
  file = plain
  const retained = await bg.storeOp('store.get', A, { name: 'recovery' }, d)
  ok(retained.found && dec(retained.inline) === 'prior', 'unknown-state refusal preserves previous committed checkpoint')
  file = encrypted
  const committed = await bg.storeOp('store.recovery.commit', A, { tx: pending.tx }, d)
  const read = await bg.storeOp('store.get', A, { name: 'recovery' }, d)
  ok(committed.reason === 'sealed' && read.ok && !read.found, 'external encrypted file purges prior recovery before commit or read')
  file = plain
  const late = await bg.storeOp('store.set', A, { name: 'recovery', data: enc('late') }, d)
  ok(late.reason === 'sealed' && reads.every(p => p === path), 'later plaintext observation does not unseal the sender partition')
  d.readRecoveryFile = async () => { throw Error('fixture unreadable') }
  const unavailable = await bg.storeOp('store.get', B, { name: 'recovery' }, d)
  ok(!unavailable.ok && unavailable.reason === 'recovery observation failed', 'unreadable file refuses experimental recovery read')
  d.experimentalFileObservation = false
  const ordinary = await bg.storeOp('store.set', B, { name: 'recovery', data: enc('normal') }, d)
  ok(ordinary.ok, 'disabled observation gate preserves previous experimental behavior')
}

console.log('\n— refresh observation after delayed carry')
{
  const header = '<!doctype html><script id="bento-doc" type="application/bento+json">'
  const plain = header + '{"format":"bento/slides"}'
  const encrypted = header + '{"format":"bento/enc"}'
  for (const mode of ['encrypted', 'unknown']) {
    const mem = memory()
    let file = plain, reads = 0, entered = 0
    const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), {
      experimentalRecovery: true, experimentalFileObservation: true,
      readRecoveryFile: async () => { reads++; return new Response(file) },
      fileBlockHash: async () => {
        entered++
        // Simulate independent replacement while the carry is checking disk.
        file = mode === 'encrypted' ? encrypted : 'unrecognized fixture'
        return null
      },
    })
    const result = await bg.storeOp('store.set', A, { name: 'recovery', data: enc('must not persist') }, d)
    ok(entered === 1 && reads === 2 && !result.ok &&
      result.reason === (mode === 'encrypted' ? 'sealed' : 'recovery file state unknown'),
      'fresh observation after carry refuses ' + mode + ' replacement')
    const path = bg.pathFromSender(A)!
    ok((await st.get(path, { name: 'recovery' }, d)).found === false,
      'no checkpoint published using pre-carry observation: ' + mode)
  }
  // Two concurrent first boundaries share the pending carry. The second
  // request must not mistake the existing Promise for a settled decision.
  const mem = memory()
  let file = plain, reads = 0
  let release!: () => void, entered!: () => void, second!: () => void
  const waiting = new Promise<void>(r => { release = r })
  const carrying = new Promise<void>(r => { entered = r })
  const observedTwice = new Promise<void>(r => { second = r })
  const d = deps(Object.assign(mem, { atomic: async (fn: any) => fn(mem) }), {
    experimentalRecovery: true, experimentalFileObservation: true,
    readRecoveryFile: async () => {
      const snapshot = file
      if (++reads === 2) second()
      return new Response(snapshot)
    },
    fileBlockHash: async () => { entered(); await waiting; return null },
  })
  const first = bg.storeOp('store.set', A, { name: 'recovery', data: enc('first') }, d)
  await carrying
  const later = bg.storeOp('store.recovery.begin', A, { expected: null, parts: [{ size: 3 }] }, d)
  await observedTwice
  file = encrypted
  release()
  const results = await Promise.all([first, later])
  ok(results.every(r => !r.ok && r.reason === 'sealed') && reads === 4,
    'concurrent first boundaries refresh after shared carry instead of accepting stale evidence')
}

console.log('\n— stable durable recovery denial epoch')
{
  const mem = memory()
  const path = bg.pathFromSender(A)!
  const sep = String.fromCharCode(0)
  const seal = 's' + sep + path + sep + 'recovery'
  const fence = 'f' + sep + path + sep + 'recovery'
  const encrypted = '<script id="bento-doc" type="application/bento+json">{"format":"bento/enc","data":"fixture"}</' + 'script>'
  let puts = 0, deletes = 0, ranges = 0
  const db = {
    ...mem,
    put: async (k: string, v: any) => { puts++; await mem.put(k, v) },
    del: async (k: string) => { deletes++; await mem.del(k) },
    range: async (lo: string, hi: string) => { ranges++; return mem.range(lo, hi) },
    atomic: async (fn: any) => fn(db),
  }
  const d = deps(db, { experimentalRecovery: true })
  await st.set(path, { name: 'recovery', data: enc('prior') }, d)
  const first = await st.sealRecovery(path, { sealed: true }, d)
  const receipt = await db.get(seal), generation = await db.get(fence)
  ok(first.ok && receipt?.version === 1 && typeof receipt.epoch === 'string' && generation !== null,
    'initial atomic purge establishes versioned denial epoch')
  const before = { puts, deletes, ranges }
  for (let i = 0; i < 100; i++)
    await st.observeRecoveryFile(path, new Response(encrypted), d)
  ok(puts === before.puts && deletes === before.deletes && ranges === before.ranges,
    '100 repeated positive observations cause zero redundant purge mutations or range scans')
  ok(JSON.stringify(await db.get(seal)) === JSON.stringify(receipt) && await db.get(fence) === generation,
    'repeated positive observations retain denial epoch and empty generation')
  const beforeSave = { puts, deletes, ranges }
  await st.recordSaved(path, encrypted, d)
  ok(puts === beforeSave.puts + 1 && deletes === beforeSave.deletes && ranges === beforeSave.ranges,
    'encrypted saved hash update does not repeat completed recovery purge')
  ok((await st.set(path, { name: 'recovery', data: enc('late') }, d)).reason === 'sealed' &&
    (await st.recoveryStatus(path, {}, d)).reason === 'sealed',
    'stable denial epoch still refuses legacy and delta recovery')
  // Older host latch records lack version/epoch. Exercise conservative
  // migration with a deliberately seeded disposable legacy partition.
  const otherPath = bg.pathFromSender(B)!
  const oldSeal = 's' + sep + otherPath + sep + 'recovery'
  await st.set(otherPath, { name: 'recovery', data: enc('legacy fixture') }, d)
  await db.put(oldSeal, { at: clock - 100 })
  const upgraded = await st.sealRecovery(otherPath, { sealed: true }, d)
  const upgradedRecord = await db.get(oldSeal)
  ok(upgraded.ok && upgradedRecord?.version === 1 && typeof upgradedRecord.epoch === 'string' &&
    upgradedRecord.epoch !== receipt?.epoch && upgradedRecord.at === clock - 100 &&
    ![...mem.m.values()].includes(enc('legacy fixture')),
    'legacy latch upgrades by repurging and preserving original denial time')
  ok(JSON.stringify(await db.get(seal)) === JSON.stringify(receipt),
    'another path upgrade does not alter first denial epoch')
}

console.log('\n— relay native codec and compatibility fallback')
{
  // Run the actual relay in fresh worlds, with and without typed-array
  // native base64 support. Count JS binary-string bytes at the old codec
  // boundary, not native allocations or process RSS.
  const source = readFileSync(join(SRC, 'src/relay.js'), 'utf8')
  class LegacyBytes extends Uint8Array {
    // Hide the inherited native methods without altering the process globals.
  }
  Object.defineProperty(LegacyBytes.prototype, 'toBase64', { value: undefined })
  Object.defineProperty(LegacyBytes, 'fromBase64', { value: undefined })
  const make = (Bytes: typeof Uint8Array) => {
    let encoded = 0, decoded = 0
    const win = { addEventListener() {}, postMessage() {} }
    const ctx = createContext({
      window: win, chrome: { runtime: { sendMessage: async () => ({}) } }, Uint8Array: Bytes, String, console,
      btoa: (s: string) => { encoded += s.length; return btoa(s) },
      atob: (s: string) => { const value = atob(s); decoded += value.length; return value },
    })
    runInContext(source, ctx)
    return {
      encode: runInContext('toB64', ctx) as (u8: Uint8Array) => string,
      decode: runInContext('fromB64', ctx) as (b64: string) => Uint8Array,
      counts: () => ({ encoded, decoded }),
    }
  }
  const fallback = make(LegacyBytes)
  // Deterministic feature-present branch even when CI's Node lacks the
  // browser APIs. The Buffer-backed stand-ins test dispatch, not native
  // allocation behavior; the installed Chromium benchmark tests real APIs.
  class FeatureBytes extends Uint8Array {}
  Object.defineProperty(FeatureBytes.prototype, 'toBase64', {
    value: function(this: Uint8Array) { return Buffer.from(this).toString('base64') },
  })
  Object.defineProperty(FeatureBytes, 'fromBase64', {
    value: (s: string) => new FeatureBytes(Buffer.from(s, 'base64')),
  })
  const native = make(FeatureBytes)
  const bytes = new Uint8Array(st.CHUNK + 7)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 17) & 255
  const sample = bytes.subarray(3, 3 + st.CHUNK)
  const expected = Buffer.from(sample).toString('base64')
  const oldEncoded = fallback.encode(new LegacyBytes(bytes).subarray(3, 3 + st.CHUNK))
  const oldDecoded = fallback.decode(oldEncoded)
  ok(oldEncoded === expected && Buffer.from(oldDecoded).equals(Buffer.from(sample)),
    'older-browser fallback preserves exact standard base64 and nonzero byte offset')
  ok(fallback.counts().encoded === st.CHUNK && fallback.counts().decoded === st.CHUNK,
    'compatibility fallback retains original binary-string conversion')
  {
    const encoded = native.encode(new FeatureBytes(bytes).subarray(3, 3 + st.CHUNK)), decoded = native.decode(encoded)
    ok(encoded === expected && Buffer.from(decoded).equals(Buffer.from(sample)),
      'native codec preserves full chunk wire bytes and nonzero byte offset')
    ok(native.counts().encoded === 0 && native.counts().decoded === 0,
      'feature-present codec dispatch bypasses both old binary-string conversions for a 3 MiB chunk')
    for (const values of [[], [0], [0, 255], [0, 1, 255], [255, 250, 1, 2]]) {
      const plain = FeatureBytes.from(values), legacy = new LegacyBytes(plain)
      ok(native.encode(plain) === fallback.encode(legacy) &&
        Buffer.from(native.decode(native.encode(plain))).equals(Buffer.from(plain)),
        'native codec retains canonical padding for ' + values.length + ' bytes')
    }
    console.log('RELAY CODEC ' + JSON.stringify({ bytes: sample.length, native: native.counts(), fallback: fallback.counts() }))
  }
}

console.log('\n— direct recovery chunk decode')
{
  const source = readFileSync(join(SRC, 'src/relay.js'), 'utf8')
  // Stand-ins exercise dispatch even on Node versions without setFromBase64.
  // Real browser coverage separately exercises the native implementation.
  let direct = 0, temporary = 0
  class DirectBytes extends Uint8Array {}
  Object.defineProperty(DirectBytes, 'fromBase64', { value: (data: string) => {
    temporary++
    return new DirectBytes(Buffer.from(data, 'base64'))
  } })
  Object.defineProperty(DirectBytes.prototype, 'setFromBase64', { value: function(this: Uint8Array, data: string) {
    direct++
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length > this.length) return { read: 0, written: 0 }
    this.set(bytes)
    return { read: data.length, written: bytes.length }
  } })
  class FallbackBytes extends DirectBytes {}
  Object.defineProperty(FallbackBytes.prototype, 'setFromBase64', { value: undefined })
  const chunks = [Buffer.from([0, 1, 255]), Buffer.from([254, 3]), Buffer.from([42])]
  const expected = Buffer.concat(chunks)
  const run = async (Bytes: typeof Uint8Array, size: number, pieces = chunks) => {
    const win = { addEventListener() {}, postMessage() {} }
    const ctx = createContext({ window: win, Uint8Array: Bytes, btoa, atob, String, console,
      chrome: { runtime: { sendMessage: async ({ op, payload }: any) => {
        if (op === 'store.get') return { ok: true, found: true, size, n: pieces.length, tx: 'fixture-generation' }
        if (op === 'store.chunk') return { ok: true, data: pieces[payload.i].toString('base64') }
        return {}
      } } } })
    runInContext(source, ctx)
    try { return await runInContext('storeRequest', ctx)('store.get', { name: 'recovery' }) }
    catch { return { ok: false } }
  }
  const result = await run(DirectBytes, expected.length)
  ok(result.ok && Buffer.from(result.bytes).equals(expected) && direct === chunks.length && temporary === 0,
    'chunked recovery decodes directly into exact output without temporary decoded arrays')
  const before = temporary
  const fallback = await run(FallbackBytes, expected.length)
  ok(fallback.ok && Buffer.from(fallback.bytes).equals(expected) && temporary === before + chunks.length,
    'older browser still decodes exact chunks through allocating fallback')
  ok(!(await run(DirectBytes, expected.length + 1)).ok &&
    !(await run(FallbackBytes, expected.length + 1)).ok,
    'both codecs refuse incomplete assembly instead of returning zero-filled tail')
  ok(!(await run(DirectBytes, expected.length - 1)).ok &&
    !(await run(FallbackBytes, expected.length - 1)).ok,
    'both codecs refuse chunk data exceeding remaining destination capacity')
  const big = Buffer.alloc(st.CHUNK, 173)
  const full = await run(DirectBytes, st.CHUNK + 2, [big, Buffer.from([0,255])])
  ok(full.ok && full.bytes.length === st.CHUNK + 2 && Buffer.from(full.bytes).equals(Buffer.concat([big, Buffer.from([0,255])])),
    'full-size chunk and padded final chunk assemble byte for byte')
}

console.log('\n— bounded experimental recovery read pairs')
{
  const mem = memory()
  let atomic = 0
  const d = deps({ ...mem, atomic: async (fn: any) => { atomic++; return fn(mem) } }, {
    experimentalRecovery: true, experimentalReadBatch: true,
  })
  const path = bg.pathFromSender(A)!
  const pieces = ['first-', 'second-', 'third-', 'fourth-', 'last']
  const initial = await st.beginRecovery(path, { expected: null, parts: pieces.map(s => ({ size: s.length })) }, d)
  if (!initial.ok) throw Error('fixture begin failed')
  for (let i = 0; i < pieces.length; i++) {
    if (!(await st.stageRecovery(path, { tx: initial.tx, i, data: enc(pieces[i]) }, d)).ok) throw Error('fixture stage failed')
  }
  if (!(await st.commitRecovery(path, { tx: initial.tx }, d)).ok) throw Error('fixture commit failed')
  const get = () => bg.storeOp('store.get', A, { name: 'recovery' }, d)
  const head = await get()
  const request = { name: 'recovery', tx: head.tx, i: 0, count: 2 }
  const before = atomic
  const pair = await bg.storeOp('store.chunk', A, request, d)
  ok(head.batch === 2 && pair.ok && pair.chunks?.map(dec).join('') === pieces.slice(0,2).join('') && atomic === before + 1,
    'worker advertises bounded pairs and resolves both refs in one atomic read')
  ok(!(await bg.storeOp('store.chunk', B, request, d)).ok &&
    !(await bg.storeOp('store.chunk', { ...A, frameId: 1 }, request, d)).ok,
    'batch cannot escape browser-stamped document partition or top frame')
  ok(!(await bg.storeOp('store.chunk', A, { ...request, count: 3 }, d)).ok &&
    !(await bg.storeOp('store.chunk', A, { ...request, i: 4 }, d)).ok &&
    !(await bg.storeOp('store.chunk', A, { ...request, name: 'memberkey' }, d)).ok,
    'batch rejects excess count, tail overflow and member key requests')
  const ordinary = { ...d, experimentalReadBatch: false }
  ok((await bg.storeOp('store.get', A, { name: 'recovery' }, ordinary)).batch === undefined &&
    !(await bg.storeOp('store.chunk', A, request, ordinary)).ok &&
    (await bg.storeOp('store.chunk', A, { name: 'recovery', tx: head.tx, i: 0 }, ordinary)).data === enc(pieces[0]),
    'unnegotiated worker preserves legacy single reads but refuses pairs')
  let messages = 0, paired = 0
  const win = { addEventListener() {}, postMessage() {} }
  const ctx = createContext({ window: win, Uint8Array, btoa, atob, String, console,
    chrome: { runtime: { sendMessage: async (m: any) => {
      if (m.op === 'hello') return {}
      if (m.op === 'store.chunk') { messages++; if (m.payload.count === 2) paired++ }
      return bg.storeOp(m.op, A, m.payload, d)
    } } } })
  runInContext(readFileSync(join(SRC, 'src/relay.js'), 'utf8'), ctx)
  const restored = await runInContext('storeRequest', ctx)('store.get', { name: 'recovery' })
  ok(restored.ok && new TextDecoder().decode(restored.bytes) === pieces.join('') && messages === 3 && paired === 2,
    'actual relay reads five chunks with three worker messages and exact bytes')
  const replacement = await st.beginRecovery(path, { expected: head.tx, parts: [{ reuse: 2 }, { reuse: 0 }] }, d)
  if (!replacement.ok || !(await st.commitRecovery(path, { tx: replacement.tx }, d)).ok) throw Error('fixture replacement failed')
  ok((await bg.storeOp('store.chunk', A, request, d)).reason === 'gone',
    'stale batch generation cannot read replacement')
  const newHead = await get()
  const newPair = await bg.storeOp('store.chunk', A, { ...request, tx: newHead.tx }, d)
  ok(newPair.ok && newPair.chunks?.map(dec).join('') === pieces[2]+pieces[0],
    'batch resolves reused refs in committed logical order')
  if (!(await st.sealRecovery(path, { sealed: true }, d)).ok) throw Error('fixture seal failed')
  ok((await bg.storeOp('store.chunk', A, { ...request, tx: newHead.tx }, d)).reason === 'sealed' &&
    !(await get()).found, 'sealed partition refuses batched reads and hides its head')
}

console.log('\n— generation-pinned streaming recovery reads')
{
  const mem = memory()
  const plain = '<script id="bento-doc" type="application/json">{"format":"bento/slides"}</' + 'script>'
  const encrypted = '<script id="bento-doc" type="application/json">{"format":"bento/enc"}</' + 'script>'
  let file = plain, probes = 0
  const d = deps({ ...mem, atomic: async (fn: any) => fn(mem) }, {
    experimentalRecovery: true, experimentalFileObservation: true,
    experimentalHostWriteCoordination: true, experimentalStreamRead: true,
    readRecoveryFile: async () => { probes++; return new Response(file) },
  })
  const path = bg.pathFromSender(A)!
  const parts = ['hello ', 'world!']
  const seed = await st.beginRecovery(path, { expected: null, parts: parts.map(s => ({ size: s.length })) }, d)
  if (!seed.ok) throw Error('fixture begin failed')
  for (let i = 0; i < parts.length; i++)
    if (!(await st.stageRecovery(path, { tx: seed.tx, i, data: enc(parts[i]) }, d)).ok) throw Error('fixture stage failed')
  if (!(await st.commitRecovery(path, { tx: seed.tx }, d)).ok) throw Error('fixture commit failed')
  const op = 'store.recovery.readPart'
  const request = { generation: seed.tx, i: 0 }
  const result = await bg.storeOp(op, A, request, d)
  ok(result.ok && result.generation === seed.tx && result.i === 0 && result.size === parts[0].length &&
    dec(result.data) === parts[0] && probes > 0, 'streaming read resolves one pinned committed part after independent file observation')
  const before = probes
  const second = await bg.storeOp(op, A, { ...request, i: 1 }, d)
  ok(second.ok && dec(second.data) === parts[1] && probes === before + 1, 'each streamed part independently observes current file state')
  for (const flag of ['experimentalRecovery', 'experimentalFileObservation', 'experimentalHostWriteCoordination', 'experimentalStreamRead'])
    ok((await bg.storeOp(op, A, request, { ...d, [flag]: false })).reason === 'unsupported',
      'streaming read requires ' + flag)
  ok(!(await bg.storeOp(op, B, request, d)).ok &&
    !(await bg.storeOp(op, { ...A, frameId: 1 }, request, d)).ok &&
    !(await bg.storeOp(op, A, { ...request, name: 'memberkey' }, d)).ok &&
    !(await bg.storeOp(op, A, { ...request, path: bg.pathFromSender(B) }, d)).ok,
    'streaming reads cannot select another partition, frame or member key')
  ok(!(await bg.storeOp(op, A, { ...request, i: 2 }, d)).ok &&
    !(await bg.storeOp(op, A, { ...request, count: 2 }, d)).ok,
    'streaming read rejects index overflow and extra fields')
  file = 'unrecognized'
  const unknown = await bg.storeOp(op, A, request, d)
  ok(!unknown.ok && unknown.reason === 'recovery file state unknown' &&
    (await st.recoveryStatus(path, {}, d)).ok, 'unknown external state refuses part without establishing a seal')
  file = plain
  const replacement = await st.beginRecovery(path, { expected: seed.tx, parts: [{ reuse: 1 }, { reuse: 0 }] }, d)
  if (!replacement.ok || !(await st.commitRecovery(path, { tx: replacement.tx }, d)).ok) throw Error('fixture replacement failed')
  ok((await bg.storeOp(op, A, request, d)).reason === 'gone', 'streaming read never substitutes a replacement generation')
  const reordered = await bg.storeOp(op, A, { generation: replacement.tx, i: 0 }, d)
  ok(reordered.ok && dec(reordered.data) === parts[1], 'pinned streaming read follows committed logical ref order')
  file = encrypted
  const denied = await bg.storeOp(op, A, { generation: replacement.tx, i: 1 }, d)
  ok(!denied.ok && denied.reason === 'sealed' && (await st.recoveryStatus(path, {}, d)).reason === 'sealed',
    'external encryption between parts refuses next read and establishes durable seal')
  file = plain
  ok((await bg.storeOp(op, A, { generation: replacement.tx, i: 1 }, d)).reason === 'sealed',
    'later plaintext observation cannot reopen a sealed stream')
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
