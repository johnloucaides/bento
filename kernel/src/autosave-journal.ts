// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Experimental recovery journal storage. NOT wired to autosave. The caller
// must own a separate database and the legacy/host/seal compatibility policy.
// A generation fence and one transaction bind the manifest to its asset map;
// only changed asset records are written. Never upgrade the old autosave DB.
import type { RecoveryDelta, RecoveryManifest } from './autosave-delta.ts'

const MANIFEST = 'recovery-manifests'
const ASSETS = 'recovery-assets'
const BY_DOC = 'docId'
const STORES = [MANIFEST, ASSETS]
type AssetMap = Record<string, string>
type Head = { docId: string; generation: string; at: number; manifest: RecoveryManifest | null }
type Asset = { docId: string; key: string; value: string }

export type JournalRead =
  | { kind: 'empty'; generation: string | null }
  | { kind: 'stored'; generation: string; at: number; manifest: RecoveryManifest; assets: AssetMap }
  | { kind: 'failed' | 'sealed' | 'corrupt' }

export type JournalWrite =
  | { kind: 'stored'; generation: string }
  | { kind: 'conflict' | 'failed' | 'sealed' | 'invalid' }

/** Call only during creation of a dedicated experimental journal database. */
export function createRecoveryJournalStores(db: IDBDatabase): void {
  db.createObjectStore(MANIFEST, { keyPath: 'docId' })
  db.createObjectStore(ASSETS, { keyPath: ['docId', 'key'] }).createIndex(BY_DOC, 'docId')
}

function keysOf(manifest: RecoveryManifest): string[] | null {
  const keys = manifest.assetKeys
  if (keys === null) return []
  return Array.isArray(keys) && keys.every(k => typeof k === 'string') &&
    new Set(keys).size === keys.length ? keys : null
}

function validManifest(manifest: RecoveryManifest, docId: string): boolean {
  try {
    const m = JSON.parse(manifest.metadata)
    return manifest.docId === docId && keysOf(manifest) !== null &&
      !!m && typeof m === 'object' && !Array.isArray(m) && m.docId === docId &&
      !Object.hasOwn(m, 'assets') && !Object.hasOwn(m, 'collab')
  } catch { return false }
}

function sameKeys(a: Iterable<string>, b: readonly string[]): boolean {
  const set = new Set(a)
  return set.size === b.length && b.every(k => set.has(k))
}

/** A committed read gets BOTH stores in the same transaction. Keep the
 * resulting asset references as the client's base; do not re-read 135 MB
 * from IndexedDB before each normal edit. On conflict, re-read explicitly. */
export function readRecoveryJournal(db: IDBDatabase, docId: string, sealed: () => boolean): Promise<JournalRead> {
  if (sealed()) return Promise.resolve({ kind: 'sealed' })
  return new Promise(resolve => {
    let tx: IDBTransaction
    try { tx = db.transaction(STORES, 'readonly') } catch { resolve({ kind: 'failed' }); return }
    const head = tx.objectStore(MANIFEST).get(docId)
    const assets = tx.objectStore(ASSETS).index(BY_DOC).getAll(docId)
    tx.onabort = tx.onerror = () => resolve({ kind: 'failed' })
    tx.oncomplete = () => {
      if (sealed()) { resolve({ kind: 'sealed' }); return }
      const h = head.result as Head | undefined
      const rows = assets.result as Asset[]
      if (!h || h.manifest === null) {
        resolve(rows.length ? { kind: 'corrupt' } : { kind: 'empty', generation: h?.generation ?? null })
        return
      }
      if (typeof h.generation !== 'string' || !validManifest(h.manifest, docId) ||
        rows.some(r => r.docId !== docId || typeof r.key !== 'string' || typeof r.value !== 'string') ||
        !sameKeys(rows.map(r => r.key), keysOf(h.manifest)!)) {
        resolve({ kind: 'corrupt' }); return
      }
      resolve({ kind: 'stored', generation: h.generation, at: h.at, manifest: h.manifest,
        assets: Object.fromEntries(rows.map(r => [r.key, r.value])) })
    }
  })
}

