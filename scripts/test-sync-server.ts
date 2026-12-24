#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Documents use the sync server a person chooses, and none until then.
//
//   node scripts/test-sync-server.ts
//
// The real store, session and online transport of bento/slides (the kernel's)
// and of bento/dash, against the real relay Room from
// server/sync-worker in the fake Durable Object world of lib/relay-harness.ts.
// Only the network between them is made up: a WebSocket and a fetch that find a
// relay by address, refuse an address with none, and count every attempt.

import { register } from 'node:module'
import { mkState, Room, req, lastServer } from './lib/relay-harness.ts'

type Relay = { rooms: Map<string, { room: InstanceType<typeof Room>; queue: Promise<unknown> }>; blobs: Map<string, Uint8Array>; mute?: boolean; bytesPerMs?: number }
const relays = new Map<string, Relay>()
const relay = (host: string, opts: Partial<Relay> = {}): Relay => {
  const r: Relay = { rooms: new Map(), blobs: new Map(), ...opts }
  relays.set(host, r)
  return r
}
const dialled: string[] = []
let longest = 0 // the longest frame a client sent
const pictures: string[] = [] // "<METHOD> <host>"
let upgrade: Promise<unknown> = Promise.resolve()

class RigSocket extends EventTarget {
  static OPEN = 1
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  url: string
  private server: { sent: string[]; send(t: string): void; closed: boolean } | null = null
  private r?: { room: InstanceType<typeof Room>; queue: Promise<unknown> }
  constructor(url: string) {
    super()
    this.url = url
    dialled.push(url)
    const u = new URL(url)
    const at = relays.get(u.host)
    const p = upgrade.then(async () => {
      if (!at) return this.end()
      if (at.mute) { this.readyState = 1; this.onopen?.(); return }
      const name = u.pathname.replace('/d/', '')
      this.r = at.rooms.get(name)
      if (!this.r) { this.r = { room: new Room(mkState() as never, {} as never), queue: Promise.resolve() }; at.rooms.set(name, this.r) }
      const res = await this.r.room.fetch(req(url.replace(/^ws/, 'http'), { upgrade: 'websocket' }) as never) as unknown as { status: number }
      if (res.status !== 101) return this.end()
      this.server = lastServer()
      this.readyState = 1
      this.onopen?.()
      const arrive = (t: string) => { if (this.readyState === 1) this.onmessage?.({ data: t }) }
      let line = Promise.resolve() // a slow link: one message after another, each as long as it is
      const deliver = (t: string) => {
        const rate = at.bytesPerMs
        if (!rate) { queueMicrotask(() => arrive(t)); return }
        line = line.then(() => new Promise((r) => setTimeout(() => { arrive(t); r() }, t.length / rate)))
      }
      const early = [...this.server.sent]
      this.server.send = deliver
      early.forEach(deliver)
    })
    upgrade = p.catch(() => {})
  }
  private end() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
    this.dispatchEvent(new Event('close'))
  }
  send(t: string) {
    const { r, server } = this
    if (!r || !server) return
    longest = Math.max(longest, t.length)
    if (t === 'ping') { this.onmessage?.({ data: 'pong' }); return }
    r.queue = r.queue.then(() => r.room.webSocketMessage(server as never, t)).catch((e) => console.log('relay threw', e))
  }
  close() {
    const { r, server } = this
    if (r && server) r.queue = r.queue.then(() => { server.closed = true; return r.room.webSocketClose(server as never) }).catch(() => {})
    this.end()
  }
}
const g = globalThis as unknown as Record<string, unknown>
g.WebSocket = RigSocket
// two copies here are two computers, unless a check opens `windows`
let windows: Set<{ onmessage: ((e: { data: unknown }) => void) | null }> | null = null
const posted: string[] = []
g.BroadcastChannel = class {
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor() { windows?.add(this) }
  postMessage(data: { t: string }) {
    posted.push(data.t)
    if (windows?.has(this)) for (const w of windows) if (w !== this) queueMicrotask(() => w.onmessage?.({ data: clone(data) }))
  }
  close() { windows?.delete(this) }
}
g.window = { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {} }
g.document = { hidden: false, addEventListener() {} }
const stored = new Map<string, string>()
g.localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) }
const page = (protocol: string, origin: string) => { g.location = { protocol, origin, href: `${origin}/` }; g.self = { origin } }
page('file:', 'null')
g.fetch = async (input: string | URL, init: { method?: string; body?: Uint8Array } = {}) => {
  const u = new URL(String(input))
  const at = relays.get(u.host)
  const key = u.pathname
  const method = init.method ?? 'GET'
  pictures.push(`${method} ${u.host}`)
  if (!at) throw new TypeError('no such host')
  const answer = (status: number, body?: Uint8Array) => ({ ok: status < 300, status, headers: new Map(), text: async () => '', json: async () => ({}), arrayBuffer: async () => body!.slice().buffer })
  if (method === 'PUT') { at.blobs.set(key, new Uint8Array(init.body!)); return answer(200) }
  const body = at.blobs.get(key)
  return body ? answer(200, body) : answer(404)
}

