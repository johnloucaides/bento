// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Shared, side-effect-free page break geometry. No feature registration.

export interface BreakBlock { id: string; keepNext?: true; keepTogether?: true; breakBefore?: true }

/** A line box as pagination measures it, tagged with the block it belongs to. */
export interface LineBox { top: number; bottom: number; id?: string }

/**
 * A unit a page break may fall between. Ordinary text gives one atom per LINE,
 * which is exactly the freedom pagination has today; a keep hint fuses lines,
 * or whole blocks, into one.
 */
export interface Atom {
  top: number;
  bottom: number;
  /** the lines inside, so an oversized atom can still be broken */
  lines: LineBox[];
  /** the author put a page break before this atom */
  forced: boolean;
}

/**
 * Group measured line boxes into break atoms.
 *
 * Reads the BODY for hints and the BOXES for geometry, and nothing else — no
 * DOM, so the interesting cases are testable in node. Boxes with no block id
 * (a stray text node) are treated as ordinary lines, which is the behaviour
 * pagination has today.
 */
export function atomize(body: readonly BreakBlock[], boxes: readonly LineBox[]): Atom[] {
  const prop = new Map<string, BreakBlock>();
  body.forEach(b => { prop.set(b.id, b); });

  // consecutive boxes of one block are a run; a box with no id is its own run
  type Run = { id?: string; lines: LineBox[] };
  const runs: Run[] = [];
  for (const box of boxes) {
    const last = runs[runs.length - 1];
    if (last && box.id && last.id === box.id) last.lines.push(box);
    else runs.push({ id: box.id, lines: [box] });
  }

  const atoms: Atom[] = [];
  for (let i = 0; i < runs.length; i++) {
    const group: Run[] = [runs[i]];
    let forced = !!(runs[i].id && prop.get(runs[i].id!)?.breakBefore);
    // keepNext fuses this run with the next — repeatedly, so a stack of
    // headings holds together. A break the author asked for WINS over a keep:
    // fusing across it would silently discard the break.
    while (i + 1 < runs.length) {
      const here = runs[i].id ? prop.get(runs[i].id!) : undefined;
      const next = runs[i + 1].id ? prop.get(runs[i + 1].id!) : undefined;
      if (!here?.keepNext || next?.breakBefore) break;
      group.push(runs[++i]);
    }
    const atomic = group.length > 1 ||
      !!(group[0].id && prop.get(group[0].id!)?.keepTogether);
    const lines = group.flatMap(r => r.lines);
    if (!lines.length) continue;
    if (atomic) {
      atoms.push({
        top: Math.min(...lines.map(l => l.top)),
        bottom: Math.max(...lines.map(l => l.bottom)),
        lines, forced,
      });
    } else {
      for (const l of lines) {
        atoms.push({ top: l.top, bottom: l.bottom, lines: [l], forced });
        forced = false;                     // only the first line carries it
      }
    }
  }
  return atoms;
}

/**
 * Where the page ends: the paper-space y of the first atom that will not fit
 * in `avail` starting from `start`, or Infinity if everything left fits.
 *
 * With no hints anywhere this is line-for-line the loop paginate.ts runs today,
 * which is the point — the hints are an addition, not a new pagination.
 *
 * The escape hatch: an atom that is taller than the whole page can never be
 * honoured, so when the overflowing atom is the one the page STARTS with, the
 * break falls at a line inside it. Without that, a keep-together paragraph
 * longer than a page would return `start` as the break and pagination would
 * emit zero-height pages until its guard tripped.
 */
export function breakY(atoms: readonly Atom[], start: number, avail: number): number {
  for (const a of atoms) {
    if (a.top < start - 0.5) continue;
    if (a.forced && a.top > start + 0.5) return a.top;
    if (a.bottom - start > avail) {
      if (a.top > start + 0.5) return a.top;
      for (const l of a.lines) {
        if (l.bottom - start > avail && l.top > start + 0.5) return l.top;
      }
      return Infinity;                      // not even one line fits; take it
    }
  }
  return Infinity;
}

