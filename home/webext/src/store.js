// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// DocStore, the extension backend: what a document keeps beside itself —
// its CRASH RECOVERY and its collab MEMBER KEY, nothing else — stored in THIS
// extension's origin rather than the page's. (Version history lives in the
// file itself: maintainer ruling, 2026-10-10.)
//
// WHY HERE. Every document opened from disk shares one storage origin
// (docs/DECISIONS.md, 2026-10-04), so a page-side store is a store every
// local HTML file can read. The extension has an origin of its own, and the
// browser tells it which file is asking (`sender.url`, stamped, not
// forgeable by the page). So each document gets a PARTITION keyed by its
// absolute path, derived here from the sender and never from the payload,
// and the page can only ever reach its own. A document id the page supplies
// is never a key: it is page data, and a hostile local file could claim
// another deck's.
//
// The kernel's DocStore interface (agreed 2026-09-26) is four operations,
// bytes both ways: get(name) → bytes|null, set(name, bytes), list(prefix) →
// names, delete(name). The names are exactly NAMES; values are opaque —
// stored blindly, never parsed. No encryption on this path: the partition is
// the isolation.
//
// TRANSPORT. Runtime messaging is JSON, so bytes cross the relay↔worker hop
// as base64, and a value over CHUNK bytes travels as numbered chunks under a
// transaction id, committed in one step: a reader sees the old value or the
// new one, never half. A transfer that began before the value now committed
// is refused as 'superseded', so a late write never replaces a newer one. Every message re-derives the partition and holds no
// state between messages (the worker is evicted at will); chunks of a
// transfer that never committed are swept by `gc`.
//
// A MOVED FILE (security ruling 2026-10-10, handoffs/…docstore-carryover).
// The partition is the path, so a moved or renamed document opens with an
// empty one. Its recovery may FOLLOW it — once — and only when all of this
// holds, every part checked by the extension, none taken from the page:
//   · the new file's #bento-doc block hashes to the hash recorded when the
//     extension last WROTE the old file (`recordSaved`, at every save it
//     performs) — the same saved document, moved; a different file, or one
//     edited elsewhere since, does not match and nothing carries;
//   · the old path is GONE, as seen through the extension's own folder grant
//     (`deps.gone`): where the old folder is not granted, or the answer is
//     anything but a definite not-found, nothing carries;
//   · the recovery was written in the last CARRY_DAYS;
//   · exactly one old partition qualifies.
// It MOVES (re-keyed, the old entry deleted), so two files can never both
// claim it. The MEMBER KEY NEVER CARRIES: a moved honest file re-enrols
// through its own invite chain, and nothing here can tell a genuine file from
// one that copied its docId. Whatever carries reaches the page through the
// kernel's restore gate like any other recovery.
//
// RETENTION. `recovery` and `memberkey` are single entries by construction.
// A partition untouched for MAX_AGE_DAYS is dropped. One whose file is gone is
// kept only while it could still carry (recovery younger than CARRY_DAYS),
// then dropped; "gone" is the grant's answer, never a guess.
//
// Pure: the IndexedDB adapter, the hash, the file reader and the grant walk
// come in as `deps`, so scripts/test-webext-store.ts drives the real code.

/** Bytes per chunk on the relay↔worker hop (before base64). */
export const CHUNK = 3 * 1024 * 1024
/** Largest value one name may hold. */
export const MAX_VALUE = 64 * 1024 * 1024
/** The only names a document may keep here. */
export const NAMES = Object.freeze(['recovery', 'memberkey'])
/** A partition untouched this long is dropped. */
export const MAX_AGE_DAYS = 30
/** A recovery older than this never follows a moved file. */
export const CARRY_DAYS = 7
const DAY = 24 * 3600 * 1000
/** A transfer that never committed is swept after this long. */
const STALE_TX_MS = 3600 * 1000

/** Names: exactly NAMES. Prefixes for list: any string, matched against NAMES. */
export const validName = (n) => typeof n === 'string' && NAMES.includes(n)
export const validPrefix = (p) => typeof p === 'string' && p.length <= 200 && !p.includes('\u0000')
export const validTx = (t) => typeof t === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(t)

const S = '\u0000'
const mKey = (path, name) => `m${S}${path}${S}${name}`
const cKey = (path, name, tx, i) => `c${S}${path}${S}${name}${S}${tx}${S}${String(i).padStart(6, '0')}`
const cPrefix = (path, name, tx) => `c${S}${path}${S}${name}${S}${tx ?? ''}`
const END = '￿'

// Internal, not yet exposed over the relay. Only recovery may use this format.
export const MAX_RECOVERY_VALUE = 256 * 1024 * 1024
const MAX_RECOVERY_CHUNKS = 4096
const recoveryName = 'recovery'
const fenceKey = path => `f${S}${path}${S}${recoveryName}`
const sealKey = path => `s${S}${path}${S}${recoveryName}`
const recoverySealed = async (path, db) => (await db.get(sealKey(path))) != null
const pendingKey = path => `q${S}${path}${S}${recoveryName}`
const refKey = (path, ref) => `r${S}${path}${S}${recoveryName}${S}${ref.tx}${S}${String(ref.i).padStart(6, '0')}`
const refPrefix = path => `r${S}${path}${S}${recoveryName}${S}`

export const toB64 = (u8) => {
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
  return btoa(s)
}
export const fromB64 = (b64) => {
  const s = atob(b64)
  const u8 = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i)
  return u8
}
const b64Len = (b64) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)

