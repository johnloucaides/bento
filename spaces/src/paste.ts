// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What is on the clipboard, as BLOCKS.
//
// A block's html is inline only, so a paste of three lines, a list or a table
// has nowhere to go inside one. The browser put it there anyway, as `<div>`s
// and `<table>`s in the block's host, and the sanitizer took them out again at
// blur: the lines ran together and the table vanished. Structure is Block.type,
// so structure on the clipboard becomes blocks here, before the browser sees it.
//
// Markdown goes through the importer (markdown.ts parseNote), so a pasted note
// and an imported one read the same way. Html is read out of an INERT parse,
// and every text it yields goes through `canonicalize`, the app's one gate.

import { type Block, type Blanks, uid, writeTable, evenRows, widest, tableFallbackHtml, TABLE_MAX_BLANKS } from './model.ts'
import { parseNote, resolveWikilinks, resolvePageLinks } from './markdown.ts'
import { linkEmbeds } from './embed.ts'
import { BLOCK_TAGS, canonicalize, escText, inertBody } from './sanitize.ts'

const mk = (type: string, extra: Partial<Block> = {}): Block => ({ id: uid('b'), type, html: '', ...extra })

/** Is this one line of words, which belongs IN the text it is pasted into? */
export const isOneLine = (blocks: Block[]): boolean =>
  blocks.length === 1 && !['table', 'code', 'image', 'divider'].includes(blocks[0].type)
  && !/<br\b/i.test(blocks[0].html ?? '')

/** Blocks as one run of inline html, for a host that cannot hold blocks: a
 *  table cell, a footnote. Lines stay lines. */
export const asInline = (blocks: Block[]): string => blocks.map((b) =>
  b.type === 'table' ? tableFallbackHtml(b.rows as string[][])
    : b.type === 'code' ? (b.html ?? '').replace(/\n/g, '<br>')
      : b.type === 'image' ? imageText(b)
        : b.html ?? '').filter(Boolean).join('<br>')

/** A picture where only words fit: its description, linked when it is on the web. */
const imageText = (b: Block): string => {
  const src = String(b.src ?? '')
  const web = /^https?:/i.test(src)
  const words = escText(String(b.alt ?? '') || (web ? src : ''))
  return web ? canonicalize(`<a href="${src.replace(/"/g, '%22')}">${words}</a>`) : words
}

/** One grid of cells as a table block. */
function tableBlock(rows: string[][], header: boolean, blanks?: Blanks): Block {
  const w = widest(rows)
  const b = mk('table')
  writeTable(b, {
    rows: evenRows(rows, w, blanks),
    cols: Array<number>(w).fill(1), colAlign: Array<string>(w).fill(''), header,
  })
  return b
}

interface Cell { text: string; across: number; down: number }

/**
 * Cells at the columns their `colspan`s and `rowspan`s put them in, with blanks
 * for what a span covers. Only up to a row's last own cell, so a rule drawn
 * with `colspan=1000` across three columns leaves three.
 *
 * A SPAN IS A NUMBER THE PAGE CHOSE, and 20 KB of them is half a million blanks
 * by a thousand rows. Where the blanks far outnumber the cells the spans are
 * not believed, and each row is its own cells side by side: every word is there.
 * The blanks are the whole paste's (`left`), and a table that asks for too many
 * costs half of them, or thousands of such tables would each be tried in full.
 */
function placeCells(grid: Cell[][], left: Blanks): string[][] {
  let blanks = 0
  /** the first row no `rowspan` above covers, by column */
  const free: number[] = []
  const rows: string[][] = []
  for (const [y, cells] of grid.entries()) {
    const row: string[] = []
    let at = 0
    for (const { text, across, down } of cells) {
      while (free[at] > y) at++
      blanks += at - row.length + (down > 1 ? across : 0)
      if (blanks > left.left) {
        left.left >>= 1
        return grid.map((r) => r.map((c) => c.text))
      }
      while (row.length < at) row.push('')
      row.push(text)
      if (down > 1) for (let k = 0; k < across; k++) free[at + k] = y + down
      at += across
    }
    rows.push(row)
  }
  left.left -= blanks
  return rows
}

// ---- plain text --------------------------------------------------------------

