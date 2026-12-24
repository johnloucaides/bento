// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Document state and undo.
//
// TWO THINGS THIS GETS RIGHT ON PURPOSE.
//
// 1. SCOPED SNAPSHOTS. bento/spaces measured the naive version: stringifying
//    the whole document on every checkpoint left an undo depth of NINE on a
//    200-page handbook, because nine snapshots exhausted the memory budget. A
//    typing run here records only the BLOCK it touched. That is fast and deep —
//    and it is only correct while the mutation touched nothing else, so `doc`
//    stays the default and callers must ASK for the narrow scope. Comments on
//    that block move with its text, so where they were is part of the snapshot.
//
// 2. PRESENTATION IS NOT AN EDIT. Repagination, typesetting and footnote
//    placement all mutate the DOM and none of them mutate the document, so they
//    cannot enter the undo stack — there is no path from them to `commit`. The
//    spike proved this matters: five typed characters must cost five undo
//    presses, not five plus however many times the page re-laid-out.

import type { AtomCounts } from './blocksplice.ts';
import type { Block, TypeDoc } from './model.ts';
import { copyIsReceiveOnly } from './model.ts';
import { pinsOf, repin, type Pins } from './comments.ts';
import { FROM_LIVE, applyRestore, type RestoreDirection } from '../../kernel/src/docfields.ts';
import { RESTORE_RULES } from './restorerules.ts';
import { share, beyond } from './undosnap.ts';

/** Where the caret was before an edit and after it, for undo and redo to put it back. */
export interface Carets { before: CaretAt | null; after: CaretAt | null }
interface CaretAt { id: string; at: number; left?: AtomCounts }

/** `held`: the bytes this step keeps that the next newer one does not; absent until there is a newer one. */
type Snap = { carets?: Carets; held?: number } & (
  | { kind: 'doc'; doc: TypeDoc }
  | { kind: 'block'; id: string; index: number; block: Block; pins: Pins });

export type Scope = 'doc' | { block: string };
type Listener = (doc: TypeDoc) => void;

const LIMIT = 200;
/**
 * What the undo steps may hold together, in bytes, beside the document itself:
 * steps share what they have in common (undosnap.ts), so this counts each
 * picture that was replaced, not each step that has it. The newest step is
 * always kept, whatever it weighs: a budget that could empty the stack would
 * be an undo that stops working in the documents that need it most.
 */
const UNDO_BYTES = 384 * 1024 * 1024;

/**
 * What undo and redo must NEVER move: the open file's identity and capability.
 *
 * A whole-document snapshot carries every field the document had, so swapping
 * one in used to roll these back too — measured on this code before the fix:
 * "Reset access" then ⌘Z put the REVOKED room key back (a copy you had just
 * cut off could rejoin the next time you went live), and "Stop sharing" then
 * ⌘Z turned sharing back on. ⌘Z means "undo what I wrote", not "undo who this
 * file is or who may reach it".
 *
 * So undo/redo move CONTENT and take these from the live document:
 *   docId    — identity; regenerating or reverting it orphans autosave,
 *              recovery and sync for the file
 *   collab   — the room, its keys and whether it is on: capability, and the
 *              thing #588's read-only lock reads, so undo can never unlock a
 *              view-only copy
 *   readonly — the file's mode
 * Now the shared kernel list (kernel/src/docfields.ts), re-exported here. The
 * kernel superset also carries `template`, which type has no field for — keeping
 * a field the document never has is a no-op.
 *
 * Consequence worth knowing: undoing a whole-document REPLACE (Replace from
 * JSON, loadDoc, restoring a recovery snapshot) brings back the earlier
 * CONTENT under the identity that replace brought in — identity is not
 * undoable, whichever action changed it. bento/slides behaves the same.
 */
export { FROM_LIVE };

export function keepLiveIdentity(doc: TypeDoc, live: TypeDoc): void {
  const d = doc as unknown as Record<string, unknown>;
  const l = live as unknown as Record<string, unknown>;
  for (const k of FROM_LIVE) {
    if (l[k] !== undefined) d[k] = l[k];
    else delete d[k];
  }
}

export class Store {
  #doc: TypeDoc;
  #undo: Snap[] = [];
  #redo: Snap[] = [];
  #listeners = new Set<Listener>();
  /** the open coalescing run, so a burst of typing is ONE undo step */
  #run: string | null = null;

