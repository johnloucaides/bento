// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// DocStore: a document's side data, held by the HOST, per document.
//
// A document opened from disk shares one browser storage origin with every
// other local file, so anything it keeps in localStorage or IndexedDB is
// readable by any other document opened the same way. When the page runs
// under the bento/home browser extension (home/webext), the extension offers a
// small store kept in ITS origin and partitioned by the file path the browser
// reports for this page. The page never names a partition; the extension
// derives it, so one document can't reach another's entries.
//
// Exactly two entries, by name:
//   'recovery'  — the crash-recovery copy of unsaved work (autosave.ts)
//   'memberkey' — this device's member key for the document (sync/online.ts)
// Values are opaque bytes. With no such host, every caller keeps the storage
// it always used, unchanged.
//
// Wire (extension and native hosts): the page-world request/response protocol the extension's relay speaks
// (home/webext/src/relay.js) — `{__bento_tray__, dir:'req', id, op, payload}`
// answered by `{dir:'res', id, result}`, ops store.get / set / list / delete,
// bytes as Uint8Array. Under a host that framed the document, the wire is a
// MessagePort instead: docstoreport.ts.

import { PortBackend, isPortLike } from './docstoreport.ts'
import type { RecoveryChunkTransport } from './recovery-transfer.ts'
import { RECOVERY_CHUNK_BYTES, RECOVERY_MAX_BYTES, RECOVERY_MAX_CHUNKS } from './recovery-chunks.ts'

export type DocStoreName = 'recovery' | 'memberkey'

/** What became of a write: the host STORED it; the host answered and REFUSED
 *  it (e.g. too large); a NEWER write to the same name was committed first, so
 *  this older one was dropped (SUPERSEDED — the newer value is what's kept, so
 *  this is not a refusal of the document; a delete of the name while the write
 *  was still in transfer counts the same); or it never answered in time. A
 *  write that went unanswered may still complete on the host's side. */
export type SetOutcome = 'stored' | 'refused' | 'superseded' | 'unanswered'

export interface DocStore {
  /** The stored bytes, or null when the entry is absent. THROWS if the host
   *  did not answer or refused, so a caller can tell "nothing kept" apart. */
  get(name: DocStoreName): Promise<Uint8Array | null>
  set(name: DocStoreName, bytes: Uint8Array): Promise<SetOutcome>
  /** Names present for this document. THROWS if the host did not answer. */
  list(): Promise<DocStoreName[]>
  /** Whether the host removed it (true also when it was already absent). */
  delete(name: DocStoreName): Promise<boolean>
}
// While a host with this store is present, callers do NOT fall back to the
// storage origin every local file shares when a request fails: a host that
// didn't answer in time may still complete the write. See autosave.ts and
// sync/online.ts deviceIdentity.

/** How long to wait, by kind of request (ms). */
export interface DocStoreTimeouts {
  /** Until the host has answered once. The first request of a page also waits
   *  on the host reading this document's file from disk, on a worker that may
   *  be starting cold. */
  firstProbe: number
  get: number
  /** A write: a base, plus a share per transfer chunk (large values travel as
   *  several runtime round trips and a commit). */
  setBase: number
  setPerChunk: number
  /** list / delete. */
  small: number
}
export const DEFAULT_TIMEOUTS: DocStoreTimeouts = { firstProbe: 15_000, get: 60_000, setBase: 10_000, setPerChunk: 2_000, small: 10_000 }
/** The transfer chunk the extension relay uses for a large value. */
const CHUNK = 3 * 1024 * 1024

const CH = '__bento_tray__'
// Distinct from the extension's own page-bridge ids, which share the channel.
const ID_PREFIX = 'bento-docstore-'
let seq = 0

type HostResult = { ok?: boolean; reason?: string; bytes?: unknown; names?: unknown;
  generation?: unknown; sizes?: unknown; tx?: unknown; size?: unknown; i?: unknown } | undefined
export type RecoveryStatus = { ok: true; generation: string | null; sizes: number[] | null } |
  { ok: false; reason: string }
export interface RecoveryTransport extends RecoveryChunkTransport {
  status(): Promise<RecoveryStatus>
}
export interface RecoveryPartReader {
  readPart(generation: string, i: number, size: number): Promise<
    { ok: true; bytes: Uint8Array } | { ok: false; reason: string }>
}
const hostFailure = (r: HostResult): { ok: false; reason: string } =>
  ({ ok: false, reason: typeof r?.reason === 'string' ? r.reason : 'timeout' })
const validGeneration = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v)
const TIMEOUT = 'timeout'

/** The extension-backed store. One round trip per call; a host that never
 *  answers resolves as a failure after a bounded wait instead of hanging. */