// ---------------------------------------------------------------- the ops
// Each takes the PATH the worker derived from the sender, never one from
// the page. A null path is not a document: every op refuses it.

export async function get(path, p, deps) {
  return mutate(deps, d => readHead(path, p, { ...d, experimentalReadBatch: deps.experimentalReadBatch === true && typeof deps.db.atomic === 'function' }))
}

async function readHead(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name)) return { ok: false, reason: 'bad name' }
  if (p.name === recoveryName && await recoverySealed(path, deps.db)) return { ok: true, found: false }
  const m = await deps.db.get(mKey(path, p.name))
  if (!m) return { ok: true, found: false }
  if (m.n === 1) {
    const c = await deps.db.get(m.refs ? refKey(path, m.refs[0]) : cKey(path, p.name, m.tx, 0))
    if (c == null) return { ok: false, reason: 'missing chunk' }
    return { ok: true, found: true, size: m.size, inline: c }
  }
  const batch = p.name === recoveryName && deps.experimentalRecovery === true &&
    deps.experimentalReadBatch === true ? { batch: 2 } : {}
  return { ok: true, found: true, size: m.size, tx: m.tx, n: m.n, ...batch }
}

export async function chunk(path, p, deps) {
  if (p?.count !== undefined && !deps.db.atomic) return { ok: false, reason: 'unsupported' }
  return mutate(deps, d => readChunk(path, p, d))
}

async function readChunk(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name) || !validTx(p?.tx) || !Number.isInteger(p?.i) || p.i < 0) return { ok: false, reason: 'bad request' }
  // A batched response is opt-in, recovery-only and bounded to two
  // chunks. All members use one manifest and one atomic seal check.
  if (p.count !== undefined && (p.name !== recoveryName || deps.experimentalRecovery !== true ||
      deps.experimentalReadBatch !== true || p.count !== 2))
    return { ok: false, reason: 'bad request' }
  if (p.name === recoveryName && await recoverySealed(path, deps.db)) return { ok: false, reason: 'sealed' }
  const m = await deps.db.get(mKey(path, p.name))
  if (!m || m.tx !== p.tx || p.i >= m.n) return { ok: false, reason: 'gone' } // replaced mid-read: the caller starts over
  if (p.count === 2) {
    if (p.i + 2 > m.n) return { ok: false, reason: 'bad request' }
    const data = []
    for (let i = p.i; i < p.i + 2; i++) {
      const c = await deps.db.get(m.refs ? refKey(path, m.refs[i]) : cKey(path, p.name, p.tx, i))
      if (typeof c !== 'string') return { ok: false, reason: 'missing chunk' }
      if (c.length > Math.ceil(CHUNK / 3) * 4) return { ok: false, reason: 'chunk too large' }
      data.push(c)
    }
    return { ok: true, chunks: data }
  }
  const c = await deps.db.get(m.refs ? refKey(path, m.refs[p.i]) : cKey(path, p.name, p.tx, p.i))
  return c == null ? { ok: false, reason: 'missing chunk' } : { ok: true, data: c }
}

/** The production adapter groups each mutation in one IndexedDB transaction.
 * In-memory legacy rigs may omit atomic; new recovery operations require it. */
function mutate(deps, fn) {
  return deps.db.atomic ? deps.db.atomic(db => fn({ ...deps, db })) : fn(deps)
}

/** One chunk of a transfer. Nothing is visible until `commit`. */
export async function put(path, p, deps) {
  return mutate(deps, d => putChunk(path, p, d))
}

async function putChunk(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name) || !validTx(p?.tx) || !Number.isInteger(p?.i) || p.i < 0 || typeof p?.data !== 'string') return { ok: false, reason: 'bad request' }
  if (p.name === recoveryName && await recoverySealed(path, deps.db)) return { ok: false, reason: 'sealed' }
  if (b64Len(p.data) > CHUNK) return { ok: false, reason: 'chunk too large' }
  if (p.i * CHUNK >= MAX_VALUE) return { ok: false, reason: 'too large' }
  // A later chunk must belong to an existing transfer. In particular a
  // delete of recovery cancels every staged transfer, not just its head.
  const tk = `t${S}${path}${S}${p.name}${S}${p.tx}`
  const t = await deps.db.get(tk)
  if (!t && p.i !== 0) return { ok: false, reason: 'gone' }
  await deps.db.put(cKey(path, p.name, p.tx, p.i), p.data)
  // `start` (first chunk) orders transfers; `at` is for the stale sweep.
  await deps.db.put(tk, { start: t?.start ?? deps.now(), at: deps.now() })
  return { ok: true }
}

/** Make a transfer the value of `name`: every chunk present, then one manifest write. */
export async function commit(path, p, deps) {
  return mutate(deps, d => commitChunks(path, p, d))
}

