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
 * the new tail block's id. Of the atoms exactly at the split, the first `left`
 * stay with the head; all of them when the side is not known.
 */
export function splitIn(d: TypeDoc, i: number, at: number, left?: AtomCounts): string | null {
  const src = d.body[i];
  if (!src) return null;
  if (!TEXT_KINDS.has(src.kind)) at = src.text.length;      // an equation is not cut in two: Enter goes on after it
  const side = left ?? atomsAt(src, at);
  const head = spliceKeep(src, 0, at, undefined, side);
  const tail: Block = {
    id: uid(),
    // a heading's continuation is a paragraph — nobody wants two headings;
    // a list item's continuation is another item at the same level, which is
    // what makes a list feel like a list rather than a kind you re-pick
    kind: src.kind === 'para' || src.kind === 'quote' || isList(src.kind) ? src.kind : 'para',
    text: src.text.slice(at),
  };
  if (isList(src.kind) && src.level) tail.level = src.level;
  const rest = spliceKeep(src, at, src.text.length, side);
  for (const key of ['marks', ...ATOM_KEYS] as const) if (rest[key]) (tail as unknown as Record<string, unknown>)[key] = rest[key];
  d.body.splice(i, 1, head, tail);
  commentsOnSplit(d, src.id, at, src.text.length, tail.id);
  return tail.id;
}

/** Offset-anchored atoms on a block: each entry has an `at` into `text`. */
export const ATOM_KEYS = ['notes', 'refs', 'cites', 'fields'] as const;

/**
 * A place in the text. Atoms take up no characters, so an offset beside one
 * does not say which side of it is meant: `left` is how many of the atoms AT
 * the offset are before the place. Without it, that is not known.
 */
export interface Spot { id: string; at: number; left?: AtomCounts }

/** Which atoms of `b` lie from one place to another. Where a side is not known, the atom counts as between them. */
function between(b: Block, key: typeof ATOM_KEYS[number], from: number, to: number, fl?: AtomCounts, tl?: AtomCounts): Array<{ at: number }> {
  let atFrom = 0, atTo = 0;
  return ((b[key] ?? []) as Array<{ at: number }>).filter(x => {
    const past = x.at > from || (x.at === from && (atFrom++ >= (fl ? fl[key] ?? 0 : 0)));
    const short = x.at < to || (x.at === to && (!tl || atTo++ < (tl[key] ?? 0)));
    return past && short;
  });
}

/**
 * The text from `from` to `to`, rebased to 0, with marks clipped to it and
 * the atoms between them. One exactly at an edge is kept unless `fl` or `tl`
 * (a Spot's `left` there) says it is on the other side.
 */