register('./lib/ts-resolve-hooks.mjs', import.meta.url)
const { serverOf, withServer, parseServer, isPrivateServer, isThisComputer } = await import('../kernel/src/sync/server.ts')
const { configureApp } = await import('../kernel/src/app.ts')
const { SYNC_HOST } = await import('../kernel/src/channel.ts')

let failures = 0, checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) failures++
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${msg}`)
}
const H = (s: string) => console.log(`\n=== ${s} ===`)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => boolean, ms = 6000) => { for (let i = 0; i < ms / 25 && !f(); i++) await wait(25); return f() }
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

H('what a person types becomes an address, or a reason why not')
{
  const good: Array<[string, string]> = [
    ['localhost:8787', 'ws://localhost:8787'],
    ['  192.168.1.20:8787 ', 'ws://192.168.1.20:8787'],
    ['http://192.168.1.20:8787/', 'ws://192.168.1.20:8787'],
    ['ws://10.0.0.5:8787/d/wabc?tok=1#x', 'ws://10.0.0.5:8787'],
    ['WS://Studio.local:8787', 'ws://studio.local:8787'],
    ['172.31.0.9:8787', 'ws://172.31.0.9:8787'],
    ['[fe80::1]:8787', 'ws://[fe80::1]:8787'],
    ['[::1]:8787', 'ws://[::1]:8787'],
    ['sync.example.com', 'wss://sync.example.com'],
    ['https://sync.example.com/', 'wss://sync.example.com'],
    ['wss://sync.example.com:9443', 'wss://sync.example.com:9443'],
    ['8.8.8.8:8787', 'wss://8.8.8.8:8787'],
    // a computer's own name, and the range VPNs such as Tailscale use
    ['mylaptop:8787', 'ws://mylaptop:8787'],
    ['ws://office-pc:8787', 'ws://office-pc:8787'],
    ['100.101.102.103:8787', 'ws://100.101.102.103:8787'],
  ]
  const wrong = good.filter(([i, want]) => { const r = parseServer(i); return !r.ok || r.server !== want })
  ok(wrong.length === 0, `${good.length} ways to write an address${wrong.length ? ` — wrong: ${JSON.stringify(wrong.map(([i]) => [i, parseServer(i)]))}` : ''}`)
  const bad: Array<[string, string]> = [
    ['', 'invalid'], ['two words', 'invalid'], ['ftp://192.168.1.2', 'invalid'], ['javascript://x', 'invalid'], ['ws://', 'invalid'],
    ['ws://me:secret@192.168.1.2', 'login'], ['me@192.168.1.2:8787', 'login'],
    ['ws://sync.example.com', 'needs-wss'], ['http://example.com', 'needs-wss'], ['ws://8.8.8.8', 'needs-wss'],
    ['ws://10.0.0.1.example.com', 'needs-wss'], ['ws://127.0.0.1.example.com', 'needs-wss'], ['ws://192.168.1.5.nip.io', 'needs-wss'],
    ['8787', 'invalid'], ['ws://8787', 'invalid'], ['192.168.1:8787', 'invalid'], ['0x7f.1', 'invalid'], ['ws:/192.168.1.1', 'invalid'],
    ['ws:192.168.1.1', 'invalid'], ['http:/192.168.1.1:8787', 'invalid'], ['ws:///192.168.1.1', 'invalid'], ['ws://ws://192.168.1.1', 'invalid'], ['ws:8787', 'invalid'],
    ['ws://100.63.0.1', 'needs-wss'], ['ws://100.128.0.1', 'needs-wss'],
    ['ws://172.32.0.1', 'needs-wss'], ['ws://localhost.example.com', 'needs-wss'], ['ws://fd00.example.com', 'needs-wss'],
  ]
  const passed = bad.filter(([i, why]) => { const r = parseServer(i); return r.ok || r.why !== why })
  ok(passed.length === 0, `${bad.length} refused, each with its reason${passed.length ? ` — wrong: ${JSON.stringify(passed.map(([i]) => [i, parseServer(i)]))}` : ''}`)
  ok(isThisComputer('ws://localhost:1') && isThisComputer('ws://127.0.0.1:1') && !isThisComputer('ws://192.168.0.1:1') && !isThisComputer('ws://127.0.0.1.example.com'), 'this computer is told from the network')
  ok(isPrivateServer('ws://studio.local') && !isPrivateServer('wss://sync.bento.page'), 'and the network from the internet')
  const flag = (s: string) => { const r = parseServer(s); return r.ok && !!r.upgraded }
  ok(flag('sync.example.com') && !flag('wss://sync.example.com') && !flag('192.168.1.2:1'), 'an address that was given the encrypted form says so')
  ok(serverOf('wss://a.b/d/wX') === 'wss://a.b' && serverOf('/d/wX') === '' && serverOf('/relative/d/wX') === '' && serverOf(undefined) === '', 'a room names its server, or none')
  ok(withServer('wss://a.b/d/wX', 'ws://c:1') === 'ws://c:1/d/wX' && withServer('/d/wX', 'ws://c:1') === 'ws://c:1/d/wX' && withServer('wss://a.b/d/wX', '') === '/d/wX', 'only the server part of a room changes')
}

type Collab = { room: string; key: string; on?: boolean; ownerPriv?: string; owner?: string; sync?: unknown }
type AnyDoc = { docId: string; title: string; collab?: Collab; assets?: Record<string, string>; blobs?: Record<string, { key: string }> }
type App = {
  name: string
  online: typeof import('../kernel/src/sync/online.ts')
  open(doc?: AnyDoc): { store: { doc: AnyDoc }; session: InstanceType<typeof import('../kernel/src/sync/session.ts').SyncSession>; title(t: string): void; note(t: string): void; noteOf(): string }
}

const { Store } = await import('../slides/src/store.ts')
const { SyncSession } = await import('../slides/src/sync/session.ts')
const { newDoc } = await import('../slides/src/model.ts')
const slides: App = {
  name: 'slides (the kernel transport)',
  online: await import('../kernel/src/sync/online.ts'),
  open(doc = newDoc() as never) {
    const store = new Store(doc as never)
    const session = new SyncSession(store)
    return { store: store as never, session: session as never, title: (t) => store.commit(() => { store.doc.title = t }),
      note: (t) => store.commit(() => { store.doc.slides[0].notes = t }), noteOf: () => store.doc.slides[0].notes ?? '' }
  },
}
const { Store: DashStore } = await import('../dash/src/store.ts')
const { SyncSession: DashSession } = await import('../dash/src/sync/session.ts')
const { starterDoc } = await import('../dash/src/starter.ts')
const dash: App = {
  name: 'dash',
  online: await import('../dash/src/sync/online.ts') as never,
  open(doc = starterDoc() as never) {
    const store = new DashStore(doc as never)
    const session = new DashSession(store)
    const sheet = () => store.doc.sheets[0] as { id: string; name: string }
    return { store: store as never, session: session as never,
      title: (t) => store.commit([{ op: 'setTitle', title: t } as never]),
      note: (t) => store.commit([{ op: 'setSheetProps', sheet: sheet().id, props: { name: t } } as never]), noteOf: () => sheet().name }
  },
}

/** Another person's copy, on its own transport: online.ts keeps one per page. */
function peer(app: App, doc: AnyDoc) {
  const p = app.open(doc)
  const c = p.store.doc.collab!
  let tr!: InstanceType<typeof app.online.OnlineTransport>
  p.session.addTransport((docId, onFrame) => (tr = new app.online.OnlineTransport(c.room, c.key, docId, onFrame, app.online.sessionHooks(p.session), { kind: 'direct', pub: c.owner!, priv: c.ownerPriv! })) as never)
  return { ...p, tr: () => tr, close: () => { p.session.stop?.(); tr.close() } }
}

/** dash: two copies that are edited, saved and closed, and only then get a server.
 *  Through dash's own save queue, with the stamp main.ts gives it. */
async function savedThenMet() {
  const { savingFor, saveRevision } = await import('../dash/src/saving.ts')
  const { online } = dash
  type Cells = Record<string, { v: unknown }>
  type Sheet = { id: string; kind: string; cells?: Cells; columns: Array<{ id: string }>; data: Record<string, { v?: unknown[] }>; rids: Array<[number, number]> }
  type Copy = ReturnType<App['open']>
  const commit = (x: Copy, p: unknown) => (x.store as never as { commit(p: unknown): void }).commit(p)
  const sheet = (x: Copy, id: string) => (x.store.doc as never as { sheets: Sheet[] }).sheets.find((s) => s.id === id)!
  const type = (x: Copy, cells: Record<string, unknown>) => commit(x, { op: 'setCanvasCells', sheet: 'pad', cells: Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, { v }])) })
  const cell = (x: Copy, a1: string) => sheet(x, 'pad').cells?.[a1]?.v
  const amount = (x: Copy) => sheet(x, 'list').data.amount.v!
  const save = async (x: Copy) => {
    savingFor(x.store as never).stamp = (d) => x.session.stampInto(d as never)
    let file!: AnyDoc
    await saveRevision(x.store as never, async (snap) => { file = clone(snap) as never }, () => 'open-file', { adopt() {}, clean() {} })
    return file
  }
  const close = (x: Copy) => { x.session.stop?.() }
  const born = async () => {
    const x = dash.open({ ...(starterDoc() as never as AnyDoc), docId: `saved-${Math.random()}` })
    await until(() => !!x.store.doc.collab)
    commit(x, { op: 'setSheet', id: 'pad', sheet: { id: 'pad', name: 'pad', kind: 'canvas', cells: { C1: { v: 'old' } } } })
    commit(x, { op: 'setSheet', id: 'list', sheet: { id: 'list', name: 'list', kind: 'table', columns: [{ id: 'amount', name: 'Amount', type: 'number' }], rids: [[1, 2]], data: { amount: { enc: 'raw', v: [1, 2] } } } })
    return x
  }

  H('edited, saved and closed; then both copies are given the same server')
  for (const aFirst of [true, false]) {
    relay('192.168.1.60:8787')
    const o = await born()
    const sent = await save(o); close(o)
    let a = dash.open(clone(sent)), b = dash.open(clone(sent))
    type(a, { C1: 'from A', D1: 'new from A' })
    commit(a, { op: 'setCells', sheet: 'list', col: 'amount', rids: [1], v: [111] })
    type(b, { B1: 'new from B' })
    commit(b, { op: 'setCells', sheet: 'list', col: 'amount', rids: [2], v: [222] })
    const [fa, fb] = [await save(a), await save(b)]
    close(a); close(b)
    a = dash.open(fa)
    const room = withServer(fa.collab!.room, 'ws://192.168.1.60:8787')
    const join = () => { fb.collab!.room = room; fb.collab!.on = true; return peer(dash, fb) }
    let other = aFirst ? undefined : join()
    if (other) await until(() => other!.tr().status === 'open')
    ok(await online.setServer(a.session, a.store as never, 'ws://192.168.1.60:8787') === 'ok', `${aFirst ? 'the first' : 'the other'} person enters the address first`)
    other ??= join()
    const all = (x: Copy) => cell(x, 'C1') === 'from A' && cell(x, 'D1') === 'new from A' && cell(x, 'B1') === 'new from B' && amount(x).join() === '111,222'
    await until(() => all(a) && all(other!), 3000)
    ok(all(a) && all(other), `both have every cell, in a spreadsheet and in a table (A ${JSON.stringify([sheet(a, 'pad').cells, amount(a)])} / B ${JSON.stringify([sheet(other, 'pad').cells, amount(other)])})`)
    ok(!a.session.state.untracked && !other.session.state.untracked, 'and neither is told to send new copies')
    type(other, { E1: 'live' })
    ok(await until(() => cell(a, 'E1') === 'live', 2000), 'and they go on live')
    other.close(); online.dropServer(a.session, a.store as never); close(a)
  }

  H('sharing stopped before the file ever had a history: edits still go out later')
  {
    const o = await born()
    const old = clone(o.store.doc); delete old.collab!.sync // saved by an earlier version
    old.collab!.room = withServer(old.collab!.room, 'ws://192.168.1.60:8787'); old.collab!.on = true
    close(o)
    const b = peer(dash, clone(old))
    old.collab!.on = false
    let a = dash.open(clone(old))
    type(a, { C1: 'after stopping' })
    const file = await save(a); close(a)
    a = dash.open(file)
    a.session.enableSharing()
    await online.startSharing(a.session, a.store as never)
    ok(await until(() => cell(b, 'C1') === 'after stopping', 3000) && cell(a, 'C1') === 'after stopping', `the others get them (${cell(b, 'C1')})`)
    ok(a.session.state.untracked, 'the file remembers that older copies may differ, also after it was saved again')
    await online.rotateKeys(a.session, a.store as never)
    ok(!a.session.state.untracked, 'until Reset access cuts those copies off')
    b.close(); close(a)
  }

  H('what a person deleted is not in the file')
  {
    const x = await born()
    commit(x, { op: 'setCells', sheet: 'list', col: 'amount', rids: [2], v: [83917465] })
    ok(JSON.stringify(await save(x)).includes('83917465'), 'control: the value is, while its row is there')
    commit(x, { op: 'deleteRows', sheet: 'list', rids: [2] })
    const file = await save(x); close(x)
    ok(!JSON.stringify(file).includes('83917465'), 'not after the row was deleted')
    const again = dash.open(clone(file))
    ok(!JSON.stringify(await save(again)).includes('83917465') && amount(again).join() === '1', 'nor after it was opened and saved again')
    close(again)
  }

  H('changes nobody can merge are known')
  {
    const x = await born()
    ok(!x.session.state.untracked, 'a new workbook has none')
    const replace = (d: AnyDoc) => (x.store as never as { replaceDoc(d: AnyDoc): void }).replaceDoc(d)
    replace(x.store.doc)
    ok(!x.session.state.untracked, 'nor after a repaint')
    replace(clone(x.store.doc))
    ok(x.session.state.untracked, 'other content put in its place (a restored version, edited JSON) counts')
    close(x)
  }

  H('two windows on one computer, no server')
  {
    const o = await born()
    const sent = await save(o); close(o)
    let a = dash.open(clone(sent))
    type(a, { C1: 'from A' })
    const file = await save(a); close(a)
    windows = new Set(); posted.length = 0
    a = dash.open(file)
    await wait(50)
    ok(!posted.includes('snap'), 'a reopened workbook does not copy itself for nobody')
    const b = dash.open(clone(sent))
    ok(await until(() => cell(b, 'C1') === 'from A', 1000), 'a second window with an older copy gets what was saved')
    close(a); close(b); windows = null
  }

  H('a workbook too large to send in one piece')
  {
    relay('192.168.1.61:8787')
    const x = await born()
    const sent = await save(x)
    for (const n of [1, 2]) commit(x, { op: 'setSheet', id: `big${n}`, sheet: { id: `big${n}`, name: 'big', kind: 'canvas', cells: { A1: { v: 'y'.repeat(1_000_000) } } } })
    const file = await save(x); close(x)
    const again = dash.open(file)
    const told: string[] = []
    again.session.onNotice((n) => told.push(n.code))
    longest = 0
    await online.setServer(again.session, again.store as never, 'ws://192.168.1.61:8787')
    sent.collab!.room = again.store.doc.collab!.room; sent.collab!.on = true
    const b = peer(dash, sent)
    const has = (id: string) => JSON.stringify((b.store.doc as never as { sheets: Array<{ id: string }> }).sheets.find((s) => s.id === id) ?? '').length > 1_000_000
    ok(await until(() => has('big1') && has('big2'), 5000) && !told.length, `it reaches an older copy in pieces (told ${told})`)
    ok(longest < 1_900_000 && online.onlineTransport()?.status === 'open', `and no frame the relay would refuse is sent (longest ${longest})`)
    b.close()
    online.dropServer(again.session, again.store as never); close(again)
  }
}

for (const app of [slides, dash]) {
  const { online } = app
  console.log(`\n######## ${app.name}`)

  H('a new document has no server and calls nobody')
  configureApp({ appId: 'rig', appName: 'rig', manifestUrl: '', publicKeyJwk: {}, syncHost: SYNC_HOST } as never)
  // planted by another local file: every file:// page shares one storage
  stored.set('bento-sync-url', 'ws://planted.example:1')
  dialled.length = 0
  const a = app.open()
  await until(() => !!a.store.doc.collab)
  const c = () => a.store.doc.collab!
  ok(/^\/d\/w[\w-]{43}$/.test(c().room) && c().on === false && !!c().key, `it has its keys and room id, no address, and is off (${c().room.slice(0, 8)}…, on=${c().on})`)
  a.session.enableSharing()
  ok(online.joinFromDoc(a.session, a.store as never) === null, 'the start-up path after a save opens nothing')
  c().on = true // as a file edited by hand, or saved by some other build, may say
  ok(!online.sharingOn(a.store as never) && online.joinFromDoc(a.session, a.store as never) === null, 'nor with the live flag set')
  c().on = false
  ok(await online.startSharing(a.session, a.store as never) === null && c().on === false, 'nor does Go live, and it changes nothing')
  await wait(50)
  ok(dialled.length === 0, `no socket was ever tried (${dialled.length})`)
  page('http:', 'http://localhost:5173')
  ok(online.syncHost() === 'ws://planted.example:1', 'the dev override still works on a page with storage of its own')
  page('file:', 'null')
  ok(online.syncHost() === '', 'and is ignored on file://')
  a.session.stampInto(a.store.doc)
  ok(!!c().sync, 'a copy saved now can merge later: its edit history goes with it')

  H('sharing stopped before the first save: the copies still merge')
  {
    const rly = relay('192.168.1.70:8787')
    const born = app.open(clone({ ...a.store.doc, docId: `stopped-${Math.random()}`, collab: undefined }))
    await until(() => !!born.store.doc.collab)
    ok(!born.session.state.untracked, 'no copy of a new document can differ')
    born.store.doc.collab!.room = withServer(born.store.doc.collab!.room, 'ws://192.168.1.70:8787')
    const write = (x: ReturnType<App['open']>) => { x.session.stampInto(x.store.doc); return clone(x.store.doc) }
    const sent = write(born); born.session.stop?.()
    ok(!!sent.collab!.sync, 'its file holds its edit history')
    let mine = app.open(clone(sent)); mine.title('Changed while stopped'); await wait(200)
    const file = write(mine); mine.session.stop?.()
    const theirs = clone(sent); theirs.collab!.on = true
    const other = peer(app, theirs); other.note('Theirs')
    mine = app.open(file)
    ok(!mine.session.state.untracked, 'a file with a history can merge')
    mine.session.enableSharing()
    await online.startSharing(mine.session, mine.store as never)
    ok(await until(() => other.store.doc.title === 'Changed while stopped' && mine.noteOf() === 'Theirs', 3000), `both have both (${other.store.doc.title} / ${mine.noteOf()})`)
    other.close(); online.stopSharing(mine.session, mine.store as never); mine.session.stop?.()
    delete file.collab!.sync
    const old = app.open(clone(file))
    ok(old.session.state.untracked, 'a file saved without one says that its copies may differ')
    ok(app.open(write(old)).session.state.untracked, 'also after the next save')
    await online.rotateKeys(old.session, old.store as never)
    ok(!old.session.state.untracked, 'until Reset access cuts them off')
    const reader = app.open({ ...clone(file), collab: { ...file.collab!, role: 'reader' } as never })
    reader.session.stampInto(reader.store.doc)
    ok(!reader.session.state.untracked, 'a view-only copy has nothing to merge')
    if (app === slides) ok(!reader.store.doc.collab!.sync, 'and gets no history')
    void rly
  }

  H('choosing a server: copies made before it meet there, and a late one too')
  const one = relay('localhost:8787')
  const early = clone(a.store.doc)
  const late = clone(a.store.doc)
  a.title('Edited by A before any server')
  const picture = `data:image/png;base64,${Buffer.from(new Uint8Array(120 * 1024).map((_, i) => (i * 31 + (i >> 8)) & 255)).toString('base64')}`
  if (app === slides) (a.store as never as { commit(f: () => void): void }).commit(() => { (a.store.doc.assets ??= {}).pic = picture })
  await wait(150)
  ok(await online.setServer(a.session, a.store as never, 'ws://localhost:8787') === 'ok', 'the server answered')
  ok(c().room.startsWith('ws://localhost:8787/d/w') && c().on === true, 'the document holds the address and is live')
  Object.assign(early.collab!, { room: c().room, on: true })
  const b = peer(app, early)
  b.note('Edited by B')
  ok(await until(() => b.store.doc.title === 'Edited by A before any server' && a.noteOf() === 'Edited by B'), `both copies hold both edits (${b.store.doc.title} / ${a.noteOf()})`)
  if (app === slides) {
    ok(await until(() => one.blobs.size === 1 && !!a.store.doc.blobs?.pic), 'the picture went to the server')
    ok(await until(() => b.store.doc.assets?.pic === picture), 'and on to the other copy')
  }

  H('moving to another server takes everything along')
  const two = relay('192.168.1.20:8787')
  pictures.length = 0
  ok(await online.setServer(a.session, a.store as never, 'ws://192.168.1.20:8787') === 'ok', 'the second server answered')
  if (app === slides) ok(await until(() => two.blobs.size === 1), `the picture was sent again to a server that never had it (${pictures.join(', ')})`)
  b.note('B, still on the old server')
  await wait(300)
  ok(a.noteOf() === 'Edited by B', 'a copy left on the old server is not heard from')
  b.close()
  Object.assign(late.collab!, { room: c().room, on: true })
  const third = peer(app, late)
  ok(await until(() => third.store.doc.title === 'Edited by A before any server' && third.noteOf() === 'Edited by B'), 'a late third copy gets the whole document from the new server')
  if (app === slides) ok(await until(() => third.store.doc.assets?.pic === picture), 'with its picture')
  const moved = clone(b.store.doc); moved.collab!.room = c().room
  b.session.stampInto(moved as never)
  const b2 = peer(app, moved)
  ok(await until(() => a.noteOf() === 'B, still on the old server' && third.noteOf() === a.noteOf()), 'and the copy left behind merges when it follows')
  b2.close()

  H('a server that does not answer: the old address comes back')
  const before = c().room
  for (const [what, host] of [['nothing there', 'ws://192.168.1.99:8787'], ['something that is not a sync server', 'ws://192.168.1.50:80']] as const) {
    if (what !== 'nothing there') relay('192.168.1.50:80', { mute: true })
    ok(await online.setServer(a.session, a.store as never, host, 400) === 'no-answer', `${what}: it says so`)
    ok(c().room === before && c().on === true, 'the document holds the old address and is still live')
  }
  a.title('After the failed moves')
  ok(await until(() => third.store.doc.title === 'After the failed moves'), 'and edits still reach the others there')
  online.stopSharing(a.session, a.store as never)
  await online.setServer(a.session, a.store as never, 'ws://192.168.1.99:8787', 200)
  ok(c().room === before && c().on === false && !online.onlineTransport(), 'a document that was not live is put back not live')
  const [x, y] = [online.setServer(a.session, a.store as never, 'ws://192.168.1.99:8787', 300), online.setServer(a.session, a.store as never, 'ws://localhost:8787', 300)]
  ok(await x === 'cancelled' && await y === 'ok' && c().room.startsWith('ws://localhost:8787/'), 'the right address, entered while a wrong one is still being tried, is used')
  ok(await online.setServer(a.session, a.store as never, 'ws://192.168.1.20:8787') === 'ok' && c().room === before, 'and back again')

  H('what a person does while a server is being tried is what counts')
  {
    const DEAD = 'ws://192.168.1.99:8787'
    const attempt = () => online.setServer(a.session, a.store as never, DEAD, 400)
    const live = () => online.startSharing(a.session, a.store as never)
    let t = attempt()
    await wait(60)
    ok(c().room === before && c().on === true && !!online.onlineTransport(), 'until it answers, the document keeps its address and its connection')
    a.title('Written while a server was tried')
    ok(await until(() => third.store.doc.title === 'Written while a server was tried', 300), 'and edits go on reaching the others')
    ok(JSON.stringify(c()).includes('192.168.1.20') && !JSON.stringify(c()).includes('192.168.1.99'), 'so a file saved now holds the address that works')
    online.stopSharing(a.session, a.store as never)
    ok(await t === 'cancelled' && c().room === before && c().on === false && !online.onlineTransport(), 'Stop sharing: it stays stopped')
    await live()

    t = attempt(); await wait(30)
    online.disconnectOnline(a.session)
    ok(await t === 'cancelled' && c().on === true && !online.onlineTransport(), 'going offline: nothing connects again')
    await live()

    t = attempt(); await wait(30)
    online.dropServer(a.session, a.store as never)
    ok(await t === 'cancelled' && serverOf(c().room) === '' && c().on === false && !online.onlineTransport(), 'Use no server: there is none')
    await online.setServer(a.session, a.store as never, 'ws://192.168.1.20:8787')

    t = attempt(); await wait(30)
    const [gone, refs] = [clone(c()), clone(a.store.doc.blobs ?? {})]
    await online.rotateKeys(a.session, a.store as never)
    ok(await t === 'cancelled' && serverOf(c().room) === serverOf(before) && c().room !== before, 'Reset access: new keys on the server that works')
    Object.assign(c(), gone) // the rest of this rig goes on in the old room
    if (app === slides) Object.assign(a.store.doc.blobs!, refs)
    await live()
  }

  H('a server that answers at once and has a lot to send')
  {
    third.note('x'.repeat(60_000).replace(/x/g, () => Math.random().toString(36)[2] ?? 'x'))
    await until(() => a.noteOf().length > 50_000)
    await wait(200)
    two.bytesPerMs = 80 // about a second and a half for the room
    online.stopSharing(a.session, a.store as never)
    const copy = clone(early) // a copy that has none of it
    copy.collab = { ...clone(c()), room: withServer(c().room, '') , on: false }
    delete copy.collab.sync
    const d = app.open(copy)
    const from = Date.now()
    ok(await online.setServer(d.session, d.store as never, 'ws://192.168.1.20:8787', 400) === 'ok', `it counts as an answer (after ${Date.now() - from} ms), though the document takes longer`)
    ok(d.noteOf().length < 50_000 && await until(() => d.noteOf().length > 50_000), 'and the rest arrives')
    online.stopSharing(d.session, d.store as never)
    d.session.stop?.()
    two.bytesPerMs = undefined
    third.note('Edited by B')
    await online.startSharing(a.session, a.store as never)
    await until(() => a.noteOf() === 'Edited by B')
  }

  H('edits made with sharing stopped survive the next Go live')
  {
    a.session.stampInto(a.store.doc)
    online.stopSharing(a.session, a.store as never)
    a.title('Changed while not sharing')
    a.session.stampInto(a.store.doc) // what every save does
    const file = clone(a.store.doc)
    const back = app.open(file)
    back.session.enableSharing()
    await online.startSharing(back.session, back.store as never)
    ok(await until(() => third.store.doc.title === 'Changed while not sharing'), `the others get it (${third.store.doc.title})`)
    ok(back.store.doc.title === 'Changed while not sharing', `and this copy keeps it (${back.store.doc.title})`)
    online.stopSharing(back.session, back.store as never)
    back.session.stop?.()
    await online.startSharing(a.session, a.store as never)
    await wait(200)
  }

  if (app === dash) {
    H('a sheet added, changed or removed reaches a copy that joins later')
    type Sh = { id: string; name: string; kind: string; pivot?: unknown; data?: Record<string, unknown> }
    const sheets = (d: AnyDoc) => (d as never as { sheets: Sh[] }).sheets
    const commit = (p: unknown) => (a.store as never as { commit(p: unknown): void }).commit(p)
    const undo = () => (a.store as never as { undo(): void }).undo()
    const names = (d: AnyDoc) => sheets(d).map((s) => s.id).join()
    const blank = (id: string, extra = {}) => ({ id, name: id, kind: 'canvas', cells: {}, ...extra })
    const join = () => peer(app, clone({ ...early, collab: { ...clone(c()), sync: undefined } }) as AnyDoc)
    const first = names(a.store.doc)
    commit([{ op: 'setSheet', id: 'n1', sheet: blank('n1'), at: 1 }, { op: 'setSheet', id: 'n2', sheet: blank('n2'), at: 2 }])
    commit({ op: 'setCanvasCells', sheet: 'n1', cells: { A1: { v: 42 } } })
    await until(() => names(third.store.doc) === names(a.store.doc))
    let l = join()
    ok(await until(() => names(l.store.doc) === names(a.store.doc), 3000) && names(a.store.doc) !== first, `two new sheets, in their places (${names(l.store.doc)})`)
    ok(names(third.store.doc) === names(a.store.doc), 'someone connected at the time has them too')
    ok(await until(() => JSON.stringify(sheets(l.store.doc).find((s) => s.id === 'n1')).includes('42')), 'with what was typed into one')
    l.close()
    commit({ op: 'setSheet', id: 'n2', sheet: { ...sheets(a.store.doc).find((s) => s.id === 'n2')!, pivot: { rows: ['r'] } } })
    ok(await until(() => JSON.stringify(sheets(third.store.doc).find((s) => s.id === 'n2')?.pivot) === '{"rows":["r"]}', 3000), 'a changed setting of a sheet crosses')
    commit({ op: 'setSheet', id: 'n1', sheet: undefined })
    l = join()
    ok(await until(() => names(l.store.doc) === names(a.store.doc) && names(third.store.doc) === names(a.store.doc), 3000), `a removed sheet is gone everywhere (${names(third.store.doc)})`)
    undo()
    ok(await until(() => names(l.store.doc) === names(a.store.doc) && names(third.store.doc) === names(a.store.doc), 3000) && JSON.stringify(sheets(l.store.doc)).includes('42'), 'and undo brings it back, in its place, with its content')
    l.close()
    const refused: unknown[] = []
    a.session.onNotice((n) => refused.push(n))
    commit({ op: 'setSheet', id: 'big', sheet: blank('big', { cells: { A1: { v: 'y'.repeat(1_500_000) } } }) })
    a.title('After a sheet too big to send')
    ok(await until(() => third.store.doc.title === 'After a sheet too big to send', 3000), 'after a sheet too big for the relay, edits still cross')
    undo(); undo()
    await wait(200)
    a.title('Changed while not sharing')
    await until(() => third.store.doc.title === 'Changed while not sharing')
    {
      // what undo puts back, in one step, may be large (last here: so much makes the relay ask for a pause)
      const before = names(a.store.doc)
      const filled = (id: string, kb: number) => blank(id, { cells: Object.fromEntries(Array.from({ length: kb }, (_, i) => [`A${i + 1}`, { v: 'x'.repeat(985) }])) })
      commit(['b1', 'b2'].map((id) => ({ op: 'setSheet', id, sheet: filled(id, 700) })))
      await until(() => names(third.store.doc) === names(a.store.doc), 15000)
      const all = names(a.store.doc)
      commit([{ op: 'setSheet', id: 'fresh', at: 0, sheet: blank('fresh') }, ...all.split(',').map((id) => ({ op: 'setSheet', id }))])
      ok(await until(() => names(third.store.doc) === 'fresh', 15000), `one new sheet in place of all others (${names(third.store.doc)})`)
      undo()
      ok(await until(() => names(third.store.doc) === all, 15000) && names(a.store.doc) === all, `undo brings all of them back, for everyone (${names(third.store.doc)})`)
      undo()
      await until(() => names(third.store.doc) === before)
    }
  }

  H('Reset access keeps the server; taking it away keeps the keys')
  const oldId = c().room.split('/d/')[1]
  const blobsBefore = two.blobs.size
  await online.rotateKeys(a.session, a.store as never)
  ok(c().room.startsWith('ws://192.168.1.20:8787/d/w') && !c().room.endsWith(oldId), 'new keys and a new room, same server')
  if (app === slides) {
    await online.startSharing(a.session, a.store as never)
    ok(await until(() => two.blobs.size === blobsBefore + 1), 'and the picture is there under its new address')
    const guest = peer(app, clone({ ...a.store.doc, assets: {} }) as AnyDoc)
    ok(await until(() => guest.store.doc.assets?.pic === picture), 'where a copy made after the reset finds it')
    guest.close()

    // the reset comes while another one is being uploaded
    const real = g.fetch as (u: string, i?: { method?: string }) => Promise<unknown>
    g.fetch = async (u: string, i?: { method?: string }) => { if (i?.method === 'PUT') await wait(500); return real(u, i) }
    const late = picture.slice(0, -8) + 'AAAAAAA='
    ;(a.store as never as { commit(f: () => void): void }).commit(() => { a.store.doc.assets!.late = late })
    await wait(250)
    await online.rotateKeys(a.session, a.store as never)
    await online.startSharing(a.session, a.store as never)
    await until(() => !!a.store.doc.blobs?.late, 4000)
    await wait(700)
    g.fetch = real
    const next = peer(app, clone({ ...a.store.doc, assets: {} }) as AnyDoc)
    ok(await until(() => next.store.doc.assets?.late === late), 'a picture that was being uploaded at the reset gets there as well')
    next.close()
  }
  const { key, room } = clone(c())
  online.dropServer(a.session, a.store as never)
  ok(serverOf(c().room) === '' && c().on === false && c().key === key && room.endsWith(c().room) && !online.onlineTransport(), 'use no server: disconnected, off, same room and key')
  if (app === dash) {
    H('Save as new workbook: the session goes over to the new document')
    const replace = (d: AnyDoc) => (a.store as never as { replaceDoc(d: AnyDoc): void }).replaceDoc(d)
    const { collab: _, ...bare } = clone(a.store.doc)
    replace({ ...bare, docId: 'another-document' })
    ok(await until(() => !!a.store.doc.collab?.key && a.store.doc.collab.key !== key), 'it gets keys of its own')
    ok(await online.setServer(a.session, a.store as never, 'ws://192.168.1.20:8787') === 'ok' && await until(() => two.rooms.has(c().room.split('/d/')[1]) && online.onlineTransport()?.status === 'open'), 'and can go live')
    online.dropServer(a.session, a.store as never)
    await savedThenMet()
  }
  third.close()
  a.session.stop?.()
  relays.clear()
  stored.clear()
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
