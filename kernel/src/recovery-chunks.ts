// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Stable chunks for the existing opaque DocStore Snapshot JSON wire format.
// Split metadata from each asset, so changing metadata or inserting an asset
// cannot shift every later chunk. The host reconstructs ordinary JSON bytes;
// frozen shells continue to parse the same snapshot shape. No I/O here.
import type { KernelDoc } from './doc.ts'

export const RECOVERY_CHUNK_BYTES = 3 * 1024 * 1024
export const RECOVERY_MAX_BYTES = 256 * 1024 * 1024
export const RECOVERY_MAX_CHUNKS = 4096
type Part = { size: number } | { reuse: number }
type AssetBase = { value: string; indices: number[]; sizes: number[] }
export interface RecoveryChunkBase {
  docId: string
  generation: string
  assets: ReadonlyMap<string, AssetBase>
  sizes: readonly number[]
}
export interface RecoveryChunkPlan {
  docId: string
  expected: string | null
  parts: Part[]
  sizes: number[]
  /** Eager new chunks, keyed by destination index; empty in deferred mode. */
  fresh: ReadonlyMap<number, Uint8Array>
  /** Immutable captured text slices, encoded one at a time by the transfer. */
  deferred?: ReadonlyMap<number, string>
  /** Share immutable asset strings, not their encoded byte arrays. */
  accept(generation: string): RecoveryChunkBase
}

const encoder = new TextEncoder()

/** Capture synchronously before any await. Reject unsupported/oversize shapes
 * rather than silently losing content. The caller must check the seal before
 * capture, and use the base only when its generation matches host status. */