export function spliceKeep(b: Block, from: number, to: number, fl?: AtomCounts, tl?: AtomCounts): Block {
  const text = b.text.slice(from, to);
  const out: Block = { ...b, text };
  const marks = (b.marks ?? [])
    .map(m => ({ ...m, from: Math.max(0, m.from - from), to: Math.min(to - from, m.to - from) }))
    .filter(m => m.to > m.from);
  if (marks.length) out.marks = marks; else delete out.marks;
  for (const key of ATOM_KEYS) {
    const list = between(b, key, from, to, fl, tl).map(n => ({ ...n, at: n.at - from }));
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
/** `end`: where the edit ends in `next`. */
const track = (prev: Block, next: Block, by: By, end?: number): Block => by ? trackEdit(prev, next, by.by, by.at, end) : next;

/**
 * Where an insertion goes: block index, offset, and how many of the atoms AT
 * that offset stay in front of it. `was` is the text comments are still
 * anchored in, when a selection was taken out here and they have not been told.
 */
export interface Place { k: number; at: number; left?: AtomCounts; was?: string }
export type AtomCounts = Partial<Record<typeof ATOM_KEYS[number], number>>;
/** How many of each kind sit exactly at `at`. */
export const atomsAt = (b: Block, at: number): AtomCounts =>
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
 *
 * `replacing`: something else goes in here next, so where it can, this leaves
 * comments to `insertBlocks`. Told of a deletion and then of an insertion, a
 * comment on exactly the replaced words would be detached by the first; told of
 * one edit it stays, as it does when the words are typed over.
 */
export function deleteSpan(d: TypeDoc, a: Spot, b: Spot, line: string, by: By, replacing = false): Place | null {
  const i = d.body.findIndex(x => x.id === a.id), j = d.body.findIndex(x => x.id === b.id);
  if (i < 0 || j < 0 || j < i) return null;
  const keep = !!by || d.body.slice(i, j + 1).some(x => x.kind === 'cell');
  const left = TEXT_KINDS.has(d.body[i].kind) ? a.left ?? atomsAt(d.body[i], a.at) : undefined;
  const text = (n: number) => TEXT_KINDS.has(d.body[n].kind);
  let was: string | undefined;
  if (replacing && text(i) && text(j) && (i === j || !keep)) {
    was = d.body[i].text + (i === j ? '' : d.body[j].text);
    if (i !== j) commentsOnMerge(d, a.id, b.id, d.body[i].text.length);
  }
  const put = (n: number, next: Block, end: number) => {
    const prev = d.body[n], out = track(prev, next, by, end);
    d.body[n] = out;
    if (was === undefined) commentsOnEdit(d, prev.id, prev.text, out.text);
  };
  let at: number, k: number;
  if (keep) {
    k = -1; at = 0;
    for (let n = i; n <= j; n++) {
      const blk = d.body[n];
      if (!TEXT_KINDS.has(blk.kind)) continue;
      const from = n === i ? Math.min(a.at, blk.text.length) : 0;
      const to = n === j ? Math.min(b.at, blk.text.length) : blk.text.length;
      let stay: Partial<Block> | null = null;
      let next = to > from ? spliceText(blk, from, to - from, '') : blk;
      if (a.left && b.left) {
        // the sides are known: exactly the atoms selected go; but words struck
        // out can be asked for again, so what is among them stays with them
        next = { ...next };
        stay = {};
        const tl = n === j ? b.left : undefined;
        for (const key of ATOM_KEYS) {
          const gone = new Set(by && to > from ? [] : between(blk, key, from, to, n === i ? a.left : undefined, tl));
          const held = ((blk[key] ?? []) as Array<{ at: number }>).filter(x => !gone.has(x));
          const list = held.map(x => x.at > from ? { ...x, at: Math.max(from, x.at - to + from) } : x);
          (stay as Record<string, unknown>)[key] = held;
          (next as Record<string, unknown>)[key] = list.length ? list : undefined;
          if (!next[key]) delete next[key];
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(blk)) put(n, next, from);
      // a tracked deletion leaves the words where they are, so what is beside them stays too
      if (stay && by && d.body[n].text === blk.text) {
        const out = { ...d.body[n], ...stay };
        for (const key of ATOM_KEYS) if (!out[key]?.length) delete out[key];
        d.body[n] = out;
      }
      if (k < 0) { k = n; at = from; }
    }
    if (k < 0) return null;                     // nothing editable in range
  } else {
    // A footnote, citation or field inside the selection goes with it; one
    // exactly at an end stays, unless `left` says it was selected too.
    // The typed text is appended to the head BEFORE the join, so it lands
    // after a marker that sat just before the selection and before one
    // that sat just after it, the way it reads on screen.
    const A = d.body[i], B = d.body[j];
    let head = TEXT_KINDS.has(A.kind) ? spliceKeep(A, 0, Math.min(a.at, A.text.length), undefined, a.left) : null;
    if (line) head = { ...(head ?? { id: uid(), kind: 'para', text: '' }), text: (head?.text ?? '') + line };
    const tail = TEXT_KINDS.has(B.kind) ? spliceKeep(B, Math.min(b.at, B.text.length), B.text.length, b.left) : null;
    // nothing but an atom selected: it is at both edges, and stays with the head
    if (tail && !b.left && i === j && a.at === b.at) for (const key of ATOM_KEYS) if (tail[key]) (tail as Record<string, unknown>)[key] = tail[key]!.filter(x => x.at > 0);
    let merged: Block;
    if (i === j && head && tail) {
      // one block (Select All in a one-paragraph document): an edit, not a merge
      merged = joinBlocks(head, tail);
      if (merged.marks) merged.marks = normalize(merged.marks, merged.text.length);   // one cut in two is one again
      if (was === undefined) commentsOnEdit(d, A.id, A.text, merged.text);
    } else if (head && tail && was !== undefined) {
      merged = joinBlocks(head, tail);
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
    // part of a link it is inside, but not of a deletion, and on the caret's side of a marker
    const b = d.body[k], marks = covering((b.marks ?? []).filter(m => m.t !== 'del' && m.from < at && m.to > at), line.length);
    put(k, insertInline(b, at, { kind: 'para', text: line, marks }, left), at + line.length);
    at += line.length;
  }
  return { k, at, left: d.body[k].id === a.id ? left : undefined, was };
}

/**
 * Remove what is being moved elsewhere in the document. Pictures and formulas
 * of their own leave nothing behind: no words were around them to keep, and
 * `deleteSpan` would put an empty paragraph there to type in.
 */
export function takeOut(d: TypeDoc, a: Spot, b: Spot, by: By): Place | null {
  const i = d.body.findIndex(x => x.id === a.id), j = d.body.findIndex(x => x.id === b.id);
  const run = i < 0 || j < i ? [] : d.body.slice(i, j + 1);
  if (!run.length || run.length === d.body.length || run.some(x => TEXT_KINDS.has(x.kind))) return deleteSpan(d, a, b, '', by);
  for (const x of run) commentsOnEdit(d, x.id, x.text, '');
  d.body.splice(i, run.length);
  return null;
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
  const out: Block = { ...b, text: b.text.slice(0, at) + spaceIn(piece, s => spaced(s, words(b)[at - 1], words(b)[at])) + b.text.slice(at) };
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

/** The text with each formula's source blotted out: spaces in it are never on the page. */
const words = (b: Pick<Block, 'text' | 'marks'>): string => (b.marks ?? []).filter(m => m.t === 'math')
  .reduce((s, m) => s.slice(0, m.from) + 'x'.repeat(Math.max(0, m.to - m.from)) + s.slice(m.to), b.text);
/** `fn`, one character for one, on the text outside formulas. */
function spaceIn(b: Pick<Block, 'text' | 'marks'>, fn: (s: string) => string): string {
  const s = fn(words(b));
  return (b.marks ?? []).filter(m => m.t === 'math').reduce((o, m) => o.slice(0, m.from) + b.text.slice(m.from, m.to) + o.slice(m.to), s);
}

/** The same for the two characters that met at `at` when what was between them went. */
export function spacedAt(b: Block, at: number): string {
  return spaceIn(b, text => spacedPair(text, at));
}
function spacedPair(text: string, at: number): string {
  const from = Math.max(0, at - 1);
  return text.slice(0, from) + spaced(text.slice(from, at + 1), text[from - 1], text[at + 1]) + text.slice(at + 1);
}

/** Several pieces as one, a space between them: where only one block is allowed. */
function flatten(pieces: readonly Fragment[]): Fragment {
  const out: Fragment = { kind: 'para', text: '' };
  const text: string[] = [], marks: Mark[] = [];
  const atoms: Record<string, unknown[]> = {};
  let at = 0;
  for (let p of pieces) {
    // a formula of its own goes on as one within the line; a picture cannot
    if (p.kind === 'math') p = { kind: 'para', text: p.text, marks: covering([{ t: 'math', from: 0, to: 0 }], p.text.length) };
    else if (!TEXT_KINDS.has(p.kind)) continue;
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

const joins = (f: Fragment) => TEXT_KINDS.has(f.kind) && f.kind !== 'cell';
const bare = (b: Fragment | Block) => b.text === '' && !ATOM_KEYS.some(key => (b[key] as unknown[] | undefined)?.length);
/** Whether `insertBlocks` would change `src` and no other block. */
export const staysInside = (src: Block | undefined, pieces: readonly Fragment[]): boolean =>
  !!src && (src.kind === 'cell' || (TEXT_KINDS.has(src.kind) && pieces.length === 1 && joins(pieces[0])));

/** An empty block takes a pasted block's kind, and what belongs to that kind. */
const kindOf = (b: Block, f: Fragment): Block => {
  const out: Block = { ...b, kind: f.kind };
  delete out.level; delete out.caption;
  if (f.level) out.level = f.level;
  if (f.caption) out.caption = f.caption;
  return out;
};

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
                             o: { plain: boolean; style?: Mark[]; by: By }): Spot | null {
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
    const b: Block = { ...f, id: mint(), text: spaceIn(f, s => spaced(s, undefined, undefined)) };
    return TEXT_KINDS.has(b.kind) ? track({ ...b, text: '', marks: undefined }, b, o.by, b.text.length) : b;
  };
  // The caret goes behind what came in, and behind the markers it ends with.
  const behind = (id: string, at: number, f: Fragment, left: AtomCounts = {}): Spot => ({ id, at: at + f.text.length,
    left: Object.fromEntries(ATOM_KEYS.map(key => [key, ((f[key] ?? []) as Array<{ at: number }>).filter(x => x.at === f.text.length).length + (f.text ? 0 : left[key] ?? 0)])) });
  const endOf = (b: Block) => behind(b.id, 0, b);

  if (!src || !TEXT_KINDS.has(src.kind)) {
    // a picture, a formula, a contents list: nothing to join, so after it
    const blocks = pieces.map(fresh);
    write(src ? k + 1 : d.body.length, 0, blocks);
    return endOf(blocks[blocks.length - 1]);
  }
  const at = Math.min(place.at, src.text.length);
  const styled = (f: Fragment): Fragment => o.plain && o.style?.length ? { ...f, marks: covering(o.style, f.text.length) } : f;

  if (staysInside(src, pieces)) {
    let piece = styled(src.kind === 'cell' ? flatten(pieces) : pieces[0]);
    // one heading, list item or quote in an empty paragraph is still one
    const base = src.kind === 'para' && !o.plain && bare(src) && piece.kind !== 'para' ? kindOf(src, piece) : src;
    // inside a link, a formula or a tracked change, one line goes on being part of it
    const around = (src.marks ?? []).filter(m => m.from < at && m.to > at && (!o.plain || !FOLLOWS.has(m.t)));
    if (around.length) piece = { ...piece, marks: [...(piece.marks ?? []), ...covering(around, piece.text.length)] };
    const out = track(base, insertInline(base, at, piece, place.left), o.by, at + piece.text.length);
    d.body[k] = out;
    commentsOnEdit(d, src.id, place.was ?? src.text, out.text);
    return behind(out.id, at, piece, place.left);
  }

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

  if (at === 0 && !bare(src) && !ATOM_KEYS.some(key => place.left?.[key])) {
    const tail = joins(last);
    const before = (tail ? list.slice(0, -1) : list).map(fresh);
    if (tail) {
      const out = track(src, insertInline(src, 0, last), o.by, last.text.length);
      commentsOnEdit(d, src.id, place.was ?? src.text, out.text);
      write(k, 1, [...before, out]);
      return behind(out.id, 0, last);
    }
    if (place.was !== undefined) commentsOnEdit(d, src.id, place.was, src.text);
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
  let caret: Spot;
  if (joins(first)) {
    // an empty paragraph takes the pasted block's kind; words keep their own
    const base = !bare(head) || o.plain ? head : kindOf(head, first);
    out.push(track(base, insertInline(base, at, first, left), o.by, at + first.text.length));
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
    out.push(track(base, insertInline(base, 0, last), o.by, last.text.length));
    caret = behind(base.id, 0, last);
  }
  const tailBlock = out[out.length - 1];
  const kept = out.find(b => b.id === src.id)?.text ?? '';
  if (place.was !== undefined) {
    // words replaced: one edit, then the cut
    const all = kept + (bare(tail) ? '' : tailBlock.text);
    commentsOnEdit(d, src.id, place.was, all);
    if (!bare(tail)) commentsOnSplit(d, src.id, kept.length, all.length, tailBlock.id);
  } else {
    if (!bare(tail)) commentsOnSplit(d, src.id, at, src.text.length, tailBlock.id);
    commentsOnEdit(d, src.id, head.text, kept);
    if (!bare(tail)) commentsOnEdit(d, tailBlock.id, tail.text, tailBlock.text);
  }
  write(k, 1, out);
  return caret;
}

/** The model between two places, as pasteable blocks; null when it holds table cells. */
export function sliceSpan(body: readonly Block[], a: Spot, b: Spot): Fragment[] | null {
  const i = body.findIndex(x => x.id === a.id), j = body.findIndex(x => x.id === b.id);
  if (i < 0 || j < i) return null;
  const run = body.slice(i, j + 1);
  if (run.some(x => x.kind === 'cell')) return null;
  return run.map((x, n) => {
    const { id: _id, ...f } = TEXT_KINDS.has(x.kind)
      ? spliceKeep(x, n === 0 ? a.at : 0, n === run.length - 1 ? b.at : x.text.length,
        n === 0 ? a.left : undefined, n === run.length - 1 ? b.left : undefined) : x;
    return f;
  });
}
