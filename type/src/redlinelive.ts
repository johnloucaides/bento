// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// DECIDING A REDLINE ON THE DOCUMENT AS IT IS NOW.
//
// redline.ts compares a snapshot (`base`) with the document at the moment
// "Review changes…" is pressed (`seen`). People go on writing while they work
// through the list, and others edit live, so by the time a change is decided
// the document is a third thing (`live`). Deciding used to rebuild the
// document from `base` and the list, which took back everything since.
//
// A decision now touches its own change and nothing else:
//   accept  leaves the document alone: the change is already in it;
//   reject  puts back what `base` had there, in `live`, once the place the
//           change was seen at has been found again.
// What a change is now is always READ from the document (`stateOf`), never
// remembered, so undo, redo and other people's edits need no bookkeeping:
//   open     still there as it was seen; it can be rejected
//   back     the document already says what `base` said
//   changed  neither: something in it was edited since. Rejecting it would lose
//            that edit, so it is refused and the document is left as it is.
//
// DOM-free; scripts/test-type-redline-live.ts drives it.

import type { Mark } from './inline.ts';
import type { Block, TypeDoc } from './model.ts';
import { uid } from './model.ts';
import { normalize } from './mark-ranges.ts';
import { ATOM_KEYS } from './blocksplice.ts';
import { commentsOnEdit } from './comments.ts';
import { diffTokens, redline, tokenize, type Change, type ChangeSet } from './redline.ts';
import { share } from './undosnap.ts';

export interface Session {
  docId: string;
  base: Block[];
  /** the body and the footnotes when the review started: a copy, so later edits do not reach it */
  seen: Block[];
  notes: Record<string, string>;
  set: ChangeSet;
  accepted: Set<string>;
  /** what each rejection left in its block, for `isDone` */
  rejected: Map<string, string | undefined>;
}

export type State = 'open' | 'back' | 'changed';
/** What a change is now and, when it is open, how to reject it in the document it was read from. */
interface Reading { state: State; reject?: (d: TypeDoc) => void }

const BACK: Reading = { state: 'back' };
const CHANGED: Reading = { state: 'changed' };

export function openSession(doc: TypeDoc, base: Block[], author: string): Session {
  const seen = share(doc.body), from = share(base);
  return { docId: doc.docId, base: from, seen, notes: { ...doc.footnotes },
           set: redline({ docId: doc.docId, body: from }, { docId: doc.docId, body: seen }, { author }),
           accepted: new Set(), rejected: new Map() };
}

export const stateOf = (s: Session, c: Change, doc: TypeDoc): State => read(s, c, doc).state;

/**
 * Has this change been decided? A rejection counts for as long as the document
 * agrees: undoing it opens the change again, and redoing it closes it.
 */
export function isDone(s: Session, c: Change, doc: TypeDoc): boolean {
  if (s.accepted.has(c.id)) return true;
  const now = stateOf(s, c, doc);
  if (now === 'back' || !s.rejected.has(c.id)) return now === 'back';
  return now === 'changed' || (c.kind === 'text' && s.rejected.get(c.id) === find(doc.body, c.blockId)?.text);
}

/**
 * Accept these: nothing in the document changes. Returns how many were not
 * accepted, because what the person read on the card is no longer what is there.
 */
export function accept(s: Session, changes: readonly Change[], doc: TypeDoc): number {
  let left = 0;
  for (const c of changes) if (stateOf(s, c, doc) === 'changed') left++; else s.accepted.add(c.id);
  return left;
}

/**
 * Reject each of these in `d`, inside the caller's commit. Those edited since
 * are left as they are; returns how many. The order (words, then blocks out,
 * then the order, then blocks back in) is what makes rejecting everything in a
 * document nobody has touched since give back the snapshot's text exactly.
 */