async function commitChunks(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name) || !validTx(p?.tx) || !Number.isInteger(p?.n) || p.n < 1) return { ok: false, reason: 'bad request' }
  if (p.name === recoveryName && await recoverySealed(path, deps.db)) return { ok: false, reason: 'sealed' }
  // Refuse unbounded iteration and commits of cancelled/never-started
  // transfers. Old relay clients still send the same put/commit messages.
  if (p.n > Math.ceil(MAX_VALUE / CHUNK)) return { ok: false, reason: 'too large' }
  const tk = `t${S}${path}${S}${p.name}${S}${p.tx}`
  const transfer = await deps.db.get(tk)
  if (!transfer) return { ok: false, reason: 'incomplete' }
  let size = 0
  for (let i = 0; i < p.n; i++) {
    const c = await deps.db.get(cKey(path, p.name, p.tx, i))
    if (c == null) return { ok: false, reason: 'incomplete' }
    size += b64Len(c)
  }
  if (size > MAX_VALUE) { await dropTx(path, p.name, p.tx, deps); return { ok: false, reason: 'too large' } }
  const old = await deps.db.get(mKey(path, p.name))
  // A LATE transfer — one that began before the value now committed, e.g. a
  // write the page gave up waiting for and has since sent again — must not
  // replace the newer value. Refused, and its chunks dropped; the newer one stands.
  const begun = transfer.start
  if (old && old.tx !== p.tx && begun != null && (old.at ?? 0) > begun) {
    await dropTx(path, p.name, p.tx, deps)
    return { ok: false, reason: 'superseded' }
  }
  await deps.db.put(mKey(path, p.name), { tx: p.tx, n: p.n, size, at: deps.now(),
    ...(p.name === recoveryName ? { generation: deps.txid() } : {}) })
  await deps.db.del(tk)
  if (p.name === recoveryName) {
    // Legacy full replacement invalidates a pending delta and retires all
    // referenced chunks. Internal delta writes require the real adapter.
    await clearRecoveryRefs(path, deps.db)
  }
  if (old && old.tx !== p.tx && !old.refs) await dropTx(path, p.name, old.tx, deps)
  return { ok: true }
}

/** The small case in one message: a single chunk, committed. */
export async function set(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name) || typeof p?.data !== 'string') return { ok: false, reason: 'bad request' }
  if (b64Len(p.data) > CHUNK) return { ok: false, reason: 'chunk too large' }
  const tx = deps.txid()
  return mutate(deps, async d => {
    const r = await putChunk(path, { name: p.name, tx, i: 0, data: p.data }, d)
    return r.ok ? commitChunks(path, { name: p.name, tx, n: 1 }, d) : r
  })
}

export async function list(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  const prefix = p?.prefix ?? ''
  if (!validPrefix(prefix)) return { ok: false, reason: 'bad prefix' }
  const lo = mKey(path, prefix)
  const names = (await deps.db.range(lo, `${lo}${END}`)).map(([k]) => k.slice(mKey(path, '').length))
  return { ok: true, names: names.sort() }
}

export async function remove(path, p, deps) {
  if (!path) return { ok: false, reason: 'not a document' }
  if (!validName(p?.name)) return { ok: false, reason: 'bad name' }
  return mutate(deps, d => removeEntry(path, p.name, d))
}

async function removeEntry(path, name, d) {
    await d.db.del(mKey(path, name))
    // Delete all committed, staged and orphan chunks for this exact name,
    // even if no manifest exists. Key-only scans avoid reading large media.
    for (const kind of ['c', 't']) {
      const lo = `${kind}${S}${path}${S}${name}${S}`
      if (d.db.deleteRange) await d.db.deleteRange(lo, `${lo}${END}`)
      else for (const [k] of await d.db.range(lo, `${lo}${END}`)) await d.db.del(k)
    }
    if (name === recoveryName) {
      await clearRecoveryRefs(path, d.db)
      // A durable empty generation, including when no recovery was present.
      await d.db.put(fenceKey(path), d.txid())
    }
    return { ok: true }
}

async function clearRecoveryRefs(path, db) {
  const lo = refPrefix(path)
  if (db.deleteRange) await db.deleteRange(lo, lo + END)
  else for (const [k] of await db.range(lo, lo + END)) await db.del(k)
  await db.del(pendingKey(path))
}

async function dropTx(path, name, tx, deps) {
  const lo = cPrefix(path, name, tx)
  if (deps.db.deleteRange) await deps.db.deleteRange(`${lo}${S}`, `${lo}${S}${END}`)
  else for (const [k] of await deps.db.range(`${lo}${S}`, `${lo}${S}${END}`)) await deps.db.del(k)
  await deps.db.del(`t${S}${path}${S}${name}${S}${tx}`)
}

// ---------------------------------------------------------------- internal recovery delta protocol
//
// The page will ultimately negotiate this separately. For now no message
// dispatch calls these exports. All keys are derived from the trusted path;
// manifests refer only to chunks written in that same partition. An initial
// full transfer uses the same protocol as subsequent delta transfers. Legacy
// heads have no reusable references and require an initial full transfer.

async function recoveryHead(path, db) {
  const head = await db.get(mKey(path, recoveryName))
  const generation = head?.generation ?? head?.tx ?? await db.get(fenceKey(path)) ?? null
  return { head, generation }
}

function internalRecovery(path, deps, fn) {
  if (!path) return Promise.resolve({ ok: false, reason: 'not a document' })
  if (!deps.db.atomic) return Promise.resolve({ ok: false, reason: 'unsupported' })
  return deps.db.atomic(fn)
}

/** Read only a generation and its ordered chunk lengths, never the bytes. */
export function recoveryStatus(path, _p, deps) {
  return internalRecovery(path, deps, async db => {
    if (await recoverySealed(path, db)) return { ok: false, reason: 'sealed' }
    const { head, generation } = await recoveryHead(path, db)
    return { ok: true, generation, sizes: head?.refs?.map(r => r.size) ?? null }
  })
}

