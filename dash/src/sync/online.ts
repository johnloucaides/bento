// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento-sync online transport for dash — E2EE WebSocket to the blind relay
// (server/sync-worker). Every frame is AES-GCM encrypted with the room key
// from doc.collab.key; the relay sees ciphertext, fan-out routing, and nothing
// else. Auth is possession-proof: ?tok= is a hash of the key.
//
// THIS IS A PORT of slides/src/sync/online.ts, deliberately close to the
// original, and the differences are only the types it names (DashDoc, dash's
// Store, dash's Op/SyncStateJSON). Everything load-bearing — the room-id
// commitment, the owner→invite→member signature chain, the 25s keepalive, the
// refusal handling, the replay bookmark being memory-only — is unchanged,
// because every one of those lines was paid for by a bug in production and
// none of them are slides-shaped.
//
// Why a port and not an import: slides' module reaches into slides' store,
// model and update modules, so importing it would pull the whole slides app
// into dash's bundle. PLATFORM §9 already names this — the collab engine and
// relay are "shared but NOT yet in kernel/", and genericizing them is its own
// project. When that project happens, this file and its slides twin are the
// two callers to reconcile. The protocol they speak is IDENTICAL, which is the
// property that matters: one relay, one wire format, two apps.
//
// Relay contract: docs/relay-design.md. Threat model: docs/collab-design.md.

import type { Store } from '../store.ts'
import type { DashDoc } from '../model.ts'
import { SYNC_V, type Op, type SyncStateJSON } from './crdt.ts'
import type { Frame, RefusalCode, SyncSession, Transport } from './session.ts'
import { offlineEnabled } from '../../../kernel/src/update.ts'
import { netWebSocket, sharedStorageOrigin } from '../../../kernel/src/net.ts'
import { appConfig } from '../../../kernel/src/app.ts'
import { cancelMove, dropServer as dropServerOn, moveServer, serverOf, type ServerPort } from '../../../kernel/src/sync/server.ts'
import { lsGet, lsSet } from '../../../kernel/src/storage.ts'
import { Bookmark } from '../../../kernel/src/sync/bookmark.ts'
import { carryThroughRotation, collabForReader, collabForInvite } from '../../../kernel/src/docfields.ts'

export const DEFAULT_SYNC_HOST = 'wss://sync.bento.page'
const SNAP_EVERY = 200 // ops between encrypted snapshot uploads
/** The relay's MAX_FRAME (server/sync-worker), and whether `plain` would pass it
 *  once encrypted, in base64 and signed. A whole workbook can be ten times that;
 *  a relay may then drop the connection rather than refuse the frame, and the
 *  same snapshot would go out again on every reconnect. */
const MAX_FRAME = 1_900_000
const tooBig = (plain: string): boolean =>
  plain.length * 4 / 3 > MAX_FRAME || new TextEncoder().encode(plain).length * 4 / 3 + 400 > MAX_FRAME

const b64u = {
  enc(bytes: Uint8Array): string {
    let s = ''
    for (const b of bytes) s += String.fromCharCode(b)
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  },
  dec(s: string): Uint8Array {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
    const out = new Uint8Array(b.length)
    for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i)
    return out
  },
}

export function mintRoomKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return b64u.enc(bytes)
}

const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIGN_ALG = { name: 'ECDSA', hash: 'SHA-256' } as const

/** Import a signing private key (PKCS#8, base64url) for op frames. */
export async function importSignKey(privB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('pkcs8', b64u.dec(privB64) as BufferSource, EC, false, ['sign'])
}

/** ECDSA-P256/SHA-256 signature over `${i}.${d}`, base64url. */
export async function signFrame(key: CryptoKey, i: string, d: string): Promise<string> {
  const sig = await crypto.subtle.sign(SIGN_ALG, key, new TextEncoder().encode(`${i}.${d}`))
  return b64u.enc(new Uint8Array(sig))
}

/** Sign an arbitrary string with an already-imported signing key. */
export async function signWith(key: CryptoKey, text: string): Promise<string> {
  const sig = await crypto.subtle.sign(SIGN_ALG, key, new TextEncoder().encode(text))
  return b64u.enc(new Uint8Array(sig))
}

/** Sign an arbitrary string with a b64url PKCS#8 private key (cert chains). */
export async function signText(privB64: string, text: string): Promise<string> {
  return signWith(await importSignKey(privB64), text)
}

async function mintKeypair(): Promise<{ pub: string; priv: string }> {
  const kp = (await crypto.subtle.generateKey(EC, true, ['sign', 'verify'])) as CryptoKeyPair
  return {
    pub: b64u.enc(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    priv: b64u.enc(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))),
  }
}

export type CollabInvite = { pub: string; priv: string; role: 'writer' | 'commenter'; exp?: number; sig: string }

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
  sync?: SyncStateJSON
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

/** Owner-signed invite: a delegation keypair whose private half rides in the
 *  shared copy. Chain: owner signs `inv.${pub}.${role}.${exp||0}`; a joining
 *  device later signs its own pubkey with the invite key (`dlg.${memberPub}`).
 *  The relay verifies both signatures and never sees private material — so a
 *  blind relay still cannot certify its own key. */
