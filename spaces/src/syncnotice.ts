// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What the relay refused, in words somebody can act on.
//
// The wording is bento/slides' word-for-word, deliberately. These four
// sentences were already written, already reviewed and already translated into
// eight languages there; rewording them for a notes app would mean eight fresh
// translations to say the same thing, and would let the two apps drift on the
// one message a user only ever sees when something has gone wrong.
//
// The distinction the text carries is the important part: for the permanent
// codes the change IS saved in this copy and will never reach anyone else, so
// the sentence has to say both halves. "Sync failed" would leave a person
// believing they had lost work they still have.

import { t } from './i18n.ts'
import type { SyncNotice } from './sync/session.ts'

export function syncNoticeText(n: SyncNotice): string {
  switch (n.code) {
    case 'too-large':
      return t('That change is too large to share live. It’s saved in this copy, but the others won’t see it. Later changes still reach them.')
    case 'picture-too-large':
    case 'picture-room-full':
      return t('The sync server can’t take that picture: it is too large, or no space is left. It’s saved in this copy, but the others won’t see it. Later changes still reach them.')
    case 'room-full':
      return t('This live session is full, so your latest change hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'storage-failed':
      return t('The live session couldn’t store your latest change, so it hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'rate-limited':
      return t('Too many changes at once — live sync is catching up.')
  }
}