const ORDER: Record<Change['kind'], number> = { text: 0, format: 0, 'block-ins': 1, reorder: 2, 'block-del': 3 };
export function reject(s: Session, changes: readonly Change[], d: TypeDoc): number {
  let left = 0;
  for (const c of [...changes].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])) {
    const r = read(s, c, d);
    if (r.reject) { r.reject(d); s.rejected.set(c.id, c.kind === 'text' ? find(d.body, c.blockId)?.text : undefined); }
    else if (r.state === 'changed') left++;
  }
  // a document is never without a paragraph to type in
  if (!d.body.length) d.body.push({ id: uid(), kind: 'para', text: '' });
  return left;
}

const find = (body: readonly Block[], id: string): Block | undefined => body.find(b => b.id === id);

function read(s: Session, c: Change, doc: TypeDoc): Reading {
  if (c.kind === 'reorder') return readOrder(c, doc);
  const live = find(doc.body, c.blockId);
  if (c.kind === 'block-del') {
    return live ? BACK : { state: 'open', reject: d => putBack(s.base, c.block, d) };
  }
  if (c.kind === 'block-ins') {
    if (!live) return BACK;
    if (share(live, c.block) !== c.block || noteEdited(s, c.block.notes, doc)) return CHANGED;
    return { state: 'open', reject: d => {
      commentsOnEdit(d, live.id, live.text, '');         // a thread on it is detached, as for any deleted block
      d.body.splice(d.body.findIndex(b => b.id === live.id), 1);
    } };
  }
  const base = find(s.base, c.blockId), seen = find(s.seen, c.blockId);
  if (!live || !base || !seen) return CHANGED;
  return c.kind === 'text' ? readText(s, c, base, seen, live, doc) : readFormat(c, seen, live);
}

/** Has a footnote's own text been edited since? Taking its marker out would lose that. */
const noteEdited = (s: Session, notes: Block['notes'], doc: TypeDoc): boolean =>
  (notes ?? []).some(n => doc.footnotes[n.id] !== s.notes[n.id]);

const put = (d: TypeDoc, live: Block, next: Block) => {
  d.body[d.body.findIndex(b => b.id === live.id)] = next;
  commentsOnEdit(d, live.id, live.text, next.text);
};

// ───────────────────────────────────────────────────────── blocks

/** Put a deleted block back, after the nearest block before it in the snapshot that is still here. */
function putBack(base: Block[], block: Block, d: TypeDoc): void {
  const k = base.findIndex(b => b.id === block.id);
  const at = new Map(d.body.map((b, i) => [b.id, i]));
  let to = 0;
  for (let i = k - 1; i >= 0; i--) if (at.has(base[i].id)) { to = at.get(base[i].id)! + 1; break; }
  d.body.splice(to, 0, share(block));
}

function readOrder(c: Extract<Change, { kind: 'reorder' }>, doc: TypeDoc): Reading {
  const here = new Set(doc.body.map(b => b.id)), ours = new Set(c.to);
  const now = doc.body.filter(b => ours.has(b.id)).map(b => b.id).join();
  const from = c.from.filter(id => here.has(id)), to = c.to.filter(id => here.has(id));
  if (now === from.join()) return BACK;
  if (now !== to.join()) return CHANGED;                 // moved again since
  return { state: 'open', reject: d => {
    // a block that is not part of this stays behind the one it follows
    const head: Block[] = [], runs = new Map<string, Block[]>();
    let run = head;
    for (const b of d.body) {
      if (ours.has(b.id)) runs.set(b.id, run = [b]); else run.push(b);
    }
    d.body = [...head, ...from.flatMap(id => runs.get(id)!)];
  } };
}

// ───────────────────────────────────────────────────────── places in edited text

/** The stretches of `from` that are unchanged in `to`: [start, end, start in `to`]. */
function kept(from: string, to: string): Array<[number, number, number]> {
  if (from === to) return [[0, from.length, 0]];
  const out: Array<[number, number, number]> = [];
  let a = 0, b = 0;
  for (const { op, tokens } of diffTokens(tokenize(from), tokenize(to))) {
    const n = tokens.reduce((s, x) => s + x.length, 0);
    if (op === 'eq') out.push([a, a + n, b]);
    if (op !== 'ins') a += n;
    if (op !== 'del') b += n;
  }
  return out;
}
type Kept = ReturnType<typeof kept>;

