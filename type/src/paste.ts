// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Pasted and dropped text, as blocks.
//
// The clipboard is UNTRUSTED INPUT, and nothing from it ever reaches the page:
// it is read into text, marks and block kinds, and the document is drawn from
// those. HTML is parsed by DOMParser, whose document runs no script and loads
// nothing, and only what this file names is taken from it: an element it does
// not know gives its words and nothing else.

import { isList, MAX_LIST_LEVEL, MAX_TABLE_COLS, uid, type Block, type BlockKind, type TypeDoc } from './model.ts';
import { normalize, safeFamily, safeHref, safeSize, type Mark } from './inline.ts';
import { isXrefAtom, readXrefs } from './xref.ts';
import { isCiteAtom, readCiteAtoms } from './cite.ts';
import { isFieldAtom, readFields } from './fields.ts';
import type { Fragment } from './blocksplice.ts';

/** Every way a line can end in plain text. */
const LINE = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/;
export const hasLineBreak = (s: string): boolean => LINE.test(s);
// eslint-disable-next-line no-control-regex
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '');

/** Without the spaces and tabs at its end. Not a pattern: one tries every run of spaces from each of its spaces. */
function unpadded(s: string): string {
  let n = s.length;
  while (n && (s[n - 1] === ' ' || s[n - 1] === '\t')) n--;
  return s.slice(0, n);
}

/** Plain text: each line a paragraph. One line that ends in a line break is one line. */
export function plainBlocks(raw: string): Fragment[] {
  const lines = clean(raw).split(LINE);
  if (lines.length === 2 && lines[1] === '') lines.pop();
  if (lines.length === 1) return lines[0] ? [{ kind: 'para', text: lines[0] }] : [];
  return lines.map((text, i) => ({ kind: 'para', text: i < lines.length - 1 ? unpadded(text) : text }));
}

const SKIP = new Set(['script', 'style', 'template', 'noscript', 'title', 'head', 'meta', 'link', 'base', 'object', 'embed',
  'iframe', 'frame', 'svg', 'canvas', 'audio', 'video', 'img', 'input']);
const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'caption',
  'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'main', 'figure',
  'figcaption', 'address', 'dl', 'dt', 'dd', 'hr', 'form', 'fieldset', 'legend', 'details', 'summary', 'center', 'option']);
const HEADING: Record<string, BlockKind> = { h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3' };
const MARK: Record<string, Mark['t']> = { b: 'b', strong: 'b', i: 'i', em: 'i', cite: 'i', dfn: 'i', var: 'i', u: 'u',
  s: 's', strike: 's', del: 's', code: 'code', kbd: 'code', samp: 'code', tt: 'code' };

type Live = Omit<Mark, 'from' | 'to'>;
interface Reading { kind: BlockKind; level: number; text: string; marks: Mark[]; notes: NonNullable<Block['notes']>;
  refs: NonNullable<Block['refs']>; cites: NonNullable<Block['cites']>; fields: NonNullable<Block['fields']>; caption?: Block['caption'] }
interface Ctx { kind: BlockKind; level: number; marks: Live[]; pre: boolean; caption?: Block['caption'] }

const css = (style: string, prop: string): string =>
  new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1].trim().toLowerCase() ?? '';