export async function mintInvite(ownerPrivB64: string, role: 'writer' | 'commenter' = 'writer', exp = 0): Promise<CollabInvite> {
  const kp = await mintKeypair()
  const sig = await signText(ownerPrivB64, `inv.${kp.pub}.${role}.${exp}`)
  return { pub: kp.pub, priv: kp.priv, role, ...(exp ? { exp } : {}), sig }
}

/** This device's member identity for a doc — minted once, kept in localStorage,
 *  NEVER in the file (the file travels; a device key must not). */
export async function deviceIdentity(docId: string): Promise<{ pub: string; priv: string }> {
  const k = `bento-member-${docId}`
  try {
    const saved = lsGet(k)
    if (saved) return JSON.parse(saved) as { pub: string; priv: string }
  } catch { /* storage unavailable → ephemeral identity */ }
  const id = await mintKeypair()
  lsSet(k, JSON.stringify(id))
  return id
}

/** Auth material for the relay connection. Exactly one shape applies:
 *  direct (owner or legacy shared-writer key) or chain (member via invite). */
export type AuthSpec =
  | { kind: 'direct'; pub: string; priv?: string }
  | { kind: 'chain'; owner: string; invite: CollabInvite; docId: string }

export type CollabCreds = {
  room: string
  key: string
  on: boolean
  v: number
  owner: string
  ownerPriv: string
  role: 'writer'
}

/**
 * Fresh collaboration credentials, minted at DOCUMENT CREATION and live by
 * default: the moment identity and keys exist, any copy of the file joins the
 * same room. Dormancy is enforced elsewhere (SyncSession.shareEligible) so a
 * workbook nobody has saved or shared never phones home.
 *
 * The room id COMMITS to the owner's public key — `w` + b64url(SHA-256(pub)) —
 * so the relay pins the writer key trustlessly: a viewer holds the room id but
 * cannot substitute a key of their own. `key` is the separate symmetric READ
 * capability. Async because keypair generation is.
 *
 * `host` is the server the workbook starts on; with none it is minted
 * `on: false`, for the reason given in the kernel's twin (sync/online.ts).
 */
export async function mintCollab(host = syncHost()): Promise<CollabCreds> {
  const kp = await mintKeypair()
  const commit = new Uint8Array(await crypto.subtle.digest('SHA-256', b64u.dec(kp.pub) as BufferSource))
  return {
    room: `${host}/d/w${b64u.enc(commit)}`,
    key: mintRoomKey(),
    on: !!host,
    v: 2,
    owner: kp.pub,
    ownerPriv: kp.priv,
    role: 'writer',
  }
}

/** The server a NEW workbook starts with: the kernel's syncHost, line for line.
 *  The localStorage dev override counts only on an origin of its own; every
 *  local file shares file:// storage, so any of them could have set it. */
export function syncHost(): string {
  let configured: string | undefined
  try { configured = appConfig().syncHost } catch { /* unconfigured (test rigs) */ }
  try {
    const devOverride = sharedStorageOrigin() ? '' : lsGet('bento-sync-url')
    return devOverride || (configured ?? DEFAULT_SYNC_HOST)
  } catch {
    return configured ?? DEFAULT_SYNC_HOST
  }
}

export type OnlineStatus = 'connecting' | 'open' | 'closed'

/** A frame written to (or parked for) the relay. `ops` is set for persisted op
 *  batches — the only frames the relay acks, and the only ones whose refusal
 *  has to reach the session (an unsendable op must leave the resend log). */
type Outbound = { id: string; text: string; ops: Op[] | null; bytes: number; tries: number; snap?: boolean; /** its iv */ i?: string; /** storeFork's: to be called when it is stored, or never can be */ stored?: (tooLarge?: boolean) => void }

/** The largest frame a relay takes (server/sync-worker MAX_FRAME). */
const RELAY_FRAME = 1_900_000

let frameSeq = 0
/** Short opaque per-frame id, emitted FIRST in the envelope so the relay can
 *  recover it with a bounded regex from an OVERSIZE frame — one it refuses
 *  before parsing, since parsing an attacker-sized string is a CPU abuse
 *  vector. */
const nextFrameId = (): string => `f${(++frameSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`

type RefusedEnv = {
  code?: string
  /** our frame id, echoed back — authoritative when present */
  k?: string
  max?: number
  got?: number
  bytes?: number
  retryInMs?: number
}

