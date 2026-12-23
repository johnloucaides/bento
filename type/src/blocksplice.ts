// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Edits that join, split, remove and insert whole blocks. Model only, no DOM:
// each mutates the document it is given, inside the caller's one commit.

import { normalize, type Mark } from './inline.ts';
import { isList, uid, spliceText, type Block, type TypeDoc } from './model.ts';
import { commentsOnEdit, commentsOnSplit, commentsOnMerge } from './comments.ts';
import { trackEdit } from './track.ts';

/** Blocks whose text the caret edits; the rest (picture, formula, contents) are atoms. */
export const TEXT_KINDS: ReadonlySet<Block['kind']> = new Set<Block['kind']>(['para', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol', 'cell', 'caption']);

/**
 * `cur` appended to `prev`, which keeps its identity, kind and paragraph
 * settings. Everything anchored by offset into `cur` — marks, footnotes,
 * cross-references, citations, fields — moves with its words. (The join this
 * replaced carried only marks and footnotes, so Backspace before a paragraph
 * with a citation in it dropped the citation.)
 */
export function joinBlocks(prev: Block, cur: Block): Block {
  const at = prev.text.length;
  const out: Block = { ...prev, text: prev.text + cur.text };
  const marks = [...(prev.marks ?? []), ...(cur.marks ?? []).map(m => ({ ...m, from: m.from + at, to: m.to + at }))];
  if (marks.length) out.marks = marks; else delete out.marks;
  for (const key of ATOM_KEYS) {
    const list = [...(prev[key] ?? []), ...(cur[key] ?? []).map(x => ({ ...x, at: x.at + at }))];
    if (list.length) (out as Record<string, unknown>)[key] = list; else delete out[key];
  }
  return out;
}

/**
 * Split `d.body[i]` at `at`, in place, inside the caller's commit. Returns
 * the new tail block's id.
 */
export function splitIn(d: TypeDoc, i: number, at: number): string | null {
  const src = d.body[i];
  if (!src) return null;
  const head = spliceKeep(src, 0, at);
  const tail: Block = {
    id: uid(),
    // a heading's continuation is a paragraph — nobody wants two headings;
    // a list item's continuation is another item at the same level, which is
    // what makes a list feel like a list rather than a kind you re-pick
    kind: src.kind === 'para' || src.kind === 'quote' || isList(src.kind) ? src.kind : 'para',
    text: src.text.slice(at),
  };
  if (isList(src.kind) && src.level) tail.level = src.level;
  Object.assign(tail, shiftPast(src, at));
  d.body.splice(i, 1, head, tail);
  commentsOnSplit(d, src.id, at, src.text.length, tail.id);
  return tail.id;
}

/** Offset-anchored atoms on a block: each entry has an `at` into `text`. */
export const ATOM_KEYS = ['notes', 'refs', 'cites', 'fields'] as const;

/**
 * The text from `from` to `to`, rebased to 0, with marks clipped to it and
 * every atom from `from` to `to` INCLUSIVE kept (an atom sits between two
 * characters, so one at either edge belongs to this piece).
 */
export function spliceKeep(b: Block, from: number, to: number): Block {
  const text = b.text.slice(from, to);
  const out: Block = { ...b, text };
  const marks = (b.marks ?? [])
    .map(m => ({ ...m, from: Math.max(0, m.from - from), to: Math.min(to - from, m.to - from) }))
    .filter(m => m.to > m.from);
  if (marks.length) out.marks = marks; else delete out.marks;
  for (const key of ATOM_KEYS) {
    const list = (b[key] ?? []).filter(n => n.at >= from && n.at <= to).map(n => ({ ...n, at: n.at - from }));
    if (list.length) (out as Record<string, unknown>)[key] = list; else delete out[key];
  }
  return out;
}

/**
 * The tail of a split: marks and atoms from `at`, rebased to 0. An atom
 * exactly at the split stays with the head. (This carried only marks and
 * footnotes; cross-references, citations and fields stayed on the head at
 * offsets past its end.)
 */
function shiftPast(b: Block, at: number): Partial<Pick<Block, 'marks' | typeof ATOM_KEYS[number]>> {
  const len = b.text.length - at;
  const out: Record<string, unknown> = {};
  const marks = (b.marks ?? [])
    .map(m => ({ ...m, from: Math.max(0, m.from - at), to: Math.min(len, m.to - at) }))
    .filter(m => m.to > m.from);
  if (marks.length) out.marks = marks;
  for (const key of ATOM_KEYS) {
    const list = (b[key] ?? []).filter(n => n.at > at).map(n => ({ ...n, at: n.at - at }));
    if (list.length) out[key] = list;
  }
  return out;
}

/** Who made a tracked edit, and when; null when the document is not tracked. */
export type By = { by: string; at: string } | null;
const track = (prev: Block, next: Block, by: By): Block => by ? trackEdit(prev, next, by.by, by.at) : next;

/** Where an insertion goes: block index, offset, and how many of the atoms AT that offset stay in front of it. */
export interface Place { k: number; at: number; left?: AtomCounts }
export type AtomCounts = Partial<Record<typeof ATOM_KEYS[number], number>>;
const atomsAt = (b: Block, at: number): AtomCounts =>
  Object.fromEntries(ATOM_KEYS.map(key => [key, (b[key] ?? []).filter(x => x.at === at).length]));

/**
 * Remove everything from `a` to `b`, inside the caller's commit, putting
 * `line` (typed text, one line) in its place. Returns where the removed text
 * was, after `line`; null when the range is not in the document or holds
 * nothing editable.
 *
 * The first block keeps its identity and the last block's remainder is
 * joined onto it, the same rule Backspace at a block's start follows; the
 * blocks between are removed. Two cases keep the structure instead and only
 * clear the selected text: a range that touches a table (fusing a cell with a
 * paragraph would break the grid) and a tracked document (the deletion is
 * recorded as struck-through text, and a paragraph break cannot be).
 */
export function deleteSpan(d: TypeDoc, a: { id: string; at: number }, b: { id: string; at: number }, line: string, by: By): Place | null {
  const i = d.body.findIndex(x => x.id === a.id), j = d.body.findIndex(x => x.id === b.id);
  if (i < 0 || j < 0 || j < i) return null;
  const keep = !!by || d.body.slice(i, j + 1).some(x => x.kind === 'cell');
  const left = TEXT_KINDS.has(d.body[i].kind) ? atomsAt(d.body[i], a.at) : undefined;
  const put = (n: number, next: Block) => {
    const prev = d.body[n], out = track(prev, next, by);
    d.body[n] = out;
    commentsOnEdit(d, prev.id, prev.text, out.text);
  };
  let at: number, k: number;
  if (keep) {
    k = -1; at = 0;
    for (let n = i; n <= j; n++) {
      const blk = d.body[n];
      if (!TEXT_KINDS.has(blk.kind)) continue;
      const from = n === i ? Math.min(a.at, blk.text.length) : 0;
      const to = n === j ? Math.min(b.at, blk.text.length) : blk.text.length;
      if (to > from) put(n, spliceText(blk, from, to - from, ''));
      if (k < 0) { k = n; at = from; }
    }
    if (k < 0) return null;                     // nothing editable in range
  } else {
    // A footnote, citation or field strictly inside the selection goes with
    // it; one exactly at either end stays (spliceKeep's rule for a split).
    // The typed text is appended to the head BEFORE the join, so it lands
    // after a marker that sat just before the selection and before one
    // that sat just after it, the way it reads on screen.
    const A = d.body[i], B = d.body[j];
    let head = TEXT_KINDS.has(A.kind) ? spliceKeep(A, 0, Math.min(a.at, A.text.length)) : null;
    if (line) head = { ...(head ?? { id: uid(), kind: 'para', text: '' }), text: (head?.text ?? '') + line };
    const tail = TEXT_KINDS.has(B.kind) ? spliceKeep(B, Math.min(b.at, B.text.length), B.text.length) : null;
    // nothing but an atom selected: it is at both edges, and stays with the head
    if (tail && i === j && a.at === b.at) for (const key of ATOM_KEYS) if (tail[key]) (tail as Record<string, unknown>)[key] = tail[key]!.filter(x => x.at > 0);
    let merged: Block;
    if (i === j && head && tail) {
      // one block (Select All in a one-paragraph document): an edit, not a merge
      merged = joinBlocks(head, tail);
      commentsOnEdit(d, A.id, A.text, merged.text);
    } else if (head && tail) {
      commentsOnEdit(d, A.id, A.text, head.text);
      commentsOnEdit(d, B.id, B.text, tail.text);
      merged = joinBlocks(head, tail);
      commentsOnMerge(d, head.id, tail.id, head.text.length);
    } else {
      if (head) commentsOnEdit(d, A.id, A.text, head.text);
      if (tail) commentsOnEdit(d, B.id, B.text, tail.text);
      merged = head ?? tail ?? { id: uid(), kind: 'para', text: '' };
    }
    // a thread on a block that goes is detached, as one on deleted text is
    for (let n = i + 1; n < j; n++) commentsOnEdit(d, d.body[n].id, d.body[n].text, '');
    at = head ? head.text.length : 0;
    d.body.splice(i, j - i + 1, merged);
    k = i;
  }
  if (keep && line) {
    put(k, spliceText(d.body[k], at, 0, line));
    at += line.length;
  }
  return { k, at, left: d.body[k].id === a.id ? left : undefined };
}

// ───────────────────────────────────────────────────────── pasted blocks

/** A pasted block: everything but the id, which is minted where it lands. */
export type Fragment = Pick<Block, 'kind' | 'text'> & Partial<Block>;

/** Marks that follow the caret when text is typed at their end. */
const FOLLOWS: ReadonlySet<string> = new Set(['b', 'i', 'u', 's', 'code', 'font']);
/** The formatting typing at `at` would have (or, over a range, that its first character has). */
export function typedMarks(b: Block, at: number, range = false): Mark[] {
  return (b.marks ?? []).filter(m => FOLLOWS.has(m.t)
    && (range || at === 0 ? m.from <= at && m.to > at : m.from < at && m.to >= at));
}

/** Marks laid over the whole of a text. */
const covering = (marks: readonly Mark[], len: number): Mark[] => marks.map(m => ({ ...m, from: 0, to: len }));

/**
 * `piece` put into `b` at `at`: text, marks and atoms. A mark that spans the
 * point is cut around it, so the piece carries only its own formatting. Of the
 * atoms exactly at `at`, the first `left` stay in front of the piece.
 */
function insertInline(b: Block, at: number, piece: Fragment, left: AtomCounts = {}): Block {
  const n = piece.text.length;
  const out: Block = { ...b, text: b.text.slice(0, at) + spaced(piece.text, b.text[at - 1], b.text[at]) + b.text.slice(at) };
  const marks: Mark[] = [];
  for (const m of b.marks ?? []) {
    if (m.from < at) marks.push({ ...m, to: Math.min(m.to, at) });
    if (m.to > at) marks.push({ ...m, from: Math.max(m.from, at) + n, to: m.to + n });
  }
  for (const m of piece.marks ?? []) marks.push({ ...m, from: m.from + at, to: m.to + at });
  const norm = normalize(marks, out.text.length);
  if (norm.length) out.marks = norm; else delete out.marks;
  for (const key of ATOM_KEYS) {
    const own = b[key] ?? [], before = own.filter(x => x.at < at), here = own.filter(x => x.at === at);
    const k = left[key] ?? 0;
    const list = [...before, ...here.slice(0, k),
      ...((piece[key] as typeof own | undefined) ?? []).map(x => ({ ...x, at: x.at + at })),
      ...[...here.slice(k), ...own.filter(x => x.at > at)].map(x => ({ ...x, at: x.at + n }))];
    if (list.length) (out as Record<string, unknown>)[key] = list; else delete out[key];
  }
  return out;
}

/**
 * Spaces the page would collapse (at a block's edge, or after another space)
 * become no-break spaces, one for one: what the browser does with typed and
 * pasted text, and without it the next keystroke deletes them.
 */
function spaced(text: string, before: string | undefined, after: string | undefined): string {
  if (!/[ \t]/.test(text)) return text;
  let out = '', prev = before;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = i + 1 < text.length ? text[i + 1] : after;
    const collapses = prev === undefined || prev === ' ' || prev === '\t' || next === undefined
      || (i + 1 === text.length && next === ' ');
    prev = (c === ' ' || c === '\t') && collapses ? '\u00a0' : c;
    out += prev;
  }
  return out;
}

/** Several pieces as one, a space between them: where only one block is allowed. */
function flatten(pieces: readonly Fragment[]): Fragment {
  const out: Fragment = { kind: 'para', text: '' };
  const text: string[] = [], marks: Mark[] = [];
  const atoms: Record<string, unknown[]> = {};
  let at = 0;
  for (const p of pieces) {
    if (!p.text && !ATOM_KEYS.some(key => (p[key] as unknown[] | undefined)?.length)) continue;
    if (text.length) { text.push(' '); at++; }
    for (const m of p.marks ?? []) marks.push({ ...m, from: m.from + at, to: m.to + at });
    for (const key of ATOM_KEYS) {
      for (const x of (p[key] as Array<{ at: number }> | undefined) ?? []) (atoms[key] ??= []).push({ ...x, at: x.at + at });
    }
    text.push(p.text); at += p.text.length;
  }
  out.text = text.join('');
  if (marks.length) out.marks = marks;
  return Object.assign(out, atoms);
}

/**
 * Put pasted blocks into the document at `place`, inside the caller's commit.
 * Returns the caret: after the last pasted character.
 *
 * The first piece joins the text before the point and the last joins the text
 * after it; the pieces between become blocks. A picture or a table cell joins
 * nothing. `plain` pieces are lines of unformatted text: they take the kind
 * Enter would give a new block here, and `style`, the formatting typing here
 * would have.
 *
 * The block's id stays with its words: pasting paragraphs at the very start of
 * a block puts new blocks before it rather than renaming it.
 */
export function insertBlocks(d: TypeDoc, place: Place, pieces: readonly Fragment[],
                             o: { plain: boolean; style?: Mark[]; by: By }): { id: string; at: number } | null {
  if (!pieces.length) return null;
  const { k } = place;
  const src = d.body[k];
  const taken = new Set(d.body.map(b => b.id));
  // 64 random bits, checked against this document: thousands of blocks are
  // minted at once here, and one repeated id is a paragraph review cannot see
  const mint = (): string => {
    let id: string;
    do id = uid() + uid('').slice(1); while (taken.has(id));
    taken.add(id);
    return id;
  };
  const write = (from: number, removed: number, blocks: Block[]) => {
    // not splice(...blocks): a very large paste would overflow the argument list
    d.body = d.body.slice(0, from).concat(blocks, d.body.slice(from + removed));
  };
  const fresh = (f: Fragment): Block => {
    const b: Block = { ...f, id: mint(), text: spaced(f.text, undefined, undefined) };
    return TEXT_KINDS.has(b.kind) ? track({ ...b, text: '', marks: undefined }, b, o.by) : b;
  };
  const joins = (f: Fragment) => TEXT_KINDS.has(f.kind) && f.kind !== 'cell';
  const endOf = (b: Block) => ({ id: b.id, at: b.text.length });

  if (!src || !TEXT_KINDS.has(src.kind)) {
    // a picture, a formula, a contents list: nothing to join, so after it
    const blocks = pieces.map(fresh);
    write(src ? k + 1 : d.body.length, 0, blocks);
    return endOf(blocks[blocks.length - 1]);
  }
  const at = Math.min(place.at, src.text.length);
  const styled = (f: Fragment): Fragment => o.plain && o.style?.length ? { ...f, marks: covering(o.style, f.text.length) } : f;

  if (src.kind === 'cell' || (pieces.length === 1 && joins(pieces[0]))) {
    let piece = styled(src.kind === 'cell' ? flatten(pieces.filter(f => TEXT_KINDS.has(f.kind))) : pieces[0]);
    // inside a link, a formula or a tracked change, one line goes on being part of it
    const around = (src.marks ?? []).filter(m => m.from < at && m.to > at && (!o.plain || !FOLLOWS.has(m.t)));
    if (around.length) piece = { ...piece, marks: [...(piece.marks ?? []), ...covering(around, piece.text.length)] };
    const out = track(src, insertInline(src, at, piece, place.left), o.by);
    d.body[k] = out;
    commentsOnEdit(d, src.id, src.text, out.text);
    return { id: out.id, at: at + piece.text.length };
  }

  const bare = (b: Fragment | Block) => b.text === '' && !ATOM_KEYS.some(key => (b[key] as unknown[] | undefined)?.length);
  // Lines and paragraphs pasted into a list or a quote go on being one, as
  // after Enter; anything with structure of its own keeps it.
  const goesOn = src.kind === 'para' || src.kind === 'quote' || isList(src.kind);
  let list = pieces.map(styled);
  if (goesOn && list.every(f => f.kind === 'para')) {
    list = list.map(f => ({ ...f, kind: src.kind, ...(isList(src.kind) && src.level ? { level: src.level } : {}) }));
    // a blank line between two items is not an item
    if (isList(src.kind)) list = list.filter((f, i) => i === 0 || i === list.length - 1 || !bare(f));
  }
  const first = list[0], last = list[list.length - 1];

  if (at === 0 && !bare(src)) {
    const tail = joins(last);
    const before = (tail ? list.slice(0, -1) : list).map(fresh);
    if (tail) {
      const out = track(src, insertInline(src, 0, last), o.by);
      commentsOnEdit(d, src.id, src.text, out.text);
      write(k, 1, [...before, out]);
      return { id: out.id, at: last.text.length };
    }
    write(k, 0, before);
    return endOf(before[before.length - 1]);
  }

  // the block cut in two at the caret; atoms at the cut go where they are seen
  const left = place.left ?? {};
  const cut = (side: 'head' | 'tail'): Partial<Block> => Object.fromEntries(ATOM_KEYS.map(key => {
    const own = src[key] ?? [];
    let here = 0;
    const l = own.filter(x => (x.at < at || (x.at === at && here++ < (left[key] ?? 0))) === (side === 'head'))
      .map(x => side === 'head' ? x : { ...x, at: x.at - at });
    return [key, l.length ? l : undefined];
  }));
  const clean = (b: Block): Block => {
    for (const key of [...ATOM_KEYS, 'marks'] as const) if (b[key] === undefined || !(b[key] as unknown[]).length) delete b[key];
    return b;
  };
  const head = clean({ ...spliceKeep(src, 0, at), ...cut('head') });
  const tail = clean({ id: '', kind: goesOn ? src.kind : 'para', text: src.text.slice(at),
    ...(isList(src.kind) && src.level ? { level: src.level } : {}), ...shiftPast(src, at), ...cut('tail') } as Block);

  const out: Block[] = [];
  let caret: { id: string; at: number };
  if (joins(first)) {
    // an empty paragraph takes the pasted block's kind; words keep their own
    const base = !bare(head) || o.plain ? head : { ...head, kind: first.kind, ...(first.level ? { level: first.level as number } : {}) };
    if (!isList(base.kind)) delete base.level;
    out.push(track(base, insertInline(base, at, first, left), o.by));
  } else {
    if (!bare(head)) out.push(head);
    out.push(fresh(first));
  }
  for (const f of list.slice(1, -1)) out.push(fresh(f));
  if (bare(tail) || !joins(last)) {
    if (list.length > 1) out.push(fresh(last));
    caret = endOf(out[out.length - 1]);
    if (!bare(tail)) out.push({ ...tail, id: mint() });
  } else {
    const base = { ...tail, id: mint() };
    out.push(track(base, insertInline(base, 0, last), o.by));
    caret = { id: base.id, at: last.text.length };
  }
  const tailBlock = out[out.length - 1];
  if (!bare(tail)) commentsOnSplit(d, src.id, at, src.text.length, tailBlock.id);
  const kept = out.find(b => b.id === src.id);
  commentsOnEdit(d, src.id, head.text, kept?.text ?? '');
  if (!bare(tail)) commentsOnEdit(d, tailBlock.id, tail.text, tailBlock.text);
  write(k, 1, out);
  return caret;
}

/** The model between two places, as pasteable blocks; null when it holds table cells. */
export function sliceSpan(body: readonly Block[], a: { id: string; at: number }, b: { id: string; at: number }): Fragment[] | null {
  const i = body.findIndex(x => x.id === a.id), j = body.findIndex(x => x.id === b.id);
  if (i < 0 || j < i) return null;
  const run = body.slice(i, j + 1);
  if (run.some(x => x.kind === 'cell')) return null;
  return run.map((x, n) => {
    const { id: _id, ...f } = TEXT_KINDS.has(x.kind)
      ? spliceKeep(x, n === 0 ? a.at : 0, n === run.length - 1 ? b.at : x.text.length) : x;
    return f;
  });
}
