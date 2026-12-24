// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The server half of a WebSocket (RFC 6455), as small as the relay needs.
//
// Node has a WebSocket client built in but no server. The relay speaks text
// frames only, offers no extensions and no subprotocols, so what is left is the
// framing below. Everything a peer can send is bounded: a message is refused by
// its DECLARED length before a byte of it is kept, control frames are at most
// 125 bytes, and a peer that stops reading is cut off instead of queued for.

import { createHash } from 'node:crypto'
// not { isUtf8 }: an old Node has none, and would stop at this line before
// main.mjs can say that it is too old
import * as buffer from 'node:buffer'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
export const acceptKey = (key) => createHash('sha1').update(key + GUID).digest('base64')

/** Null when `req` is a WebSocket handshake we can answer, else { status, text }. */
export function handshakeProblem(req) {
  const h = req.headers
  if (req.method !== 'GET') return { status: 405, text: 'method not allowed' }
  if (String(h.upgrade ?? '').toLowerCase() !== 'websocket') return { status: 400, text: 'not a websocket' }
  if (!/(?:^|,)\s*upgrade\s*(?:,|$)/i.test(String(h.connection ?? ''))) return { status: 400, text: 'not an upgrade' }
  if (h['sec-websocket-version'] !== '13') return { status: 426, text: 'websocket version 13 only', headers: { 'sec-websocket-version': '13' } }
  if (!/^[A-Za-z0-9+/]{22}==$/.test(String(h['sec-websocket-key'] ?? ''))) return { status: 400, text: 'bad websocket key' }
  return null
}

const OP = { CONT: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 }
const EMPTY = Buffer.alloc(0)
/** Pieces of a message smaller than this are copied together as they arrive. */
const PIECE = 4096

function header(op, len) {
  let h
  if (len < 126) { h = Buffer.alloc(2); h[1] = len } else if (len < 65536) {
    h = Buffer.alloc(4); h[1] = 126; h.writeUInt16BE(len, 2)
  } else { h = Buffer.alloc(10); h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2) }
  h[0] = 0x80 | op
  return h
}

/** Codes an endpoint may put on the wire (RFC 6455 §7.4). */
const validCode = (c) => (c >= 1000 && c <= 1014 && c !== 1004 && c !== 1005 && c !== 1006) || (c >= 3000 && c <= 4999)

// One frame often goes to every socket in a room: encode it once.
let lastText = null
let lastBytes = EMPTY
function encode(text) {
  if (text !== lastText) { lastBytes = Buffer.from(text, 'utf8'); lastText = text.length > 65536 ? null : text }
  return lastBytes
}

/**
 * Bytes held in memory by a group of connections, in and out: all of them, or
 * those of one address (`parent` is then the budget for all).
 *
 * When there is too much, the connection that holds the MOST is dropped, not the
 * one that happened to speak: otherwise whoever fills the memory stays, and
 * everyone else is disconnected in turn.
 */
export class Budget {
  constructor(max, maxUnfinished = Infinity, parent = null) {
    this.max = max
    this.maxUnfinished = maxUnfinished
    this.parent = parent
    this.used = 0
    this.unfinished = 0 // the part of it that is messages not complete yet
    this.leaving = 0 // the part held for connections already dropped: it is going by itself
    this.conns = new Set()
  }

  add(n, unfinished = 0) {
    this.used += n
    this.unfinished += unfinished
    this.parent?.add(n, unfinished)
  }
  depart(n) { this.leaving += n; this.parent?.depart(n) }
  join(c) { this.conns.add(c); this.parent?.join(c) }
  leave(c) { this.conns.delete(c); this.parent?.leave(c) }

