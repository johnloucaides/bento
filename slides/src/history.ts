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

/** Asset values are immutable strings. Copy the map, not its media bytes.
 * A fresh map on restore is equally important: edits may mutate it in place.
 * Unexpected non-string maps retain the old JSON snapshot semantics. */
export function captureHistoryDoc(doc: BentoDoc, previous?: HistoryDoc): HistoryDoc {
  const { assets, ...metadata } = doc
  // Collaboration state is always kept from the live document on restore.
  // Do not keep obsolete credentials or duplicate its potentially large state.
  delete metadata.collab
  const validAssets = assets === undefined || (assets !== null && !Array.isArray(assets) && typeof assets === 'object' &&
    Object.values(assets).every(value => typeof value === 'string'))
  if (!validAssets || !Array.isArray(metadata.slides)) {
    return { json: JSON.stringify({ ...metadata, assets }) }
  }
  // Compare independently serialized slide records, not an entire deck string.
  // Matching records reuse the prior string, including when slides reorder.
  // No reliance on object identity: the editor mutates elements in place.
  const { slides, ...header } = metadata
  // Index by short slide identity rather than hashing every large JSON string.
  const oldRecords = new Map(previous?.slideIds?.map((id, i) => [id, previous.slides?.[i]]))
  const slideIds = Array.from(slides, slide => slide?.id)
  const records = Array.from(slides, (slide, i) => {
    const json = JSON.stringify(slide) ?? 'null'
    const old = oldRecords.get(slideIds[i])
    return old === json ? old : json
  })
  return { json: JSON.stringify(header), slides: records, slideIds,
    ...(assets === undefined ? {} : { assets: { ...assets } }) }
}

export function restoreHistoryDoc(snapshot: HistoryDoc): BentoDoc {
  const doc = JSON.parse(snapshot.json) as BentoDoc
  if (snapshot.slides !== undefined) doc.slides = snapshot.slides.map(json => JSON.parse(json))
  if (snapshot.assets !== undefined) doc.assets = { ...snapshot.assets }
  return doc
}
