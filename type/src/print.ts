// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Paginated output — print, and PDF through the browser's own print dialog.
//
// WHY THIS IS NOT A NICETY. Two promises in the design live entirely here:
//
//  1. DETERMINISTIC PAGINATION. A .docx repaginates differently on a different
//     machine — different font versions, different metrics, a printer driver in
//     the loop — which is why legal and academic work is exchanged as PDF, not
//     for looks but because page 14 paragraph 3 must be page 14 paragraph 3 for
//     everyone. That property is only observable in the printed artifact.
//  2. FOOTNOTES AT PAGE FEET. The editing view puts notes in the margin beside
//     their reference, because in a continuous flow nothing physically reserves
//     the space a page-foot note would need and the note lands on top of the
//     body (the spike did exactly that before it was caught). Here the space IS
//     real, so notes go where a reader expects them.
//
// The output is built by FRAGMENTING the document into real page boxes — the
// thing the editor deliberately does not do, because fragmentation is not
// transparent to editing (arrow keys stall at the seam, backspace deletes two
// characters). Nothing is edited here, so the objection does not apply, and the
// pagination is the same computation the editor already ran.
//
// HOW A PAGE IS MADE. The whole document is laid out ONCE in the print frame.
// Each page then gets copies of the blocks that show on it, whole, at the
// height they had there, behind a window as tall as the page. Whole, because
// slicing a paragraph would lay the pieces out again and break its lines
// somewhere else; copies of only those blocks, because copying the whole
// document into every page (as this did) made 441 MB of HTML from a 1.4 MB
// document of 400 pages and ended the tab.

import type { Block, TypeDoc } from './model.ts';
import { safeFontFamily, readPage } from './model.ts';
import { blockHtml, groupBlocks, TAG } from './render.ts';
import type { Metrics } from './paginate.ts';
import { captionIndex, docLang, fillXrefsHtml } from './xref.ts';
import { blockStyle } from './layout.ts';
import { docStyleCss } from './docstyles.ts';
import { embedHtml } from './embed.ts';
import { applyOptical, opticalOn } from './micro.ts';
import { fieldContext, fillFieldsHtml, pagination } from './fields.ts';

