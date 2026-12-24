// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The bento sync relay on this computer.
//
// THE RELAY ITSELF IS NOT HERE. It is ../../sync-worker/src/worker.js, the same
// file that runs on Cloudflare, imported as it is. This file gives it what
// Cloudflare would: one `Room` per document with one message at a time, its
// storage (store.mjs), its sockets (ws.mjs), its alarm and its picture bucket.
// So there is one implementation of the protocol, and a fix there is a fix here.
//
// What is added is what a private machine needs and Cloudflare does for its
// customers: who may connect, how much, and how fast.
//
// Nothing here prints a room name, a token or a request address: with the
// token, a document's address is enough to read its (encrypted) traffic.

import { createServer } from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import stream, { Readable } from 'node:stream'
import worker, { Room } from '../../sync-worker/src/worker.js'
import { PER_ITEM, Store } from './store.mjs'
import { acceptKey, Budget, handshakeProblem, WsConn } from './ws.mjs'
import { statusPage } from './page.mjs'

// not from 'node:stream/promises': see the note on node:buffer in ws.mjs
const { pipeline } = stream.promises ?? {}
const MB = 1024 * 1024

/** Every limit, in one place. Tests lower them; people have no need to. */
export const LIMITS = {
  /** One message. Cloudflare's own ceiling: the relay refuses anything over 1.9 MB
   *  itself, by name, and has to be handed the message to do that. */
  message: 32 * MB,
  /** Waiting to be sent to one computer. A full room is 96 MB and is replayed to
   *  whoever joins, so less than that would lock people out of it. */
  backlog: 128 * MB,
  /** All of it together, in and out. */
  memory: 512 * MB,
  /** One address's part of that, so one computer cannot use it all up. Two
   *  windows can open a full room at the same moment. */
  memoryPerAddress: 256 * MB,
  /** Messages one address has begun and not finished. */
  unfinishedPerAddress: 64 * MB,
  /** A message has to be complete this long after it began. */
  messageMs: 120_000,
  /** A computer that takes nothing for this long is cut off. */
  stallMs: 60_000,
  /** Silence after which a connection is gone; it is pinged at half of this. */
  silenceMs: 70_000,
  connections: 500,
  connectionsPerAddress: 200,
  /** Connections of any kind from one address: those above, and what is not (yet)
   *  one of them. Whoever opens more is refused, not everyone else. */
  socketsPerAddress: 250,
  /** A connection has to have asked for something this long after it opened. */
  firstRequestMs: 10_000,
  /** New documents opened, and looks at the page, from one address in 10 s. */
  requestsPerAddress: 600,
  /** Picture requests from one address in 10 s, counted apart: a document with
   *  hundreds of pictures asks for each of them, for everyone who opens it. Only
   *  requestsPerAddress of them may be without the document's token. */
  picturesPerAddress: 6000,
  /** Messages from one connection in 10 s; whoever sends more is disconnected. */
  messages: 2000,
  /** What the relay takes from one connection (RATE_BURST and RATE_WINDOW_MS in
   *  worker.js). It ignores the rest and says nothing, so the rest waits here. */
  relayMessages: 200,
  relayWindowMs: 10_000,
  /** What one address may have done for it in a second. The server does one thing at
   *  a time, and each message is copied to everyone in its room: 190 connections to
   *  one room could keep it busy for good with very few bytes, and so could a few bytes
   *  that make it read a large snapshot back. Whoever is past this waits (`charge`);
   *  nothing is refused or lost. 1 is about 10 µs of work. */
  workPerAddress: 20_000,
  /** Messages from one connection waiting for the relay. */
  queue: 256,
  queueBytes: 8 * MB,
  /** The same, of connections of one address that are already closed. */
  partingBytes: 8 * MB,
  /** Documents this server did not know, from one address in an hour. Each is
   *  kept for 30 days, so without this one computer could use up `rooms` in minutes. */
  newRoomsPerAddress: 300,
  /** New documents are refused past either of these. */
  rooms: 20_000,
  /** Edits and pictures stop being stored here as well (store.mjs, `put`). */
  disk: 20 * 1024 * MB,
  /** Edits and pictures one address may add in 24 hours, so that one computer cannot
   *  use up `disk` in minutes. This computer itself has no such limit. */
  storedPerAddress: 2 * 1024 * MB,
  /** A room whose 30 days ran out while the server was off gets this long for
   *  someone to come back to it. */
  overdueMs: 60 * 60_000,
}