/** Compare-and-swap against the exact committed generation. No request's
 * onsuccess means "backed up": acknowledgement comes only on transaction
 * completion. The optional seal predicate is actually mandatory at every
 * caller; it is checked again before writing and before commit. The caller
 * still must coordinate seal transitions with purge and all other writers. */
export function commitRecoveryJournal(
  db: IDBDatabase, docId: string, expected: string | null, delta: RecoveryDelta,
  sealed: () => boolean,
): Promise<JournalWrite> {
  if (sealed()) return Promise.resolve({ kind: 'sealed' })
  if (!validManifest(delta.manifest, docId)) return Promise.resolve({ kind: 'invalid' })
  const generation = crypto.randomUUID()
  return new Promise(resolve => {
    let tx: IDBTransaction
    try { tx = db.transaction(STORES, 'readwrite') } catch { resolve({ kind: 'failed' }); return }
    let outcome: JournalWrite = { kind: 'failed' }
    const manifests = tx.objectStore(MANIFEST)
    const assets = tx.objectStore(ASSETS)
    const head = manifests.get(docId)
    // Verify key integrity without reading or cloning the asset values.
    const existing = assets.index(BY_DOC).getAllKeys(docId)
    tx.onabort = tx.onerror = () => resolve(outcome.kind === 'stored' ? { kind: 'failed' } : outcome)
    tx.oncomplete = () => resolve(outcome)
    existing.onsuccess = () => {
      try {
        if (sealed()) { outcome = { kind: 'sealed' }; tx.abort(); return }
        const h = head.result as Head | undefined
        if ((h?.generation ?? null) !== expected) { outcome = { kind: 'conflict' }; return }
        const oldKeys = h?.manifest ? keysOf(h.manifest) : []
        const storedKeys = (existing.result as [string, string][]).map(k => k[1])
        if (!oldKeys || !sameKeys(storedKeys, oldKeys) || (h?.manifest && !validManifest(h.manifest, docId))) {
          outcome = { kind: 'invalid' }; return
        }
        const nextKeys = new Set(oldKeys)
        const removals = new Set(delta.remove)
        const additions = Object.entries(delta.put)
        if (removals.size !== delta.remove.length ||
          delta.remove.some(k => !nextKeys.has(k)) ||
          additions.some(([k, v]) => typeof v !== 'string' || removals.has(k))) {
          outcome = { kind: 'invalid' }; return
        }
        for (const key of removals) nextKeys.delete(key)
        for (const [key] of additions) nextKeys.add(key)
        if (!sameKeys(nextKeys, keysOf(delta.manifest)!)) { outcome = { kind: 'invalid' }; return }
        for (const key of removals) assets.delete([docId, key])
        for (const [key, value] of additions) assets.put({ docId, key, value } satisfies Asset)
        const last = manifests.put({ docId, generation, at: Date.now(), manifest: delta.manifest } satisfies Head)
        last.onsuccess = () => {
          if (sealed()) { outcome = { kind: 'sealed' }; tx.abort(); return }
          outcome = { kind: 'stored', generation }
        }
      } catch {
        outcome = { kind: 'failed' }
        try { tx.abort() } catch { /* already aborted */ }
      }
    }
  })
}

/** Delete all content and orphan asset records for this document. Retain a
 * content-free fence so even a delayed first-write expecting null cannot
 * resurrect plaintext after the purge. Other document ids are untouched.
 * This does not purge legacy/host stores; integration must do that too. */
export function purgeRecoveryJournal(db: IDBDatabase, docId: string): Promise<JournalWrite> {
  const generation = crypto.randomUUID()
  return new Promise(resolve => {
    let tx: IDBTransaction
    try { tx = db.transaction(STORES, 'readwrite') } catch { resolve({ kind: 'failed' }); return }
    tx.onabort = tx.onerror = () => resolve({ kind: 'failed' })
    tx.oncomplete = () => resolve({ kind: 'stored', generation })
    const assets = tx.objectStore(ASSETS)
    const cursor = assets.index(BY_DOC).openKeyCursor(docId)
    cursor.onsuccess = () => {
      const c = cursor.result
      if (c) { assets.delete(c.primaryKey); c.continue() }
      else tx.objectStore(MANIFEST).put({ docId, generation, at: Date.now(), manifest: null } satisfies Head)
    }
  })
}