// Experimental streaming reads only expose committed canonical chunk refs.
// No legacy full-value or member-key access through this operation.
export function readRecoveryPart(path, p, deps) {
  if (deps.experimentalRecovery !== true || deps.experimentalStreamRead !== true ||
      deps.experimentalFileObservation !== true || deps.experimentalHostWriteCoordination !== true)
    return Promise.resolve({ ok: false, reason: 'unsupported' })
  return internalRecovery(path, deps, async db => {
    if (await recoverySealed(path, db)) return { ok: false, reason: 'sealed' }
    if (!validTx(p?.generation) || !Number.isInteger(p?.i) || p.i < 0 ||
        p.i >= MAX_RECOVERY_CHUNKS || Object.keys(p).some(k => k !== 'generation' && k !== 'i'))
      return { ok: false, reason: 'bad request' }
    const { head, generation } = await recoveryHead(path, db)
    if (generation !== p.generation) return { ok: false, reason: 'gone' }
    if (!Array.isArray(head?.refs)) return { ok: false, reason: 'unsupported' }
    const ref = head.refs[p.i]
    if (!ref) return { ok: false, reason: 'bad request' }
    if (!Number.isInteger(ref.size) || ref.size < 0 || ref.size > CHUNK)
      return { ok: false, reason: 'invalid chunk' }
    const data = await db.get(refKey(path, ref))
    if (typeof data !== 'string' || data.length !== Math.ceil(ref.size / 3) * 4 ||
        b64Len(data) !== ref.size) return { ok: false, reason: 'invalid chunk' }
    return { ok: true, generation, i: p.i, size: ref.size, data }
  })
}

async function cancelPending(path, db, pending) {
  if (!pending) return
  for (const ref of pending.refs) if (ref.tx === pending.tx) await db.del(refKey(path, ref))
  await db.del(pendingKey(path))
}

/** Expected generation is mandatory, even for the initial null generation.
 * Each part is either { reuse: oldIndex } or { size: byteLength }. Only the
 * currently committed generation can supply reusable chunks. A new begin
 * from the same base supersedes a previous staged transfer. */
export function beginRecovery(path, p, deps) {
  return internalRecovery(path, deps, async db => {
    if (await recoverySealed(path, db)) return { ok: false, reason: 'sealed' }
    if (!p || !Object.hasOwn(p, 'expected') ||
      !(p.expected === null || typeof p.expected === 'string') ||
      !Array.isArray(p.parts) || p.parts.length < 1 || p.parts.length > MAX_RECOVERY_CHUNKS)
      return { ok: false, reason: 'bad request' }
    const { head, generation } = await recoveryHead(path, db)
    if (generation !== p.expected) return { ok: false, reason: 'conflict' }
    const tx = deps.txid()
    if (!validTx(tx)) throw Error('invalid host transaction id')
    const refs = []
    let size = 0
    for (let i = 0; i < p.parts.length; i++) {
      const part = p.parts[i]
      if (!part || typeof part !== 'object') return { ok: false, reason: 'bad request' }
      let ref
      if (Object.hasOwn(part, 'reuse')) {
        if (Object.hasOwn(part, 'size') || !Number.isInteger(part.reuse) ||
          part.reuse < 0 || !head?.refs?.[part.reuse]) return { ok: false, reason: 'bad reuse' }
        ref = head.refs[part.reuse]
      } else {
        if (!Number.isInteger(part.size) || part.size < 0 || part.size > CHUNK)
          return { ok: false, reason: 'bad size' }
        ref = { tx, i, size: part.size }
      }
      refs.push(ref)
      size += ref.size
      if (size > MAX_RECOVERY_VALUE) return { ok: false, reason: 'too large' }
    }
    await cancelPending(path, db, await db.get(pendingKey(path)))
    await db.put(pendingKey(path), { tx, expected: generation, refs, size, received: [], at: deps.now() })
    return { ok: true, tx, size }
  })
}

/** Validate payload and exact length once, then store only the changed chunk.
 * No asset is visible through legacy get until commit. */
export function stageRecovery(path, p, deps) {
  return internalRecovery(path, deps, async db => {
    if (await recoverySealed(path, db)) return { ok: false, reason: 'sealed' }
    if (!validTx(p?.tx) || !Number.isInteger(p?.i) || p.i < 0 || typeof p?.data !== 'string')
      return { ok: false, reason: 'bad request' }
    const pending = await db.get(pendingKey(path))
    if (!pending || pending.tx !== p.tx) return { ok: false, reason: 'gone' }
    if ((await recoveryHead(path, db)).generation !== pending.expected)
      return { ok: false, reason: 'conflict' }
    const ref = pending.refs[p.i]
    if (!ref || ref.tx !== pending.tx || ref.i !== p.i) return { ok: false, reason: 'bad chunk' }
    if (p.data.length > Math.ceil(CHUNK / 3) * 4 || p.data.length % 4 ||
      /[^A-Za-z0-9+/=]/.test(p.data) || /=[^=]|={3}/.test(p.data) ||
      b64Len(p.data) !== ref.size) return { ok: false, reason: 'bad size' }
    await db.put(refKey(path, ref), p.data)
    if (!pending.received.includes(p.i)) pending.received.push(p.i)
    pending.at = deps.now()
    await db.put(pendingKey(path), pending)
    return { ok: true }
  })
}

/** CAS and publish the ordered chunk references. Unchanged bytes are neither
 * read nor written by this transaction. Retire only references not needed by
 * the new head. A stale or incomplete transfer cannot replace the old head. */