/** The marks in force inside `el`, from its tag and its inline style. */
function marksIn(el: HTMLElement, tag: string, style: string, ctx: Ctx): Live[] {
  let marks = ctx.marks;
  const set = (t: Mark['t'], on: boolean, extra: Partial<Live> = {}) => {
    if (on === marks.some(m => m.t === t) && !Object.keys(extra).length) return;
    marks = marks.filter(m => m.t !== t);
    if (on) marks = [...marks, { t, ...extra }];
  };
  if (Object.hasOwn(MARK, tag)) set(MARK[tag], true);
  if (tag === 'a') {
    // stricter than what a document may hold: a relative address means nothing here
    const href = safeHref(el.getAttribute('href') ?? '');
    if (href && /^(https?:\/\/|mailto:|tel:)/i.test(href)) set('link', true, { href });
  }
  if (tag === 'span' && el.classList.contains('t-font')) {
    const family = safeFamily(el.getAttribute('data-family') ?? undefined);
    const size = safeSize(Number(el.getAttribute('data-size')) || undefined);
    if (family || size) set('font', true, { ...(family ? { family } : {}), ...(size ? { size } : {}) });
  }
  // Chrome wraps a selection from inside one element in a span that restates
  // the page's own styles: how the words looked there, not formatting on them.
  // This app's own marks for a tracked insertion or a quotation look like this;
  // they are not underline or italic.
  if (el.classList.contains('t-trk')) return marks;
  if (!style || /display\s*:\s*inline\s*!important/i.test(style)) return marks;
  // a heading is heavy because it is a heading, and a table's head likewise
  const weight = tag === 'th' || Object.hasOwn(HEADING, tag) ? '' : css(style, 'font-weight');
  if (weight) set('b', weight === 'bold' || weight === 'bolder' || +weight >= 600);
  const slant = tag === 'blockquote' && el.dataset.kind === 'quote' ? '' : css(style, 'font-style');
  if (slant) set('i', slant.startsWith('italic') || slant.startsWith('oblique'));
  const line = css(style, 'text-decoration(?:-line)?');
  if (line.includes('underline') && !marks.some(m => m.t === 'link')) set('u', true);
  if (line.includes('line-through')) set('s', true);
  return marks;
}

class Reader {
  readonly out: Fragment[] = [];
  /** set while reading a table cell: one block, a space where a block would end */
  inline = false;
  readonly #doc: TypeDoc;
  #cur: Reading | null = null;
  /** a collapsible space seen and not yet written */
  #space = false;

