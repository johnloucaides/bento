// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/**
 * Edits over a long selection, in a box or cell open for editing.
 *
 * The browser lays the whole box out again for every node such an edit removes
 * or moves, so its cost grows with the square of the lines: deleting 2,000 short
 * lines took 14 s, making them bold 40 s. Past BIG nodes the edit is done on a
 * COPY of the box, off the page, and the copy is swapped in: one layout.
 *
 * The browser's undo stack does not see a swap, nor what markdown.ts, typedlist.ts
 * and listindent.ts convert. So every state of the box is kept here as it goes by,
 * and from the first swap until the box closes ⌘Z and ⇧⌘Z step through these.
 * Before one they stay the browser's.
 *
 * Undo from a MENU reaches us only while the browser has a step of its own to
 * take back, so right after a swap it can do nothing: the keyboard does.
 *
 * Left to the browser: a heading or list over PART of a box, and one over text
 * that already holds lists it would have to take apart.
 */

/** Nodes in the selection past which the browser is not asked. */
const BIG = 300
const BLOCK = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'UL', 'OL'])
const BLOCKS = 'div,p,li,h1,h2,ul,ol'
/** What each inline command puts on, first, and what else it takes off. */
const INLINE: Record<string, string> = {
  bold: 'b,strong', italic: 'i,em', underline: 'u', strikeThrough: 's,strike', removeFormat: 'b,strong,i,em,u,s,strike,code,span',
}
const LISTS: Record<string, string> = { insertUnorderedList: 'ul', insertOrderedList: 'ol' }

/** States kept, as many as the browser keeps steps, and the characters they may hold in all. */
const KEPT = 1000
const KEPT_CHARS = 40_000_000
/** Edits that make one step while they follow one another at the caret. */
const RUNS = new Set(['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward'])

/** Where in the box: child numbers from the root down, then the offset in a text, or -1. */
type Point = number[]
interface State { html: string; sel: Point[] }
interface History {
  now: State; undo: State[]; redo: State[]
  run: string // the kind of edit the next one may join
  open: boolean // a swap the edit that follows at once belongs to
  own: boolean // ⌘Z is ours
}
const histories = new WeakMap<HTMLElement, History>()

const isBlock = (n: Node) => BLOCK.has(n.nodeName)

/** How many nodes end at `n`, as the box reads back from its html: neighbouring texts are one. */
function count(n: Node | null): number {
  let c = 0, inText = false
  for (; n; n = n.previousSibling) {
    if (!(n instanceof Text)) { c++; inText = false } else if (n.data) { if (!inText) c++; inText = true }
  }
  return c
}

function pointOf(root: HTMLElement, node: Node, off: number): Point {
  const at: Point = []
  if (node instanceof Text) {
    let p = node.previousSibling
    for (; p instanceof Text; p = p.previousSibling) off += p.length
    at.push(count(p), off)
    node = node.parentNode!
  } else at.push(count(node.childNodes[off - 1] ?? null), -1)
  for (; node !== root; node = node.parentNode!) at.unshift(count(node.previousSibling))
  return at
}