export function commitRecovery(path, p, deps) {
  return internalRecovery(path, deps, async db => {
    if (await recoverySealed(path, db)) return { ok: false, reason: 'sealed' }
    if (!validTx(p?.tx)) return { ok: false, reason: 'bad request' }
    const pending = await db.get(pendingKey(path))
    if (!pending || pending.tx !== p.tx) return { ok: false, reason: 'gone' }
    const { head, generation } = await recoveryHead(path, db)
    if (generation !== pending.expected) return { ok: false, reason: 'conflict' }
    const received = new Set(pending.received)
    if (pending.refs.some((r, i) => r.tx === pending.tx && !received.has(i)))
      return { ok: false, reason: 'incomplete' }
    const keep = new Set(pending.refs.map(r => refKey(path, r)))
    await db.put(mKey(path, recoveryName), {
      tx: pending.tx, generation: pending.tx, refs: pending.refs,
      n: pending.refs.length, size: pending.size, at: deps.now(),
    })
    await db.del(pendingKey(path))
    if (head?.refs) {
      for (const key of new Set(head.refs.map(r => refKey(path, r)))) if (!keep.has(key)) await db.del(key)
    } else if (head) await dropTx(path, recoveryName, head.tx, { ...deps, db })
    return { ok: true, generation: pending.tx }
  })
}

/** Explicit cancel only affects that staged generation. */
export function abortRecovery(path, p, deps) {
  return internalRecovery(path, deps, async db => {
    const pending = await db.get(pendingKey(path))
    if (!pending || pending.tx !== p?.tx) return { ok: false, reason: 'gone' }
    await cancelPending(path, db, pending)
    return { ok: true }
  })
}

/** Monotonic host-side seal latch. A page may only ask its own host to
 * become more restrictive; it cannot clear the latch with an unsealed
 * announcement. Purge and latch commit atomically. A fresh trusted unseal
 * authorization protocol is intentionally not implemented yet. */
// A completed seal is an immutable denial epoch for this path. Every
// recovery writer checks the latch in its own mutation transaction.
// Older latch records have no epoch; upgrade them by purging again in
// the same transaction before claiming a completed versioned seal.
async function establishSeal(path, deps) {
  const existing = await deps.db.get(sealKey(path))
  if (existing?.version === 1 && validTx(existing.epoch))
    return { ok: true }
  const epoch = deps.txid()
  if (!validTx(epoch)) throw Error('invalid host seal epoch')
  await removeEntry(path, recoveryName, deps)
  await deps.db.put(sealKey(path), { version: 1, epoch, at: existing?.at ?? deps.now() })
  return { ok: true }
}

export function sealRecovery(path, p, deps) {
  if (p?.sealed !== true) return Promise.resolve({ ok: false, reason: 'bad request' })
  return internalRecovery(path, deps, db => establishSeal(path, { ...deps, db }))
}

// ---------------------------------------------------------------- moved files

const SCRIPT_CLOSE = '</' + 'script>'
const DOC_ATTR = ' id="bento-doc"'
/**
 * The #bento-doc body of an HTML file, exactly as kernel/src/save.ts
 * `embeddedDocBlock` reads it (anchored on the id attribute, CRLF normalised,
 * trimmed), so the hash here and the kernel's notion of "same document" agree.
 */
export function docBlock(html) {
  const at = html.indexOf(DOC_ATTR)
  if (at < 0) return null
  const start = html.indexOf('>', at + DOC_ATTR.length)
  if (start < 0) return null
  const end = html.indexOf(SCRIPT_CLOSE, start + 1)
  if (end < 0) return null
  return html.slice(start + 1, end).replace(/\r\n/g, '\n').trim() || null
}

/** sha-256 (hex) of the block's UTF-8 bytes, or null when there is no block. */
export async function blockHash(html, deps) {
  const block = docBlock(String(html ?? ''))
  return block == null ? null : deps.sha256(new TextEncoder().encode(block))
}

const hKey = (path) => `h${S}${path}`

// The experimental save path uses the same conservative format-marker
// observation as recordSaved. Seal BEFORE writing the encrypted file;
// recordSaved's hash still describes only a successfully written file.
// Bounded positive observation of the canonical on-disk document envelope.
// The generated shells put #bento-doc early, and encodeDocBody serializes
// the format field first. Anything else is inconclusive, NOT authorization
// for plaintext persistence or unsealing. No full body parse or hash.
export const RECOVERY_PROBE_BYTES = 64 * 1024
export function classifyRecoveryPrefix(prefix) {
  const at = prefix.indexOf(DOC_ATTR)
  if (at < 0) return 'unknown'
  const start = prefix.indexOf('>', at + DOC_ATTR.length)
  if (start < 0) return 'unknown'
  const head = prefix.slice(start + 1)
  if (/^\s*\{\s*"format"\s*:\s*"bento\/enc"\s*[,}]/.test(head)) return 'encrypted'
  if (/^\s*\{\s*"format"\s*:\s*"bento\/(?:slides|dash|spaces|type)"\s*[,}]/.test(head)) return 'plain'
  return 'unknown'
}

/** Read at most a bounded prefix from a host-owned file response. The caller
 *  supplies a response obtained by the worker, never bytes from the page.
 *  Cancel the unread stream even when the prefix is inconclusive. */