  readonly #undoBytes: number;

  constructor(doc: TypeDoc, undoBytes = UNDO_BYTES) { this.#doc = doc; this.#undoBytes = undoBytes; this.#relock(); }

  /**
   * True while the document is a RECEIVE-ONLY copy (a view-only reader, or a
   * live-show audience member). User edits are refused; see `commit`.
   *
   * DERIVED from the document and recomputed on every change, never set once
   * at boot. A copy can arrive in a running editor by load, by `loadDoc`, by
   * restoring a recovery snapshot, or by undoing a replace — and bento/slides
   * found the version of this lock that was decided only at build time, which
   * a dropped-in reader copy simply walked past. Deriving it means there is no
   * path to forget.
   */
  #locked = false;
  get locked(): boolean { return this.#locked; }
  #relock(): void { this.#locked = copyIsReceiveOnly(this.#doc.collab); }

  get doc(): TypeDoc { return this.#doc; }
  get canUndo(): boolean { return this.#undo.length > 0; }
  get canRedo(): boolean { return this.#redo.length > 0; }
  /** depth, for diagnostics and for proving the scoped-snapshot claim */
  get undoDepth(): number { return this.#undo.length; }

  on(fn: Listener): () => void { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  #emit() { this.#relock(); for (const fn of this.#listeners) fn(this.#doc); }

  #snap(scope: Scope): Snap {
    const index = scope === 'doc' ? -1 : this.#doc.body.findIndex(b => b.id === scope.block);
    if (scope === 'doc' || index < 0) return this.#whole(this.#newest()?.doc);
    return { kind: 'block', id: scope.block, index, block: share(this.#doc.body[index]), pins: pinsOf(this.#doc, scope.block) };
  }

  /** The whole document as it is, sharing what it has in common with `near`. */
  #whole(near?: TypeDoc): Snap { return { kind: 'doc', doc: share(this.#doc, near) }; }

  /** The newest whole-document step. */
  #newest(): (Snap & { kind: 'doc' }) | undefined {
    for (let i = this.#undo.length - 1; i >= 0; i--) { const s = this.#undo[i]; if (s.kind === 'doc') return s; }
    return undefined;
  }

  #push(s: Snap) {
    this.#undo.push(s);
    if (this.#undo.length > LIMIT) this.#undo.shift();
    this.#redo.length = 0;
    this.#trim();
  }

  /**
   * Drop the oldest steps while together they hold more than the budget. The
   * newest whole-document step is not counted: it is the document as it was a
   * moment ago, so nearly all of it is in the open document too.
   */
  #trim() {
    let newer: TypeDoc | undefined, total = 0;
    for (let i = this.#undo.length - 1; i >= 0; i--) {
      const s = this.#undo[i];
      if (s.held === undefined && s.kind === 'doc' && newer) s.held = beyond(s.doc, newer);
      if (s.held === undefined && s.kind === 'block' && i < this.#undo.length - 1) s.held = beyond(s.block, this.block(s.id));
      if (s.kind === 'doc') newer = s.doc;
      total += s.held ?? 0;
    }
    while (total > this.#undoBytes && this.#undo.length > 1) total -= this.#undo.shift()!.held ?? 0;
  }

  /**
   * Mutate the document.
   *
   * `run` names a coalescing group: successive commits with the SAME run share
   * one undo step, which is how a typed word is one press of ⌘Z rather than
   * five. Any commit without a run, or with a different one, closes the group.
   */
  commit(fn: (doc: TypeDoc) => void,
         opts: { scope?: Scope; run?: string; system?: boolean; undoable?: boolean; carets?: Carets } = {}): void {
    // A receive-only copy takes no USER edits — the relay would drop them, so
    // they would live only here and quietly diverge this file from the room it
    // claims to follow. `system` is for the sync session's own bookkeeping
    // (materialising a peer's published images, kernel session.ts
    // resolveBlobs), which a reader needs more than anyone: blocking it would
    // leave every reader looking at empty pictures.
    if (this.#locked && !opts.system) return;
    const scope = opts.scope ?? 'doc';
    const run = opts.run ?? null;
    // `undoable: false` is for HISTORY writes (⋯ → Snapshot): they are a record,
    // not an edit, so ⌘Z must not take them back. Safe only because a
    // document-level undo keeps history LIVE (#apply below): undoing an
    // earlier edit restores the content of before it, never the history.
    if (opts.undoable !== false && (run === null || run !== this.#run)) this.#push({ ...this.#snap(scope), carets: opts.carets });
    this.#run = opts.undoable === false ? this.#run : run;
    fn(this.#doc);
    this.#emit();
  }

  /** Whether a commit with this run would still join the last undo step. */
  inRun(run: string | null): boolean { return run !== null && run === this.#run; }

  /** End the current typing run, so the next edit starts a new undo step. */
  breakRun(): void { this.#run = null; }

  /**
   * Announce a change that was made to the document from OUTSIDE — a remote
   * collaborator's edit applied surgically by the sync session.
   *
   * Deliberately NOT `commit`: a remote edit must not land on this person's
   * undo stack. ⌘Z means "undo what I did", and pushing a snapshot here would
   * make it revert a colleague's paragraph instead — while also making their
   * edit re-appear on redo, which is worse.
   */
  touch(): void { this.#emit(); }

  /** Replace the whole document — loading a file, or restoring a revision. */
  /**
   * Restore a whole document, as ONE undoable step, in a direction:
   *   'back'     a version from About's version history
   *   'recover'  the crash-recovery banner's snapshot (a newer copy of this doc)
   * See restorerules.ts. A paste is not a restore — it uses replace().
   */
  restore(doc: TypeDoc, direction: RestoreDirection): void {
    this.#push(this.#whole(this.#newest()?.doc));
    this.#run = null;
    this.#doc = applyRestore(this.#doc, doc, direction, RESTORE_RULES[direction]);
    this.#emit();
  }

  replace(doc: TypeDoc): void {
    this.#push(this.#whole(this.#newest()?.doc));
    this.#run = null;
    this.#doc = doc;
    this.#emit();
  }

  #apply(s: Snap): Snap {
    if (s.kind === 'doc') {
      const inverse = this.#whole(s.doc);
      // Going BACK (undo or redo): content follows the snapshot, history stays
      // live, identity/mode/capability stay live (restorerules.ts). So undo
      // can never discard a revision, and comments undo like any edit.
      this.#doc = applyRestore(this.#doc, share(s.doc), 'back', RESTORE_RULES.back);
      return inverse;
    }
    // A block snapshot restores that block in place. If the block is gone (a
    // later whole-doc edit removed it) fall back to re-inserting at the index
    // it had, rather than dropping the user's text on the floor.
    const at = this.#doc.body.findIndex(b => b.id === s.id);
    if (at >= 0) {
      const now = this.#doc.body[at];
      const inverse: Snap = { kind: 'block', id: s.id, index: at, block: share(now), pins: pinsOf(this.#doc, s.id, s.pins) };
      this.#doc.body[at] = s.block;
      repin(this.#doc, s.id, now.text, s.block.text, s.pins);
      return inverse;
    }
    const index = Math.min(s.index, this.#doc.body.length);
    const inverse = this.#whole(this.#newest()?.doc);
    this.#doc.body.splice(index, 0, s.block);
    repin(this.#doc, s.id, s.block.text, s.block.text, s.pins);
    return inverse;
  }

  /** Where the last undo or redo left the caret; null when that edit did not say. */
  get steppedTo(): CaretAt | null { return this.#steppedTo; }
  #steppedTo: CaretAt | null = null;

  undo(): boolean {
    const s = this.#undo.pop();
    if (!s) return false;
    this.#redo.push({ ...this.#apply(s), carets: s.carets });
    // counted against `s`, which has gone: count it again when the next step comes
    const top = this.#newest();
    if (top) delete top.held;
    this.#steppedTo = s.carets?.before ?? null;
    this.#run = null;
    this.#emit();
    return true;
  }

  redo(): boolean {
    const s = this.#redo.pop();
    if (!s) return false;
    this.#undo.push({ ...this.#apply(s), carets: s.carets });
    this.#steppedTo = s.carets?.after ?? null;
    this.#run = null;
    this.#emit();
    return true;
  }

  block(id: string): Block | undefined { return this.#doc.body.find(b => b.id === id); }
}
