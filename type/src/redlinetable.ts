// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// REJECTING A CHANGE TO A TABLE'S SHAPE.
//
// A table is a run of cell blocks, each of which says how many columns there
// are, and the redline lists cells one by one. Taking one cell out, or putting
// one back, moves every cell after it into another column. So a cell comes and
// goes with the ROW or the COLUMN it came or went with, and every cell is told
// the new number of columns: the table is a full grid before and after.
//
// A row (or column) here and one in the snapshot are the same one when they
// have a cell in common.
//
// DOM-free; scripts/test-type-redline-live.ts drives it.

import { MAX_TABLE_COLS, uid, type Block } from './model.ts';
import { share } from './undosnap.ts';

export const tableOf = (b: Block | undefined): string | undefined => (b?.kind === 'cell' ? b.cell?.table : undefined);

type Cell = Block | null;                                   // null: the last row is short
type Lines = Cell[][];
interface Grid { at: number; count: number; rows: Lines; cols: number; head: boolean }
type Edit = (body: Block[]) => void;
/** The edit of a cell that has to be empty, and is. */
export const NOTHING: Edit = () => {};

/** The table as render.ts draws it: `cols` is what most cells say. Null when it is not there, or is in pieces. */
export function gridOf(body: readonly Block[], table: string): Grid | null {
  const at = body.findIndex(b => tableOf(b) === table);
  if (at < 0) return null;
  let end = at;
  while (end < body.length && tableOf(body[end]) === table) end++;
  for (let i = end; i < body.length; i++) if (tableOf(body[i]) === table) return null;
  const cells = body.slice(at, end), tally = new Map<number, number>();
  for (const c of cells) tally.set(c.cell!.cols, (tally.get(c.cell!.cols) ?? 0) + 1);
  const cols = Math.max(1, [...tally].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0]);
  const rows: Lines = [];
  for (let k = 0; k < cells.length; k += cols) rows.push(Array.from({ length: cols }, (_, i) => cells[k + i] ?? null));
  return { at, count: cells.length, rows, cols, head: !!cells[0].cell!.head };
}

const columns = (g: Grid): Lines => Array.from({ length: g.cols }, (_, c) => g.rows.map(r => r[c]));
/** For each of `lines`, which of `others` it is; -1 when it is none of them. */
function match(lines: Lines, others: Lines): number[] {
  const of = new Map<string, number>();
  others.forEach((l, i) => { for (const b of l) if (b) of.set(b.id, i); });
  return lines.map(l => { const b = l.find(b => b && of.has(b.id)); return b ? of.get(b.id)! : -1; });
}
const blank = (): Block => ({ id: uid(), kind: 'cell', text: '' });
/** What a cell holds, whatever the shape of the table around it. */
export const contents = (b: Block): string => JSON.stringify({ ...b, cell: undefined });

const empty = (b: Block): boolean => contents(b) === contents({ ...blank(), id: b.id });

/** Write the grid back: full, and every cell with the number of columns and the header it has now. */
function write(body: Block[], table: string, g: Grid): void {
  const cells: Block[] = [];
  g.rows.forEach((row, r) => {
    let n = row.length;
    if (r === g.rows.length - 1) while (n && !row[n - 1]) n--;         // it was short, and stays short
    for (const x of row.slice(0, n)) {
      const b = x ?? blank(), { head: _, ...cell } = { ...b.cell, table, cols: g.cols };
      cells.push({ ...b, cell: r === 0 && g.head ? { ...cell, head: true } : cell });
    }
  });
  body.splice(g.at, g.count, ...cells);
}

/** The tables of one document beside those of the snapshot, read once for all the changes in them. */
export class Tables {
  #all = new Map<string, { live: Grid | null; base: Grid | null; old: Set<string>; pos: Map<string, [number, number]>; goes: Map<string, boolean>; rows: number[]; cols: number[] }>();
  readonly #base: readonly Block[];
  readonly #body: readonly Block[];
  readonly #made: Set<string>;
  readonly #accepted: ReadonlySet<string>;
  /**
   * `made` collects the empty cells that are put in where nothing of the
   * snapshot goes; `accepted` are the cells whose coming or going was accepted,
   * which no other decision takes out or brings back.
   */
  constructor(base: readonly Block[], body: readonly Block[], made: Set<string>, accepted: ReadonlySet<string>) {
    this.#base = base; this.#body = body; this.#made = made; this.#accepted = accepted;
  }

  #blank(): Block { const b = blank(); this.#made.add(b.id); return b; }