export async function probeRecoveryFile(response) {
  if (!response?.ok || !response.body) return 'unknown'
  const reader = response.body.getReader()
  const prefix = new Uint8Array(RECOVERY_PROBE_BYTES)
  let used = 0
  try {
    while (used < prefix.length) {
      const { done, value } = await reader.read()
      if (done) break
      const n = Math.min(value.byteLength, prefix.length - used)
      prefix.set(value.subarray(0, n), used)
      used += n
      const observed = classifyRecoveryPrefix(new TextDecoder().decode(prefix.subarray(0, used)))
      if (observed !== 'unknown') return observed
    }
    return 'unknown'
  } catch {
    return 'unknown'
  } finally {
    try { await reader.cancel() } catch { /* stream already closed or failed */ }
    reader.releaseLock()
  }
}

/** Positive disk evidence only; no negative or unknown result clears a latch.
 *  A caller must still define the freshness and unknown-state refusal policy. */
export async function observeRecoveryFile(path, response, deps) {
  if (deps?.experimentalRecovery !== true || !path) return { ok: false, reason: 'unsupported' }
  const observed = await probeRecoveryFile(response)
  if (observed !== 'encrypted') return { ok: true, observed }
  const result = await sealRecovery(path, { sealed: true }, deps)
  return { ...result, observed }
}

function encryptedBlock(block) {
  try { return block != null && JSON.parse(block)?.format === 'bento/enc' }
  catch { return false }
}

export async function prepareRecoverySeal(path, html, deps) {
  if (deps?.experimentalRecovery !== true) return { ok: true }
  if (!path) return { ok: false, reason: 'not a document' }
  if (!encryptedBlock(docBlock(String(html ?? '')))) {
    // Coordinated host saves may not replace a sealed file with plaintext.
    // No page-supplied content or unsealed marker grants unseal authority.
    if (deps.experimentalHostWriteCoordination === true && await recoverySealed(path, deps.db))
      return { ok: false, reason: 'sealed' }
    return { ok: true }
  }
  return sealRecovery(path, { sealed: true }, deps)
}


/**
 * The extension just WROTE this file: remember which document it now holds.
 * Called from the worker's own save path with the bytes it wrote — never with
 * anything the page says about itself.
 */
export async function recordSaved(path, html, deps) {
  if (!path) return
  const block = docBlock(String(html ?? ''))
  const hash = block == null ? null : await deps.sha256(new TextEncoder().encode(block))
  // Experimental host observation: a completed host-mediated write of an
  // encrypted envelope is evidence to become more restrictive. No password,
  // decryption or page-provided seal boolean is needed. This is deliberately
  // conservative: a bento/enc marker is sufficient to deny plaintext
  // recovery even if the rest of the envelope is malformed or unfamiliar.
  // Never infer authorization to unseal from a later plaintext write.
  if (deps.experimentalRecovery === true) {
    if (!deps.db.atomic) throw Error('observed recovery seal requires atomic storage')
    const encrypted = encryptedBlock(block)
    await deps.db.atomic(async db => {
      if (encrypted) await establishSeal(path, { ...deps, db })
      if (hash) await db.put(hKey(path), { hash, at: deps.now() })
      else await db.del(hKey(path))
    })
    return
  }
  if (hash) await deps.db.put(hKey(path), { hash, at: deps.now() })
  else await deps.db.del(hKey(path))
}

/** Move one entry (manifest + chunks) from one partition to another; the old one is deleted. */
async function moveEntryAtomic(from, to, name, deps) {
  const m = await deps.db.get(mKey(from, name))
  if (!m || await deps.db.get(mKey(to, name))) return false
  if (m.refs) {
    // Move only a complete generation. Deduplicate repeated references.
    const refs = new Map(m.refs.map(r => [refKey(from, r), r]))
    for (const key of refs.keys()) if (await deps.db.get(key) == null) return false
    await clearRecoveryRefs(to, deps.db)
    for (const [key, ref] of refs) await deps.db.put(refKey(to, ref), await deps.db.get(key))
    await deps.db.put(mKey(to, name), { ...m, generation: deps.txid(), at: deps.now() })
    await removeEntry(from, name, deps)
    return true
  }
  for (let i = 0; i < m.n; i++) {
    const c = await deps.db.get(cKey(from, name, m.tx, i))
    if (c == null) return false
  }
  for (let i = 0; i < m.n; i++) await deps.db.put(cKey(to, name, m.tx, i), await deps.db.get(cKey(from, name, m.tx, i)))
  await deps.db.put(mKey(to, name), { ...m, at: deps.now(),
    ...(name === recoveryName ? { generation: deps.txid() } : {}) })
  await removeEntry(from, name, deps)
  if (name === recoveryName) await clearRecoveryRefs(to, deps.db)
  return true
}

/**
 * A document opened at `path`: if its partition is empty, may a moved
 * document's recovery follow it? Returns what happened, for the log and the
 * rig: { carried: oldPath } or { carried: null, why }.
 */
