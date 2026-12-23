// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors

/** The key beside a recovery copy's document that holds complete older copies
 *  (autosave.ts putRecoveryHolding). Not document data: restoregate.ts takes it
 *  off, and a shell from before it drops it as an unknown key. */
export const HELD = 'heldCopies'
