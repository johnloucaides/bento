// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento-sync for bento/type — the kernel engine, bound to this app's shape.
//
// A FACADE, as slides/src/sync/crdt.ts and spaces/src/sync/crdt.ts are. The
// engine lives in kernel/src/sync/crdt.ts and takes its document shape as
// property names, so one algebra serves three apps without any app's
// vocabulary living in the kernel.
//
// type is the first FLAT binding, and the first whose text is not on a child.
// Both of those were kernel changes (docs/DECISIONS.md, 2026-08-15) rather
// than anything this file works around.

export * from '../../../kernel/src/sync/crdt.ts';

import { SyncEngine, shape, historySyncKeys } from '../../../kernel/src/sync/crdt.ts';
import { TYPE_FIELDS } from '../docclass.ts';
import type { DocShape } from '../../../kernel/src/sync/crdt.ts';

/**
 * bento/type: the document holds `body`, a block holds its own `text`, and
 * there is nothing beneath a block.
 *
 * Frozen from the first shared file, exactly as the other two bindings are:
 * these strings are minted into every persisted SyncStateJSON and every relay
 * frame, so changing one would fork a document from its own copies.
 *
 * WHY FLAT. A word processor's document is a stream of prose poured into
 * pages; the structure lives in the block kinds and the pagination, not in the
 * container (model.ts says the same). There is no honest key to point
 * `children` at, so the shape says `null` rather than making every block carry
 * an empty array to satisfy the engine.
 *
 * WHY `text` IS NAMED. It is the property that gets the token RGA instead of a
 * last-writer-wins register — the difference between two people typing in one
 * paragraph and one of them silently losing their work. Both other apps put
 * their text on a child under the key `html`; type's is on the block itself
 * and is plain text, so it has to say so.
 *
 * WHY `OFFSETS`. `marks`, `notes`, `refs`, `cites` and `fields` are offsets INTO
 * that text, and they merge as whole-value registers while the text merges token
 * by token. Two people typing in one paragraph, both in front of a formula, left
 * its mark off by the other's letters: part of the source became plain text. The
 * shape names them, so the engine moves the winning list by the letters its
 * author had not seen (kernel DocShape.offsets). Still true: of two lists changed
 * at the same moment one wins whole, so a formula ONE of them added can lose its
 * mark. A copy from before this uses the offsets as sent.
 *
 * WHY `footnotes` IS DECLARED A MAP. A footnote's BODY lives in a doc-level
 * map keyed by note id, so it can outlive a re-flow of the paragraph that
 * references it (model.ts says so). As one whole-value register, two authors
 * adding a footnote each would keep both REFERENCES — those live on different
 * blocks and merge independently — while one of the two bodies was overwritten,
 * leaving a marker in the text pointing at nothing. Measured before it was
 * declared: 34 of 120 fuzz seeds converged on a document with a dangling note.
 * Per-key, as `assets` and `blobs` have always been, both survive.
 */
/**
 * Doc-level keys sync by ALLOWLIST: the field-class map (docclass.ts) is bound,
 * so this replica emits only content keys (plus `maps`), refuses non-content
 * keys inbound whatever the sender claims, and never re-emits a key it does not
 * declare. skipDoc stays the floor in both directions.
 *
 * The history keys that still sync, as whole registers:
 *   comments    Maintainer ruling 2026-10-15: comments sync live to everyone
 *               in the room, readers included, as they did before binding.
 *               Still a whole `comments` register, so the wire is byte-
 *               identical to 1.2.7's and a mixed-version room converges.
 * Signatures are CONTENT (canon.ts v2 signs a commitment to the history, not the
 * history), so they sync as content without being named here. They were listed
 * while they were 'history' as an interim, and historySyncKeys refused them the
 * moment they became content — at compile time, which is what removed them.
 * `revisions` and `historySalt` never sync: each replica keeps its own timeline
 * and its own salt (revisions is skipDoc; historySalt is history, not listed).
 */
const SYNC_HISTORY = ['comments'] as const;

/** What on a block is offsets into its text (DocShape.offsets). */
const OFFSETS: DocShape['offsets'] = { marks: ['from', 'to'], notes: ['at'], refs: ['at'], cites: ['at'], fields: ['at'] };

export const TYPE_SHAPE: DocShape = shape('body', null, 'text', ['footnotes', 'signatures'],
  TYPE_FIELDS, historySyncKeys(TYPE_FIELDS, SYNC_HISTORY), OFFSETS);

/** The engine bound to bento/type. */
export class SyncState extends SyncEngine {
  constructor(actor: string) {
    super(actor, TYPE_SHAPE);
  }
}
