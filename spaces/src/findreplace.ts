// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Find and replace over the text a reader can see.
//
// Its own module, needing no DOM, for one reason: the number the interface
// shows and the number of things that change must be the same number, and that
// is a property worth testing directly rather than by clicking. Counting and
// replacing are built on one matcher (`readHtml` + `matches`), so they cannot
// drift.

import { type Block, tableOf, writeTable, linkCard, linkCardHtml } from './model.ts'
import { escText, inertBody } from './sanitize.ts'

/** A piece of an inline-html string: its markup, and the text it shows. */
interface Piece { raw: string; text: string; whole: boolean }

/** A tag, an entity, a run of text, or a stray `<` / `&` that is just text. A
 *  quoted attribute may hold a `>`, so the quotes are read as part of the tag. */
const PIECE = /<(?:!--[\s\S]*?-->|[a-zA-Z/!?](?:"[^"]*"|'[^']*'|[^'">])*>)|&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);|[^<&]+|[<&]/g
/** Tags that do not break the line of text they sit in. */
const JOINS = /^<\/?(?:a|b|i|u|s|em|strong|code|span|mark|sub|sup)\b/i
const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': '\u00a0' }

/** The character(s) an entity shows. The five an html serializer writes are
 *  here; a named one an agent wrote (`&mdash;`) is asked of the parser. */
function decode(ent: string): string {
  const known = ENTITY[ent]
  if (known !== undefined) return known
  const n = /^&#(?:[xX]([\da-fA-F]+)|(\d+));$/.exec(ent)
  if (n) {
    const code = n[1] ? parseInt(n[1], 16) : Number(n[2])
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd'
  }
  return typeof document === 'undefined' ? ent : inertBody(ent).textContent ?? ent
}

/** Inline html as the pieces it is made of. Markup shows nothing, except that
 *  a `<br>` (or any block tag) ends the line, so no match runs across it. */
function readHtml(html: string): Piece[] {
  // most blocks are plain words
  if (!/[<&]/.test(html)) return [{ raw: html, text: html, whole: false }]
  return (html.match(PIECE) ?? []).map((raw) =>
    raw.length > 1 && raw[0] === '<' ? { raw, text: JOINS.test(raw) || raw[1] === '!' ? '' : '\n', whole: true }
      : raw.length > 1 && raw[0] === '&' ? { raw, text: decode(raw), whole: true }
        : { raw, text: raw, whole: false })
}

/** One spelling for comparing: case-blind, and a no-break space is a space —
 *  the browser types one for a trailing space, and nobody can see which it is. */
const fold = (s: string): string => s.toLowerCase().replace(/\u03c2/g, '\u03c3').replace(/\u00a0/g, ' ')

/**
 * Where `needle` is in `text`: [start, end) pairs, left to right, no overlaps.
 *
 * CASE-INSENSITIVE, WITH OFFSETS INTO THE ORIGINAL. Lower case is not always
 * the same length (`İ` becomes two characters), so an offset into the folded
 * string is not an offset into the text: `İ target` used to change `arget `.
 * A hit has to begin and end on whole characters of the original.
 */
function matches(text: string, needle: string): Array<[number, number]> {
  const want = fold(needle)
  if (!want) return []
  let hay = fold(text)
  let at: number[] | null = null
  if (hay.length !== text.length) {
    at = []
    hay = ''
    let i = 0
    for (const ch of text) {
      const f = fold(ch)
      for (let k = 0; k < f.length; k++) at.push(f.length === ch.length ? i + k : i)
      hay += f
      i += ch.length
    }
    at.push(i)
  }
  const out: Array<[number, number]> = []
  for (let from = 0; ;) {
    const s = hay.indexOf(want, from)
    if (s < 0) return out
    const e = s + want.length
    if (at && ((s > 0 && at[s] === at[s - 1]) || at[e] === at[e - 1])) { from = s + 1; continue }
    out.push(at ? [at[s], at[e]] : [s, e])
    from = e
  }
}

const shown = (pieces: Piece[]): string => pieces.map((p) => p.text).join('')

/** How many times `needle` is in this inline html, as it reads on the page. */
export function countOutsideTags(html: string | undefined, needle: string): number {
  return html && needle ? matches(shown(readHtml(html)), needle).length : 0
}

/**
 * Replace every one of them, leaving the markup as it was.
 *
 * A match may run across tags (`wid<b>get</b>` reads as one word): the new
 * text goes where the match began and the tags stay, empty if they held
 * nothing else. The new text is TEXT, so it is escaped on the way in.
 */
