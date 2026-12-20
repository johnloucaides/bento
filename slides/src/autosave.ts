// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Facade: the IndexedDB auto-save/version store lives in the shared kernel now
// (kernel/src/autosave.ts). This path stays alive so slides code keeps
// importing './autosave' unchanged — see docs/PLATFORM.md §9.
//
// docContentKey stays HERE (not in the kernel): "what counts as content" is a
// per-app model question — it reads slides-specific fields the kernel must
// never see. Spaces/dash define their own beside their models.

import type { BentoDoc } from './model'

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
