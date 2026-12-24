// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento-sync session for dash — the bridge between the CRDT engine (crdt.ts)
// and the running workbook. Owns: the patch tap on the store, transports
// (same-machine BroadcastChannel always; an online relay can be added),
// presence, and peer catch-up. Design: docs/dash-collab.md.
//
// Wire protocol (one JSON frame per message; E2EE happens inside the online
// transport — this layer never knows), IDENTICAL to slides':
//   {t:'hello', a, vv, p}    join/announce — receivers reply hello + missing ops
//   {t:'ops',   a, ops}      op batch
//   {t:'need',  a, vv}       gap catch-up request
//   {t:'p',     a, p}        presence heartbeat   {t:'bye', a}  leave
//   {t:'snap',  a, doc, state}  state-based fork merge
//
// WHERE THIS DIFFERS FROM SLIDES, and why. Slides diffs two whole-document
// snapshots on every commit. A dash workbook is 10-25 MB, `JSON.stringify` on
// it costs ~10 ms, and the shadow copy doubles resident memory — so there is
// no shadow here. Ops are minted from the store's own `Patch` objects, which
// already describe every mutation exactly, and they are minted BEFORE the
// store applies them (crdt.ts `local()` explains why it has to be that way).

import type { Store, Patch } from '../store.ts'
import type { DashDoc } from '../model.ts'
import { DashSync, SYNC_V, DOC_NODE, LOCAL_ONLY_DOC_KEYS, committable, nodeSheet, rowNode, shNode, type Op, type SyncStateJSON } from './crdt.ts'
import { packState, unpackState, type PackedState } from './packed.ts'
import { serverOf } from '../../../kernel/src/sync/server.ts'
import { RoomView, buildPiece, emptyState, outdated, planPieces } from './parts.ts'
import { collabOf, copyCanWrite, mintCollab, type CollabBlock } from './online.ts'
import { lsGet, lsJson } from '../../../kernel/src/storage.ts'

export interface PresenceInfo {
  name: string
  color: string
  /** the sheet this person is looking at */
  sheet: string
  /** v2 fine-grained: the key this copy signs with — key-bound identity */
  pub?: string
  /** capability of this copy, derived locally from its collab material */
  role?: 'owner' | 'editor' | 'viewer'
}

export interface Peer extends PresenceInfo {
  actor: string
  at: number
}

interface HelloFrame { t: 'hello'; a: string; vv: Record<string, number>; p: PresenceInfo }
interface OpsFrame { t: 'ops'; a: string; ops: Op[] }
interface NeedFrame { t: 'need'; a: string; vv: Record<string, number> }
interface PresFrame { t: 'p'; a: string; p: PresenceInfo }
interface ByeFrame { t: 'bye'; a: string }
interface SnapFrame { t: 'snap'; a: string; doc: DashDoc; state: SyncStateJSON }

/** Every frame is stamped with the sync protocol version (`pv`); frames
 *  without the current one are dropped, because their keys do not interoperate. */
export type Frame = (HelloFrame | OpsFrame | NeedFrame | PresFrame | ByeFrame | SnapFrame) & { pv?: number }

export interface Transport {
  readonly kind: string
  /** 'join' and 'need': an answer to someone's hello or need, which has no new edits.
   *  'new': a snapshot with something in it that no op carries. */
  send(frame: Frame, to?: 'join' | 'need' | 'new'): void
  close(): void
  /** it still has to send some of this copy's snapshot */
  readonly owes?: boolean
  /** and is sending it: closing now leaves the others with a part */
  readonly sending?: boolean
  /** something that was too large to send may not be any more */
  look?(): void
}

/** Why the relay refused a frame. Only 'too-large' is the edit's own fault, and for
 *  good: see `refused`. */
export type RefusalCode = 'too-large' | 'storage-failed' | 'room-full' | 'rate-limited'

export interface SyncNotice {
  /** 'history-…': the edit history was too large for the file. Such a copy does not
   *  merge with the others: what was edited in it may be replaced by theirs. */
  code: RefusalCode | 'patch-refused' | 'history-not-saved' | 'history-missing' | 'still-arriving'
  /** true = the change will never reach collaborators; false = retrying */
  permanent: boolean
  /** how many ops (or patches) were abandoned */
  ops: number
  /** a part of the workbook, not one change */
  snapshot?: boolean
}

/** Same-machine transport: every open tab/window of this document. */
class BroadcastTransport implements Transport {
  readonly kind = 'local'
  private ch: BroadcastChannel
  constructor(docId: string, onFrame: (f: Frame) => void) {
    this.ch = new BroadcastChannel(`bento-sync-${docId}`)
    this.ch.onmessage = (ev) => onFrame(ev.data as Frame)
  }
  send(frame: Frame) {
    this.ch.postMessage(frame)
  }
  close() {
    this.ch.close()
  }
}

