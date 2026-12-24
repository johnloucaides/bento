// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Prepared plaintext body parts. The portable format is still docText's
// exact JSON, with top-level assets last. Not yet wired to file output.
// Capture the metadata JSON and immutable asset references synchronously;
// a caller may consume the parts later without observing live edits.
export const SAVE_PART_CHARS = 256 * 1024

export function* boundedSaveParts(text: string): Generator<string> {
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + SAVE_PART_CHARS, text.length)
    // Blob/TextEncoder normalize unmatched surrogates independently per
    // part. Never divide a valid pair at a boundary.
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 &&
        text.charCodeAt(end - 1) <= 0xdbff && text.charCodeAt(end) >= 0xdc00 &&
        text.charCodeAt(end) <= 0xdfff) end--
    yield text.slice(i, end)
    i = end
  }
}

export interface PlainSaveBody {
  /** Captured top-level format, derived from the serialized metadata. */
  format: string | null
  /** Fresh iterator each time; never joins the entire asset dictionary. */
  parts(): Iterable<string>
  /** Safe for the raw-text document block, including closing tag text. */
  escapedParts(): Iterable<string>
  /** Would escapedParts(), joined, be at most `limit` UTF-16 units? */
  fitsIn(limit: number): boolean
}

export function preparePlainSaveBody(doc: object): PlainSaveBody | null {
  // Only ordinary JSON documents qualify; retain the existing serializer
  // for ambiguous/unsupported data rather than changing JSON semantics.
  const proto = Object.getPrototypeOf(doc)
  if ((proto !== Object.prototype && proto !== null) || 'toJSON' in doc) return null
  if (Object.keys(doc).some(k => !('value' in Object.getOwnPropertyDescriptor(doc, k)!))) return null
  const { assets, ...rest } = doc as { assets?: unknown }
  let pairs: [string, string][] | undefined
  if (assets !== undefined) {
    if (!assets || typeof assets !== 'object' || Array.isArray(assets) || 'toJSON' in assets ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(assets))) return null
    pairs = []
    for (const key of Object.keys(assets)) {
      const descriptor = Object.getOwnPropertyDescriptor(assets, key)!
      if (!('value' in descriptor) || typeof descriptor.value !== 'string') return null
      pairs.push([key, descriptor.value])
    }
  }
  const head = JSON.stringify(rest)
  if (!head.startsWith('{') || !head.endsWith('}')) return null
  function* parts(): Generator<string> {
    if (!pairs) { yield* boundedSaveParts(head); return }
    yield* boundedSaveParts(head.slice(0, -1))
    yield head === '{}' ? '\n"assets":{' : ',\n"assets":{'
    for (let i = 0; i < pairs.length; i++) {
      const [key, value] = pairs[i]
      if (i) yield ','
      yield* boundedSaveParts(JSON.stringify(key))
      yield ':"'
      // Quoting each bounded slice and removing its surrounding quotes
      // preserves JSON escaping, including lone UTF-16 surrogates.
      for (const slice of boundedSaveParts(value)) {
        yield* boundedSaveParts(JSON.stringify(slice).slice(1, -1))
      }
      yield '"'
    }
    yield '}}'
  }
  function* escapedParts(): Generator<string> {
    for (const part of parts()) {
      yield* boundedSaveParts(part.includes('<') ? part.replace(/</g, '\\u003c') : part)
    }
  }
  function fitsIn(limit: number): boolean {
    // No character grows by more than six (`<` and control characters become
    // \uXXXX), so an ordinary document is settled without reading it. Only one
    // within a sixth of the limit is counted.
    let raw = head.length + 16
    for (const [key, value] of pairs ?? []) raw += key.length + value.length + 8
    if (raw * 6 <= limit) return true
    let n = 0
    for (const part of escapedParts()) if ((n += part.length) > limit) return false
    return true
  }
  const leading = /^\{"format":"bento\/([A-Za-z0-9_-]+)"[,}]/.exec(head.slice(0, 128))
  const format = leading ? 'bento/' + leading[1] : JSON.parse(head)?.format
  return { parts, escapedParts, fitsIn, format: typeof format === 'string' ? format : null }
}
