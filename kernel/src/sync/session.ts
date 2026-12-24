// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento-sync session — the bridge between the CRDT engine (crdt.ts) and the
// running editor. Owns: the differ hook on the store, transports (same-machine
// BroadcastChannel always; an online relay transport can be added), presence,
// and peer catch-up. See docs/collab-design.md.
//
// Wire protocol (one JSON frame per message; E2EE happens inside the online
// transport — this layer never knows):
//   {t:'hello', a, vv, p}    join/announce — receivers reply hello + missing ops
//   {t:'ops',   a, ops}      op batch
//   {t:'need',  a, vv}       gap catch-up request (receivers send missing ops)
//   {t:'p',     a, p}        presence heartbeat   {t:'bye', a}  leave
//   {t:'idq',   a, to, h}    ask `to` for its identity proof `h` (idproof.ts)
// hello and p may carry kp (keyproof.ts) and idk/idh/ik/idp (idproof.ts),
// beside `p`, never inside it.
//
// The differ is the whole integration: every local mutation already flows
// through store.commit/touch → 'doc' event → (debounced) diff against the
// session's shadow → ops out. Remote ops apply surgically by id and re-emit
// the same store events the editor already listens to. Zero editor rewrites.

import {
  SyncEngine,
  SYNC_V,
  isOp,
  BLOB_INLINE_MAX,
  DOC_NODE,
  goesAsBlob,
  keyEl,
  keySlide,
  type BlobRef,
  type CollabCreds,
  type Op,
  type SyncDoc,
  type SyncStateJSON,
} from './crdt.ts'

// Re-exported: these are DOCUMENT-FORMAT types and live with the engine, but
// every consumer meets them through the session.
export type { BlobRef, CollabCreds, SyncDoc }
import { RoomView, splitSnapshot } from './parts.ts'
import { OP_BYTES, utf8 } from './size.ts'
import { putBlob, getBlob, hasBlob, blobKey, dataUriToBytes, bytesToDataUri, encodedSize, MAX_BLOB, type PutResult } from './blobs.ts'
import { mintCollab, cachedMemberPub, cachedMemberIdentity, importSignKey } from './online.ts'
import { KeyProofs, signProof, roomIdOf, type KeyProof } from './keyproof.ts'
import { IdProofs, proofHash, idNonce, idProveText, ID_PROOF_REFRESH_MS, type IdKeyProof } from './idproof.ts'
import type { IdentityAgent, IdentityProof, PublicIdentity, ResolvedIdentity } from '../identity.ts'
import { lsGet, lsJson } from '../storage.ts'
import { copy } from '../documentvalue.ts'

/**
 * The store the session drives, reduced to what it actually touches.
 *
 * Every app already has this: bento/slides' Store satisfies it as written.
 * Stated structurally rather than imported so the kernel does not reach into
 * an app — kernel/README.md's rule.
 */
export interface HostStore {
  doc: SyncDoc
  readOnly?: boolean
  on(event: string, fn: () => void): unknown
  emit(event: string): void
  commit(fn: () => void): void
  /** The same for what the session writes for itself, not a person: no undo
   *  step. A store without it gets `commit`. */
  record?(fn: () => void): void
  setDirty(v: boolean): void
}

/**
 * The app-shaped decisions the session cannot make for itself.
 *
 * This is deliberately SMALL. Of 727 lines, five places knew what a slide was:
 * repairing an emptied document, clamping the current position, pruning a
 * selection of ids that no longer exist, saying where this person is for
 * presence, and recognising embedded media in a refused batch. Everything else
 * — the differ, the shadow, catch-up, gap recovery, blobs, the fork snapshot
 * exchange — was already generic and moved unchanged.
 *
 * A word processor answers all five differently: "empty" is a document with no
 * blocks, "where you are" is a block and a caret rather than a slide and a
 * selection.
 */
export interface SyncHost {
  readonly store: HostStore
  /**
   * Repair the document after a remote change — an emptied container, say.
   * Return true if it mutated the doc.
   *
   * THE REPAIR DOES NOT CONVERGE BY ITSELF. Returning true makes the session
   * mint the change as an ordinary local op, and an op is all it is: two
   * replicas that heal concurrently mint TWO nodes and the CRDT faithfully
   * keeps both. Nothing here deduplicates them.
   *
   * So any id the repair creates MUST be derived from stable document data —
   * `docId`, or the content — and never freshly generated, so that concurrent
   * healers produce the SAME node and the merge collapses it. bento/slides
   * gets away with a random id because a spare blank slide is visible and
   * harmless; a spare page in a space is a phantom in the sidebar, and a spare
   * paragraph is one somebody has to notice and delete.
   *
   * This comment previously said the session "mints the repair as a local op
   * so every replica converges on one healer's version", which reads as though
   * convergence were handled for you. It is not, and that belief is exactly
   * what produces a random-id heal. (Caught by the bento/spaces session, which
   * hit the race while writing its own adapter.)
   */
  heal(): boolean
  /**
   * Snapshot per-tab view state BEFORE a remote change is applied. Optional:
   * a shape whose view survives any edit does not need one.
   *
   * It exists because clamping after the fact is not enough. Keeping the user
   * on the same slide when someone else deletes a different one requires
   * knowing which slide they were on by IDENTITY, and after the apply that
   * information is gone — the index now points at whatever moved into the gap.
   * bento/slides fixed exactly this upstream (#262) and the fix is unavailable
   * to a post-hoc clamp.
   */
  captureView?(): unknown
  /**
   * Reconcile per-tab view state (current position, selection) with a document
   * that changed underneath it, given whatever `captureView` returned. Return
   * true if the SELECTION changed, which is the only part the session has to
   * announce.
   */
  clampView(view?: unknown): boolean
  /** Where this replica is, for presence. */
  presence(): { at: string; sel: string[] }
  /**
   * Store events fired after EVERY remote change.
   *
   * Was hard-coded to `'doc'`, which is what bento/slides calls "something in
   * the document changed, repaint". It is not universal: in bento/spaces the
   * same name is the DIRTY/STATUS signal and repainting goes through 'tree'
   * and 'page', so emitting it for a remote op would label a colleague's edit
   * "Edited" in this user's chrome. Which events a remote change should raise
   * is the app's to say — the kernel knowing one app's vocabulary is exactly
   * what this seam exists to stop.
   *
   * (Raised by the bento/spaces session reviewing this interface. The kernel
   * had shipped its own app's habit as a default.)
   */
  readonly changeEvents: readonly string[]
  /** Extra events a STRUCTURAL remote change needs, on top of changeEvents. */
  readonly structureEvents: readonly string[]
  /** Events that should push a fresh presence frame when the app emits them. */
  readonly presenceEvents: readonly string[]
  /** Structural probe: does this refused batch carry embedded media? */
  carriesMedia(ops: Op[]): boolean
  /**
   * The engine BOUND to this app's document shape.
   *
   * Passed as the class, not an instance, because the session constructs one
   * per attach and restores one from saved state — and `fromJSON` on a bound
   * subclass returns that subclass (pinned by scripts/test-sync-shape.ts).
   * A session that built a bare `SyncEngine` here would silently hold slides'
   * shape for every app.
   */
  readonly engine: {
    new (actor: string): SyncEngine
    fromJSON(actor: string, json: SyncStateJSON): SyncEngine
  }
}

export interface PresenceInfo {
  name: string
  color: string
  /**
   * WHERE THIS PERSON IS — a slide id in bento/slides, a page id in
   * bento/spaces, a block id in bento/type.
   *
   * The NAME is wrong for three of the four apps and is kept anyway, because
   * it is on the wire: deployed clients read this field, and the relay stores
   * frames containing it. Renaming it to `at` would fork presence between
   * versions for no user-visible gain — a live session would show colleagues
   * as nowhere. The app-side name IS `at` (SyncHost.presence returns `{at,
   * sel}`), so the honest name is used everywhere it costs nothing, and the
   * frozen one only where it is load-bearing.
   */
  slide: string
  /** selected element ids */
  sel: string[]
  /** element id currently being text-edited (in-text presence) */
  editing?: string
  /** v2 fine-grained: the key this copy signs with, as received: ask
   *  SyncSession.keyProven(actor, pub) before treating it as this peer's key. */
  pub?: string
  /** capability of this copy, derived by the SENDER from its collab material.
   *  A claim as received; nothing in the kernel derives anything from it. */
  role?: 'owner' | 'editor' | 'viewer'
  /** the tab is backgrounded (document.hidden) — the UI can dim the avatar
   *  instead of treating a throttled beat as a departure. Presence only; never
   *  in the document. Absent = present/unknown. */
  away?: boolean
}

export interface Peer extends PresenceInfo {
  actor: string
  at: number
}

/** identity in presence (idproof.ts): top-level, never inside `p` */
interface IdFrameFields { idk?: string; idh?: string; ik?: IdKeyProof; idp?: IdentityProof }
interface HelloFrame extends IdFrameFields { t: 'hello'; a: string; vv: Record<string, number>; p: PresenceInfo; kp?: KeyProof }
interface OpsFrame { t: 'ops'; a: string; ops: Op[] }
interface NeedFrame { t: 'need'; a: string; vv: Record<string, number> }
interface PresFrame extends IdFrameFields { t: 'p'; a: string; p: PresenceInfo; kp?: KeyProof }
/** ask `to` for the identity proof whose hash is `h` */
interface IdqFrame { t: 'idq'; a: string; to: string; h: string }
interface ByeFrame { t: 'bye'; a: string }
/** state-based fork merge: a rejoining offline-edited copy announces itself */
interface SnapFrame {
  t: 'snap'
  a: string
  doc: SyncDoc
  state: SyncStateJSON
}
/** Pictures too large for an op, between the windows of one browser. The relay's
 *  blob store carries them to everyone else, and without a relay these windows had
 *  only the reference. `have`: these are here. `want`: send me these. `put`: the
 *  bytes. Never sent to a relay; older windows ignore it. */
interface MediaFrame {
  t: 'media'
  a: string
  to?: string
  have?: string[]
  want?: string[]
  put?: Record<string, string>
}
/** every frame is stamped with the sync protocol version (`pv: SYNC_V`) by
 * send(); frames without the current pv (old builds, stale relay logs from
 * the bare-id era) are dropped in onFrame — their keys don't interoperate */
export type Frame = (HelloFrame | OpsFrame | NeedFrame | PresFrame | ByeFrame | SnapFrame | IdqFrame | MediaFrame) & {
  pv?: number
}

export interface Transport {
  readonly kind: string
  /** `to`: who asked, when this answers a request (see OnlineTransport.send) */
  send(frame: Frame, to?: 'join' | 'need'): void
  close(): void
  /** the room has not got all of this copy's snapshot yet */
  readonly owes?: boolean
  /** and is sending it: closing now leaves the others with a part */
  readonly sending?: boolean
  // ——— broadcast (the online transport only; BroadcastChannel has no show) ———
  /** resolves once the socket may write (proven, or an older/relay reader) */
  writeReady?(): Promise<void>
  /** true when this is a receive-only audience socket */
  readonly audience?: boolean
  /** import (or clear, with null) the per-show key Ke */
  setShowKey?(rawB64: string | null): Promise<void>
  /** an op batch to the audience, sealed under Ke */
  sendAud?(ops: Op[]): void | Promise<void>
  /** the whole projected document to the audience, under Ke */
  sendAudSnap?(doc: SyncDoc, state: SyncStateJSON): void | Promise<void>
  /** a control verb: live/end (signed literal) or nav/black/laser (under Ke) */
  sendVerb?(kind: 'live' | 'end' | 'nav' | 'black' | 'laser', payload?: unknown): void | Promise<void>
}