/** A line that starts the way a markdown block does… */
const MD_LINE = /^ {0,8}(?:#{1,6}\s+\S|`{3}|~{3}|>\s|[-*+]\s+\S|\d{1,9}[.)]\s+\S)/m
/** …which code, logs and plain notes do too. What only markdown writes: a pipe
 *  table's rule row, a fence that closes, a link, or words in `**` pairs. */
const MD_TABLE = /^(?=.*-{3}) *\|?(?: *:?-+:? *\|)+(?: *:?-+:? *)?$/m
const MD_SURE = /^ {0,8}(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*\n)? {0,8}\1 *$|\[[^\]\n]+\]\((?:https?:|mailto:)[^)\s]+\)|(?:^|[\s(>])\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*(?![\w*])/m

/** Text as html that keeps its spacing: the browser's own spelling, a no-break
 *  space for every space but the last of a run. */
const spaced = (line: string): string =>
  escText(line.replace(/\t/g, '    ').trimEnd().replace(/^ | (?= )/g, '\u00a0'))

/**
 * Lines as blocks, reading only how each one STARTS: a bullet, a number, a
 * to-do, a heading, a quote. The rest of a line is its text, every character as
 * it was, because one line starting with `# ` or `- ` does not say that the
 * `__init__` and `C:\\_tmp` on the others are markup.
 */
function blocksFromLines(lines: string[]): Block[] {
  const out: Block[] = []
  /** open list items, innermost last, and the number each level has reached */
  let open: Array<{ indent: number; id: string }> = []
  let count = new Map<string, number>()
  for (const raw of lines) {
    const line = raw.replace(/\t/g, '    ')
    const [, gap, mark, rest] = /^( *)(?:(#{1,6}|>|[-*+]|\d{1,9}[.)])\s+(?=\S))?(.*)$/.exec(line)!
    const kind = !mark ? 'p' : mark[0] === '#' ? `h${Math.min(mark.length, 3)}` : mark === '>' ? 'quote' : /\d/.test(mark) ? 'number' : 'bullet'
    if (kind === 'bullet' || kind === 'number') {
      const under = open.filter((o) => o.indent < gap.length)
      const parent = under[under.length - 1]?.id ?? ''
      const n = (count.get(parent) ?? 0) + 1
      // numbered by its place, so only where it would be drawn as itself
      if (kind === 'bullet' || parseInt(mark, 10) === 1 || parseInt(mark, 10) === n) {
        const todo = kind === 'bullet' ? /^\[([ xX])\]\s+(?=\S)(.*)$/.exec(rest) : null
        const b = mk(todo ? 'todo' : kind, { html: spaced(todo ? todo[2] : rest), ...(todo ? { done: todo[1] !== ' ' } : {}), ...(parent ? { parent } : {}) })
        out.push(b)
        open = [...under, { indent: gap.length, id: b.id }]
        if (kind === 'number') count.set(parent, n)
        else count.delete(parent)
        continue
      }
    }
    open = []
    count = new Map()
    const last = out[out.length - 1]
    if (kind === 'quote' && last?.type === 'quote') last.html += `<br>${spaced(rest)}`
    else if (kind === 'p' || kind === 'number') out.push(mk('p', { html: spaced(line) }))
    else out.push(mk(kind, { html: spaced(rest) }))
  }
  return out
}

/**
 * Plain text as blocks: a table when every line has the same number of tabs
 * (what a spreadsheet puts here), through the importer when it is certainly
 * markdown, else line by line.
 */
export function blocksFromText(text: string, resolve: (title: string) => string | undefined = () => undefined): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').split('\n').filter((l) => l.trim())
  if (lines.length < 2) return lines.map((l) => mk('p', { html: spaced(l) }))
  const grid = lines.map((l) => l.split('\t'))
  if (grid[0].length > 1 && grid.every((r) => r.length === grid[0].length)) {
    return [tableBlock(grid.map((r) => r.map((c) => escText(c.trim()))), false)]
  }
  if (!MD_TABLE.test(text) && !(MD_LINE.test(text) && MD_SURE.test(text))) return blocksFromLines(lines)

  const { blocks, images } = parseNote(text, '', { fragment: true })
  // a relative path names a file nobody handed over: say where it pointed
  for (const { block, ref } of images) {
    block.type = 'p'
    block.html = escText([block.alt, ref].filter(Boolean).join(' '))
    delete block.src
    delete block.alt
  }
  // `[[Title]]`, by the pages this space has
  const lookup = (title: string) => resolve(title.trim())
  resolvePageLinks(blocks, lookup)
  for (const b of blocks) {
    if (b.html && b.type !== 'code') b.html = canonicalize(resolveWikilinks(b.html, lookup).html)
    if (b.type === 'table') {
      writeTable(b, {
        rows: (b.rows as string[][]).map((r) => r.map((c) => canonicalize(resolveWikilinks(c, lookup).html))),
        cols: (b.cols as number[] | undefined) ?? [], colAlign: (b.colAlign as string[] | undefined) ?? [], header: b.header !== false,
      })
    }
  }
  linkEmbeds([{ id: '', title: '', blocks }])
  return blocks
}

// ---- html --------------------------------------------------------------------

/** Never text on a page, whatever is inside them. */
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'TITLE', 'META', 'LINK', 'HEAD', 'SVG', 'IFRAME',
  'OBJECT', 'VIDEO', 'AUDIO', 'CANVAS', 'SELECT', 'TEXTAREA', 'COL', 'COLGROUP', 'INPUT', 'BUTTON'])