// --- what the relay expects to find in its world ---------------------------------

/** Node's Response refuses status 101, which is how the relay accepts a socket. */
const NodeResponse = globalThis.Response
class RelayResponse extends NodeResponse {
  constructor(body, init = {}) {
    if (init.status !== 101) { super(body, init); return }
    super(null, { status: 200 })
    Object.defineProperty(this, 'status', { value: 101 })
    this.webSocket = init.webSocket
  }
}

/** The relay's end of a socket. What it says waits in the room until its writes are on disk. */
class ServerSocket {
  constructor() { this.room = null; this.conn = null; this.early = []; this.done = false; this.note = null }
  send(text) {
    if (this.done || !this.room) throw new Error('socket is closed')
    this.room.outbox.push([this, text])
  }
  close(code, reason) {
    if (this.done) return
    this.done = true
    this.room?.outbox.push([this, null, code, reason])
  }
  serializeAttachment(v) { this.note = JSON.stringify(v) }
  deserializeAttachment() { return this.note === null ? null : JSON.parse(this.note) }

  /** from the outbox: on the wire, or kept until the handshake is answered */
  deliver(item) {
    if (!this.conn) { this.early?.push(item); return }
    if (item[1] === null) this.conn.close(item[2], item[3])
    else this.conn.send(item[1])
  }
  attach(conn) {
    this.conn = conn
    const early = this.early
    this.early = null
    for (const item of early) this.deliver(item)
  }
}

Object.assign(globalThis, {
  Response: RelayResponse,
  WebSocketPair: class { constructor() { const server = new ServerSocket(); this[0] = { server }; this[1] = server } },
  WebSocketRequestResponsePair: class { constructor(request, response) { this.request = request; this.response = response } },
})

// --- one room --------------------------------------------------------------------

class LiveRoom {
  constructor(relay, name) {
    this.relay = relay
    this.name = name
    this.storage = relay.store.room(name)
    this.sockets = new Set()
    this.outbox = []
    this.queue = Promise.resolve() // one message at a time
    this.tail = Promise.resolve() // and what it says, in the same order
    this.busy = 0
    this.auto = null
    const state = {
      storage: this.storage,
      acceptWebSocket: (ws) => { ws.room = this; this.sockets.add(ws) },
      getWebSockets: () => [...this.sockets].filter((s) => !s.done),
      setWebSocketAutoResponse: (pair) => { this.auto = pair },
    }
    this.object = new Room(state, relay.env)
  }