/** What a broadcast surfaces to the app. The audience acts on `verb` and
 *  `closed`; the presenter on `checkpoint` (send a fresh audsnap — the session
 *  does that for you) and `count`. */
export type ShowEvent =
  | { t: 'verb'; kind: 'nav' | 'black' | 'laser'; payload: unknown }
  | { t: 'closed'; code: number }
  | { t: 'checkpoint' }
  | { t: 'count'; n: number }

/** The presenter's control surface, live only while a show is on. Every call
 *  is a no-op before the socket is proven — startShow awaits that first. */
export interface ShowVerbs {
  nav(payload: unknown): void
  black(payload: unknown): void
  laser(payload: unknown): void
}

/** What the app injects to run a show. The kernel never learns the app's field
 *  names: `projectOp` decides which ops an audience may see, `snapshot` returns
 *  the ALREADY-PROJECTED document. Both are the app's (slides/src/audience.ts). */
export interface ShowConfig {
  /** raw AES-GCM show key Ke, base64url */
  showKey: string
  /** null = this op is not for the audience (dropped from the aud stream) */
  projectOp(op: Op): Op | null
  /** the projected document ONLY. The session builds the sync state itself
   *  (freshAudState) — an adopt of this doc, so no stash or text history leaks
   *  past the projection. The app must NOT supply a state; there is nowhere it
   *  could get a safe one. */
  snapshot(): { doc: SyncDoc }
}

/**
 * Why the relay refused a frame (`{ctl:'refused', code, …}` — see
 * server/sync-worker). Everything but 'rate-limited' is PERMANENT for the
 * frame that drew it: retrying can only reproduce the refusal.
 */
export type RefusalCode = 'too-large' | 'storage-failed' | 'room-full' | 'rate-limited'

/**
 * Something the user deserves to know about the live session. The transport
 * detects it, the session records the consequence, the editor renders the
 * sentence (t() must run at display time, so no text crosses this boundary).
 */
export interface SyncNotice {
  /** 'picture-…': a picture that the relay will not store. It is only in this copy. */
  code: RefusalCode | 'picture-too-large' | 'picture-room-full'
  /** true = the change will never reach collaborators (too large); false = kept, and sent again */
  permanent: boolean
  /** how many ops were abandoned (0 when the refused frame wasn't ours to name) */
  ops: number
  /** the abandoned ops carried embedded media — lets the UI say "that image" */
  media?: boolean
  /** the refused frame was a whole-deck SNAPSHOT, not a single change (the relay
   *  could not attribute it to any op of ours). Lets the UI say "this deck is too
   *  large to share" rather than "that change is too large". `ops` is 0 here. */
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
 * Actor id: fresh per SESSION INSTANCE, deliberately — a reloaded tab is a
 * new replica with empty CRDT state, and the engine skips "own" ops on
 * apply, so reusing an id would make relay replay of the previous
 * incarnation's ops a no-op. Random ids sidestep the whole class.
 */
function tabActor(): string {
  return Math.random().toString(36).slice(2, 10)
}

/** The same catch-up is neither asked for nor answered again this soon. Without
 *  this, one op whose gap never closes kept two copies answering each other. */
const NEED_REPEAT_MS = 30_000
/** A refusal that keeps the edit is told at most this often (as the transport
 *  does for a rate limit). */
const KEPT_NOTICE_MS = 60_000
const DIFF_DEBOUNCE_MS = 90
/** What leaves in a frame, apart from the document and the state it was read from. */
const copyOf = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const HEARTBEAT_MS = 5000
/** JSON bytes in one piece of a snapshot: with encryption, one ordinary edit frame. */
const PIECE_BYTES = 350_000
// The TTL must clear the worst LEGITIMATE beat interval, not a multiple of the
// ideal one. A browser throttles a backgrounded tab's timers hard — Chrome to
// about once a MINUTE after a few minutes hidden, Safari sooner — so a
// collaborator whose tab is in the background still beats, just every ~60 s. At
// 13 s (2.6× the 5 s ideal) the sweep dropped them between throttled beats and
// the next beat re-added them: everyone saw that person leave and rejoin once a
// minute. 75 s clears the 60 s throttle with margin. A real departure is still
// gone within 75 s (and instantly on `bye`); backgrounded peers also send
// `away` so the UI can dim rather than wait.
const PEER_TTL_MS = 75000
/** Blob offload backoff for one asset after a failed upload: 5 s, doubling,
 *  capped at 5 min. Without it every edit re-sent a failing upload. */
const OFFLOAD_HOLD_MS = 5000
const OFFLOAD_HOLD_MAX_MS = 5 * 60_000
/** How long an offload pass waits for the socket's `ready` (write ticket). */
const OFFLOAD_READY_WAIT_MS = 10_000
/** One upload's ceiling before it is aborted (see offloadPass). */
const OFFLOAD_PUT_TIMEOUT_MS = 120_000
type BlobCredsT = { base: string; room: string; tok: string; rawKey: Uint8Array }

/** The room on its server. A document that moves keeps its room id, so the id
 *  alone would say the new server had already been asked about its pictures. */
const roomAt = (c: BlobCredsT): string => `${c.base}/${c.room}`

/** Offload once the inline assets TOTAL runs past this, even if no single one is
 *  over BLOB_INLINE_MAX — the "fifty 50 KB icons" deck whose sum overflows a
 *  frame. Below the relay MAX_FRAME with room for the document and its state. */
const INLINE_TOTAL_MAX = 256 * 1024

/**
 * Which inline assets to offload to blobs. Pure, so it is tested without a relay
 * (session.offloadAssets does the upload). Two rules:
 *   · per-asset  — anything over `inlineMax` (too big to ride in an op);
 *   · cumulative — when the inline TOTAL is over `totalMax`, the LARGEST inline
 *     assets, biggest first, until the remaining inline bytes are back under it.
 * `offloadable` is false for a raw-SVG asset (not a data: URI) — it stays inline
 * because there is nothing to blob; it still counts toward the total.
 */
export function assetsToOffload(
  entries: Array<{ key: string; len: number; offloadable: boolean }>,
  inlineMax: number,
  totalMax: number,
): Set<string> {
  const picks = new Set<string>()
  let total = 0
  for (const e of entries) total += e.len
  for (const e of entries) if (e.offloadable && e.len > inlineMax) picks.add(e.key)
  if (total > totalMax) {
    let rem = total
    for (const e of entries) if (picks.has(e.key)) rem -= e.len
    for (const e of entries.filter((e) => !picks.has(e.key) && e.offloadable).sort((a, b) => b.len - a.len)) {
      if (rem <= totalMax) break
      picks.add(e.key)
      rem -= e.len
    }
  }
  return picks
}

export class SyncSession {
  readonly actor: string
  state!: SyncEngine
  private shadow!: SyncDoc
  private docId = ''
  private log: Op[] = []
  private logChanges = 0 // up by one or more at every change to log: its length can repeat
  private transports: Transport[] = []
  private peersMap = new Map<string, Peer>()
  /** presence key proof: per-actor verification state (keyproof.ts) */
  private proofs = new KeyProofs()
  /** bumped per document, so a beat judged for the previous one is discarded */
  private proofGen = 0
  /** outgoing presence, in order, behind any proof still being signed */
  private presQueue: Promise<void> = Promise.resolve()
  private presPending = 0
  /** the last proof timestamp this actor sent; strictly increasing */
  private lastProofT = 0
  private signKeys = new Map<string, Promise<CryptoKey | null>>()
  /** identity proofs peers carry in presence: per-actor verification state (idproof.ts) */
  private ids = new IdProofs()
  /** this copy's own identity, set only from whoami in THIS open (useIdentity) */
  private idSelf: { agent: IdentityAgent; pub: string; proof: IdentityProof; hash: string; account: string } | null = null
  /** bumped whenever idSelf is set or cleared, so a stale whoami or signature is discarded */
  private idGen = 0
  /** the current possession proof for idSelf */
  private idIk: { t: number; g: string; room: string; hash: string } | null = null
  /** after a refused or failed signature, no new one is asked for before this */
  private idRetryAt = 0
  /** the next presence frame carries the proof itself (it changed, or was asked for) */
  private idSendFull = false
  private idLastAnswer = 0
  private idAnswerTimer: ReturnType<typeof setTimeout> | null = null
  private applying = false
  private diffTimer: number | null = null
  private heartbeat: number | null = null
  private peerListeners = new Set<() => void>()
  private noticeListeners = new Set<(n: SyncNotice) => void>()
  private editingEl: string | undefined
  /** extra transports (the online relay) get plugged in here */
  private makeExtraTransports: Array<(docId: string, onFrame: (f: Frame) => void) => Transport> = []

  private readonly host: SyncHost
  /** the app's store — every call site below predates the host and still reads
   *  `this.store`, which is exactly the point: the move changed the seam, not
   *  the session's logic */
  private get store(): HostStore { return this.host.store }

  constructor(host: SyncHost) {
    this.host = host
    const store = host.store
    this.actor = tabActor()
    this.attach()
    store.on('doc', () => this.onLocalChange())
    for (const ev of host.presenceEvents) store.on(ev, () => this.pushPresence())
    window.addEventListener('beforeunload', (e) => {
      if (this.transports.some((tr) => tr.sending)) { e.preventDefault(); e.returnValue = '' }
      this.broadcast({ t: 'bye', a: this.actor })
    })
    // A backgrounded tab's heartbeat is throttled to ~once a minute, so beat the
    // instant it changes visibility: on return the peer refreshes before the TTL
    // could sweep it, and on leaving it carries `away` so peers dim promptly.
    // visibilitychange fires unthrottled in both directions.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => this.pushPresence())
    }
  }

  // --- lifecycle -----------------------------------------------------------

  /** the snapshot of a restored fork goes out when somebody asks (see hello) */
  private snapDue = false
  /** a restored offline fork still owes the people here its snapshot */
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

  /** For the state as it is now: what to call when it is stored, or is too large to be. */
  snapshotCovers(): (tooLarge?: boolean) => void {
    const owed = this.forkOwed
    return (tooLarge = false) => {
      if (tooLarge) this.forkTooLarge = true
      if (this.forkOwed === owed) this.forkOwed = 0
    }
  }

  /**
   * This replica carries offline-fork contributions that live only in its doc
   * VALUES + restored registers, never as replayable log ops. `forkPending`
   * drives the ONE broadcast at our own hello and is cleared once the relay is
   * joined; this stays set for the session, because a peer that
   * joins LATER still can't learn those contributions from the log. Online late
   * joiners recover from the relay's server snapshot, but a same-machine tab
   * joins over BroadcastChannel, which has no replay — so we re-snap each new
   * peer while this holds (see onFrame 'hello').
   */
  private carriesForkState = false

  /** the loaded doc arrived carrying collab creds (was saved/shared) */
  private bornWithCollab = false
  /** the user opted in this session (saved, or hit "Start live session") */
  private explicitShare = false

  /** Should this doc auto-connect to the relay on open? See attach(). */
  shareEligible(): boolean {
    return this.bornWithCollab || this.explicitShare
  }