const PEER_COLORS = ['#FF9E8A', '#8FA3BF', '#7FC8A9', '#E8C468', '#C792EA', '#6AB7D6', '#E88AB0', '#A9C77F']

const actorColor = (actor: string): string => {
  let h = 0
  for (let i = 0; i < actor.length; i++) h = (h * 31 + actor.charCodeAt(i)) >>> 0
  return PEER_COLORS[h % PEER_COLORS.length]
}

/**
 * Actor id: fresh per SESSION INSTANCE, deliberately — a reloaded tab is a new
 * replica with empty CRDT state, and the engine skips "own" ops on apply, so
 * reusing an id would make relay replay of the previous incarnation's ops a
 * no-op. Random ids sidestep the whole class.
 */
const tabActor = (): string => Math.random().toString(36).slice(2, 10)

const HEARTBEAT_MS = 5000
const PEER_TTL_MS = 13000
/** The same request is answered once in this time: the answer to the first may still
 *  be on its way. */
const NEED_REPEAT_MS = 30_000
/** An edit the relay cannot store now is tried again and again, and said once a minute. */
const KEPT_NOTICE_MS = 60_000

export class SyncSession {
  readonly actor: string
  state!: DashSync
  private store: Store
  private docId = ''
  /** the document object the state was built for */
  private attached: DashDoc | null = null
  private log: Op[] = []
  private transports: Transport[] = []
  private peersMap = new Map<string, Peer>()
  private applying = false
  private heartbeat: number | null = null
  private peerListeners = new Set<() => void>()
  private noticeListeners = new Set<(n: SyncNotice) => void>()
  private makeExtraTransports: Array<(docId: string, onFrame: (f: Frame) => void) => Transport> = []
  /** goes up with every edit in the log */
  private logChanges = 0
  private forkPending = false
  /**
   * The relay may still lack what this copy has only as doc values and
   * registers, with no ops (see onRelayReady), so each connection stores
   * them there (online.ts storeFork) until that is acknowledged. A server that is
   * full refuses, and nothing else would ever send them. A number, 0 for nothing
   * owed: an ack settles only what was owed when the state was taken.
   */
  private forkOwed = 0
  private forkCount = 0

  /** Our edits (`actor:seq`) that no relay has given a number yet. One can be in the
   *  room all the same: refused, and then part of a snapshot of ours. Nobody who was
   *  here gets it from there, and the next person's snapshot is without it, so it is
   *  sent until it has a number of its own. */
  private unstored = new Set<string>()
  /** the relay gave these a number */
  stored(ops: Op[]) { for (const o of ops) this.unstored.delete(`${o.a}:${o.s}`) }

  /** The state did not fit in a frame: it would not the next time either. */
  private forkTooLarge = false
  /** said that a part of the workbook does not fit: at every reconnect it still does not */
  private saidTooLarge = false

  /** For the state as it is now: what to call when it is stored, or is too large to be. */
  snapshotCovers(): (tooLarge?: boolean) => void {
    const owed = this.forkOwed
    return (tooLarge = false) => {
      if (tooLarge) this.forkTooLarge = true
      if (this.forkOwed === owed) this.forkOwed = 0
    }
  }

  /** the document holds something the log does not: a window opened later gets it whole */
  private carries = false
  /** what the relay's room holds, from what it stored and replayed */
  private room = new RoomView()
  private bornWithCollab = false
  private explicitShare = false
  /** the current sheet, for presence — view state, never in the document */
  sheet = ''