export class OnlineTransport implements Transport {
  readonly kind = 'online'
  status: OnlineStatus = 'connecting'
  onStatus: ((s: OnlineStatus) => void) | null = null
  private ws: WebSocket | null = null
  private key: CryptoKey | null = null
  /** writer signing key — null for readers (they decrypt but cannot author) */
  private signKey: CryptoKey | null = null
  private queue: Outbound[] = []
  private awaitingAck: Outbound[] = []
  /** Edits waiting to go out, in order, once each. They go as ONE frame at a
   *  time: the next goes only when this one is acked, so an ack can only mean this
   *  frame, and edits made meanwhile share the next frame. The session's log holds
   *  every one of them, so nothing here is the only copy. */
  private edits = new Map<string, Op>()
  private building = false
  /** False once a frame was given up without its answer on this connection: a late
   *  ack may then be taken for another frame's. */
  private ackExact = true
  private nextEditAt = 0
  private editTimer: ReturnType<typeof setTimeout> | null = null
  private ackTimer: ReturnType<typeof setTimeout> | null = null
  private stalls = 0
  /** The final text of an edit frame, encrypted and signed. One edit larger than
   *  this goes on its own. The relay takes 1,900,000; a smaller frame also gets
   *  through a slow connection between two keepalives. */
  static EDIT_FRAME = 500_000
  /** The relay takes 200 frames (it drops the rest without a reply) and 8 MiB per
   *  10 s from one connection, and presence counts too. This leaves it a third. */
  static EDIT_GAP_MS = 75
  static EDIT_BYTES_PER_MS = 600
  /** How long an ack may take, plus a millisecond for each 20 characters. */
  static ACK_WAIT_MS = 20_000
  /** Reconnects in a row for a missing ack. After that the edits stay in the log
   *  for the next reconnect. */
  static MAX_STALLS = 3
  private paused = false
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private lastLimitNotice = 0
  private static readonly MAX_RETRIES = 4
  private closed = false
  private backoff = 800
  private url = ''
  // Heartbeat: ping the relay (which auto-responds "pong" without waking the
  // Durable Object) so idle connections stay alive; if a pong does not come
  // back before the next tick the socket is treated as dead and reconnected,
  // rather than waiting out a TCP timeout that can take minutes.
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private awaitingPong = false
  private static readonly PING_MS = 25_000
  /** the key THIS socket signs with — used to recognise our own revocation */
  myPub: string | null = null
  /**
   * Replay bookmark — MEMORY ONLY, deliberately: it is valid only alongside
   * the in-memory CRDT state it was earned with. A fresh join replays from the
   * room's snapshot (or 0); reconnects of THIS session resume from here.
   */
  private bookmark = new Bookmark()
  /** What this room is known to hold, because it sent or acknowledged it: edits
   *  (`actor:seq`), and of each actor all up to a number. A reconnect sends only
   *  the rest (session.onRelayReady). */
  private roomHas = new Set<string>()
  private roomVV: Record<string, number> = {}
  /** Frames are handled strictly one after another. Decryption is asynchronous, and
   *  a `ready` or an ack must not overtake the edits that came before it. */
  private inbox: Promise<void> = Promise.resolve()
  private docId = ''
  private inReplay = true
  private snapInFlight = false
  private onFrame: (f: Frame) => void
  private hooks: {
    onSnap: (doc: DashDoc, state: SyncStateJSON) => void
    getSnapshot: () => { doc: DashDoc; state: SyncStateJSON }
    onOpen: () => void
    /** the room holds these (actor,seq) pairs, and each actor's up to `upTo`;
     *  return true if it lacks something the log cannot give it (storeFork) */
    onReady: (seen: Set<string>, seq: number, upTo: Record<string, number>) => boolean
    /** the room gave these edits a number */
    onStored?: (ops: Op[]) => void
    /** what to call once the state as it is now is stored, or is too large to be (storeFork) */
    onSnapshot?: () => (tooLarge?: boolean) => void
    /** `opts.snapshot`: the refused frame was the whole workbook, not an edit */
    onRefused?: (code: RefusalCode, ops: Op[] | null, opts?: { snapshot?: boolean }) => void
  }
  private auth?: AuthSpec
  private keyB64: string

  // NB: fields are declared and assigned explicitly rather than through
  // constructor parameter properties — the node type-stripping loader that
  // runs scripts/test-dash-sync.ts rejects that syntax outright.
  constructor(
    room: string,
    keyB64: string,
    docId: string,
    onFrame: (f: Frame) => void,
    hooks: OnlineTransport['hooks'],
    auth?: AuthSpec,
  ) {
    this.keyB64 = keyB64
    this.docId = docId
    this.onFrame = onFrame
    this.hooks = hooks
    this.auth = auth
    this.writeReadyP = new Promise<void>((r) => { this.resolveWriteReady = r })
    void this.init(room)
  }

  /** Credentials a blob layer would need: the relay origin, room name, the
   *  possession-proof token, and the raw room key. dash does not offload
   *  assets yet; the accessor exists so that layer needs no transport change.
   *  `tok` is the write ticket when this socket proved its key, else the read
   *  token — the same rule as the kernel transport, so the day dash offloads
   *  assets it inherits the ticketed path without a wire change. */
  blobCreds(): { base: string; room: string; tok: string; rawKey: Uint8Array } | null {
    if (!this.roomName || !this.tokValue) return null
    return {
      base: this.originValue,
      room: this.roomName,
      tok: this.writeTicket || this.tokValue,
      rawKey: b64u.dec(this.keyB64),
    }
  }
  /** Resolves once uploads may proceed: the ticket arrived, or `ready` came
   *  without a challenge (older relay, or we are a reader). Mirrors the kernel. */
  writeReady(): Promise<void> {
    return this.writeReadyP
  }
  private writeReadyP: Promise<void>
  private resolveWriteReady: () => void = () => {}
  private roomName = ''
  private tokValue = ''
  private originValue = ''
  /** relay-issued blob write ticket; null until a PROVEN socket is handed one */
  private writeTicket: string | null = null
  /** `w`-room: the relay's stamps mean something; unstamped content frames are
   *  refused. Legacy `r` rooms sign nothing and stay on the older trust model. */
  private signedRoom = false