  /** Mark that the user opted into sharing (save / explicit Start live). */
  enableSharing() {
    this.explicitShare = true
  }

  /** This document is about to join a room it has not been in (another server).
   *  What it holds may exist there in nobody's log, so it introduces itself with
   *  its whole state, as a copy edited offline does. */
  rejoinAsFork() {
    this.forkPending = true
    this.forkOwed = ++this.forkCount
    this.forkTooLarge = false // another server, another answer
  }

  private attach() {
    this.docId = this.store.doc.docId
    const doc = this.store.doc
    // Auto-connect eligibility: a doc that ARRIVED carrying collab creds was
    // saved/shared by someone — it should go live on open. A doc we mint creds
    // for right now (the anonymous starter demo, a fresh template instance) is
    // NOT auto-connected — it phones home only after the user saves or clicks
    // "Start live session" (enableSharing). This keeps casual visitors off the
    // relay and honours "nothing phones home unless you ask".
    this.bornWithCollab = !!doc.collab
    this.explicitShare = false
    // credentials are minted AT CREATION: any copy of the file can join once
    // it is live (on:true by default). Minting is async now (the writer
    // keypair) — fine because a freshly-minted doc is never auto-connected, so
    // the sub-frame gap before collab lands touches nothing. See eligibility.
    if (!doc.collab) void this.ensureCollab()
    const saved = doc.collab?.sync
    if (saved && saved.v === SYNC_V) {
      // this file was saved during/after a shared session: restore the CRDT
      // state so our offline edits carry real registers, remote replay
      // dedups by version vector, and a state-based snapshot exchange can
      // merge the fork BOTH ways (see docs/collab-design.md)
      this.state = this.host.engine.fromJSON(this.actor, JSON.parse(JSON.stringify(saved)))
      this.forkPending = true
      this.forkOwed = ++this.forkCount
      this.carriesForkState = true
    } else {
      // no saved state, or state from the pre-composite-key era (v1) — that
      // scheme collapsed same-id-on-many-slides, so it is discarded and the
      // file joins as a never-synced adopt (deterministic keys from the doc)
      this.state = new this.host.engine(this.actor)
      // a copy that cannot write sends nothing, so nothing of it is missed
      this.state.untracked = this.bornWithCollab && this.mayWrite(doc)
      this.forkOwed = 0
    }
    this.snapDue = false
    this.forkTooLarge = false
    this.state.adopt(doc)
    this.captureShadow(doc)
    this.assetInfo.clear()
    this.restoreDue = false
    this.restored = { room: null, keys: new Set() }
    this.restoreHold.clear()
    this.restoreWait = { at: 0, n: 0 }
    this.missingHold = { at: 0, n: 0 }
    this.log = []
    this.unstored.clear()
    this.logChanges++
    this.room = new RoomView()
    this.unsent.clear()
    this.toldPictures = new Map(Object.entries(doc.assets ?? {}))
    this.media = new Map(this.bigAssets())
    this.peersMap.clear()
    this.proofs.reset()
    this.proofGen++
    // a new open: the identity this copy used and every peer's are forgotten;
    // the app asks whoami again for this document (consent is per open)
    this.ids.reset()
    this.clearIdentity()
    this.emitPeers()
    for (const tr of this.transports) tr.close()
    this.transports = [new BroadcastTransport(this.docId, (f) => this.onFrame(f))]
    for (const mk of this.makeExtraTransports) this.transports.push(mk(this.docId, (f) => this.onFrame(f)))
    this.hello() // announces + (for restored forks) broadcasts the state snapshot
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = window.setInterval(() => {
      this.pushPresence()
      this.sweepPeers()
      if (this.restoreDue || this.offloadDue()) void this.offloadAssets()
      this.retryMissing()
    }, HEARTBEAT_MS)
  }

  /** Mint collab credentials (incl. the writer keypair) for a doc created
   *  without them. Direct mutation (no undo entry), guarded against a race with
   *  a real collab arriving via loadDoc. */
  private async ensureCollab() {
    if (this.store.doc.collab) return
    const creds = await mintCollab()
    if (!this.store.doc.collab) this.store.doc.collab = creds
  }