export class ExtensionBackend implements DocStore {
  // explicit fields, not parameter properties: node rigs run strip-only TS
  private readonly t: DocStoreTimeouts
  private answered = false
  constructor(timeouts: Partial<DocStoreTimeouts> = {}) { this.t = { ...DEFAULT_TIMEOUTS, ...timeouts } }

  private ask(op: string, payload: object, ms: number): Promise<HostResult> {
    // until the host has answered once, every request may be the slow first one
    const wait = this.answered ? ms : Math.max(ms, this.t.firstProbe)
    return new Promise((resolve) => {
      const id = `${ID_PREFIX}${Date.now()}-${seq++}`
      const onMessage = (ev: MessageEvent) => {
        const d = ev.data as Record<string, unknown> | null
        if (ev.source !== window || !d || d[CH] !== true || d.dir !== 'res' || d.id !== id) return
        window.removeEventListener('message', onMessage)
        clearTimeout(timer)
        this.answered = true
        resolve(d.result as HostResult)
      }
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMessage)
        resolve({ ok: false, reason: TIMEOUT })
      }, wait)
      window.addEventListener('message', onMessage)
      window.postMessage({ [CH]: true, dir: 'req', id, op, payload }, '*')
    })
  }

  /** Explicitly negotiated experimental recovery transport. Existing callers
   * still use ordinary get/set/delete. Never infer support from 'store'. */
  recoveryTransport(): RecoveryTransport {
    return {
      status: async () => {
        const r = await this.ask('store.recovery.status', {}, this.t.small)
        if (!r?.ok) return hostFailure(r)
        if (!(r.generation === null || validGeneration(r.generation)) ||
          !(r.sizes === null || (Array.isArray(r.sizes) && r.sizes.length <= RECOVERY_MAX_CHUNKS &&
            r.sizes.every(n => Number.isInteger(n) && n >= 0 && n <= RECOVERY_CHUNK_BYTES) &&
            r.sizes.reduce((a, b) => a + b, 0) <= RECOVERY_MAX_BYTES)))
          return { ok: false, reason: 'invalid response' }
        return { ok: true, generation: r.generation, sizes: r.sizes }
      },
      begin: async (expected, parts) => {
        const r = await this.ask('store.recovery.begin', { expected, parts }, this.t.small)
        if (!r?.ok) return hostFailure(r)
        if (!validGeneration(r.tx) || typeof r.size !== 'number' || !Number.isInteger(r.size) ||
          r.size < 0 || r.size > RECOVERY_MAX_BYTES) return { ok: false, reason: 'invalid response' }
        return { ok: true, tx: r.tx, size: r.size }
      },
      stage: async (tx, i, bytes) => {
        if (bytes.length > RECOVERY_CHUNK_BYTES) return { ok: false, reason: 'chunk too large' }
        const r = await this.ask('store.recovery.stage', { tx, i, bytes }, this.t.setBase + this.t.setPerChunk)
        return r?.ok === true ? { ok: true } : hostFailure(r)
      },
      commit: async tx => {
        const r = await this.ask('store.recovery.commit', { tx }, this.t.setBase)
        if (!r?.ok) return hostFailure(r)
        return validGeneration(r.generation) && r.generation === tx
          ? { ok: true, generation: r.generation } : { ok: false, reason: 'invalid response' }
      },
      abort: async tx => {
        const r = await this.ask('store.recovery.abort', { tx }, this.t.small)
        return r?.ok === true ? { ok: true } : hostFailure(r)
      },
    }
  }

  recoveryPartReader(): RecoveryPartReader {
    return {
      readPart: async (generation, i, size) => {
        if (!validGeneration(generation) || !Number.isInteger(i) || i < 0 || i >= RECOVERY_MAX_CHUNKS ||
            !Number.isInteger(size) || size < 0 || size > RECOVERY_CHUNK_BYTES)
          return { ok: false, reason: 'bad request' }
        const r = await this.ask('store.recovery.readPart', { generation, i }, this.t.get)
        if (!r?.ok) return hostFailure(r)
        if (r.generation !== generation || r.i !== i ||
            !(r.bytes instanceof Uint8Array) || r.bytes.byteLength !== size)
          return { ok: false, reason: 'invalid response' }
        return { ok: true, bytes: r.bytes }
      },
    }
  }

  async get(name: DocStoreName): Promise<Uint8Array | null> {
    const r = await this.ask('store.get', { name }, this.t.get)
    if (!r?.ok) throw new Error(`DocStore get ${name}: ${r?.reason ?? 'no answer'}`)
    return r.bytes instanceof Uint8Array ? r.bytes : null
  }

  async set(name: DocStoreName, bytes: Uint8Array): Promise<SetOutcome> {
    const ms = this.t.setBase + this.t.setPerChunk * Math.ceil(bytes.length / CHUNK)
    const r = await this.ask('store.set', { name, bytes }, ms)
    if (r?.ok === true) return 'stored'
    if (r?.reason === TIMEOUT) return 'unanswered'
    // two overlapping writes: the host keeps the newer and drops this one
    if (r?.reason === 'superseded') return 'superseded'
    // The entry was deleted between two chunks of this write, which cancels the
    // transfer: the next chunk is 'gone', or the commit 'incomplete'. That says
    // nothing about the document. Not resent here: the usual cause is a save, and
    // this copy may be older than the file it wrote. The next edit writes again.
    if (r?.reason === 'gone' || r?.reason === 'incomplete') return 'superseded'
    return 'refused'
  }

  async list(): Promise<DocStoreName[]> {
    const r = await this.ask('store.list', { prefix: '' }, this.t.small)
    if (!r?.ok || !Array.isArray(r.names)) throw new Error(`DocStore list: ${r?.reason ?? 'no answer'}`)
    return r.names.filter((n): n is DocStoreName => n === 'recovery' || n === 'memberkey')
  }

  async delete(name: DocStoreName): Promise<boolean> {
    const r = await this.ask('store.delete', { name }, this.t.small)
    return r?.ok === true
  }
}

