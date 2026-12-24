// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// THE REDLINE SURFACE — comparing the live document against a chosen BASE,
// computed once per "Review changes…" click.
//
// There are two bases now. A SNAPSHOT (`startReview`) is a revision of this
// document, so the redline can be resolved — accept and reject mean something,
// each on its own change in the document as it is now (redlinelive.ts). A
// COMPARISON (`showComparison`, driven by compare.ts) is against another FILE,
// and is a VIEW only: see `heading` below for why that is not the same feature
// with a flag.
//
// NOT review.ts. review.ts's tracked changes are live, per-edit, and always
// current — driven by `ins`/`del` marks the document itself carries. This is
// the opposite kind of review: retrospective, computed on demand by
// redline.ts's word-level diff against a saved `doc.revisions` entry, with no
// marks in the document at all. Both are real features and both belong in the
// Review tab; they used to share ONE div (main.ts's old `buildReview` painted
// straight into review.ts's `reviewPanel` by id) and each one's repaint erased
// the other's — review.ts's panel repaints on every store event, and a
// snapshot redline's own Accept/Reject buttons commit to the store, so
// resolving one redline change wiped the redline UI showing it. This module
// gets its OWN host (`redlinePanel`, a sibling section of the Review tab,
// declared in main.ts beside `reviewPanel`) so painting one can never reach
// the other's div.
//
// Registered through the feature registry (registerPanel) rather than reached
// by id from main.ts — the whole reason the two features could collide in the
// first place was main.ts's old `buildReview` doing `getElementById` on a div
// another module also owns. A panel that only ever receives its own host
// element as an argument cannot make that mistake.

import './redlineview.css';
import { registerPanel, type FeatureContext } from './features.ts';
import { describe, type Change, type ChangeSet } from './redline.ts';
import { accept, edits, isDone, now, oneBlock, openSession, reject, type Session } from './redlinelive.ts';
import { uid } from './model.ts';
import { t } from './i18n.ts';

const esc = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const el = (tag: string, cls?: string): HTMLElement => {
  const n = document.createElement(tag); if (cls) n.className = cls; return n;
};

// Module state: the in-progress redline session. `null` until the reviewer
// takes a Snapshot and runs Review.
let currentSet: ChangeSet | null = null;
/** the review that `currentSet` is the list of; null for a comparison, which is only a view */
let session: Session | null = null;
let baseLabel = '';

/**
 * WHERE THE BASE CAME FROM, which decides whether the redline is RESOLVABLE.
 *
 * A snapshot redline is resolvable: the base is a revision of THIS document,
 * so "reject" means restore what this document said a moment ago. A comparison
 * against ANOTHER FILE is not: rejecting there would mean adopting a different
 * document's text wholesale, and comparing is a VIEW — the same rule the theme and the locale follow. So the buttons are
 * not merely disabled in that mode, they are not offered, and `heading`/`note`
 * say what is on screen instead.
 *
 * These are THUNKS, not strings. registerPanel's `label` learned the same
 * lesson: a string resolved when the comparison starts is frozen at that
 * locale, and the About picker rebuilds the workspace under it.
 */
let heading: (() => string) | null = null;
let note: (() => string) | null = null;

// Set on mount, so the two actions below (which don't themselves commit to the
// store — computing a redline is a pure read) and Accept can still ask the
// panel to repaint. Reject DOES commit, and every panel's `update` is already
// wired to `store.on` by main.ts's render loop, so those repaint for free —
// this ref only covers the moment nothing in the store changed yet.
let repaint: (() => void) | null = null;

/** ⋯ → Snapshot: record the document as it stands now, the base a later Review compares against. */
export function takeSnapshot(ctx: FeatureContext): void {
  const label = `Revision ${ctx.store.doc.revisions.length + 1}`;
  // A Snapshot is a RECORD, not an edit: it is signed history, so ⌘Z must not
  // take it back (an undo that removed one would silently change what every
  // signature covers). Off the undo stack — safe because a document-level undo
  // keeps history live (store.ts #apply), so undoing an earlier edit never
  // removes a revision either.
  ctx.store.commit(d => {
    d.revisions.push({ id: uid('rev'), at: new Date().toISOString(), label,
                       body: JSON.parse(JSON.stringify(d.body)) });
  }, { undoable: false });
  ctx.toast(`${label} recorded — edit, then Review`);
}

/** ⋯ → Review changes…: redline the live document against the latest snapshot. */
export function startReview(ctx: FeatureContext): void {
  if (!ctx.store.doc.revisions.length) { ctx.toast('Take a Snapshot first, then edit, then Review'); return; }
  const base = ctx.store.doc.revisions[ctx.store.doc.revisions.length - 1];
  session = openSession(ctx.store.doc, base.body, ctx.store.doc.meta?.author || 'you');
  currentSet = session.set;
  baseLabel = base.label;
  heading = null;
  note = null;
  ctx.showPanel('review');
  repaint?.();
}

/**
 * Show a redline whose base is NOT a snapshot of this document — today, another
 * file the reader picked (compare.ts).
 *
 * The caller owns the diff and every word on screen; this only paints. That
 * split is deliberate: the direction of a comparison is the one thing a reader
 * cannot recover from the cards themselves (an insertion and a deletion look
 * identical read backwards), so whoever chose the direction is also the one who
 * writes the sentence naming it, rather than this file guessing from a label.
 */
