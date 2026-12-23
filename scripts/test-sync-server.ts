#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Documents use the sync server a person chooses, and none until then.
//
//   node scripts/test-sync-server.ts
//
// The real store, session and online transport of bento/slides (the kernel's)
// and of bento/dash (its own port), against the real relay Room from
// server/sync-worker in the fake Durable Object world of lib/relay-harness.ts.
// Only the network between them is made up: a WebSocket and a fetch that find a
// relay by address, refuse an address with none, and count every attempt.

import { register } from 'node:module'
import { mkState, Room, req, lastServer } from './lib/relay-harness.ts'

type Relay = { rooms: Map<string, { room: InstanceType<typeof Room>; queue: Promise<unknown> }>; blobs: Map<string, Uint8Array>; mute?: boolean }
const relays = new Map<string, Relay>()
const relay = (host: string, opts: Partial<Relay> = {}): Relay => {
  const r: Relay = { rooms: new Map(), blobs: new Map(), ...opts }
  relays.set(host, r)
  return r
}
const dialled: string[] = []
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
      const deliver = (t: string) => queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data: t }) })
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
g.BroadcastChannel = class { onmessage = null; postMessage() {} close() {} } // two copies here are two computers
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
  ]
  const wrong = good.filter(([i, want]) => { const r = parseServer(i); return !r.ok || r.server !== want })
  ok(wrong.length === 0, `${good.length} ways to write an address${wrong.length ? ` — wrong: ${JSON.stringify(wrong.map(([i]) => [i, parseServer(i)]))}` : ''}`)
  const bad: Array<[string, string]> = [
    ['', 'invalid'], ['two words', 'invalid'], ['ftp://192.168.1.2', 'invalid'], ['javascript://x', 'invalid'], ['ws://', 'invalid'],
    ['ws://me:secret@192.168.1.2', 'login'], ['me@192.168.1.2:8787', 'login'],
    ['ws://sync.example.com', 'needs-wss'], ['http://example.com', 'needs-wss'], ['ws://8.8.8.8', 'needs-wss'],
    ['ws://10.0.0.1.example.com', 'needs-wss'], ['ws://127.0.0.1.example.com', 'needs-wss'], ['ws://192.168.1.5.nip.io', 'needs-wss'],
    ['ws://172.32.0.1', 'needs-wss'], ['ws://localhost.example.com', 'needs-wss'], ['ws://fd00.example.com', 'needs-wss'],
  ]
  const passed = bad.filter(([i, why]) => { const r = parseServer(i); return r.ok || r.why !== why })
  ok(passed.length === 0, `${bad.length} refused, each with its reason${passed.length ? ` — wrong: ${JSON.stringify(passed.map(([i]) => [i, parseServer(i)]))}` : ''}`)
  ok(isThisComputer('ws://localhost:1') && isThisComputer('ws://127.0.0.1:1') && !isThisComputer('ws://192.168.0.1:1') && !isThisComputer('ws://127.0.0.1.example.com'), 'this computer is told from the network')
  ok(isPrivateServer('ws://studio.local') && !isPrivateServer('wss://sync.bento.page'), 'and the network from the internet')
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
  name: 'dash (its own port)',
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
  p.session.addTransport((docId, onFrame) => (tr = new app.online.OnlineTransport(c.room, c.key, docId, onFrame, {
    onSnap: (d, s) => p.session.applySnapshot(d, s), getSnapshot: () => p.session.snapshot(), onOpen: () => p.session.hello(),
    onReady: (seen) => p.session.onRelayReady(seen), onRefused: (code, ops) => p.session.refused(code as never, ops),
  }, { kind: 'direct', pub: c.owner!, priv: c.ownerPriv! })) as never)
  return { ...p, tr: () => tr, close: () => { p.session.stop?.(); tr.close() } }
}

for (const app of [slides]) {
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
  ok(await y === 'busy' && await x === 'no-answer' && c().room === before, 'a second change during the first is refused')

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
  }
  const { key, room } = clone(c())
  online.dropServer(a.session, a.store as never)
  ok(serverOf(c().room) === '' && c().on === false && c().key === key && room.endsWith(c().room) && !online.onlineTransport(), 'use no server: disconnected, off, same room and key')
  third.close()
  a.session.stop?.()
  relays.clear()
  stored.clear()
}

console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
