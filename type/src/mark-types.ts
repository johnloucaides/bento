// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/** The formatting a run of text can carry. Deliberately small. */
export type MarkType = 'b' | 'i' | 'u' | 's' | 'code' | 'link' | 'math' | 'ins' | 'del' | 'font';

export interface Mark {
  t: MarkType;
  /** inclusive character offset into the block's text */
  from: number;
  /** exclusive */
  to: number;
  /** link target — only for t:'link' */
  href?: string;
  /**
   * Who made this tracked change, and when — only for t:'ins' and t:'del'.
   *
   * TRACKED CHANGES ARE MARKS, and that decision is worth stating here because
   * every other word processor keeps a parallel revision log beside the text.
   * A mark is a range over the same string everything else is a range over, so
   * it moves when the text moves (spliceText already does it), merges under the
   * CRDT like any other mark, survives save and reopen, prints, and needs no
   * second thing to keep in step. A revision log would need all of that written
   * again, and would drift the first time someone edited offline.
   *
   * A deletion does NOT remove the characters: it marks them. That is what
   * makes a rejection possible, and it is why `del` text must be skipped by
   * anything that reads a block as prose — see textOf() in track.ts.
   */
  by?: string;
  at?: string;
  /**
   * Typeface and size for a RUN of characters — only for t:'font'.
   *
   * A font is a character property, which is why it is a mark and not a block
   * field: "make these three words Verdana" is the request, and a paragraph is
   * the wrong unit for it. doc.type stays the document's DEFAULT, and a run
   * without a font mark inherits it.
   *
   * Both are optional and independent. A mark may carry only a family, only a
   * size, or both — which is what lets a size applied over part of a
   * differently-fonted run do the obvious thing: the two render as nested
   * spans and CSS inheritance resolves them, with no special case here.
   */
  family?: string;
  size?: number;
}