  /** Write the grid without the rows and columns that are nothing but such cells. */
  #write(body: Block[], table: string, g: Grid): void {
    const idle = (l: Cell[]) => l.every(b => !b || (this.#made.has(b.id) && empty(b))) && l.some(b => b);
    const rows = g.rows.filter(l => !idle(l)), keep = columns({ ...g, rows }).map(l => !idle(l));
    write(body, table, { ...g, rows: rows.map(l => l.filter((_, c) => keep[c])), cols: keep.filter(Boolean).length });
  }

  /** Is there a table of this name now? */
  has(table: string): boolean { return !!this.#of(table).live; }

  #of(table: string) {
    let t = this.#all.get(table);
    if (!t) {
      const live = gridOf(this.#body, table), base = gridOf(this.#base, table), pos = new Map<string, [number, number]>();
      live?.rows.forEach((l, r) => l.forEach((b, c) => { if (b) pos.set(b.id, [r, c]); }));
      const both = live && base;
      t = { live, base, pos, goes: new Map(), old: new Set(this.#base.filter(b => tableOf(b) === table).map(b => b.id)),
            rows: both ? match(live.rows, base.rows) : [], cols: both ? match(columns(live), columns(base)) : [] };
      this.#all.set(table, t);
    }
    return t;
  }

  /**
   * Take out the row or the column that the new cell `id` came in; or, when it
   * holds another cell that was accepted, only what is in this one. Null when
   * neither can go: it holds cells of the snapshot, or something written since
   * (`same` says whether a cell is as it was seen; null if it was not there).
   */
  takeOut(table: string, id: string, same: (b: Block) => boolean | null): Edit | null {
    const { live, pos, old, goes } = this.#of(table), p = pos.get(id);
    if (!live || !p) return null;
    const [r, c] = p;
    const can = (key: string, line: () => Cell[]): boolean => {
      if (!goes.has(key)) goes.set(key, line().every(b => !b || (!old.has(b.id) && !this.#accepted.has(b.id) && (same(b) ?? empty(b)))));
      return goes.get(key)!;
    };
    const row = can(`r${r}`, () => live.rows[r]);
    if (!row && !can(`c${c}`, () => live.rows.map(l => l[c]))) {
      const stays = (l: Cell[]) => l.every(b => !b || !old.has(b.id)) && l.some(b => b && this.#accepted.has(b.id));
      const cell = live.rows[r][c]!;
      if (!same(cell) || !(stays(live.rows[r]) || stays(live.rows.map(l => l[c])))) return null;
      if (empty(cell)) return NOTHING;
      return body => { body[body.findIndex(b => b.id === id)] = { ...blank(), id, cell: cell.cell }; };
    }
    return body => this.#write(body, table, row ? { ...live, rows: live.rows.filter((_, i) => i !== r) }
      : { ...live, cols: live.cols - 1, rows: live.rows.map(l => l.filter((_, i) => i !== c)) });
  }

  /**
   * Put back the row or the column that the snapshot's cell `id` went with, or
   * both when neither is here. `where` says where a table that has gone
   * altogether goes. Null when its place in the table is taken.
   */
  putIn(table: string, id: string, where: () => number): Edit | null {
    const { live, base, rows, cols, old } = this.#of(table);
    if (!base || (!live && this.#body.some(b => tableOf(b) === table))) return null;
    const r = base.rows.findIndex(l => l.some(b => b?.id === id)), c = base.rows[r].findIndex(b => b?.id === id);
    const here = new Set(this.#body.filter(b => old.has(b.id)).map(b => b.id));
    const back = (x: Cell): Cell => (x && (here.has(x.id) || this.#accepted.has(x.id)) ? this.#blank() : x && share(x));
    if (!live) return body => this.#write(body, table, { ...base, at: where(), count: 0, rows: [base.rows[r].map(back)] });

    const lr = rows.indexOf(r), lc = cols.indexOf(c);
    if (lr >= 0 && lc >= 0 && live.rows[lr][lc]) return null;
    if (lc < 0 && live.cols >= MAX_TABLE_COLS) return null;
    /** after the nearest line before it in the snapshot that is here */
    const after = (lines: number[], k: number) => { for (let i = k - 1; i >= 0; i--) { const at = lines.lastIndexOf(i); if (at >= 0) return at + 1; } return 0; };
    return body => {
      const out = live.rows.map(l => [...l]), is = [...rows];
      if (lr >= 0 && lc >= 0) out[lr][lc] = back(base.rows[r][c]);
      if (lr < 0) {
        const to = after(rows, r);
        out.splice(to, 0, cols.map(k => (k < 0 ? this.#blank() : back(base.rows[r][k]))));
        is.splice(to, 0, r);
      }
      if (lc < 0) {
        const to = after(cols, c);
        out.forEach((l, i) => l.splice(to, 0, is[i] < 0 ? this.#blank() : back(base.rows[is[i]][c])));
      }
      this.#write(body, table, { ...live, rows: out, cols: live.cols + (lc < 0 ? 1 : 0) });
    };
  }
}

/** Is every table that was in one piece in `was` still so in `now`, with the same cells side by side and above each other? */
export function tablesHold(was: readonly Block[], now: readonly Block[]): boolean {
  for (const table of new Set(was.map(tableOf))) {
    const a = table && gridOf(was, table);
    if (!a) continue;
    const b = gridOf(now, table);
    if (!b || b.cols !== a.cols) return false;
    const whole = (x: Lines, y: Lines) => { const m = match(x, y); return x.every((l, i) => l.every(c => !c || y[m[i]].some(d => d?.id === c.id))); };
    if (!whole(a.rows, b.rows) || !whole(columns(a), columns(b))) return false;
  }
  return true;
}

/** Give the table's first row its header, or take it. */
export function setHead(body: Block[], table: string, head: boolean): void {
  const g = gridOf(body, table);
  if (g) write(body, table, { ...g, head });
}