/**
 * Where `words`, which were at `from`, are now, if they are still in one piece.
 * Found by the words and not the spaces at the ends: one space is like
 * another, and the comparison may have paired up a different one.
 */
const whereIs = (k: Kept, from: number, words: string, to: string): [number, number] | null => {
  const lead = words.trim() ? words.length - words.trimStart().length : 0;
  const a = from + lead, e = a + (words.trim() || words).length;
  const run = k.find(([x, y]) => x <= a && e <= y);
  if (!run) return null;
  const at = run[2] + a - run[0] - lead;
  return to.startsWith(words, at) ? [at, at + words.length] : null;
};
/** Where the place `at` is now: after the word that was before it, else before the word that was after it. */
const pointAt = (k: Kept, at: number): number | null => {
  const run = k.find(([a, e]) => a < at && at <= e) ?? k.find(([a]) => a === at);
  return run ? run[2] + at - run[0] : null;
};

// ───────────────────────────────────────────────────────── text

type Atom = { at: number };
const atoms = (b: Block, key: typeof ATOM_KEYS[number]): Atom[] => (b[key] ?? []) as Atom[];
const atomKey = (x: Atom): string => JSON.stringify({ ...x, at: 0 });
const count = (b: Block, key: typeof ATOM_KEYS[number], x: Atom): number => {
  const k = atomKey(x);
  return atoms(b, key).filter(y => atomKey(y) === k).length;
};
/** A marker belongs to the word it follows, so one at the start of a stretch is not in it and one at the end is. */
const within = (x: Atom, from: number, to: number): boolean => x.at > from && x.at <= to;

const markKey = (m: Mark): string => JSON.stringify([m.t, m.href, m.by, m.at, m.family, m.size]);
/** Everything on [from, to) besides its characters. */
function dress(b: Block, from: number, to: number): string {
  const marks = normalize((b.marks ?? []).map(m => ({ ...m, from: Math.max(m.from, from) - from, to: Math.min(m.to, to) - from })), to - from);
  return JSON.stringify([marks, ATOM_KEYS.map(key => atoms(b, key).filter(x => within(x, from, to)).map(x => ({ ...x, at: x.at - from })))]);
}

function readText(s: Session, c: Extract<Change, { kind: 'text' }>, base: Block, seen: Block, live: Block, doc: TypeDoc): Reading {
  // where the change was seen: the changes before it in the block have moved it
  let at = c.at;
  for (const o of s.set.changes) if (o.kind === 'text' && o.blockId === c.blockId && o.at < c.at) at += o.added.length - o.removed.length;
  const end = at + c.added.length, baseEnd = c.at + c.removed.length;

  const inSeen = kept(seen.text, live.text);
  let now = c.added ? whereIs(inSeen, at, c.added, live.text) : null;
  const was = c.removed ? whereIs(kept(base.text, live.text), c.at, c.removed, live.text) : null;
  // Words that were deleted are back if they are where they were taken from: the
  // same word may stand beside the place. Words that were replaced and their
  // replacement can both be found when one holds the other; the longer is there.
  if (was && (c.added ? !now || (was[0] <= now[0] && now[1] <= was[1]) : refilled(inSeen, at, c.removed, was, seen.text, live.text))) return BACK;
  if (!c.added) {
    const p = pointAt(inSeen, at) ?? (seen.text ? null : 0);
    if (p !== null) now = [p, p];
  } else if (!now && !c.removed && meet(kept(base.text, live.text), c.at, base.text, live.text)) {
    return BACK;                                         // an insertion, taken out again
  }
  if (!now) return CHANGED;
  const [from, to] = now;
  if (c.added && dress(seen, at, end) !== dress(live, from, to)) return CHANGED;
  const taken = atoms(live, 'notes').filter(x => within(x, from, to) && count(seen, 'notes', x) > count(base, 'notes', x));
  if (noteEdited(s, taken as Block['notes'], doc)) return CHANGED;

  return { state: 'open', reject: d => put(d, live, restore(base, c.at, baseEnd, seen, live, from, to, d)) };
}

