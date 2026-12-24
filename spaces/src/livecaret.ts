// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The caret, and the words being typed, across a change from somebody else.
//
// Such a change draws the page again. That took the element the caret was in,
// so whatever was typed next went nowhere. Here: which seat the caret was in
// and beside which character (`seatNow`, `sitAgain`), and what to write when an
// input method holds the element and it cannot be drawn yet (`mergeTyped`).

import { escText } from './sanitize.ts'
import { readInline } from './tags.ts'

/** Everything on a page a person types in. */
const TYPED_IN = '[data-edit],[data-cell],[data-edit-note],[data-page-title]'

/** Past this many pairs the middle of two texts is not compared character by character. */
const LCS_MAX = 4_000_000

/** For each token of `a`, its index in `b`, or -1. */
function matches(a: readonly string[], b: readonly string[]): Int32Array {
  const out = new Int32Array(a.length).fill(-1)
  let p = 0, x = a.length, y = b.length
  while (p < x && p < y && a[p] === b[p]) { out[p] = p; p++ }
  while (x > p && y > p && a[x - 1] === b[y - 1]) out[--x] = --y
  const n = x - p, m = y - p
  if (!n || !m || n * m > LCS_MAX) return out
  const w = m + 1, len = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    len[i * w + j] = a[p + i] === b[p + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[p + i] === b[p + j]) out[p + i++] = p + j++
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++
    else j++
  }
  return out
}

/** Where the place `at` in `a` is in `b`: behind the character it was behind.
 *  At the very start there is none, so in front of the one after it. */
function place(to: Int32Array, at: number, end: number): number {
  if (at === 0) {
    for (let i = 0; i < to.length; i++) if (to[i] >= 0) return i ? 0 : to[0]
    return 0
  }
  for (let i = Math.min(at, to.length) - 1; i >= 0; i--) if (to[i] >= 0) return Math.min(to[i] + 1, end)
  return 0
}

/** Offsets into `was`, as offsets into `now`. */
export function followText(was: string, now: string, ...at: number[]): number[] {
  if (was === now) return at
  const to = matches(was.split(''), now.split(''))
  return at.map((x) => place(to, x, now.length))
}

