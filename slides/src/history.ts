// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
import type { BentoDoc } from './model'

export type HistoryDoc = {
  json: string
  assets?: Readonly<Record<string, string>>
}

/** Asset values are immutable strings. Copy the map, not its media bytes.
 * A fresh map on restore is equally important: edits may mutate it in place.
 * Unexpected non-string maps retain the old JSON snapshot semantics. */
export function captureHistoryDoc(doc: BentoDoc): HistoryDoc {
  const { assets, ...metadata } = doc
  // Collaboration state is always kept from the live document on restore.
  // Do not keep obsolete credentials or duplicate its potentially large state.
  delete metadata.collab
  if (assets === undefined) return { json: JSON.stringify(metadata) }
  if (assets === null || Array.isArray(assets) || typeof assets !== 'object'
      || Object.values(assets).some(value => typeof value !== 'string')) {
    return { json: JSON.stringify({ ...metadata, assets }) }
  }
  return { json: JSON.stringify(metadata), assets: { ...assets } }
}

export function restoreHistoryDoc(snapshot: HistoryDoc): BentoDoc {
  const doc = JSON.parse(snapshot.json) as BentoDoc
  if (snapshot.assets !== undefined) doc.assets = { ...snapshot.assets }
  return doc
}