/** Are these deleted words, found at `was`, in the gap that has opened at the place `at`, or more often beside it than they were? */
function refilled(k: Kept, at: number, words: string, was: [number, number], seen: string, live: string): boolean {
  const l = k.filter(([a]) => a < at).at(-1), r = k.find(([, e]) => e > at);
  const from = l ? l[2] + Math.min(l[1], at) - l[0] : 0, to = r ? r[2] + Math.max(r[0], at) - r[0] : live.length;
  const core = words.trim() || words, a = was[0] + words.indexOf(core), p = pointAt(k, at);
  return (from <= a && a + core.length <= to) || (p !== null && !!words.trim() && repeats(live, p, core) > repeats(seen, at, core));
}
/** How many times in a row `words` stand on either side of the place `at`. */
function repeats(text: string, at: number, words: string): number {
  const w = tokenize(words).join(''), n = tokenize(words).length + 1;
  let count = 0;
  for (let t = tokenize(text.slice(at).trimStart()); t.slice(0, n - 1).join('') === w; t = t.slice(n)) count++;
  for (let t = tokenize(text.slice(0, at).trimEnd()); t.slice(1 - n).join('') === w; t = t.slice(0, -n)) count++;
  return count;
}

/** Are the words on each side of the place `at` still side by side? */
const meet = (k: Kept, at: number, from: string, to: string): boolean =>
  k.some(([a, e, b]) => (a < at || (at === 0 && b === 0)) && (at < e || (at === from.length && b + e - a === to.length)));

/** `live` with [from, to) replaced by what `base` had at [bFrom, bTo): the words, their formatting and their markers. */
function restore(base: Block, bFrom: number, bTo: number, seen: Block, live: Block, from: number, to: number, d: TypeDoc): Block {
  const n = bTo - bFrom, delta = n - (to - from);
  const out: Block = { ...live, text: live.text.slice(0, from) + base.text.slice(bFrom, bTo) + live.text.slice(to) };

  const marks: Mark[] = [];
  /** the fragments that end or start where a mark was cut, for a formula to be put together again */
  const lefts = new Map<string, Mark>(), rights = new Map<string, Mark>();
  for (const m of live.marks ?? []) {
    if (m.to <= from) { marks.push({ ...m }); continue; }
    if (m.from >= to) { marks.push({ ...m, from: m.from + delta, to: m.to + delta }); continue; }
    const left = m.from < from ? { ...m, to: from } : null, right = m.to > to ? { ...m, from: from + n, to: m.to + delta } : null;
    if (left && right && !n) { marks.push({ ...m, to: m.to + delta }); continue; }
    if (left) { marks.push(left); lefts.set(markKey(m), left); }
    if (right) { marks.push(right); rights.set(markKey(m), right); }
  }
  for (const m of base.marks ?? []) {
    if (m.to <= bFrom || m.from >= bTo) continue;
    const piece = { ...m, from: from + Math.max(m.from, bFrom) - bFrom, to: from + Math.min(m.to, bTo) - bFrom };
    // part of a mark that goes on outside: one formula again, not two or three
    const left = m.from < bFrom ? lefts.get(markKey(m)) : undefined, right = m.to > bTo ? rights.get(markKey(m)) : undefined;
    if (left) { piece.from = left.from; marks.splice(marks.indexOf(left), 1); }
    if (right) { piece.to = right.to; marks.splice(marks.indexOf(right), 1); }
    marks.push(piece);
  }
  const norm = normalize(marks, out.text.length);
  if (norm.length) out.marks = norm; else delete out.marks;

  for (const key of ATOM_KEYS) {
    const was = atoms(base, key), list: Atom[] = [];
    for (const x of atoms(live, key)) {
      if (x.at <= from) { list.push(x); continue; }
      if (x.at > to) { list.push({ ...x, at: x.at + delta }); continue; }
      if (count(seen, key, x) > count(base, key, x)) continue;            // it came with the words that go
      const y = was.find(b => atomKey(b) === atomKey(x));
      list.push({ ...x, at: from + Math.max(0, Math.min(n, (y?.at ?? bTo) - bFrom)) });
    }
    for (const x of was) {
      if (!within(x, bFrom, bTo) || count(seen, key, x) >= count(base, key, x)) continue;
      if (key === 'notes' && d.footnotes[(x as unknown as { id: string }).id] === undefined) continue;
      list.push({ ...x, at: from + x.at - bFrom });
    }
    list.sort((a, b) => a.at - b.at);
    if (list.length) (out as Record<string, unknown>)[key] = list; else delete out[key];
  }
  return out;
}

