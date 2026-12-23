// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// The editing loop.
//
// The browser lays out and the browser moves the caret; this file owns the
// MODEL. Three rules keep that honest:
//
//  1. THE CARET IS A MODEL POSITION — (block id, offset into that block's
//     text) — never a DOM position. Forced by measurement: with hyphenation on
//     the renderer inserts characters, so any address in rendered space drifts
//     (working/type-spike/RESULTS.md, C3). Footnote markers are skipped when
//     counting, for the same reason.
//  2. STRUCTURAL EDITS ARE INTERCEPTED. Splitting a paragraph and merging two
//     are done in the model and re-rendered, not left to contentEditable — the
//     browser's version invents elements with no id, and an id it invented is
//     a paragraph the redline cannot align.
//  3. UNDO IS OURS. The browser's contentEditable undo knows nothing about the
//     model, so it is suppressed and every ⌘Z goes through the store.

import { renderBody, renderBlock, readBlock, fillMarkers, TAG } from './render.ts';
import { edgeUnit, hasUnits, holdsUnit, markersAt, nearerEnd, offsetIn, outside, pastAll, pointAt, textBeyond, unitAround, unitBeside, widened, type Point } from './points.ts';
import { normalize, toggleMark, activeAt, setFont, fontAcross, type MarkType, type FontAttrs } from './inline.ts';
import { isList, uid, MAX_LIST_LEVEL, type Block, type TypeDoc } from './model.ts';
import type { Carets, Scope, Store } from './store.ts';
import type { SyncEngine } from './sync/crdt.ts';
import { commentsOnEdit, commentsOnSplit, commentsOnMerge } from './comments.ts';
import { ATOM_KEYS, TEXT_KINDS, atomsAt, deleteSpan, insertBlocks, joinBlocks, sliceSpan, spacedAt, spliceKeep, splitIn, staysInside, takeOut, typedMarks,
  type AtomCounts, type By, type Fragment, type Spot } from './blocksplice.ts';
import { hasLineBreak, plainBlocks, readTransfer } from './paste.ts';
import { knownAuthor } from './comments.ts';
import { follow, type Exact } from './follow.ts';
import { tracking, trackEdit, editSpan, caretAfter, plainSpaces } from './track.ts';

/**
 * The caret, or a selection from `at`: to `to` in the same block, or to `over`
 * in a later one. Markers take up no characters, so each end also says which of
 * the markers at its offset are before it (see Spot): `left` for `at`, `toLeft`
 * for `to`. `caret()` always fills them in, so `setCaret(caret())` around any
 * redraw puts back exactly what was there. Without `left`, a caret goes before
 * the markers at its offset, and a selection takes in only what is between.
 */
export interface Caret { id: string; at: number; to?: number; left?: AtomCounts; toLeft?: AtomCounts; over?: Spot }

interface Where { spot: Spot | null; a: Spot | null; b: Spot | null }

export class Editor {
  readonly host: HTMLElement;
  readonly store: Store;
  /** fires after the model changed and the DOM was reconciled */
  onChange: (() => void) | null = null;
  /** fires when the caret moves, so a toolbar can show what is active */
  onSelection: ((marks: Set<MarkType>) => void) | null = null;