export function showComparison(ctx: FeatureContext, o: {
  set: ChangeSet;
  /** the sentence naming the direction, e.g. “7 changes from “x.html” to this document” */
  heading: () => string;
  /** an optional caveat beneath it — a different docId, repairs made on read */
  note?: () => string;
}): void {
  currentSet = o.set;
  session = null;                   // a view: there is nothing to accept or reject
  baseLabel = '';
  heading = o.heading;
  note = o.note ?? null;
  ctx.showPanel('review');
  repaint?.();
}

/**
 * Accept or reject these changes, each on its own, in the document as it is
 * now. Accepting changes nothing in it: the change is already there. One that
 * was edited since is left as it is, still undecided, and the person is told.
 */
function decide(ctx: FeatureContext, s: Session, changes: Change[], yes: boolean): void {
  const doc = () => ctx.store.doc;
  const was = now(s, doc()), todo = changes.filter(c => !isDone(s, c, doc(), was));
  let left = todo.length;
  if (yes) left = accept(s, todo, doc());
  else if (!edits(s, todo, doc(), was)) left = reject(s, todo, doc());   // nothing for ⌘Z to take back
  else {
    // Words and formatting in one paragraph are a step of that paragraph, as
    // typing is: undoing it leaves alone what others wrote elsewhere since.
    const id = oneBlock(s, todo, doc(), was);
    ctx.store.commit(d => { left = reject(s, todo, d); }, { scope: id === null ? 'doc' : { block: id } });
    ctx.refresh();
  }
  repaint?.();
  const is = now(s, doc()), total = s.set.changes.length, done = s.set.changes.filter(c => isDone(s, c, doc(), is)).length;
  ctx.toast(left === 1 ? t('This part was edited after you opened the review, so it was left as it is. Choose “Review changes…” again to see it as it is now.')
    : left ? t('{n} parts were edited after you opened the review, so they were left as they are. Choose “Review changes…” again to see them as they are now.', { n: left })
    : done === total ? t('All changes resolved') : t('{done} of {total} resolved', { done, total }));
}

function paint(host: HTMLElement, ctx: FeatureContext): void {
  host.replaceChildren();
  // another document was opened over the one under review
  if (session && session.docId !== ctx.store.doc.docId) { session = null; currentSet = null; }

  if (!currentSet) {
    const hint = el('div', 't-hint');
    hint.textContent = ctx.store.doc.revisions.length
      ? 'Snapshot recorded. Edit the document, then choose "Review changes…" from ⋯ to redline against it.'
      : 'Take a Snapshot from ⋯, edit the document, then "Review changes…" redlines it against that point.';
    host.appendChild(hint);
    return;
  }

  const head = el('div', 't-hint');
  head.textContent = heading ? heading()
    : currentSet.changes.length
      ? `${currentSet.changes.length} change${currentSet.changes.length > 1 ? 's' : ''} since ${baseLabel}`
      : `No changes since ${baseLabel}. Edit the document, then press Review again.`;
  head.style.marginBottom = note ? '4px' : '9px';
  host.appendChild(head);
  if (note) {
    const n = el('div', 't-hint t-redline-note');
    n.textContent = note();
    host.appendChild(n);
  }
  if (!currentSet.changes.length) return;

  // A view-only comparison stops here and shows the cards. Offering a disabled
  // Accept would read as "not yet", when the truth is that this base is not
  // something this document can be resolved against at all.
  const s = session;
  if (!s) {
    for (const c of currentSet.changes) host.appendChild(card(c, false));
    return;
  }

  const bar = el('div'); bar.style.cssText = 'display:flex;gap:6px;margin-bottom:9px';
  for (const [text, val] of [['Accept all', true], ['Reject all', false]] as const) {
    const b = el('button') as HTMLButtonElement;
    b.type = 'button';
    b.textContent = text; b.style.flex = '1';
    b.disabled = ctx.store.locked;
    b.addEventListener('click', () => decide(ctx, s, s.set.changes, val));
    bar.appendChild(b);
  }
  host.appendChild(bar);

  const at = now(s, ctx.store.doc);
  for (const c of currentSet.changes) {
    const done = isDone(s, c, ctx.store.doc, at), box = card(c, done);
    const btns = el('div', 'btns');
    for (const [text, val] of [['Accept', true], ['Reject', false]] as const) {
      const b = el('button') as HTMLButtonElement;
      b.type = 'button';
      b.textContent = text;
      b.disabled = done || ctx.store.locked;
      b.addEventListener('click', () => decide(ctx, s, [c], val));
      btns.appendChild(b);
    }
    box.appendChild(btns);
    host.appendChild(box);
  }
}

/** One change, as the reviewer reads it. */
function card(c: Change, done: boolean): HTMLElement {
  const box = el('div', 't-card');
  if (done) box.classList.add('done');
  const what = c.kind === 'text'
    ? `${c.removed ? `<del>${esc(c.removed)}</del>` : ''}${c.added ? `<ins>${esc(c.added)}</ins>` : ''}`
    : esc(describe(c));
  box.innerHTML = `<div class="who">${esc(c.author)} · ${c.kind}</div><div class="what">${what}</div>`;
  return box;
}

registerPanel({
  id: 'redline',
  label: 'Snapshot redline',
  // a SECTION of the Review tab, beside tracked changes and signatures — but
  // its OWN div (see the file header): review.ts already owns `reviewPanel`
  // and repaints it on every store event, which is exactly what made the old
  // shared-host version of this feature erase itself.
  host: 'redlinePanel',
  order: 30,
  mount(host, ctx) {
    repaint = () => paint(host, ctx);
    repaint();
  },
  update(host, ctx) { paint(host, ctx); },
});