export interface PrintOptions {
  /** running head text; omitted = the document title */
  header?: string;
  /** show page numbers in the footer */
  pageNumbers?: boolean;
  /** first page carries no header/footer, as a title page usually should not */
  bareFirstPage?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/**
 * The stylesheet the printed document carries.
 *
 * `@page` is sized from the document's own geometry, so a deck set to A4 prints
 * A4 and one set to Letter prints Letter — the page size is document data, not
 * a print-time question the user is asked twice.
 *
 * Margins are handled by the page BOX, not by `@page`, because the running head
 * and the footnote area have to live inside the margin and `@page` margins are
 * unreachable from content.
 */
function printCss(doc: TypeDoc): string {
  // the document's typeface, so paper matches screen — same fallback as
  // styles.css, so a file that says nothing prints exactly as it always did
  // readPage: numbers only, even for a synced page that never passed parseDoc
  const p = { ...readPage(doc.page as never),
    __fontSize: `${cssNum(doc.type?.size, 17)}px`,
    __fontFamily: safeFontFamily(doc.type?.family) ?? '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif',
  };
  return `
@page { size: ${p.width}px ${p.height}px; margin: 0; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; padding: 0; background: #fff; }
body {
  font: ${p.__fontSize}/1.62 ${p.__fontFamily};
  color: #1a1a1a; hyphens: auto; -webkit-hyphens: auto;
}
.t-page {
  position: relative;
  width: ${p.width}px; height: ${p.height}px;
  padding: ${p.marginTop}px ${p.marginX}px ${p.marginBottom}px;
  overflow: hidden;
  /* one sheet per page, and never a stray blank one after the last */
  break-after: page; page-break-after: always;
}
.t-page:last-child { break-after: auto; page-break-after: auto; }
/* overflow, and on the whole flow too: without it the first block's margin is
   outside the box, and every page is off by it */
.t-flow { position: relative; overflow: hidden; }
/* The body is moved so that its blocks are where they were in the whole
   document, and the flow box clips it: a page shows its own window onto the
   SAME layout, which is what makes the printed pagination identical to the one
   the editor computed. */
.t-body { position: relative; }
h1 { font-size: 26px; line-height: 1.24; font-weight: 600; margin: 0 0 14px; hyphens: none; }
h2 { font-size: 15.5px; font-weight: 600; margin: 24px 0 8px; hyphens: none; }
h3 { font-size: 14px; font-weight: 600; margin: 16px 0 6px; color: #3a3d44; hyphens: none; }
p { margin: 0 0 10px; text-align: justify; orphans: 2; widows: 2; text-wrap: pretty; }
p + p { text-indent: 1.4em; margin-top: -10px; padding-top: 10px; }
.t-hang { position: relative; }   /* optical margin alignment — see micro.ts */
.t-figure { margin: 12px 0; text-align: center; break-inside: avoid; page-break-inside: avoid; }
.t-figure img { max-width: 100%; height: auto; }
.t-figure[data-align="left"] { text-align: left; }
.t-figure[data-align="right"] { text-align: right; }
.t-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 0 0 12px; font-size: .95em; }
.t-table th, .t-table td { border-bottom: 1px solid #c3cad4; padding: 6px 10px 6px 0;
                           vertical-align: top; text-align: start; text-indent: 0; hyphens: none; }
.t-table th { font-weight: 600; border-bottom-width: 1.5px; }
.t-table tr:last-child td { border-bottom: 0; }
ul, ol { margin: 0 0 10px; padding-inline-start: 1.6em; }
li { margin: 0 0 3px; text-align: justify; text-indent: 0; orphans: 2; widows: 2; }
li > ul, li > ol { margin: 3px 0 0; }
ul { list-style: disc; } ul ul { list-style: circle; } ul ul ul { list-style: square; }
ol { list-style: decimal; } ol ol { list-style: lower-alpha; } ol ol ol { list-style: lower-roman; }
blockquote { margin: 12px 0 12px 24px; padding-left: 14px; border-left: 2px solid #d8dce2;
             color: #3a3d44; font-style: italic; }
strong { font-weight: 600; }
code { font: .88em/1 ui-monospace, SFMono-Regular, Menlo, monospace;
       background: #f1f0ec; padding: 1px 4px; border-radius: 3px; }
a { color: #2d4a7a; text-decoration: none; }
sup.t-note { font: 600 9px/1 -apple-system, system-ui, sans-serif; color: #7a5200;
             vertical-align: super; padding: 0 1px; }
.t-run { position: absolute; left: ${p.marginX}px; right: ${p.marginX}px;
         font: 10px/1 -apple-system, system-ui, sans-serif; color: #8b8f97;
         letter-spacing: .06em; }
.t-run.head { top: ${Math.max(28, p.marginTop - 46)}px; }
.t-run.foot { bottom: ${Math.max(28, p.marginBottom - 46)}px; text-align: center; }
/* footnotes sit at the FOOT of the page, in the space pagination reserved */
.t-fn { position: absolute; left: ${p.marginX}px; right: ${p.marginX}px;
        border-top: 1px solid #b9bdc5; padding-top: 5px;
        font: 12px/1.4 "Iowan Old Style",Palatino,Georgia,serif; color: #333; }
.t-fn p { margin: 0 0 2px; text-align: left; text-indent: 0; padding-top: 0; }
.t-fn b { font: 600 9px/1 -apple-system, system-ui, sans-serif; color: #7a5200;
          vertical-align: super; margin-right: 4px; }
`;
}

/**
 * A table, as HTML — the string twin of render.ts renderTable, and it must stay
 * one: a table that gains a header row on screen and loses it on paper is the
 * drift this module exists to prevent. Both are driven by the same token from
 * the same grouping function, so only the emission differs.
 */
function tableHtml(rows: Block[][], head: boolean): string {
  const cols = rows[0]?.length ?? 1;
  const cell = (b: Block | undefined, tag: 'th' | 'td') =>
    b ? `<${tag} data-id="${esc(b.id)}">${blockHtml(b)}</${tag}>`
      : `<${tag}></${tag}>`;
  const row = (r: Block[], tag: 'th' | 'td') =>
    `<tr>${Array.from({ length: cols }, (_, c) => cell(r[c], tag)).join('')}</tr>`;
  const parts: string[] = ['<table class="t-table">'];
  if (head && rows.length) parts.push(`<thead>${row(rows[0], 'th')}</thead>`);
  parts.push('<tbody>');
  for (const r of rows.slice(head ? 1 : 0)) parts.push(row(r, 'td'));
  parts.push('</tbody></table>');
  return parts.join('');
}

/**
 * The body, rendered once — every page is copied from this same flow.
 *
 * Uses the SAME grouping as the editor (render.ts groupBlocks), so a list that
 * nests on screen nests identically on paper. Rebuilding the list structure
 * here with a second implementation is exactly how print drifts from the
 * editor, which is the failure this whole module exists to avoid.
 */
function bodyHtml(doc: TypeDoc, lang: string): string {
  const body = doc.body;
  const out: string[] = [];
  for (const tok of groupBlocks(body)) {
    if (tok.t === 'open') out.push(`<${tok.kind}>`);
    else if (tok.t === 'close') out.push(`</${tok.kind}>`);
    else if (tok.t === 'table') out.push(tableHtml(tok.rows, tok.head));
    // An embed prints as its STATIC RENDER — which is the tier that exists for
    // exactly this, and why the render is mandatory rather than a cache.
    else if (tok.block.kind === 'embed') out.push(embedHtml(tok.block));
    else if (tok.block.kind === 'image') {
      const b = tok.block, im = b.image;
      const w = im?.w ? ` style="width:${Math.round(im.w * 100)}%"` : '';
      const al = im?.align ? ` data-align="${esc(im.align)}"` : '';
      out.push(`<figure class="t-figure" data-id="${esc(b.id)}"${al}>` +
               (im ? `<img src="${esc(im.src)}" alt="${esc(im.alt ?? '')}"${w}>` : '') +
               `</figure>`);
    }
    else {
      const b = tok.block;
      // Same composition as render.ts renderBlock, same order — the named
      // style first, the block's own direct properties second, so print
      // shows exactly what the screen does: a block's own align/sb/sa/lh/ind
      // beats its style, both beat the document's plain CSS defaults.
      const st = [docStyleCss(doc, b), blockStyle(b)].filter(Boolean).join(';');
      out.push(`<${TAG[b.kind]} data-id="${esc(b.id)}"${st ? ` style="${esc(st)}"` : ''}>` +
               `${blockHtml(b)}</${TAG[b.kind]}>`);
    }
  }
  // The DOM pass (numberXrefs) and this string pass fill the SAME atoms from
  // the SAME index, which is what stops the printed numbering drifting from the
  // screen's — the drift this module exists to prevent.
  // Fields are filled by the SAME string pass, from the SAME measurements the
  // editor took (fields.ts `pagination()` is set by the paginated hook, and
  // print is generated from that very pass) — so `{{page}}` prints the page the
  // field is actually on and cannot disagree with the screen. An UNBOUND field
  // resolves to nothing here, span and all: paper must never show the
  // machinery. See fields.ts's header.
  return fillFieldsHtml(fillXrefsHtml(out.join('\n'), captionIndex(body, lang)),
                        fieldContext(doc, pagination()));
}

/**
 * CSS for a <style> element written into an HTML STRING. A `<` there could
 * begin `</style>` and end the element, letting the rest of the value parse as
 * markup. CSS never needs a raw `<` — `\3c ` is the same character to the CSS
 * parser — so every one is escaped. Belt and braces: parseDoc already keeps
 * document values out of shapes that could carry one (model.ts readPage,
 * safeFontFamily). Guarded by scripts/test-type-printframe-browser.mjs.
 */
const cssText = (css: string): string => css.replace(/</g, '\\3c ');

/** A number for CSS, or the fallback: a synced value never passed parseDoc. */
const cssNum = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/**
 * The printable document before its pages are filled: the whole flow once
 * (`.t-source`), then a page box for each computed page, with its running head,
 * notes and number, and an empty window that says where it starts. `fillPages`
 * does the rest, in a browser; this stays a pure string function.
 */
export function buildPrintDocument(doc: TypeDoc, metrics: Metrics, opts: PrintOptions = {}): string {
  const p = readPage(doc.page as never);    // numbers only (a synced page never passed parseDoc)
  const head = opts.header ?? doc.title;
  // the DOCUMENT's language, not the reader's: a caption label is printed and
  // signed with the author's sentences, so it must not change per reader
  const flow = bodyHtml(doc, docLang(doc));
  const contentH = p.height - p.marginTop - p.marginBottom;

  // footnote numbering is derived, in document order, exactly as on screen
  const noteNumber = new Map<string, number>();
  let n = 0;
  for (const b of doc.body) for (const ref of b.notes ?? []) noteNumber.set(ref.id, ++n);

  const pages = metrics.pages.map((pg, i) => {
    const bare = opts.bareFirstPage && i === 0;
    const notes = pg.notes.filter(id => doc.footnotes[id] !== undefined);
    const fnHtml = notes.length
      ? `<div class="t-fn" style="bottom:${p.marginBottom + 10}px">` +
        notes.map(id => `<p><b>${noteNumber.get(id) ?? ''}</b>${esc(doc.footnotes[id]!)}</p>`).join('') +
        `</div>`
      : '';
    // The window is the page's ACTUAL extent — end minus start — not the
    // nominal content height. Clipping at a fixed height cuts the last line in
    // half, because pagination chose the break at a line boundary that is
    // almost never exactly `contentH - reserved` from the page top. The last
    // page has no end, so it gets the nominal height and simply runs out.
    const windowH = isFinite(pg.end) ? pg.end - pg.start : contentH - pg.reserved;
    const window = `<div class="t-flow" data-start="${pg.start}" style="height:${windowH}px;overflow:hidden">` +
      `<div class="t-body"></div></div>`;
    return `<section class="t-page">` +
      (bare ? '' : `<div class="t-run head">${esc(head)}</div>`) +
      window + fnHtml +
      (bare || opts.pageNumbers === false ? '' : `<div class="t-run foot">${pg.n}</div>`) +
      `</section>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'">
<title>${esc(doc.title)}</title>
<style>${cssText(printCss(doc))}</style>
</head><body><section class="t-page t-source"><div class="t-flow"><div class="t-body">${flow}</div></div></section>
${pages}</body></html>`;
}

/** A block of the flow that is copied whole: the `i`th, the `n`th in its list, and where it is, px from the top of the flow. */
interface Leaf { el: HTMLElement; i: number; top: number; bottom: number; n: number; rows?: Array<{ top: number; bottom: number }> }
/** A list or a table, of which a page gets only the items it shows. `first` and `last` count leaves. */
interface Group { el: Element; items: Array<Leaf | Group>; first: number; last: number }

/** Copying this many pages' worth of blocks is more than a tab survives. One paragraph over 220 pages does it. */
const MOST_COPIED = 50_000;

/**
 * Fill the page boxes of a print document from its one laid-out flow, and take
 * the flow away. Two layouts in all, however many pages there are: one of the
 * flow, and one of the copies, which are then moved to where they belong: that
 * is the function returned, to be called when the copies' pictures have loaded.
 */
function fillPages(d: Document): () => void {
  const source = d.querySelector<HTMLElement>('.t-source')!, flow = source.querySelector<HTMLElement>('.t-body')!;
  const zero = source.querySelector('.t-flow')!.getBoundingClientRect().top;
  const place = (el: Element) => { const r = el.getBoundingClientRect(); return { top: r.top - zero, bottom: r.bottom - zero }; };

  const leaves: Leaf[] = [];
  const read = (el: Element): Group => {
    const g: Group = { el, items: [], first: leaves.length, last: 0 };
    let n = 0;
    for (const c of Array.from(el.children) as HTMLElement[]) {
      if (/^(UL|OL|TABLE|THEAD|TBODY)$/.test(c.tagName)) { g.items.push(read(c)); continue; }
      const leaf: Leaf = { el: c, i: leaves.length, ...place(c), n: ++n };
      const toc = c.querySelector('.t-toc');
      if (toc) leaf.rows = Array.from(toc.children, place);
      leaves.push(leaf);
      g.items.push(leaf);
    }
    g.last = leaves.length - 1;
    return g;
  };
  const all = read(flow);

  const most = MOST_COPIED * source.offsetHeight;
  let copied = 0;
  const count = (px: number) => { if ((copied += px) > most) throw new RangeError('too much to copy'); };
  const pages = Array.from(d.querySelectorAll<HTMLElement>('.t-flow[data-start]'), box => {
    const start = Math.trunc(Number(box.dataset.start) * 64) / 64, end = start + parseFloat(box.style.height);
    delete box.dataset.start;
    const on = leaves.filter(l => l.bottom > start && l.top < end);
    // The blocks beside the page come too, out of sight: a paragraph is set
    // differently after a paragraph, and a row's line belongs to the row above.
    const first = on.length ? on[0].i : -1, last = on.length ? on.at(-1)!.i : -2;
    const from = Math.max(0, first - 1), to = Math.min(leaves.length - 1, last + 1);
    for (let i = from; on.length && i <= to; i++) count(leaves[i].bottom - leaves[i].top);
    return { box, start, end, first, last, from, to, a: null as Element | null, z: null as Element | null };
  });
  for (const pg of pages) {
    if (pg.first < 0) continue;
    const { from, to } = pg;
    const copy = (g: Group, into: Element) => {
      let numbered = false;
      for (const item of g.items) {
        if ('items' in item) {
          if (item.last < from || item.first > to || item.last < item.first) continue;
          const c = item.el.cloneNode(false) as Element;
          into.appendChild(c);
          copy(item, c);
          continue;
        }
        const i = item.i;
        if (i < from || i > to) continue;
        const c = item.el.cloneNode(true) as HTMLElement;
        // a numbered list goes on from where it was
        if (g.el.tagName === 'OL' && !numbered) { numbered = true; if (item.n > 1) (c as HTMLLIElement).value = item.n; }
        if (item.rows) trimContents(c, item.rows, pg.start, pg.end);
        into.appendChild(c);
        if (i === pg.first) pg.a = c;
        if (i === pg.last) pg.z = c;
      }
    };
    copy(all, pg.box.firstElementChild!);
  }

  return () => {
    const moves = pages.map(pg => {
      if (!pg.a) return null;
      const top = pg.box.getBoundingClientRect().top;
      const by = leaves[pg.first].top - pg.start - (pg.a.getBoundingClientRect().top - top);
      const off = leaves[pg.last].top - pg.start - (pg.z!.getBoundingClientRect().top - top) - by;
      return { by, whole: Math.abs(off) > 0.5 };
    });
    pages.forEach((pg, i) => {
      const m = moves[i], body = pg.box.firstElementChild as HTMLElement;
      if (!m) return;
      if (m.whole) {
        // The copies are not laid out as they were in the document: something here
        // depends on more than its neighbours. This page gets the whole of it.
        count(leaves.at(-1)!.bottom);
        body.innerHTML = flow.innerHTML;
        body.style.top = `${-pg.start}px`;
      } else body.style.top = `${m.by + Math.sign(m.by) / 256}px`;   // layout cuts to 1/64 px, and the number is written rounded
    });
    source.remove();
  };
}

/** Contents can run over many pages: keep the entries this one shows, with a gap as high as those before them. */
function trimContents(block: HTMLElement, rows: Array<{ top: number; bottom: number }>, start: number, end: number): void {
  const list = block.querySelector<HTMLElement>('.t-toc')!, items = Array.from(list.children);
  const a = rows.findIndex(r => r.bottom > start && r.top < end);
  if (a < 0) return;
  let z = a;
  while (z + 1 < rows.length && rows[z + 1].top < end) z++;
  items.forEach((el, i) => { if (i < a || i > z + 1) el.remove(); });
  if (a > 0) {
    const gap = list.ownerDocument.createElement('span');
    gap.style.cssText = `display:block;height:${rows[a].top - rows[0].top + 1 / 256}px`;
    list.prepend(gap);
  }
}

/** How long to wait, in ms, for pictures from elsewhere that do not come. */
const PATIENCE = 10_000;

/**
 * Resolves when every picture has loaded or failed to. One from elsewhere that
 * has not come at the time `by` is given up, so that neither its copies nor
 * the print dialog go on waiting for it: its description is printed. One that is
 * in the document always comes, however slow the machine.
 */
async function pictures(d: Document, by: number): Promise<void> {
  let timer = 0;
  const ended = (all: HTMLImageElement[]) => Promise.all(all.map(im => im.complete ? null
    : new Promise(done => { im.addEventListener('load', done); im.addEventListener('error', done); })));
  const all = Array.from(d.images), remote = all.filter(im => !/^(data|blob):/i.test(im.src));
  const own = ended(all.filter(im => !remote.includes(im)));
  await Promise.race([
    ended(remote),
    new Promise(done => { timer = window.setTimeout(done, Math.max(500, by - Date.now())); }),
  ]);
  clearTimeout(timer);
  for (const im of remote) if (!im.complete) im.removeAttribute('src');
  await own;
}

/** A dialog is on its way: asked for again, there would be two. */
let preparing = false;

/**
 * Open the print dialog on the paginated document.
 *
 * A hidden same-origin iframe rather than a popup: a popup is blocked without a
 * user gesture and lands in a window the user then has to close, and printing
 * the CURRENT document is not an option — the editor's DOM is one continuous
 * flow with decorations in an overlay, so it would print as one enormous page
 * with the notes in the margin.
 *
 * `failed` hears of anything that goes wrong, now or later: no dialog and no
 * word is what a person used to get.
 *
 * With `sizeOf` nothing is printed: the filled document is returned as HTML (it
 * is '' otherwise), at once. Pictures have not loaded by then, so it is asked how large each is.
 */
export function printDocument(doc: TypeDoc, metrics: Metrics, opts: PrintOptions, failed: ((e: unknown) => void) | null,
                              sizeOf?: (blockId: string) => { w: number; h: number } | null): string {
  if (preparing && !sizeOf) return '';
  const frame = document.createElement('iframe');
  const fail = (e: unknown) => { if (!sizeOf) preparing = false; frame.remove(); if (!failed) throw e; console.error(e); failed(e); };
  try {
    const html = buildPrintDocument(doc, metrics, opts);
    frame.setAttribute('data-bento-transient', '');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;border:0';
    document.body.appendChild(frame);
    const win = frame.contentWindow!, d = win.document;
    d.open();
    d.write(html);
    d.close();
    if (sizeOf) {
      const sized = Array.from(d.images).filter(im => {
        const s = im.naturalWidth ? null : sizeOf(im.closest<HTMLElement>('[data-id]')?.dataset.id ?? '');
        if (s) { im.setAttribute('width', String(s.w)); im.setAttribute('height', String(s.h)); }
        return !!s;
      });
      fillPages(d)();
      if (sized.length) for (const im of d.images) { im.removeAttribute('width'); im.removeAttribute('height'); }
      const out = `<!doctype html>\n${d.documentElement.outerHTML}`;
      frame.remove();
      return out;
    }
    const go = async () => {
      const by = Date.now() + PATIENCE;
      await pictures(d, by);
      // Optical margin alignment, in the printed document — not in
      // buildPrintDocument, which stays a pure string function. The pass runs
      // on the one flow, and the pages are copied from it. The offsets are
      // relative positioning, so the page windows still frame exactly the lines
      // the editor's pagination chose.
      if (opticalOn(doc)) applyOptical(d.querySelector<HTMLElement>('.t-body')!, true);
      const place = fillPages(d);
      await pictures(d, by);
      place();
      preparing = false;
      win.focus();
      win.print();
      // leave it a moment: removing the frame during print cancels the job in
      // some engines
      setTimeout(() => frame.remove(), 1000);
    };
    // not on the frame's load event: one picture that never comes would hold it back for ever
    preparing = true;
    setTimeout(() => void go().catch(fail), 60);
  } catch (e) { fail(e); }
  return '';
}