  /** Drop connections until it fits. */
  settle() {
    while (this.unfinished > this.maxUnfinished && this.#drop((c) => c.unfinished)) { /* the next */ }
    while (this.used - this.leaving > this.max && this.#drop((c) => c.unfinished + c.backlog + c.queued)) { /* the next */ }
    this.parent?.settle()
  }
  #drop(holds) {
    let worst = null
    for (const c of this.conns) if (holds(c) > (worst ? holds(worst) : 0)) worst = c
    worst?.evict()
    return worst !== null
  }
}

/**
 * One accepted connection. `on` = { message(text|Uint8Array), close() }; close
 * is called exactly once, when the TCP socket is gone.
 */
export class WsConn {
  constructor(socket, { maxMessage, maxBacklog, stallMs, budget, on }) {
    this.socket = socket
    this.maxMessage = maxMessage
    this.maxBacklog = maxBacklog
    this.stallMs = stallMs
    this.budget = budget
    this.on = on
    this.chunks = []
    this.last = null // the buffer small pieces are gathered in, and how much is used
    this.buffered = 0
    this.msg = null // the fragmented message being assembled: { op, buf, len }
    this.held = 0 // bytes of `msg` counted against the budget
    this.queued = 0 // bytes handed over and not yet dealt with (host.mjs)
    this.begun = null // when the message that is not complete yet began
    this.backlog = 0 // bytes written and not yet taken by the network
    this.moved = Date.now() // when the peer last took bytes
    this.heard = Date.now() // when the peer last sent any
    this.closing = false // our close frame is out
    this.broken = false // no more input is read
    this.gone = false
    this.evicted = false // hung up on for what it sent or held
    this.paused = false
    budget.join(this)
    socket.setNoDelay(true)
    socket.setTimeout(0)
    socket.on('data', (b) => this.#data(b))
    socket.on('error', () => { /* 'close' follows */ })
    socket.on('end', () => { if (this.closing) socket.end(); else this.terminate() })
    socket.on('close', () => {
      if (this.gone) return
      this.gone = true
      clearTimeout(this.closeTimer)
      this.#release()
      this.on.close()
    })
  }

  /** Bytes of messages that are not complete. */
  get unfinished() { return this.buffered + this.held }

  /** `n` bytes more, or fewer, of its messages wait for their room. */
  queue(n) {
    this.queued += n
    this.budget.add(n)
    if (this.released) this.budget.depart(n)
    else if (n > 0) this.budget.settle()
  }

  /** Give back everything it holds. It neither reads nor writes after this. */
  #release() {
    if (this.released) return
    this.budget.depart(this.queued)
    this.budget.leave(this)
    this.budget.add(-this.unfinished - this.backlog, -this.unfinished)
    this.held = this.backlog = this.buffered = 0
    this.chunks = []
    this.msg = null
    this.broken = this.closing = this.released = true
  }

  /** Too much is held and this one holds the most: 'busy', and hang up. */
  evict() {
    this.evicted = true
    // behind a backlog a goodbye would never arrive
    if (!this.closing && !this.backlog) {
      const why = Buffer.from('..busy')
      why.writeUInt16BE(1013, 0)
      this.socket.write(Buffer.concat([header(OP.CLOSE, why.length), why]))
      this.socket.end()
      this.closeTimer = setTimeout(() => this.terminate(), 1000)
      this.closeTimer.unref()
    } else this.terminate()
    this.#release()
  }

  // --- out -------------------------------------------------------------------

  send(text) {
    if (this.closing || this.gone) return
    this.#write(OP.TEXT, encode(text))
  }

