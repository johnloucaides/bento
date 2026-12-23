// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Inline-html sanitizer + canonicalizer for block content.
//
// A block's `html` is INLINE ONLY. Block structure is `Block.type`, and the
// renderer emits the semantic tag — so a `<p>` or `<div>` inside a block's html
// is always a mistake, either a paste that smuggled structure in or a browser
// that inserted one during editing.
//
// This is a fork of slides' sanitizer, not a parameterisation, because the
// policies differ in BOTH directions: spaces must reject DIV/P (slides permits
// them) and spaces adds the suite's first attribute allowlist.

import { canonicalMarks, keepClasses } from './marks.ts'

/** Inline tags a block may contain. Nothing here can carry block structure. */
const ALLOWED = new Set([
  'B', 'I', 'U', 'S', 'EM', 'STRONG', 'CODE', 'BR', 'SPAN', 'MARK', 'SUB', 'SUP', 'A',
])

/**
 * The href test. One of the format's TWO attributes — the other is a palette
 * `class` on SPAN/MARK, whose pattern lives in marks.ts (CLASS_OK).
 *
 * MATCHED AGAINST `getAttribute('href')`, NEVER the `.href` IDL property.
 *
 * `.href` returns the RESOLVED ABSOLUTE url, so from file:// the stored
 * `#p/abc` reads back as `file:///…/space.html#p/abc` and fails this test —
 * stripping every internal link — while on a static host it becomes
 * `https://…#p/abc` and passes. Measured. The bug would be invisible in the
 * environment an author develops in and total in the two environments the
 * format exists for (file://, and bento/home on iOS).
 *
 * `#p/` is an intra-space page link. There is deliberately no second fragment
 * form: an undefined entry in this list is a one-way data hazard, because an
 * href written under a permissive build gets STRIPPED by a stricter later one,
 * silently, on the next edit that touches the block.
 */
const HREF_OK = /^(https?:|mailto:|#p\/)/i

/**
 * The OUTWARD half of HREF_OK, for an href that is not inline html.
 *
 * A link card's `url` is a block FIELD, so it never passes through
 * sanitizeInline — and a block field out of a mailed file is exactly as
 * untrusted as an attribute in one. Returns the url to use, or '' for anything
 * that is not an outward link, so the caller's test is "did I get a string
 * back" rather than a boolean it can forget to act on.
 *
 * ALLOWLIST, and on the RAW string, for both of sanitizeInline's reasons. A
 * blocklist of `javascript:` loses to the parser's own leniency: `ja&#9;vascript:x`
 * and ` javascript:x` are both `javascript:` by the time an href is followed,
 * because the URL parser strips tabs, newlines and leading whitespace from a
 * scheme. Neither one starts with `https:`, so both fail this test — an
 * allowlist fails CLOSED against a normalisation nobody has thought of yet.
 *
 * `#p/` is deliberately NOT here. An internal page link is a pagelink block,
 * which is a different type with a different renderer; letting a link card hold
 * one would be a second way to say the same thing, differing only in which of
 * the two a future build fixes a bug in.
 */
export function externalHref(raw: unknown): string {
  const url = typeof raw === 'string' ? raw.trim() : ''
  return /^(https?:|mailto:)/i.test(url) ? url : ''
}

/**
 * Tags whose CONTENT should survive when the tag itself is dropped.
 *
 * Exported because validate() tells an agent which block-level tags get
 * unwrapped out of inline html. A second copy of this list would go stale the
 * first time this one changes, and validate() would then advise an agent to
 * "fix" markup that is actually fine — or stay silent about markup that is not.
 */
export const UNWRAP = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE',
  'TABLE', 'CAPTION', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'DL', 'DT', 'DD', 'MAIN', 'HEADER', 'FOOTER',
  'NAV', 'ASIDE', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'DETAILS', 'SUMMARY', 'CENTER', 'FIELDSET', 'LEGEND',
  // these sit INSIDE a line, so no gap is owed where they were (RUNS_ON)
  'FONT', 'SMALL', 'BIG', 'KBD', 'SAMP', 'VAR', 'TT', 'ABBR', 'ACRONYM', 'CITE', 'Q', 'DFN', 'TIME', 'DATA', 'LABEL',
  'INS', 'BDI', 'BDO', 'NOBR',
])
const RUNS_ON = new Set([...UNWRAP].slice([...UNWRAP].indexOf('FONT')))
/** The tags that end a line of text: a paste starts a new block at each (paste.ts). */
export const BLOCK_TAGS = new Set([...UNWRAP].filter((tag) => !RUNS_ON.has(tag)))
/** Other spellings of `<s>`. Unwrapped, struck-out words would read as live ones. */
const STRUCK = new Set(['DEL', 'STRIKE'])
/** Does the line of text run on through this tag? Find (findreplace.ts) asks,
 *  so what it matches across is what the sanitizer leaves joined. */
