#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The real clients on the sync server people run themselves (server/local-sync).
//
//   node scripts/test-local-sync-clients.ts
//
// The server is the BUILT file, in its own process, on this computer only. Each
// document is a process running its app's own store, session and online
// transport (scripts/lib/local-sync-peer.ts): slides on the kernel transport,
// dash on its own. Documents get to the server the way a person's do: their
// keys are minted for the public relay, and relink() points them here.
//
//   [slides] / [dash]  two people edit and converge; one who comes later gets
//                      it all; a read-only copy sees edits and cannot make them;
//                      a removed member is cut off; the server is killed in the
//                      middle, edits are made while it is away, and everyone
//                      has everything after it is back; one large edit; the
//                      server's data is deleted, and who was offline while
//                      someone else wrote and left still gets it
//   [picture]          a picture too large for an edit goes by the picture
//                      store, and is still there for someone joining later; a
//                      second person whose copy is older than the picture gets it
//                      after the data was deleted and after both moved to another
//                      server, whoever opens first; two people with different pictures
//                      put all of them back, after the data was deleted or an older
//                      backup of it was put in its place
//   [full]             the server is full: an edit made meanwhile, also one that
//                      was saved and opened again, and a picture arrive by
//                      themselves when there is space, for who opens it later too
//   [back]             someone comes back, after a lost connection or by opening a
//                      saved copy, while the others' edits are only on the server:
//                      what they then store there never replaces those edits. And
//                      coming back does not store the same edits again
//   [away]             edits made while away that are too much for one frame, and more
//                      quick edits than the server takes in 10 s, all arrive
//   [anew]             the server's data was deleted, and someone with an older copy is
//                      there first: a document that is still open puts back what only
//                      it has
//   [show]             a broadcast: the audience sees the slides and the
//                      presenter's moves, never the notes, before and after a
//                      restart, and it ends when the presenter ends it

import { execFileSync, fork, spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { LocalRelay } = await import('../server/local-sync/src/host.mjs')
const { relink } = await import('../server/local-sync/src/relink.mjs')
const { collabForReader, collabForInvite } = await import('../kernel/src/docfields.ts')

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any
let checks = 0, failures = 0
const ok = (c: boolean, m: string) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (fn: () => Any, ms = 12000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(40) } }

// --- the server ------------------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), 'bento-local-clients-'))
execFileSync(process.execPath, [join(root, 'scripts/build-local-sync.mjs'), '--out', tmp], { stdio: ['ignore', 'ignore', 'inherit'] })
const file = join(tmp, readdirSync(tmp).find((f) => f.endsWith('.mjs'))!)
const freePort = (): Promise<number> => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)) }) })
const port = await freePort()
const HERE = `ws://localhost:${port}`
let server: ChildProcess | null = null
// stopped from outside (a time limit, Ctrl+C): do not leave the server running
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(tmp, { recursive: true, force: true }) })
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130))
async function serve(port: number, data: string): Promise<ChildProcess> {
  const p = spawn(process.execPath, [file, '--port', String(port), '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  p.stdout!.on('data', (d) => { out += d })
  if (!(await until(() => out.includes('press Ctrl+C')))) throw new Error('the server did not start: ' + out)
  return p
}
const data = join(tmp, 'data')
let second: ChildProcess | null = null
process.on('exit', () => { second?.kill('SIGKILL') })
async function up() { server = await serve(port, data) }
async function kill() {
  const p = server!
  const gone = new Promise((r) => p.once('exit', r))
  p.kill('SIGKILL')
  await gone
}

/** A way to the server that can be cut: one person's Wi-Fi. */
async function wifi(to = port) {
  const socks = new Set<net.Socket>()
  let on = true, pictures = true
  const s = net.createServer((c) => {
    if (!on) { c.destroy(); return }
    const u = net.connect(to, '127.0.0.1')
    c.on('data', (d) => { if (!pictures && d.subarray(0, 7).toString('latin1') === 'GET /b/') { c.destroy(); u.destroy() } })
    for (const [x, y] of [[c, u], [u, c]]) { socks.add(x); x.pipe(y); x.on('error', () => {}); x.on('close', () => { socks.delete(x); y.destroy() }) }
  })
  await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r) })
  return { at: `ws://localhost:${(s.address() as net.AddressInfo).port}`, off() { on = false; for (const x of socks) x.destroy() }, on() { on = true }, /** false: every download of one fails */ pictures(v: boolean) { pictures = v }, end() { this.off(); s.close() } }
}