export function replaceOutsideTags(html: string, needle: string, withText: string): string {
  if (!html || !needle) return html
  const pieces = readHtml(html)
  const hits = matches(shown(pieces), needle)
  if (!hits.length) return html
  const put = escText(withText)
  let out = ''
  let pos = 0
  let h = 0
  for (const p of pieces) {
    const end = pos + p.text.length
    if (!p.text) { out += p.raw; continue }
    let from = pos
    let touched = false
    while (h < hits.length && hits[h][0] < end) {
      const [s, e] = hits[h]
      touched = true
      if (s >= pos) out += (p.whole ? '' : p.raw.slice(from - pos, s - pos)) + put
      from = Math.min(e, end)
      if (e > end) break
      h++
    }
    // an entity is one character: it goes whole or stays whole
    if (!touched) out += p.raw
    else if (!p.whole) out += p.raw.slice(from - pos)
    pos = end
  }
  return out
}

/** The same two, for a field that holds plain text (a title, a card's words). */
export const countText = (text: string, needle: string): number => (needle ? matches(text, needle).length : 0)
export function replaceText(text: string, needle: string, withText: string): string {
  let out = ''
  let from = 0
  for (const [s, e] of needle ? matches(text, needle) : []) { out += text.slice(from, s) + withText; from = e }
  return out + text.slice(from)
}

/** Types whose `html` only repeats what other fields or other pages say. It is
 *  worth FINDING (a status, a chart's sentence) and must not be rewritten:
 *  the next repaint would still show the old words. */
const DERIVED = new Set(['prop', 'embed', 'pagelink', 'chart'])

/** One text a reader sees in a block. */
interface Field {
  count(needle: string): number
  /** absent: found, never replaced */
  replace?(needle: string, withText: string): void
  /** the table cell it is */
  r?: number
  c?: number
}

/** Every text a block shows. A table's is in its CELLS and a link card's is in
 *  its fields; their `html` is a fallback for older builds, not on the page. */
function fieldsOf(b: Block): Field[] {
  const rec = b as Record<string, unknown>
  const html = (key: string): Field[] => typeof rec[key] !== 'string' ? [] : [{
    count: (n) => countOutsideTags(rec[key] as string, n),
    replace: (n, w) => { rec[key] = replaceOutsideTags(rec[key] as string, n, w) },
  }]
  const plain = (key: string): Field[] => typeof rec[key] !== 'string' ? [] : [{
    count: (n) => countText(rec[key] as string, n),
    replace: (n, w) => { rec[key] = replaceText(rec[key] as string, n, w) },
  }]
  if (b.type === 'table') {
    const rows = Array.isArray(b.rows) ? b.rows as unknown[] : []
    return rows.flatMap((row, r) => !Array.isArray(row) ? [] : row.flatMap((cell, c) =>
      typeof cell !== 'string' || !cell ? [] : [{
        r, c, count: (n: string) => countOutsideTags(cell, n),
        replace: (n: string, w: string) => { row[c] = replaceOutsideTags(cell, n, w) },
      }]))
  }
  if (b.type === 'link') return [...plain('title'), ...plain('desc'), ...plain('site')]
  if (b.type === 'image' || b.type === 'media') return html('caption')
  if (b.type === 'view') return plain('html')
  if (DERIVED.has(b.type)) return html('html').map(({ replace: _r, ...f }) => f)
  return html('html')
}

/** Where `needle` is in a block, one entry per occurrence. */
export function findInBlock(b: Block, needle: string): Array<{ r?: number; c?: number; locked: boolean }> {
  if (!needle) return []
  return fieldsOf(b).flatMap((f) =>
    Array.from({ length: f.count(needle) }, () => ({ r: f.r, c: f.c, locked: !f.replace })))
}

/** Replace every occurrence in a block and keep its derived `html` in step.
 *  Returns how many changed. */
export function replaceInBlock(b: Block, needle: string, withText: string): number {
  let n = 0
  for (const f of fieldsOf(b)) {
    const here = f.replace ? f.count(needle) : 0
    if (!here) continue
    n += here
    f.replace!(needle, withText)
  }
  if (n && b.type === 'table') writeTable(b, tableOf(b))
  if (n && b.type === 'link') b.html = linkCardHtml(linkCard(b))
  return n
}
