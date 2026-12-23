// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Where a reconnect resumes the room's log (`?since=`), and whether it is still
// the same log.
//
// A relay numbers what it stores from 1. A room can be made anew under the same
// name: it expired, or its server's data was deleted. Its numbers start over, so
// "everything after 20" then skips what others wrote there as 1 to 20, and this
// copy goes on showing, and saving, an out-of-date document with no sign of it.
//
// So a reconnect also asks for the last frame it knows. In the same room that
// frame comes back as it was; in a new one the count is lower, or another frame
// has its number, and the log is asked for from the start.
//
// It also says what a snapshot from this copy may stand for. A relay deletes every
// edit up to the number a snapshot is stored under, so that number is `at()`: all
// frames up to it, with none left out, are in this copy.

export class Bookmark {
  private q = 0
  /** the iv of frame `q`: random per frame, so it names it. Null: not known. */
  private iv: string | null = null
  private otherRoom = false

  /** For a new connection. Without a frame to recognise the room by: all of it. */
  since(): number {
    if (this.otherRoom || this.iv === null) { this.q = 0; this.iv = null; this.otherRoom = false }
    return Math.max(0, this.q - 1)
  }

  /** Every frame of the room's log up to this one is in this copy. -1: the room is
   *  not the one that was counted. */
  at(): number { return this.otherRoom ? -1 : this.q }

  /** Op frame `q` arrived. Is it the one that had this number before? */
  check(q: number, iv: string | null) {
    if (q === this.q && this.iv !== null && iv !== this.iv) this.otherRoom = true
  }

  /** Frame `q` of the log is in this copy now: call it AFTER applying the frame.
   *  `op`: it was sent to us, or by us, as an op (a snapshot with the same number is
   *  another frame, and holds all before it). An op past a missing one does not
   *  count, so the next connection asks for the missing one. */
  saw(q: number, iv: string | null, op = false) {
    if (op) this.check(q, iv)
    if (this.otherRoom || q < this.q || (q === this.q && iv === null) || (op && q > this.q + 1)) return
    this.q = q
    this.iv = iv
  }

  /** The replay is over and the room stands at `q`. False: it is a new room and
   *  part of it was skipped, so connect again. */
  ready(q: number): boolean {
    if (q === 0) { this.q = 0; this.iv = null; this.otherRoom = false } // new and empty: nothing was skipped
    else if (q < this.q) this.otherRoom = true
    return !this.otherRoom
  }
}
