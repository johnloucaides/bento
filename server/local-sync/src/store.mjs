// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The storage a Durable Object expects, on this computer's disk.
//
// One SQLite file (node:sqlite, built into Node) holds every room's keys; one
// folder holds the encrypted pictures. What matters is the ORDER of things:
//
//   - The relay's writes for one message are applied together or not at all. A
//     power cut never leaves an op stored without its sequence number.
//   - What the relay says goes out only after what it wrote is on the disk
//     (Durable Objects call this the output gate), so an `ack` means stored.
//   - Rooms that finish at the same moment share one disk write.
//
// A room's writes go through two layers: `current` (the message being handled)
// and `pending` (finished, waiting for the shared disk write). Reads look
// through both, then at the disk.
//
// The disk limit is kept here too, because this is where everything that is
// stored passes: see `RoomStorage.put`.

import { createRequire } from 'node:module'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { open, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import stream, { Readable } from 'node:stream'

// not from 'node:stream/promises': see the note on node:buffer in ws.mjs
const { pipeline } = stream.promises ?? {}
const GONE = Symbol('deleted')
const layer = () => ({ wiped: false, map: new Map(), alarm: undefined })
/** Reading back one thing costs as much as this many characters, however short it is. */
export const PER_ITEM = 600
const empty = (l) => !l.wiped && l.map.size === 0 && l.alarm === undefined

/** Bookkeeping (counts, alarms, a token) up to this size is written even past
 *  the disk limit, or a full server could not free anything. */
const SMALL = 4096
/** What people send is not bookkeeping at any size: edits, snapshots, a show, and
 *  the note that a picture is counted (there is one for each). */
const CONTENT = /^(?:op:|snap$|show:(?:op:|snap$)|b:)/

/** Opens (or makes) the data folder. Throws with .code 'IN_USE' when another server has it. */
export class Store {
  constructor(dir) {
    this.dir = dir
    mkdirSync(join(dir, 'pictures'), { recursive: true, mode: 0o700 })
    this.file = join(dir, 'rooms.sqlite')
    // loaded here, not imported above: an old Node without it must get as far as
    // main.mjs saying so, and Node 22 warns the moment it is loaded
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
    this.db = new DatabaseSync(this.file)
    try {
      // EXCLUSIVE: two servers on one folder would each hold half a room
      this.db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;')
      this.db.exec('BEGIN IMMEDIATE; COMMIT')
      const v = this.db.prepare('PRAGMA user_version').get().user_version
      if (v > 1) throw Object.assign(new Error('made by a newer version'), { code: 'NEWER' })
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, alarm INTEGER);
        CREATE TABLE IF NOT EXISTS kv (room INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (room, key));
        PRAGMA user_version = 1;`)
    } catch (e) {
      try { this.db.close() } catch { /* never opened */ }
      if (/locked|busy/i.test(String(e.message))) e.code = 'IN_USE'
      throw e
    }
    const q = (sql) => this.db.prepare(sql)
    this.q = {
      room: q('SELECT id FROM room WHERE name = ?'),
      addRoom: q('INSERT INTO room (name) VALUES (?)'),
      dropRoom: q('DELETE FROM room WHERE id = ?'),
      setAlarm: q('UPDATE room SET alarm = ? WHERE id = ?'),
      alarms: q('SELECT name, alarm FROM room WHERE alarm IS NOT NULL'),
      count: q('SELECT count(*) AS n FROM room'),
      withKey: q('SELECT room.name AS name FROM kv JOIN room ON room.id = kv.room WHERE kv.key = ?'),
      get: q('SELECT value FROM kv WHERE room = ? AND key = ?'),
      put: q('INSERT INTO kv (room, key, value) VALUES (?, ?, ?) ON CONFLICT (room, key) DO UPDATE SET value = excluded.value'),
      del: q('DELETE FROM kv WHERE room = ? AND key = ?'),
      wipe: q('DELETE FROM kv WHERE room = ?'),
      list: q('SELECT key, value FROM kv WHERE room = ? AND key >= ? AND key < ? ORDER BY key'),
    }
    this.rooms = this.q.count.get().n
    this.dirty = new Set()
    this.waiting = []
    this.timer = null
    this.limit = Infinity
    this.unsaved = 0 // bytes accepted and not yet in the file
    this.measure()
    this.blobs = new Pictures(join(dir, 'pictures'), (n, share) => this.fits(n, share))
  }

  /** What the rooms take up. Pages SQLite has free do not count: it fills those
   *  before it makes the file longer. */
  measure() {
    const n = (what) => Object.values(this.db.prepare(`PRAGMA ${what}`).get())[0]
    this.roomBytes = (n('page_count') - n('freelist_count')) * n('page_size')
  }

  /** Is there space for `n` more bytes under the limit, and in the sender's share of it? */
  fits(n, share = null) { return (!share || share.fits(n)) && this.roomBytes + this.unsaved + this.blobs.bytes + this.blobs.coming + n <= this.limit }

  room(name) { return new RoomStorage(this, name) }
  has(name) { return this.q.room.get(name) !== undefined }
  alarms() { return this.q.alarms.all().map((r) => [r.name, r.alarm]) }
  roomsHolding(key) { return this.q.withKey.all(key).map((r) => r.name) }

  /** Bytes on disk: the rooms and the pictures. */
  size() {
    let n = this.blobs.bytes
    for (const f of [this.file, this.file + '-wal']) { try { n += statSync(f).size } catch { /* not there yet */ } }
    return n
  }

  /** Resolves when everything `st` has finished writing is on the disk. */
  commit(st) {
    if (empty(st.pending)) return Promise.resolve()
    this.dirty.add(st)
    return new Promise((resolve, reject) => {
      this.waiting.push({ st, resolve, reject })
      this.timer ??= setImmediate(() => this.flush())
    })
  }

  flush() {
    if (this.timer) { clearImmediate(this.timer); this.timer = null }
    const waiting = this.waiting
    const dirty = [...this.dirty]
    this.waiting = []
    this.dirty.clear()
    if (!dirty.length) return
    let rooms = this.rooms
    let freed = false
    try {
      this.db.exec('BEGIN IMMEDIATE')
      for (const st of dirty) {
        const p = st.pending
        let id = this.q.room.get(st.name)?.id
        if (p.wiped && id !== undefined) {
          freed = true
          this.q.wipe.run(id)
          if (![...p.map.values()].some((v) => v !== GONE)) { this.q.dropRoom.run(id); rooms--; continue }
          this.q.setAlarm.run(null, id)
        }
        for (const [k, v] of p.map) {
          if (v === GONE) { if (id !== undefined) { this.q.del.run(id, k); freed = true } continue }
          if (id === undefined) { id = Number(this.q.addRoom.run(st.name).lastInsertRowid); rooms++ }
          this.q.put.run(id, k, v)
        }
        if (p.alarm !== undefined && id !== undefined) this.q.setAlarm.run(p.alarm, id)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      try { this.db.exec('ROLLBACK') } catch { /* nothing open */ }
      this.unsaved = 0
      for (const st of dirty) st.fail()
      for (const w of waiting) w.reject(e)
      return
    }
    this.rooms = rooms
    for (const st of dirty) st.pending = layer()
    for (const w of waiting) w.resolve()
    if (freed) { try { this.db.exec('PRAGMA incremental_vacuum(512)') } catch { /* space comes back later */ } }
    this.unsaved = 0
    this.measure()
  }

  close() {
    this.flush()
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* done at the next start */ }
    this.db.close()
  }
}

/** One room's `state.storage`, as the relay calls it. */
class RoomStorage {
  constructor(store, name) {
    this.store = store
    this.name = name
    this.pending = layer()
    this.current = layer()
    this.failures = 0
  }

  // --- around one message (host.mjs) ------------------------------------------

  begin(share = null) { this.read = 0; this.current = layer(); this.share = share; this.startedAt = this.failures; this.full = false; this.refused = 0 }

  /** Keep what this message wrote. False: a disk write failed under it, or it threw. */
  end(keep = true) {
    const c = this.current
    this.current = layer()
    if (!keep || this.startedAt !== this.failures) return false
    if (c.wiped) this.pending = c
    else {
      for (const [k, v] of c.map) this.pending.map.set(k, v)
      if (c.alarm !== undefined) this.pending.alarm = c.alarm
    }
    for (const v of c.map.values()) if (v !== GONE) this.store.unsaved += v.length
    return true
  }

  fail() { this.failures++; this.pending = layer(); this.current = layer() }

  /** True when nothing on disk or about to be says this room exists. */
  isNew() { return empty(this.pending) && !this.store.has(this.name) }
  /** What this message leaves the alarm as, if it touched it. */
  get alarmSet() { return this.current.alarm }

  /** `read`: how many characters this message had read back, for host.mjs to charge. */
  parse(text) { this.read += text.length + PER_ITEM; return JSON.parse(text) }

  // --- the Durable Object API --------------------------------------------------

  async get(key) {
    for (const l of [this.current, this.pending]) {
      const v = l.map.get(key)
      if (v !== undefined) return v === GONE ? undefined : this.parse(v)
      if (l.wiped) return undefined
    }
    const id = this.store.q.room.get(this.name)?.id
    const row = id === undefined ? undefined : this.store.q.get.get(id, key)
    return row === undefined ? undefined : this.parse(row.value)
  }

  /**
   * Past the disk limit, or the sender's share of it, nothing people send is stored, however small. The relay expects that a
   * put of an edit or a snapshot can fail and tells the sender by name
   * ('storage-failed'), after which the document keeps the edit and sends it
   * again when it reconnects. It expects no such thing of its other puts, so
   * for those `full` is raised and host.mjs drops the whole message.
   *
   * A snapshot that takes no more space than what it replaces is let through:
   * it is how a full room gets smaller.
   */
  async put(key, value) {
    const text = JSON.stringify(value)
    if ((text.length > SMALL || CONTENT.test(key)) && !this.store.fits(text.length, this.share) && !(key === 'snap' && await this.frees(value, text.length))) {
      // the size, for host.mjs to call the sender back when there is space for it
      if (key === 'snap' || key.startsWith('op:')) this.refused = text.length
      else this.full = true
      throw Object.assign(new Error('this server is full'), { code: 'FULL' })
    }
    if (CONTENT.test(key)) this.share?.took(text.length)
    this.current.map.set(key, text)
  }

  /** Storing this snapshot removes the edits it covers and the one before it. */
  async frees(snap, length) {
    const old = await this.get('snap')
    let gone = old ? JSON.stringify(old).length : 0
    const covered = await this.list({ start: 'op:', end: `op:${String(snap.q + 1).padStart(10, '0')}` })
    for (const op of covered.values()) gone += JSON.stringify(op).length
    return length <= gone
  }

  async delete(keys) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.current.map.set(k, GONE)
  }

  async list({ prefix = '', start = '', end } = {}) {
    const from = prefix > start ? prefix : start
    const inside = (k) => k >= from && k.startsWith(prefix) && (end === undefined || k < end)
    const found = new Map()
    if (!this.current.wiped && !this.pending.wiped) {
      const id = this.store.q.room.get(this.name)?.id
      // U+10FFFF is the last thing a key could start with
      if (id !== undefined) for (const r of this.store.q.list.iterate(id, from, end ?? prefix + '\u{10FFFF}')) if (inside(r.key)) found.set(r.key, r.value)
    }
    for (const l of this.current.wiped ? [this.current] : [this.pending, this.current]) {
      for (const [k, v] of l.map) if (inside(k)) { if (v === GONE) found.delete(k); else found.set(k, v) }
    }
    const out = new Map()
    for (const k of [...found.keys()].sort()) out.set(k, this.parse(found.get(k)))
    return out
  }

  async deleteAll() { this.current = layer(); this.current.wiped = true; this.current.alarm = null }
  async setAlarm(at) { this.current.alarm = Math.floor(Number(at)) }
  async deleteAlarm() { this.current.alarm = null }
}

/**
 * The R2 bucket the relay expects, as files. A picture's name on disk is a hash
 * of its address, so nothing a client sends can choose a path, and two
 * addresses that differ only in case stay two files on macOS and Windows.
 */
export class Pictures {
  /** `fits(n, share)`: may `n` more bytes be stored? */
  constructor(dir, fits = () => true) {
    this.dir = dir
    this.fits = fits
    this.shareOf = () => null // of a request (host.mjs)
    this.bytes = 0
    this.coming = 0 // announced by uploads that are under way
    this.turn = Promise.resolve()
    for (const sub of readdirSync(dir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue
      for (const f of readdirSync(join(dir, sub.name))) {
        const p = join(dir, sub.name, f)
        if (f.endsWith('.part')) rmSync(p, { force: true }) // an upload cut off by a crash
        else this.bytes += statSync(p).size
      }
    }
  }

  path(key) {
    const h = createHash('sha256').update(key).digest('hex')
    return join(this.dir, h.slice(0, 2), h)
  }

  async head(key) {
    try { return { size: (await stat(this.path(key))).size } } catch { return null }
  }

  async get(key) {
    let fh
    try { fh = await open(this.path(key)) } catch { return null }
    try {
      const { size } = await fh.stat()
      return { size, body: Readable.toWeb(createReadStream(null, { fd: fh })) }
    } catch (e) { await fh.close().catch(() => {}); throw e }
  }

  /** `body` is the request, a stream. The file appears whole or not at all. The
   *  relay has checked its content-length, and Node holds the sender to it. */
  async put(key, body) {
    const size = Number(body.headers?.['content-length']) || 0
    const share = this.shareOf(body)
    if (!this.fits(size, share)) throw new Error('picture storage is full')
    share?.took(size)
    this.coming += size
    try { await this.store(key, body) } finally { this.coming -= size }
  }

  async store(key, body) {
    const to = this.path(key)
    const part = `${to}.${randomBytes(6).toString('hex')}.part`
    mkdirSync(join(to, '..'), { recursive: true, mode: 0o700 })
    try {
      await pipeline(body, createWriteStream(part, { flags: 'wx', mode: 0o600, flush: true }))
      const { size } = await stat(part)
      await this.inTurn(async () => {
        const before = (await this.head(key))?.size ?? 0
        try { await rename(part, to) } catch (e) {
          // Windows refuses to replace a file someone is reading; the same address
          // is the same picture, so the one that is there will do
          if (!before) throw e
          await unlink(part)
          return
        }
        this.bytes += size - before
      })
    } catch (e) {
      await unlink(part).catch(() => {})
      throw e
    }
  }

  delete(key) {
    return this.inTurn(async () => {
      const had = await this.head(key)
      if (!had) return
      await unlink(this.path(key))
      this.bytes -= had.size
    })
  }

  /** Files appear and go one at a time, so the byte count is right. */
  inTurn(fn) {
    const p = this.turn.then(fn)
    this.turn = p.catch(() => {})
    return p
  }
}
