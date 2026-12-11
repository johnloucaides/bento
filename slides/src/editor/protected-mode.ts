// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The protected-mode capability the ordinary Editor consults (bento.tdf A0).
//
// The Editor runs in protected mode ONLY when the protected entry
// (src/protected-app.ts) constructs it with one of these. Nothing the document
// carries can switch it on or off: it is a constructor argument, never a
// document field, a URL parameter or a stored preference. Without it the
// Editor behaves exactly as before.
//
// In protected mode every plaintext output path the editor owns is turned off
// at its call site (browser storage, the file picker and downloads, self-save,
// sync and sharing, update checks, print, clipboard export, exports, links to
// the web, speaker-view popups), and manual save and the debounced autosave
// go to the host controller instead of the file. This is application
// behaviour, not confinement: the protected entry also installs an API
// lockdown (src/protected-lockdown.ts) as a backstop, and the host must still
// confine the renderer independently.

/** What the protected entry hands the Editor. */
export interface ProtectedEditorMode {
  /** The open receipt said `view` (or the document is a player file): no edits. */
  readonly readOnly: boolean
  /** ⌘S and the Save button: one save through the host controller. */
  save(): Promise<void>
  /** A document change: (re)arm the debounced autosave through the controller. */
  changed(): void
  /** Something was refused because the deck is protected (shown by the host chrome). */
  refused(what: ProtectedRefusal): void
}

export type ProtectedRefusal = 'copy' | 'print' | 'export' | 'open-file'

/**
 * Commands removed from the command list in protected mode: each one writes
 * the deck (or a part of it) somewhere outside the editor, reaches the
 * network, or opens another window. The keys they would have claimed are
 * blocked too (⌘P by the lockdown; ⌘C by the editor's own key handler).
 *
 * A denylist, so a command added later is NOT removed automatically: the
 * lockdown is what keeps a new output path from leaking until it is listed
 * here, and scripts/test-protected-canvas-browser.mjs fails when an edit,
 * save, autosave or show reaches a blocked API.
 */
export const PROTECTED_BLOCKED_COMMANDS: ReadonlySet<string> = new Set([
  'export-pdf', // print
  'export-images', // image downloads
  'import-pptx', 'export-pptx', // open bento.page in a new tab
  'version-history', // IndexedDB versions
  'copy', // system clipboard
  'copy-json', 'copy-compact-json', // system clipboard
  'save-copy', // file picker / download
  'speaker', // a popup window
  'about', // update check, links to the web
  'preferences', 'language', // offline/update switches, pack downloads, persistent prefs
])