const BLOCKS = [...BLOCK_TAGS, 'IMG', 'HR'].join(',').toLowerCase()

/** The elements with a block somewhere in them, which are walked into rather
 *  than kept as a mark. Found once: asked of each element in turn, marks inside
 *  marks would each read all that is inside them. */
function holdersOf(root: HTMLElement): Set<Element> {
  const out = new Set<Element>()
  for (const b of root.querySelectorAll(BLOCKS)) {
    for (let p = b.parentElement; p && p !== root && !out.has(p); p = p.parentElement) out.add(p)
  }
  return out
}

interface Ctx {
  /** what a line of text becomes */
  type: string
  parent?: string
  /** the list item or quote its lines are added to, instead of new blocks */
  into?: Block
  /** a link around whole paragraphs */
  href?: string
}

/** The text of a `<pre>`, whose lines may be `<br>`s. */
function preText(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement
  for (const br of [...copy.querySelectorAll('br')]) br.replaceWith('\n')
  return (copy.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '')
}

/** Html as blocks. Unsafe markup never reaches one: each text is canonicalized. */
export function blocksFromHtml(html: string): Block[] {
  const body = inertBody(html)
  const blanks = { left: Math.max(TABLE_MAX_BLANKS, body.querySelectorAll('td,th').length * 4) }
  return readNode(body, { type: 'p' }, blanks)
}

