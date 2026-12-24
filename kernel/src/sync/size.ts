// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What fits in one frame.

/** The relay's limit for one frame (server/sync-worker MAX_FRAME). A larger one is
 *  never sent: past 32 MB the platform closes the connection instead of refusing it,
 *  and the same frame went out again after every reconnect. */
const MAX_FRAME = 1_900_000

export const utf8 = (s: string): number => {
  let n = s.length
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 0x7f) n += c > 0x7ff ? (c >= 0xd800 && c < 0xe000 ? 1 : 2) : 1 }
  return n
}
/** Would this be too large for a frame once encrypted, in base64 and signed? */
export const tooBig = (plain: string): boolean => plain.length * 4 / 3 > MAX_FRAME || utf8(plain) * 4 / 3 + 400 > MAX_FRAME

/** JSON bytes one op, or one node in a snapshot, may have: they leave room for what
 *  surrounds them in the frame. */
export const OP_BYTES = 1_300_000