  /** Run one event on the relay's Room, then store, then speak, then answer.
   *  `share`: how much its sender may still add (LocalRelay.shareOf). `handled`: called
   *  when the event is through, before it is on the disk, with how much was read for it. */
  run(fn, refused, share, handled) {
    this.busy++
    const work = this.queue.then(async () => {
      this.storage.begin(share)
      let result
      let error = null
      try { result = await fn(this.object) } catch (e) { error = e }
      handled?.(this.storage.read)
      // the relay swallows what a message throws; this one has to be known here
      if (this.storage.full) error ??= Object.assign(new Error('this server is full'), { code: 'FULL' })
      if (this.storage.refused) refused?.(this.storage.refused)
      const out = this.outbox
      this.outbox = []
      // A connection the relay refused must not leave a room behind: one that
      // never got as far as its 30-day alarm would stay on the disk for ever.
      const keep = !error && !(this.storage.alarmSet === undefined && this.storage.isNew())
      const alarm = this.storage.alarmSet
      const kept = this.storage.end(keep)
      // `!kept`: the disk write before this one failed while this one was running,
      // so what it read may never have been stored. It fails with it.
      const stored = keep && !kept ? Promise.reject(new Error('the write before this one failed'))
        : keep ? this.relay.store.commit(this.storage) : Promise.resolve()
      stored.catch(() => {})
      return { result, error, out, stored, alarm: keep ? alarm : undefined }
    })
    this.queue = work.catch(() => {})
    const answer = this.tail.then(async () => {
      const { result, error, out, stored, alarm } = await work
      if (error) throw error // nothing of it was stored, so nothing of it is said
      try { await stored } catch (e) { this.relay.roomFailed(this, e); throw e }
      if (alarm !== undefined) this.relay.setAlarm(this.name, alarm)
      for (const item of out) item[0].deliver(item)
      return result
    })
    this.tail = answer.catch(() => {}).then(() => { this.busy--; this.relay.maybeForget(this) })
    return answer
  }
}

// --- the server ------------------------------------------------------------------

const loopback = (ip) => ip === '::1' || /^(?:::ffff:)?127\./.test(ip)
/** A web address's host name that is this computer. NOT `loopback`: a name can
 *  begin with "127." and belong to anyone (127.0.0.1.example.com). */
const loopbackName = (h) => h === 'localhost' || h === '[::1]' || (isIP(h) === 4 && h.startsWith('127.'))
const plainIp = (ip) => String(ip ?? '').replace(/^::ffff:/, '')

/** The path the relay will see: `..` and its disguises are resolved before we look. */
const pathOf = (req) => { if (!req.url.startsWith('/')) return ''; try { return new URL('http://relay' + req.url).pathname } catch { return '' } }

/** This computer's addresses on the local network, the likeliest one first. */
export function lanAddresses() {
  const out = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue
      // docker, virtual machines and VPNs have addresses nobody else can reach
      const virtual = /docker|^br-|veth|vmnet|vbox|virtual|vethernet|wsl|utun|tun|tap|tailscale/i.test(name)
      out.push({ address: a.address, virtual })
    }
  }
  return out.sort((a, b) => a.virtual - b.virtual).map((a) => a.address)
}

export class LocalRelay {
  /**
   * @param {{ dir: string, port?: number, lan?: boolean, origins?: string[], limits?: object,
   *           version?: string, log?: (line: string) => void }} o
   */
  constructor(o) {
    this.limits = { ...LIMITS, ...o.limits }
    this.lan = !!o.lan
    this.port = o.port ?? 8787
    this.origins = new Set((o.origins ?? []).map((x) => new URL(x).origin))
    this.version = o.version ?? 'dev'
    this.log = o.log ?? (() => {})
    this.store = new Store(o.dir)
    this.store.limit = this.limits.disk
    this.store.blobs.shareOf = (req) => this.shareOf(plainIp(req.socket?.remoteAddress))
    this.rooms = new Map()
    this.alarms = new Map(this.store.alarms())
    this.conns = new Map() // WsConn → address
    this.perAddress = new Map() // address → what its connections hold
    this.recent = new Map()
    this.sockets = new Map() // address → how many, of any kind
    this.owed = new Map() // address → when its work so far is paid off
    this.budget = new Budget(this.limits.memory)
    this.trouble = null // the last disk problem, for the status page
    this.stopping = false
    this.env = {
      BLOBS: this.store.blobs,
      ROOM: {
        idFromName: (name) => name,
        get: (name) => ({ fetch: (req) => this.roomFor(name).run((r) => r.fetch(req)) }),
      },
    }
  }