function readNode(root: HTMLElement, start: Ctx, blanks: Blanks): Block[] {
  const out: Block[] = []
  const holders = holdersOf(root)
  let run = ''

  const flush = (ctx: Ctx): void => {
    const held = run
    run = ''
    // a blank line between `<br>`s is a paragraph break
    for (const piece of held.replace(/[ \t\r\n]+/g, ' ').split(/(?:<br\b[^>]*> ?){2,}/i)) {
      const words = piece.replace(/^(?: |<br\b[^>]*>)+|(?: |<br\b[^>]*>)+$/gi, '')
      let clean = canonicalize(ctx.href && words ? `<a href="${ctx.href}">${words}</a>` : words)
      clean = clean.replace(/^(?: |<br>)+|(?: |<br>)+$/g, '')
      if (!clean.replace(/<[^>]*>|&nbsp;|\s/g, '')) continue
      if (ctx.into) ctx.into.html = ctx.into.html ? `${ctx.into.html}<br>${clean}` : clean
      else {
        const b = mk(ctx.type, { html: clean, ...(ctx.parent ? { parent: ctx.parent } : {}) })
        out.push(b)
        if (ctx.type === 'quote') ctx.into = b
      }
    }
  }
  const add = (b: Block, ctx: Ctx): Block => {
    if (ctx.parent) b.parent = ctx.parent
    out.push(b)
    // the quote's next line comes after this, so it is a new quote
    if (ctx.type === 'quote') ctx.into = undefined
    return b
  }

  const list = (el: HTMLElement, ctx: Ctx): void => {
    let last: Block | undefined
    for (const li of [...el.children] as HTMLElement[]) {
      // Google Docs nests a list beside its item rather than inside it
      if (li.tagName === 'UL' || li.tagName === 'OL') { list(li, { type: 'p', parent: last?.id ?? ctx.parent }); continue }
      if (li.tagName !== 'LI') { walk(li, { type: 'p', parent: ctx.parent }); flush({ type: 'p', parent: ctx.parent }); continue }
      // (looked for among the first two levels, not by a query: that reads all of
      // a list's lists again from each level of them)
      const box = [...li.children].flatMap((x) => (/^(?:P|LABEL|SPAN)$/.test(x.tagName) ? [x, ...x.children] : [x]))
        .find((x) => x.matches('input[type=checkbox]'))
      const tick = box ? box.hasAttribute('checked') : li.getAttribute('role') === 'checkbox' ? li.getAttribute('aria-checked') === 'true' : null
      last = add(tick === null ? mk(el.tagName === 'OL' ? 'number' : 'bullet') : mk('todo', { done: tick }), { type: 'p', parent: ctx.parent })
      const inside: Ctx = { type: 'p', into: last, parent: last.id }
      walk(li, inside)
      flush(inside)
    }
  }

  const table = (el: HTMLTableElement, ctx: Ctx): void => {
    const trs = [...el.rows]
    const cells = trs.flatMap((tr) => [...tr.cells])
    // a table round other tables, or round one cell, is page layout
    if (cells.length < 2 || el.querySelector('table')) {
      for (const td of cells) { walk(td, ctx); flush(ctx) }
      return
    }
    if (el.caption) { walk(el.caption, ctx); flush(ctx) }
    const rows = placeCells(trs.map((tr) => [...tr.cells].map((td) => ({
      text: td.childElementCount ? asInline(readNode(td, { type: 'p' }, blanks)) : escText((td.textContent ?? '').replace(/[ \t\r\n]+/g, ' ').trim()),
      across: Math.min(Math.max(td.colSpan, 1), 1000),
      down: Math.min(Math.max(td.rowSpan, 1), 65534),
    }))), blanks)
    if (!rows.some((r) => r.some(Boolean))) return
    const first = trs[0]
    const headed = first.parentElement?.tagName === 'THEAD' || [...first.cells].every((c) => c.tagName === 'TH')
    add(tableBlock(rows, headed, blanks), ctx)
  }

  const walk = (node: Node, ctx: Ctx): void => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) { run += escText(child.textContent ?? ''); continue }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const el = child as HTMLElement
      const tag = el.tagName.toUpperCase()
      if (SKIP.has(tag) || el.hidden || el.style?.display === 'none') continue
      if (tag === 'BR') { run += '<br>'; continue }
      if (tag === 'HR') { flush(ctx); add(mk('divider'), ctx); continue }
      if (tag === 'IMG') {
        const src = el.getAttribute('src') ?? ''
        const alt = el.getAttribute('alt') ?? ''
        const size = Number(el.getAttribute('width')) || Number(el.getAttribute('height')) || Infinity
        // an emoji drawn as a picture is a character; a 1px one is a tracker
        if (size <= 32 || !/^(?:https?:|data:image\/(?:png|jpeg|gif|webp|avif);base64,)/i.test(src)) { run += escText(alt); continue }
        flush(ctx)
        add(mk('image', { src, ...(alt ? { alt } : {}) }), ctx)
        continue
      }
      if (!BLOCK_TAGS.has(tag)) {
        // a mark is kept whole; a wrapper round blocks (`<b>` round a whole
        // Google Docs clipboard, a linked card) is walked into
        if (!holders.has(el)) { run += el.outerHTML; continue }
        const href = tag === 'A' ? el.getAttribute('href') : null
        if (href === null) walk(el, ctx)
        else { flush(ctx); const c = { ...ctx, href: href.replace(/"/g, '%22') }; walk(el, c); flush(c) }
        continue
      }
      flush(ctx)
      if (tag === 'UL' || tag === 'OL') list(el, { type: 'p', parent: ctx.parent })
      else if (tag === 'TABLE') table(el as HTMLTableElement, ctx)
      else if (tag === 'PRE') {
        const lang = /(?:^|\s)(?:language|lang|highlight-source)-([\w+#-]+)/.exec(`${el.className} ${el.querySelector('code')?.className ?? ''}`)?.[1]
        add(mk('code', { html: escText(preText(el)), ...(lang ? { lang } : {}) }), ctx)
      } else {
        const h = /^H([1-6])$/.exec(tag)
        const inner: Ctx = ctx.into && ctx.type !== 'quote' ? ctx
          : h ? { ...ctx, into: undefined, type: `h${Math.min(Number(h[1]), 3)}` }
            : tag === 'BLOCKQUOTE' ? { ...ctx, into: undefined, type: 'quote' } : ctx
        walk(el, inner)
        flush(inner)
        // a heading inside a quote: the quote's next line comes after it
        if (inner !== ctx && ctx.type === 'quote') ctx.into = undefined
      }
    }
  }
  walk(root, start)
  flush(start)
  return out
}