  constructor(host: HTMLElement, store: Store) {
    this.host = host;
    this.store = store;
    // Editable only while the copy may write — and kept in step with the store,
    // because a receive-only copy can arrive AFTER boot (see Store.locked).
    const follow = () => { host.contentEditable = store.locked ? 'false' : 'true'; };
    follow();
    store.on(follow);
    host.spellcheck = true;
    this.render();
    host.addEventListener('beforeinput', this.#beforeInput);
    host.addEventListener('input', this.#input);
    host.addEventListener('keydown', this.#keydown);
    host.addEventListener('dragstart', this.#dragStart);
    host.addEventListener('dragend', this.#dragEnd);
    host.addEventListener('drop', this.#drop);
    host.addEventListener('copy', this.#copy);
    host.addEventListener('cut', this.#copy);
    host.addEventListener('compositionstart', this.#composeStart);
    host.addEventListener('compositionend', this.#composeEnd);
    document.addEventListener('selectionchange', this.#selectionChange);
    document.addEventListener('mousedown', this.#mouse, true);
    document.addEventListener('mouseup', this.#mouse, true);
  }

  render(): void {
    if (this.#composed) this.#takeComposed();            // or what is being composed is drawn over
    renderBody(this.store.doc, this.host);
    // The browser drops a composition whose text is taken away, and Chrome does
    // not say so. One that does go on says so itself (#input).
    this.#composing = false;
  }

  // ───────────────────────────────────────────────────────── caret ↔ model

  /** Where the caret is, in the document's own coordinates. */
  caret(): Caret | null {
    const sel = getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!this.host.contains(r.startContainer)) return null;
    const block = this.#blockOf(r.startContainer);
    if (!block) return null;
    const { id, at, left } = this.#spot(block, r.startContainer, r.startOffset);
    if (sel.isCollapsed) return { id, at, left };
    if (this.#blockOf(r.endContainer) !== block) {
      const over = this.host.contains(r.endContainer) ? this.#resolve(r.endContainer, r.endOffset, 'end') : null;
      return over && over.id !== id ? { id, at, left, over } : { id, at, left };
    }
    const end = this.#spot(block, r.endContainer, r.endOffset);
    return { id, at, left, to: end.at, toLeft: end.left };
  }

  setCaret(c: Caret | null): void {
    if (!c) return;
    const block = this.#el(c.id);
    if (!block) return;
    const point = (el: HTMLElement, at: number, left?: AtomCounts, edge?: 'start' | 'end'): Point =>
      (left && this.#beside(el, at, left)) ?? pointAt(el, at, edge) ?? { node: el, offset: 0 };
    const last = c.over && this.#el(c.over.id);
    const ranged = !!last || (c.to !== undefined && (c.to !== c.at || !!c.toLeft));
    const a = point(block, c.at, c.left ?? (ranged || c.at ? undefined : {}), ranged ? 'start' : undefined);
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    if (last) { const b = point(last, c.over!.at, c.over!.left, 'end'); r.setEnd(b.node, b.offset); }
    else if (ranged) { const b = point(block, c.to!, c.toLeft, 'end'); r.setEnd(b.node, b.offset); }
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** Draw the document again, the caret beside the words it was beside if it is in use here. */
  redraw(exact?: Exact): void {
    if (this.#composed) this.#takeComposed(exact);
    const c = this.host.contains(document.activeElement) ? this.#moved(this.caret(), exact) : null;
    this.render();
    this.setCaret(c);
  }

  /**
   * Called just before other people's edits go into the document: notes which
   * characters the caret is beside, by the name the sync engine has for them,
   * and returns the redraw to do afterwards.
   */
  hold(engine: Pick<SyncEngine, 'keepPlace' | 'placeNow'>): () => void {
    const kept = new Map<string, ReturnType<SyncEngine['keepPlace']>>();
    const name = (s: Spot, start: boolean) => `${s.id} ${s.at} ${start}`;
    const keep = (s: Spot | null | undefined) => {
      const b = s && this.store.block(s.id);
      if (b && s.at <= b.text.length) for (const start of [false, true]) kept.set(name(s, start), engine.keepPlace(b.id, b.text, s.at, start));
    };
    if (this.#composed) keep(this.#composed.from);         // what it is in is not the document's text yet
    else if (this.host.contains(document.activeElement)) {
      const c = this.caret();
      keep(c); keep(c?.over);
      if (c?.to !== undefined) keep({ id: c.id, at: c.to });
    }
    return () => this.redraw((s, start) => { const p = kept.get(name(s, start)); return p ? engine.placeNow(s.id, p) : undefined; });
  }

  /** A block as the page shows it: what the document was when it was last drawn. */
  #shown = (id: string): Block | undefined => {
    const el = this.#el(id), kind = el?.dataset.kind as Block['kind'];
    return el && !el.dataset.atomic ? readBlock(el, { id, kind, text: '' }) : undefined;
  };

  /** Where a caret on the page belongs in the document, which has changed since the page was drawn. */
  #moved(c: Caret | null, exact?: Exact): Caret | null {
    if (!c) return null;
    const body = this.store.doc.body, ranged = !!c.over || (c.to !== undefined && (c.to !== c.at || !!c.toLeft));
    const go = (s: Spot, start = false): Spot | null => follow(s, this.#shown, body, exact, start) ?? this.#before(s.id);
    const a = go({ id: c.id, at: c.at, left: c.left }, ranged);
    if (!a || !ranged) return a;
    const b = go(c.over ?? { id: c.id, at: c.to!, left: c.toLeft });
    const k = (s: Spot) => body.findIndex(x => x.id === s.id);
    if (!b || k(b) < k(a) || (b.id === a.id && b.at < a.at)) return a;
    return b.id === a.id ? { ...a, to: b.at, toLeft: b.left } : { ...a, over: b };
  }

  /** That paragraph is gone: the end of the nearest one before it that is still there. */
  #before(id: string): Spot | null {
    const ids = [...this.host.querySelectorAll<HTMLElement>('[data-id]')].map(el => el.dataset.id!);
    for (let i = ids.indexOf(id) - 1; i >= 0; i--) {
      const b = this.store.block(ids[i]);
      if (b && TEXT_KINDS.has(b.kind)) return { id: b.id, at: b.text.length, left: atomsAt(b, b.text.length) };
    }
    const first = this.store.doc.body[0];
    return first ? { id: first.id, at: 0, left: {} } : null;
  }

  /** A point inside this block, in the document's coordinates. */
  #spot(el: HTMLElement, node: Node, offset: number): Spot {
    const at = offsetIn(el, node, offset);
    return { id: el.dataset.id!, at, left: this.#atomsBefore(el, node, offset, at) };
  }

  #el(id: string): HTMLElement | null {
    return this.host.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  }
  #blockOf(node: Node): HTMLElement | null {
    let n: Node | null = node;
    while (n && n !== this.host) {
      if (n.nodeType === 1 && (n as HTMLElement).dataset?.id) return n as HTMLElement;
      n = n.parentNode;
    }
    return null;
  }
  /** The point beside the markers at `at`, with `left` of them in front of it; null when there are none. */
  #beside(block: HTMLElement, at: number, left: AtomCounts): Point | null {
    const here = markersAt(block, at);
    if (!here.length) return null;
    const n = Math.min(ATOM_KEYS.reduce((sum, key) => sum + (left[key] ?? 0), 0), here.length);
    const el = here[Math.max(0, n - 1)].el, node = el.parentNode!;
    return { node, offset: Array.prototype.indexOf.call(node.childNodes, el) + (n ? 1 : 0) };
  }

  /**
   * Out of a formula or a marker, when the browser put the caret inside one
   * (End, a click, an arrow up or down). It is not editable in there, so every
   * key would do nothing. A selection wholly inside one takes it whole.
   */
  #snap(): void {
    const sel = getSelection();
    if (!sel?.rangeCount || this.#composing) return;
    const r = sel.getRangeAt(0), block = this.#blockOf(r.startContainer);
    const own = block && this.host.contains(block) ? this.store.block(block.dataset.id!) : undefined;
    if (!block || !own || !TEXT_KINDS.has(own.kind)) return;
    const el = unitAround(block, r.startContainer);
    if (!el || !el.contains(r.endContainer)) return;
    if (r.collapsed) {
      const p = outside(el, nearerEnd(el, r.startContainer, r.startOffset));
      sel.collapse(p.node, p.offset);
    } else {
      const a = outside(el, false), b = outside(el, true);
      sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    }
  }
  #pressed = false;
  #mouse = (e: MouseEvent): void => {
    this.#pressed = e.type === 'mousedown';
    if (!this.#pressed) this.#snap();
  };

  /**
   * Home and End in a block with something drawn in place of text. The browser
   * looks for a place in the text: past a footnote that ends the paragraph the
   * next one is in the next paragraph, and what was typed went there.
   */
  #toLineEdge(e: KeyboardEvent): boolean {
    const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
    if (e.altKey || e.ctrlKey || e.metaKey !== mac) return false;
    const key = mac ? { ArrowLeft: 'left', ArrowRight: 'right' }[e.key] : { Home: 'backward', End: 'forward' }[e.key];
    const sel = getSelection(), block = key && sel?.focusNode && this.host.contains(sel.focusNode) ? this.#blockOf(sel.focusNode) : null;
    if (!key || !sel || !block || !hasUnits(block) || block.dataset.atomic) return false;
    const on = key === 'forward' || (mac && (key === 'right') !== (getComputedStyle(block).direction === 'rtl'));
    sel.modify(e.shiftKey ? 'extend' : 'move', key, 'lineboundary');
    const node = sel.focusNode!, at = sel.focusOffset;
    const same = this.#blockOf(node) === block;
    // the marker the line ends in: the one it is inside, or one with no text after it
    const el = (same && unitAround(block, node)) || (same && textBeyond(block, node, at, !on) ? null : edgeUnit(block, on));
    const to = el ? outside(el, on) : same ? null : { node: block, offset: on ? block.childNodes.length : 0 };
    if (to) { if (e.shiftKey) sel.extend(to.node, to.offset); else sel.collapse(to.node, to.offset); }
    return true;
  }

  // ─────────────────────────────────────────────────────────── input

  /**
   * An input method is composing. Tracked, what it has written is held back from
   * the document until it is done: `#composed` is where it began, the paragraph
   * as it was then, and how far the composed text goes.
   *
   * The browser may drop a composition without a word (Chrome does when the page
   * is redrawn under it). Nothing here may wait for its end only: an ordinary
   * key says as well that it is over (#over).
   */
  #composing = false;
  #composed: { from: Spot | null; was: Block; end?: number } | null = null;
  /**
   * What is composed over goes first, in the document, when the browser could
   * not take it out itself: several paragraphs, or a formula. The composition
   * then runs at a caret, and is one undo step with this.
   */
  #composeStart = (): void => {
    this.#over();
    this.#snap();
    this.#composing = true;
    const sel = getSelection();
    if (this.store.locked || !sel?.rangeCount || sel.isCollapsed) return;
    const r = sel.getRangeAt(0), block = this.#blockOf(r.startContainer);
    const own = block && this.store.block(block.dataset.id!);
    const one = own && this.#blockOf(r.endContainer) === block && TEXT_KINDS.has(own.kind) && holdsUnit(block, r);
    const span = one ? { a: this.#spot(block, r.startContainer, r.startOffset), b: this.#spot(block, r.endContainer, r.endOffset) } : this.#span();
    if (!span) return;
    this.#remove(span.a, span.b, span.a, `type:${span.a.id}:${Date.now()}`);
    this.#composing = true;                                // that drew the page, before anything was composed
  };
  #composeEnd = (e: Event): void => {
    this.#composing = false;
    if (this.#pending) this.#settle(e);
    else if (this.#composed) this.#takeComposed();
  };
  /** No composition is running, whatever was last heard of one: what it left goes into the document. */
  #over(): void {
    this.#composing = false;
    if (this.#composed) this.#takeComposed();
  }
  /** For whoever is about to read the document (a save, an undo): everything on screen is in it. */
  settle(): void {
    if (this.#composed) this.#over();
  }
  #takeComposed(exact?: Exact): void {
    const { from, was, end } = this.#composed!, now = this.store.block(was.id), el = this.#el(was.id);
    this.#composed = null;
    if (!el) {                                             // its element went with its last characters
      this.#editing = from;
      this.#takeInput();
      return;
    }
    // Read where it was composed: the caret may be anywhere by now.
    const next = readBlock(el, was), least = editSpan(was, next), told = editSpan(was, next, end);
    const mine = told.added.length > least.added.length ? least : told;
    if (now && JSON.stringify(now) === JSON.stringify(was)) {
      this.#takeInput({ id: was.id, from, end: mine.head + mine.added.length });
      return;
    }
    if (!mine.added) return;
    // A collaborator changed this paragraph meanwhile, and the page does not
    // show it yet: read as it is, it would take their words out again.
    const old = (id: string) => id === was.id ? was : this.#shown(id);
    const go = (at: number): Spot | null => follow({ id: was.id, at, left: from?.at === at ? from.left : undefined }, old, this.store.doc.body, exact);
    const a = go(mine.head) ?? this.#before(was.id), b = mine.removed ? go(mine.head + mine.removed.length) : null;
    if (!a) return;
    const c = this.caret(), elsewhere = c && c.id !== was.id ? this.#moved(c, exact) : null;
    const over = b?.id === a.id && b.at > a.at ? b : null;
    this.#insert({ spot: a, a: over && a, b: over }, plainBlocks(mine.added), true);
    this.setCaret(elsewhere);
  }

  #runId: string | null = null;
  /** blocks the browser made are being taken in (#adopt): undone whole */
  #wide = false;

  #input = (ev: Event): void => {
    const e = ev as InputEvent;
    if (this.#pending) {
      // an insertion that could not be refused; #settle makes it in the model
      if (!this.#pending.composing) setTimeout(this.#settle);
      return;
    }
    const composes = /Composition/.test(e.inputType ?? '');
    if (composes && e.isComposing) this.#composing = true;
    else if (!composes && !e.isComposing) this.#over();
    // Tracked, each step of a composition would be recorded as an edit, and
    // drawing that ends the composition: it is compared once, when it is done.
    if (this.#composing && tracking(this.store.doc)) {
      const c = this.caret(), was = c && !this.#composed ? this.store.block(c.id) : undefined;
      if (was) this.#composed = { from: this.#editing, was: structuredClone(was) };
      if (this.#composed && c?.id === this.#composed.was.id) this.#composed.end = c.at;
      if (this.#composed) return;
    }
    this.#takeInput();
  };
  /** What the browser changed on the page goes into the document: the caret's block, or the one `held` names, where the edit reaches to `end`. */
  #takeInput(held?: { id: string; from: Spot | null; end: number }): void {
    if (!held) {
      if (this.#lost()) return;
      this.#adopt();
    }
    const from = held ? held.from : this.#editing;
    if (!held) this.#editing = null;
    const caret = this.caret();
    const c = held ? { id: held.id, at: held.end, left: caret?.id === held.id && caret.at === held.end ? caret.left : undefined } : caret;
    if (!c) return;
    const el = this.#el(c.id);
    if (!el) return;
    const prev = this.store.block(c.id);
    if (!prev) return;
    if (!TEXT_KINDS.has(prev.kind)) {
      // an input method typed into a picture or an equation: it holds no typing
      this.render();
      this.setCaret(c);
      return;
    }
    const next = readBlock(el, prev);
    if (next.text === prev.text && JSON.stringify(next.marks) === JSON.stringify(prev.marks)
      && ATOM_KEYS.every(key => (next[key]?.length ?? 0) === (prev[key]?.length ?? 0))) return;

    // TRACKED CHANGES are applied HERE, at the one point where the editor knows
    // both the before and the after of a block. Deleted characters are put
    // BACK and marked, so the DOM the browser just produced is no longer what
    // the model says — which is why this path re-renders and re-places the
    // caret, and the untracked path (overwhelmingly the common one) does not.
    const tracked = tracking(this.store.doc)
      ? trackEdit(prev, next, knownAuthor() || 'Anonymous', new Date().toISOString(), c.at)
      : next;
    // Re-render whenever tracking CHANGED anything — not only when it restored
    // deleted characters. An insertion leaves the text identical, so the first
    // version of this skipped the render and the new ins mark sat in the model
    // with nothing on screen to show for it: you typed into a tracked document
    // and saw ordinary text.
    const rerender = tracking(this.store.doc)
      && (tracked.text !== next.text
          || JSON.stringify(tracked.marks) !== JSON.stringify(next.marks));
    const caretAt = rerender ? caretAfter(editSpan(prev, next, c.at)) : undefined;

    // one undo step per typing run, per block: undoing a run puts back one
    // block, so words typed in the next one must not be counted in it
    if (!this.#wide && (this.#runCarets.after?.id !== c.id || !this.store.inRun(this.#runId))) this.#runId = null;
    if (!this.#runId) this.#runCarets = { before: from, after: null };
    this.#runId ??= `type:${c.id}:${Date.now()}`;
    this.#runCarets.after = { id: c.id, at: caretAt ?? c.at, left: caretAt === undefined || caretAt === c.at ? c.left : undefined };
    this.store.commit(d => {
      const i = d.body.findIndex(b => b.id === c.id);
      if (i >= 0) d.body[i] = tracked;
      // INSIDE the commit deliberately: an anchor that moved outside it would
      // survive a ⌘Z that put the words back, leaving the comment pointing at
      // text nobody wrote. Returns false when the block carries no comment, so
      // an ordinary paragraph never widens anybody's undo scope.
      // Told of the text that is kept: struck out words are still in it.
      commentsOnEdit(d, c.id, plainSpaces(prev.text), plainSpaces(tracked.text));
    }, { scope: this.#wide ? 'doc' : { block: c.id }, run: this.#runId, carets: this.#runCarets });
    if (rerender) {
      // Just THIS block, not the whole body: tracking re-renders on nearly
      // every keystroke, and renderBody rebuilds every paragraph in the
      // document — on a long contract that is a visible stall per character.
      // What is IN it, not the element: a table's header cell is drawn with an
      // element of its own.
      el.replaceChildren(...renderBlock(tracked).childNodes);
      // Derived content has to be filled, or it shows its placeholder: a
      // footnote's number, a citation, a reference, a field's value. renderBody
      // does that for the whole document and this path never reaches it.
      fillMarkers(this.host, el, this.store.doc);
      if (caretAt !== undefined && (!held || (caret?.id === c.id && caret.at === c.at))) this.setCaret({ id: c.id, at: caretAt, left: caretAt === c.at ? c.left : undefined });
      else if (held && caret?.id === c.id) {                 // the caret went on without it
        const spot = follow({ id: c.id, at: caret.at, left: caret.left }, () => next, [tracked]);
        this.setCaret(spot);
      }
    }
    this.onChange?.();
  }

  /** Where the caret was when the browser was last left to make an edit. */
  #editing: Spot | null = null;
  /** Where the typing run began and has got to, for undo and redo. */
  #runCarets: Carets = { before: null, after: null };
  /**
   * The browser took that block's element away with its last characters, as it
   * may when the block held only things drawn in place of text. The document
   * still holds it: it is an empty block now, and shown as one.
   */
  #lost(): boolean {
    const prev = this.#editing ? this.store.block(this.#editing.id) : undefined;
    if (!prev || !TEXT_KINDS.has(prev.kind) || this.#el(prev.id)) return false;
    const by = this.#by();
    this.#structural(d => {
      const p = deleteSpan(d, { id: prev.id, at: 0, left: {} }, { id: prev.id, at: prev.text.length, left: atomsAt(prev, prev.text.length) }, '', by);
      return p && { id: d.body[p.k].id, at: p.at };
    }, { before: { id: prev.id, at: prev.text.length }, scope: { block: prev.id } });
    return true;
  }

  /**
   * Structural edits are done in the MODEL, not by contentEditable.
   *
   * Left to itself the browser splits a paragraph by cloning the element —
   * including its `data-id`. Two blocks with one id is precisely what the
   * redline cannot align and what the model's own parse has to repair, so the
   * split is intercepted and the new block gets a fresh id here.
   */
  #beforeInput = (e: InputEvent): void => {
    const over = !e.isComposing && !/Composition/.test(e.inputType), redrawn = over && !!this.#composed;
    if (over) this.#over();
    if (this.#insertion(e, redrawn)) return;
    // A selection the single-block path cannot follow — one that crosses
    // blocks, or one with an end outside every block (Select All over a
    // document that starts or ends with a table) — is
    // edited HERE, in the model. Left to contentEditable, the browser deletes
    // the paragraphs between the ends and fuses the two it keeps into one
    // element, while `input` reads back only the block the caret lands in:
    // the screen shows one paragraph, the model still holds them all, and the
    // next render brings back everything the user deleted.
    const span = this.#span();
    if (span) {
      const kind = e.inputType;
      const text = kind === 'insertText' || kind === 'insertReplacementText' ? e.data ?? e.dataTransfer?.getData('text/plain') ?? ''
        : '';
      if (kind.startsWith('delete') || kind === 'insertParagraph' || kind === 'insertLineBreak'
          || kind === 'insertText' || kind === 'insertReplacementText') {
        e.preventDefault();
        this.#replaceSpan(span.a, span.b, text, kind === 'insertParagraph');
        return;
      }
      // Anything else (composition, formatting commands) is not ours to take
      // over yet; it keeps the browser's behaviour.
    }
    const c = this.caret();
    if (!c) return;
    const kind = e.inputType;
    const own = this.store.block(c.id);
    this.#editing = { id: c.id, at: c.at, left: c.left };
    // A picture or an equation holds no typing: letters put into the drawing
    // are in no document, and deleting from it would leave its source as it was.
    if (own && !TEXT_KINDS.has(own.kind) && kind !== 'insertParagraph') { e.preventDefault(); return; }
    const ends = c.to !== undefined && (c.to !== c.at || ATOM_KEYS.some(key => (c.left?.[key] ?? 0) !== (c.toLeft?.[key] ?? 0))) ? { a: { id: c.id, at: c.at, left: c.left } as Spot, b: { id: c.id, at: c.to!, left: c.toLeft } as Spot } : null;
    if (kind === 'insertParagraph') {
      e.preventDefault();
      // Enter on an EMPTY list item ends the list instead of adding another
      // empty one — outdenting a level at a time, then becoming a paragraph.
      // Every word processor does this and its absence is felt immediately:
      // without it there is no way out of a list except changing the kind by
      // hand.
      if (ends && own && TEXT_KINDS.has(own.kind)) { this.#replaceSpan(ends.a, ends.b, '', true); return; }
      const blk = own;
      if (blk && isList(blk.kind) && blk.text === '') {
        this.#exitList(c);
        return;
      }
      this.#splitBlock(c);
      return;
    }
    const gone = kind.startsWith('delete') ? this.#units(e) : null;
    if (gone) {
      if (!e.cancelable) return;                              // the browser takes it out, and `input` reads that
      e.preventDefault();
      this.#remove(gone.a, gone.b, gone.from);
      return;
    }
    if (ends) {
      // Typing over a stretch with a marker or a formula in it. Over words
      // alone it is the browser's, and part of the typing around it.
      const text = kind === 'insertText' || kind === 'insertReplacementText' ? e.data ?? e.dataTransfer?.getData('text/plain') : null;
      if (text && e.cancelable && holdsUnit(this.#el(c.id)!, getSelection()!.getRangeAt(0))) {
        e.preventDefault();
        this.#replaceSpan(ends.a, ends.b, text, false);
      }
      return;
    }
    // Backspace at the start of a block joins it onto the one before; forward
    // Delete at the END joins the next one onto it. Both are structural, so
    // both are model edits: the browser's own forward join moved the text on
    // screen and left the model with two blocks.
    if (kind.startsWith('delete') && kind.endsWith('Backward') && c.at === 0) {
      const i = this.store.doc.body.findIndex(b => b.id === c.id);
      // At the very start of the document there is nothing to join, and the
      // browser's own answer was to delete an empty first block's element:
      // gone on screen, still in the model.
      if (i >= 0) e.preventDefault();
      if (i > 0) this.#join(i);
      return;
    }
    if (kind.startsWith('delete') && kind.endsWith('Forward')) {
      const body = this.store.doc.body;
      const i = body.findIndex(b => b.id === c.id);
      if (i >= 0 && c.at >= body[i].text.length) {
        e.preventDefault();                       // at the very end of the document: nothing to join
        if (i + 1 < body.length) this.#join(i + 1);
      }
    }
  };

  /** Take out everything from `a` to `b`, in the document, and put the caret there. */
  #remove(a: Spot, b: Spot, from: Spot, run?: string): void {
    const by = this.#by();
    this.#structural(d => {
      const p = deleteSpan(d, a, b, '', by);
      if (p && TEXT_KINDS.has(d.body[p.k].kind)) d.body[p.k].text = spacedAt(d.body[p.k], p.at);
      return p && { id: d.body[p.k].id, at: p.at, left: a.left };
    }, { before: from, run, ...(a.id === b.id ? { scope: { block: a.id } } : {}) });
  }

  /**
   * Copy and cut in a paragraph with a formula in the selection. The browser
   * puts the glyphs of a formula selected by itself on the clipboard and leaves
   * out the element that says what they stand for, so a cut formula came back
   * as letters. As plain text a formula is its source.
   */
  #copy = (e: ClipboardEvent): void => {
    const sel = getSelection();
    if (!e.clipboardData || !sel?.rangeCount || sel.isCollapsed) return;
    const r = sel.getRangeAt(0), block = this.#blockOf(r.startContainer);
    const own = block ? this.store.block(block.dataset.id!) : undefined;
    if (!block || !own || this.#blockOf(r.endContainer) !== block || !this.host.contains(block)) return;
    const box = document.createElement('div');
    if (own.kind === 'math') {
      const el = block.cloneNode(true) as HTMLElement;
      delete el.dataset.id;
      box.append(el);
      if (e.type === 'cut' && !this.store.locked) this.#takeBlock(own.id);
    } else {
      const all = widened(block, r);
      box.append(all.cloneContents());
      if (!box.querySelector('.t-math')) return;                 // words and markers: the browser's own copy says it all
      for (let n: Node | null = all.commonAncestorContainer; n && n !== block; n = n.parentNode) {
        const shell = n.cloneNode(false) as Element;
        shell.append(...box.childNodes);
        box.append(shell);
      }
      if (e.type === 'cut' && !this.store.locked) {
        const a = this.#spot(block, all.startContainer, all.startOffset), b = this.#spot(block, all.endContainer, all.endOffset);
        this.#remove(a, b, b);
      }
    }
    e.preventDefault();
    e.clipboardData.setData('text/html', `<span style="white-space: pre-wrap">${box.innerHTML}</span>`);
    for (const el of box.querySelectorAll('.t-math')) el.textContent = el.getAttribute('data-tex');
    e.clipboardData.setData('text/plain', box.textContent ?? '');
  };

  /** Take a formula of its own out, as moving it by hand does: nothing is left behind, not even an empty line. */
  #takeBlock(id: string): void {
    this.#structural(d => {
      const i = d.body.findIndex(b => b.id === id);
      if (i < 0) return null;
      takeOut(d, { id, at: 0 }, { id, at: d.body[i].text.length }, null);
      const on = d.body[i], up = d.body[i - 1];
      return up && !(on && TEXT_KINDS.has(on.kind)) ? { id: up.id, at: up.text.length, left: atomsAt(up, up.text.length) } : on ? { id: on.id, at: 0 } : null;
    }, { before: { id, at: 0 } });
  }

  /**
   * What this deletion takes, when that takes in anything drawn in place of
   * text (a footnote, citation, reference, field or formula); null when it is
   * words alone, which are the browser's. The browser's own way with such a
   * thing is to take its element out, and with the last thing in a paragraph
   * the paragraph too. And markers take up no characters, so by the offset
   * alone a caret behind the first thing in a paragraph is at its start, and
   * Backspace there joined the paragraph onto the one above.
   */
  #units(e: InputEvent): { a: Spot; b: Spot; from: Spot } | null {
    const kind = e.inputType, sel = getSelection();
    if (!sel?.rangeCount) return null;
    const r = sel.getRangeAt(0), block = this.#blockOf(r.startContainer);
    if (!block || this.#blockOf(r.endContainer) !== block) return null;
    const ends = (x: AbstractRange) => ({ a: this.#spot(block, x.startContainer, x.startOffset), b: this.#spot(block, x.endContainer, x.endOffset) });
    if (!r.collapsed) {
      if (!holdsUnit(block, r)) return null;
      const { a, b } = ends(r);
      return { a, b, from: b };
    }
    const back = kind.endsWith('Backward');
    if (!back && !kind.endsWith('Forward')) return null;
    const from = this.#spot(block, r.startContainer, r.startOffset);
    if (!kind.startsWith('deleteContent')) {
      // a word or a line: how far that goes is the browser's to say
      const t = e.getTargetRanges?.()[0];
      if (t && !t.collapsed) {
        // It looks for a place in the text, and past a marker that ends the
        // block the next one is in the next block. It stops at this one's edge.
        const inA = this.#blockOf(t.startContainer) === block, inB = this.#blockOf(t.endContainer) === block;
        const cut = document.createRange();
        cut.selectNodeContents(block);
        if (inA) cut.setStart(t.startContainer, t.startOffset);
        if (inB) cut.setEnd(t.endContainer, t.endOffset);
        if (back && !inB) cut.setEnd(r.startContainer, r.startOffset);
        if (!back && !inA) cut.setStart(r.startContainer, r.startOffset);
        const { a, b } = ends(cut);
        if (holdsUnit(block, cut) || ((!inA || !inB) && a.at < b.at)) return { a, b, from };
      }
    }
    const el = unitBeside(block, r.startContainer, r.startOffset, back);
    if (!el) return null;
    const i = Array.prototype.indexOf.call(el.parentNode!.childNodes, el);
    const far = this.#spot(block, el.parentNode!, back ? i : i + 1);
    return back ? { a: far, b: from, from } : { a: from, b: far, from };
  }

  // ─────────────────────────────────────────────────── paste, drop, many lines

  /**
   * Text that arrives already made: pasted, dropped, or inserted with line
   * breaks in it. True when it was handled here.
   *
   * IN THE MODEL, never left to contentEditable. The browser makes an element
   * for every paragraph after the first, with no id or with a copy of one, and
   * `input` reads back only the block the caret is in: the screen showed every
   * paragraph, the document held one, and saving lost the rest.
   */
  #insertion(e: InputEvent, redrawn = false): boolean {
    const kind = e.inputType;
    const pasted = kind === 'insertFromPaste' || kind === 'insertFromDrop' || kind === 'insertFromPasteAsQuotation';
    const text = pasted ? '' : e.data ?? (kind === 'insertReplacementText' ? e.dataTransfer?.getData('text/plain') : null) ?? '';
    const lines = kind.startsWith('insert') && hasLineBreak(text);
    if (this.#wide) { this.#wide = false; this.store.breakRun(); this.#runId = null; }
    if (this.#pending) { this.#pending.text = text; return true; }
    if (!pasted && !lines) return false;
    if (this.store.locked) { e.preventDefault(); return true; }
    if (!e.cancelable) {
      // An input method may not be refused. Let the browser draw what it draws,
      // then make the edit where it began, from the text alone.
      const at = this.#range(e, redrawn);
      if (at) this.#pending = { at, text, composing: e.isComposing };
      return true;
    }
    e.preventDefault();
    const { pieces, plain } = pasted ? readTransfer(e.dataTransfer, this.store.doc) : { pieces: plainBlocks(text), plain: true };
    const at = this.#range(e, redrawn);
    if (at && pieces.length) this.#insert(at, pieces, plain);
    return true;
  }

  /** An insertion the browser would not give up: what it was, and where it began. */
  #pending: { at: Where; text: string; composing: boolean } | null = null;
  #settle = (e?: Event): void => {
    const p = this.#pending;
    if (!p) return;
    this.#pending = null;
    const pieces = plainBlocks(e instanceof CompositionEvent ? e.data : p.text);
    if (pieces.length) { this.#insert(p.at, pieces, true); return; }
    this.render();
    this.setCaret(p.at.spot);
  };

  /** Where an insertion goes, in the document: the point, and what it replaces. `redrawn`: the
   *  paragraph was drawn again since the event, whose own range no longer says where. */
  #range(e: InputEvent, redrawn = false): Where | null {
    const sel = getSelection();
    const r = (redrawn ? null : e.getTargetRanges?.()[0]) ?? (sel?.rangeCount ? sel.getRangeAt(0) : null);
    if (!r) return null;
    const over = r.startContainer !== r.endContainer || r.startOffset !== r.endOffset;
    return {
      spot: this.#place(r.startContainer, r.startOffset),
      a: over ? this.#resolve(r.startContainer, r.startOffset, 'start') : null,
      b: over ? this.#resolve(r.endContainer, r.endOffset, 'end') : null,
    };
  }

  /** Put pasted blocks there, over whatever is selected: one undo step. */
  #insert({ spot, a, b }: Where, pieces: Fragment[], plain: boolean): void {
    const by = this.#by();
    const from = a ?? spot;
    // Inside one block it is that block's edit, as typing is: undoing it then
    // leaves alone what collaborators did to the others meanwhile.
    const one = from && (!a || !b || a.id === b.id) && staysInside(this.store.block(from.id), pieces);
    this.#structural(d => {
      const index = (id: string) => d.body.findIndex(x => x.id === id);
      const src = d.body[index(a?.id ?? spot?.id ?? '')];
      const style = src ? typedMarks(src, a?.at ?? spot!.at, !!a && !!b && (a.id !== b.id || a.at < b.at)) : [];
      const cut = a && b ? deleteSpan(d, a, b, '', by, true) : null;
      const k = spot ? index(spot.id) : -1;
      return insertBlocks(d, cut ?? { k: k < 0 ? d.body.length : k, at: spot?.at ?? 0, left: spot?.left }, pieces, { plain, style, by });
    }, { before: from, scope: one ? { block: from.id } : 'doc' });
    this.#reveal();
  }

  /** The caret's block on screen, as the browser does after a paste of its own. */
  #reveal(): void {
    const c = this.caret();
    if (c) this.#el(c.id)?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * A point on the page as a place in the document. Outside every block of the
   * document (beside a table, in a cell that pads a short row, inside an
   * embedded document) it is the nearest one, so text put there is never lost.
   */
  #place(node: Node, offset: number): Spot | null {
    for (let n: Node | null = node; n && n !== this.host; n = n.parentNode) {
      const id = n.nodeType === 1 ? (n as HTMLElement).dataset.id : undefined;
      if (!id || !this.store.block(id)) continue;
      return this.#spot(n as HTMLElement, node, offset);
    }
    return this.#resolve(node, offset, 'end') ?? this.#resolve(node, offset, 'start');
  }

  /** Of the footnotes and other atoms at offset `at`, how many sit before this point on screen. */
  #atomsBefore(block: HTMLElement, node: Node, offset: number, at: number): AtomCounts {
    const left: AtomCounts = {};
    const point = document.createRange();
    point.setStart(node, offset);
    for (const { el, key } of markersAt(block, at)) {
      if (el.contains(node)) {
        // a selection may end inside what an atom shows: past all of it is past the atom
        if (!pastAll(el, node, offset)) continue;
      } else if (point.comparePoint(el, el.childNodes.length) >= 0) continue;
      left[key] = (left[key] ?? 0) + 1;
    }
    return left;
  }

  /** What is being dragged out of this document, in its own coordinates. */
  #dragging: { a: Spot; b: Spot } | null = null;
  #dragStart = (): void => {
    const sel = getSelection();
    const r = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    const a = r && this.#resolve(r.startContainer, r.startOffset, 'start');
    const b = r && this.#resolve(r.endContainer, r.endOffset, 'end');
    this.#dragging = a && b ? { a, b } : null;
  };
  #dragEnd = (): void => { this.#dragging = null; };

  /**
   * Dropped text. Taken at `drop` rather than at `insertFromDrop`, because the
   * browser moves text in two edits, taking it out and then putting it in: two
   * undo steps, and lost between them if the page is redrawn.
   */
  #drop = (e: DragEvent): void => {
    const from = this.#dragging;
    this.#dragging = null;
    if (this.store.locked || !e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types);
    if (!types.includes('text/plain') && !types.includes('text/html')) return;
    const doc = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
    const p = doc.caretPositionFromPoint?.(e.clientX, e.clientY);
    const r = p ? { startContainer: p.offsetNode, startOffset: p.offset } : doc.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (!r || !this.host.contains(r.startContainer)) return;       // the browser says where: insertFromDrop
    const to = this.#place(r.startContainer, r.startOffset);
    if (!to) return;
    e.preventDefault();
    this.host.focus({ preventScroll: true });
    const body = this.store.doc.body;
    const own = from && sliceSpan(body, from.a, from.b);
    const { pieces, plain } = own ? { pieces: own, plain: false } : readTransfer(e.dataTransfer, this.store.doc);
    if (!pieces.length) return;
    const target = this.store.block(to.id);
    const move = from && !e.ctrlKey && !e.altKey;
    // a cell has no room for a picture, and moving it there would delete it
    if (move && target?.kind === 'cell' && pieces.some(f => f.kind !== 'math' && !TEXT_KINDS.has(f.kind))) return;
    const by = this.#by();
    const inside = staysInside(target, pieces) && (!move || (from.a.id === to.id && from.b.id === to.id));
    const how = { before: move ? from.a : to, scope: inside ? { block: to.id } : 'doc' as const };
    const place = (d: TypeDoc) => ({ k: d.body.findIndex(x => x.id === to.id), at: to.at, left: to.left });
    if (!move) {
      this.#structural(d => insertBlocks(d, place(d), pieces, { plain, by, style: typedMarks(d.body[place(d).k], to.at) }), how);
      return;
    }
    const { a, b } = from;
    const order = (x: { id: string; at: number }, y: { id: string; at: number }) =>
      body.findIndex(q => q.id === x.id) - body.findIndex(q => q.id === y.id) || x.at - y.at;
    if (order(a, to) <= 0 && order(to, b) <= 0) return;            // dropped on itself
    this.#structural(d => {
      if (order(to, a) < 0) {
        takeOut(d, a, b, by);
        return insertBlocks(d, place(d), pieces, { plain, by });
      }
      // later first: what is dragged is still where it was
      const caret = insertBlocks(d, place(d), pieces, { plain, by });
      if (!caret) return null;
      const after = d.body.find(x => x.id === caret.id)!.text.length - caret.at;
      const cut = takeOut(d, a, b, by);
      const at = d.body.find(x => x.id === caret.id) ?? (cut ? d.body[cut.k] : undefined);
      return at ? { id: at.id, at: at.text.length - after, left: caret.left } : null;
    }, how);
  };

  /**
   * Take in blocks the browser made on its own.
   *
   * Most insertions are made in the model, but a script or an extension
   * calling execCommand is not announced before it happens. The browser then
   * adds elements the document does not know, some with a copy of a real
   * block's id. They are given an id and put in the document as they stand,
   * without a redraw, because the browser may still be in the middle of what
   * it is doing.
   */
  #adopt(): void {
    const sel = getSelection();
    if (!sel?.anchorNode || !this.host.contains(sel.anchorNode)) return;
    const known = (el: Element | null) => !el || !!(el as HTMLElement).dataset.id || /^(UL|OL|TABLE)$/.test(el.tagName);
    const own = this.#blockOf(sel.anchorNode);
    if (own && known(own.previousElementSibling) && known(own.nextElementSibling)
        && this.host.querySelectorAll(`[data-id="${CSS.escape(own.dataset.id!)}"]`).length === 1) return;

    const seen = new Set<string>();
    const groups: Array<{ el: HTMLElement | null; made: HTMLElement[] }> = [{ el: null, made: [] }];
    for (const el of this.host.querySelectorAll<HTMLElement>('[data-id],p,div,h1,h2,h3,h4,h5,h6,blockquote,pre,li')) {
      const id = el.dataset.id;
      if (this.#blockOf(el.parentNode!)) continue;                 // inside a block: part of it
      if (id && !seen.has(id)) { seen.add(id); groups.push({ el, made: [] }); continue; }
      if (!id && el.querySelector('[data-id]')) continue;          // a wrapper round real blocks
      groups[groups.length - 1].made.push(el);
    }
    const work = groups.filter(g => g.made.length);
    if (!work.length) return;
    const by = this.#by();
    if (!this.#wide) { this.#wide = true; this.store.breakRun(); this.#runId = null; }
    this.#runId ??= `type:lines:${Date.now()}`;
    const c = this.caret();
    let caret: Caret | null = c;
    this.store.commit(d => {
      for (const { el, made } of work) {
        const i = el ? d.body.findIndex(b => b.id === el.dataset.id) : -1;
        const prev = d.body[i];
        const blocks = made.map(m => {
          const id = uid() + uid('').slice(1);
          const tag = m.tagName.toLowerCase();
          const kind = (m.dataset.kind && m.dataset.kind in TAG ? m.dataset.kind
            : /^h[1-3]$/.test(tag) ? tag : tag === 'blockquote' ? 'quote' : tag === 'li' ? m.parentElement?.tagName === 'OL' ? 'ol' : 'ul' : 'para') as Block['kind'];
          if (caret && c && sel.anchorNode && m.contains(sel.anchorNode)) caret = { ...c, id };
          m.dataset.id = id; m.dataset.kind = kind;
          return readBlock(m, { id, kind, text: '', ...(isList(kind) && prev?.level ? { level: prev.level } : {}) });
        });
        if (!prev || !el) { d.body.splice(i + 1, 0, ...blocks); continue; }
        // the block was cut in two: what is after the cut is the end of the last piece
        const head = readBlock(el, prev), last = blocks.length - 1;
        let same = 0;
        while (same < head.text.length && head.text[same] === prev.text[same]) same++;
        let end = 0;
        while (end < prev.text.length - same && end < blocks[last].text.length
          && prev.text[prev.text.length - 1 - end] === blocks[last].text[blocks[last].text.length - 1 - end]) end++;
        const cut = prev.text.length - end;
        const before = spliceKeep(prev, 0, cut), after = { ...spliceKeep(prev, cut, prev.text.length), id: blocks[last].id };
        const track = (x: Block, y: Block) => by ? trackEdit(x, y, by.by, by.at) : y;
        const out = [track(before, head), ...blocks.map((b, n) => track(n === last ? after : { ...b, text: '', marks: undefined }, b))];
        commentsOnSplit(d, prev.id, cut, prev.text.length, blocks[last].id);
        commentsOnEdit(d, prev.id, before.text, out[0].text);
        commentsOnEdit(d, blocks[last].id, after.text, out[out.length - 1].text);
        d.body.splice(i, 1, ...out);
      }
    }, { run: this.#runId });
    if (by) { this.render(); this.setCaret(caret); }
    this.onChange?.();
  }

  // ───────────────────────────────────────────────────── ranges across blocks

  /**
   * Both ends of the selection in model coordinates, when the single-block
   * path cannot handle it: the ends lie in different blocks, or one of them
   * sits outside every block.
   * Null for a caret, or for a selection inside one block.
   */
  #span(): { a: { id: string; at: number }; b: { id: string; at: number } } | null {
    const sel = getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!this.host.contains(r.startContainer) || !this.host.contains(r.endContainer)) return null;
    const inA = this.#blockOf(r.startContainer), inB = this.#blockOf(r.endContainer);
    if (inA && inA === inB) return null;
    const a = this.#resolve(r.startContainer, r.startOffset, 'start');
    const b = this.#resolve(r.endContainer, r.endOffset, 'end');
    if (!a || !b) return null;
    const body = this.store.doc.body;
    if (body.findIndex(x => x.id === a.id) > body.findIndex(x => x.id === b.id)) return null;   // nothing selected
    return { a: { id: a.id, at: a.at }, b: { id: b.id, at: b.at } };
  }

  /**
   * A selection boundary as (block id, offset, side of any atom there). Inside
   * a block it is the caret's own reading; between blocks (Chrome puts Select
   * All's end on the paper itself when a table starts or ends the document) it
   * snaps to the nearest block INSIDE the selection: the start to the
   * beginning of the next block, the end to the end of the previous one.
   */
  #resolve(node: Node, offset: number, side: 'start' | 'end'): Spot | null {
    const own = this.#blockOf(node);
    if (own) return this.#spot(own, node, offset);
    const point = document.createRange();
    point.setStart(node, offset);
    const els = [...this.host.querySelectorAll<HTMLElement>('[data-id]')].filter(el => this.#blockOf(el.parentNode!) === null);
    if (side === 'start') {
      const el = els.find(x => point.comparePoint(x, 0) >= 0);
      return el ? { id: el.dataset.id!, at: 0, left: {} } : null;
    }
    const el = els.filter(x => point.comparePoint(x, x.childNodes.length) <= 0).pop();
    return el ? this.#spot(el, el, el.childNodes.length) : null;
  }

  /**
   * Replace everything from `a` to `b` with `text` (and, for Enter, a split
   * after it) — ONE commit, so ONE ⌘Z puts back exactly what was selected.
   *
   * The first block keeps its identity and the last block's remainder is
   * joined onto it, the same rule Backspace at a block's start follows; the
   * blocks between are removed. Two cases keep the structure instead and only
   * clear the selected text: a range that touches a table (fusing a cell with a
   * paragraph would break the grid) and a tracked document (the deletion is
   * recorded as struck-through text, and a paragraph break cannot be).
   */
  #replaceSpan(a: Spot, b: Spot, text: string, split: boolean): void {
    const by = this.#by();
    // typed text arrives here as one line; a line break would need a split
    const line = text.replace(/\r?\n/g, ' ');
    const src = this.store.block(a.id);
    // what is typed over words looks like the first of them
    const style = src && line ? typedMarks(src, a.at, a.id !== b.id || a.at < b.at) : [];
    this.#structural(d => {
      const p = deleteSpan(d, a, b, line, by);
      if (!p) return null;
      const blk = d.body[p.k];
      if (style.length) blk.marks = normalize([...(blk.marks ?? []), ...style.map(m => ({ ...m, from: p.at - line.length, to: p.at }))], blk.text.length);
      const tailId = split ? splitIn(d, p.k, p.at, line ? undefined : a.left) : null;
      return tailId ? { id: tailId, at: 0 } : { id: blk.id, at: p.at, left: line ? undefined : a.left };
    }, a.id === b.id && !split ? { scope: { block: a.id } } : {});
  }

  /** Whom a tracked edit made now belongs to; null when the document is not tracked. */
  #by(): By {
    return tracking(this.store.doc) ? { by: knownAuthor() || 'Anonymous', at: new Date().toISOString() } : null;
  }

  /**
   * One structural edit: one commit, one undo step, redrawn, the caret where
   * `fn` says. Undo puts the caret back where the edit began (`before`), since
   * the block the edit left it in may be gone.
   */
  #structural(fn: (d: TypeDoc) => Caret | null, o: { before?: Spot | null; scope?: Scope; run?: string } = {}): void {
    const from = o.before === undefined ? this.caret() : o.before;
    const carets: Carets = { before: from && { id: from.id, at: from.at, left: 'left' in from ? from.left : undefined }, after: null };
    this.store.breakRun();
    this.#runId = o.run ?? null;                           // typing that goes on from here is part of it
    if (o.run) this.#runCarets = carets;
    this.store.commit(d => { carets.after = fn(d); }, { scope: o.scope, carets, run: o.run });
    this.render();
    this.setCaret(carets.after);
    this.onChange?.();
  }

  #splitBlock(c: Caret): void {
    const i = this.store.doc.body.findIndex(b => b.id === c.id);
    if (i < 0) return;
    this.#structural(d => {
      const tailId = splitIn(d, i, c.at, c.left);
      return tailId ? { id: tailId, at: 0 } : null;
    });
  }

  /**
   * Join block `i` onto block `i - 1`: Backspace at the start of `i`, or
   * forward Delete at the end of `i - 1`. The earlier block keeps its identity.
   *
   * A table cell or a block with no text (a picture, a formula, a contents
   * list) is not joined: fusing a paragraph into a cell breaks the grid, and
   * fusing it into a picture put its words where nothing renders them. The
   * key does nothing there, as it does at a cell's edge in every word
   * processor.
   */
  #join(i: number): void {
    const body = this.store.doc.body;
    const prev = body[i - 1], cur = body[i];
    if (!prev || !cur) return;
    if (prev.kind === 'cell' || cur.kind === 'cell' || !TEXT_KINDS.has(prev.kind) || !TEXT_KINDS.has(cur.kind)) return;
    const at = prev.text.length;
    const merged = joinBlocks(prev, cur);
    this.store.breakRun();
    this.#runId = null;
    this.store.commit(d => {
      d.body.splice(i - 1, 2, merged);
      commentsOnMerge(d, prev.id, cur.id, at);
    });
    this.render();
    this.setCaret({ id: merged.id, at, left: atomsAt(prev, at) });
    this.onChange?.();
  }

  // ────────────────────────────────────────────────────────── formatting

  /** ⌘B and friends, applied to the model and re-rendered. */
  toggle(t: MarkType, href?: string): void {
    const c = this.caret();
    if (!c || c.to === undefined || c.to === c.at) return;   // nothing selected
    const from = Math.min(c.at, c.to), to = Math.max(c.at, c.to);
    const blk = this.store.block(c.id);
    if (!blk) return;
    this.store.breakRun();
    this.#runId = null;
    this.store.commit(d => {
      const i = d.body.findIndex(b => b.id === c.id);
      if (i < 0) return;
      const b = d.body[i];
      const marks = toggleMark(b.marks ?? [], b.text.length, from, to, t, href);
      if (marks.length) b.marks = marks; else delete b.marks;
    }, { scope: { block: c.id } });
    this.render();
    this.setCaret(c);
    this.onChange?.();
  }

  /**
   * Set the typeface and/or size across the selection.
   *
   * Mirrors toggle(), but it is not a toggle: a font has a VALUE, so choosing
   * Verdana over a Georgia run replaces it rather than turning something on
   * and off. Pass null for an attribute to clear it back to the document
   * default; leave it undefined to change only the other one.
   */
  setFontOn(attrs: FontAttrs): void {
    const c = this.caret();
    if (!c || c.to === undefined || c.to === c.at) return;   // nothing selected
    const from = Math.min(c.at, c.to), to = Math.max(c.at, c.to);
    if (!this.store.block(c.id)) return;
    this.store.breakRun();
    this.#runId = null;
    this.store.commit(d => {
      const i = d.body.findIndex(b => b.id === c.id);
      if (i < 0) return;
      const b = d.body[i];
      const marks = setFont(b.marks ?? [], b.text.length, from, to, attrs);
      if (marks.length) b.marks = marks; else delete b.marks;
    }, { scope: { block: c.id } });
    this.render();
    this.setCaret(c);
    this.onChange?.();
  }

  /** The typeface across the selection — a value, 'mixed', or nothing. */
  fontOfSelection(): { family: string | 'mixed' | undefined; size: number | 'mixed' | undefined } {
    const c = this.caret();
    const blk = c ? this.store.block(c.id) : undefined;
    if (!c || !blk) return { family: undefined, size: undefined };
    const from = Math.min(c.at, c.to ?? c.at), to = Math.max(c.at, c.to ?? c.at);
    return fontAcross(blk.marks ?? [], from, to);
  }

  /** Change a block's kind — paragraph, heading, quote. */
  /**
   * Insert a table at the caret: `rows` x `cols` empty cells, header row first.
   *
   * Every cell is a block, so this is an ordinary splice into `body` — nothing
   * about the caret, the redline or pagination has to learn what a table is.
   */
  insertTable(rows = 3, cols = 3): void {
    const c = this.caret();
    if (!c) return;
    const i = this.store.doc.body.findIndex(b => b.id === c.id);
    if (i < 0) return;
    const table = uid();
    const cells: Block[] = [];
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        cells.push({ id: uid(), kind: 'cell', text: '',
                     cell: { table, cols, ...(r === 0 ? { head: true } : {}) } });
      }
    }
    this.store.breakRun();
    this.#runId = null;
    // An empty paragraph at the caret is consumed; anything with text keeps its
    // place and the table lands after it.
    const here = this.store.doc.body[i];
    const at = here.text === '' && here.kind === 'para' ? i : i + 1;
    const drop = here.text === '' && here.kind === 'para' ? 1 : 0;
    this.store.commit(d => { d.body.splice(at, drop, ...cells); });
    this.render();
    this.setCaret({ id: cells[0].id, at: 0 });
    this.onChange?.();
  }

  /**
   * Tab inside a table moves to the next cell, and off the last cell adds a
   * row — the behaviour every table editor has, and the one that makes a table
   * fillable without reaching for the mouse.
   */
  #nextCell(back: boolean): boolean {
    const c = this.caret();
    if (!c) return false;
    const body = this.store.doc.body;
    const i = body.findIndex(b => b.id === c.id);
    const here = body[i];
    if (i < 0 || here?.kind !== 'cell' || !here.cell) return false;
    const step = back ? -1 : 1;
    const next = body[i + step];
    if (next?.kind === 'cell' && next.cell?.table === here.cell.table) {
      this.setCaret({ id: next.id, at: 0 });
      return true;
    }
    if (back) return true;                       // at the first cell: stay put
    // off the end: append one row
    const { table, cols } = here.cell;
    const fresh: Block[] = Array.from({ length: cols }, () =>
      ({ id: uid(), kind: 'cell' as const, text: '', cell: { table, cols } }));
    this.store.breakRun();
    this.store.commit(d => { d.body.splice(i + 1, 0, ...fresh); });
    this.render();
    this.setCaret({ id: fresh[0].id, at: 0 });
    this.onChange?.();
    return true;
  }

  /** Insert a picture at the caret as its own block. */
  insertImage(image: { src: string; alt?: string }): void {
    const c = this.caret();
    if (!c) return;
    const i = this.store.doc.body.findIndex(b => b.id === c.id);
    if (i < 0) return;
    const here = this.store.doc.body[i];
    const block: Block = { id: uid(), kind: 'image', text: '', image: { ...image } };
    // a following paragraph, so there is somewhere to type after the picture —
    // an image as the last block leaves the caret nowhere to go
    const after: Block = { id: uid(), kind: 'para', text: '' };
    const empty = here.kind === 'para' && here.text === '';
    this.store.breakRun();
    this.#runId = null;
    this.store.commit(d => { d.body.splice(empty ? i : i + 1, empty ? 1 : 0, block, after); });
    this.render();
    this.setCaret({ id: after.id, at: 0 });
    this.onChange?.();
  }

  /** Empty list item + Enter: outdent one level, or leave the list entirely. */
  #exitList(c: Caret): void {
    this.store.breakRun();
    this.#runId = null;
    this.store.commit(d => {
      const b = d.body.find(x => x.id === c.id);
      if (!b) return;
      const lv = b.level ?? 0;
      if (lv > 0) b.level = lv - 1 || undefined;
      else { b.kind = 'para'; delete b.level; }
    }, { scope: { block: c.id } });
    this.render();
    this.setCaret(c);
    this.onChange?.();
  }

  /**
   * Indent or outdent a list item.
   *
   * An item may only ever be one level deeper than the item above it. Allowing
   * a jump would produce a list whose first child is nested two deep, which the
   * renderer has to express as two <ul>s with nothing between them — legal HTML
   * that reads as a bug.
   */
  indent(by: 1 | -1): boolean {
    const c = this.caret();
    if (!c) return false;
    const i = this.store.doc.body.findIndex(b => b.id === c.id);
    if (i < 0) return false;
    const b = this.store.doc.body[i];
    if (!isList(b.kind)) return false;
    const cur = b.level ?? 0;
    const prev = i > 0 ? this.store.doc.body[i - 1] : undefined;
    const ceiling = prev && isList(prev.kind) ? (prev.level ?? 0) + 1 : 0;
    const next = Math.max(0, Math.min(by > 0 ? ceiling : cur - 1, MAX_LIST_LEVEL));
    if (next === cur) return false;
    this.store.breakRun();
    this.store.commit(d => {
      const t = d.body.find(x => x.id === c.id);
      if (t) { if (next) t.level = next; else delete t.level; }
    }, { scope: { block: c.id } });
    this.render();
    this.setCaret(c);
    this.onChange?.();
    return true;
  }

  setKind(kind: Block['kind']): void {
    const c = this.caret();
    if (!c) return;
    this.store.breakRun();
    this.store.commit(d => {
      const b = d.body.find(x => x.id === c.id);
      if (!b) return;
      b.kind = kind;
      // a level left behind on a paragraph is dead data that reappears the
      // moment somebody makes it a list again, at a depth they did not choose
      if (!isList(kind)) delete b.level;
    }, { scope: { block: c.id } });
    this.render();
    this.setCaret(c);
    this.onChange?.();
  }

  // ───────────────────────────────────────────────────────────── keys

  #keydown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.keyCode !== 229) this.#over();                   // 229: a key the input method has taken
    this.#snap();
    if (this.#toLineEdge(e)) { e.preventDefault(); return; }
    // Tab indents a list item. It is NOT swallowed elsewhere: in a document
    // that is not a list, Tab must still move focus out of the editor, which is
    // the only way a keyboard user leaves it.
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // A table cell claims Tab first: inside a grid it means "next cell", and
      // indenting a cell would mean nothing.
      if (this.#nextCell(e.shiftKey) || this.indent(e.shiftKey ? -1 : 1)) e.preventDefault();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      this.step(e.shiftKey);
      return;
    }
    if (k === 'b' || k === 'i' || k === 'u') {
      e.preventDefault();
      this.toggle(k === 'b' ? 'b' : k === 'i' ? 'i' : 'u');
    }
  };

  /** One step of undo, or of redo, and the caret where that edit was. */
  step(redo: boolean): void {
    this.settle();
    const used = this.host.contains(document.activeElement);
    const stepped = redo ? this.store.redo() : this.store.undo();
    const c = used ? this.#moved(this.caret()) : null;
    this.render();
    const to = stepped && used ? this.store.steppedTo : null;
    this.setCaret(to && this.#el(to.id) ? to : c);
    this.onChange?.();
  }

  /**
   * The marks in force at the caret.
   *
   * The same answer `onSelection` pushes, available to ASK for. A panel that
   * rebuilds itself needs the state at the moment it rebuilds, and a single
   * push callback can only have one subscriber — so a second consumer either
   * hijacks it or mirrors it into a variable that is stale by definition.
   */
  activeMarks(): Set<MarkType> {
    const c = this.caret();
    if (!c) return new Set();
    const blk = this.store.block(c.id);
    if (!blk) return new Set();
    return activeAt(blk.marks ?? [], c.to !== undefined ? Math.min(c.at, c.to) + 1 : c.at);
  }

  #selectionChange = (): void => {
    if (!this.#pressed) this.#snap();
    if (!this.onSelection) return;
    const marks = this.activeMarks();
    if (!this.caret()) return;
    this.onSelection(marks);
  };

  destroy(): void {
    this.host.removeEventListener('beforeinput', this.#beforeInput);
    this.host.removeEventListener('input', this.#input);
    this.host.removeEventListener('keydown', this.#keydown);
    this.host.removeEventListener('dragstart', this.#dragStart);
    this.host.removeEventListener('dragend', this.#dragEnd);
    this.host.removeEventListener('drop', this.#drop);
    this.host.removeEventListener('copy', this.#copy);
    this.host.removeEventListener('cut', this.#copy);
    this.host.removeEventListener('compositionstart', this.#composeStart);
    this.host.removeEventListener('compositionend', this.#composeEnd);
    document.removeEventListener('selectionchange', this.#selectionChange);
    document.removeEventListener('mousedown', this.#mouse, true);
    document.removeEventListener('mouseup', this.#mouse, true);
  }
}

export { TAG, renderBlock };
export type { TypeDoc };