/** Html as the pieces an edit adds or removes whole: a tag, an entity, a character. */
const pieces = (html: string): string[] => html.match(/<[^>]*>|&[#\w]{1,31};|[\s\S]/gu) ?? []

/**
 * `theirs` with the edit that made `mine` out of `base` in it. One keystroke is
 * one span, so that is all it looks for. What was removed here and is still
 * there goes; what was added goes behind the piece it was put behind.
 */
export function mergeTyped(base: string, mine: string, theirs: string): string {
  if (base === theirs || mine === theirs) return mine
  if (base === mine) return theirs
  const a = pieces(base), b = pieces(mine), c = pieces(theirs)
  let p = 0, x = a.length, y = b.length
  while (p < x && p < y && a[p] === b[p]) p++
  while (x > p && y > p && a[x - 1] === b[y - 1]) { x--; y-- }
  const to = matches(a, c)
  const at = place(to, p, c.length)
  for (let i = p; i < x; i++) if (to[i] >= 0) c[to[i]] = ''
  return [...c.slice(0, at), ...b.slice(p, y), ...c.slice(at)].join('')
}

// ---- the DOM half -----------------------------------------------------------

/** What an offset counts in a host: its characters, and a line break as one. */
function parts(host: HTMLElement): Array<Text | HTMLBRElement> {
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const out: Array<Text | HTMLBRElement> = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n instanceof Text || n instanceof HTMLBRElement) out.push(n)
  return out
}
const sizeOf = (n: Text | HTMLBRElement): number => (n instanceof Text ? n.length : 1)
const textIn = (host: HTMLElement): string => parts(host).map((n) => (n instanceof Text ? n.data : '\n')).join('')

function offsetOf(host: HTMLElement, node: Node, offset: number): number {
  const at = document.createRange()
  at.setStart(node, offset)
  let n = 0
  for (const p of parts(host)) {
    if (p === node) return n + offset
    if (at.comparePoint(p, 0) >= 0) break
    n += sizeOf(p)
  }
  return n
}

/** `front`: at a border between two pieces of text, at the start of the second. */
function pointAt(host: HTMLElement, offset: number, front: boolean): [Node, number] {
  const all = parts(host)
  let n = 0
  for (let i = 0; i < all.length; i++) {
    const p = all[i], size = sizeOf(p)
    if (p instanceof Text && (offset < n + size || (offset === n + size && !(front && all[i + 1] instanceof Text)))) return [p, offset - n]
    if (!(p instanceof Text) && offset <= n) return [p.parentNode!, [...p.parentNode!.childNodes].indexOf(p)]
    n += size
  }
  return [host, host.childNodes.length]
}

const isCode = (host: HTMLElement): boolean => host.closest('.sp-b-code') !== null

/** What a host holds, as the document writes it: source code has colours in it
 *  that are only drawn. */
export const hostHtml = (host: HTMLElement): string =>
  isCode(host) ? escText(host.textContent ?? '') : readInline(host)

interface End { node: Node; offset: number; at: number; front: boolean }

export interface Seat {
  host: HTMLElement
  /** what finds it on the page drawn anew */
  find: string
  text: string
  html: string
  /** the selection's fixed end and its moving end; null when there is none in it */
  ends: [End, End] | null
  /** the words of a table cell's row: rows come and go above it */
  row: string | null
  /** source code, whose listeners are its own */
  code: boolean
}

const rowText = (host: HTMLElement): string | null =>
  host.dataset.cell === undefined ? null
    : JSON.stringify([...host.parentElement?.querySelectorAll<HTMLElement>('[data-cell]') ?? []].map((c) => c.textContent))

/** The seat somebody is typing in, if any. */
export function seatNow(root: HTMLElement): Seat | null {
  const host = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(TYPED_IN)
  if (!host || !root.contains(host) || !host.isContentEditable) return null
  const { edit, cell, editNote, pageTitle, r, c } = host.dataset
  const is = (name: string, v: string): string => `[data-${name}="${CSS.escape(v)}"]`
  const find = edit !== undefined ? is('edit', edit) : editNote !== undefined ? is('edit-note', editNote)
    : pageTitle !== undefined ? is('page-title', pageTitle) : `${is('cell', cell!)}${is('r', r!)}${is('c', c!)}`
  const sel = getSelection()
  const end = (node: Node | null, offset: number): End | null => node && host.contains(node)
    ? { node, offset, at: offsetOf(host, node, offset), front: offset === 0 && node instanceof Text } : null
  const from = end(sel?.anchorNode ?? null, sel?.anchorOffset ?? 0), to = end(sel?.focusNode ?? null, sel?.focusOffset ?? 0)
  return { host, find, text: textIn(host), html: hostHtml(host), ends: from && to ? [from, to] : null, row: rowText(host), code: isCode(host) }
}

/**
 * Put the caret back on the page drawn anew. The element it was in goes back
 * into the page too, with the new words in it: an open menu, a hint and the
 * typing run all hold on to it. Returns the element, or null when what was being
 * typed in is not there any more.
 */
export function sitAgain(root: HTMLElement, seat: Seat): HTMLElement | null {
  let next = root.querySelector<HTMLElement>(seat.find)
  let moved = false
  if (next && seat.row !== null && rowText(next) !== seat.row) {
    // a row came or went above it: to the row with the same words, if there is one
    const same = [...root.querySelectorAll<HTMLElement>(`[data-cell="${CSS.escape(next.dataset.cell!)}"][data-c="${CSS.escape(next.dataset.c!)}"]`)]
      .filter((x) => rowText(x) === seat.row)
    if (same.length === 1) { next = same[0]; moved = true }
  }
  if (!next?.isContentEditable) return null
  let { host } = seat
  let kept = false
  // its listeners know the row by number, and are others in a code block
  if (moved || host.tagName !== next.tagName || seat.code !== isCode(next)) host = next
  else {
    kept = isCode(next) ? host.innerHTML === next.innerHTML : readInline(next) === seat.html
    if (!kept) host.replaceChildren(...next.childNodes)
    for (const { name } of [...host.attributes]) if (!next.hasAttribute(name)) host.removeAttribute(name)
    for (const { name, value } of [...next.attributes]) if (host.getAttribute(name) !== value) host.setAttribute(name, value)
    next.replaceWith(host)
  }
  host.focus({ preventScroll: true })
  if (!seat.ends) return host
  const [a, b] = kept ? seat.ends.map((e): [Node, number] => [e.node, e.offset])
    : followText(seat.text, textIn(host), seat.ends[0].at, seat.ends[1].at).map((at, i) => pointAt(host, at, seat.ends![i].front))
  getSelection()?.setBaseAndExtent(a[0], a[1], b[0], b[1])
  return host
}