export async function carry(path, deps) {
  if (!path) return { carried: null, why: 'not a document' }
  const own = await deps.db.range(`m${S}${path}${S}`, `m${S}${path}${S}${END}`)
  if (own.length) return { carried: null, why: 'has its own' }
  // Every save clears recovery and leaves a fence, so having one says only that
  // this path was saved to before. What must stop the carry is a purge DURING
  // it, which leaves a different fence from the one here now.
  const fence = await deps.db.get(fenceKey(path))
  let hash = null
  try { hash = await deps.fileBlockHash(path) } catch { hash = null }
  if (!hash) return { carried: null, why: 'no block' }
  const cutoff = deps.now() - CARRY_DAYS * DAY
  const eligible = []
  for (const [k, v] of await deps.db.range(`h${S}`, `h${S}${END}`)) {
    const old = k.slice(2)
    if (old === path || v?.hash !== hash) continue
    const rec = await deps.db.get(mKey(old, 'recovery'))
    if (!rec || !(rec.at >= cutoff)) continue
    let state = 'unknown'
    try { state = await deps.gone(old) } catch { state = 'unknown' }
    if (state !== 'gone') continue
    eligible.push({ path: old, record: v, rec })
  }
  if (!eligible.length) return { carried: null, why: 'nothing matches' }
  if (eligible.length > 1) return { carried: null, why: 'ambiguous' }
  const [candidate] = eligible
  const old = candidate.path
  // The filesystem/grant probes cannot run in an IndexedDB transaction.
  // Recheck all selected storage evidence immediately before the move.
  return mutate(deps, async d => {
    const current = await d.db.get(mKey(old, recoveryName))
    const source = await d.db.get(hKey(old))
    const own = await d.db.range(`m${S}${path}${S}`, `m${S}${path}${S}${END}`)
    const fenceNow = await d.db.get(fenceKey(path))
    if (own.length || await recoverySealed(path, d.db) || await recoverySealed(old, d.db) ||
      (fenceNow && fenceNow !== fence) || await d.db.get(pendingKey(path)))
      return { carried: null, why: 'has its own' }
    if (!current || !source || source.hash !== candidate.record.hash ||
      source.at !== candidate.record.at || current.tx !== candidate.rec.tx ||
      current.generation !== candidate.rec.generation || current.at !== candidate.rec.at ||
      current.at < cutoff) return { carried: null, why: 'changed' }
    if (!(await moveEntryAtomic(old, path, recoveryName, d))) return { carried: null, why: 'incomplete' }
    await d.db.put(hKey(path), { ...source, at: d.now() })
    await d.db.del(hKey(old))
    await d.db.put(`x${S}${path}`, { from: old, at: d.now() })
    return { carried: old }
  })
}

/**
 * Is `path` definitely gone? Asked through a folder grant whose location the
 * extension has PROVEN (db prefixes): walk from it; a NotFoundError on the way
 * is 'gone', reaching the file is 'present', anything else — no grant covers
 * it, permission lapsed, an unexpected error — is 'unknown'. Never a file://
 * probe: a folder the browser may not read (macOS privacy, say) looks exactly
 * like a missing one.
 */
export async function goneVia(path, grants) {
  for (const { dir, prefix } of grants) {
    if (!prefix || !path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) continue
    const rel = path.slice(prefix.length).split('/').filter(Boolean)
    if (!rel.length) continue
    try {
      if (await dir.queryPermission({ mode: 'read' }) !== 'granted') continue
      let cur = dir
      for (const seg of rel.slice(0, -1)) cur = await cur.getDirectoryHandle(seg)
      await cur.getFileHandle(rel[rel.length - 1])
      return 'present'
    } catch (e) {
      if (e?.name === 'NotFoundError') return 'gone'
    }
  }
  return 'unknown'
}

/**
 * The sweep: partitions untouched for MAX_AGE_DAYS; partitions whose file is
 * gone and whose recovery is too old to carry; and chunks of transfers that
 * never committed. Returns what it dropped, for the log and the rig.
 */