  constructor(store: Store) {
    this.store = store
    this.actor = tabActor()
    this.attach()
    this.tapStore()
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', (e) => {
        if (this.sending) { e.preventDefault(); e.returnValue = '' }
        this.broadcast({ t: 'bye', a: this.actor })
      })
    }
  }

  // --- lifecycle -----------------------------------------------------------

  /**
   * Should this workbook auto-connect on open? Only if it ARRIVED carrying
   * collab credentials (somebody saved or shared it) or the user opted in this
   * session. A freshly created workbook mints credentials but stays dormant —
   * the starter document must never phone home (PLATFORM §5).
   */
  shareEligible(): boolean {
    return this.bornWithCollab || this.explicitShare
  }

  enableSharing() {
    this.explicitShare = true
  }

  /** a large part of the workbook is on its way to the others */
  get sending(): boolean {
    return this.transports.some((t) => t.sending)
  }

  /** This document is about to join a room it has not been in (another server).
   *  What it holds may exist there in nobody's log, so it introduces itself with
   *  its whole state, as a copy edited offline does. */
  rejoinAsFork() {
    this.forkPending = true
    this.forkOwed = ++this.forkCount
    this.forkTooLarge = this.saidTooLarge = false // another server, another answer
  }

  private attach() {
    this.docId = this.store.doc.docId
    const doc = this.store.doc
    this.bornWithCollab = !!doc.collab
    this.explicitShare = false
    if (!doc.collab) void this.ensureCollab()
    const inFile = collabOf(doc)?.sync as SyncStateJSON | PackedState | { v: 'left-out' } | undefined
    const saved = inFile?.v === 'packed' ? unpackState(inFile) : inFile
    this.toldHistory = false
    if (saved && saved.v === SYNC_V) {
      // saved during/after a shared session: restore the CRDT state so our
      // offline edits carry real registers, relay replay dedups by version
      // vector, and a snapshot exchange can merge the fork BOTH ways
      this.state = DashSync.fromJSON(this.actor, JSON.parse(JSON.stringify(saved)) as SyncStateJSON)
      this.forkPending = true
      this.forkOwed = ++this.forkCount
    } else {
      this.forkOwed = 0
      this.state = new DashSync(this.actor)
      // a copy that cannot write has none by design, and sends nothing
      this.state.untracked = this.bornWithCollab && copyCanWrite(collabOf(doc)!)
      if (inFile?.v === 'left-out' && this.state.untracked && serverOf(collabOf(doc)!.room)) this.emitNotice({ code: 'history-missing', permanent: true, ops: 0 })
    }
    this.attached = doc
    this.forkTooLarge = this.saidTooLarge = false
    this.state.adopt(doc)
    this.log = []
    this.unstored.clear()
    this.left = new Set()
    this.carries = false
    this.room = new RoomView()
    this.peersMap.clear()
    this.emitPeers()
    for (const tr of this.transports) tr.close()
    this.transports = [new BroadcastTransport(this.docId, (f) => this.onFrame(f))]
    for (const mk of this.makeExtraTransports) this.transports.push(mk(this.docId, (f) => this.onFrame(f)))
    this.hello()
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = (globalThis as { setInterval: typeof setInterval }).setInterval(() => {
      this.pushPresence()
      this.sweepPeers()
    }, HEARTBEAT_MS) as unknown as number
  }

  private async ensureCollab() {
    if (this.store.doc.collab) return
    const creds = await mintCollab()
    if (!this.store.doc.collab) { this.store.doc.collab = creds; this.store.touch() }
  }

  // --- the patch tap --------------------------------------------------------

  /**
   * Intercept the store's write verbs.
   *
   * `store.beforePatch` is the real hook: called from `commit`, `runEdit` AND
   * `invert` with the patches about to be applied, and able to replace the
   * list. `afterPatch` is its other half — the CRDT mints ops from the
   * PRE-state (a delete has to be read before it displaces anything) and
   * settles once the document has moved.
   *
   * INVERT IS WHY IT EXISTS. Wrapping the two public verbs on the instance
   * covers every edit the UI makes and cannot see undo or redo, which apply
   * their inverses through a private path — so undo used to fall back to
   * broadcasting a whole state snapshot: correct, and enormously heavier than
   * the two ops it stood in for. The wrapper below is kept for a store that
   * predates the hook.
   */
  private tapStore() {
    const store = this.store as Store & {
      beforePatch?: (fn: (patches: Patch[]) => Patch[] | void) => () => void
      afterPatch?: (fn: () => void) => () => void
    }
    if (typeof store.beforePatch === 'function' && typeof store.afterPatch === 'function') {
      store.beforePatch((patches) => this.localPatches(patches))
      store.afterPatch(() => this.afterLocal())
      // "Save as new workbook", or another file loaded: that is another document,
      // with its own room. The session stayed on the old one, so a new workbook
      // got no credentials and Go live connected to nothing.
      // The same workbook with other content (a restored version, edited JSON)
      // keeps its session, but nothing minted ops for the difference.
      store.on('doc', () => {
        if (store.doc.docId !== this.docId) { this.attach(); return }
        if (store.doc !== this.attached) { this.attached = store.doc; this.state.untracked = true }
      })
      return
    }
    const commit = store.commit.bind(store)
    const runEdit = store.runEdit.bind(store)
    const undo = store.undo.bind(store)
    const redo = store.redo.bind(store)
    const replaceDoc = store.replaceDoc.bind(store)
    store.commit = (patches: Patch | Patch[]) => {
      const list = this.localPatches(Array.isArray(patches) ? patches : [patches])
      if (list.length) commit(list)
      this.afterLocal()
    }
    store.runEdit = (cellKey: string, patch: Patch | Patch[]) => {
      const list = this.localPatches(Array.isArray(patch) ? patch : [patch])
      if (list.length) runEdit(cellKey, list)
      this.afterLocal()
    }
    store.undo = () => {
      const ok = undo()
      if (ok) this.shipSnapshot()
      return ok
    }
    store.redo = () => {
      const ok = redo()
      if (ok) this.shipSnapshot()
      return ok
    }
    store.replaceDoc = (next: DashDoc) => {
      replaceDoc(next)
      // a wholesale replacement re-keys everything; re-adopt and tell the room
      this.attach()
      this.shipSnapshot()
    }
  }

  /**
   * Mint ops for patches the store is about to apply, and drop the ones that
   * cannot be committed into a live session (see crdt.committable — an edit
   * naming a row or column a collaborator has deleted lands here and nowhere
   * else). Returns the patches that survived.
   */
  private localPatches(patches: Patch[]): Patch[] {
    if (this.applying) return patches // remote application, not a local edit
    const doc = this.store.doc
    // Its undo could only put back the part that is here, in place of the whole.
    if (this.peersMap.size) {
      const all = patches.length
      patches = patches.filter((p) => !(p.op === 'setSheet' && !p.sheet && this.state.missing(p.id)))
      if (patches.length < all) this.emitNotice({ code: 'still-arriving', permanent: true, ops: all - patches.length })
      if (!patches.length) return patches
    }
    this.state.unsent = (id) => this.left.has(shNode(id))
    const added = new Map<string, Set<number>>()
    const list = patches.filter((p) => {
      if (!committable(doc, p, added)) return false
      if (p.op === 'insertRows') added.set(p.sheet, new Set([...(added.get(p.sheet) ?? []), ...p.rids]))
      return true
    })
    if (list.length !== patches.length) {
      this.emitNotice({ code: 'patch-refused', permanent: true, ops: patches.length - list.length })
    }
    if (!list.length) return list
    const ops = this.state.local(doc, list)
    if (this.left.size && ops.some((o) => this.touchesLeft(o))) this.lookSoon()
    if (ops.length) {
      this.log.push(...ops)
      for (const o of ops) this.unstored.add(`${o.a}:${o.s}`)
      this.logChanges++
      this.broadcast({ t: 'ops', a: this.actor, ops })
    }
    return list
  }

  /** after the store has applied a local commit: let parked remote ops land */
  private afterLocal() {
    this.state.settle(this.store.doc)
    this.tellArriving()
    if (this.state.unsynced) {
      // a patch this engine cannot express as ops — ship the whole state
      // rather than let an edit the user believes landed reach nobody
      this.state.unsynced = false
      this.carries = true
      this.forkOwed = ++this.forkCount // and at the next connection, if there is none
      this.shipSnapshot('new')
    }
  }

  /** Rows, or whole sheets, that fitted no frame, so the others do not have them: an
   *  edit to such a row says nothing to them. Once one changes, what the room lacks
   *  is worked out again. */
  private left = new Set<string>()
  private lookTimer: ReturnType<typeof setTimeout> | null = null
  private lookedAt = 0
  private touchesLeft(o: Op): boolean {
    const n = 'n' in o ? o.n : undefined, sh = 'sh' in o ? o.sh : n && n !== DOC_NODE ? nodeSheet(n) : undefined
    if (sh === undefined) return this.left.has(DOC_NODE)
    if (this.left.has(shNode(sh))) return true
    const rids = o.op === 'cell' ? o.rids : o.op === 'ovr' ? o.keys.map((k) => Number(k.slice(k.indexOf(':') + 1))) : []
    return rids.some((rid) => this.left.has(rowNode(sh, rid)))
  }
  private lookSoon() {
    // it costs a walk through the whole workbook
    this.lookTimer ??= setTimeout(() => {
      this.lookTimer = null
      this.lookedAt = Date.now()
      for (const tr of this.transports) tr.look?.()
    }, Math.max(300, this.lookedAt + 5000 - Date.now()))
  }

  private shipSnapshot(to?: 'new') {
    const s = this.snapshot()
    this.send({ t: 'snap', a: this.actor, doc: s.doc, state: s.state }, to)
  }

  /** register a factory for an additional transport (the online relay) */
  addTransport(mk: (docId: string, onFrame: (f: Frame) => void) => Transport): Transport {
    this.makeExtraTransports.push(mk)
    const tr = mk(this.docId, (f) => this.onFrame(f))
    this.transports.push(tr)
    this.broadcast({ t: 'hello', a: this.actor, vv: this.state.vv, p: this.presence() })
    return tr
  }

  removeTransport(tr: Transport) {
    if (tr.owes) { this.forkPending = true; this.forkOwed = ++this.forkCount } // the next connection sends the rest
    tr.close()
    this.transports = this.transports.filter((x) => x !== tr)
    this.makeExtraTransports = []
  }

  get transportKinds(): string[] {
    return this.transports.map((t) => t.kind)
  }

  // --- remote frames --------------------------------------------------------

  private onFrame(f: Frame) {
    if (f.pv !== SYNC_V) return // old-protocol frame — ignore
    if (f.a === this.actor) return
    switch (f.t) {
      case 'hello': {
        this.touchPeer(f.a, f.p)
        // answer so the newcomer learns us, catch them up from our log, AND
        // tell them our vv so ops they minted before connecting flow back
        this.send({ t: 'p', a: this.actor, p: this.presence() })
        this.send({ t: 'need', a: this.actor, vv: this.state.vv })
        this.answer(f, 'join')
        break
      }
      case 'ops':
        this.applyRemote(f.ops)
        break
      case 'need':
        this.answer(f, 'need')
        break
      case 'p':
        this.touchPeer(f.a, f.p)
        break
      case 'snap':
        this.applySnapshot(f.doc, f.state)
        break
      case 'bye':
        this.peersMap.delete(f.a)
        this.emitPeers()
        break
    }
  }

  /** The edits in our log that this version vector lacks. */
  private answer(f: HelloFrame | NeedFrame, to: 'join' | 'need') {
    const ops = this.state.missingFor(this.log, f.vv)
    if (ops.length && this.isNew(`${f.a} ${this.logChanges} ${JSON.stringify(f.vv)}`)) this.send({ t: 'ops', a: this.actor, ops }, to)
  }

  private recent = new Map<string, number>()
  private isNew(key: string): boolean {
    const now = Date.now(), last = this.recent.get(key)
    if (last !== undefined && Math.abs(now - last) < NEED_REPEAT_MS) return false
    if (this.recent.size > 20) this.recent.clear() // a key holds a whole vv
    this.recent.set(key, now)
    return true
  }

  applyRemote(ops: Op[]) {
    const logged = new Set(this.log.map((o) => `${o.a}:${o.s}`))
    for (const op of ops) {
      if (logged.has(`${op.a}:${op.s}`)) continue
      logged.add(`${op.a}:${op.s}`)
      this.logChanges += this.log.push(op)
    }
    this.applying = true
    try {
      const res = this.state.apply(this.store.doc, ops)
      if (res.changed) this.afterRemoteChange()
      this.tellArriving()
    } finally {
      this.applying = false
    }
    if (this.state.gapKey && this.isNew(this.state.gapKey)) {
      this.send({ t: 'need', a: this.actor, vv: this.state.vv })
    }
  }

  /**
   * Remote ops are applied SURGICALLY and then the store's own events are
   * re-emitted, so the grid repaints through the path it already has. They are
   * deliberately NOT routed through `store.commit`: a collaborator's edit is
   * not an entry in your undo history.
   */
  private afterRemoteChange() {
    // `store.changedRemotely()` is the public verb for exactly this: stamp
    // modified, invalidate everything, emit what an edit emits — without
    // touching the undo stack, because a collaborator's change is not an entry
    // in your history. This used to reach through `unknown` for the PRIVATE
    // `emit`, which works right up until the event names change.
    const store = this.store as Store & { changedRemotely?: (t?: unknown) => void }
    if (typeof store.changedRemotely === 'function') { store.changedRemotely(); return }
    const legacy = this.store as unknown as {
      doc: DashDoc; lastTouched: unknown; emit?: (ev: string) => void
    }
    legacy.doc.modified = new Date().toISOString()
    legacy.lastTouched = { all: true }
    legacy.emit?.('doc')
    legacy.emit?.('view')
  }

  // --- presence -------------------------------------------------------------

  private presence(): PresenceInfo {
    let name = 'Guest'
    try {
      name = lsGet('bento-author') || 'Guest'
    } catch { /* storage unavailable */ }
    // key-bound identity (v2): which key this copy signs with + its capability
    const c = collabOf(this.store.doc)
    let pub: string | undefined
    let role: 'owner' | 'editor' | 'viewer' | undefined
    if (c) {
      // a copy that cannot write is a Viewer whatever keys it carries — an
      // audience copy holds an owner-signed invite, and was called an Editor
      if (!copyCanWrite(c)) role = 'viewer'
      else if (c.v === 2 && c.ownerPriv) { role = 'owner'; pub = c.owner }
      else if (c.v === 2 && c.invite) {
        role = 'editor'
        pub = lsJson<{ pub?: string } | null>(`bento-member-${this.store.doc.docId}`, null)?.pub
      } else if (c.writerPriv) { role = 'editor'; pub = c.writerPub }
    }
    return {
      name,
      color: actorColor(this.actor),
      sheet: this.sheet,
      ...(pub ? { pub } : {}),
      ...(role ? { role } : {}),
    }
  }

  /** the grid calls this when the visible sheet changes */
  setSheet(id: string) {
    if (this.sheet === id) return
    this.sheet = id
    this.pushPresence()
  }

  private pushPresence() {
    this.send({ t: 'p', a: this.actor, p: this.presence() })
  }

  private localOnly(): boolean {
    return this.transports.every((t) => t.kind === 'local')
  }

  private touchPeer(actor: string, p: PresenceInfo) {
    if ((this.forkPending || this.carries) && this.localOnly() && !this.peersMap.has(actor)) this.shipSnapshot()
    this.peersMap.set(actor, { ...p, actor, at: Date.now() })
    this.emitPeers()
  }

  private sweepPeers() {
    const cut = Date.now() - PEER_TTL_MS
    let changed = false
    for (const [a, p] of this.peersMap) {
      if (p.at < cut) {
        this.peersMap.delete(a)
        changed = true
      }
    }
    if (changed) this.emitPeers()
  }

  peers(): Peer[] {
    return [...this.peersMap.values()].sort((a, b) => (a.actor < b.actor ? -1 : 1))
  }

  onPeers(fn: () => void): () => void {
    this.peerListeners.add(fn)
    return () => this.peerListeners.delete(fn)
  }

  private emitPeers() {
    this.peerListeners.forEach((fn) => fn())
  }

  /** What is still to come of some sheet has changed; maybe nothing else has. */
  onArriving: (() => void) | null = null
  private toldArriving = 0
  private tellArriving() {
    if (this.toldArriving === this.state.wantChanges) return
    this.toldArriving = this.state.wantChanges
    this.onArriving?.()
  }

  // --- relay refusals -------------------------------------------------------

  onNotice(fn: (n: SyncNotice) => void): () => void {
    this.noticeListeners.add(fn)
    for (const n of this.untold.splice(0)) fn(n)
    return () => this.noticeListeners.delete(fn)
  }

  /** from before anyone listened */
  private untold: SyncNotice[] = []
  private emitNotice(n: SyncNotice) {
    if (!this.noticeListeners.size) this.untold.push(n)
    this.noticeListeners.forEach((fn) => fn(n))
  }

  /** when each kind of refusal that keeps the edit was last told */
  private lastKept = new Map<RefusalCode, number>()

  /**
   * The relay refused a frame. An op that is too large will be refused for ever. It can
   * neither stay in the log (every catch-up would send it again) nor just leave it: the
   * others apply one person's ops in order, so everything this person did afterwards
   * would wait for it. A `nop` takes its place, under its number, and the change stays
   * here. A full room or failed storage is not the edit's fault: it stays in the log,
   * and the next reconnect sends it.
   */
  refused(code: RefusalCode, ops: Op[] | null, opts?: { snapshot?: boolean }) {
    const doomed = (ops ?? []).filter((o) => o.op !== 'nop')
    // once it is made small, the others need the row or the sheet itself
    if (code === 'too-large') for (const o of doomed) {
      if (o.op === 'ins') this.left.add(o.n)
      else if (o.op === 'rins') for (const rid of o.rids) this.left.add(rowNode(o.sh, rid))
    }
    if (ops?.length && !doomed.length) return // it would refuse anything
    if (code !== 'too-large') {
      const now = Date.now(), last = this.lastKept.get(code)
      if (last !== undefined && Math.abs(now - last) < KEPT_NOTICE_MS) return
      this.lastKept.set(code, now)
    } else if (doomed.length) {
      const keys = new Set(doomed.map((o) => `${o.a}:${o.s}`))
      const nops: Op[] = doomed.map(({ a, s, l }) => ({ a, s, l, op: 'nop' }))
      this.log = [...this.log.filter((o) => !keys.has(`${o.a}:${o.s}`)), ...nops]
      this.logChanges++
      this.carries = true
      this.send({ t: 'ops', a: this.actor, ops: nops })
      if (!doomed.some((o) => o.a === this.actor)) return // another window's edit: that window says so
    }
    if (opts?.snapshot && code === 'too-large') {
      if (this.saidTooLarge) return
      this.saidTooLarge = true
    }
    this.emitNotice({ code, permanent: code === 'too-large', ops: doomed.length, ...(opts?.snapshot ? { snapshot: true } : {}) })
  }

  // --- snapshots (online catch-up + file-fork merge) ------------------------

  /**
   * THE snapshot builder: the relay upload (online.ts getSnapshot) and the fork
   * snap frame (shipSnapshot) both take theirs from here and nowhere else.
   *
   * A snapshot is readable by EVERY room-key holder, readers included, but the
   * live doc carries this device's whole collab block (owner / writer private
   * keys, invite material). So every never-synced top-level field leaves the
   * snapshot, unconditionally. mergeSnapshot reads only `sheets`, sheet/row
   * nodes and the doc keys that have a register (title and the measures /
   * names / assets / blobs maps), so a receiver loses nothing. Their doc-level
   * registers are dropped too, so a stripped value can never read as a delete.
   */
  snapshot(): { doc: DashDoc; state: SyncStateJSON } {
    // LOCAL_ONLY_DOC_KEYS is also the receive filter (crdt.ts), so send and receive match
    const doc = JSON.parse(JSON.stringify(this.store.doc)) as Record<string, unknown>
    for (const k of LOCAL_ONLY_DOC_KEYS) delete doc[k]
    const state = JSON.parse(JSON.stringify(this.state.toJSON())) as SyncStateJSON
    const docRegs = (state.regs as Record<string, Record<string, unknown>> | undefined)?.[DOC_NODE]
    if (docRegs)
      for (const key of Object.keys(docRegs))
        if (LOCAL_ONLY_DOC_KEYS.has(key.split('.')[0])) delete docRegs[key]
    this.addWaiting(state)
    return { doc: doc as unknown as DashDoc, state }
  }

  /** Edits that arrived and wait for an earlier one are part of what this copy holds. */
  private addWaiting(state: SyncStateJSON) {
    const wait = this.state.waiting()
    if (wait.length) state.wait = JSON.parse(JSON.stringify(wait)) as Op[]
  }

  /** The relay stored this, or replayed it. */
  held(f: Frame | { t: 'state'; doc: DashDoc; state: SyncStateJSON } | null) {
    if (!f) this.room = new RoomView()
    else if (f.t === 'ops') this.room.ops(f.ops)
    else if (f.t === 'state' && f.state?.v === SYNC_V) this.room.state(f.state, f.doc, true)
    else if (f.t === 'snap' && f.state?.v === SYNC_V) this.room.state(f.state, f.doc, true)
  }

  roomLacks(): boolean {
    const got = planPieces(this.state, this.store.doc, this.room)
    return got.plans.length > 0 || got.more || got.left.size > 0 || this.state.waiting().some((o) => !this.room.hasEdit(o))
  }

  /** The snapshot of a workbook too large for one frame, as frames that fit (parts.ts).
   *  `whole`: everything, and `mark`, which then covers every edit before them. */
  pieces(whole: boolean): { frames: Frame[]; mark?: { doc: DashDoc; state: SyncStateJSON }; left: number; more?: boolean } | null {
    const S = this.state, doc = this.store.doc
    whole &&= S.complete && !Object.keys(S.after).length
    let got = planPieces(S, doc, whole ? null : this.room)
    if (whole && got.left.size) { whole = false; got = planPieces(S, doc, this.room) } // only the room has it all
    this.left = got.left
    // Edits that wait here for another one are in no row or sheet yet.
    const wait = S.waiting().filter((o) => !this.room.hasEdit(o))
    const waiting = { t: 'snap', a: this.actor, doc: { docId: doc.docId, sheets: [] } as unknown as DashDoc, state: { ...emptyState(S, {}), wait } } as const
    return {
      frames: [...got.plans.map((plan) => ({
        t: 'snap', a: this.actor, pv: SYNC_V,
        stale: () => outdated(S, doc, plan),
        toJSON(this: SnapFrame) { const p = buildPiece(S, doc, plan); Object.assign(this, p); return { t: 'snap', a: this.a, pv: SYNC_V, ...(whole ? { w: 1 } : {}), ...p } },
      } as unknown as Frame)), ...(wait.length ? [{ ...waiting, pv: SYNC_V }] : [])],
      left: got.left.size,
      more: got.more,
      ...(whole ? { mark: { doc: { docId: doc.docId, sheets: [] } as unknown as DashDoc, state: emptyState(S, S.vv) } } : {}),
    }
  }

  applySnapshot(rdoc: DashDoc, rstate: SyncStateJSON) {
    if (!rstate || rstate.v !== SYNC_V) return // pre-v1 / foreign room snapshot
    this.applying = true
    try {
      const res = this.state.mergeSnapshot(this.store.doc, rdoc, rstate)
      if (res.changed) {
        this.carries = true // none of it is in the log
        this.afterRemoteChange()
      }
      this.tellArriving()
    } finally {
      this.applying = false
    }
  }

  /** re-announce (an online transport connected or reconnected) */
  hello() {
    this.broadcast({ t: 'hello', a: this.actor, vv: this.state.vv, p: this.presence() })
    if (this.forkPending) {
      // a rejoining offline fork: its contributions live in document values +
      // restored registers, not in ops — a state snapshot is how they travel.
      // That is a copy of the whole workbook, and every saved one is a fork: with
      // no relay it waits until another window is there to read it (touchPeer).
      if (!this.localOnly()) this.shipSnapshot()
    }
  }

  /**
   * Relay replay finished. The room has the (actor,seq) pairs in `seen`, and all of
   * an actor's up to `upTo`. What it lacks of our log is sent for persistence, which
   * covers ops minted before the transport connected. Returns whether it also lacks
   * what is NOT in our log: what a saved copy brought along (forkOwed), or edits this
   * copy only has as part of a state, from a snapshot or a file, and that a room made
   * anew, or restored from an older backup, has lost. Then the whole state is stored.
   */
  onRelayReady(seen: Set<string>, upTo: Record<string, number> = {}): boolean {
    const lacks = (a: string, s: number) => s > (upTo[a] ?? 0) && !seen.has(`${a}:${s}`)
    const missing = this.log.filter((o) => lacks(o.a, o.s) || this.unstored.has(`${o.a}:${o.s}`))
    for (const o of missing) this.unstored.add(`${o.a}:${o.s}`)
    if (missing.length) this.send({ t: 'ops', a: this.actor, ops: missing })
    if (!this.forkOwed && !this.forkTooLarge) {
      const sent = new Set(missing.map((o) => `${o.a}:${o.s}`))
      const gone = (a: string, s: number) => lacks(a, s) && !sent.has(`${a}:${s}`)
      const some = ([a, n]: [string, number]) => { for (let s = (upTo[a] ?? 0) + 1; s <= n; s++) if (gone(a, s)) return true; return false }
      if (Object.entries(this.state.vv).some(some) || this.state.waiting().some((o) => gone(o.a, o.s))) this.forkOwed = ++this.forkCount
    }
    this.forkPending = false
    return this.forkOwed !== 0
  }

  /**
   * Stamp the CRDT state into doc.collab.sync so the SAVED file can rejoin as
   * a true fork later. Called before every write (saving.ts stampSync).
   *
   * The state is O(edits), and it rides inside the FILE. Past the budget it is
   * written in runs (packed.ts), which makes a filled column or a paste a few
   * hundred bytes. Past the second budget it is left out: the copy then rejoins as
   * a fresh adopt, and what is edited in it does not merge with the other copies.
   * The person is told, now and when the file is opened again. A workbook that will
   * not open is a worse outcome.
   */
  stampInto(doc: DashDoc, budget = SYNC_STAMP_BUDGET, packedBudget = SYNC_PACKED_BUDGET) {
    const c = doc.collab as CollabBlock | undefined
    // Always, also with sharing off: an edit saved without a state can never be merged.
    if (!c) return
    const state = this.state.toFile()
    this.addWaiting(state)
    if (JSON.stringify(state).length <= budget) { c.sync = state; return }
    const packed = packState(state)
    const bytes = JSON.stringify(packed).length
    if (bytes <= packedBudget) { c.sync = packed; return }
    c.sync = { v: 'left-out' }
    console.warn(`[bento-sync] sync state is ${(bytes / 1024 / 1024).toFixed(1)} MB — not stamped into the file`)
    if (this.toldHistory || !serverOf(c.room) || !copyCanWrite(c)) return
    this.toldHistory = true
    this.emitNotice({ code: 'history-not-saved', permanent: true, ops: 0 })
  }
  private toldHistory = false

  // --- plumbing -------------------------------------------------------------

  private send(frame: Frame, to?: 'join' | 'need' | 'new') {
    const stamped = { ...frame, pv: SYNC_V }
    for (const tr of this.transports) {
      // Ops are sent from inside `store.commit`, BEFORE the document changes,
      // so a throw here (a frame too big to post) lost the user's own edit. The
      // ops stay in the log, and a peer that notices the gap asks for them.
      try { tr.send(stamped, to) } catch (e) { console.warn(`[bento-sync] ${tr.kind} send failed`, e) }
    }
  }

  private broadcast(frame: Frame) {
    this.send(frame)
  }
}

/**
 * How much sync state may ride inside the file. The whole columnar encoding
 * exists to keep a workbook small (4.8 bytes/cell); a sync blob that dwarfs it
 * would make the format pay for a feature the file does not need to open.
 */
export const SYNC_STAMP_BUDGET = 2 * 1024 * 1024
/** In runs: some 400,000 cells that were each edited on their own, or millions that
 *  were filled or pasted. */
export const SYNC_PACKED_BUDGET = 8 * 1024 * 1024
