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
// What a change is now is READ from the document (`stateOf`), so undo, redo and
// other people's edits need no bookkeeping:
//   open     still there as it was seen; it can be rejected
//   back     the document already says what `base` said
//   changed  neither: something in it was edited since. Rejecting it would lose
//            that edit, so it is refused and the document is left as it is.
// The rule for the panel: a change that nobody decided is shown as decided only
// when the document really says there what `base` said.
//
// A cell of a table goes with its row or its column (redlinetable.ts), unless
// another cell there was accepted: no decision reverses another.
//
// DOM-free; scripts/test-type-redline-live.ts drives it.

import type { Mark } from './inline.ts';
import { isList, uid, type Block, type TypeDoc } from './model.ts';
import { normalize } from './mark-ranges.ts';
import { ATOM_KEYS } from './blocksplice.ts';
import { commentsOnEdit } from './comments.ts';
import { redline, tokenize, type Change, type ChangeSet } from './redline.ts';
import { NOTHING, Tables, contents, gridOf, setHead, tableOf, tablesHold } from './redlinetable.ts';
import { share } from './undosnap.ts';

export interface Session {
  docId: string;
  base: Block[];
  /** the body and the footnotes when the review started: a copy, so later edits do not reach it */
  seen: Block[];
  notes: Record<string, string>;
  set: ChangeSet;
  accepted: Set<string>;
  /** the blocks whose coming or going was accepted */
  settled: Set<string>;
  /** for `isDone`: what each rejection left in its block, and whether it was undone */
  rejected: Map<string, { left?: string; undone: boolean }>;
  /**
   * Tables whose header row was turned on or off: what it was in the snapshot,
   * and when the review started. The review does not list that, so it goes back
   * when the changes in `by` have all been rejected: those in the table or, if
   * it has none, all there are.
   */
  heads: Array<{ table: string; was: boolean; seen: boolean; by: Change[] }>;
  cells?: Map<string, Block>;
  order?: Map<string, number>;
  /** cells that rejecting emptied, because their row or column stays: what is in them */
  emptied: Map<string, string>;
  /** the empty cells that rejecting put in a table */
  made: Set<string>;
  /** for each paragraph, how its words now line up with those seen and with the snapshot's */
  lined: Map<string, { text: string; seen?: Kept; base?: Kept }>;
}

export type State = 'open' | 'back' | 'changed';
/** What a change is now and, when it is open, how to reject it in the document it was read from. */
interface Reading { state: State; reject?: (d: TypeDoc) => void }

const BACK: Reading = { state: 'back' };
const CHANGED: Reading = { state: 'changed' };

export function openSession(doc: TypeDoc, base: Block[], author: string): Session {
  const seen = share(doc.body), from = share(base);
  const set = redline({ docId: doc.docId, body: from }, { docId: doc.docId, body: seen }, { author });
  const heads: Session['heads'] = [];
  for (const table of new Set(seen.map(tableOf))) {
    const a = table && gridOf(from, table), b = table && gridOf(seen, table);
    if (!a || !b || a.head === b.head) continue;
    const ids = new Set([...from, ...seen].filter(x => tableOf(x) === table).map(x => x.id)), mine = (l: string[]) => l.filter(id => ids.has(id)).join();
    const by = set.changes.filter(c => (c.kind === 'reorder' ? mine(c.from) !== mine(c.to) : ids.has(c.blockId)));
    heads.push({ table, was: a.head, seen: b.head, by: by.length ? by : set.changes });
  }
  return { docId: doc.docId, base: from, seen, notes: { ...doc.footnotes },
           set, accepted: new Set(), settled: new Set(), rejected: new Map(), heads, emptied: new Map(), made: new Set(), lined: new Map() };
}

/** The document as it is at one moment, looked up once for all the changes. */
export interface Now { doc: TypeDoc; byId: Map<string, Block>; tables: Tables }
export const now = (s: Session, doc: TypeDoc): Now => ({ doc, byId: new Map(doc.body.map(b => [b.id, b])), tables: new Tables(s.base, doc.body, s.made, s.settled) });

export const stateOf = (s: Session, c: Change, doc: TypeDoc, at = now(s, doc)): State => read(s, c, at).state;

/**
 * Has this change been decided? A rejection counts until it is undone: that
 * opens the change again, and redoing it closes it. The panel asks after every
 * change to the document, so an undo is seen before anything is typed after it.
 */