  ping() { if (!this.closing && !this.gone) this.#write(OP.PING, EMPTY) }

  /** Start the closing handshake; the peer has 5 s to finish it. */
  close(code = 1000, reason = '') {
    if (this.closing || this.gone) return
    let why = Buffer.from(String(reason), 'utf8')
    if (why.length > 123) why = why.subarray(0, 0)
    const body = Buffer.alloc(2 + why.length)
    body.writeUInt16BE(validCode(code) ? code : 1000, 0)
    why.copy(body, 2)
    this.#write(OP.CLOSE, body)
    this.closing = true
    this.msg = null
    this.budget.add(-this.held, -this.held)
    this.held = 0
    this.resume() // the peer's own close frame has to be read
    this.closeTimer = setTimeout(() => this.terminate(), 5000)
    this.closeTimer.unref()
  }

  terminate() { this.socket.destroy() }

  /** Called now and then: has the peer stopped taking what it is sent? */
  stalled(now) { return this.backlog > 0 && now - this.moved > this.stallMs }

  /** Has it been sending one message for too long? A server that is not reading
   *  (paused) has itself to blame for the wait. */
  dawdling(now, max) { return this.begun !== null && !this.paused && now - this.begun > max }

  #write(op, payload) {
    if (this.released) return
    const size = payload.length + 10
    if (this.backlog + size > this.maxBacklog) { this.terminate(); return }
    if (this.backlog === 0) this.moved = Date.now()
    this.backlog += size
    this.budget.add(size)
    this.budget.settle()
    if (this.released) return // it was this one
    const done = () => {
      if (this.released) return // the whole backlog was given back
      this.backlog -= size
      this.budget.add(-size)
      this.moved = Date.now()
    }
    const head = header(op, payload.length)
    if (payload.length < 16384) this.socket.write(Buffer.concat([head, payload]), done)
    else { this.socket.cork(); this.socket.write(head); this.socket.write(payload, done); this.socket.uncork() }
  }

  // --- in --------------------------------------------------------------------

  pause() { if (!this.paused && !this.closing) { this.paused = true; this.socket.pause() } }
  resume() {
    if (!this.paused) return
    this.paused = false
    this.begun = null
    // what is here first: a socket that was read from at every turn piled up what it sent
    setImmediate(() => { this.#parse(); if (!this.paused && !this.gone) this.socket.resume() })
  }

  #data(b) {
    if (this.gone) return
    this.heard = Date.now()
    if (this.broken) return // nothing after a fatal error or a close is read
    this.#keep(b)
    this.buffered += b.length
    this.budget.add(b.length, b.length)
    // complete messages are taken out before it is asked who holds too much
    this.#parse()
    this.budget.settle()
  }

  /** Each Buffer costs hundreds of bytes beside what is in it, and only the content
   *  is counted: sent one byte at a time, 25 MB took 1 GB. So small pieces go
   *  together, at most twice the size of what they hold. */
  #keep(b) {
    if (!this.chunks.length || b.length >= PIECE) { this.chunks.push(b); return }
    while (b.length) {
      const at = this.chunks.length - 1
      let l = this.last
      if (l === null || this.chunks[at] !== l.view || l.end === PIECE) {
        l = this.last = { buf: Buffer.allocUnsafeSlow(PIECE), end: 0, view: null }
        this.chunks.push(EMPTY)
      }
      const n = b.copy(l.buf, l.end)
      l.end += n
      l.view = this.chunks[this.chunks.length - 1] = l.buf.subarray(0, l.end)
      b = b.subarray(n)
    }
  }

  #peek(n) {
    while (this.chunks[0].length < n) this.chunks.splice(0, 2, Buffer.concat(this.chunks.slice(0, 2)))
    return this.chunks[0]
  }

