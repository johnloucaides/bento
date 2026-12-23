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
        ? t('This workbook is too large to share live in one piece. Your changes are saved in your copy, but a collaborator joining now may not receive the whole workbook.')
        : t('That change is too large to share live (about 1 MB max). It’s saved in your copy, but collaborators won’t see it, or your later changes in this session. Reopen the workbook to keep sharing.')
    case 'room-full':
      return t('This live session is full, so your latest change hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'storage-failed':
      return t('The live session couldn’t store your latest change, so it hasn’t reached collaborators yet. It’s kept in your copy and will be sent again when the session reconnects.')
    case 'rate-limited':
      return t('Too many changes at once — live sync is catching up.')
    case 'patch-refused':
      return t('That change was not made: a collaborator has just deleted the row or column.')
  }
}
