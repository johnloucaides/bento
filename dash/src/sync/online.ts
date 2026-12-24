// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento-sync online for dash: how a workbook's sharing state meets the relay.
//
// The transport itself is the kernel's (kernel/src/sync/online.ts), and so are the
// credentials it uses. dash had a port of it, from when that code still lived in
// slides; the port missed what the original learned afterwards (one edit frame at a
// time, an answer awaited, large snapshots in pieces), and each of those was an edit
// lost here. The transport passes ops and documents along without reading them, so
// dash's own shapes go through it as they are.

import type { Store } from '../store.ts'
import type { DashDoc } from '../model.ts'
import type { Op, SyncStateJSON } from './crdt.ts'
import type { PackedState } from './packed.ts'
import type { Frame, RefusalCode, SyncSession, Transport } from './session.ts'
import { offlineEnabled } from '../../../kernel/src/update.ts'
import { cancelMove, dropServer as dropServerOn, moveServer, serverOf, type ServerPort } from '../../../kernel/src/sync/server.ts'
import { carryThroughRotation, collabForReader, collabForInvite } from '../../../kernel/src/docfields.ts'
import { OnlineTransport as KernelTransport, mintCollab, mintInvite, type AuthSpec, type CollabInvite } from '../../../kernel/src/sync/online.ts'

export { DEFAULT_SYNC_HOST, mintRoomKey, importSignKey, signFrame, signWith, signText, mintInvite, deviceIdentity, mintCollab, syncHost } from '../../../kernel/src/sync/online.ts'
export type { AuthSpec, CollabCreds, CollabInvite, OnlineStatus } from '../../../kernel/src/sync/online.ts'

/** What the transport asks of the session, in dash's types. */
type Held = Frame | { t: 'state'; doc: DashDoc; state: SyncStateJSON } | null
export interface TransportHooks {
  onSnap: (doc: DashDoc, state: SyncStateJSON) => void
  getSnapshot: () => { doc: DashDoc; state: SyncStateJSON }
  getPieces?: (whole: boolean) => { frames: Frame[]; mark?: { doc: DashDoc; state: SyncStateJSON }; left: number; more?: boolean } | null
  onOpen: () => void
  onStored?: (ops: Op[]) => void
  onHeld?: (frame: Held) => void
  onSnapshot?: () => (tooLarge?: boolean) => void
  roomLacks?: () => boolean
  onReady: (seen: Set<string>, seq: number, upTo: Record<string, number>, anew: boolean) => boolean
  onRefused?: (code: RefusalCode, ops: Op[] | null, opts?: { snapshot?: boolean }) => void
}
/** One place, so that a test wires what the app does. */
export const sessionHooks = (session: SyncSession): TransportHooks => ({
  onSnap: (doc, state) => session.applySnapshot(doc, state),
  getSnapshot: () => session.snapshot(),
  getPieces: (whole) => session.pieces(whole),
  onOpen: () => session.hello(),
  onReady: (seen, _q, upTo) => session.onRelayReady(seen, upTo),
  onStored: (ops) => session.stored(ops),
  onHeld: (f) => session.held(f),
  onSnapshot: () => session.snapshotCovers(),
  roomLacks: () => session.roomLacks(),
  onRefused: (code, ops, opts) => session.refused(code, ops, opts),
})
export type OnlineTransport = KernelTransport & Transport
export const OnlineTransport = KernelTransport as unknown as
  new (room: string, keyB64: string, docId: string, onFrame: (f: Frame) => void, hooks: TransportHooks, auth?: AuthSpec) => OnlineTransport

/**
 * The `collab` block as this app writes it. dash's model.ts types the field as
 * `unknown` on purpose (it is credentials, not document content), so the shape
 * lives here — where the code that reads it lives.
 */
export interface CollabBlock {
  room: string
  key: string
  on?: boolean
  v?: number
  owner?: string
  ownerPriv?: string
  invite?: CollabInvite
  /** legacy 1.0.2-era shared writer key */
  writerPub?: string
  writerPriv?: string
  /**
   * What this COPY may do. Absent or 'writer' = it writes; 'reader' = a live
   * viewer; 'audience' = a live-SHOW member (kernel sync, #454) whose transport
   * is receive-only. Typed to the kernel's own union — it was narrower here,
   * which is how a role the kernel can hand us came to be read as a writer.
   * See `copyCanWrite`.
   */
  role?: 'writer' | 'reader' | 'audience'
  /** the edit history, in runs when it is large, or that it was too large for the file */
  sync?: SyncStateJSON | PackedState | { v: 'left-out' }
}