// --- the people ------------------------------------------------------------------
type Peer = Record<string, (...a: Any[]) => Promise<Any>> & { end(): Promise<unknown> }
const lib = ['slides', 'type', 'spaces', 'dash', 'draw'].map((a) => new URL(`../${a}/node_modules/esbuild/lib/main.js`, import.meta.url)).find((u) => existsSync(u))
if (!lib) throw new Error('esbuild is not installed: run `npm ci` in slides')
const esbuild = await import(lib.href)
const pages: Record<string, string> = {}
for (const app of ['slides', 'dash']) {
  pages[app] = join(tmp, `page-${app}.mjs`)
  await esbuild.build({
    entryPoints: [join(root, 'scripts/lib/local-sync-peer.ts')], outfile: pages[app], define: { APP: JSON.stringify(app) },
    bundle: true, format: 'esm', platform: 'node', target: 'node22', loader: { '.css': 'empty' }, logLevel: 'error',
  })
}
const running = new Set<ChildProcess>()
process.on('exit', () => { for (const p of running) p.kill('SIGKILL') })
/** One that neither starts nor answers must not keep the rig waiting without a word. */
async function inTime<T>(what: string, p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(`${what} took over a minute`)), 60_000) })
  try { return await Promise.race([p, late]) } finally { clearTimeout(t!) }
}
async function peer(app: string, doc: Any = null): Promise<Peer> {
  const p = fork(pages[app], { serialization: 'advanced', execArgv: [] })
  running.add(p)
  const wait = new Map<number, [(v: Any) => void, (e: Error) => void]>()
  let n = 0
  const gone = new Promise<void>((r) => { p.once('exit', () => { running.delete(p); r(); for (const [, no] of wait.values()) no(new Error(`a ${app} document ended by itself`)) }) })
  await inTime(`starting a ${app} document`, new Promise<void>((res, rej) => {
    p.once('error', rej)
    p.once('exit', () => rej(new Error(`a ${app} document did not start`)))
    p.on('message', (m: Any) => {
      if (m.ready) return res()
      const [yes, no] = wait.get(m.id)!
      wait.delete(m.id)
      if (m.err) no(new Error(m.err))
      else yes(m.out)
    })
  }))
  const ask = (fn: string, ...args: Any[]) => !running.has(p) ? Promise.reject(new Error(`a ${app} document ended by itself`)) : inTime(`${fn} in a ${app} document`, new Promise<Any>((yes, no) => { const id = ++n; wait.set(id, [yes, no]); p.send({ id, fn, args }) }))
  await ask('open', doc)
  return new Proxy({} as Peer, {
    get: (_t, fn: string) => fn === 'then' ? undefined
      : fn === 'end' ? () => { p.kill('SIGKILL'); return inTime(`ending a ${app} document`, gone) }
        : (...args: Any[]) => ask(fn, ...args),
  })
}
const clone = (x: Any) => JSON.parse(JSON.stringify(x))
/** the way a person's document gets here: through the page's relink */
function toHere(doc: Any, here = HERE): Any {
  const html = `<script type="application/bento+json" id="bento-doc">${JSON.stringify(doc).replace(/</g, '\\u003c')}</script>`
  const r = relink(html, here) as { html?: string; problem?: string }
  if (!r.html) throw new Error('relink: ' + r.problem)
  return JSON.parse(/id="bento-doc">([\s\S]*?)<\/script>/.exec(r.html)![1])
}
/** `modified` is each copy's own clock, and is not synced */
const same = async (a: Peer, b: Peer) => { const [x, y] = [await a.doc(), await b.doc()]; delete x.modified; delete y.modified; return JSON.stringify(sorted(x)) === JSON.stringify(sorted(y)) }
const sorted = (x: Any): Any => Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x
const isOpen = (p: Peer) => until(async () => (await p.status()) === 'open')

const DECK = {
  format: 'bento/slides', version: 1, docId: 'local-sync-deck', title: 'Deck', aspect: '16:9',
  slides: [
    { id: 's1', notes: 'SECRET NOTES', transition: 'fade', elements: [
      { id: 'e1', type: 'text', x: 0, y: 0, w: 600, h: 100, html: 'One' }, { id: 'e2', type: 'text', x: 0, y: 200, w: 600, h: 100, html: 'Two' }] },
  ],
}
const BOOK = {
  format: 'bento/dash', version: 1, policy: 'bento-dash-1', docId: 'local-sync-book', title: 'Book',
  sheets: [{
    id: 'sh', kind: 'table', name: 'Data', rids: [[1, 40]], nextRid: 41,
    columns: [{ id: 'v', name: 'Value', type: 'number' }, { id: 't', name: 'Text', type: 'text' }],
    data: { v: { enc: 'raw', v: Array(40).fill(1) }, t: { enc: 'raw', v: Array(40).fill('a') } }, steps: [],
  }],
}
const pad = (n: number) => Array.from({ length: n / 8 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, 'x')).join('')