// ───────────────────────────────────────────────────────── formatting

/** [from, to) less the ranges in `cuts`. */
function less(from: number, to: number, cuts: readonly Mark[]): Array<[number, number]> {
  let out: Array<[number, number]> = [[from, to]];
  for (const c of cuts) out = out.flatMap(([a, e]): Array<[number, number]> =>
    c.to <= a || c.from >= e ? [[a, e]] : [[a, Math.max(a, c.from)], [Math.min(e, c.to), e]]).filter(([a, e]) => e > a);
  return out;
}

/** What a formatting change did, range by range, looked up in the block as it is now. */
function readFormat(c: Extract<Change, { kind: 'format' }>, seen: Block, live: Block): Reading {
  const was = JSON.stringify(c.before), now = JSON.stringify(live.marks ?? []);
  if (live.text === seen.text) {
    if (now === was) return BACK;
    if (now === JSON.stringify(c.after)) return { state: 'open', reject: d => {
      const next = { ...live };
      if (c.before.length) next.marks = share(c.before); else delete next.marks;
      put(d, live, next);
    } };
  }
  const k = kept(seen.text, live.text);
  const ranges: Array<{ m: Mark; on: boolean; from: number; to: number }> = [];
  const states = new Set<State>();
  const look = (list: readonly Mark[], other: readonly Mark[], on: boolean) => {
    for (const m of list) {
      const key = markKey(m);
      for (const [a, e] of less(m.from, m.to, other.filter(o => markKey(o) === key))) {
        const at = k.map(([ka, ke, kb]): [number, number] => [kb + Math.max(a, ka) - ka, kb + Math.min(e, ke) - ka]).filter(([x, y]) => y > x);
        if (!at.length) continue;                        // its words are gone, and the formatting with them
        const mine = (live.marks ?? []).filter(o => markKey(o) === key);
        const bare = at.reduce((s, [x, y]) => s + less(x, y, mine).reduce((t, r) => t + r[1] - r[0], 0), 0);
        const len = at.reduce((s, [x, y]) => s + y - x, 0);
        states.add(bare === (on ? 0 : len) ? 'open' : bare === (on ? len : 0) ? 'back' : 'changed');
        ranges.push({ m, on, from: at[0][0], to: at.at(-1)![1] });
      }
    }
  };
  look(c.after, c.before, true);
  look(c.before, c.after, false);
  if (states.size !== 1) return CHANGED;
  const [state] = states;
  if (state !== 'open') return { state };
  return { state, reject: d => {
    let marks = live.marks ?? [];
    for (const { m, on, from, to } of ranges) {
      const key = markKey(m);
      marks = on ? marks.flatMap(o => markKey(o) === key ? less(o.from, o.to, [{ ...m, from, to }]).map(([a, e]) => ({ ...o, from: a, to: e })) : [o])
                 : [...marks, { ...m, from, to }];
    }
    const next = { ...live }, norm = normalize(marks, live.text.length);
    if (norm.length) next.marks = norm; else delete next.marks;
    put(d, live, next);
  } };
}
