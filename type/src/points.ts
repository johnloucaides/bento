// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Offsets in a block's text, and the points on the page they stand for.
//
// One rule, used by the caret, comments, find and links. What is drawn in
// place of text (a footnote, a citation, a reference, a field, a formula)
// shows characters the document does not hold, so a reader that counted them,
// or counted them differently, would put its highlight on the wrong words.

import { standsFor } from './render.ts';
import { isCiteAtom } from './cite.ts';
import { isFieldAtom } from './fields.ts';
import type { ATOM_KEYS } from './blocksplice.ts';

export interface Point { node: Node; offset: number }

/** How many characters of the block's text an element drawn in place of text stands for (render.ts `standsFor`); null for one whose text is its own. */
export const opaque = (el: Element): number | null => standsFor(el)?.length ?? null;

/** Whether (node, offset), inside `el`, is past everything `el` shows. */
export function pastAll(el: Element, node: Node, offset: number): boolean {
  const rest = document.createRange();
  rest.selectNodeContents(el);
  rest.setStart(node, offset);
  return !rest.toString();
}

/** Characters before (container, offset) inside this block. */
export function offsetIn(block: HTMLElement, container: Node, offset: number): number {
  let count = 0, done = false;
  const walk = (n: Node): void => {
    if (done) return;
    if (n === container && n.nodeType !== 3) {
      // an element container: offset counts CHILDREN, not characters
      const w = n.nodeType === 1 && n !== block ? opaque(n as Element) : null;
      if (w !== null) { if (pastAll(n as Element, container, offset)) count += w; done = true; return; }
      for (let i = 0; i < offset && i < n.childNodes.length; i++) walk(n.childNodes[i]);
      done = true; return;
    }
    if (n.nodeType === 3) {
      if (n === container) { count += Math.min(offset, n.nodeValue!.length); done = true; return; }
      count += n.nodeValue!.length; return;
    }
    const w = n.nodeType === 1 ? opaque(n as Element) : null;
    if (w !== null) {
      const within = n.contains(container);
      if (!within || pastAll(n as Element, container, offset)) count += w;
      if (within) done = true;
      return;
    }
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

/**
 * What of the document this element draws in place of text; null for text, and
 * for a section or caption number, which is drawn like these and is not in it.
 */
const drawn = (el: Element): typeof ATOM_KEYS[number] | 'math' | null =>
  opaque(el) === null ? null : el.matches('sup.t-note') ? 'notes' : el.matches('span.t-xref') ? 'refs'
    : isCiteAtom(el) ? 'cites' : isFieldAtom(el) ? 'fields' : el.matches('.t-math') ? 'math' : null;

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
    const key = count === at ? drawn(el) : null;
    if (key && key !== 'math') out.push({ el, key });
    count += w;
  };
  walk(block);
  return out;
}

const units = (block: HTMLElement): Element[] => Array.from(block.querySelectorAll('*')).filter(drawn);

/** Whether this stretch of the page takes in, or cuts into, something drawn in place of text. */
export const holdsUnit = (block: HTMLElement, r: AbstractRange): boolean => {
  const live = document.createRange();
  live.setStart(r.startContainer, r.startOffset);
  live.setEnd(r.endContainer, r.endOffset);
  return units(block).some(el => live.intersectsNode(el));
};

/** What is drawn in place of text right before (or after) this point, with no text of the block between; null when a character is nearer. */
export function unitBeside(block: HTMLElement, node: Node, offset: number, before: boolean): Element | null {
  const at = document.createRange();
  at.setStart(node, offset);
  const near = units(block).filter(el => {
    if (el.contains(node)) return pastAll(el, node, offset) === before;
    return before ? at.comparePoint(el, el.childNodes.length) < 0 : at.comparePoint(el, 0) > 0;
  });
  const el = before ? near.pop() : near[0];
  if (!el) return null;
  if (el.contains(node)) return el;
  const gap = document.createRange();
  if (before) { gap.setStartAfter(el); gap.setEnd(node, offset); } else { gap.setStart(node, offset); gap.setEndBefore(el); }
  return gap.toString() ? null : el;
}