/** What each app's rows need: an edit in one place, one in another, and how to read them. */
const APPS: Record<string, Any> = {
  slides: {
    base: DECK,
    edit: (p: Peer, slot: number, v: string) => p.text(`e${slot}`, v),
    read: (d: Any, slot: number) => d.slides[0].elements.find((e: Any) => e.id === `e${slot}`)?.html,
  },
  dash: {
    base: BOOK,
    edit: (p: Peer, slot: number, v: string) => p.cells('t', [slot], [v]),
    read: (d: Any, slot: number) => { const c = d.sheets[0].data.t; return c.enc === 'dict' ? c.dict[c.v[slot - 1]] : c.v[slot - 1] },
  },
}

try {
  await up()
  for (const [app, how] of Object.entries(APPS)) {
    console.log(`\n[${app}]`)
    const maker = await peer(app)
    const collab = await maker.mint()
    const invite = await maker.invite(collab.ownerPriv, 'writer')
    ok(collab.room.startsWith('wss://sync.bento.page/d/w'), 'its keys were made for the public relay')
    const doc = toHere({ ...clone(how.base), collab })
    ok(doc.collab.room.startsWith(HERE + '/d/w'), 'and the copy points here')
    await maker.end()
    const has = async (p: Peer, slot: number, v: string, ms?: number) => !!(await until(async () => how.read(await p.doc(), slot) === v, ms))

    const owner = await peer(app, clone(doc))
    const member = await peer(app, { ...clone(doc), collab: collabForInvite(doc.collab, invite) })
    ok(await isOpen(owner) && await isOpen(member), 'the owner and a member connect')
    await Promise.all([how.edit(owner, 1, 'from the owner'), how.edit(member, 2, 'from the member')])
    ok(await has(member, 1, 'from the owner') && await has(owner, 2, 'from the member'), 'each gets what the other wrote at the same moment')
    ok(!!(await until(() => same(owner, member))), 'and the two documents are the same')

    const late = await peer(app, clone(doc))
    ok(await has(late, 1, 'from the owner') && await has(late, 2, 'from the member') && !!(await until(() => same(owner, late))), 'someone who opens an old copy later gets all of it')
    await late.end()

    // read-only is kept by the relay and by every other copy
    const reader = await peer(app, { ...clone(doc), collab: collabForReader(doc.collab) })
    ok(await has(reader, 2, 'from the member'), 'a read-only copy sees the document')
    await how.edit(reader, 1, 'from the reader')
    await how.edit(owner, 2, 'after the reader')
    ok(await has(member, 2, 'after the reader') && how.read(await member.doc(), 1) === 'from the owner' && how.read(await owner.doc(), 1) === 'from the owner', 'and what it changes reaches nobody')
    const after = await peer(app, clone(doc))
    ok(await has(after, 2, 'after the reader') && how.read(await after.doc(), 1) === 'from the owner', 'nor is it stored')
    await after.end(); await reader.end()

    // the server dies in the middle
    await how.edit(owner, 3 - 1, 'just before')
    await has(member, 2, 'just before')
    await kill()
    await how.edit(owner, 1, 'owner, while it was away')
    await how.edit(member, 2, 'member, while it was away')
    await sleep(300)
    await up()
    ok(await isOpen(owner) && await isOpen(member), 'killed and started again: both come back by themselves')
    ok(await has(owner, 2, 'member, while it was away') && await has(member, 1, 'owner, while it was away') && !!(await until(() => same(owner, member))), 'with what each did meanwhile')
    const fresh = await peer(app, clone(doc))
    ok(await has(fresh, 1, 'owner, while it was away') && await has(fresh, 2, 'member, while it was away'), 'and the server has it too')
    await fresh.end()

    // the server's data is deleted: its room starts over, with lower numbers
    {
      const d2 = toHere({ ...clone(how.base), docId: `${how.base.docId}-anew`, collab: await owner.mint() })
      const link = await wifi()
      const a = await peer(app, toHere(clone(d2), link.at))
      let b = await peer(app, clone(d2))
      await isOpen(a); await isOpen(b)
      for (let i = 0; i < 5; i++) { await how.edit(a, 1, `first ${i}`); await has(b, 1, `first ${i}`) }
      const wipe = async () => { await kill(); rmSync(data, { recursive: true }); await up() }
      await wipe()
      await isOpen(a); await isOpen(b)
      link.off()
      await how.edit(b, 2, 'while A was offline')
      await sleep(1200)
      const fileB = await b.saved(); await b.end(); link.on()
      ok(await has(a, 2, 'while A was offline', 45000), 'the data was deleted, one was offline while the other wrote and left: the first gets it')
      // and when the new room has grown past where the first one was
      b = await peer(app, fileB)
      await isOpen(b)
      link.off()
      await wipe()
      await isOpen(b)
      await how.edit(b, 2, 'early in the new room')
      await sleep(400)
      for (let i = 0; i < 15; i++) { await how.edit(b, 1, `later ${i}`); await sleep(130) }
      await sleep(800)
      await b.end(); link.on()
      // it tries again less and less often, and this was a while
      ok(await has(a, 1, 'later 14', 45000) && await has(a, 2, 'early in the new room', 5000), 'also when the new room has more in it than the old one had')
      await a.end(); link.end()
      await isOpen(owner); await isOpen(member)
    }

    // slides sends text a character at a time, so this is 1.3 MB on the wire, not
    // far under the relay's 1.9 MB
    const big = pad(240_000)
    await how.edit(owner, 1, big)
    ok(await has(member, 1, big, 20000), 'an edit of 240,000 characters arrives')
    ok(!(await owner.notices()).length, 'and nothing was refused')

    // removal
    const key = await member.me()
    ok(await owner.revoke(key, doc.collab.owner, doc.collab.ownerPriv), 'the owner removes the member')
    ok(!!(await until(async () => (await member.status()) === 'closed')), 'whose connection ends')
    await how.edit(member, 2, 'after removal')
    await how.edit(owner, 1, 'the owner goes on')
    await sleep(1500)
    ok(how.read(await owner.doc(), 2) !== 'after removal' && how.read(await member.doc(), 1) !== 'the owner goes on' && (await member.status()) === 'closed', 'and stays ended, in both directions')
    await owner.end(); await member.end()
  }

  console.log('\n[picture]')
  {
    const maker = await peer('slides')
    const doc = toHere({ ...clone(DECK), docId: 'local-sync-pic', collab: await maker.mint() })
    await maker.end()
    const a = await peer('slides', clone(doc)), b = await peer('slides', clone(doc))
    await isOpen(a); await isOpen(b)
    const uri = 'data:image/png;base64,' + Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString('base64').repeat(40)
    await a.picture('pic', uri)
    ok(!!(await until(async () => (await b.doc()).assets?.pic === uri, 20000)), `a picture of ${(uri.length * 0.75 / 1e6).toFixed(1)} MB reaches the other person whole`)
    ok(!!(await a.doc()).blobs?.pic, 'by the picture store, not as an edit')
    await a.end(); await b.end()
    await kill(); await up()
    const c = await peer('slides', clone(doc))
    ok(!!(await until(async () => (await c.doc()).assets?.pic === uri, 20000)), 'and after a restart it is there for someone who comes later')
    await c.end()

    // Two saved files: A's has the picture, B's is from before it.
    const uri2 = 'data:image/png;base64,' + Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString('base64').repeat(5)
    const has = async (p: Peer) => { const d = await p.doc(); return d.assets?.pic2 === uri2 && d.slides[0].elements.some((e: Any) => e.id === 'img-pic2') }
    const b0 = await peer('slides', clone(doc))
    await until(async () => (await b0.doc()).assets?.pic === uri, 20000)
    const fileB = await b0.saved(); await b0.end()
    const a0 = await peer('slides', clone(doc))
    await isOpen(a0)
    await a0.picture('pic2', uri2)
    await until(async () => (await a0.doc()).blobs?.pic2, 20000)
    const fileA = await a0.saved()
    ok(!!fileA.blobs?.pic2 && !fileB.blobs?.pic2 && !!fileA.collab.sync, 'two saved copies: one with a new picture, one from before it')

    // the data folder is deleted while A's document is open
    await kill(); rmSync(data, { recursive: true }); await up()
    await isOpen(a0)
    const b1 = await peer('slides', clone(fileB))
    ok(!!(await until(() => has(b1), 25000)), 'the server’s data was deleted under an open document: the other person still gets it')
    await a0.end(); await b1.end()

    // both files moved to another server, the one without the picture opened first
    const other = await freePort()
    second = await serve(other, join(tmp, 'other'))
    const b2 = await peer('slides', toHere(clone(fileB), `ws://localhost:${other}`))
    await isOpen(b2)
    const a2 = await peer('slides', toHere(clone(fileA), `ws://localhost:${other}`))
    ok(!!(await until(() => has(b2), 25000)), 'both copies moved to another server, the older one opened first: it gets the picture too')
    ok(!(await a2.notices()).length && !(await b2.notices()).length, 'and nobody was told of a problem')
    await a2.end(); await b2.end()
    second.kill('SIGKILL')
  }

  // Two people hold pictures, and one of them does not have the other's yet: B's
  // downloads fail until the server has lost them. B is back first, with only its own.
  await Promise.all(['deleted', 'an older backup'].map(async (what) => {
    const dir = join(tmp, `two-${what.length}`), pic = (n: number) => 'data:image/png;base64,' + Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString('base64').repeat(n)
    let relay = await new LocalRelay({ dir, port: 0 }).start()
    const { port } = relay
    const linkA = await wifi(port), linkB = await wifi(port)
    const maker = await peer('slides')
    const doc = { ...clone(DECK), docId: `local-sync-two-${what.length}`, collab: await maker.mint() }
    await maker.end()
    const back = async (from?: string) => { await relay.stop(); if (from) { rmSync(dir, { recursive: true, force: true }); if (existsSync(from)) cpSync(from, dir, { recursive: true }) } relay = await new LocalRelay({ dir, port }).start() }
    const a = await peer('slides', toHere(clone(doc), linkA.at)), b = await peer('slides', toHere(clone(doc), linkB.at))
    await isOpen(a); await isOpen(b)
    const backup = `${dir}-backup`
    if (what !== 'deleted') { await a.text('e1', 'before the backup'); await sleep(400); await relay.stop(); cpSync(dir, backup, { recursive: true }); await back(); await isOpen(a); await isOpen(b) }
    linkB.pictures(false)
    const [ofA, ofB] = [pic(8), pic(4)]
    const has = async (p: Peer, k: string, v: string) => (await p.doc()).assets?.[k] === v
    await a.picture('fromA', ofA)
    await until(async () => (await b.doc()).blobs?.fromA)
    await b.picture('fromB', ofB)
    await until(() => has(a, 'fromB', ofB), 20000)
    linkA.off(); linkA.on() // on this one it learns that both are stored
    await sleep(300); await isOpen(a); await sleep(1500)
    ok(await has(a, 'fromB', ofB) && !(await has(b, 'fromA', ofA)) && !!(await b.doc()).blobs?.fromB, `two people add a picture, and one lacks the other’s (then: ${what})`)
    linkA.off()
    await back(backup)
    linkB.pictures(true)
    await isOpen(b)
    await sleep(3000) // it puts its own picture back
    linkA.on()
    const c = await peer('slides', toHere(clone(doc), `ws://localhost:${port}`))
    ok(!!(await until(async () => await has(b, 'fromA', ofA) && await has(c, 'fromA', ofA) && await has(c, 'fromB', ofB), 60000)), `the server’s data is ${what}, and the one with fewer pictures is back first: everyone gets both`)
    await a.end(); await b.end(); await c.end(); linkA.end(); linkB.end(); await relay.stop()
  }))

  console.log('\n[full]')
  for (const [app, how] of Object.entries(APPS)) {
    // in this process, so that its limit can be moved
    const relay = await new LocalRelay({ dir: join(tmp, `full-${app}`), port: 0, limits: { silenceMs: 8000 } }).start()
    const at = `ws://localhost:${relay.port}`
    const nobody = `ws://localhost:${await freePort()}`
    const maker = await peer(app)
    const make = async (id: string) => toHere({ ...clone(how.base), docId: `${how.base.docId}-${id}`, collab: await maker.mint() }, at)
    const later = async (copy: Any, v: string) => {
      const p = await peer(app, clone(copy))
      const got = !!(await until(async () => how.read(await p.doc(), 1) === v, 5000))
      await p.end()
      return got
    }

    // an edit made while there is no server, in a room where nobody wrote since its snapshot
    const away = await make('away')
    let a = await peer(app, clone(away))
    await isOpen(a); await sleep(500)
    await a.end()
    a = await peer(app, toHere(clone(away), nobody))
    await how.edit(a, 1, 'on the train')
    await sleep(300)
    const train = toHere(await a.saved(), at)
    await a.end()
    a = await peer(app, train)
    await isOpen(a); await sleep(700)
    await a.end()
    ok(await later(away, 'on the train'), `${app}: edited without a server, saved, opened again, closed: who opens an old copy later gets it`)

    for (const [name, before] of [['after other edits', true], ['as the first edit', false]] as const) {
      const old = await make(before ? 'full' : 'full-first')
      a = await peer(app, clone(old))
      await isOpen(a); await sleep(500)
      if (before) { await how.edit(a, 2, 'before'); await sleep(500) }
      relay.store.limit = 1
      await how.edit(a, 1, 'IMPORTANT')
      const refused = await until(async () => (await a.notices()).includes('storage-failed'))
      await sleep(300)
      const file = await a.saved()
      await a.end()
      a = await peer(app, file)
      await isOpen(a); await sleep(700)
      const [conn] = relay.conns.keys()
      relay.store.limit = Infinity
      await until(() => !relay.conns.has(conn), 6000)
      await isOpen(a); await sleep(1500)
      await a.end()
      ok(refused && await later(old, 'IMPORTANT'), `${app}: an edit refused by a full server, ${name}, saved and opened again: with space again it is sent, and who comes later gets it`)
    }

    const doc = await make('stay')
    a = await peer(app, clone(doc))
    const b = await peer(app, clone(doc))
    await isOpen(a); await isOpen(b); await sleep(500)
    relay.store.limit = 1
    await how.edit(a, 1, 'kept')
    await until(async () => (await a.notices()).length)
    relay.store.limit = Infinity
    ok(!!(await until(async () => how.read(await b.doc(), 1) === 'kept', 8000)), `${app}: and in a document that stays open`)
    if (app === 'slides') {
      await isOpen(a); await sleep(500)
      relay.store.limit = relay.store.roomBytes + 200_000
      const uri = 'data:image/png;base64,' + Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString('base64').repeat(12)
      await a.picture('big', uri)
      await until(async () => (await b.doc()).slides[0].elements.length === 3)
      await sleep(1500)
      const had = (await b.doc()).assets?.big
      relay.store.limit = Infinity
      ok(!had && !!(await until(async () => (await b.doc()).assets?.big === uri, 20000)), 'a picture there was no space for: with space again it arrives, and nobody had to edit')
    }
    await a.end(); await b.end(); await maker.end()
    await relay.stop()
  }

  console.log('\n[back]')
  {
    const relay = await new LocalRelay({ dir: join(tmp, 'back'), port: 0 }).start()
    const at = `ws://localhost:${relay.port}`
    const sees = async (p: Peer, how: Any, want: string[]) => { const d = await p.doc(); return want.every((v, i) => how.read(d, i + 1) === v) }
    for (const [app, how] of Object.entries(APPS)) for (const kind of ['w', 'r']) {
      // `r`: a room of an older document, without signatures
      const maker = await peer(app)
      let collab = await maker.mint()
      if (kind === 'r') collab = { room: collab.room.replace('/d/w', '/d/r'), key: collab.key, on: true }
      await maker.end()
      const base = clone(how.base)
      if (app === 'slides') base.slides[0].elements.push(...[3, 4].map((n) => ({ id: `e${n}`, type: 'text', x: 0, y: 0, w: 6, h: 1, html: '-' })))
      const old = { ...base, docId: `${base.docId}-back-${kind}`, collab: { ...collab, room: collab.room.replace(/^wss?:\/\/[^/]+/, at) } }
      const want = ['first']
      let a = await peer(app, clone(old))
      await isOpen(a)
      await how.edit(a, 1, 'first'); await sleep(500)
      const file = await a.saved()
      await a.end()
      /** someone else writes, and leaves when the server has it */
      const others = async (v: string) => {
        const b = await peer(app, clone(old))
        await until(() => sees(b, how, want))
        for (let i = 2; i <= 4; i++) { await how.edit(b, i, `${v} ${i}`); want[i - 1] = `${v} ${i}`; await sleep(150) }
        await sleep(300)
        await b.end()
      }
      const later = async () => { const p = await peer(app, clone(old)); const got = !!(await until(() => sees(p, how, want), 3000)); await p.end(); return got }

      await others('one')
      a = await peer(app, clone(file))
      await isOpen(a); await until(() => sees(a, how, want)); await sleep(500)
      await a.end()
      ok(await later(), `${app}, /d/${kind}: a saved copy is opened after others wrote and left: who comes later still gets their edits`)

      const link = await wifi(relay.port)
      a = await peer(app, toHere(clone(file), link.at))
      await isOpen(a); await sleep(500)
      const c = await peer(app, clone(file)) // so that what the file brings along is stored
      await isOpen(c); await sleep(500); await c.end()
      link.off()
      await others('two')
      link.on()
      await until(() => sees(a, how, want), 20000); await sleep(500)
      await a.end()
      ok(await later(), `${app}, /d/${kind}: the same when it was open and its connection was away meanwhile`)

      a = await peer(app, toHere(clone(old), link.at))
      await isOpen(a)
      want[0] = pad(60_000)
      await how.edit(a, 1, want[0]); await sleep(1500)
      const before = relay.store.roomBytes
      for (let i = 0; i < 3; i++) { link.off(); await sleep(100); link.on(); await until(async () => (await a.status()) !== 'open', 3000); await isOpen(a); await sleep(400) }
      ok(relay.store.roomBytes - before < 30_000, `${app}, /d/${kind}: three lost connections do not store a large edit again (${relay.store.roomBytes - before} bytes more)`)
      await a.end(); link.end()
      ok(await later(), `${app}, /d/${kind}: and it is there`)
    }
    await relay.stop()
  }

  console.log('\n[away]')
  await Promise.all(Object.entries(APPS).map(async ([app, how]) => {
    const relay = await new LocalRelay({ dir: join(tmp, `away-${app}`), port: 0 }).start()
    const link = await wifi(relay.port)
    const maker = await peer(app)
    const base = clone(how.base)
    if (app === 'slides') base.slides[0].elements.push(...Array.from({ length: 38 }, (_, i) => ({ id: `e${i + 3}`, type: 'text', x: 0, y: 0, w: 6, h: 1, html: '-' })))
    const old = { ...base, docId: `${base.docId}-away`, collab: await maker.mint() }
    await maker.end()
    const at = (n: number | string) => ({ ...clone(old), collab: { ...old.collab, room: old.collab.room.replace(/^wss?:\/\/[^/]+/, `ws://localhost:${n}`) } })
    const a = await peer(app, at(link.at.split(':').pop()!)), b = await peer(app, at(relay.port))
    await isOpen(a); await isOpen(b)
    const want: string[] = Array(40).fill('')
    const put = async (slot: number, v: string) => { want[slot - 1] = v; await how.edit(a, slot, v) }
    const wrong = async (p: Peer) => { const d = await p.doc(); return want.filter((v, i) => v && how.read(d, i + 1) !== v).length }
    await put(8, 'earlier'); await until(async () => !(await wrong(b)))
    link.off()
    await until(async () => (await a.status()) !== 'open')
    // slides sends text a character at a time, five times its size
    for (let i = 1; i <= 7; i++) await put(i, pad(app === 'slides' ? 60_000 : 300_000))
    link.on()
    await isOpen(a)
    await put(9, 'typed when it was back')
    ok(!!(await until(async () => !(await wrong(b)), 25000)), `${app}: seven edits made while away, over 2 MB together, and the one after them reach the other person`)
    ok(!(await a.notices()).length, `${app}: and none was refused`)

    for (let i = 0; i < 230; i++) { await put(10 + (i % 30), `quick ${i}`); await sleep(10) }
    ok(!!(await until(async () => !(await wrong(b)), 8000)), `${app}: 230 edits within a few seconds, and then none: the other person has the last of each (${await wrong(b)} wrong)`)
    await a.end(); await b.end()
    const later = await peer(app, at(relay.port))
    ok(!!(await until(async () => !(await wrong(later)), 5000)), `${app}: and so has someone who comes later`)
    await later.end(); link.end(); await relay.stop()
  }))

  console.log('\n[anew]')
  await Promise.all(Object.entries(APPS).flatMap(([app, how]) => ['w', 'r'].map(async (kind) => {
    let relay = await new LocalRelay({ dir: join(tmp, `anew-${app}-${kind}`), port: 0 }).start()
    const link = await wifi(relay.port)
    const maker = await peer(app)
    let collab = await maker.mint()
    if (kind === 'r') collab = { room: collab.room.replace('/d/w', '/d/r'), key: collab.key, on: true }
    await maker.end()
    const base = clone(how.base)
    if (app === 'slides') base.slides[0].elements.push(...[3, 4].map((n) => ({ id: `e${n}`, type: 'text', x: 0, y: 0, w: 6, h: 1, html: '-' })))
    const old = { ...base, docId: `${base.docId}-anew-${kind}`, collab: { ...collab, room: collab.room.replace(/^wss?:\/\/[^/]+/, `ws://localhost:${relay.port}`) } }
    const shows = async (p: Peer, want: string[]) => { const d = await p.doc(); return want.every((v, i) => how.read(d, i + 1) === v) }
    // two edits, folded into the room's snapshot by a copy that was saved and opened again
    let p = await peer(app, clone(old))
    await isOpen(p); await how.edit(p, 1, 'X1'); await how.edit(p, 2, 'X2'); await sleep(500)
    const file = await p.saved(); await p.end()
    p = await peer(app, clone(file)); await isOpen(p); await sleep(700); await p.end()

    const a = await peer(app, toHere(clone(old), link.at)) // has them from the snapshot only
    ok(!!(await until(() => shows(a, ['X1', 'X2']))), `${app}, /d/${kind}: two edits from before are in an open document`)
    link.off()
    const { port } = relay
    await relay.stop()
    relay = await new LocalRelay({ dir: join(tmp, `anew-${app}-${kind}-2`), port }).start()
    const b = await peer(app, clone(old))
    await isOpen(b); await how.edit(b, 3, 'B3'); await sleep(400)
    link.on()
    await until(() => shows(a, ['X1', 'X2', 'B3']), 30000)
    await how.edit(a, 4, 'A4')
    const all = ['X1', 'X2', 'B3', 'A4']
    ok(!!(await until(() => shows(b, all), 8000)), `${app}, /d/${kind}: the data was deleted, an older copy was there first: it gets them from the open one`)
    await sleep(300); await a.end(); await b.end()
    const later = await peer(app, clone(old))
    ok(!!(await until(() => shows(later, all), 5000)), `${app}, /d/${kind}: and so does who comes after both have left`)
    await later.end(); link.end(); await relay.stop()
  })))

  console.log('\n[show]')
  {
    const maker = await peer('slides')
    const collab = await maker.mint()
    const ticket = { key: await maker.roomKey(), invite: await maker.invite(collab.ownerPriv, 'audience') }
    await maker.end()
    const doc = toHere({ ...clone(DECK), docId: 'local-sync-show', collab })
    const presenter = await peer('slides', clone(doc))
    await isOpen(presenter)
    const seat = await presenter.ticket(ticket)
    const early = await peer('slides', clone(seat))
    ok(!!(await until(async () => (await early.shows()).some((e: Any) => e.t === 'closed' && e.code === 4002))), 'before the show, the audience is told to wait')
    await presenter.present(ticket)
    await presenter.text('e1', 'Live now')
    ok(!!(await until(async () => APPS.slides.read(await early.doc(), 1) === 'Live now', 20000)), 'then it starts, and they see an edit made on stage')
    await presenter.nav({ slide: 's1', step: 2 })
    ok(!!(await until(async () => (await early.shows()).some((e: Any) => e.kind === 'nav' && e.payload?.step === 2))), 'and the presenter’s moves')
    const late = await peer('slides', clone(seat))
    ok(!!(await until(async () => APPS.slides.read(await late.doc(), 1) === 'Live now')) && !!(await until(async () => (await late.shows()).some((e: Any) => e.kind === 'nav'))), 'someone who comes late sees where it is')
    ok(!JSON.stringify([await early.doc(), await late.doc()]).includes('SECRET'), 'nobody in the audience has the notes')
    await early.text('e1', 'from a seat')
    await sleep(400)
    ok(APPS.slides.read(await presenter.doc(), 1) === 'Live now' && APPS.slides.read(await late.doc(), 1) === 'Live now', 'and nothing they do gets out')
    ok(!!(await until(async () => (await presenter.shows()).some((e: Any) => e.t === 'count' && e.n === 2))), 'the presenter is told how many are watching')
    await kill(); await up()
    await isOpen(presenter)
    await presenter.text('e2', 'After the restart')
    ok(!!(await until(async () => APPS.slides.read(await early.doc(), 2) === 'After the restart' && APPS.slides.read(await late.doc(), 2) === 'After the restart', 20000)), 'the server is killed and started again: the show goes on')
    await presenter.endShow()
    ok(!!(await until(async () => (await late.shows()).some((e: Any) => e.t === 'closed' && e.code === 4001))), 'and it ends for everyone when the presenter ends it')
    await presenter.end(); await early.end(); await late.end()
  }
} catch (e) {
  ok(false, `the rig ran to its end (${(e as Error).stack})`)
} finally {
  for (const p of running) p.kill('SIGKILL')
  server?.kill('SIGKILL')
  second?.kill('SIGKILL')
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
