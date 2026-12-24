// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Shared pure mark arithmetic; no DOM or application imports.
import type { Mark, MarkType } from './mark-types.ts';

/**
 * The canonical form of a mark list: clamped to the text, empty ranges dropped,
 * touching or overlapping marks of the same kind merged, then sorted.
 *
 * Everything that mutates marks ends by calling this, so there is exactly one
 * representation of any given formatting — which is what lets the canonical
 * document form be stable, and what stops `normalize` being a place bugs hide.
 */
export function normalize(marks: Mark[], len: number): Mark[] {
  const out: Mark[] = [];
  for (const m of marks) {
    const from = Math.max(0, Math.min(m.from, len));
    const to = Math.max(0, Math.min(m.to, len));
    if (to - from <= 0) continue;
    // Rebuilt field by field rather than spread, so an unknown key can never
    // ride along into the canonical form. `by`/`at` are listed EXPLICITLY: a
    // tracked change whose author was dropped here would still render as a
    // change, so nothing would look broken — it would just stop being able to
    // say who made it, which is the entire point of tracking.
    const n: Mark = { t: m.t, from, to };
    if (m.href !== undefined) n.href = m.href;
    if (m.by !== undefined) n.by = m.by;
    if (m.at !== undefined) n.at = m.at;
    if (m.family !== undefined) n.family = m.family;
    if (m.size !== undefined) n.size = m.size;
    out.push(n);
  }
  // Merge PER KIND, not against whatever happens to sort next to it.
  //
  // Merging against the immediate predecessor looks right and is wrong: with
  // marks [s 0–35, u 15–35, i 19–48, u 35–48] the two `u` pieces are separated
  // in sort order by an `i`, so they never merge and a run that was authored as
  // one 15–48 underline comes back as two. Rendering splits marks whenever they
  // overlap, so this happens on ordinary text — a fuzz pass hit it 423 times in
  // 2,000 random mark sets, and none of the hand-written cases did.
  const byKind = new Map<string, Mark[]>();
  for (const m of out) {
    // NUL separates the kind from the href so a mark type can never collide
    // with an href prefix. Written as an ESCAPE: a literal control character
    // in source makes git and grep treat the whole file as binary, which hid
    // it from ordinary tooling — the same trap this repo hit in DECISIONS.md,
    // and it cost a debugging cycle here before anyone noticed.
    // The AUTHOR is part of the key: two people's insertions that happen to
    // abut are two changes, and merging them would attribute both to whoever
    // sorted first. Untracked marks have no `by`, so they key exactly as before.
    // The FONT is part of the key as well. Two adjacent runs, one Verdana and
    // one Georgia, are not one run: merging by type alone would join them and
    // give both whichever sorted first — the same bug two authors' insertions
    // had before `by` joined this key.
    const key = `${m.t}\u0000${m.href ?? ''}\u0000${m.by ?? ''}\u0000${m.family ?? ''}\u0000${m.size ?? ''}`;
    (byKind.get(key) ?? byKind.set(key, []).get(key)!).push(m);
  }
  const merged: Mark[] = [];
  for (const group of byKind.values()) {
    group.sort((a, b) => a.from - b.from || a.to - b.to);
    let cur = { ...group[0] };
    for (const m of group.slice(1)) {
      // two formulas side by side are two: each is one thing drawn from its own source
      if (m.from < cur.to || (m.from === cur.to && m.t !== 'math')) cur.to = Math.max(cur.to, m.to);
      else { merged.push(cur); cur = { ...m }; }
    }
    merged.push(cur);
  }
  merged.sort((a, b) => a.from - b.from || a.to - b.to || a.t.localeCompare(b.t)
                        || (a.href ?? '').localeCompare(b.href ?? '')
                        || (a.by ?? '').localeCompare(b.by ?? '')
                        || (a.family ?? '').localeCompare(b.family ?? '')
                        || (a.size ?? 0) - (b.size ?? 0));
  return merged;
}

/** Does this mark type cover the WHOLE of [from,to)? */
export function coversAll(marks: Mark[], from: number, to: number, t: MarkType): boolean {
  if (to <= from) return false;
  let at = from;
  for (const m of marks.filter(x => x.t === t).sort((a, b) => a.from - b.from)) {
    if (m.from > at) return false;
    at = Math.max(at, m.to);
    if (at >= to) return true;
  }
  return at >= to;
}

export function addMark(marks: Mark[], len: number, m: Mark): Mark[] {
  return normalize([...marks, m], len);
}

/** Remove a mark type across [from,to), splitting any mark that straddles it. */
export function removeMark(marks: Mark[], len: number, from: number, to: number, t: MarkType): Mark[] {
  const out: Mark[] = [];
  for (const m of marks) {
    if (m.t !== t || m.to <= from || m.from >= to) { out.push(m); continue; }
    if (m.from < from) out.push({ ...m, to: from });     // head survives
    if (m.to > to) out.push({ ...m, from: to });         // tail survives
  }
  return normalize(out, len);
}

/** ⌘B semantics: on if any of the range is unmarked, off if all of it is marked. */
export function toggleMark(marks: Mark[], len: number, from: number, to: number,
                           t: MarkType, href?: string): Mark[] {
  if (coversAll(marks, from, to, t)) return removeMark(marks, len, from, to, t);
  return addMark(marks, len, href !== undefined ? { t, from, to, href } : { t, from, to });
}

/**
 * Move marks to follow an edit that replaced [at, at+removed) with `added`
 * characters — the same rule footnote anchors use, deliberately.
 *
 * A mark wholly inside the replaced span is dropped: the text it described is
 * gone. A mark that straddles the edit is clipped rather than dropped, because
 * bolding a sentence and then rewriting three words of it should leave the rest
 * of the sentence bold.
 */
export function shift(marks: Mark[], at: number, removed: number, added: number, len: number): Mark[] {
  const end = at + removed;
  const delta = added - removed;
  const move = (p: number) => p <= at ? p : p >= end ? p + delta : at + Math.min(p - at, added);
  // text put in just before a formula is beside it, never part of its source
  const start = (m: Mark) => m.t === 'math' && !removed && m.from === at ? at + added : move(m.from);
  return normalize(marks.map(m => ({ ...m, from: start(m), to: move(m.to) })), len);
}