/** The selection in `root`, from its anchor to its focus. */
function points(root: HTMLElement): Point[] {
  const s = document.getSelection()
  if (!s?.anchorNode || !s.focusNode || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return []
  return [pointOf(root, s.anchorNode, s.anchorOffset), pointOf(root, s.focusNode, s.focusOffset)]
}

function find(root: HTMLElement, at: Point): [Node, number] {
  let n: Node = root
  for (const i of at.slice(0, -2)) n = n.childNodes[i] ?? n
  const [i, off] = at.slice(-2)
  const t = n.childNodes[i]
  return off >= 0 && t instanceof Text ? [t, Math.min(off, t.length)] : [n, Math.min(i, n.childNodes.length)]
}

function historyOf(root: HTMLElement): History {
  let h = histories.get(root)
  if (!h) histories.set(root, h = { now: { html: root.innerHTML, sel: points(root) }, undo: [], redo: [], run: '', open: false, own: false })
  return h
}

/** Keep the box as it is now, as a step of its own or as more of the last one. */
function note(root: HTMLElement, h: History, more = false): boolean {
  const html = root.innerHTML
  if (html === h.now.html) return false
  if (!more) {
    h.undo.push(h.now)
    let held = 0, i = h.undo.length
    while (i > 0 && h.undo.length - i < KEPT && (held += h.undo[i - 1].html.length) <= KEPT_CHARS) i--
    if (i === h.undo.length) i-- // the last step can always be taken back
    h.undo.splice(0, i)
  }
  h.now = { html, sel: points(root) }
  h.redo = []
  return true
}

function travel(root: HTMLElement, h: History, from: 'undo' | 'redo') {
  // markdown.ts or listindent.ts may have taken its own change back just before
  if (root.innerHTML === h.undo.at(-1)?.html) h.now = h.undo.pop()!
  else note(root, h)
  h.run = ''
  h.open = false
  const s = h[from].pop()
  if (!s) return
  h[from === 'undo' ? 'redo' : 'undo'].push(h.now)
  h.now = s
  still(root, () => { root.innerHTML = s.html })
  s.html = root.innerHTML // read back, some markup is spelled another way
  if (s.sel.length) document.getSelection()?.setBaseAndExtent(...find(root, s.sel[0]), ...find(root, s.sel[1]))
}

/** The selection, when it is inside `root` and spans more than BIG nodes. */
function bigRange(root: HTMLElement): Range | null {
  const s = document.getSelection()
  if (!s?.rangeCount || s.isCollapsed) return null
  const r = s.getRangeAt(0)
  if (!root.contains(r.commonAncestorContainer)) return null
  const walk = document.createTreeWalker(root)
  walk.currentNode = r.startContainer.childNodes[r.startOffset] ?? r.startContainer
  const last = r.endContainer.childNodes[r.endOffset] ?? r.endContainer
  let n = 0
  for (; n <= BIG && walk.currentNode !== last; n++) if (!walk.nextNode()) break
  return n > BIG ? r : null
}

/** Nothing outside `r` but a closing <br>: the selection is the whole box. */
function isAll(root: HTMLElement, r: Range): boolean {
  const rest = document.createRange()
  const brs = () => {
    const f = rest.cloneContents()
    return f.textContent!.replace(/\u200b/g, '') ? 9 : f.querySelectorAll('br').length
  }
  rest.selectNodeContents(root)
  rest.setEnd(r.startContainer, r.startOffset)
  if (brs()) return false
  rest.selectNodeContents(root)
  rest.setStart(r.endContainer, r.endOffset)
  return brs() < 2
}

/** A copy of the box, with `r` in it. A bare element, without `dir` (see `still`). */
function copyOf(root: HTMLElement, r: Range): { box: HTMLElement; range: Range } {
  const box = document.createElement('div')
  for (const n of root.childNodes) box.append(n.cloneNode(true))
  const twin = (n: Node): Node => {
    if (n === root) return box
    let i = 0
    for (let p = n.previousSibling; p; p = p.previousSibling) i++
    return twin(n.parentNode!).childNodes[i]
  }
  const range = document.createRange()
  range.setStart(twin(r.startContainer), r.startOffset)
  range.setEnd(twin(r.endContainer), r.endOffset)
  return { box, range }
}

/** Put the children of `box` in `root`, select what `range` marks there, and
 *  remember the step. */
function swap(root: HTMLElement, box: HTMLElement, range: Range, typed: boolean) {
  const ends = [range.startContainer, range.startOffset, range.endContainer, range.endOffset] as const
  const h = historyOf(root)
  note(root, h)
  h.now.sel = points(root)
  still(root, () => root.replaceChildren(...box.childNodes))
  const at = (n: Node) => (n === box ? root : n)
  document.getSelection()?.setBaseAndExtent(at(ends[0]), ends[1], at(ends[2]), ends[3])
  h.own = true
  h.run = ''
  h.open = typed
  if (!typed) note(root, h)
}

/** `dir="auto"` is worked out again for every node that comes or goes: do `fn` without it. */
function still(root: HTMLElement, fn: () => void) {
  const dir = root.getAttribute('dir')
  root.removeAttribute('dir')
  try { fn() } finally { if (dir !== null) root.setAttribute('dir', dir) }
}

/** Cutting through an element leaves an empty one behind. */
function sweep(box: ParentNode) {
  for (const el of box.querySelectorAll('b,strong,i,em,u,s,strike,code,span,a')) {
    if (el.childNodes.length < 2 && !el.textContent && !el.querySelector('br')) el.remove()
  }
}

/** Remove `r` from `box`. Null where the browser's way of joining the two ends is needed.
 *  Of a whole box the first line's block stays, and with `keep` its inline formatting:
 *  what is typed over a bold bullet is a bold bullet. */
function cut(box: HTMLElement, r: Range, all: boolean, keep: boolean): Range | null {
  const caret = document.createRange()
  if (all) {
    let n: Node = box
    while (n.firstChild) n = n.firstChild
    let left: Node = document.createElement('br')
    for (n = n.parentNode!; n !== box && box.contains(n); n = n.parentNode!) {
      if (n.nodeName === 'A' || !(keep || isBlock(n))) continue
      const shell = n.cloneNode(false)
      shell.appendChild(left)
      left = shell
    }
    box.replaceChildren(left)
    caret.setStart(box.querySelector('br')!.parentNode!, 0)
    return caret
  }
  const block = (n: Node) => { while (n !== box && !isBlock(n)) n = n.parentNode!; return n as HTMLElement }
  const first = block(r.startContainer), last = block(r.endContainer)
  if (last !== first && (last === box || last.contains(first) || last.querySelector(BLOCKS))) return null
  const mark = document.createComment('')
  const start = r.cloneRange()
  start.collapse(true)
  start.insertNode(mark) // `r` is live: its end follows a text node split here
  r.setStartAfter(mark)
  r.deleteContents()
  if (last !== first) {
    // the last line joins the first, and the blocks it leaves empty go
    const rest = document.createDocumentFragment()
    while (last.firstChild) rest.append(last.firstChild)
    let gone: HTMLElement = last
    while (gone.parentElement && gone.parentElement !== box && !gone.parentElement.contains(mark) && gone.parentElement.childNodes.length === 1) gone = gone.parentElement
    gone.remove()
    mark.after(rest)
  }
  // out of an inline element that has nothing else left
  for (let p = mark.parentElement!; p !== box && !isBlock(p) && !p.textContent && !p.querySelector('br'); p = mark.parentElement!) p.replaceWith(mark)
  for (const n of [mark.previousSibling, mark.nextSibling]) if (n instanceof Text && !n.data) n.remove()
  sweep(box)
  /** What stands next to the caret on its line. */
  const beside = (way: 'previousSibling' | 'nextSibling') => {
    let n: Node = mark
    while (!n[way] && n.parentNode !== box && !isBlock(n.parentNode!)) n = n.parentNode!
    return n[way]
  }
  const ends = (n: Node | null) => !n || n.nodeName === 'BR' || isBlock(n)
  const prev = beside('previousSibling'), next = beside('nextSibling')
  // an empty last line needs a <br> of its own to be there at all
  if (ends(prev) && ends(next) && next?.nodeName !== 'BR') mark.after(document.createElement('br'))
  // a space at the end of a line, or before another, is not drawn
  if (prev instanceof Text && ends(next) && prev.data.endsWith(' ')) prev.replaceData(prev.length - 1, 1, '\u00a0')
  if (next instanceof Text && (ends(prev) || (prev instanceof Text && prev.data.endsWith(' '))) && next.data.startsWith(' ')) next.replaceData(0, 1, '\u00a0')
  caret.setStartBefore(mark)
  caret.collapse(true)
  mark.remove()
  return caret
}

/**
 * Before the browser inserts something over a long selection: remove the
 * selection here. `typed`: something follows at once, and one ⌘Z takes both back. False when there is none; then nothing was done.
 */
export function clearBig(root: HTMLElement, typed = true, keep = false): boolean {
  const live = bigRange(root)
  if (!live) return false
  const all = isAll(root, live)
  const { box, range } = copyOf(root, live)
  const caret = cut(box, range, all, keep)
  if (!caret) return false
  swap(root, box, caret, typed)
  return true
}

/** execCommand('insertHTML') over whatever is selected in `root`. */
export function insertHtml(root: HTMLElement, html: string) {
  clearBig(root)
  still(root, () => document.execCommand('insertHTML', false, html))
}

function unwrap(el: Element) {
  while (el.firstChild) el.before(el.firstChild)
  el.remove()
}

/** Wrap each run of inline nodes in `at`, inside whatever blocks it holds. */
function wrapInline(at: Node, tag: string) {
  let w: HTMLElement | null = null
  for (const n of [...at.childNodes]) {
    if (isBlock(n)) { w = null; wrapInline(n, tag); continue }
    if (!w) { w = document.createElement(tag); at.insertBefore(w, n) }
    w.append(n)
  }
}

/** The lines of `at`, blocks taken apart and inline formatting kept. */
function linesOf(at: Node): DocumentFragment[] {
  const out = [document.createDocumentFragment()]
  let broken = false // a block ended: what comes next is on a new line
  for (const n of [...at.childNodes]) {
    if (broken) { out.push(document.createDocumentFragment()); broken = false }
    if (n.nodeName === 'BR') { out.push(document.createDocumentFragment()); continue }
    if (!(n instanceof Element) || (!isBlock(n) && !n.querySelector(`br,${BLOCKS}`))) { out.at(-1)!.append(n); continue }
    const inner = linesOf(n)
    if (isBlock(n) && out.at(-1)!.hasChildNodes()) out.push(document.createDocumentFragment())
    inner.forEach((l, i) => {
      if (i) out.push(document.createDocumentFragment())
      if (isBlock(n)) { out.at(-1)!.append(l); return }
      const w = n.cloneNode(false) as Element
      w.append(l)
      out.at(-1)!.append(w)
    })
    broken = isBlock(n)
  }
  if (out.length > 1 && !out.at(-1)!.hasChildNodes()) out.pop() // the <br> that ends the last line
  return out
}

/** Take what `r` marks out of `box`, splitting the inline elements it cuts through. */
function lift(box: HTMLElement, r: Range): { frag: DocumentFragment; at: Range } | null {
  const block = (n: Node) => { while (n !== box && !isBlock(n)) n = n.parentNode!; return n }
  const home = block(r.startContainer)
  if (block(r.endContainer) !== home) return null
  const top = (n: Node) => { while (n.parentNode !== home) n = n.parentNode!; return n }
  const mark = document.createComment('')
  if (r.endContainer !== home) {
    const tail = document.createRange()
    const t = top(r.endContainer)
    tail.setStart(r.endContainer, r.endOffset)
    tail.setEndAfter(t)
    const f = tail.extractContents()
    t.parentNode!.insertBefore(f, t.nextSibling)
    t.parentNode!.insertBefore(mark, t.nextSibling)
  } else home.insertBefore(mark, home.childNodes[r.endOffset] ?? null)
  r.setEndBefore(mark)
  if (r.startContainer !== home) {
    // out of the element it starts in: what is left before it stays there
    const t = top(r.startContainer)
    const f = r.extractContents()
    const at = document.createRange()
    at.setStartAfter(t)
    at.setEndBefore(mark)
    mark.remove()
    return { frag: f, at }
  }
  const frag = r.extractContents()
  mark.remove()
  return { frag, at: r }
}

/**
 * execCommand(name, value) over a long selection. False when there is none, or
 * when the browser has to do it; then nothing was done.
 */
export function formatBig(root: HTMLElement, name: string, value = ''): boolean {
  const live = bigRange(root)
  if (!live) return false
  const inline = INLINE[name], list = LISTS[name]
  if (!inline && !list && name !== 'formatBlock') return false
  const on = name !== 'removeFormat' && name !== 'formatBlock' && document.queryCommandState(name)
  const all = isAll(root, live)
  if (!all && !inline) return false
  const { box, range } = copyOf(root, live)
  let frag: DocumentFragment
  let at = document.createRange()
  if (all) {
    range.selectNodeContents(box)
    frag = range.extractContents()
    at.setStart(box, 0)
  } else {
    const lifted = lift(box, range)
    if (!lifted) return false
    ;({ frag, at } = lifted)
  }
  if (inline) {
    for (const el of frag.querySelectorAll(inline)) unwrap(el)
    if (!on && name !== 'removeFormat') wrapInline(frag, inline.split(',')[0])
  } else {
    if (frag.querySelector(list ? 'li li' : 'li')) return false
    const lines = linesOf(frag)
    const into = list ? (on ? null : document.createElement(list)) : document.createElement(value)
    const out = into ?? document.createDocumentFragment()
    lines.forEach((l, i) => {
      if (list && into) { const li = document.createElement('li'); li.append(l.hasChildNodes() ? l : document.createElement('br')); out.append(li); return }
      if (i) out.append(document.createElement('br'))
      out.append(l)
    })
    frag = document.createDocumentFragment()
    frag.append(out)
  }
  const first = frag.firstChild, last = frag.lastChild
  if (!first || !last) return false
  at.collapse(true)
  at.insertNode(frag)
  at.setStartBefore(first)
  at.setEndAfter(last)
  sweep(box)
  swap(root, box, at, false)
  return true
}

/** The handlers a box open for editing needs. ⌘Z and ⇧⌘Z come through `bigKey`. */
export function wireBigEdits(root: HTMLElement, signal: AbortSignal) {
  histories.delete(root)
  const h = historyOf(root)
  root.addEventListener('beforeinput', (ev) => {
    const kind = ev.inputType
    if (kind === 'historyUndo' || kind === 'historyRedo') { // from a menu
      if (h.own) { ev.preventDefault(); travel(root, h, kind === 'historyUndo' ? 'undo' : 'redo') }
      return
    }
    if (!h.open) {
      const at = points(root)
      // the text was converted, or the caret moved: a new step
      if (note(root, h) || (kind !== 'insertCompositionText' && JSON.stringify(at) !== JSON.stringify(h.now.sel))) h.run = ''
      h.now.sel = at
    }
    // a drag moves the text to a point in these very nodes: the browser's
    if (/^delete/.test(kind) ? kind === 'deleteByDrag' : !/^insert(Text|Paragraph|LineBreak)$/.test(kind)) return
    const typing = kind.startsWith('insert')
    if ((kind === 'insertText' && ev.data === null) || !clearBig(root, typing, kind === 'insertText' || kind === 'insertLineBreak')) return
    ev.preventDefault()
    ev.stopImmediatePropagation()
    if (typing) document.execCommand(kind, false, ev.data ?? undefined)
  }, { signal })
  // an input method's text cannot be held back: make room before it starts
  root.addEventListener('compositionstart', () => { h.run = ''; clearBig(root, true, true) }, { signal })
  root.addEventListener('input', (ev) => {
    const kind = (ev as InputEvent).inputType
    h.open = false
    if (/^history/.test(kind)) { // the browser's: a state gone by, or one after it
      const html = root.innerHTML
      const i = h.undo.map((s) => s.html).lastIndexOf(html)
      if (i < 0) note(root, h)
      else { h.now = h.undo[i]; h.undo.length = i }
      h.run = ''
      return
    }
    note(root, h, RUNS.has(kind) && kind === h.run)
    h.run = kind
  }, { signal })
}

/** What a key pressed with ⌘ or Ctrl asks for: ⌘Z, or ⇧⌘Z / Ctrl+Y. On a layout with
 *  no Latin letters `key` is the letter of that layout, so the place of the key counts. */
export function undoKey(ev: KeyboardEvent): 'undo' | 'redo' | null {
  const key = ev.key.length === 1 && ev.key > '\x7f' ? ev.code.replace(/^Key/, '').toLowerCase() : ev.key.toLowerCase()
  return key === 'z' ? (ev.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : null
}

/** Undo or redo by the keyboard. True when that was done here, not left to the browser. */
export function bigKey(root: HTMLElement, ev: KeyboardEvent): boolean {
  const way = undoKey(ev), h = histories.get(root)
  if (!h?.own || !way) return false
  travel(root, h, way)
  return true
}

/** The box or cell the selection is in, open for editing. */
export function editableOfSelection(): HTMLElement | null {
  const n = document.getSelection()?.anchorNode
  return (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[contenteditable="true"]') ?? null
}
