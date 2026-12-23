// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Facade: the IndexedDB auto-save/version store lives in the shared kernel now
// (kernel/src/autosave.ts). This path stays alive so slides code keeps
// importing './autosave' unchanged — see docs/PLATFORM.md §9.
//
// docContentKey stays HERE (not in the kernel): "what counts as content" is a
// per-app model question — it reads slides-specific fields the kernel must
// never see. Spaces/dash define their own beside their models.

import { FORMAT, type BentoDoc } from './model.ts'
import { HELD } from './held.ts'
import { getRecovery, putRecovery, type Snapshot } from '../../kernel/src/autosave.ts'
import { docStore } from '../../kernel/src/docstore.ts'
import { STORE_LIMITS } from '../../kernel/src/docstoreport.ts'

export * from '../../kernel/src/autosave.ts'

/** Content fields in the legacy comparison, excluding volatile timestamps
 * and live collaboration state. */
function metadata(doc: BentoDoc): unknown[] {
  return [doc.title, doc.size, doc.theme, doc.slides, doc.layouts ?? null, doc.fonts ?? null]
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value)
}

/** Retain the original full key for compatibility and unusual asset shapes. */
export function docContentKey(doc: BentoDoc): string {
  return canonical([...metadata(doc), doc.assets ?? null])
}

/** Plain enumerable string maps are the normal embedded-media shape. Check
 * descriptors rather than invoking accessors or custom JSON serialization. */
function stringAssets(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || 'toJSON' in value) return false
  return Object.keys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return !!descriptor && 'value' in descriptor && typeof descriptor.value === 'string'
  })
}

/** Exact legacy content comparison, without serializing both media maps.
 * No hashes, persistent cache, or mutation identity assumptions. Metadata
 * retains canonical JSON semantics (including property order independence).
 * Null/absent assets are equivalent; an empty map is distinct. */
export function sameRecoveryContent(a: BentoDoc, b: BentoDoc): boolean {
  const x = a.assets ?? null, y = b.assets ?? null
  if ((x !== null && !stringAssets(x)) || (y !== null && !stringAssets(y))) {
    return docContentKey(a) === docContentKey(b)
  }
  if (x === null || y === null) {
    if (x !== y) return false
  } else {
    const keys = Object.keys(x)
    if (keys.length !== Object.keys(y).length ||
        keys.some(key => !Object.hasOwn(y, key) || x[key] !== y[key])) return false
  }
  // Keep the array slot of the old key (the asset map is replaced by null).
  return canonical([...metadata(a), null]) === canonical([...metadata(b), null])
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Is a stored copy worth the Restore banner: a deck, with something the open one
 * does not have? Asked at every open, about bytes another local file may have
 * written, so it does no more than the banner needs: parse, look at the frame,
 * compare. The gate (restoregate.ts) runs when Restore is pressed. A copy that
 * cannot be compared (nested past the stack) is offered: only its author can
 * say what it is worth.
 */
export function recoveryOffered(json: string, live: BentoDoc): boolean {
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return false }
  if (!isObj(raw) || raw.format !== FORMAT || !Array.isArray(raw.slides) ||
      !raw.slides.some((s) => isObj(s) && typeof s.id === 'string' && s.id !== '')) return false
  try { return !sameRecoveryContent(raw as unknown as BentoDoc, live) } catch { return true }
}

/**
 * COMPLETE COPIES HELD. A document has one recovery copy, and auto-save writes
 * over it. When that copy is the only complete one (its banner is unanswered, or
 * a restore left parts of it out) and Version history cannot take it (a
 * sandboxed host frame has no IndexedDB), it travels inside the new recovery
 * copy, so the current work and the complete copy are both kept.
 */
export interface Held { at: number; doc: Record<string, unknown> }
/** At most this many. Past it a new one is not held, and is not said to be. */
export const HELD_MAX = 5

/** The held copies in a stored recovery copy. */
export function heldIn(json: string): Held[] {
  try {
    const raw = JSON.parse(json) as Record<string, unknown> | null
    const list = isObj(raw) && Array.isArray(raw[HELD]) ? raw[HELD] as unknown[] : []
    const out = list.filter((h): h is Record<string, unknown> => isObj(h) && isObj(h.doc))
      .slice(0, HELD_MAX).map((h) => ({ at: typeof h.at === 'number' ? h.at : 0, doc: h.doc as Record<string, unknown> }))
    if (out.length) JSON.stringify(out) // throws on nesting past the stack: every later backup would too
    return out
  } catch { return [] }
}

/** A snapshot's document as it is held: content only, under this document's id. Null when it cannot be. */
export function toHeld(snap: Snapshot): Held | null {
  try {
    const doc = JSON.parse(snap.json) as unknown
    if (!isObj(doc)) return null
    delete doc.collab
    delete doc[HELD]
    doc.docId = snap.docId
    JSON.stringify(doc) // nested past the stack: it could never be written
    return { at: Number(snap.at) || 0, doc }
  } catch { return null }
}

export const fromHeld = (h: Held, docId: string): Snapshot => ({ docId, at: h.at, title: '', json: JSON.stringify(h.doc) })

/** A host refuses a copy past its cap, and one refusal turns recovery off for
 *  the page: never offer it one because of what is held. */
function hostTakes(doc: object): boolean {
  if (!docStore()) return true
  return new TextEncoder().encode(JSON.stringify(JSON.stringify(doc))).length < STORE_LIMITS.maxBytes.recovery - 64 * 1024
}

/** putRecovery, with `held` inside. 'full' when they do not fit together: then
 *  nothing is written and the last copy that held them stays. */
export async function putRecoveryHolding(doc: BentoDoc, held: readonly Held[]): Promise<boolean | 'full'> {
  if (!held.length) return putRecovery(doc)
  const { collab: _collab, ...content } = doc
  const both = { ...content, [HELD]: held } as unknown as BentoDoc
  return hostTakes(both) ? putRecovery(both) : 'full'
}

/** Read the stored copy back: is `h` really in it? */
export async function holds(docId: string, h: Held): Promise<boolean> {
  const snap = await getRecovery(docId)
  const want = JSON.stringify(h.doc)
  return !!snap && heldIn(snap.json).some((x) => JSON.stringify(x.doc) === want)
}