export function isDone(s: Session, c: Change, doc: TypeDoc, at = now(s, doc)): boolean {
  if (s.accepted.has(c.id)) return true;
  const state = stateOf(s, c, doc, at), r = s.rejected.get(c.id);
  if (!r) return state === 'back';
  const left = state === 'back' || (r.left !== undefined && r.left === leftBy(c, at));
  if (left || state === 'open') r.undone = !left;
  return !r.undone;
}

/** What there is now where a rejection does not take the block away. */
function leftBy(c: Change, at: Now): string | undefined {
  const live = c.kind === 'text' || c.kind === 'block-ins' ? at.byId.get(c.blockId) : undefined;
  return live && (c.kind === 'text' ? live.text : contents(live));
}

/** The one paragraph that rejecting these changes stays inside; null when it reaches further. */
export function oneBlock(s: Session, changes: readonly Change[], doc: TypeDoc, at = now(s, doc)): string | null {
  const ids = new Set(changes.map(c => (c.kind === 'text' || c.kind === 'format' ? c.blockId : null)));
  return ids.size === 1 && !headsBack(s, changes, at, true).length ? [...ids][0] : null;
}

/** Would rejecting these change the document? Not when a cell that is to be emptied is empty. */
export const edits = (s: Session, changes: readonly Change[], doc: TypeDoc, at = now(s, doc)): boolean =>
  changes.some(c => read(s, c, at).reject) || headsBack(s, changes, at, true).length > 0;

/** The tables whose header row goes back with these changes: when they have been rejected, or (`ahead`) when they will be. */
function headsBack(s: Session, changes: readonly Change[], at: Now, ahead = false): Session['heads'] {
  if (!s.heads.length) return [];
  const these = new Set(changes.map(c => c.id));
  return s.heads.filter(({ table, seen, by }) => by.some(c => these.has(c.id)) && gridOf(at.doc.body, table)?.head === seen
    && by.every(c => !s.accepted.has(c.id) && (ahead && these.has(c.id) ? stateOf(s, c, at.doc, at) !== 'changed' : isDone(s, c, at.doc, at))));
}

/**
 * Accept these: nothing in the document changes. Returns how many were not
 * accepted, because what the person read on the card is no longer what is there.
 */
export function accept(s: Session, changes: readonly Change[], doc: TypeDoc): number {
  const at = now(s, doc);
  let left = 0;
  for (const c of changes) {
    const state = stateOf(s, c, doc, at);
    if (state === 'changed') left++;
    if (state !== 'open') continue;                      // `back`: there is nothing left to accept
    s.accepted.add(c.id);
    if (c.kind === 'block-ins' || c.kind === 'block-del') s.settled.add(c.blockId);
  }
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
  let left = 0, at = now(s, d);
  const inside = oneBlock(s, changes, d, at) !== null;   // the caller's undo step may be that block alone
  for (const c of [...changes].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])) {
    const r = read(s, c, at);
    if (r.state === 'changed') { left++; continue; }
    if (r.reject) {
      r.reject(d);
      if (c.kind === 'reorder' || (c.kind !== 'text' && c.kind !== 'format' && tableOf(c.block))) at = now(s, d);
      else {                                             // one block: no need to look everything up again
        const b = find(d.body, c.blockId);
        if (b) at.byId.set(b.id, b); else at.byId.delete(c.blockId);
        at.tables = new Tables(s.base, d.body, s.made, s.settled);
      }
    }
    // `back` too: a cell that went with the row that an earlier one took out
    s.rejected.set(c.id, { undone: false, left: leftBy(c, at) });
  }
  if (!inside) for (const { table, was } of headsBack(s, changes, at)) setHead(d.body, table, was);
  // a document is never without a paragraph to type in
  if (!d.body.length) d.body.push({ id: uid(), kind: 'para', text: '' });
  return left;
}

const find = (body: readonly Block[], id: string): Block | undefined => body.find(b => b.id === id);