  private async init(room: string) {
    const raw = b64u.dec(this.keyB64)
    this.key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
    const tokDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw as BufferSource))
    const tok = b64u.enc(tokDigest.slice(0, 18))
    try {
      const u = new URL(room.replace(/^ws/, 'http'))
      this.originValue = u.origin
      this.roomName = u.pathname.replace(/^\/d\//, '')
      this.tokValue = tok
      this.signedRoom = this.roomName[0] === 'w'
    } catch { /* malformed room url — blobs simply stay unavailable */ }
    // Writers sign op frames; readers omit auth and the relay drops their
    // writes. Two writer shapes: DIRECT (the presented key hash-matches the
    // room commitment — the owner, or a legacy shared-writer copy) and CHAIN
    // (a member: this device's key, plus the owner-signed invite and the
    // invite-signed delegation of the device key — verified by the relay).
    const a = this.auth
    if (a?.kind === 'direct') {
      if (a.priv) { try { this.signKey = await importSignKey(a.priv) } catch { this.signKey = null } }
      this.myPub = a.pub
      // bt=1: we understand the blob write ticket. The relay only starts
      // REQUIRING it for uploads once a PROVEN writer has said so — the kernel
      // transport sends it too; the two clients must spell the wire the same
      // (scripts/test-relay-protocol.ts).
      this.url = `${room}?tok=${tok}&bt=1&w=${a.pub}`
    } else if (a?.kind === 'chain') {
      const id = await deviceIdentity(this.docId)
      try { this.signKey = await importSignKey(id.priv) } catch { this.signKey = null }
      this.myPub = id.pub
      const iv = a.invite
      const dg = await signText(iv.priv, `dlg.${id.pub}`)
      this.url = `${room}?tok=${tok}&bt=1&w=${id.pub}&o=${a.owner}` +
        `&ivp=${iv.pub}&ivr=${iv.role}&ive=${iv.exp ?? 0}&ivs=${iv.sig}&dg=${dg}`
    } else {
      this.url = `${room}?tok=${tok}`
    }
    this.connect()
  }

  /** Only find out whether a relay answers: ask for no replay, store nothing. */
  skipHistory() { this.asking = true }
  private asking = false

  private setStatus(s: OnlineStatus) {
    this.status = s
    this.onStatus?.(s)
  }

  private connect() {
    if (this.closed) return
    this.setStatus('connecting')
    let ws: WebSocket
    try {
      const since = this.asking ? Number.MAX_SAFE_INTEGER : this.bookmark.since()
      if (!since) this.forgetRoom() // all of it is sent again
      ws = netWebSocket(`${this.url}&since=${since}`)
    } catch {
      // Offline is a decision, not an outage: retrying would spin until the
      // switch flips, and net.ts has closed anything already open anyway.
      if (!offlineEnabled()) this.retry()
      return
    }
    this.ws = ws
    this.inReplay = true
    ws.onopen = () => {
      this.backoff = 800
      // Acks do not survive the socket: whatever was un-acked is unknowable
      // now, and a stale entry would mis-name a later refusal. Delivery of
      // those ops is the log's job anyway (session.onRelayReady re-sends).
      this.awaitingAck = []
      this.ackExact = true
      this.fork = null
      this.setStatus('open')
      // Edits made while away go out together at `ready`, from the log. Waiting
      // presence is out of date, and enough of it would use up the frame limit.
      this.edits.clear()
      this.stopAckWait()
      this.queue = this.queue.filter((o) => o.snap)
      for (const out of this.queue.splice(0)) this.write(out)
      this.startHeartbeat(ws)
      this.hooks.onOpen()
    }
    ws.onmessage = (ev) => {
      const data = String(ev.data)
      if (data === 'pong') { this.awaitingPong = false; return }
      this.inbox = this.inbox.then(() => this.onEnvelope(data, ws)).catch((e) => console.warn('[bento-sync] a frame was not applied', e))
    }
    const drop = () => {
      if (this.ws !== ws) return
      this.stopHeartbeat()
      this.stopAckWait()
      this.ws = null
      this.setStatus('closed')
      this.retry()
    }
    ws.onclose = drop
    ws.onerror = drop
  }

  private startHeartbeat(ws: WebSocket) {
    this.stopHeartbeat()
    this.awaitingPong = false
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
      if (this.awaitingPong) {
        // no pong since the last ping → the socket is half-open; force a close
        // so onclose fires and we reconnect, rather than hanging silently
        try { ws.close() } catch { /* already gone */ }
        return
      }
      this.awaitingPong = true
      try { ws.send('ping') } catch { /* send failed → onclose handles it */ }
    }, OnlineTransport.PING_MS)
  }

  private stopHeartbeat() {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
    this.awaitingPong = false
  }

  private retry() {
    if (this.closed) return
    setTimeout(() => this.connect(), this.backoff)
    this.backoff = Math.min(this.backoff * 1.8, 30000)
  }

  /**
   * The relay refused a frame. Handling this is not optional politeness: when
   * the relay dropped oversize/over-quota frames SILENTLY, the sender got no
   * ack, the peer stayed behind, its catch-up asked for the very same op, and
   * the sender re-sent the identical doomed frame forever.
   */
  private handleRefusal(env: RefusedEnv) {
    if ((env.code as string) === 'snap-ahead') {
      // the relay refused a snapshot claiming a seq it has not reached — nothing
      // lost, the log is intact; loud because this copy's counter drifted
      console.warn('[bento-sync] relay refused a snapshot ahead of the room’s seq — nothing lost', env)
      return
    }
    if (env.code === 'rate-limited') {
      this.throttle(typeof env.retryInMs === 'number' ? env.retryInMs : 10_000, env.k)
      return
    }
    if (env.code !== 'too-large' && env.code !== 'storage-failed' && env.code !== 'room-full') {
      // a code from a newer relay: no recovery we can invent is better than
      // leaving the op in the log, where the next catch-up retries it honestly
      console.warn('[bento-sync] relay refused a frame:', env.code)
      return
    }
    const culprit = this.matchRefused(env)
    if (culprit) {
      this.awaitingAck = this.awaitingAck.filter((o) => o !== culprit)
      this.stopAckWait()
      if (env.code === 'too-large' && culprit.ops!.length > 1) {
        // a relay with a smaller limit: smaller frames from now on, these edits first
        this.frameMax = Math.min(this.frameMax, culprit.text.length) >> 1
        this.edits = new Map([...culprit.ops!.map((o) => [`${o.a}:${o.s}`, o] as const), ...this.edits])
        this.pump()
        return
      }
      this.pump()
    }
    if (culprit?.stored) {
      // What a saved copy brought. The next connection sends it again, except when it
      // is too large, which it would be each time. A snapshot can still make a full
      // room smaller.
      if (env.code === 'too-large') culprit.stored(true)
      else void this.uploadSnapshot()
    }
    console.warn(`[bento-sync] relay refused a frame (${env.code})`, env)
    // No matched op for a whole-frame refusal = the frame was a snapshot (ops
    // are tracked and matched by id; snapshots are never acked). Lets the editor
    // word it "the workbook is too large" rather than "that change is too large".
    const edit = culprit?.stored ? null : culprit
    this.hooks.onRefused?.(env.code, edit?.ops ?? null, edit ? undefined : { snapshot: true })
  }

  /**
   * Which frame does this refusal name? Exact when the relay echoed our id;
   * otherwise the head of the ack queue CONFIRMED against the size it
   * reported. Ambiguity → null → the ops stay in the log, because a wrong drop
   * is silent permanent divergence.
   */
  private matchRefused(env: RefusedEnv): Outbound | null {
    if (env.k) return this.awaitingAck.find((o) => o.id === env.k) ?? null
    const byText = typeof env.got === 'number'
    const want = byText ? env.got! : typeof env.bytes === 'number' ? env.bytes : null
    const size = (o: Outbound) => (byText ? o.text.length : o.bytes)
    const head = this.awaitingAck[0] ?? null
    if (want === null) return head // room-full carries no size — order is all we have
    if (head && size(head) === want) return head
    return this.awaitingAck.find((o) => size(o) === want) ?? null
  }

  /** Rate limited: hold everything for the window, then replay what we sent
   *  into it. Un-acked frames may or may not have landed — re-sending is safe
   *  (the CRDT dedups by actor:seq) and losing them silently is not. */
  private throttle(ms: number, id?: string) {
    const wait = Math.min(Math.max(ms, 1000), 60_000)
    // When the relay names some other frame, ours still gets its own answer.
    if (!id || this.awaitingAck.some((o) => o.id === id)) {
      this.stopAckWait()
      if (!id) this.ackExact = false
      const mine = this.awaitingAck.splice(0)
      const again = mine.filter((o) => ++o.tries <= OnlineTransport.MAX_RETRIES)
      if (again.length < mine.length) { this.stall(); return } // still in the session's log
      this.queue = [...again, ...this.queue]
    }
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.paused = true
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null
      this.paused = false
      for (const out of this.queue.splice(0)) this.write(out)
      this.pump()
    }, wait)
    // transient and self-healing, so say it at most once a minute
    const now = Date.now()
    if (now - this.lastLimitNotice > 60_000) {
      this.lastLimitNotice = now
      this.hooks.onRefused?.('rate-limited', null)
    }
  }

  /** write now, or park it (disconnected, or inside a rate-limit backoff) */
  private write(out: Outbound) {
    if (!this.paused && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(out.text)
      } catch {
        this.park(out) // send threw → onclose will reconnect and flush
        return
      }
      if (out.ops) {
        this.awaitingAck.push(out)
        this.nextEditAt = Date.now() + Math.max(OnlineTransport.EDIT_GAP_MS, out.text.length / OnlineTransport.EDIT_BYTES_PER_MS)
        this.ackTimer = setTimeout(() => this.stall(), OnlineTransport.ACK_WAIT_MS + out.text.length / 20)
      }
      return
    }
    this.park(out)
  }

  // --- edits, one frame at a time ---------------------------------------------

  private frameMax = OnlineTransport.EDIT_FRAME
  private editHead: Frame | null = null
  /** goes before the next edit frame, one at a time as they do (storeFork) */
  private fork: Outbound | null = null

  /** Send the next edit frame, if nothing is in its way. */
  private pump() {
    const ws = this.ws
    if (this.building || !(this.edits.size || this.fork) || this.awaitingAck.length || this.queue.some((o) => o.ops)) return
    if (this.paused || this.inReplay || this.editTimer || ws?.readyState !== WebSocket.OPEN) return
    const wait = this.nextEditAt - Date.now()
    if (wait > 0) {
      this.editTimer = setTimeout(() => { this.editTimer = null; this.pump() }, wait)
      return
    }
    if (this.fork) {
      const out = this.fork
      this.fork = null
      this.write(out)
      return
    }
    this.building = true
    void this.buildEdits().catch(() => null).then((out) => {
      this.building = false
      // anything that changed meanwhile starts over: nothing has left `edits` yet
      if (!out || this.ws !== ws || this.paused || this.inReplay) { if (out) this.pump(); return }
      for (const o of out.ops!) this.edits.delete(`${o.a}:${o.s}`)
      this.write(out)
    })
  }

  /** The first edits that fit in one frame, by the size of its final text. */
  private async buildEdits(): Promise<Outbound | null> {
    const ops: Op[] = []
    let size = 0
    for (const op of this.edits.values()) { // a first guess: encryption and base64 add a third
      size += (JSON.stringify(op).length * 4) / 3
      if (ops.length && size > this.frameMax) break
      ops.push(op)
    }
    for (let n = ops.length; ; n >>= 1) {
      const part = ops.slice(0, n)
      const enc = await this.encrypt(JSON.stringify({ ...this.editHead, ops: part }))
      if (!enc) return null
      const id = nextFrameId()
      const env: Record<string, unknown> = { k: id, p: 1, ...enc }
      // sign the ciphertext so the relay verifies authorship while blind.
      if (this.signKey) env.g = await signFrame(this.signKey, enc.i, enc.d)
      const text = JSON.stringify(env)
      if (text.length <= this.frameMax || n === 1) return { id, text, ops: part, bytes: enc.i.length + enc.d.length, tries: 0, i: enc.i }
    }
  }

  private stopAckWait() {
    if (this.ackTimer) { clearTimeout(this.ackTimer); this.ackTimer = null }
  }

  /** No ack: the relay dropped the frame, or the connection is dead. A new
   *  connection sends what the room lacks, and no late ack can be mistaken for
   *  another frame's. */
  private stall() {
    this.stopAckWait()
    if (this.stalls++ < OnlineTransport.MAX_STALLS) { this.ws?.close(); return }
    this.awaitingAck = []
    this.ackExact = false
    this.pump()
  }

  private park(out: Outbound) {
    this.queue.push(out)
    if (this.queue.length > 500) this.queue.shift()
  }

  private async onEnvelope(text: string, ws: WebSocket) {
    let env: {
      i?: string; d?: string; q?: number; snap?: number; ctl?: string; p?: string
      /** the writer signature the relay VERIFIED before fanning this out */
      g?: string
      /** blob write ticket — only ever sent to a socket that proved its key */
      wt?: string
      /** possession nonce on `ready`: sign it to prove the `?w=` key is ours */
      c?: string
    } & RefusedEnv
    try {
      env = JSON.parse(text)
    } catch {
      return
    }
    // the owner revoked a key; if it is OURS, stand down for good (the relay
    // refuses our reconnects anyway — don't retry into a wall of 403s)
    if (env.ctl === 'revoked') {
      if (env.p && env.p === this.myPub) {
        console.info('[bento-sync] this copy’s access was revoked by the owner')
        this.close()
        return
      }
      // a removal re-mints the room's blob ticket; the relay sends the
      // replacement to PROVEN sockets only
      if (typeof env.wt === 'string') this.writeTicket = env.wt
      return
    }
    // from a connection that is gone: the next one gets it again
    if (this.ws !== ws) return
    // The ticket arrives on its own frame, after `prove` — never on `ready`.
    // See the kernel transport for why a hash-match on ?w= is not possession.
    if (env.ctl === 'wt') {
      if (typeof env.wt === 'string') this.writeTicket = env.wt
      this.resolveWriteReady()
      return
    }
    if (env.ctl === 'refused') {
      this.handleRefusal(env)
      return
    }
    if (env.ctl === 'ack' || env.ctl === 'ready') {
      // one ack = the oldest un-acked persisted frame landed
      const acked = env.ctl === 'ack' ? this.awaitingAck.shift() : undefined
      if (env.ctl === 'ack') {
        if (acked && this.ackExact) {
          this.numbered(acked.ops!)
          acked.stored?.()
        }
        this.stopAckWait()
        this.stalls = 0
        this.pump()
      }
      if (typeof env.q === 'number') {
        if (env.ctl === 'ack') this.bookmark.saw(env.q, acked?.i ?? null, true)
        else if (!this.bookmark.ready(env.q)) {
          // The room was made anew and this replay left some of it out. The next
          // connection asks for all of it; until then nothing is sent (inReplay).
          this.forgetRoom()
          this.ws?.close()
          return
        }
        if (env.ctl === 'ready') this.inReplay = false
        if (acked?.stored) void this.uploadSnapshot() // instead of the whole state twice
        else this.maybeSnapshot(env.q)
      }
      if (env.ctl === 'ready') {
        this.edits.clear() // onReady sends them again, in log order
        // `c` is the relay's possession challenge. Answer it and the ticket
        // follows on its own `wt` frame; no `c` = older relay or a reader, and
        // uploads take the room token, so writes are released now.
        if (typeof env.c === 'string' && this.signKey && this.roomName) {
          void this.prove(env.c)
        } else {
          this.resolveWriteReady()
        }
        const owesFork = this.hooks.onReady(this.roomHas, env.q ?? 0, this.roomVV)
        if (this.closed) return // it only wanted to know
        // fresh rooms and just-merged forks get a snapshot immediately so late
        // joiners converge without needing the full op log
        if (owesFork) void this.storeFork()
        else if (env.q === 0) void this.uploadSnapshot()
      }
      return
    }
    if (!env.i || !env.d || !this.key) return
    if (typeof env.q === 'number' && env.snap !== 1) this.bookmark.check(env.q, env.i)
    // to be called once this frame is in this copy
    const have = () => { if (typeof env.q === 'number') this.bookmark.saw(env.q, env.i!, env.snap !== 1) }
    let payload: unknown
    try {
      const pt = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64u.dec(env.i) as BufferSource },
        this.key,
        b64u.dec(env.d) as BufferSource,
      )
      payload = JSON.parse(new TextDecoder().decode(pt))
    } catch {
      have() // wrong key / corrupted: nobody can read it, so nothing is missing without it
      return
    }
    if (this.ws !== ws) return
    if (env.snap === 1) {
      if (!this.vouched(env)) return
      const s = payload as { doc: DashDoc; state: SyncStateJSON }
      if (s && s.doc && s.state) {
        if (s.state.v > SYNC_V) return // see below
        this.hooks.onSnap(s.doc, s.state)
        // It stands in for all edits before it, and those after it follow. So the
        // room holds nothing else, whatever it held when we last saw it.
        this.forgetRoom()
        this.roomHolds(s.state)
      }
      have()
      return
    }
    const frame = payload as Frame
    // From a later version of the app: not in this copy, so not counted, and this
    // copy stores no snapshot in its place.
    if ((frame.pv ?? 0) > SYNC_V) return
    // Decrypting proves the sender holds the READ key, which every copy does.
    // Authorship is the relay's to vouch for; refuse content frames without
    // its stamp. Same rule and same reasons as the kernel transport.
    if ((frame.t === 'ops' || frame.t === 'snap') && !this.vouched(env)) return
    if (typeof env.q === 'number' && frame.t === 'ops') {
      this.numbered(frame.ops)
    }
    this.onFrame(frame) // may throw, and then the frame is not counted
    if (typeof env.q === 'number' && frame.t === 'snap') this.roomHolds(frame.state)
    have()
  }

  private numbered(ops: Op[]) {
    for (const o of ops) this.roomHas.add(`${o.a}:${o.s}`)
    this.hooks.onStored?.(ops)
  }

  private forgetRoom() { this.roomHas = new Set(); this.roomVV = {} }

  /** The room has a whole state: a snapshot, or what a copy stored (storeFork). */
  private roomHolds(s: SyncStateJSON) {
    if (s?.v !== SYNC_V) return
    for (const [a, n] of Object.entries(s.vv ?? {})) if (n > (this.roomVV[a] ?? 0)) this.roomVV[a] = n
    for (const o of Array.isArray(s.wait) ? s.wait : []) this.roomHas.add(`${o?.a}:${o?.s}`)
  }

  /** In a signed room the relay stamps exactly what it checked: `q` on a
   *  persisted frame, an echoed `g` on a verified ephemeral one. Unstamped
   *  content-bearing frames came from someone with the room key and nothing
   *  more. Legacy `r` rooms have no signatures to check. */
  private vouched(env: { q?: number; g?: string }): boolean {
    return !this.signedRoom || typeof env.q === 'number' || typeof env.g === 'string'
  }

  /** Answer the relay's possession challenge: `prove.<nonce>.<room>` signed
   *  with the key presented as `?w=`. Room name in the text → no cross-room
   *  replay; nonce single-use → no same-room replay. */
  private async prove(nonce: string) {
    if (!this.signKey || !this.ws) return
    try {
      const g = await signWith(this.signKey, `prove.${nonce}.${this.roomName}`)
      this.ws.send(JSON.stringify({ ctl: 'prove', g }))
    } catch {
      this.resolveWriteReady()
    }
  }

  /**
   * Store what this copy holds and the room lacks, when it is not in the session's
   * log as edits: what a saved copy brings along, and what a room that was made anew
   * has lost. It goes into the room's log like an edit does, as one frame that holds
   * the whole state: so it has a number and an ack, whoever is here gets it, and no
   * snapshot that lacks it can take its place.
   */
  private async storeFork() {
    const ws = this.ws
    const covered = this.hooks.onSnapshot?.() ?? (() => {})
    if (this.signedRoom && !this.signKey) { covered(); return } // it cannot write, so it owes nothing
    const snap = this.hooks.getSnapshot()
    const stored = (tooLarge = false) => { if (!tooLarge) this.roomHolds(snap.state); covered(tooLarge) }
    const enc = await this.encrypt(JSON.stringify({ t: 'snap', a: 'fork', pv: SYNC_V, ...snap }))
    if (!enc) return
    const id = nextFrameId()
    const env: Record<string, unknown> = { k: id, p: 1, ...enc }
    if (this.signKey) env.g = await signFrame(this.signKey, enc.i, enc.d)
    if (this.ws !== ws) return // still owed: the next connection sends it
    const out: Outbound = { id, text: JSON.stringify(env), ops: [], bytes: enc.i.length + enc.d.length, tries: 0, i: enc.i, stored }
    if (out.text.length > RELAY_FRAME) { // not sent at all: the relay may hang up over it, each time
      stored(true)
      this.hooks.onRefused?.('too-large', null, { snapshot: true })
      return
    }
    this.fork = out
    this.pump()
  }

  /** every SNAP_EVERY persisted ops, upload a fresh encrypted snapshot */
  private maybeSnapshot(q: number) {
    if (this.asking || q === 0 || q % SNAP_EVERY !== 0) return
    void this.uploadSnapshot()
  }

  /**
   * Encrypt + store the current (doc, state) as the room's snapshot.
   *
   * THE RULE: the relay deletes every edit up to the number the snapshot is stored
   * under, so none goes out unless it holds all of them. The number is therefore
   * never passed in. It is what this copy has applied without a gap (Bookmark.at),
   * read in the same instant as the document and the connection. No snapshot is
   * always safe: the edits stay in the room.
   */
  async uploadSnapshot() {
    if (this.snapInFlight) return
    this.snapInFlight = true
    try {
      const ws = this.ws
      const q = this.bookmark.at()
      if (this.inReplay || q < 0 || ws?.readyState !== WebSocket.OPEN) return
      const snap = this.hooks.getSnapshot()
      const text = await this.encrypt(JSON.stringify(snap))
      if (text) {
        // named (`k`), so that a refusal can say it was this one
        const id = nextFrameId()
        const env: Record<string, unknown> = { k: id, snap: 1, q, i: text.i, d: text.d }
        if (this.signKey) env.g = await signFrame(this.signKey, text.i, text.d)
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return // `q` is that connection's
        ws.send(JSON.stringify(env))
      }
    } finally {
      this.snapInFlight = false
    }
  }

  private async encrypt(plain: string): Promise<{ i: string; d: string } | null> {
    if (!this.key) return null
    const iv = new Uint8Array(12)
    crypto.getRandomValues(iv)
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      this.key,
      new TextEncoder().encode(plain),
    )
    return { i: b64u.enc(iv), d: b64u.enc(new Uint8Array(ct)) }
  }

  send(frame: Frame) {
    if (frame.t === 'ops') {
      if (this.ws?.readyState !== WebSocket.OPEN) return // `ready` sends them, from the log
      this.editHead = frame
      for (const o of frame.ops) this.edits.set(`${o.a}:${o.s}`, o)
      this.pump()
      return
    }
    void (async () => {
      const plain = JSON.stringify(frame)
      if (frame.t === 'snap' && tooBig(plain)) { this.hooks.onRefused?.('too-large', null); return }
      const enc = await this.encrypt(plain)
      if (!enc) return
      let env: Record<string, unknown> = enc
      const id = nextFrameId()
      if (frame.t === 'snap' && this.signKey) {
        // the fork snapshot is ephemeral but replaces what every peer holds;
        // sign it so the relay can vouch for it (peers refuse an unstamped one)
        env = { k: id, ...enc, g: await signFrame(this.signKey, enc.i, enc.d) }
      }
      this.write({ id, text: JSON.stringify(env), ops: null, bytes: enc.i.length + enc.d.length, tries: 0, snap: frame.t === 'snap' })
    })()
  }

  close() {
    this.closed = true
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = null }
    if (this.editTimer) { clearTimeout(this.editTimer); this.editTimer = null }
    this.stopAckWait()
    this.stopHeartbeat()
    this.ws?.close()
    this.ws = null
    this.setStatus('closed')
  }

  /** OWNER action: revoke one member key (or an invite key — cutting off every
   *  copy descended from that invite). Signed `rev.${pub}`; the relay stores
   *  it, drops that key's future writes/joins, and fans out a `revoked` note. */
  async revokeKey(pub: string, ownerPub: string, ownerPriv: string): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    const g = await signText(ownerPriv, `rev.${pub}`)
    this.ws.send(JSON.stringify({ ctl: 'revoke', p: pub, o: ownerPub, g }))
    return true
  }
}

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
    active = new OnlineTransport(collab.room, collab.key, docId, onFrame, {
      onSnap: (doc, state) => session.applySnapshot(doc, state),
      getSnapshot: () => session.snapshot(),
      onOpen: () => session.hello(),
      onReady: (seen, _q, upTo) => session.onRelayReady(seen, upTo),
      onStored: (ops) => session.stored(ops),
      onSnapshot: () => session.snapshotCovers(),
      onRefused: (code, ops, opts) => session.refused(code, ops, opts),
    }, authOf(collab, docId))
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