export const joinsLine = (tag: string): boolean =>
  (ALLOWED.has(tag) && tag !== 'BR') || RUNS_ON.has(tag) || STRUCK.has(tag) || /[-:]/.test(tag)

/**
 * Parse untrusted html into an INERT document, and never into a live element.
 *
 * `document.createElement('div').innerHTML = hostile` looks safe because the
 * div is detached. It is not: the elements it creates belong to the live
 * document, so their resources LOAD. `<img src="404" onerror="…">` runs its
 * handler from a div that was never inserted anywhere.
 *
 * Measured in the browser, 2026-08-03: detached div FIRES; `DOMParser`,
 * `<template>` and `createHTMLDocument` do not, and the markup survives intact
 * for cleaning either way.
 *
 * That made the sanitizer its own vector — it has to parse hostile markup
 * before it can strip it, so the payload ran BEFORE the strip, at render time,
 * on opening a space someone sent you. Every entry point for untrusted html
 * goes through here, which is why it is exported: `render.ts` needs it too.
 *
 * NO `<form>` COMES OUT OF IT, AND THE BODY IS THE REAL ONE. A form and a
 * document answer to the NAMES of what is in them: with `<input name=childNodes>`
 * in a form, `form.childNodes` is that input, so a walk cleans the input and
 * never sees the `<img onerror>` beside it; with `<form name=body>`,
 * `document.body` is the form (by the standard; Chromium spares a document
 * nobody is looking at). So the body is read by the prototype's getter, and
 * where there is a form, what comes back is a COPY with a `<div>` in its place,
 * read with calls no name can stand in for. Every other element's properties
 * are its own.
 *
 * A copy, one node at a time from the top, and not the forms' contents moved:
 * forms nest (`<form><div></form>` over and over), and a move costs the whole
 * of what is moved, so 36 KB of them held the page for a minute.
 *
 * WHITE SPACE AT THE START is dropped by a document's parser, as it comes before
 * the body. `code` puts it back: there it is the first line's indent and the blank
 * lines above. Not elsewhere, where it is not drawn but the caret would stand
 * behind it, and Backspace would not join the block to the one above.
 */
export function inertBody(html: string, code = false): HTMLElement {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = Object.getOwnPropertyDescriptor(Document.prototype, 'body')!.get!.call(doc) as HTMLElement
  const lead = code && /^[ \t\n\f\r]+/.exec(html)
  if (lead) body.prepend(lead[0].replace(/\r\n?/g, '\n'))
  if (!body.querySelector('form')) return body
  const out = make(doc, 'body')
  // a list that grows, not recursion: badly closed marks nest without limit
  const todo: Array<[Node, Node]> = [[body, out]]
  for (const [from, to] of todo) {
    for (const child of childrenOf(from)) {
      // (a form in `<math>` is not one that names can shadow, and goes the same way)
      const form = child instanceof HTMLFormElement || child.nodeName.toLowerCase() === 'form'
      const twin = form ? make(doc, 'div') : child.cloneNode(false)
      to.appendChild(twin)
      todo.push([child, twin])
    }
  }
  return out
}

/** `createElement`, whatever the document's own names say (inertBody). */
const make = (doc: Document, tag: string): HTMLElement => Document.prototype.createElement.call(doc, tag)
/** `childNodes`, whatever the form's own names say. */
const childrenOf = (node: Node): NodeListOf<ChildNode> =>
  Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')!.get!.call(node) as NodeListOf<ChildNode>

/**
 * Inline html holding nothing but the allowlist.
 *
 * Structure-carrying tags are UNWRAPPED (their text survives) rather than
 * deleted — losing a paragraph's words because it arrived wrapped in a `<p>`
 * would be the worst possible reading of "inline only".
 *
 * BUILT, NOT CUT DOWN: every element in the result is made here, by name, and
 * given only the attributes named here. Nothing parsed is carried over but
 * text. It is also one pass, whatever the nesting: unwrapping in place moved
 * the same nodes once per level, and looked for a neighbour from each of them.
 */