function read(s: Session, c: Change, at: Now): Reading {
  const { doc } = at;
  if (c.kind === 'reorder') return readOrder(c, doc);
  const live = at.byId.get(c.blockId);
  if (c.kind === 'block-del') {
    if (live) return BACK;
    const table = tableOf(c.block);
    if (!table) return { state: 'open', reject: d => { d.body.splice(placeFor(s, c.block, at), 0, share(c.block)); } };
    const edit = at.tables.putIn(table, c.blockId, () => placeFor(s, s.base.find(b => tableOf(b) === table)!, at));
    return edit ? { state: 'open', reject: d => { edit(d.body); } } : CHANGED;
  }
  if (c.kind === 'block-ins') {
    if (!live) return BACK;
    const table = tableOf(live);
    if (table && table === tableOf(c.block)) {
      const edit = at.tables.takeOut(table, c.blockId, b => {
        const seen = seenCell(s, b.id);
        if (!seen) return null;
        return (contents(seen) === contents(b) || s.emptied.get(b.id) === contents(b)) && !noteEdited(s, b.notes, doc);
      });
      if (!edit) return CHANGED;
      return edit === NOTHING ? { state: 'open' } : { state: 'open', reject: d => {
        const was = [...d.body];
        edit(d.body);
        const here = new Map(d.body.map(b => [b.id, b.text]));
        for (const b of was) if (here.get(b.id) !== b.text) commentsOnEdit(d, b.id, b.text, here.get(b.id) ?? '');
        if (here.has(live.id)) s.emptied.set(live.id, contents(find(d.body, live.id)!));
      } };
    }
    if (share(live, c.block) !== c.block || noteEdited(s, c.block.notes, doc)) return CHANGED;
    return { state: 'open', reject: d => {
      commentsOnEdit(d, live.id, live.text, '');         // a thread on it is detached, as for any deleted block
      d.body.splice(d.body.findIndex(b => b.id === live.id), 1);
    } };
  }
  const base = find(s.base, c.blockId), seen = find(s.seen, c.blockId);
  if (!live || !base || !seen) return CHANGED;
  return c.kind === 'text' ? readText(s, c, base, seen, live, doc) : readFormat(s, c, seen, live);
}

const seenCell = (s: Session, id: string): Block | undefined => (s.cells ??= new Map(s.seen.filter(tableOf).map(b => [b.id, b]))).get(id);

/** Has a footnote's own text been edited since? Taking its marker out would lose that. */
const noteEdited = (s: Session, notes: Block['notes'], doc: TypeDoc): boolean =>
  (notes ?? []).some(n => doc.footnotes[n.id] !== s.notes[n.id]);

const put = (d: TypeDoc, live: Block, next: Block) => {
  d.body[d.body.findIndex(b => b.id === live.id)] = next;
  commentsOnEdit(d, live.id, live.text, next.text);
};

// ───────────────────────────────────────────────────────── blocks

/**
 * Where a deleted block goes back: after the nearest block before it in the
 * snapshot that is still here, and after what has been added to the table or
 * the list that one is in, which it would cut in two.
 */
function placeFor(s: Session, block: Block, at: Now): number {
  const body = at.doc.body, was = (s.order ??= new Map(s.base.map((b, i) => [b.id, i]))), k = was.get(block.id)!;
  let to = 0;
  for (let i = k - 1; i >= 0 && !to; i--) {
    const near = at.byId.get(s.base[i].id), table = tableOf(s.base[i]);
    // (a table is here as long as it has cells, even if none of them is the snapshot's)
    if (near) to = body.indexOf(near) + 1;
    else if (table && at.tables.has(table)) to = body.findIndex(b => tableOf(b) === table) + 1;
  }
  for (; to > 0 && to < body.length; to++) {
    const a = body[to - 1], b = body[to];
    if (tableOf(a) && tableOf(a) === tableOf(b)) continue;
    if (isList(a.kind) && isList(b.kind) && !isList(block.kind) && !(was.get(b.id)! > k)) continue;
    break;
  }
  return to;
}

function readOrder(c: Extract<Change, { kind: 'reorder' }>, doc: TypeDoc): Reading {
  const here = new Set(doc.body.map(b => b.id)), ours = new Set(c.to);
  const now = doc.body.filter(b => ours.has(b.id)).map(b => b.id).join();
  const from = c.from.filter(id => here.has(id)), to = c.to.filter(id => here.has(id));
  if (now === from.join()) return BACK;
  if (now !== to.join()) return CHANGED;                 // moved again since
  // a block that is not part of this stays behind the one it follows; a row
  // added at the top of a table, in front of the rest of it
  const head: Block[] = [], runs = new Map<string, Block[]>();
  let run = head, top: Block[] = [];
  for (const b of doc.body) {
    const table = tableOf(b);
    if (top.length && table !== tableOf(top[0])) { run.push(...top); top = []; }
    if (ours.has(b.id)) { runs.set(b.id, run = [...top, b]); top = []; }
    else if (table && table !== tableOf(run.at(-1))) top.push(b);
    else run.push(b);
  }
  run.push(...top);
  const next = [...head, ...from.flatMap(id => runs.get(id)!)];
  return tablesHold(doc.body, next) ? { state: 'open', reject: d => { d.body = next; } } : CHANGED;
}

// ───────────────────────────────────────────────────────── places in edited text

/** The stretches of `from` that are unchanged in `to`: [start, end, start in `to`]. */
type Kept = Array<[number, number, number]>;