  constructor(doc: TypeDoc) { this.#doc = doc; }

  #block(ctx: Ctx): Reading {
    return this.#cur ??= { kind: ctx.kind, level: ctx.level, text: '', marks: [], notes: [], refs: [], cites: [], fields: [],
      ...(ctx.caption ? { caption: ctx.caption } : {}) };
  }

  text(raw: string, ctx: Ctx): void {
    const s = clean(raw);
    if (ctx.pre) {
      s.split(LINE).forEach((line, i) => {
        if (i) { if (!this.inline && !this.#cur) this.#block(ctx); this.flush(true); }
        if (line) this.#write(line, ctx);
      });
      return;
    }
    const words = s.split(/[ \t\r\n\f]+/);
    words.forEach((w, i) => { if (i) this.#space = true; if (w) this.#write(w, ctx); });
  }

  #write(s: string, ctx: Ctx): void {
    const b = this.#block(ctx);
    if (this.#space && b.text) this.#append(b, ' ', ctx.marks.filter(m => b.marks.some(x => x.to === b.text.length && x.t === m.t)));
    this.#space = false;
    this.#append(b, s, ctx.marks);
  }

  #append(b: Reading, s: string, marks: Live[]): void {
    const from = b.text.length;
    b.text += s;
    for (const m of marks) {
      const open = m.t !== 'math' && b.marks.find(x => x.to === from && x.t === m.t && x.href === m.href && x.family === m.family && x.size === m.size);
      if (open) open.to = b.text.length; else b.marks.push({ ...m, from, to: b.text.length });
    }
  }

  /** End the block being read. `blank` keeps one that holds no words. */
  flush(blank = false): void {
    if (this.inline) { this.#space = true; return; }
    const b = this.#cur;
    this.#cur = null;
    this.#space = false;
    if (!b) return;
    const atoms = b.notes.length + b.refs.length + b.cites.length + b.fields.length;
    const empty = !b.text.replace(/[\s\u00a0]/g, '') && !atoms;
    if (empty && !blank && !b.text.includes('\u00a0')) return;
    const f: Fragment = { kind: b.kind, text: empty ? '' : b.text };
    if (isList(b.kind) && b.level) f.level = b.level;
    if (b.caption) f.caption = b.caption;
    const marks = normalize(b.marks, f.text.length);
    if (marks.length) f.marks = marks;
    for (const key of ['notes', 'refs', 'cites', 'fields'] as const) if (b[key].length) (f as Record<string, unknown>)[key] = b[key];
    this.out.push(f);
  }

  walk(node: Node, ctx: Ctx): void {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) this.text(child.nodeValue ?? '', ctx);
      else if (child.nodeType === 1) this.#element(child as HTMLElement, ctx);
    }
  }

  #element(el: HTMLElement, ctx: Ctx): void {
    const tag = el.tagName.toLowerCase();
    if (SKIP.has(tag) || el.hidden) return;
    const style = el.getAttribute('style') ?? '';
    // Word's own list bullets, and anything the page did not show
    if (style && (/display\s*:\s*none/i.test(style) || /mso-list\s*:\s*ignore/i.test(style) || /mso-hide\s*:\s*all/i.test(style))) return;
    if (tag === 'br') {
      if (this.inline || Object.values(HEADING).includes(ctx.kind)) this.#space = true;
      else { if (ctx.pre && !this.#cur) this.#block(ctx); this.flush(ctx.pre); }
      return;
    }
    if (this.#atom(el, ctx)) return;
    const next: Ctx = { ...ctx, marks: marksIn(el, tag, style, ctx) };
    const space = css(style, 'white-space');
    if (space) next.pre = space.startsWith('pre') || space === 'break-spaces';
    if (!BLOCKS.has(tag)) { this.walk(el, next); return; }

    if (tag === 'table' && !this.inline && this.#table(el as HTMLTableElement, next)) return;
    this.flush();
    const listed = isList(ctx.kind);
    if (tag === 'ul' || tag === 'ol') {
      next.kind = tag;
      next.level = listed ? Math.min(MAX_LIST_LEVEL, ctx.level + 1) : 0;
    } else if (tag === 'li') {
      if (!listed) { next.kind = 'ul'; next.level = 0; }
    } else if (Object.hasOwn(HEADING, tag)) {
      if (!listed) next.kind = HEADING[tag];
    } else if (tag === 'blockquote') {
      if (!listed) next.kind = 'quote';
    } else if (el.dataset.kind === 'caption') {
      next.kind = 'caption';
      next.caption = { kind: el.dataset.captions === 'figure' ? 'figure' : 'table' };
    } else if (tag === 'pre') {
      next.pre = true;
      next.marks = [...next.marks.filter(m => m.t !== 'code'), { t: 'code' }];
    } else if (tag === 'p' && !listed) {
      const l = /\slevel(\d+)/.exec(css(style, 'mso-list'));
      if (l) {
        const bullet = Array.from(el.querySelectorAll('[style]')).find(x => /mso-list\s*:\s*ignore/i.test(x.getAttribute('style')!));
        next.kind = /^\s*[\w(]+[.)]/.test(bullet?.textContent ?? '') ? 'ol' : 'ul';
        next.level = Math.max(0, Math.min(MAX_LIST_LEVEL, +l[1] - 1));
      }
    }
    const had = this.out.length;
    this.walk(el, next);
    // an empty paragraph somebody put there on purpose
    const spacer = (tag === 'p' || tag === 'li' || Object.hasOwn(HEADING, tag))
      && this.out.length === had && !!el.querySelector('br');
    if (spacer && !this.inline) this.#block(next);
    this.flush(spacer);
  }

  /** What bento/type itself draws and does not count as text: read back as what it stands for. */
  #atom(el: HTMLElement, ctx: Ctx): boolean {
    const c = el.classList;
    if (!c.length) return false;
    if (c.contains('t-secnum') || c.contains('t-cap-num')) return true;   // a section or caption number: derived
    if (c.contains('t-trk') && el.tagName === 'DEL') return true;         // text a tracked change took out
    if (el.tagName === 'SUP' && c.contains('t-note')) {
      // a marker needs its note, and only this document's notes are here
      const id = el.getAttribute('data-note') ?? '';
      if (Object.hasOwn(this.#doc.footnotes, id)) this.#at(ctx, 'notes', at => ({ id, at }));
      return true;
    }
    const tex = el.getAttribute('data-tex');
    if (tex !== null && c.contains('t-math')) {
      if (tex) this.#write(tex, { ...ctx, marks: [...ctx.marks, { t: 'math' }] });
      return true;
    }
    if (tex !== null && c.contains('t-mathblock')) {
      if (this.inline) { if (tex) this.#write(tex, { ...ctx, marks: [...ctx.marks, { t: 'math' }] }); return true; }
      this.flush();
      this.out.push({ kind: 'math', text: clean(tex) });
      return true;
    }
    const read = isXrefAtom(el) ? ['refs', readXrefs] as const : isCiteAtom(el) ? ['cites', readCiteAtoms] as const
      : isFieldAtom(el) ? ['fields', readFields] as const : null;
    const got = read?.[1]([{ at: 0, el }])[0];
    if (!read || !got) return false;
    this.#at(ctx, read[0], at => ({ ...got, at }));
    return true;
  }
  #at(ctx: Ctx, key: 'notes' | 'refs' | 'cites' | 'fields', make: (at: number) => unknown): void {
    const b = this.#block(ctx);
    if (this.#space && b.text) this.#append(b, ' ', []);
    this.#space = false;
    (b[key] as unknown[]).push(make(b.text.length));
  }

  /**
   * A table, as cells. False when it is not a grid of text: one cell, or a
   * table laid out with other tables, or wider than a table here may be. Those
   * are read as the paragraphs they hold.
   */
  #table(el: HTMLTableElement, ctx: Ctx): boolean {
    if (el.querySelector('table')) return false;
    const rows = Array.from(el.rows);
    const grid: Array<Array<Fragment | null>> = rows.map(() => []);
    let cols = 0;
    for (const [r, tr] of rows.entries()) {
      let c = 0;
      for (const td of Array.from(tr.cells)) {
        while (grid[r][c] !== undefined) c++;
        const w = Math.max(1, Math.min(td.colSpan || 1, MAX_TABLE_COLS + 1)), h = Math.max(1, td.rowSpan || 1);
        // Before anything is read or filled: a cell may claim every row below it,
        // and thousands that do would be filled for each row in turn.
        if (c + w > MAX_TABLE_COLS) return false;
        const cell = new Reader(this.#doc);
        cell.inline = true;
        cell.#element(td, { ...ctx, kind: 'para', level: 0 });
        cell.inline = false;
        cell.flush();
        for (let y = r; y < Math.min(rows.length, r + h); y++) for (let x = c; x < c + w; x++) grid[y][x] ??= null;
        grid[r][c] = cell.out[0] ?? null;
        c += w;
      }
      cols = Math.max(cols, c, grid[r].length);
      if (cols > MAX_TABLE_COLS) return false;
    }
    if (cols * rows.length < 2) return false;
    this.flush();
    if (el.caption) { this.#element(el.caption, { ...ctx, kind: 'para', level: 0 }); this.flush(); }
    const table = uid('t');
    const head = !!rows[0].closest('thead') || Array.from(rows[0].cells).every(x => x.tagName === 'TH');
    grid.forEach((row, r) => {
      for (let c = 0; c < cols; c++) {
        this.out.push({ text: '', ...row[c], kind: 'cell', cell: { table, cols, ...(r === 0 && head ? { head: true } : {}) } });
      }
    });
    return true;
  }
}

/** Rich text as blocks; empty when it holds no text, or cannot be read. */
export function htmlBlocks(html: string, doc: TypeDoc): Fragment[] {
  try {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const r = new Reader(doc);
    r.walk(body, { kind: 'para', level: 0, marks: [], pre: false });
    r.flush();
    return r.out.some(f => f.text || f.notes || f.refs || f.cites || f.fields) ? r.out : [];
  } catch { return []; }
}

/** What a paste or a drop holds: its rich text when it has any, else its plain text. */
export function readTransfer(dt: DataTransfer | null | undefined, doc: TypeDoc): { pieces: Fragment[]; plain: boolean } {
  const html = dt?.getData('text/html') ?? '';
  const rich = html ? htmlBlocks(html, doc) : [];
  return rich.length ? { pieces: rich, plain: false } : { pieces: plainBlocks(dt?.getData('text/plain') ?? ''), plain: true };
}