  async start() {
    // Alarms that came due while the server was off wait a little, except that
    // a show whose presenter was cut off by the stop ends on the relay's own
    // terms: tell it the presenter's socket is gone.
    const now = Date.now()
    for (const [name, at] of this.alarms) if (at < now) this.alarms.set(name, now + this.limits.overdueMs)
    for (const name of this.store.roomsHolding('show:presenter')) {
      const sid = await this.roomFor(name).storage.get('show:presenter')
      await this.roomFor(name).run((r) => r.webSocketClose({ close() {}, deserializeAttachment: () => ({ sid }) })).catch(() => {})
    }
    this.servers = []
    const first = await this.listen(this.lan ? '0.0.0.0' : '127.0.0.1', this.port)
    this.port = first.address().port
    // `localhost` is ::1 on some systems. Not having IPv6 is not a problem.
    if (!this.lan) await this.listen('::1', this.port).catch(() => {})
    this.arm()
    this.sweepTimer = setInterval(() => this.sweep(), Math.min(10_000, this.limits.silenceMs / 4, this.limits.stallMs / 2))
    this.sweepTimer.unref()
    return this
  }

  listen(host, port) {
    const s = createServer({ requestTimeout: 300_000, headersTimeout: 10_000, connectionsCheckingInterval: 5000, keepAliveTimeout: 10_000, maxHeaderSize: 16_384 })
    // well over one address's share, so that one alone never gets here
    s.maxConnections = this.limits.connections + 2 * this.limits.socketsPerAddress
    s.on('connection', (socket) => this.arrived(socket))
    s.on('request', (req, res) => { clearTimeout(req.socket.silence); this.request(req, res).catch(() => { res.destroy() }) })
    s.on('upgrade', (req, socket, head) => {
      clearTimeout(socket.silence)
      socket.on('error', () => {})
      this.upgrade(req, socket, head).catch(() => socket.destroy())
    })
    s.on('clientError', (_e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n') })
    return new Promise((resolve, reject) => {
      s.once('error', reject)
      s.listen({ host, port, exclusive: true }, () => { s.removeListener('error', reject); s.on('error', () => {}); this.servers.push(s); resolve(s) })
    })
  }

  /** Before anything is asked: only so many from one address, and not for long.
   *  Node's own limits here are checked now and then, and count from the first byte. */
  arrived(socket) {
    const ip = plainIp(socket.remoteAddress)
    const n = (this.sockets.get(ip) ?? 0) + 1
    if (n > this.limits.socketsPerAddress) return void socket.destroy()
    this.sockets.set(ip, n)
    socket.silence = setTimeout(() => socket.destroy(), this.limits.firstRequestMs)
    socket.silence.unref()
    socket.on('close', () => {
      clearTimeout(socket.silence)
      const left = this.sockets.get(ip) - 1
      if (left) this.sockets.set(ip, left)
      else this.sockets.delete(ip)
    })
  }

  /** Say goodbye, finish what is being stored, close the files. */
  async stop() {
    if (this.stopping) return
    this.stopping = true
    clearInterval(this.sweepTimer)
    clearTimeout(this.alarmTimer)
    for (const s of this.servers ?? []) s.close()
    for (const c of this.conns.keys()) c.close(1001, 'server stopping')
    const until = Date.now() + 2000
    while ((this.conns.size || [...this.rooms.values()].some((r) => r.busy)) && Date.now() < until) await new Promise((r) => setTimeout(r, 10))
    for (const c of this.conns.keys()) c.terminate()
    for (const s of this.servers ?? []) s.closeAllConnections()
    await new Promise((r) => setTimeout(r, 20)) // their close events
    await Promise.all([...this.rooms.values()].map((r) => r.tail))
    this.store.close()
  }

  // --- rooms -------------------------------------------------------------------

  roomFor(name) {
    let r = this.rooms.get(name)
    if (!r) { r = new LiveRoom(this, name); this.rooms.set(name, r) }
    return r
  }

  /** Cloudflare calls this hibernation: a room nobody is using leaves memory. */
  maybeForget(r) {
    if (!r.busy && !r.sockets.size && this.rooms.get(r.name) === r) this.rooms.delete(r.name)
  }

  /** The disk refused (full, unplugged). Nothing was acknowledged: hang up, and
   *  every open document sends its edits again when it reconnects. */
  roomFailed(room, e) {
    if (!this.trouble || Date.now() - this.trouble.at > 60_000) this.log(`Could not save to the data folder (${e.message}). Is the disk full? Open documents keep their changes and send them again.`)
    this.trouble = { at: Date.now(), message: String(e.message) }
    for (const s of room.sockets) { if (s.conn) s.conn.close(1011, 'storage'); s.done = true }
  }

  setAlarm(name, at) {
    if (at === null) this.alarms.delete(name)
    else this.alarms.set(name, at)
    this.arm()
  }

  arm() {
    if (this.stopping) return
    clearTimeout(this.alarmTimer)
    let next = Infinity
    for (const at of this.alarms.values()) if (at < next) next = at
    if (next === Infinity) return
    this.alarmTimer = setTimeout(() => this.ring(), Math.min(Math.max(next - Date.now(), 0), 3600_000))
    this.alarmTimer.unref()
  }

  ring() {
    const now = Date.now()
    for (const [name, at] of [...this.alarms]) {
      if (at > now) continue
      this.alarms.delete(name)
      this.roomFor(name).run(async (r) => { await r.state.storage.deleteAlarm(); await r.alarm() })
        .catch(() => { this.alarms.set(name, Date.now() + 60_000); this.arm() })
    }
    this.arm()
  }

  // --- who may connect -----------------------------------------------------------

  /** The name the browser used for us. A page on another site can point its own
   *  name at this computer (DNS rebinding); it cannot fake this. */
  goodHost(req) {
    const h = String(req.headers.host ?? '').toLowerCase()
    const m = /^(\[[0-9a-f:.]+\]|[^:]+)(?::\d+)?$/.exec(h)
    if (!m) return false
    const name = m[1].replace(/^\[|\]$/g, '')
    if (name === 'localhost' || isIP(name)) return true
    if (!this.lan) return false
    const me = hostname().toLowerCase()
    const short = me.split('.')[0]
    return name === me || name === short || name === `${short}.local`
  }

  /**
   * Browser pages say where they came from. A document opened from disk says
   * `null` or `file://`; programs say nothing. A page on another website has no
   * business here unless it was named with --allow-site.
   */
  goodOrigin(req) {
    const o = req.headers.origin
    if (o === undefined || o === 'null' || o === 'file://') return true
    if (this.origins.has(o)) return true
    try {
      const u = new URL(o)
      return u.protocol === 'http:' && loopbackName(u.hostname)
    } catch { return false }
  }

  /** One more `what` from `ip`: how many in these 10 s (or `ms`)? `more` 0 only asks. */
  count(what, ip, more = 1, ms = 10_000) {
    const now = Date.now()
    const key = `${what} ${ip}`
    let r = this.recent.get(key)
    if (!r || now > r.until) { r = { until: now + ms, n: 0 }; if (more) this.recent.set(key, r) }
    return r.n += more
  }

  /** `ip` had `work` done for it: how many ms it has to wait before the next. Up to a
   *  second's worth is free, and unused time is not saved up. */
  charge(ip, work) {
    const now = Date.now()
    const paid = Math.max(now, this.owed.get(ip) ?? 0) + (work * 1000) / this.limits.workPerAddress
    this.owed.set(ip, paid)
    return Math.max(0, paid - now - 1000)
  }

  /** `ms`, or until `over()`. */
  async pause(ms, over) {
    for (let left, until = Date.now() + ms; (left = until - Date.now()) > 0 && !over();) await new Promise((r) => setTimeout(r, Math.min(left, 1000)))
  }

  /** How many ms until the relay takes the next message of `ws`. */
  pace(ws) {
    const { count = 0, windowStart = 0 } = ws.deserializeAttachment() ?? {}
    return count < this.limits.relayMessages ? 0 : Math.max(0, windowStart + this.limits.relayWindowMs + 1 - Date.now())
  }

  /** What `ip` may still add to the disk. Null: this computer, as much as fits. */
  shareOf(ip) {
    if (loopback(ip)) return null
    const day = 24 * 3600_000
    return { fits: (n) => this.count('stored', ip, 0, day) + n <= this.limits.storedPerAddress, took: (n) => { this.count('stored', ip, n, day) } }
  }

  tooFast(req) {
    const ip = plainIp(req.socket.remoteAddress)
    if (!pathOf(req).startsWith('/b/')) return this.count('request', ip) > this.limits.requestsPerAddress
    return this.count('picture', ip) > this.limits.picturesPerAddress || this.count('stranger', ip, 0) >= this.limits.requestsPerAddress
  }

  gate(req) {
    if (!this.goodHost(req)) return { status: 421, text: 'this server does not answer to that name' }
    if (!this.goodOrigin(req)) return { status: 403, text: 'pages from that website may not use this server' }
    if (this.tooFast(req)) return { status: 429, text: 'too many requests' }
    return null
  }

  // --- requests -----------------------------------------------------------------

  /** What the relay reads of a request. Its host is ours: the relay only looks at the path. */
  relayRequest(req) {
    const headers = { get: (k) => { const v = req.headers[k.toLowerCase()]; return v === undefined ? null : String(v) } }
    const path = req.url.startsWith('/') ? req.url : '/'
    return { url: 'http://relay' + path, method: req.method, headers, body: req }
  }

  async request(req, res) {
    res.on('error', () => {})
    const say = (status, text, headers = {}) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...headers })
      res.end(req.method === 'HEAD' ? undefined : text + '\n')
    }
    const no = this.gate(req)
    if (no) return say(no.status, no.text)
    const path = pathOf(req)
    if (path === '/') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return say(405, 'method not allowed')
      const { html, headers } = statusPage(this.status(loopback(plainIp(req.socket.remoteAddress))))
      res.writeHead(200, headers)
      return void res.end(req.method === 'HEAD' ? undefined : html)
    }
    // the relay's two routes, exactly; its greeting for anything else is not needed here
    if (!/^\/(?:d\/[A-Za-z0-9._-]{1,80}|b\/[A-Za-z0-9._-]{1,80}\/[A-Za-z0-9_-]{16,64})$/.test(path)) return say(404, 'not found')
    if (this.stopping) return say(503, 'stopping')
    const out = await worker.fetch(this.relayRequest(req), this.env)
    if (out.status === 400 || out.status === 403) this.count('stranger', plainIp(req.socket.remoteAddress))
    // its 500 carries a stack trace, which names folders on this computer
    if (out.status === 500) return say(500, 'the room could not be opened')
    res.writeHead(out.status, { ...Object.fromEntries(out.headers), 'x-content-type-options': 'nosniff' })
    if (!out.body || req.method === 'HEAD') { await out.body?.cancel(); return void res.end() }
    await pipeline(Readable.fromWeb(out.body), res)
  }

  async upgrade(req, socket, head) {
    const refuse = (status, text, extra = {}) => {
      const lines = Object.entries({ 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text), connection: 'close', ...extra }).map(([k, v]) => `${k}: ${v}\r\n`)
      socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Refused'}\r\n${lines.join('')}\r\n${text}`)
      setTimeout(() => socket.destroy(), 2000).unref()
    }
    const no = this.gate(req) ?? handshakeProblem(req)
    if (no) return refuse(no.status, no.text, no.headers)
    const ip = plainIp(req.socket.remoteAddress)
    const name = /^\/d\/([A-Za-z0-9._-]{1,80})$/.exec(pathOf(req))?.[1]
    if (!name) return refuse(404, 'not found')
    const mine = this.perAddress.get(ip) ?? { count: 0, share: new Budget(this.limits.memoryPerAddress, this.limits.unfinishedPerAddress, this.budget) }
    if (this.stopping || this.conns.size >= this.limits.connections || mine.count >= this.limits.connectionsPerAddress) return refuse(503, 'too many connections')
    const isNew = !this.store.has(name)
    if (isNew && (this.store.rooms >= this.limits.rooms || !this.store.fits(1))) return refuse(507, 'this server is full')
    if (isNew && this.count('new', ip, 1, 3600_000) > this.limits.newRoomsPerAddress) return refuse(429, 'too many new documents')
    this.perAddress.set(ip, mine)
    mine.count++
    const release = () => { if (--mine.count === 0) this.perAddress.delete(ip) }
    // One at a time, and each paid for: a full room is 96 MB to read and send.
    const before = mine.opening
    let opened
    mine.opening = new Promise((r) => { opened = r })
    await before
    const debt = this.charge(ip, 0)
    if (debt) await new Promise((r) => setTimeout(r, debt))
    if (socket.destroyed || this.stopping) { opened(); release(); return socket.destroy() }
    const room = this.roomFor(name)
    let out
    try { out = await worker.fetch(this.relayRequest(req), this.env) } catch { out = { status: 500 } }
    this.charge(ip, 20 + (out.webSocket?.server.early ?? []).reduce((n, [, text]) => n + (text?.length ?? 0) + PER_ITEM, 0) / 2048)
    opened()
    if (out.status !== 101) {
      release()
      return refuse(out.status === 500 ? 503 : out.status, out.status === 500 ? 'the room could not be opened' : await out.text())
    }
    const ws = out.webSocket.server
    let line = Promise.resolve() // its messages, one after the other
    // What arrived before the goodbye is handled before it, and until then it counts
    // as a connection.
    const leave = () => line.then(() => {
      ws.done = true
      return room.run((r) => r.webSocketClose(ws))
    }).catch(() => {}).then(() => { release(); room.sockets.delete(ws); this.maybeForget(room) })
    if (socket.destroyed || !socket.writable) return leave()
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${acceptKey(req.headers['sec-websocket-key'])}\r\n\r\n`)
    if (head.length) socket.unshift(head)

    const share = this.shareOf(ip)
    let waiting = 0
    let waitingBytes = 0
    let since = Date.now()
    let count = 0
    let turn = false // waiting for it
    const over = () => ws.done || conn.evicted || this.stopping
    const owe = (debt) => {
      if (!debt || turn) return
      turn = true
      conn.pause()
      setTimeout(() => { turn = false; more() }, debt).unref()
    }
    // Past its work, an address is not read from while it has messages waiting here.
    const more = () => { if (!turn && (!waiting || !this.charge(ip, 0)) && waiting < this.limits.queue / 2 && waitingBytes < this.limits.queueBytes / 2) conn.resume() }
    const tooMany = () => {
      const now = Date.now()
      if (now - since > 10_000) { since = now; count = 0 }
      return ++count > this.limits.messages
    }
    const conn = new WsConn(socket, {
      maxMessage: this.limits.message, maxBacklog: this.limits.backlog, stallMs: this.limits.stallMs, budget: mine.share,
      on: {
        message: (data) => {
          // not close(): that reads on for 5 s, and what it read then was not counted
          if (tooMany()) { ws.done = true; return conn.evict() }
          const ping = room.auto && data === room.auto.request
          // keepalive, answered without waking the room, as on Cloudflare
          if (ping) { owe(this.charge(ip, 2)); return conn.send(room.auto.response) }
          const size = data.length
          waiting++
          waitingBytes += size
          conn.queue(size)
          if (this.charge(ip, 0) || waiting >= this.limits.queue || waitingBytes >= this.limits.queueBytes) conn.pause()
          // One message of an address at a time: what it makes the relay read is known,
          // and charged, only afterwards. And one of each connection: they take turns.
          line = line.then(async () => {
            await this.pause(this.pace(ws), over)
            const before = mine.line
            let next
            mine.line = new Promise((r) => { next = r })
            await before
            // What is owed NOW, once. Until nothing is owed was for ever: the others at
            // this address go on being charged for what they send meanwhile.
            await this.pause(this.charge(ip, 0), over)
            if (over()) { next(); return done() }
            // a message is handled by the room, and copied to everyone in it
            this.charge(ip, 10 + room.sockets.size * (1 + size / 16_384))
            await new Promise((handled) => room.run((r) => r.webSocketMessage(ws, data), (bytes) => { conn.wants = bytes }, share, (read) => { this.charge(ip, read / 2048); next(); handled() }).catch((e) => {
              // what the relay says itself when an edit cannot be stored
              if (e.code === 'FULL') conn.send(JSON.stringify({ ctl: 'refused', code: 'storage-failed', bytes: size, k: /"k"\s*:\s*"([A-Za-z0-9_-]{1,32})"/.exec(data.slice(0, 160))?.[1] }))
            }).then(done))
          })
          const done = () => {
            waiting--
            waitingBytes -= size
            conn.queue(-size)
            more()
          }
        },
        // pings and pieces of a message never reach the room, and are work all the same
        frame: (control) => {
          if (control && tooMany()) return conn.terminate() // a goodbye would be more to read
          owe(this.charge(ip, 2))
        },
        close: () => {
          this.conns.delete(conn)
          // evicted, or too much for something nobody waits for: then it is not handled
          if (conn.evicted || (mine.parting ?? 0) + waitingBytes > this.limits.partingBytes) ws.done = true
          else {
            const held = waitingBytes
            mine.parting = (mine.parting ?? 0) + held
            line.then(() => { mine.parting -= held })
          }
          void leave()
        },
      },
    })
    this.conns.set(conn, ip)
    ws.attach(conn)
    if (this.stopping) conn.close(1001, 'server stopping')
  }

  /** Every few seconds: ping the quiet, drop the gone and the stuck, call back who was refused. */
  sweep() {
    const now = Date.now()
    for (const c of this.conns.keys()) {
      const quiet = now - c.heard
      if (c.stalled(now) || c.dawdling(now, this.limits.messageMs) || (quiet > this.limits.silenceMs && !c.paused)) c.terminate()
      else if (quiet > this.limits.silenceMs / 2) c.ping()
    }
    for (const [ip, r] of this.recent) if (now > r.until) this.recent.delete(ip)
    for (const [ip, at] of this.owed) if (now > at) this.owed.delete(ip)
    // An edit or a snapshot was refused for want of space, and now there is space for it. A
    // document sends what is missing here when it connects, and only then.
    for (const [c, ip] of this.conns) if (c.wants && this.store.fits(c.wants, this.shareOf(ip))) { c.wants = 0; c.close(1013, 'there is space again') }
  }

  // --- what people are told -------------------------------------------------------

  /** The addresses a document can use, `ws://…`, best first. */
  addresses() {
    const here = `ws://localhost:${this.port}`
    if (!this.lan) return { here, lan: [], name: null }
    const lan = lanAddresses().map((a) => `ws://${a}:${this.port}`)
    // macOS and Windows announce their name on the local network by themselves
    const short = hostname().split('.')[0].toLowerCase()
    const named = (process.platform === 'darwin' || process.platform === 'win32') && /^[a-z0-9-]+$/.test(short)
    return { here, lan, name: named ? `ws://${short}.local:${this.port}` : null }
  }

  /** For the status page. The data folder is shown to this computer only. */
  status(local) {
    return {
      version: this.version, lan: this.lan, addresses: this.addresses(), local,
      connections: this.conns.size, rooms: this.store.rooms, bytes: this.store.size(),
      dir: local ? this.store.dir : null, full: !this.store.fits(1) ? 'disk' : this.store.rooms >= this.limits.rooms ? 'documents' : null, trouble: this.trouble && Date.now() - this.trouble.at < 600_000 ? this.trouble.message : null,
    }
  }
}
