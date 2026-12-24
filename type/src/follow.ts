// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Where a caret goes when the text it is in changes under it: a collaborator's
// edit, an undo, a formula rewritten in its panel. Model only, no DOM.
//
// The same number in a changed text is another place, and what is typed next
// goes there. So the caret stays beside the character it was beside, and when
// that character is now in another paragraph (Enter in front of it, a join) the
// caret goes there with it.

import { ATOM_KEYS, TEXT_KINDS, atomsAt, type AtomCounts, type Spot } from './blocksplice.ts';
import { editSpan, plainSpaces } from './track.ts';
import type { Block } from './model.ts';

/**
 * The offset of the character beside a place now, from whoever knows the
 * characters by name (the sync engine); null when it was deleted, undefined when
 * that is not known and the two texts have to be compared.
 */
export type Exact = (spot: Spot, start: boolean) => number | null | undefined;

/** How much of the text on either side of `at` in `a` is also around `to` in `b`. */
function shared(a: string, at: number, b: string, to: number): number {
  let n = 0;
  while (n < at && n < to && a[at - 1 - n] === b[to - 1 - n]) n++;
  let m = 0;
  while (at + m < a.length && to + m < b.length && a[at + m] === b[to + m]) m++;
  return n + m;
}

/** Which side of the markers at `at` in `now`: with as many of them in front (or, in another block, behind) as before. */
function side(old: Block, spot: Spot, now: Block, at: number): AtomCounts | undefined {
  if (!spot.left) return undefined;
  const here = atomsAt(now, at), out: AtomCounts = {};
  for (const key of ATOM_KEYS) {
    const was = (old[key] ?? []) as Array<{ at: number }>, is = (now[key] ?? []) as Array<{ at: number }>;
    const front = was.filter(x => x.at < spot.at).length + (spot.left[key] ?? 0);
    const passed = is.filter(x => x.at < at).length;
    const n = now.id !== old.id ? is.length - (was.length - front) - passed
      : is.length === was.length ? front - passed : spot.left[key] ?? 0;
    out[key] = Math.max(0, Math.min(n, here[key] ?? 0));
  }
  return out;
}

/**
 * `spot` in the blocks there are now. `was` gives a block as it was, undefined
 * for one there was not. The `start` of a selection stays in front of the
 * character after it, anything else behind the one before. Null when the
 * paragraph is gone and its text is nowhere else.
 */
export function follow(spot: Spot, was: (id: string) => Block | undefined, body: readonly Block[], exact?: Exact, start = false): Spot | null {
  const old = was(spot.id);
  if (!old) return spot;
  // at the very start there is no character before it
  if (spot.at === 0 && old.text) start = true;
  if (spot.at >= old.text.length) start = false;
  const now = body.find(b => b.id === spot.id);
  let at = 0, kept = false;
  if (now) {
    const { head, removed, added } = editSpan(old, now), end = head + removed.length;
    // text that came in right at the start of the paragraph goes behind a caret there
    const front = start && spot.at > 0;
    kept = (start ? spot.at < head || spot.at >= end : spot.at <= head || spot.at > end) || !old.text;
    at = spot.at < head || (spot.at === head && !(front && !removed)) ? spot.at
      : spot.at >= end ? spot.at + added.length - removed.length : head;
    const told = exact?.(spot, start);
    if (told !== undefined) { kept = told !== null; if (told !== null) at = told; }
    at = Math.min(at, now.text.length);
  }
  let best: { block: Block; at: number } | null = now ? { block: now, at } : null;
  if (!kept) {
    // its character is gone from here: to where most of what was around it is now.
    // Only words that CAME there count: clauses are often alike, and one that says
    // the same as before is not where this one went.
    const text = plainSpaces(old.text);
    let most = now ? shared(text, spot.at, plainSpaces(now.text), at) : 0;
    for (const b of body) {
      const own = b.id === spot.id, before = own ? old : was(b.id);
      if ((!own && before?.text === b.text) || !TEXT_KINDS.has(b.kind)) continue;
      // a letter or two alike are no sign of it, but in a paragraph just made they are
      const other = plainSpaces(b.text);
      let bar = Math.max(most, before ? Math.min(2, text.length - 1) : 0);
      const there: number[] = [];
      for (let to = 0; to <= other.length; to++) {
        const n = shared(text, spot.at, other, to);
        if (n > bar) { bar = n; there.push(to); }
      }
      if (!there.length) continue;
      const then = before ? plainSpaces(before.text) : '';
      let had = 0;
      for (let to = 0; before && to <= then.length; to++) if (!own || to !== spot.at) had = Math.max(had, shared(text, spot.at, then, to));
      if (bar > had) { most = bar; best = { block: b, at: there[there.length - 1] }; }
    }
  }
  return best && { id: best.block.id, at: best.at, left: side(old, spot, best.block, best.at) };
}