  /** register a factory for an additional transport (online relay) and connect it */
  addTransport(mk: (docId: string, onFrame: (f: Frame) => void) => Transport): Transport {
    this.makeExtraTransports.push(mk)
    const tr = mk(this.docId, (f) => this.onFrame(f))
    this.transports.push(tr)
    this.sendPresence({ t: 'hello', a: this.actor, vv: this.state.vv, p: this.presence() })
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

  // --- local mutations → ops ----------------------------------------------

  private onLocalChange() {
    if (this.applying) return
    if (this.store.doc.docId !== this.docId) {
      // replaceDoc / loadDoc swapped in a different document — re-key
      this.attach()
      return
    }
    if (this.diffTimer) return
    this.diffTimer = window.setTimeout(() => {
      this.diffTimer = null
      this.flush()
    }, DIFF_DEBOUNCE_MS)
  }

  /** diff now (also called before presence-relevant transitions) */
  /**
   * Assets too large for an op (docs/blob-offload.md) are uploaded to the
   * relay's blob store and published as a small `blobs.<key>` reference, which
   * IS small enough to sync. Runs after a local edit; the reference lands on
   * the next flush like any other change.
   *
   * TWO rules pick what to offload — see assetsToOffload: anything over
   * BLOB_INLINE_MAX (too big for an op), AND, when the inline TOTAL runs past
   * INLINE_TOTAL_MAX, the largest inline assets until it is back under, so a
   * deck of fifty 50 KB icons (none over 64 KB alone) does not sum past the
   * snapshot/frame ceiling.
   *
   * The bytes are always cached locally even when the upload fails, because
   * the cache is per-ORIGIN: same-machine tabs syncing over BroadcastChannel
   * resolve from it with no relay involved at all.
   */
  private async offloadAssets() {
    // ONE PASS AT A TIME. flush() calls this after every local edit — every
    // 90 ms during a drag — and a pass awaits a whole upload. Without the latch,
    // each flush that landed while a large asset's PUT was still in flight
    // HEAD-checked it (404: not stored yet) and PUT it again, so one picture
    // became a burst of concurrent writes to ONE object key. R2 refuses
    // concurrent writes to a key, and the relay answered each refusal with a
    // 500. A flush during a pass asks for one more pass when this one ends.
    if (this.offloading) { this.offloadAgain = true; return }
    this.offloading = true
    try {
      do {
        this.offloadAgain = false
        await this.offloadPass()
        await this.restorePass()
      } while (this.offloadAgain)
    } finally {
      this.offloading = false
    }
  }

  private offloading = false
  private offloadAgain = false
  /** Per asset key: not before `at`, after `n` failures. A failed upload used
   *  to be retried on the very next edit, indefinitely. */
  private offloadHold = new Map<string, { at: number; n: number; again: boolean }>()
  /** Is it time to try a picture again whose upload failed for a reason that
   *  passes (a server that was full, or out of reach)? Nobody has to edit for it. */
  private offloadDue(): boolean {
    const now = Date.now()
    for (const h of this.offloadHold.values()) if (h.again && now >= h.at) return true
    return false
  }
  /** the room the holds above were earned in */
  private offloadRoom: string | null = null
  private assetInfo = new Map<string, { value: string; size: number | null }>()
  /** How long one upload (HEAD + PUT) may take before it is aborted. Generous:
   *  an 8 MB asset on a slow link must still finish. An instance field so a rig
   *  can shorten it. */
  offloadPutTimeoutMs = OFFLOAD_PUT_TIMEOUT_MS

  private async offloadPass() {
    const doc = this.store.doc
    const assets = doc.assets ?? {}
    const candidates = Object.entries(assets).filter(([k, v]) => typeof v === 'string' && !doc.blobs?.[k])
    const keys = new Set(candidates.map(([k]) => k))
    for (const k of this.assetInfo.keys()) if (!keys.has(k)) this.assetInfo.delete(k)
    const entries = candidates.map(([key, value]) => {
      let info = this.assetInfo.get(key)
      if (!info || info.value !== value) {
        // Decode only on addition/replacement, not once per ordinary edit.
        // Cache lengths, not byte arrays, and never retain removed assets.
        let size: number | null = null
        try { size = dataUriToBytes(value)?.bytes.length ?? null } catch { /* malformed data URI */ }
        info = { value, size }
        this.assetInfo.set(key, info)
      }
      return { key, len: value.length, offloadable: info.size !== null }
    })
    const picks = assetsToOffload(entries, BLOB_INLINE_MAX, INLINE_TOTAL_MAX)
    for (const k of this.offloadHold.keys()) if (!picks.has(k)) this.offloadHold.delete(k)
    if (!picks.size) return
    const up = await this.uploadCreds()
    if (!up) return // the next edit tries again
    const creds = up.creds
    // A different room (rotation, rejoin) starts every asset afresh: a hold
    // earned against the old room says nothing about the new one.
    if (creds && roomAt(creds) !== this.offloadRoom) {
      this.offloadHold.clear()
      this.offloadRoom = roomAt(creds)
    }
    for (const k of picks) {
      const info = this.assetInfo.get(k)
      if (!info || info.value !== assets[k] || info.size === null) continue
      if (!creds) continue // no relay yet; retry on the next edit
      if (encodedSize(info.size) > MAX_BLOB) {
        this.tellPicture('picture-too-large', k)
        continue
      }
      const hold = this.offloadHold.get(k)
      if (hold && Date.now() < hold.at) continue
      const parsed = dataUriToBytes(info.value)
      if (!parsed) continue
      const roomKey = doc.collab?.key
      const res = await this.uploadBlob(creds, parsed.bytes)
      if (!res.ok) {
        // 'unsupported' = relay has no blob storage. Not an error: small assets
        // still inline, and same-origin tabs resolve from the local cache.
        if (res.reason === 'too-large' || res.reason === 'room-full') this.tellPicture(`picture-${res.reason}`, k)
        // Back off this asset: doubling from 5 s to 5 min. 'room-full' and
        // 'too-large' are permanent for the room, so they wait the longest.
        const n = (hold?.n ?? 0) + 1
        const wait = res.reason === 'room-full' || res.reason === 'too-large'
          ? OFFLOAD_HOLD_MAX_MS
          : Math.min(OFFLOAD_HOLD_MS * 2 ** (n - 1), OFFLOAD_HOLD_MAX_MS)
        const role = doc.collab?.role
        const again = res.reason === 'network' || (res.reason === 'forbidden' && role !== 'reader' && role !== 'audience')
        this.offloadHold.set(k, { at: Date.now() + wait, n, again })
        continue
      }
      this.offloadHold.delete(k)
      // The address is made from the key: "Reset access" meanwhile, and this one is
      // for a room that nobody goes to any more.
      if (this.store.doc.collab?.key !== roomKey) { this.offloadAgain = true; return }
      if (roomAt(creds) === this.restored.room) this.restored.keys.add(res.key)
      const write = this.store.record ? this.store.record.bind(this.store) : this.store.commit.bind(this.store)
      write(() => {
        const d = this.store.doc
        ;(d.blobs ??= {})[k] = { key: res.key, mime: parsed.mime, size: parsed.bytes.length }
      })
    }
  }

  /** Credentials to upload with, once the socket may. Null: it was not ready in
   *  time. `creds: null`: no transport reaches a relay. */
  private async uploadCreds(): Promise<{ creds: BlobCredsT | null } | null> {
    const src = this.blobSource()
    // An upload sent before the socket finished `ready` goes out with the room
    // token instead of the write ticket, and a ticket-latched room 403s it.
    // Bounded: a relay that never answers must not wedge the latch above.
    if (src?.tr.writeReady) {
      const ready = await Promise.race([
        src.tr.writeReady().then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), OFFLOAD_READY_WAIT_MS)),
      ])
      // not in time, or closed meanwhile (sharing stopped, the document moved)
      if (!ready || !this.transports.includes(src.tr)) return null
    }
    // Credentials from the transport that became ready, not whichever one
    // blobCreds() finds now: a transport swapped during the wait would hand
    // over a room token that is not yet allowed to write.
    return { creds: src ? ((src.tr as { blobCreds?: () => BlobCredsT | null }).blobCreds?.() ?? null) : null }
  }

  /** `ask` with a signal that aborts it after offloadPutTimeoutMs. */
  private async bounded<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // A download that never answers would keep its picture, and every later try,
    // waiting for the rest of the session.
    // ABORTED, not merely raced: a PUT that never answers (a half-open socket
    // after sleep or a network change) would otherwise hold the single-flight
    // latch for the rest of the session, and a timer that only stopped
    // waiting would free the latch with the old PUT still in flight, which is
    // the concurrent same-key write all over again. Aborting ends the request
    // and lands in the 'network' backoff.
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), this.offloadPutTimeoutMs)
    try { return await ask(ac.signal) } finally { clearTimeout(timer) }
  }

  private uploadBlob(creds: BlobCredsT, bytes: Uint8Array, absent = false): Promise<PutResult> {
    return this.bounded((signal) => putBlob({ base: creds.base, room: creds.room, tok: creds.tok }, creds.rawKey, bytes, signal, absent))
  }

  /** Set when the relay was (re)joined, until every picture is dealt with. */
  private restoreDue = false
  /** ... and until the first answer: is what was there still there? */
  private restoreProbe = false
  /** the pictures known to be in `room` */
  private restored = { room: null as string | null, keys: new Set<string>() }
  /** one picture that could not be stored: not before `at` */
  private restoreHold = new Map<string, { at: number; n: number }>()
  /** all of them: the relay cannot be reached, or is busy, or refuses us */
  private restoreWait = { at: 0, n: 0 }

  /**
   * Put back pictures the relay no longer has. A `blobs` reference says that the
   * bytes were uploaded ONCE. A room expires, a relay's data is deleted, or the
   * document moves to another relay, and then every copy that never fetched the
   * picture shows an empty element, while the copies that have the bytes saw a
   * reference and never sent them again.
   *
   * One HEAD per picture at the first join of a room, and again when the room may
   * have been made anew or restored from a backup (onRelayReady `anew`): others put
   * their pictures back too, so one that is there says nothing about the rest. A
   * plain reconnect asks for one, in case only the pictures are gone. A pass that is
   * interrupted goes on where it was. It writes nothing to the document: the
   * references stand.
   */
  private async restorePass() {
    if (!this.restoreDue || Date.now() < this.restoreWait.at) return
    const doc = this.store.doc
    const role = doc.collab?.role
    const ours = new Map(role === 'reader' || role === 'audience' ? []
      : Object.entries(doc.blobs ?? {}).filter(([k, ref]) => typeof ref?.key === 'string' && typeof doc.assets?.[k] === 'string')
        .map(([k, ref]) => [ref.key, k] as const))
    if (!ours.size) { this.restoreDue = false; return }
    const docId = this.docId
    const creds = (await this.uploadCreds())?.creds
    if (!creds || this.docId !== docId) return // the heartbeat asks again
    if (this.restored.room !== roomAt(creds)) this.restored = { room: roomAt(creds), keys: new Set() }
    const have = this.restored.keys
    if (this.restoreProbe) {
      this.restoreProbe = false // not after the answer: the relay may be joined again meanwhile
      const one = [...ours.keys()].filter((key) => have.has(key)).pop()
      if (one) {
        const there = await this.bounded((signal) => hasBlob(creds, one, signal))
        if (this.docId !== docId) return
        if (there === 'unknown') { this.restoreProbe = true; return this.restoreLater() }
        if (there !== 'here') have.clear()
      }
    }
    let waiting = false
    // those that failed before come last: a failed upload can also break the
    // connection the next request goes out on, and that ends the pass
    const failed = (key: string) => this.restoreHold.has(key) ? 1 : 0
    for (const [key, k] of [...ours].sort((a, b) => failed(a[0]) - failed(b[0]))) {
      if (have.has(key)) continue
      const hold = this.restoreHold.get(key)
      if (hold && Date.now() < hold.at) { waiting ||= hold.at < Infinity; continue }
      const there = await this.bounded((signal) => hasBlob(creds, key, signal))
      if (this.docId !== docId) return
      if (there === 'unsupported') { this.restoreDue = false; return }
      if (there === 'unknown') return this.restoreLater()
      if (there === 'missing') {
        let bytes: Uint8Array | undefined
        try { bytes = dataUriToBytes(doc.assets?.[k] ?? '')?.bytes } catch { /* malformed data URI */ }
        // only the picture the reference names, never whatever stands there now
        const res = bytes && await blobKey(creds.rawKey, bytes) === key ? await this.uploadBlob(creds, bytes, true) : null
        if (this.docId !== docId) return
        if (!res?.ok) {
          // A write ticket from before the room was made anew, or a busy relay,
          // says nothing about this picture. Anything else may be only about this
          // one (too big for the space or the time there is): the others go on.
          if (res?.reason === 'forbidden' || (res?.reason === 'network' && res.status === 429)) return this.restoreLater()
          const n = (hold?.n ?? 0) + 1
          const again = res?.reason === 'network'
          this.restoreHold.set(key, { at: again ? Date.now() + Math.min(OFFLOAD_HOLD_MS * 2 ** (n - 1), OFFLOAD_HOLD_MAX_MS) : Infinity, n })
          waiting ||= again
          if (this.offloadAgain) return
          continue
        }
      }
      if (this.restoreProbe) return // joined again meanwhile: ask first
      have.add(key)
      this.restoreHold.delete(key)
      this.restoreWait = { at: 0, n: 0 }
      if (this.offloadAgain) return // an edit, maybe a new picture: that one first, then on from here
    }
    if (!this.restoreProbe) this.restoreDue = waiting
  }

  /** Go on with the pictures later; soon, if the last try got anywhere. */
  private restoreLater() {
    const n = this.restoreWait.n + 1
    this.restoreWait = { at: Date.now() + Math.min(OFFLOAD_HOLD_MS * 2 ** (n - 1), OFFLOAD_HOLD_MAX_MS), n }
  }

  private missingHold = { at: 0, n: 0 }
  /** A picture that was not on the relay may be put back by someone who has it
   *  (restorePass), and nothing announces that: ask again, less and less often. */
  private retryMissing() {
    const doc = this.store.doc
    if (!Object.keys(doc.blobs ?? {}).some((k) => !doc.assets?.[k])) { this.missingHold = { at: 0, n: 0 }; return }
    if (this.retrying || Date.now() < this.missingHold.at || !this.blobCreds()) return
    const n = this.missingHold.n + 1
    this.missingHold = { at: Date.now() + Math.min(OFFLOAD_HOLD_MS * 2 ** (n - 1), OFFLOAD_HOLD_MAX_MS), n }
    this.retrying = true
    void this.resolveBlobs().finally(() => { this.retrying = false })
  }
  private retrying = false

  /**
   * The other direction: a peer published a reference we have no bytes for.
   * Fetch, decrypt and materialise it into `assets` so the renderer can use it
   * exactly as if it had arrived inline.
   *
   * A blob that never arrives leaves the asset ABSENT rather than blank —
   * `assetRef()` in render.ts resolves a missing key to '', which the UI shows
   * as a visibly empty element. Silent-but-wrong is the failure mode we are
   * avoiding everywhere in this system.
   */
  private async resolveBlobs() {
    const doc = this.store.doc
    const refs = doc.blobs ?? {}
    const creds = this.blobCreds()
    for (const [k, ref] of Object.entries(refs)) {
      if (typeof ref?.key !== 'string' || typeof ref.mime !== 'string') continue // and try the rest
      if (doc.assets?.[k]) continue // already have the bytes
      if (this.fetching.has(ref.key)) continue
      this.fetching.add(ref.key)
      try {
        // cache-first, so same-origin tabs need no relay at all
        const bytes = creds
          ? await this.bounded((signal) => getBlob({ base: creds.base, room: creds.room, tok: creds.tok }, creds.rawKey, ref.key, signal))
          : null
        if (!bytes) continue // the element stays visibly empty; retryMissing asks again
        // Land the materialised asset the way a REMOTE OP does — mutate the doc
        // and emit the store's change events, NOT store.commit. A read-only
        // live-viewer copy no-ops commit (store.readOnly), so going through it
        // left relay-offloaded images blank for readers; assets are local
        // content-addressed bytes (never an op), so the differ sends nothing
        // either way and the shadow needs no update.
        const d = this.store.doc
        ;(d.assets ??= {})[k] = bytesToDataUri(bytes, ref.mime)
        this.missingHold = { at: Math.min(this.missingHold.at, Date.now() + OFFLOAD_HOLD_MS), n: 0 } // they are coming: soon again
        for (const ev of this.host.changeEvents) this.store.emit(ev)
      } finally {
        this.fetching.delete(ref.key)
      }
    }
  }

  private fetching = new Set<string>()
  /** set by the editor when an online transport exists */
  /** Credentials the blob layer needs, taken from whichever transport can
   *  reach a relay.
   *
   *  Resolved ON DEMAND, deliberately. The obvious shape — a hook assigned when
   *  the online transport connects — is what shipped broken: nothing ever
   *  assigned it, so `creds` was always null, every upload was skipped by the
   *  `if (!creds) continue` guard, and the whole offload was inert with no
   *  error anywhere. Transports are also torn down and rebuilt on reconnect and
   *  on rejoin, so even a correctly-assigned hook goes stale. Asking the live
   *  transport list each time cannot drift. */
  private blobCreds(): { base: string; room: string; tok: string; rawKey: Uint8Array } | null {
    return this.blobSource()?.creds ?? null
  }
  /** The transport that can reach a relay, with its credentials right now. */
  private blobSource(): { tr: Transport; creds: { base: string; room: string; tok: string; rawKey: Uint8Array } } | null {
    for (const tr of this.transports) {
      const f = (tr as { blobCreds?: () => { base: string; room: string; tok: string; rawKey: Uint8Array } | null }).blobCreds
      if (typeof f !== 'function') continue
      const c = f.call(tr)
      if (c) return { tr, creds: c }
    }
    return null
  }
  /** pictures there is nothing to say about: told already, or not put in here */
  private toldPictures = new Map<string, string>()
  /** The relay will not store this picture. Said once, to whoever put it in: the
   *  others may well have one that was in the file when it was opened. */
  private tellPicture(code: 'picture-too-large' | 'picture-room-full', key: string) {
    const value = this.store.doc.assets?.[key]
    if (value === undefined || this.toldPictures.get(key) === value) return
    this.toldPictures.set(key, value)
    this.emitNotice({ code, permanent: true, ops: 0, media: true })
  }

  // --- pictures between the windows of one browser ----------------------------

  private bigAssets(): Array<[string, string]> {
    return Object.entries(this.store.doc.assets ?? {}).filter(([, v]) => goesAsBlob(v))
  }
  /** the large pictures as the other windows have been told of them */
  private media = new Map<string, string>()

  private sendMedia(f: Omit<MediaFrame, 't' | 'a'>) {
    for (const tr of this.transports) if (tr.kind === 'local') tr.send({ t: 'media', a: this.actor, pv: SYNC_V, ...f })
  }

  /** Pictures added or replaced here since the last flush. */
  private pushMedia() {
    const now = this.bigAssets()
    const put = Object.fromEntries(now.filter(([k, v]) => this.media.get(k) !== v))
    this.media = new Map(now)
    if (Object.keys(put).length) this.sendMedia({ put })
  }

  private onMedia(f: MediaFrame) {
    if (f.to && f.to !== this.actor) return
    const doc = this.store.doc, has = (k: string) => Object.hasOwn(doc.assets ?? {}, k)
    if (Array.isArray(f.have)) {
      // one this copy removed stays removed: its register is still here
      const want = f.have.filter((k) => typeof k === 'string' && !has(k) && !this.state.regs[`${DOC_NODE} assets.${k}`])
      if (want.length) this.sendMedia({ to: f.a, want })
    }
    if (Array.isArray(f.want)) {
      const put = Object.fromEntries(this.bigAssets().filter(([k]) => f.want!.includes(k)))
      if (Object.keys(put).length) this.sendMedia({ to: f.a, put })
    }
    if (!f.put || typeof f.put !== 'object') return
    let changed = false
    for (const [k, v] of Object.entries(f.put)) {
      if (k === '__proto__' || !goesAsBlob(v) || (f.to && has(k)) || doc.assets?.[k] === v) continue
      ;(doc.assets ??= {})[k] = v
      ;(this.shadow.assets ??= {})[k] = v
      this.media.set(k, v)
      this.toldPictures.set(k, v)
      changed = true
    }
    if (!changed) return
    this.store.setDirty(true)
    for (const ev of this.host.changeEvents) this.quietly(() => this.store.emit(ev))
  }

  /** The differ needs detached containers, not a second serialized deck.
   * The engine's outbound projection excludes credentials, persisted registers
   * and other fields it never diffs. Immutable strings (including assets) stay
   * shared. The live model is plain JSON, as required by documentvalue.copy. */
  private captureShadow(doc: SyncDoc) {
    this.shadow = copy(this.state.outboundDoc(doc))
  }

  flush() {
    if (this.applying) return
    this.retryUnsent()
    const before = this.shadow
    let ops: Op[]
    try {
      ops = this.state.diff(before, this.store.doc, { text: true })
    } catch (err) {
      this.recoverFromDiffFailure(err)
      return
    }
    this.captureShadow(this.store.doc)
    // A slide this copy just (re)inserted gets back the elements others added
    // to it while it was deleted here (crdt.ts restoreLimbo). They are other
    // copies' content, already theirs everywhere else: no op, a remote-style
    // redraw, and the shadow moves with them so no later flush sends them.
    const reborn = ops.flatMap((o) => (o.op === 'ins' && o.kind === 'slide' ? [o.id] : []))
    if (reborn.length) this.restoreReborn(reborn)
    // Any large asset the differ just skipped needs its bytes offloaded; the
    // resulting reference syncs on the next flush like an ordinary change.
    void this.offloadAssets()
    this.pushMedia()
    if (!ops.length) return
    for (const o of ops) { this.log.push(o); this.unstored.add(`${o.a}:${o.s}`) }
    this.logChanges++
    this.broadcast({ t: 'ops', a: this.actor, ops })
    if (this.showCfg) this.projectToAudience(ops)
  }

  private restoreReborn(ids: string[]) {
    const view = this.host.captureView?.()
    let changed = false
    // if it stopped partway, what it did restore must still reach the shadow
    try { changed = this.state.restoreLimbo(this.store.doc, ids) } catch (err) { changed = true; console.error('[bento-sync] limbo restore failed', err) }
    if (!changed) return
    this.applying = true
    try { this.afterRemoteChange(true, view) } finally { this.applying = false }
  }

  /**
   * A differ bug must not WEDGE the session. The shadow is only advanced after
   * a successful diff, so an uncaught throw here poisons every later flush:
   * the same delta is re-diffed, throws again, and nothing syncs for the rest
   * of the session — on any slide, not just the element that broke. That
   * amplifier is what turned the ~200KB-text stack overflow (fixed in crdt.ts:
   * splice-without-spread) into total, silent collab failure. The trigger is
   * gone; the amplifier stays armed for the next differ bug, so disarm it.
   *
   * Recovery, best-effort in this order:
   *  - Advance the shadow past the poison delta. Re-diffing it would just
   *    re-throw, and a wedged differ is strictly worse than one lost delta.
   *  - Ship a state snapshot. diff() mints ops and advances its registers as
   *    it goes, so a mid-diff throw leaves some changes stamped but never
   *    broadcast — they now live only in our doc VALUES. That is exactly the
   *    offline-fork case, and a snapshot is how those travel (see hello()).
   *    forkPending and forkOwed send it on the next reconnect too.
   *
   * Deliberately not a SyncNotice: those name conditions a user can act on
   * (too large, room full). This path is a bug — console is the right surface.
   */
  private recoverFromDiffFailure(err: unknown) {
    console.error('[bento-sync] diff failed; recovering via snapshot', err)
    this.captureShadow(this.store.doc)
    this.forkPending = true
    this.forkOwed = ++this.forkCount
    this.carriesForkState = true
    try {
      // snapshotPair() rather than this.snapshot() — that calls flush(), and
      // flush() is our caller
      this.broadcast({ t: 'snap', a: this.actor, ...this.snapshotPair() })
    } catch (e2) {
      // snapshot itself failed (state unserializable) — the shadow is still
      // advanced, so editing continues and the next reconnect retries
      console.error('[bento-sync] snapshot recovery failed', e2)
    }
  }

  // --- remote frames --------------------------------------------------------

  private onFrame(f: Frame) {
    if (f.pv !== SYNC_V || typeof f.a !== 'string') return // old-protocol frame (bare-id keys) — ignore
    if (f.a === this.actor) return
    switch (f.t) {
      case 'hello': {
        const newcomer = !this.peersMap.has(f.a)
        if (newcomer) this.missingHold = { at: 0, n: 0 } // they may have what we miss
        this.notePresence(f.a, f.p, f.kp, f)
        // answer so the newcomer learns us + catch them up from our log,
        // AND tell them our vv so ops they minted before connecting (which
        // nothing else would push) flow back to us — need→ops terminates
        this.pushPresence()
        this.send({ t: 'need', a: this.actor, vv: this.state.vv })
        // answered like a `need`: the same request is not answered again soon
        const missing = this.state.missingFor(this.log, f.vv)
        if (missing.length && this.isNew(`${f.a} ${this.logChanges} ${JSON.stringify(f.vv)}`)) this.send({ t: 'ops', a: this.actor, ops: missing }, 'join')
        const have = this.bigAssets().map(([k]) => k)
        if (have.length) this.sendMedia({ to: f.a, have })
        // A fork's offline contributions aren't in the log — the log catch-up
        // above can't convey them. We snapshot them ONCE at our own hello, which
        // a peer that joins LATER misses; re-send to each genuinely new peer so
        // a same-machine tab opened later (BroadcastChannel has no replay) still
        // merges our fork. Online peers also get it from the relay snapshot; the
        // merge is idempotent, so a duplicate is harmless.
        if (newcomer && this.carriesForkState) {
          const s = this.snapshot()
          this.send({ t: 'snap', a: this.actor, doc: s.doc, state: s.state })
        }
        break
      }
      case 'ops':
        this.applyRemote(f.ops)
        break
      case 'need': {
        const missing = this.state.missingFor(this.log, f.vv)
        if (missing.length && this.isNew(`${f.a} ${this.logChanges} ${JSON.stringify(f.vv)}`)) this.send({ t: 'ops', a: this.actor, ops: missing }, 'need')
        if (this.snapDue) {
          this.snapDue = false
          this.broadcast({ t: 'snap', a: this.actor, ...this.snapshot() })
        }
        break
      }
      case 'p':
        this.notePresence(f.a, f.p, f.kp, f)
        break
      case 'idq':
        this.answerIdq(f)
        break
      case 'snap':
        this.applySnapshot(f.doc, f.state)
        break
      case 'media':
        this.onMedia(f)
        break
      case 'bye': {
        // behind any beat from this actor still being judged, or it would return
        const gen = this.proofGen
        void this.proofs.queue(f.a, () => {
          if (gen !== this.proofGen) return
          this.proofs.drop(f.a)
          void this.ids.drop(f.a)
          this.peersMap.delete(f.a)
          this.emitPeers()
        })
        break
      }
    }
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
    // nothing else may be logged: every later batch and catch-up reads the log
    ops = ops.filter(isOp)
    // make sure our own pending edits are diffed first (they pre-date the
    // remote batch locally; LWW settles the rest)
    this.flush()
    // one look at the whole log for each op took minutes for a long catch-up
    const logged = ops.length > 8 ? new Set(this.log.map((o) => `${o.a}:${o.s}`)) : null
    for (const op of ops) {
      if (logged ? logged.has(`${op.a}:${op.s}`) : this.log.some((o) => o.a === op.a && o.s === op.s)) continue
      this.logChanges += this.log.push(op)
      logged?.add(`${op.a}:${op.s}`)
    }
    this.applying = true
    // Before the document moves, not after: see captureView on the host shape.
    const view = this.host.captureView?.()
    try {
      const res = this.state.apply(this.store.doc, ops)
      if (res.changed) this.afterRemoteChange(res.structure, view)
    } finally {
      this.applying = false
    }
    // While presenting, a CO-PRESENTER's edits arrive here, not through flush,
    // so they must be projected onto the aud stream too — otherwise the
    // audience sees another writer's changes only at the next checkpoint. Only
    // the presenter has a show config, so this fires for it alone; the audience
    // (which reaches applyRemote via applyShowOps) has none and re-projects
    // nothing.
    if (this.showCfg) this.projectToAudience(ops)
    if (this.state.gapKey && this.isNew(this.state.gapKey)) {
      this.send({ t: 'need', a: this.actor, vv: this.state.vv })
    }
  }

  private afterRemoteChange(structure: boolean, view?: unknown) {
    void this.resolveBlobs()
    const store = this.store
    // A delete-everything race can leave a document with no content at all,
    // which no editor can render. What "empty" means and what repairs it are
    // the app's to say.
    if (this.host.heal()) {
      // mint the repair as a local op so every replica converges on ONE
      // healer's version (LWW keeps all healers'; harmless duplicates)
      this.applying = false
      this.flush()
      this.applying = true
    }
    let selChanged = false
    this.quietly(() => { selChanged = this.host.clampView(view) })
    this.captureShadow(store.doc)
    store.doc.modified = new Date().toISOString()
    store.setDirty(true)
    for (const ev of this.host.changeEvents) this.quietly(() => store.emit(ev))
    if (structure) for (const ev of this.host.structureEvents) this.quietly(() => store.emit(ev))
    if (selChanged) this.quietly(() => store.emit('selection'))
  }

  /** A view that throws while redrawing must not stop sync. */
  private quietly(fn: () => void) {
    try { fn() } catch (err) { console.error('[bento-sync] a view failed', err) }
  }

  // --- presence -------------------------------------------------------------

  private presence(): PresenceInfo {
    let name = 'Guest'
    try {
      name = lsGet('bento-author') || 'Guest'
    } catch {
      /* storage unavailable */
    }
    // key-bound identity (v2): which key this copy signs with + its capability.
    // The device key is minted by the transport on first connect; until then a
    // member's pub is simply absent from presence (it fills in on reconnect).
    const c = this.store.doc.collab
    let pub: string | undefined
    let role: 'owner' | 'editor' | 'viewer' | undefined
    if (c) {
      if (c.role === 'reader') role = 'viewer'
      else if (c.v === 2 && c.ownerPriv) { role = 'owner'; pub = c.owner }
      else if (c.v === 2 && c.invite) {
        role = 'editor'
        // the identity this page resolved first; the stored pubkey otherwise
        pub = cachedMemberPub(this.store.doc.docId) ??
          lsJson<{ pub?: string } | null>(`bento-member-${this.store.doc.docId}`, null)?.pub
      } else if (c.writerPriv) { role = 'editor'; pub = c.writerPub }
    }
    const where = this.host.presence()
    return {
      name,
      color: actorColor(this.actor),
      // `slide` is the WIRE name and is frozen — deployed clients and the
      // relay both read it. It means "where this person is", which for a word
      // processor is a block rather than a slide.
      slide: where.at,
      sel: where.sel,
      ...(this.editingEl ? { editing: this.editingEl } : {}),
      ...(pub ? { pub } : {}),
      ...(role ? { role } : {}),
      ...(typeof document !== 'undefined' && document.hidden ? { away: true } : {}),
    }
  }

  /** canvas hooks this while a text element is being edited (M3 presence) */
  setEditing(elId: string | undefined) {
    if (this.editingEl === elId) return
    this.editingEl = elId
    this.pushPresence()
  }

  private pushPresence() {
    this.sendPresence({ t: 'p', a: this.actor, p: this.presence() })
  }

  /** The key this copy can prove, when it names one in presence. */
  private proofSigner(): { pub: string; priv: string } | null {
    const c = this.store.doc.collab
    if (!c || c.role === 'reader') return null
    if (c.v === 2 && c.owner && c.ownerPriv) return { pub: c.owner, priv: c.ownerPriv }
    if (c.v === 2 && c.invite) return cachedMemberIdentity(this.store.doc.docId) ?? null
    if (c.writerPub && c.writerPriv) return { pub: c.writerPub, priv: c.writerPriv }
    return null
  }

  private signKey(priv: string): Promise<CryptoKey | null> {
    let k = this.signKeys.get(priv)
    if (!k) {
      k = importSignKey(priv).catch(() => null)
      this.signKeys.set(priv, k)
    }
    return k
  }

  /**
   * Send a presence frame, with a key proof when this copy holds the key its
   * presence names. Frames stay in order: one still being signed holds back
   * the ones after it. A copy with nothing to prove sends at once, as before.
   */
  private sendPresence(frame: HelloFrame | PresFrame) {
    const s = frame.p.pub ? this.proofSigner() : null
    const room = roomIdOf(this.store.doc.collab?.room)
    const signable = !!s && s.pub === frame.p.pub && !!room
    const identity = !!this.idSelf && !!room
    if (!signable && !identity && this.presPending === 0) { this.send(frame); return }
    const gen = this.proofGen
    this.presPending++
    this.presQueue = this.presQueue.then(async () => {
      let out: HelloFrame | PresFrame = frame
      try {
        const key = signable ? await this.signKey(s!.priv) : null
        if (key) {
          const t = Math.max(Date.now(), this.lastProofT + 1)
          this.lastProofT = t
          out = { ...frame, kp: await signProof(key, room!, this.actor, s!.pub, t) }
        }
      } catch { /* unsigned: still presence, just not proven */ }
      if (identity) {
        try { out = { ...out, ...(await this.identityFields(room!, frame.t === 'hello')) } } catch { /* no identity this beat */ }
      }
      if (gen === this.proofGen) this.send(out)
    }).finally(() => { this.presPending-- })
  }

  // --- identity in presence (idproof.ts) -------------------------------------

  /** How long the agent gets to sign a possession proof before a beat goes without one. */
  static ID_SIGN_TIMEOUT_MS = 3_000
  /** An answer to an ask is sent at most this often; asks inside it share one answer. */
  static ID_ANSWER_COOLDOWN_MS = 5_000
  /** A possession proof is re-signed once this old; after a refused or failed one (or a
   *  whoami asked again), nothing new is asked for before this long. A static so rigs
   *  can shorten it; peers' acceptance windows (idproof.ts) do not read it. */
  static ID_REFRESH_MS = ID_PROOF_REFRESH_MS

  /**
   * Carry this person's identity in presence, for THIS open: asks `agent`
   * whoami (the host's consent decision) and, when it answers an identity with
   * a proof, sends the proof on the next beat and its hash on every beat after,
   * each beat with a possession proof the agent signs ('prove'). Nothing is
   * sent before whoami answers, nor after it answers null; `null` for the
   * agent stops. Moving to another document clears it. Returns what whoami said.
   */
  async useIdentity(agent: IdentityAgent | null): Promise<PublicIdentity | null> {
    const gen = ++this.idGen
    this.clearIdentity(false)
    if (!agent) { this.pushPresence(); return null }
    let me: PublicIdentity | null = null
    try { me = await agent.whoami() } catch { me = null }
    if (gen !== this.idGen) return me
    const hash = me && typeof me.devicePub === 'string' && me.proof ? await proofHash(me.proof) : null
    if (gen !== this.idGen) return me
    if (me && hash) {
      this.idSelf = { agent, pub: me.devicePub, proof: me.proof!, hash, account: me.accountPub }
      this.idSendFull = true
    }
    this.pushPresence()
    return me
  }

  private clearIdentity(bump = true) {
    if (bump) this.idGen++
    this.idSelf = null
    this.idIk = null
    this.idRetryAt = 0
    this.idSendFull = false
    if (this.idAnswerTimer) { clearTimeout(this.idAnswerTimer); this.idAnswerTimer = null }
  }

  /** The identity fields for one outgoing frame: none when there is no identity or no fresh possession proof. */
  private async identityFields(room: string, hello: boolean): Promise<IdFrameFields> {
    let me = this.idSelf
    if (!me) return {}
    let gen = this.idGen
    let ik = this.idIk
    const now = Date.now()
    if (!ik || ik.room !== room || ik.hash !== me.hash || now - ik.t > SyncSession.ID_REFRESH_MS) {
      if (now < this.idRetryAt) return {}
      let got = await this.signIdKey(me, room)
      if (gen !== this.idGen) return {}
      if (got === 'rekey') {
        // "Confirm it's you": the agent wants a re-authentication ('reauth'), or has
        // had one and now signs with a NEW device key. Ask whoami again (at most once
        // per window) and carry what it answers; the cached key is never just swapped.
        this.idIk = null
        this.idRetryAt = Date.now() + SyncSession.ID_REFRESH_MS
        const next = await this.reidentify(me, gen)
        if (!next) return {}
        me = next
        gen = this.idGen
        got = await this.signIdKey(me, room)
        if (gen !== this.idGen) return {}
        // the new key must sign for itself; anything else waits for the next window
        if (got === 'rekey') got = null
      }
      if (!got) { this.idIk = null; this.idRetryAt = Date.now() + SyncSession.ID_REFRESH_MS; return {} }
      ik = got
      this.idIk = ik
    }
    const out: IdFrameFields = { idk: me.pub, idh: me.hash, ik: { t: ik.t, g: ik.g } }
    if (hello || this.idSendFull) { out.idp = me.proof; this.idSendFull = false }
    return out
  }

  /**
   * whoami again, after a sign said the device key changed or must. An identity
   * whose key or proof differs becomes this open's identity (its proof goes out on
   * the next beat, and peers verify it as they would any: a beat proves the new key
   * only with a possession proof signed by it). The same key and proof: nothing
   * changes. null, or no proof: consent is withdrawn, as at useIdentity. ANOTHER
   * ACCOUNT is withdrawn too, never switched to: the person consented to use the
   * identity whoami named first (an agent answers whoever is signed in now, and
   * another tab may have signed someone else in).
   */
  private async reidentify(me: NonNullable<SyncSession['idSelf']>, gen: number): Promise<SyncSession['idSelf']> {
    let who: PublicIdentity | null = null
    try { who = await me.agent.whoami() } catch { who = null }
    const hash = who && typeof who.devicePub === 'string' && who.proof ? await proofHash(who.proof) : null
    // ONE check, after both awaits: a withdrawal (or a fresh useIdentity) during the
    // re-asked whoami OR the hash lands here. Nothing changes state between the two
    // awaits, so a second check between them could never decide anything.
    if (gen !== this.idGen || this.idSelf !== me) return null
    // an answer naming no account cannot be the consented one (undefined === undefined must not pass)
    if (!who || !hash || typeof who.accountPub !== 'string' || who.accountPub !== me.account) { this.clearIdentity(); return null }
    if (who.devicePub === me.pub && hash === me.hash) return null
    this.idGen++
    this.idSelf = { agent: me.agent, pub: who.devicePub, proof: who.proof!, hash, account: me.account }
    this.idIk = null
    this.idSendFull = true
    return this.idSelf
  }

  private lastIdT = 0
  /** The agent's possession proof for `me` in `room`; null (refused, or no answer in
   *  time); or 'rekey' when it refused for re-authentication or signed with another key. */
  private async signIdKey(me: NonNullable<SyncSession['idSelf']>, room: string): Promise<SyncSession['idIk'] | 'rekey'> {
    const t = Math.max(Date.now(), this.lastIdT + 1)
    this.lastIdT = t
    const text = idProveText(await idNonce(room, this.actor, me.pub, me.hash, t), room)
    let timer: ReturnType<typeof setTimeout> | undefined
    const res = await Promise.race([
      Promise.resolve().then(() => me.agent.sign('prove', text)).catch(() => null),
      new Promise<null>((r) => { timer = setTimeout(() => r(null), SyncSession.ID_SIGN_TIMEOUT_MS) }),
    ]).finally(() => clearTimeout(timer))
    if (res && res.ok === false && res.reason === 'reauth') return 'rekey'
    if (res && res.ok === true && typeof res.pub === 'string' && res.pub !== me.pub) return 'rekey'
    // the key that signed must be the one the proof certifies
    if (!res || res.ok !== true || res.pub !== me.pub || typeof res.sig !== 'string') return null
    return { t, g: res.sig, room, hash: me.hash }
  }

  /** A peer asked for our proof: one answer per cooldown, carrying it on a beat. */
  private answerIdq(f: IdqFrame) {
    const me = this.idSelf
    if (!me || f.to !== this.actor || f.h !== me.hash) return
    if (this.idAnswerTimer) return // an answer is already due
    const wait = this.idLastAnswer + SyncSession.ID_ANSWER_COOLDOWN_MS - Date.now()
    const answer = () => {
      this.idAnswerTimer = null
      if (this.idSelf !== me) return
      this.idLastAnswer = Date.now()
      this.idSendFull = true
      this.pushPresence()
    }
    if (wait <= 0) answer()
    else this.idAnswerTimer = setTimeout(answer, wait)
  }

  /**
   * The bento/id identity `actor` has PROVEN in this session (A4): its latest
   * beat proved possession of the key it names, for this room, this actor and
   * this proof, and the proof whose own hash it named is held. Null otherwise,
   * and always null for an actor that is not present. A proof is public, so
   * anyone can copy one: only this answer may be resolved.
   */
  peerIdentity(actor: string): { pub: string; proof: IdentityProof } | null {
    return this.peersMap.has(actor) ? this.ids.peer(actor) : null
  }

  /** Has `actor` proven, in this session, that it holds the identity key `pub`? */
  identityProven(actor: string, pub: string): boolean {
    return this.peersMap.has(actor) && this.ids.proven(actor, pub)
  }

  /**
   * Ask `agent` who `actor` is: 'unproven', without asking, unless
   * peerIdentity has an answer; otherwise the agent's answer to
   * resolve({pub, proof}), null on any failure. Never throws.
   */
  async resolvePeer(actor: string, agent: IdentityAgent): Promise<ResolvedIdentity | null | 'unproven'> {
    const id = this.peerIdentity(actor)
    if (!id) return 'unproven'
    try { return (await agent.resolve({ pub: id.pub, proof: id.proof })) ?? null } catch { return null }
  }

  /** An incoming beat: judged for its key proof, then recorded, in arrival order. */
  private notePresence(actor: string, p: PresenceInfo, kp: unknown, f: IdFrameFields) {
    if (!p || typeof p !== 'object') return
    const gen = this.proofGen
    const room = roomIdOf(this.store.doc.collab?.room)
    void this.proofs.accept(actor, room, p.pub, kp, () => {
      if (gen === this.proofGen) this.touchPeer(actor, p)
    })
    const { idk, idh, ik, idp } = f
    void this.ids.accept(actor, room, { idk, idh, ik, idp }, (changed, ask) => {
      if (gen !== this.proofGen) return
      if (ask) this.send({ t: 'idq', a: this.actor, to: actor, h: ask })
      if (changed) this.emitPeers()
    })
  }

  /**
   * Has `actor` proven, in this session, that it holds the key `pub`? True only
   * while that actor is present, its latest beat named `pub` with a valid, fresh
   * key proof, and no revocation of `pub` has been seen. The presence `pub` and
   * `role` fields alone never make this true.
   */
  keyProven(actor: string, pub: string): boolean {
    return this.peersMap.has(actor) && this.proofs.proven(actor, pub)
  }

  /** A revocation of `pub` was seen (the relay's note, or this copy's own). */
  noteRevoked(pub: string) {
    this.proofs.revoke(pub)
    this.emitPeers()
  }

  private touchPeer(actor: string, p: PresenceInfo) {
    // a key proof belongs on the frame, never in the peer record an app reads
    const { kp: _kp, idk: _k, idh: _h, ik: _i, idp: _p, ...rest } = p as PresenceInfo & { kp?: unknown; idk?: unknown; idh?: unknown; ik?: unknown; idp?: unknown }
    // the views read these as they are: one wrong-typed field must not make them throw
    const { name, color, slide, sel, editing, pub, role } = rest
    const str = <T>(x: T) => (typeof x === 'string' ? x : undefined)
    this.peersMap.set(actor, { ...rest, name: str(name) ?? '', color: str(color) ?? '', slide: str(slide) ?? '',
      sel: Array.isArray(sel) ? sel : [], editing: str(editing), pub: str(pub), role: str(role), actor, at: Date.now() })
    this.emitPeers()
  }

  private sweepPeers() {
    const cut = Date.now() - PEER_TTL_MS
    let changed = false
    for (const [a, p] of this.peersMap) {
      if (p.at < cut) {
        this.peersMap.delete(a)
        this.proofs.drop(a)
        void this.ids.drop(a)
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
    this.peerListeners.forEach((fn) => this.quietly(fn))
  }

  // --- relay refusals -------------------------------------------------------

  // ——— broadcast: the presenter's show, and the audience's reception ———
  private showCfg: ShowConfig | null = null
  private showListeners = new Set<(e: ShowEvent) => void>()

  /** The presenter's live-verb surface, or null when no show is running. */
  show: ShowVerbs | null = null

  /** Subscribe to show events (verbs, count, checkpoint, close). */
  onShow(fn: (e: ShowEvent) => void): () => void {
    this.showListeners.add(fn)
    return () => this.showListeners.delete(fn)
  }
  private emitShow(e: ShowEvent) { this.showListeners.forEach((fn) => fn(e)) }

  /** The online transport, if one is connected — the only one with a show. */
  private showTransport(): Transport | undefined {
    return this.transports.find((t) => typeof t.setShowKey === 'function')
  }

  /** A sync state built ONLY from the projected doc — adopt-shaped, so it
   *  carries no stash and no text history to leak past the projection. */
  private freshAudState(doc: SyncDoc): SyncStateJSON {
    const eng = new this.host.engine(this.actor)
    eng.adopt(doc as never)
    return JSON.parse(JSON.stringify(eng.toJSON())) as SyncStateJSON
  }

  /**
   * Begin broadcasting. The caller is already sharing (a proven writer); this
   * installs the show key, waits until the socket may write, sends the first
   * audsnap, and opens the verb surface. Ops flow to the audience from the next
   * flush on. Idempotent-ish: a second call replaces the config.
   */
  async startShow(cfg: ShowConfig): Promise<void> {
    const tr = this.showTransport()
    if (!tr?.setShowKey) throw new Error('startShow: no online transport to broadcast on')
    if (tr.audience) throw new Error('startShow: an audience copy cannot present')
    this.showCfg = cfg
    await tr.setShowKey(cfg.showKey)
    await tr.writeReady?.()
    await tr.sendVerb?.('live')
    const snap = cfg.snapshot()
    await tr.sendAudSnap?.(snap.doc, this.freshAudState(snap.doc))
    this.show = {
      nav: (p) => { void this.showTransport()?.sendVerb?.('nav', p) },
      black: (p) => { void this.showTransport()?.sendVerb?.('black', p) },
      laser: (p) => { void this.showTransport()?.sendVerb?.('laser', p) },
    }
  }

  /** End the show: a signed `end`, then the key is dropped. */
  async endShow(): Promise<void> {
    const tr = this.showTransport()
    this.show = null
    this.showCfg = null
    await tr?.sendVerb?.('end')
    await tr?.setShowKey?.(null)
  }

  /** Each local op batch, projected onto the aud stream. An op the app maps to
   *  null is not the audience's to see; a batch that projects to nothing sends
   *  no frame. */
  private projectToAudience(ops: Op[]) {
    if (!this.showCfg) return
    const projected: Op[] = []
    for (const op of ops) { const p = this.showCfg.projectOp(op); if (p) projected.push(p) }
    if (projected.length) void this.showTransport()?.sendAud?.(projected)
  }

  /** The relay asked us to checkpoint (soft cap) or refused an aud op
   *  (show-full). Either way a fresh audsnap re-bases the audience and resets
   *  the relay's cap; the audsnap subsumes any refused batch, so nothing needs
   *  resending. The session does this itself (it holds snapshot()); the event
   *  is for the app's awareness. */
  showCheckpoint(): void {
    if (!this.showCfg) return
    const snap = this.showCfg.snapshot()
    void this.showTransport()?.sendAudSnap?.(snap.doc, this.freshAudState(snap.doc))
    this.emitShow({ t: 'checkpoint' })
  }
  showCount(n: number): void { this.emitShow({ t: 'count', n }) }
  showVerb(kind: 'nav' | 'black' | 'laser', payload: unknown): void { this.emitShow({ t: 'verb', kind, payload }) }
  showClosed(code: number): void { this.emitShow({ t: 'closed', code }) }
  /** An aud op batch arrived (audience): apply through the reader path. */
  applyShowOps(ops: Op[]): void { this.applyRemote(ops) }
  /** An aud snapshot arrived (audience). */
  applyShowSnap(doc: SyncDoc, state: SyncStateJSON): void { this.applySnapshot(doc, state) }

  /** the editor subscribes here to toast what the relay refused */
  onNotice(fn: (n: SyncNotice) => void): () => void {
    this.noticeListeners.add(fn)
    return () => this.noticeListeners.delete(fn)
  }

  private emitNotice(n: SyncNotice) {
    this.noticeListeners.forEach((fn) => fn(n))
  }

  /** when each kind of kept-edit refusal was last told (see refused) */
  private lastKeptNotice = new Map<RefusalCode, number>()

  /**
   * A transport reports that the relay refused a frame. 'room-full' and
   * 'storage-failed' are not the edit's fault: those ops stay in the log, and the
   * next reconnect sends them again.
   *
   * 'too-large' is permanent: the relay will never take that op. It can neither stay
   * in the log (every catch-up would send it again) nor just leave it: the others
   * apply one person's ops in order, so everything this person did afterwards would
   * wait for it, for ever. A `nop` takes its place, under its number. The change
   * itself stays here, and goes out whole with the next one that makes it fit.
   */
  refused(code: RefusalCode, ops: Op[] | null, opts?: { snapshot?: boolean }) {
    const doomed = (ops ?? []).filter((o) => o.op !== 'nop')
    if (ops?.length && !doomed.length) return // it would refuse anything
    // Only size is the edit's own fault. A full room or failed storage is not: the
    // edits stay in the log, and the next reconnect sends them.
    if (doomed.length && code === 'too-large') {
      const keys = new Set(doomed.map((o) => `${o.a}:${o.s}`))
      const nops: Op[] = doomed.map(({ a, s, l }) => ({ a, s, l, op: 'nop' }))
      this.log = this.log.filter((o) => !keys.has(`${o.a}:${o.s}`))
      this.log.push(...nops)
      this.logChanges++
      this.carriesForkState = true // a window opened later gets the change from the snapshot
      this.send({ t: 'ops', a: this.actor, ops: nops })
      const mine = doomed.filter((o) => o.a === this.actor)
      for (const o of mine) if (o.op === 'ins') this.unsent.add(o.id)
      if (!mine.length) return // another window's edit: that window says so
    }
    // A kept edit is sent again at the next reconnect, and every refusal of it
    // would say the same thing again: one notice a minute for each code.
    if (code !== 'too-large') {
      const now = Date.now(), last = this.lastKeptNotice.get(code)
      if (last !== undefined && Math.abs(now - last) < KEPT_NOTICE_MS) return
      this.lastKeptNotice.set(code, now)
    }
    this.emitNotice({
      code,
      // only a change too large on its own is gone for good; the others stay in the log
      permanent: code === 'too-large',
      ops: doomed.length,
      ...(this.host.carriesMedia(doomed) ? { media: true } : {}),
      ...(opts?.snapshot ? { snapshot: true } : {}),
    })
  }

  /** nodes whose insertion no relay takes, so the others do not have them */
  private unsent = new Set<string>()
  /** Those that have become small enough are new to the next diff. */
  private retryUnsent() {
    for (const id of this.unsent) {
      const S = this.state.S, el = keyEl(id) === id ? null : keyEl(id), pid = el === null ? id : keySlide(id), list = (d: SyncDoc) => (d as unknown as Record<string, Array<Record<string, unknown>>>)[S.parents]
      const kids = (p?: Record<string, unknown>) => (S.children && p?.[S.children] as Array<Record<string, unknown>> | undefined) || []
      const of = (d: SyncDoc) => { const p = list(d).find((x) => x.id === pid); return el === null ? p : kids(p).find((x) => x.id === el) }
      const node = of(this.store.doc)
      // a parent's children go in ops of their own if they have to
      if (node && utf8(JSON.stringify(el === null && S.children ? { ...node, [S.children]: 0 } : node)) > OP_BYTES) continue
      this.unsent.delete(id)
      const was = node && of(this.shadow)
      if (!was) continue
      this.state.forgetNode(id)
      const from = el === null ? list(this.shadow) : kids(list(this.shadow).find((x) => x.id === pid))
      from.splice(from.indexOf(was), 1)
    }
  }

  // --- snapshots (online catch-up + file-fork merge) ------------------------

  /**
   * A doc clone SAFE to put in a relay snapshot frame. Inline assets larger than
   * BLOB_INLINE_MAX are DROPPED — exactly as crdt.ts diffDoc keeps them out of
   * ops — because they travel as blobs (offloadAssets) and the receiver
   * materialises them with resolveBlobs. Without this, a photo-heavy deck's
   * snapshot inlines the whole asset table and the frame text (after JSON +
   * AES-GCM + base64) exceeds the relay's MAX_FRAME, so the relay refuses it
   * 'too-large'; since a snapshot is never acked no op matches the refusal and
   * the editor showed the wrong per-change limit. `blobs` is left intact so the
   * references survive. See docs/DECISIONS.md and docs/blob-offload.md.
   */
  private snapshotDoc(): SyncDoc {
    // A snapshot is readable by EVERY room-key holder, readers included, but the
    // live doc carries this device's whole collab block (owner / writer private
    // keys, invite material). So every never-synced field leaves the snapshot:
    // the engine's skipDoc set, unconditionally and map-independently, apart
    // from the structural container. Receivers lose nothing — mergeSnapshot only
    // copies keys that have a register, and skipDoc keys never get one.
    const skip = this.state.S.skipDoc
    const doc = { ...this.store.doc }
    const rec = doc as unknown as Record<string, unknown>
    for (const k of Object.keys(rec)) if (skip.has(k) && k !== this.state.S.parents) delete rec[k]
    if (doc.assets) doc.assets = Object.fromEntries(Object.entries(doc.assets).filter(([, v]) => !goesAsBlob(v)))
    return doc
  }

  /** The sync state as a snapshot may carry it: the doc-level registers of every
   *  key snapshotDoc() strips are dropped too — a register whose value is missing
   *  from the snapshot doc would read to a receiver's mergeSnapshot as a DELETE. */
  private snapshotState(): SyncStateJSON {
    const j = this.state.toJSON()
    const skip = this.state.S.skipDoc
    const regs: SyncStateJSON['regs'] = {}
    for (const [rk, r] of Object.entries(j.regs ?? {})) {
      if (rk.startsWith(`${DOC_NODE} `) && skip.has(rk.slice(DOC_NODE.length + 1))) continue
      regs[rk] = r
    }
    j.regs = regs
    return this.withWaiting(j)
  }

  /** Edits that arrived and wait for an earlier one are part of what this copy holds. */
  private withWaiting(j: SyncStateJSON): SyncStateJSON {
    const wait = this.state.waiting()
    if (wait.length) j.wait = copy(wait)
    return j
  }

  /** THE snapshot builder. Every path that sends a snapshot off this peer — the
   *  relay upload (snapshot()), the hello re-snap, the fork broadcast, and the
   *  flush-time fork snap — builds from this and from nothing else. */
  private snapshotPair(): { doc: SyncDoc; state: SyncStateJSON } {
    return copyOf({ doc: this.snapshotDoc(), state: this.snapshotState() })
  }

  /** current (doc, sync-state) pair for an encrypted relay snapshot */
  snapshot(): { doc: SyncDoc; state: SyncStateJSON } {
    this.flush()
    return this.snapshotPair()
  }

  /** what the relay's room holds, from what it stored and replayed */
  private room = new RoomView()

  /** The relay stored this, or replayed it. */
  held(f: Frame | { t: 'state'; doc?: SyncDoc; state: SyncStateJSON } | null) {
    if (!f) { this.room = new RoomView(); return }
    if (f.t === 'ops') this.room.ops(this.state.S, f.ops.filter(isOp))
    else if ((f.t === 'state' || f.t === 'snap') && f.state?.v === SYNC_V) this.room.state(f.state)
  }

  roomLacks(): boolean {
    this.flush()
    const doc = this.snapshotDoc(), state = this.snapshotState() // only read
    const got = splitSnapshot(this.state.S, doc, state, this.room, PIECE_BYTES, OP_BYTES)
    return got.pieces.length > 0 || got.left.length > 0 || !!state.wait?.some((o) => !this.room.has(o))
  }

  /**
   * The snapshot of a document too large for one frame, as frames that fit (see
   * parts.ts). `whole` with everything ever edited, and `mark`, which then covers
   * every edit before them; otherwise only what the room lacks.
   */
  pieces(whole: boolean): { frames: Frame[]; mark?: { doc: SyncDoc; state: SyncStateJSON }; left: number } | null {
    this.flush()
    const doc = this.snapshotDoc(), live = this.snapshotState()
    // Apart from the live state, which reseed moves on below. The texts are large and
    // only read here; each piece is a copy of its own.
    const state: SyncStateJSON = { ...copyOf({ ...live, txt: undefined }), txt: live.txt }
    const S = this.state.S
    const cut = (room: RoomView | null) => {
      const got = splitSnapshot(S, doc, state, room, PIECE_BYTES, OP_BYTES)
      return { ...got, pieces: copyOf(got.pieces) }
    }
    whole &&= this.state.complete
    let got = cut(whole ? null : this.room)
    if (whole && got.left.length) { whole = false; got = cut(this.room) } // the room is the only one to have it
    // Added while an earlier window was open, and never sent: see retryUnsent.
    for (const id of got.left) {
      const born = state.births[id]
      if (born?.[0] > 0 && this.room.lacks(`b ${id}`, born)) this.unsent.add(id)
    }
    const ops = got.reseed.map((id) => this.state.reseed(id)).filter((o) => o !== null)
    if (ops.length) {
      for (const o of ops) { this.log.push(o); this.unstored.add(`${o.a}:${o.s}`) }
      this.logChanges++
      this.send({ t: 'ops', a: this.actor, ops })
    }
    // Edits that wait here for another one are in no node, so no piece has them.
    const wait = state.wait?.filter((o) => !this.room.has(o)) ?? []
    if (wait.length) got.pieces.push({ doc: { docId: doc.docId, [S.parents]: [] } as unknown as SyncDoc,
      state: { v: state.v, lamport: state.lamport, vv: {}, regs: {}, pos: {}, births: {}, tombs: {}, txt: {}, stash: {}, limbo: {}, wait } })
    return {
      frames: got.pieces.map((p) => ({ t: 'snap', a: this.actor, pv: SYNC_V, ...(whole ? { w: 1 } : {}), doc: p.doc, state: p.state }) as Frame),
      left: got.left.length,
      ...(whole ? { mark: { doc: { docId: doc.docId, [S.parents]: [] } as unknown as SyncDoc,
        state: { v: state.v, lamport: state.lamport, vv: state.vv, regs: {}, pos: {}, births: {}, tombs: {}, txt: {}, stash: {}, limbo: {} } } } : {}),
    }
  }

  /** How many inline assets are still awaiting blob offload — over
   *  BLOB_INLINE_MAX and without a published `blobs` reference yet. While this is
   *  > 0 a joining collaborator may see those pictures blank until the reference
   *  syncs, so the editor can surface "N pictures still uploading". Cheap: one
   *  pass over the asset table. */
  pendingBlobUploads(): number {
    const doc = this.store.doc
    const assets = doc.assets ?? {}
    let n = 0
    for (const [k, v] of Object.entries(assets))
      if (goesAsBlob(v) && !doc.blobs?.[k]) n++
    return n
  }

  /** merge a remote snapshot (relay replay for far-behind joiners) */
  applySnapshot(rdoc: SyncDoc, rstate: SyncStateJSON) {
    if (!rstate || rstate.v !== SYNC_V) return // pre-v2 room snapshot — unusable
    this.flush()
    this.applying = true
    const view = this.host.captureView?.()
    try {
      const res = this.state.mergeSnapshot(this.store.doc, rdoc, rstate)
      if (res.changed) {
        this.afterRemoteChange(true, view)
        // We absorbed register-only state a snapshot carried — it isn't in our
        // log, so a peer that joins later can't learn it from our catch-up. Carry
        // it onward: re-snap new peers too (bounded once-per-peer, see 'hello').
        // This is what converges a 3-tab offline chain (A forks, B merges A, C
        // joins asking B) over replay-less BroadcastChannel.
        this.carriesForkState = true
      }
    } finally {
      this.applying = false
    }
  }

  /** re-announce (an online transport reconnected) */
  hello() {
    this.sendPresence({ t: 'hello', a: this.actor, vv: this.state.vv, p: this.presence() })
    if (this.forkPending) {
      // rejoining offline fork: our contributions live in doc values +
      // restored registers, not ops — a state snapshot is how they travel.
      // One with a long history takes seconds and much memory to make, so it waits
      // until somebody answers this hello (`need`): mostly nobody is here.
      if (this.state.longHistory) { this.snapDue = true; return }
      const s = this.snapshot()
      this.broadcast({ t: 'snap', a: this.actor, doc: s.doc, state: s.state })
    }
  }

  /**
   * Relay replay finished. The room has the (actor,seq) pairs in `seen`, and all of
   * an actor's up to `upTo`. What it lacks of our log is sent for persistence, which
   * covers ops minted before the transport connected. Returns whether it also lacks
   * what is NOT in our log: what a saved copy brought along (forkOwed), or edits this
   * copy only has as part of a state, from a snapshot or a file, and that a room made
   * anew, or restored from an older backup, has lost. Then the whole state is stored.
   * `anew`: it may be such a room, so none of the pictures is known to be there.
   */
  onRelayReady(seen: Set<string>, upTo: Record<string, number> = {}, anew = false): boolean {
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
    if (anew) this.restored.keys.clear()
    this.restoreDue = this.restoreProbe = true
    this.restoreHold.clear()
    this.restoreWait = { at: 0, n: 0 }
    void this.offloadAssets()
    this.missingHold = { at: 0, n: 0 }
    void this.resolveBlobs()
    return this.forkOwed !== 0
  }

  private mayWrite(doc: SyncDoc): boolean {
    return doc.collab?.role !== 'reader' && doc.collab?.role !== 'audience'
  }

  /**
   * Stamp the CRDT state into doc.collab.sync so the SAVED file can rejoin
   * as a true fork later. Called by the save/serialize paths.
   *
   * Also while sharing is off, with or without a server: the file may be sent
   * now and go live later, and an edit saved without a state can never be
   * merged. The copies then stay different and the older text can win.
   */
  stampInto(doc: SyncDoc) {
    if (!doc.collab || (doc.collab.on === false && !doc.collab.sync && !this.mayWrite(doc))) return
    this.flush()
    doc.collab.sync = this.withWaiting(copy(this.state.toFile()))
  }

  // --- plumbing -------------------------------------------------------------

  private send(frame: Frame, to?: 'join' | 'need') {
    const stamped = { ...frame, pv: SYNC_V }
    for (const tr of this.transports) tr.send(stamped, to)
  }

  private broadcast(frame: Frame) {
    this.send(frame)
  }
}