export function sanitizeInline(html: string, code = false): string {
  if (typeof document === 'undefined') return stripAllTags(html)
  const body = inertBody(html, code)
  const doc = body.ownerDocument
  const host = make(doc, 'div')

  // A block boundary inside inline content becomes a space, not a join, on BOTH
  // sides: "a<p>b</p>c" must not become "ab c". Whether one is owed is known at
  // the next text, however many tags and comments come between, so the place
  // is held by an empty text node until then.
  let before = ''
  let gap = null as Text | null
  const edge = (to: HTMLElement) => {
    if (gap || !/\S/.test(before)) return
    to.append('')
    gap = to.lastChild as Text
  }

  // the elements being read, innermost last, and where the words of each go
  const open: Array<{ kids: Iterator<ChildNode>; to: HTMLElement; block: boolean }> = []
  const enter = (node: Node, to: HTMLElement, block = false) => { open.push({ kids: childrenOf(node).values(), to, block }) }
  enter(body, host)
  while (open.length) {
    const { kids, to, block: ends } = open[open.length - 1]
    const into = (tag: string): HTMLElement => { const el = make(doc, tag); to.append(el); return el }
    const { value: child, done } = kids.next()
    if (done) {
      open.pop()
      if (ends) edge(to)
      continue
    }
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.nodeValue ?? ''
      if (!text) continue
      if (gap && !/^\s/.test(text)) gap.data = ' '
      gap = null
      before = text[text.length - 1]
      to.append(text)
      continue
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as HTMLElement
    const tag = el.tagName

    if (!ALLOWED.has(tag)) {
      const block = BLOCK_TAGS.has(tag)
      if (block) edge(to)
      if (STRUCK.has(tag)) enter(el, into('s'))
      // (`<o:p>`, `<my-thing>`: a name nobody defined is a wrapper round words)
      else if (UNWRAP.has(tag) || /[-:]/.test(tag)) enter(el, to, block)
      continue
    }

    if (tag === 'A') {
      const href = el.getAttribute('href')
      // an <a> without an href we keep is not a link — unwrap it
      if (!href || !HREF_OK.test(href)) { enter(el, to); continue }
      const a = into(tag)
      a.setAttribute('href', href)
      // external links open away from the document; internal ones must not
      if (!href.startsWith('#')) { a.setAttribute('rel', 'noopener noreferrer'); a.setAttribute('target', '_blank') }
      enter(el, a)
      continue
    }
    if (tag === 'BR') { before = ''; gap = null }
    const kept = into(tag)
    // THE SECOND ATTRIBUTE THIS FORMAT HAS: a palette class on SPAN or
    // MARK, and only a name matching CLASS_OK (marks.ts). Filtered per
    // TOKEN, so `class="sp-fg-red onclick-bait"` keeps the first and drops
    // the second rather than failing whole and losing the colour.
    //
    // A CLASS, NOT A `style`. A style attribute would make this function a
    // CSS parser — and CSS is a language with `url()` in it — while a class
    // name can only ever select a rule in OUR stylesheet or select nothing.
    if (tag === 'SPAN' || tag === 'MARK') {
      const names = keepClasses(el.getAttribute('class') ?? '')
      if (names) kept.setAttribute('class', names)
    }
    enter(el, kept)
  }
  return host.innerHTML
}

/** No-DOM fallback (node tooling): drop every tag, keep the words. */
function stripAllTags(html: string): string {
  return html
    .replace(/<(p|div|br|li|h[1-6]|blockquote|pre)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Canonical form, run at typing-run close (never mid-run — it would move the
 * caret).
 *
 * MUST BE IDEMPOTENT. A future materialize → DOM → re-serialize round trip
 * runs this again, and a canonicalizer that keeps changing its own output
 * would re-trip text merging on every keystroke.
 */
export function canonicalize(html: string): string {
  // TWO STAGES, and only the first one needs a browser. sanitizeInline decides
  // what is ALLOWED to be here (a DOM question — it has to parse hostile markup
  // inertly to answer it); canonicalMarks decides what SHAPE the allowed marks
  // take, which is a string question and therefore one a rig can test.
  //
  // This used to be a fixed-point loop of `</b><b>` → `''` string replacements.
  // It coalesced adjacent runs and dropped empty ones, and it could do nothing
  // at all about §2.3's other half — nesting order — because "is this <i>
  // inside or outside that <b>" is not a question a replaceAll can ask. So
  // `<b><i>x</i></b>` and `<i><b>x</b></i>` were both canonical, which makes
  // every diff and every CRDT merge of the same visible text a conflict.
  return canonicalMarks(sanitizeInline(html))
}

/** Plain text of a block, for search and for markdown export. */
export function textOf(html: string | undefined): string {
  if (!html) return ''
  if (typeof document === 'undefined') return stripAllTags(html)
  return inertBody(html).textContent ?? ''
}

/** Escape for safe insertion as text. */
export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * A `code` block's text, as `Block.html` stores it.
 *
 * `&`, `<`, `>` and NOTHING ELSE — exactly what an html serializer emits for a
 * text node, which is what `code.innerHTML` produced before syntax colouring
 * made that read unusable (the host now holds `<span>`s). So a code block typed
 * today serializes byte-identically to one typed before highlighting existed,
 * and `render.ts`'s `textFromHtml` decodes both.
 *
 * `esc()` above escapes `"` as well, correctly, because it writes ATTRIBUTE
 * values. Doing that here would not round-trip: the parser hands back a bare
 * quote, so the next save would differ from the last for no reason, forever.
 */
export const escText = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