/** Words to compare with each other, in pairs: past the first a stretch is cut at words that stand in it once, past the second it is taken as rewritten. */
const MANY_PAIRS = 2e5, MOST_PAIRS = 9e6;

/** Pair the words a[i0, i1) with b[j0, j1), in order. The words around the two stretches are pairs already. */
function lineUp(a: ReadonlyArray<{ w: string }>, b: ReadonlyArray<{ w: string }>, i0: number, i1: number, j0: number, j1: number, pairs: Array<[number, number]>): void {
  while (i0 < i1 && j0 < j1 && a[i0].w === b[j0].w) pairs.push([i0++, j0++]);
  let e = 0;
  while (i0 < i1 - e && j0 < j1 - e && a[i1 - 1 - e].w === b[j1 - 1 - e].w) e++;
  const n = i1 - e - i0, m = j1 - e - j0;
  const cuts = n * m > MANY_PAIRS ? landmarks(a, b, i0, i0 + n, j0, j0 + m) : [];
  if (cuts.length) {
    let i = i0, j = j0;
    for (const [x, y] of [...cuts, [i0 + n, j0 + m]]) {
      if (x < i || y < j) continue;                      // paired already
      lineUp(a, b, i, x, j, y, pairs);
      if (x < i0 + n) pairs.push([x, y]);
      i = x + 1; j = y + 1;
    }
  } else if (n && m && n * m <= MOST_PAIRS) {
    // best[i,j]: what the rest is worth; next[i,j]: when the two words before are a pair
    const w = m + 1, K = n + m + 2, best = new Int32Array((n + 1) * w), next = new Int32Array((n + 1) * w);
    next[n * w + m] = 1;
    const pair = (i: number, j: number) => (a[i0 + i].w === b[j0 + j].w ? K + next[(i + 1) * w + j + 1] : -1);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      const p = pair(i, j), v = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], p);
      best[i * w + j] = v;
      next[i * w + j] = p < 0 ? v : Math.max(v, p + 1);
    }
    let i = 0, j = 0, joined = true;
    while (i < n && j < m) {
      const p = pair(i, j);
      if (p >= 0 && (joined ? p + 1 === next[i * w + j] : p === best[i * w + j])) { pairs.push([i0 + i++, j0 + j++]); joined = true; continue; }
      if (best[(i + 1) * w + j] === best[i * w + j]) i++; else j++;
      joined = false;
    }
  }
  for (let k = e; k > 0; k--) pairs.push([i1 - k, j1 - k]);
}

/** The words that stand once in each stretch, as pairs: the longest row of them that is in the same order in both. */
function landmarks(a: ReadonlyArray<{ w: string }>, b: ReadonlyArray<{ w: string }>, i0: number, i1: number, j0: number, j1: number): Array<[number, number]> {
  const once = (x: typeof a, from: number, to: number) => {
    const at = new Map<string, number>();
    for (let i = from; i < to; i++) at.set(x[i].w, at.has(x[i].w) ? -1 : i);
    return at;
  };
  const other = once(b, j0, j1), row: Array<{ i: number; j: number; back: number }> = [], ends: number[] = [];
  for (const [w, i] of once(a, i0, i1)) {
    const j = other.get(w) ?? -1;
    if (i < 0 || j < 0) continue;
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (row[ends[mid]].j < j) lo = mid + 1; else hi = mid; }
    row.push({ i, j, back: lo ? ends[lo - 1] : -1 });
    ends[lo] = row.length - 1;
  }
  const out: Array<[number, number]> = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = row[k].back) out.push([row[k].i, row[k].j]);
  return out.reverse();
}

/**
 * Lined up by WORDS: a space is only the same space beside a word that is the
 * same, or a word put back would land beside another space of the same line.
 * Of two ways to keep as many words, the one that keeps more of them together.
 */
function kept(from: string, to: string): Kept {
  if (from === to) return [[0, from.length, 0]];
  const words = (s: string) => Array.from(s.matchAll(/\S+/g), m => ({ w: m[0], at: m.index!, end: m.index! + m[0].length }));
  const a = words(from), b = words(to), pairs: Array<[number, number]> = [];
  lineUp(a, b, 0, a.length, 0, b.length, pairs);

  const out: Kept = [], before = (x: typeof a, t: string, i: number) => t.slice(i ? x[i - 1].end : 0, x[i]?.at ?? t.length);
  pairs.forEach(([i, j], k) => {
    const last = pairs[k - 1], p = before(a, from, i), q = before(b, to, j);
    if (last && last[0] === i - 1 && last[1] === j - 1 && p === q) out.at(-1)![1] = a[i].end;
    else {
      let c = 0;
      while (c < p.length && c < q.length && p.at(-1 - c) === q.at(-1 - c)) c++;
      out.push([a[i].at - c, a[i].end, b[j].at - c]);
    }
    const y = before(a, from, i + 1), z = before(b, to, j + 1), then = pairs[k + 1];
    if (then && then[0] === i + 1 && then[1] === j + 1 && y === z) return;
    let c = 0;
    while (c < y.length && y[c] === z[c]) c++;
    out.at(-1)![1] += c;
  });
  return out;
}