export async function gc(deps) {
  const now = deps.now()
  const parts = new Map() // path → selected manifests
  for (const [k, v] of await deps.db.range(`m${S}`, `m${S}${END}`)) {
    const path = k.split(S)[1]
    if (!parts.has(path)) parts.set(path, [])
    parts.get(path).push([k, v])
  }
  const dropped = []
  for (const [path, selected] of parts) {
    const newest = Math.max(...selected.map(([, v]) => v?.at ?? 0))
    let why = newest < now - MAX_AGE_DAYS * DAY ? 'age' : null
    if (!why) {
      let state = 'unknown'
      try { state = await deps.gone(path) } catch { state = 'unknown' }
      if (state === 'gone') {
        const rec = await deps.db.get(mKey(path, 'recovery'))
        // still a carry candidate: keep it until it is too old to follow
        if (!(rec && rec.at >= now - CARRY_DAYS * DAY)) why = 'gone'
      }
    }
    if (!why) continue
    const removed = await mutate(deps, async d => {
      const rows = await d.db.range(`m${S}${path}${S}`, `m${S}${path}${S}${END}`)
      // A write, move, or purge since selection invalidates the sweep decision.
      if (rows.length !== selected.length || rows.some(([k, v], i) =>
        k !== selected[i][0] || v.tx !== selected[i][1].tx ||
        v.generation !== selected[i][1].generation || v.at !== selected[i][1].at)) return false
      const pending = await d.db.get(pendingKey(path))
      if (pending && pending.at >= now - STALE_TX_MS) return false
      for (const [k] of rows) await removeEntry(path, k.slice(mKey(path, '').length), d)
      await d.db.del(hKey(path))
      await d.db.del(`x${S}${path}`)
      await d.db.del(fenceKey(path)) // left by removeEntry, for a path now swept
      return true
    })
    if (removed) dropped.push({ path, why })
  }
  // Chunks no manifest points to and no live transfer owns: left when two
  // commits interleaved (each dropped the value it read as old, not the other's).
  const keys = async (lo, hi) => deps.db.keys ? deps.db.keys(lo, hi) :
    (await deps.db.range(lo, hi)).map(([k]) => k)
  for (const k of await keys(`c${S}`, `c${S}${END}`)) {
    const [, path, name, tx] = k.split(S)
    await mutate(deps, async d => {
      const m = await d.db.get(mKey(path, name))
      const live = await d.db.get(`t${S}${path}${S}${name}${S}${tx}`)
      if (!live && (!m || m.tx !== tx)) await d.db.del(k)
    })
  }
  for (const [k, v] of await deps.db.range(`t${S}`, `t${S}${END}`)) {
    if ((v?.at ?? 0) < now - STALE_TX_MS) {
      const [, path, name, tx] = k.split(S)
      await mutate(deps, async d => {
        const current = await d.db.get(k)
        const m = await d.db.get(mKey(path, name))
        if (current && current.at < now - STALE_TX_MS && (!m || m.tx !== tx))
          await dropTx(path, name, tx, d)
      })
    }
  }
  // Fences order the writers of the delta protocol. While that is off nothing
  // reads a settled one, and each document ever saved leaves one behind.
  if (deps.experimentalRecovery !== true)
    for (const k of await keys(`f${S}`, `f${S}${END}`)) await deps.db.del(k)
  // Delta staging is bounded to one transfer per path. Recheck inside the
  // mutation transaction so a concurrently refreshed transfer is not removed.
  for (const [key, pending] of await deps.db.range(`q${S}`, `q${S}${END}`)) {
    if ((pending?.at ?? 0) >= now - STALE_TX_MS) continue
    const path = key.split(S)[1]
    await mutate(deps, async d => {
      const live = await d.db.get(pendingKey(path))
      if (live && live.tx === pending.tx && live.at < now - STALE_TX_MS)
        await cancelPending(path, d.db, live)
    })
  }
  // Sweep orphan reusable records without reading their bytes. Group keys
  // per path so the head and pending manifest are inspected once per path.
  const reusable = new Map()
  for (const k of await keys(`r${S}`, `r${S}${END}`)) {
    const path = k.split(S)[1]
    if (!reusable.has(path)) reusable.set(path, [])
    reusable.get(path).push(k)
  }
  for (const [path, candidates] of reusable) await mutate(deps, async d => {
    const head = await d.db.get(mKey(path, recoveryName))
    const pending = await d.db.get(pendingKey(path))
    const keep = new Set([...(head?.refs ?? []), ...(pending?.refs ?? [])].map(r => refKey(path, r)))
    for (const k of candidates) if (!keep.has(k)) await d.db.del(k)
  })
  return dropped
}

// ---------------------------------------------------------------- IndexedDB

/** The real adapter: its own database, so large values never share a version with the grant store. */
export function idbAdapter(dbName = 'bento-docstore') {
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open(dbName, 1)
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv') }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
  const tx = async (mode, fn) => {
    const d = await open()
    return new Promise((res, rej) => {
      const t = d.transaction('kv', mode)
      const out = fn(t.objectStore('kv'))
      t.oncomplete = () => { const v = out?.result ?? out?.value; d.close(); res(v) }
      t.onerror = t.onabort = () => { d.close(); rej(t.error ?? Error('transaction aborted')) }
    })
  }
  // One readwrite transaction for a host mutation. Callback may await
  // only this transaction's own requests, never external work. Success is
  // reported at transaction completion, not at a request's success.
  const atomic = async fn => {
    const d = await open()
    return new Promise((res, rej) => {
      let t
      try { t = d.transaction('kv', 'readwrite') }
      catch (err) { d.close(); rej(err); return }
      const s = t.objectStore('kv')
      const request = r => new Promise((yes, no) => {
        r.onsuccess = () => yes(r.result ?? null)
        r.onerror = () => no(r.error)
      })
      const range = (lo, hi) => new Promise((yes, no) => {
        const out = []
        const r = s.openCursor(IDBKeyRange.bound(lo, hi))
        r.onsuccess = () => { const c = r.result; if (c) { out.push([c.key, c.value]); c.continue() } else yes(out) }
        r.onerror = () => no(r.error)
      })
      const db = {
        get: k => request(s.get(k)),
        put: (k, v) => request(s.put(v, k)),
        del: k => request(s.delete(k)),
        range,
        deleteRange: (lo, hi) => request(s.delete(IDBKeyRange.bound(lo, hi))),
      }
      let result, failure
      t.oncomplete = () => { d.close(); res(result) }
      t.onabort = () => { d.close(); rej(failure ?? t.error ?? Error('transaction aborted')) }
      t.onerror = () => { /* request error aborts; acknowledge only on completion */ }
      Promise.resolve().then(() => fn(db)).then(v => { result = v }, err => {
        failure = err
        try { t.abort() } catch { d.close(); rej(err) }
      })
    })
  }
  return {
    atomic,
    keys: (lo, hi) => tx('readonly', s => s.getAllKeys(IDBKeyRange.bound(lo, hi))),
    get: (k) => tx('readonly', (s) => s.get(k)).then((v) => v ?? null),
    put: (k, v) => tx('readwrite', (s) => { s.put(v, k) }),
    del: (k) => tx('readwrite', (s) => { s.delete(k) }),
    range: async (lo, hi) => {
      const d = await open()
      return new Promise((res, rej) => {
        const out = []
        const req = d.transaction('kv', 'readonly').objectStore('kv').openCursor(IDBKeyRange.bound(lo, hi))
        req.onsuccess = () => { const c = req.result; if (c) { out.push([c.key, c.value]); c.continue() } else { d.close(); res(out) } }
        req.onerror = () => { d.close(); rej(req.error) }
      })
    },
  }
}