export function planRecoveryChunks(
  doc: KernelDoc, at: number, expected: string | null,
  base?: RecoveryChunkBase,
  encoding: 'eager' | 'deferred' | 'bounded-ascii' = 'eager',
): RecoveryChunkPlan | null {
  const { collab: _collab, assets, ...metadata } = doc as KernelDoc & {
    collab?: unknown; assets?: unknown
  }
  if (!Number.isFinite(at) || typeof doc.docId !== 'string' || typeof doc.title !== 'string') return null
  if (assets !== undefined && (
    assets === null || typeof assets !== 'object' || Array.isArray(assets) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(assets)) ||
    Object.values(assets).some(v => typeof v !== 'string')
  )) return null
  const docId = doc.docId
  const previous = base?.docId === docId && base.generation === expected ? base : undefined
  const parts: Part[] = []
  const sizes: number[] = []
  const fresh = new Map<number, Uint8Array>()
  const deferred = encoding === 'deferred' ? new Map<number, string>() : undefined
  // Reuse one bounded scratch buffer to determine exact UTF-8 sizes for
  // the begin manifest, rather than retain a byte array for every slice.
  let scratch: Uint8Array | undefined
  const next = new Map<string, AssetBase>()
  let total = 0
  function add(part: Part, size: number, bytes?: Uint8Array): boolean {
    if (size > RECOVERY_CHUNK_BYTES || parts.length >= RECOVERY_MAX_CHUNKS ||
      total + size > RECOVERY_MAX_BYTES) return false
    if (bytes) fresh.set(parts.length, bytes)
    parts.push(part); sizes.push(size); total += size
    return true
  }
  function append(text: string): { indices: number[]; sizes: number[] } | null {
    // Encode bounded UTF-16 slices; do not split surrogate pairs. Encode
    // conservatively so each UTF-8 chunk stays below the host's byte limit.
    const indices: number[] = [], lengths: number[] = []
    for (let i = 0; i < text.length;) {
      let end = Math.min(text.length, i + Math.floor(RECOVERY_CHUNK_BYTES / 3))
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--
      const slice = text.slice(i, end)
      const index = parts.length
      let size: number
      if (deferred) {
        scratch ??= new Uint8Array(RECOVERY_CHUNK_BYTES)
        const result = encoder.encodeInto(slice, scratch)
        if (result.read !== slice.length) return null
        size = result.written
        if (!add({ size }, size)) return null
        deferred.set(index, slice)
      } else {
        const bytes = encoder.encode(slice)
        size = bytes.length
        if (!add({ size }, size, bytes)) return null
      }
      indices.push(index); lengths.push(size)
      i = end
    }
    return { indices, sizes: lengths }
  }
  // For printable ASCII assets without quote or backslash, double JSON
  // escaping is exactly two escaped quotes around the original value.
  // Encode the virtual string in the original planner's chunk boundaries
  // without constructing or retaining a whole escaped copy. No raw Unicode
  // or control characters are eligible for this specialized path.
  function appendAsciiAsset(value: string): { indices: number[]; sizes: number[] } | null {
    const indices: number[] = [], lengths: number[] = []
    const length = value.length + 4
    const cap = Math.floor(RECOVERY_CHUNK_BYTES / 3)
    for (let i = 0; i < length; i += cap) {
      const end = Math.min(length, i + cap)
      const size = end - i
      if (parts.length >= RECOVERY_MAX_CHUNKS || total + size > RECOVERY_MAX_BYTES) return null
      const bytes = new Uint8Array(size)
      const start = Math.max(i, 2), stop = Math.min(end, value.length + 2)
      if (stop > start) {
        const result = encoder.encodeInto(value.slice(start - 2, stop - 2), bytes.subarray(start - i, stop - i))
        if (result.read !== stop - start || result.written !== stop - start) return null
      }
      // The virtual prefix and suffix are each backslash + double quote.
      for (const position of [0, 1, length - 2, length - 1]) {
        if (position >= i && position < end)
          bytes[position - i] = position === 0 || position === length - 2 ? 92 : 34
      }
      indices.push(parts.length); lengths.push(size)
      if (!add({ size }, size, bytes)) return null
    }
    return { indices, sizes: lengths }
  }
  // Snapshot.json is itself a JSON string. Quote fragments twice, without
  // the surrounding quotes on the outer string. This is exactly what the
  // old JSON.parse(snapshot).json reader expects.
  const escaped = (text: string) => JSON.stringify(text).slice(1, -1)
  try {
    const header = JSON.stringify({ docId: doc.docId, at, title: doc.title }).slice(0, -1) + ',"json":"'
    const meta = JSON.stringify(metadata)
    if (!append(header + escaped(assets === undefined ? meta : meta.slice(0, -1) + ',"assets":{'))) return null
    if (assets !== undefined) {
      for (const [key, value] of Object.entries(assets as Record<string, string>)) {
        if (!append(escaped((next.size ? ',' : '') + JSON.stringify(key) + ':'))) return null
        const old = previous?.assets.get(key)
        if (old?.value === value && old.indices.length === old.sizes.length &&
          old.indices.every((index, i) => Number.isInteger(index) && index >= 0 && previous?.sizes[index] === old.sizes[i])) {
          const indices: number[] = []
          for (let i = 0; i < old.indices.length; i++) {
            indices.push(parts.length)
            if (!add({ reuse: old.indices[i] }, old.sizes[i])) return null
          }
          next.set(key, { value, indices, sizes: [...old.sizes] })
        } else {
          // Changed values alone are quoted and encoded. JSON.stringify(value)
          // produces exact inner JSON escaping, including lone surrogates.
          if (value.length > RECOVERY_MAX_BYTES - total) return null
          const added = encoding === 'bounded-ascii' && !/[^\x20-\x21\x23-\x5b\x5d-\x7e]/.test(value)
            ? appendAsciiAsset(value) : append(escaped(JSON.stringify(value)))
          if (!added) return null
          next.set(key, { value, ...added })
        }
      }
      if (!append(escaped('}}'))) return null
    }
    if (!append('"}')) return null
  } catch { return null }
  scratch = undefined
  return { docId, expected, parts, sizes, fresh, ...(deferred ? { deferred } : {}),
    accept: generation => ({ docId, generation, assets: next, sizes: [...sizes] }) }
}