let cached: DocStore | null | undefined

/** The host's DocStore for this page, or null when there is none — in which
 *  case the caller uses the storage it always did. Decided once per page: the
 *  host announces its capabilities before the document's runtime boots.
 *
 *  Two hosts, two transports. A host that framed this document (bento/home in
 *  a browser) defines `window.__bentoDocStore` whose `take()` hands over, once,
 *  the MessagePort it transferred at boot: the store speaks over that port and
 *  nothing else (docstoreport.ts). Otherwise a host that announces
 *  `window.__bentoHost.ops` including 'store' (the extension, native hosts) is
 *  spoken to by postMessage on this window. A document saved before the port
 *  existed never reads `__bentoDocStore`, so under the framing host it keeps
 *  the storage it always had. */
export function docStore(): DocStore | null {
  if (cached !== undefined) return cached
  const offer = (globalThis as { __bentoDocStore?: { take?: unknown } }).__bentoDocStore
  if (offer && typeof offer.take === 'function') {
    let port: unknown = null
    try { port = (offer.take as () => unknown)() } catch { /* nothing offered */ }
    if (isPortLike(port)) return (cached = new PortBackend(port))
  }
  const host = (globalThis as { __bentoHost?: { ops?: readonly string[] } }).__bentoHost
  const can = typeof window !== 'undefined' && typeof window.postMessage === 'function' &&
    Array.isArray(host?.ops) && host.ops.includes('store')
  cached = can ? new ExtensionBackend() : null
  return cached
}

/** No legacy/native/port host is opted in implicitly. Production extension
 * does not announce this capability yet. Probe status after selection. */
export function negotiatedRecoveryTransport(store: DocStore | null): RecoveryTransport | null {
  const host = (globalThis as { __bentoHost?: { ops?: readonly string[] } }).__bentoHost
  return store instanceof ExtensionBackend && Array.isArray(host?.ops) &&
    host.ops.includes('recovery-delta-v1') ? store.recoveryTransport() : null
}

/** Separately advertised streaming reads. Do not infer support from delta. */
export function negotiatedRecoveryPartReader(store: DocStore | null): RecoveryPartReader | null {
  const host = (globalThis as { __bentoHost?: { ops?: readonly string[] } }).__bentoHost
  return store instanceof ExtensionBackend && Array.isArray(host?.ops) &&
    host.ops.includes('recovery-delta-v1') && host.ops.includes('recovery-stream-read-v1')
    ? store.recoveryPartReader() : null
}

/** Forget the decision above. For rigs that toggle the host between cases. */
export function resetDocStoreForTest(store?: DocStore | null): void {
  cached = store
}

const enc = new TextEncoder()
const dec = new TextDecoder()

/** A JSON value from the store, or null when absent or unreadable. THROWS if
 *  the host could not answer. */
export async function getJSON<T>(store: DocStore, name: DocStoreName): Promise<T | null> {
  const bytes = await store.get(name)
  if (!bytes) return null
  try { return JSON.parse(dec.decode(bytes)) as T } catch { return null }
}

/** Store a JSON value. */
export function setJSON(store: DocStore, name: DocStoreName, value: unknown): Promise<SetOutcome> {
  return store.set(name, enc.encode(JSON.stringify(value)))
}
