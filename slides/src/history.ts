// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
import type { BentoDoc } from './model'

export type HistoryDoc = {
  json: string
  assets?: Readonly<Record<string, string>>
  /** Ordered independent slide records. Absent in legacy/full snapshots. */
  slides?: readonly string[]
  slideIds?: readonly (string | undefined)[]
}

// A single detached baseline, not one object tree per historical checkpoint.
// Only plain data properties qualify; unusual JSON semantics (toJSON,
// accessors, sparse arrays, exotic prototypes) take the old serialization
// path. Comparing ordered keys retains the prior codec's JSON semantics.
const INVALID = Symbol('not plain history data')
function plainContainer(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return (Array.isArray(v) ? proto === Array.prototype :
    proto === Object.prototype || proto === null) && !('toJSON' in v)
}

function dataKeys(v: object): string[] | null {
  if (!plainContainer(v)) return null
  const keys = Object.keys(v)
  if (Array.isArray(v) && (keys.length !== v.length ||
    keys.some((key, i) => key !== String(i)))) return null
  return keys
}

function clonePlain(v: unknown, active = new Set<object>()): unknown {
  if (v === null || v === undefined || typeof v === 'string' ||
    typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v !== 'object' || active.has(v)) return INVALID
  const keys = dataKeys(v)
  if (!keys) return INVALID
  active.add(v)
  const entries: [string, unknown][] = []
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(v, key)
    if (!desc || !('value' in desc)) { active.delete(v); return INVALID }
    const child = clonePlain(desc.value, active)
    if (child === INVALID) { active.delete(v); return INVALID }
    entries.push([key, child])
  }
  active.delete(v)
  return Array.isArray(v) ? entries.map(([, value]) => value) : Object.fromEntries(entries)
}

function equalPlain(live: unknown, before: unknown): boolean {
  // Immutable leaves compare directly, including long text and media strings.
  // Never shortcut equal mutable containers.
  if (live === null || typeof live !== 'object') return Object.is(live, before)
  if (!before || typeof before !== 'object' || Array.isArray(live) !== Array.isArray(before)) return false
  const keys = dataKeys(live)
  const oldKeys = Object.keys(before)
  if (!keys || keys.length !== oldKeys.length) return false
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (key !== oldKeys[i]) return false
    const desc = Object.getOwnPropertyDescriptor(live, key)
    if (!desc || !('value' in desc) ||
      !equalPlain(desc.value, (before as Record<string, unknown>)[key])) return false
  }
  return true
}

type CachedSlide = { json: string; value: unknown }

/** Per-store cache, replaced after each successful capture. No mutation
 * hints are trusted, so grouped edits, remote updates, imports and edits to
 * non-current slides are checked too. No live mutable reference is retained. */
export class HistoryCaptureCache {
  private records = new Map<string | undefined, CachedSlide>()
  private next = new Map<string | undefined, CachedSlide>()

  begin(): void { this.next.clear() }
  clear(): void { this.records.clear(); this.next.clear() }
  finish(): void { this.records = this.next; this.next = new Map() }

  record(id: string | undefined, slide: unknown, old?: string): string {
    const cached = this.records.get(id)
    if (cached && equalPlain(slide, cached.value)) {
      this.next.set(id, cached)
      return cached.json
    }
    // Validate and detach BEFORE serialization: a getter/toJSON could
    // otherwise change the live value during serialization and leave a
    // comparison baseline that does not correspond to the captured record.
    const value = clonePlain(slide)
    const json = JSON.stringify(slide) ?? 'null'
    const record = old === json ? old : json
    if (value !== INVALID) this.next.set(id, { json: record, value })
    return record
  }
}

/** Asset values are immutable strings. Copy the map, not its media bytes.
 * A fresh map on restore is equally important: edits may mutate it in place.
 * Unexpected non-string maps retain the old JSON snapshot semantics. */
export function captureHistoryDoc(doc: BentoDoc, previous?: HistoryDoc, cache?: HistoryCaptureCache): HistoryDoc {
  const { assets, ...metadata } = doc
  // Collaboration state is always kept from the live document on restore.
  // Do not keep obsolete credentials or duplicate its potentially large state.
  delete metadata.collab
  const validAssets = assets === undefined || (assets !== null && !Array.isArray(assets) && typeof assets === 'object' &&
    Object.values(assets).every(value => typeof value === 'string'))
  if (!validAssets || !Array.isArray(metadata.slides)) {
    cache?.clear()
    return { json: JSON.stringify({ ...metadata, assets }) }
  }
  // Compare independently serialized slide records, not an entire deck string.
  // Matching records reuse the prior string, including when slides reorder.
  // No reliance on object identity: the editor mutates elements in place.
  const { slides, ...header } = metadata
  // Index by short slide identity rather than hashing every large JSON string.
  const oldRecords = new Map(previous?.slideIds?.map((id, i) => [id, previous.slides?.[i]]))
  const slideIds = Array.from(slides, slide => slide?.id)
  cache?.begin()
  try {
    const records = Array.from(slides, (slide, i) => {
      const old = oldRecords.get(slideIds[i])
      if (cache) return cache.record(slideIds[i], slide, old)
      const json = JSON.stringify(slide) ?? 'null'
      return old === json ? old : json
    })
    const result = { json: JSON.stringify(header), slides: records, slideIds,
      ...(assets === undefined ? {} : { assets: { ...assets } }) }
    cache?.finish()
    return result
  } catch (err) {
    cache?.clear()
    throw err
  }
}

export function restoreHistoryDoc(snapshot: HistoryDoc): BentoDoc {
  const doc = JSON.parse(snapshot.json) as BentoDoc
  if (snapshot.slides !== undefined) doc.slides = snapshot.slides.map(json => JSON.parse(json))
  if (snapshot.assets !== undefined) doc.assets = { ...snapshot.assets }
  return doc
}
