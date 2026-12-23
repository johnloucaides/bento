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
 * The browser's undo stack does not see a swap, so this keeps its own steps. ⌘Z
 * puts the SAME nodes back, which is why older browser steps, which point into
 * them, still work after it.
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

type Points = [Node, number, Node, number]
interface Step {
  nodes: Node[]; sel: Points | null // the side that is not on the page
  here: string // what the box holds right after the swap
  typed: boolean // a browser edit followed at once: one step to the author
}
interface Steps { undo: Step[]; redo: Step[] }
const steps = new WeakMap<HTMLElement, Steps>()

const isBlock = (n: Node) => BLOCK.has(n.nodeName)
/** An empty box holds nothing, or one <br>. */
const content = (root: HTMLElement) => root.innerHTML.replace(/\u200b/g, '').replace(/^<br>$/, '')

function points(): Points | null {
  const s = document.getSelection()
  return s?.anchorNode && s.focusNode ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : null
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
  const ends: Points = [range.startContainer, range.startOffset, range.endContainer, range.endOffset]
  const mine = steps.get(root) ?? { undo: [], redo: [] }
  steps.set(root, mine)
  const step: Step = { nodes: [...root.childNodes], sel: points(), here: '', typed }
  place(root, [...box.childNodes])
  const at = (n: Node) => (n === box ? root : n)
  document.getSelection()?.setBaseAndExtent(at(ends[0]), ends[1], at(ends[2]), ends[3])
  step.here = content(root)
  mine.undo.push(step)
  mine.redo = []
}

/** `dir="auto"` is worked out again for every node that comes or goes: do `fn` without it. */
function still(root: HTMLElement, fn: () => void) {
  const dir = root.getAttribute('dir')
  root.removeAttribute('dir')
  try { fn() } finally { if (dir !== null) root.setAttribute('dir', dir) }
}

function place(root: HTMLElement, nodes: Node[]) {
  const f = document.createDocumentFragment()
  still(root, () => {
    root.replaceChildren()
    for (const n of nodes) f.append(n)
    root.append(f)
  })
}

function step(root: HTMLElement, from: 'undo' | 'redo'): Step | null {
  const mine = steps.get(root)
  const s = mine?.[from].at(-1)
  if (!mine || !s || content(root) !== s.here) return null
  mine[from].pop()
  const other: Step = { nodes: [...root.childNodes], sel: points(), here: '', typed: s.typed }
  place(root, s.nodes)
  try { if (s.sel) document.getSelection()?.setBaseAndExtent(...s.sel) } catch { /* the browser's own undo shortened a text while it was off the page */ }
  other.here = content(root)
  mine[from === 'undo' ? 'redo' : 'undo'].push(other)
  return s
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
  steps.delete(root)
  root.addEventListener('beforeinput', (ev) => {
    const kind = ev.inputType
    // a drag moves the text to a point in these very nodes: the browser's
    if (/^delete/.test(kind) ? kind === 'deleteByDrag' : !/^insert(Text|Paragraph|LineBreak)$/.test(kind)) return
    const typing = kind.startsWith('insert')
    if ((kind === 'insertText' && ev.data === null) || !clearBig(root, typing, kind === 'insertText' || kind === 'insertLineBreak')) return
    ev.preventDefault()
    ev.stopImmediatePropagation()
    if (typing) document.execCommand(kind, false, ev.data ?? undefined)
  }, { signal })
  // an input method's text cannot be held back: make room before it starts
  root.addEventListener('compositionstart', () => { clearBig(root, true, true) }, { signal })
  root.addEventListener('input', (ev) => {
    const kind = (ev as InputEvent).inputType
    const mine = steps.get(root)
    if (!mine) return
    // the browser took back what was typed over the selection: so does this
    if (kind === 'historyUndo') { if (mine.undo.at(-1)?.typed) step(root, 'undo') } else if (kind !== 'historyRedo') mine.redo = []
  }, { signal })
}

/** ⌘Z or ⇧⌘Z / Ctrl+Y. True when it was a step of these, and is done. */
export function bigKey(root: HTMLElement, ev: KeyboardEvent): boolean {
  const key = ev.key.toLowerCase()
  if (key === 'z' && !ev.shiftKey) return !!step(root, 'undo')
  if (key !== 'y' && key !== 'z') return false
  return step(root, 'redo')?.typed === false // after a typed one, the browser puts the text back
}

/** The box or cell the selection is in, open for editing. */
export function editableOfSelection(): HTMLElement | null {
  const n = document.getSelection()?.anchorNode
  return (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[contenteditable="true"]') ?? null
}
