// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Offsets in a block's text, and the points on the page they stand for.
//
// One rule, used by the caret, comments, find and links. What is drawn in
// place of text (a footnote, a citation, a reference, a field, a formula)
// shows characters the document does not hold, so a reader that counted them,
// or counted them differently, would put its highlight on the wrong words.

import { isNoteAtom } from './render.ts';
import { isXrefAtom } from './xref.ts';
import { isCiteAtom } from './cite.ts';
import { isFieldAtom } from './fields.ts';
import type { ATOM_KEYS } from './blocksplice.ts';

export interface Point { node: Node; offset: number }

/**
 * How many characters of the block's text an element drawn in place of text
 * stands for, or null for one whose text is its own. A footnote, a citation, a
 * reference and a field stand for none, whatever they show; a formula stands
 * for its source.
 */
export function opaque(el: Element): number | null {
  if (isNoteAtom(el) || isXrefAtom(el) || isCiteAtom(el) || isFieldAtom(el)) return 0;
  return el.classList.contains('t-math') ? el.getAttribute('data-tex')?.length ?? null : null;
}

/** Characters before (container, offset) inside this block. */
export function offsetIn(block: HTMLElement, container: Node, offset: number): number {
  let count = 0, done = false;
  const walk = (n: Node): void => {
    if (done) return;
    if (n === container && n.nodeType !== 3) {
      // an element container: offset counts CHILDREN, not characters
      for (let i = 0; i < offset && i < n.childNodes.length; i++) walk(n.childNodes[i]);
      done = true; return;
    }
    if (n.nodeType === 3) {
      if (n === container) { count += Math.min(offset, n.nodeValue!.length); done = true; return; }
      count += n.nodeValue!.length; return;
    }
    const w = n.nodeType === 1 ? opaque(n as Element) : null;
    if (w !== null) { if (n.contains(container)) done = true; else count += w; return; }
    for (const c of Array.from(n.childNodes)) { walk(c); if (done) return; }
  };
  // From the block ITSELF: a boundary can sit on the block element (Chrome's
  // triple-click ends at the next paragraph's element, offset 0), and a walk
  // over its children alone never met that container and counted the whole
  // block.
  walk(block);
  return count;
}

/**
 * The point `at` characters into this block. Where two places share the offset
 * (beside a marker, or where formatting changes) it is the first of them. For
 * the start of a stretch of text ask for `start`: the place its first
 * character is at, past any marker before it. A place inside a formula is its
 * near edge, or its far one for an `end`.
 */
export function pointAt(block: HTMLElement, at: number, edge?: 'start' | 'end'): Point | null {
  let count = 0;
  let last: Point | null = null;
  const walk = (n: Node): Point | null => {
    if (n.nodeType === 3) {
      const len = n.nodeValue!.length;
      if (edge === 'start' ? count + len > at : count + len >= at) return { node: n, offset: at - count };
      count += len;
      last = { node: n, offset: len };
      return null;
    }
    const w = n.nodeType === 1 ? opaque(n as Element) : null;
    if (w !== null) {
      if (!w) return null;
      const node = n.parentNode!, i = Array.prototype.indexOf.call(node.childNodes, n);
      if (count + w > at) return { node, offset: edge === 'end' && at > count ? i + 1 : i };
      count += w;
      last = { node, offset: i + 1 };
      return null;
    }
    for (const c of Array.from(n.childNodes)) { const r = walk(c); if (r) return r; }
    return null;
  };
  for (const c of Array.from(block.childNodes)) { const r = walk(c); if (r) return r; }
  return last;
}

/** The text from `from` to `to` in this block, as a range on the page. */
export function rangeOf(block: HTMLElement, from: number, to: number): Range | null {
  const a = pointAt(block, from, to > from ? 'start' : undefined), b = pointAt(block, to, 'end');
  if (!a || !b) return null;
  const r = document.createRange();
  try { r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset); } catch { return null; }
  return r;
}

export interface Marker { el: Element; key: typeof ATOM_KEYS[number] }

/** The footnotes, citations, references and fields at offset `at`, in page order. */
export function markersAt(block: HTMLElement, at: number): Marker[] {
  const out: Marker[] = [];
  let count = 0;
  const walk = (n: Node): void => {
    if (count > at) return;
    if (n.nodeType === 3) { count += n.nodeValue!.length; return; }
    if (n.nodeType !== 1) return;
    const el = n as Element, w = opaque(el);
    if (w === null) { for (const c of Array.from(n.childNodes)) walk(c); return; }
    // section and caption numbers are derived: drawn like these, and not in the document
    const key = w || count !== at ? null : el.matches('sup.t-note') ? 'notes' : el.matches('span.t-xref') ? 'refs'
      : isCiteAtom(el) ? 'cites' : isFieldAtom(el) ? 'fields' : null;
    if (key) out.push({ el, key });
    count += w;
  };
  walk(block);
  return out;
}