  #take(n) {
    this.buffered -= n
    this.budget.add(-n, -n)
    if (n === 0) return EMPTY
    const first = this.chunks[0]
    if (first.length > n) { this.chunks[0] = first.subarray(n); return first.subarray(0, n) }
    if (first.length === n) { this.chunks.shift(); return first }
    const out = Buffer.allocUnsafe(n)
    let at = 0
    let used = 0
    while (at < n) {
      const c = this.chunks[used]
      const want = Math.min(c.length, n - at)
      c.copy(out, at, 0, want)
      at += want
      if (want === c.length) used++
      else this.chunks[used] = c.subarray(want)
    }
    this.chunks.splice(0, used)
    return out
  }

  #fail(code, reason) {
    this.chunks = []
    this.budget.add(-this.buffered, -this.buffered)
    this.buffered = 0
    this.begun = null
    this.broken = true
    this.close(code, reason)
    this.socket.end()
  }

  #frames() {
    while (!this.gone && !this.broken && !this.paused && this.buffered >= 2) {
      let h = this.#peek(2)
      const fin = (h[0] & 0x80) !== 0
      const op = h[0] & 0x0f
      if (h[0] & 0x70) return this.#fail(1002, 'reserved bits')
      if (!(h[1] & 0x80)) return this.#fail(1002, 'unmasked')
      let len = h[1] & 0x7f
      const ext = len === 126 ? 2 : len === 127 ? 8 : 0
      const headLen = 2 + ext + 4
      const control = op >= 8
      if (control ? (op > OP.PONG || !fin || ext) : op > OP.BINARY) return this.#fail(1002, 'bad frame')
      if (this.buffered < headLen) return
      h = this.#peek(headLen)
      if (ext === 2) len = h.readUInt16BE(2)
      else if (ext === 8) {
        const big = h.readBigUInt64BE(2)
        if (big > BigInt(this.maxMessage)) return this.#fail(1009, 'message too big')
        len = Number(big)
      }
      if (!control && (op === OP.CONT) !== (this.msg !== null)) return this.#fail(1002, 'bad fragment')
      if (!control && (this.msg?.len ?? 0) + len > this.maxMessage) return this.#fail(1009, 'message too big')
      if (this.buffered < headLen + len) return
      const mask = Buffer.from(this.#take(headLen).subarray(headLen - 4))
      const data = this.#take(len)
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3]
      if (control || !fin) this.on.frame?.(control)
      if (control) this.#control(op, data)
      else this.#fragment(op, data, fin)
    }
  }

  #parse() {
    this.#frames()
    // still something of a message here: it began now, or before
    this.begun = this.buffered || this.msg ? this.begun ?? Date.now() : null
  }

  #fragment(op, data, fin) {
    if (this.closing) return // we said goodbye: nothing more is delivered
    let whole = data
    if (this.msg || !fin) {
      // one growing buffer, so a million one-byte fragments cost their bytes only
      const m = this.msg ??= { op, buf: EMPTY, len: 0 }
      const need = m.len + data.length
      if (need > m.buf.length) {
        const grown = Buffer.allocUnsafe(Math.min(this.maxMessage, Math.max(need, m.buf.length * 2, 4096)))
        m.buf.copy(grown, 0, 0, m.len)
        this.budget.add(grown.length - m.buf.length, grown.length - m.buf.length)
        this.held += grown.length - m.buf.length
        m.buf = grown
      }
      data.copy(m.buf, m.len)
      m.len = need
      if (!fin) return
      whole = m.buf.subarray(0, m.len)
      op = m.op
      this.msg = null
      this.budget.add(-this.held, -this.held)
      this.held = 0
    }
    this.begun = null
    if (op === OP.BINARY) return this.on.message(new Uint8Array(whole))
    if (!buffer.isUtf8(whole)) return this.#fail(1007, 'not utf-8')
    this.on.message(whole.toString('utf8'))
  }

  #control(op, data) {
    if (op === OP.PING) { if (!this.closing) this.#write(OP.PONG, Buffer.from(data)); return }
    if (op === OP.PONG) return
    // the peer's close: answer it if we did not start it, then hang up
    const code = data.length >= 2 ? data.readUInt16BE(0) : 1005
    if (data.length === 1 || (data.length >= 2 && !validCode(code)) || !buffer.isUtf8(data.subarray(2))) return this.#fail(1002, 'bad close')
    if (!this.closing) this.close(code === 1005 ? 1000 : code)
    this.broken = true
    this.socket.end()
    setTimeout(() => this.terminate(), 1000).unref()
  }
}