/** `kept` for a paragraph as it is now, made again only when its text has changed. */
function lined(s: Session, was: 'seen' | 'base', b: Block, live: Block): Kept {
  let l = s.lined.get(live.id);
  if (l?.text !== live.text) s.lined.set(live.id, l = { text: live.text });
  return l![was] ??= kept(b.text, live.text);
}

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

  const inSeen = lined(s, 'seen', seen, live);
  let now = c.added ? whereIs(inSeen, at, c.added, live.text) : null;
  if (live.text !== seen.text) {
    const inBase = () => lined(s, 'base', base, live);
    // (lined up with the snapshot only when that can matter: it is the slow one)
    const was = c.removed && live.text.includes(c.removed.trim()) && (!now || c.removed.includes(c.added.trim()))
      ? whereIs(inBase(), c.at, c.removed, live.text) : null;
    // Words that were replaced and their replacement can both be found when one holds the other; the longer is there.
    if (was && now && was[0] <= now[0] && now[1] <= was[1]) return BACK;
    // Otherwise what was removed is back when it is where it was taken from (the
    // same words may stand elsewhere) and nothing of what was added is left.
    if (was && !now && !remains(inSeen, at, end, seen.text, was)
      && (inGap(inSeen, at, end, c.removed, was, live.text) || (!c.added && doubled(inSeen, at, c.removed, seen.text, live.text)))) return BACK;
    if (!c.removed && !now && !remains(inSeen, at, end, seen.text) && meet(inBase(), c.at, base.text, live.text)) return BACK;
  }
  if (!c.added) {
    const p = pointAt(inSeen, at) ?? (seen.text ? null : 0);
    if (p !== null) now = [p, p];
  }
  if (!now) return CHANGED;
  const [from, to] = now;
  if (c.added && dress(seen, at, end) !== dress(live, from, to)) return CHANGED;
  const taken = atoms(live, 'notes').filter(x => within(x, from, to) && count(seen, 'notes', x) > count(base, 'notes', x));
  if (noteEdited(s, taken as Block['notes'], doc)) return CHANGED;

  return { state: 'open', reject: d => put(d, live, restore(base, c.at, baseEnd, seen, live, from, to, d)) };
}

/** Is a word of [at, end) still there, other than in the stretch `but`? */
const remains = (k: Kept, at: number, end: number, seen: string, but: [number, number] = [0, 0]): boolean => k.some(([a, e, b]) => {
  for (const m of seen.slice(Math.max(a, at), Math.max(a, at, Math.min(e, end))).matchAll(/\S+/g)) {
    const x = b + Math.max(a, at) - a + m.index!;
    if (x < but[0] || x >= but[1]) return true;
  }
  return false;
});
/** Are these words, found at `was`, in the gap that has opened where [at, end) was? */
function inGap(k: Kept, at: number, end: number, words: string, was: [number, number], live: string): boolean {
  const l = k.filter(([a]) => a < at).at(-1), r = k.find(([, e]) => e > end);
  const from = l ? l[2] + Math.min(l[1], at) - l[0] : 0, to = r ? r[2] + Math.max(r[0], end) - r[0] : live.length;
  const core = words.trim() || words, a = was[0] + words.indexOf(core);
  return from <= a && a + core.length <= to;
}
/** Or do they stand beside the place more often than they did? */
function doubled(k: Kept, at: number, words: string, seen: string, live: string): boolean {
  const p = pointAt(k, at), core = words.trim();
  return p !== null && !!core && repeats(live, p, core) > repeats(seen, at, core);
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
function readFormat(s: Session, c: Extract<Change, { kind: 'format' }>, seen: Block, live: Block): Reading {
  const was = JSON.stringify(c.before), now = JSON.stringify(live.marks ?? []);
  if (live.text === seen.text) {
    if (now === was) return BACK;
    if (now === JSON.stringify(c.after)) return { state: 'open', reject: d => {
      const next = { ...live };
      if (c.before.length) next.marks = share(c.before); else delete next.marks;
      put(d, live, next);
    } };
  }
  const k = lined(s, 'seen', seen, live);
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