/**
 * May THIS COPY write to its room?
 *
 * An ALLOWLIST, failing closed. Both gates used to ask `role !== 'reader'`,
 * which says yes to every role invented after it — so an 'audience' copy
 * offered its owner-signed show ticket as WRITE auth and called itself an
 * Editor in presence. A future role that can write will show as view-only
 * until this learns about it: visible and harmless. The old shape's failure
 * was invisible and wrong. Absent means writer because every file older than
 * the role field is one. Same rule as type's `copyCanWrite` (#588).
 */
export function copyCanWrite(collab: CollabBlock | undefined): boolean {
  if (!collab) return false
  return collab.role === undefined || collab.role === 'writer'
}

export const collabOf = (doc: DashDoc): CollabBlock | undefined =>
  (doc.collab as CollabBlock | undefined) ?? undefined

// --- share/join glue --------------------------------------------------------

let active: OnlineTransport | null = null

export function onlineTransport(): OnlineTransport | null {
  return active
}

/** inert stand-in when a re-keyed document has no collab config */
class NullTransport implements Transport {
  readonly kind = 'off'
  send() {}
  close() {}
}

/** does this document want its relay connected? (absent `on` = true). Never
 *  without a server. */
export function sharingOn(store: Store): boolean {
  const c = collabOf(store.doc)
  return !!serverOf(c?.room) && !!c!.key && c!.on !== false
}

/** how this copy proves itself to the relay; none for one that cannot write */
function authOf(collab: CollabBlock, docId: string): AuthSpec | undefined {
  if (!copyCanWrite(collab)) return undefined
  if (collab.v === 2 && collab.owner && collab.ownerPriv) return { kind: 'direct', pub: collab.owner, priv: collab.ownerPriv }
  if (collab.v === 2 && collab.owner && collab.invite) return { kind: 'chain', owner: collab.owner, invite: collab.invite, docId }
  return collab.writerPub ? { kind: 'direct', pub: collab.writerPub, priv: collab.writerPriv } : undefined
}

/** connect the session to the relay in doc.collab (no-op unless sharing is on) */
export function joinFromDoc(session: SyncSession, store: Store): OnlineTransport | null {
  if (offlineEnabled()) return null // the hard no-network switch wins over everything
  if (active) return active
  if (!sharingOn(store)) return null
  session.addTransport((docId, onFrame) => {
    // re-invoked whenever the session re-keys (doc replaced): consult the
    // CURRENT document — its collab config may differ or be off
    const collab = collabOf(store.doc)
    if (!collab || !sharingOn(store) || store.doc.docId !== docId) {
      active = null
      return new NullTransport()
    }
    active?.close()
    active = new OnlineTransport(collab.room, collab.key, docId, onFrame, sessionHooks(session), authOf(collab, docId))
    return active
  })
  return active
}

/** flip sharing on and connect — the "Start live session" action. Credentials
 *  already exist (minted at creation); this only arms them. With no server
 *  there is nothing to connect to: null, and nothing changes. */
export async function startSharing(session: SyncSession, store: Store): Promise<OnlineTransport | null> {
  if (offlineEnabled()) return null
  if (active) return active
  const doc = store.doc as DashDoc & { collab?: CollabBlock }
  if (!doc.collab) doc.collab = await mintCollab()
  if (!serverOf(doc.collab.room)) return null
  const was = doc.collab.on
  doc.collab.on = true
  // the file has to learn it is shared, or a copy saved from it never joins
  if (was !== true) store.markUnsaved()
  session.enableSharing()
  return joinFromDoc(session, store)
}

/**
 * Offline-mode disconnect: drop the relay WITHOUT touching doc.collab.on — the
 * document's sharing intent is unchanged; this viewer just will not network.
 */
