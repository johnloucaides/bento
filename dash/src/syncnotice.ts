// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// What a live session could not do with an edit, in the reader's words. Each says
// both halves: the change is safe in this copy, and who does not have it (yet).

import { t } from './i18n.ts'
import type { SyncNotice } from './sync/session.ts'

export function syncNoticeText(n: SyncNotice): string {
  switch (n.code) {
    case 'too-large':
      return n.snapshot
        ? t('Part of this workbook is too large to send live, so the others may not have all of it. Send them a new copy.')
        : t('That change is too large to share live. It’s saved in this copy, but the others won’t see it. Later changes still reach them.')
    case 'room-full':
      return t('This live session is full, so your latest change hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'storage-failed':
      return t('The live session couldn’t store your latest change, so it hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'rate-limited':
      return t('Too many changes at once — live sync is catching up.')
    case 'patch-refused':
      return t('That change was not made: a collaborator has just deleted the row or column.')
    case 'still-arriving':
      return t('This sheet is still arriving, so it can’t be deleted yet. Delete it once it is complete.')
    case 'history-not-saved':
      return t('This workbook’s edit history is too large to save with it. If you edit this file while it is not live, the others’ versions may replace those edits when it reconnects.')
    case 'history-missing':
      return t('This file was saved without its edit history, which was too large. Edits made in it while it was not live may be replaced by the others’ versions. Keep a copy of the file until you have checked them.')
  }
}