export function disconnectOnline(session: SyncSession) {
  cancelMove()
  if (active) {
    session.removeTransport(active)
    active = null
  }
}

/** flip sharing off and disconnect. Credentials stay — copies saved during the
 *  session can rejoin if sharing is turned back on. */
export function stopSharing(session: SyncSession, store: Store) {
  cancelMove()
  if (active) {
    session.removeTransport(active)
    active = null
  }
  const c = collabOf(store.doc)
  if (c && c.on !== false) { c.on = false; store.markUnsaved() }
}

/** Does a sync server answer for `room`? The kernel's probe, on this transport. */
function probe(store: Store, room: string, signal: AbortSignal): Promise<boolean> {
  const collab = collabOf(store.doc)
  if (offlineEnabled() || !collab?.key || signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const done = (answered: boolean) => { tr.close(); resolve(answered) }
    const tr = new OnlineTransport(room, collab.key!, store.doc.docId, () => {}, {
      onSnap: () => {}, getSnapshot: () => { throw new Error('a probe has nothing to send') }, onOpen: () => {},
      onReady: () => { done(true); return false },
    }, authOf(collab, store.doc.docId))
    tr.skipHistory()
    signal.addEventListener('abort', () => done(false), { once: true })
  })
}

const serverPort = (session: SyncSession, store: Store): ServerPort => ({
  docId: () => store.doc.docId,
  collab: () => collabOf(store.doc),
  ensure: async () => {
    if (store.doc.collab) return
    const creds = await mintCollab('')
    if (!store.doc.collab) { store.doc.collab = creds; store.markUnsaved() }
  },
  change: (fn) => { fn(); store.markUnsaved() },
  disconnect: () => disconnectOnline(session),
  join: () => { session.enableSharing(); session.rejoinAsFork(); joinFromDoc(session, store) },
  probe: (room, signal) => probe(store, room, signal),
})

/** Move this copy to another server and go live there, once that server has
 *  answered (kernel sync/server.ts). */
export const setServer = (session: SyncSession, store: Store, server: string, waitMs?: number) =>
  moveServer(serverPort(session, store), server, waitMs)

/** Take the server away from this copy. */
export const dropServer = (session: SyncSession, store: Store) => dropServerOn(serverPort(session, store))

/** revocation: mint a fresh room + key, on the server the workbook already uses. Every previously sent copy loses
 *  access; only copies saved AFTER this can join future sessions. */
export async function rotateKeys(session: SyncSession, store: Store) {
  stopSharing(session, store)
  const room = collabOf(store.doc)?.room
  const fresh = await mintCollab(room ? serverOf(room) : undefined)
  const doc = store.doc as DashDoc & { collab?: CollabBlock }
  // fresh keys = the revocation; carry the rotate-survivors (sync, links) from
  // the old block (kernel/src/docfields.ts COLLAB_ROTATE_KEEP)
  doc.collab = carryThroughRotation(fresh, doc.collab)
  session.state.untracked = false // copies made before this are cut off anyway
  // revocation is only real once the FILE holds the new keys
  store.markUnsaved()
}

/** Save-a-copy helpers, via the kernel ALLOWLIST (kernel/src/docfields.ts): a copy
 *  keeps only what is on the list, so a new field — private or not — fails CLOSED.
 *  A reader keeps the READ key and loses every private half AND the sync stamp
 *  (a reader does not contribute), so the relay drops its writes. */
export function readerCopy(collab: CollabBlock): CollabBlock {
  return collabForReader(collab) as unknown as CollabBlock
}

/** An invite copy: the owner's private half stays home; a FRESH owner-signed
 *  invite travels and the top-level role comes from it. Each device that opens it
 *  mints its own member key. The allowlist drops any legacy writer key too. */
export async function inviteCopy(collab: CollabBlock): Promise<CollabBlock | null> {
  // A non-owner holds no key to root the chain in — and returning the SOURCE
  // block would leak writerPriv, sync, an old invite and any other field. Refuse,
  // as spaces does, rather than hand back an un-projected copy.
  if (!collab.ownerPriv) return null
  const invite = await mintInvite(collab.ownerPriv)
  return collabForInvite(collab, invite) as unknown as CollabBlock
}
