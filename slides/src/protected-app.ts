// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The protected entry's app (bento.tdf slice A0), loaded by protected-boot.ts
// only after the capability is taken and the API lockdown is in place.
//
// Opens ONE document through the host's scoped WorkspaceChannel
// (protected-slides.ts → protected-document.ts) and mounts the ORDINARY editor
// on it, in protected mode (editor/protected-mode.ts): the real canvas, the
// panels and present mode, with ⌘S and the debounced autosave going to the
// controller and every plaintext output path off. A `view` receipt (or a
// player file) opens read-only.
//
// What this does not do, on purpose: capturePristine, theme/network-guard/
// relay starts, the recovery check, SyncSession, update checks, window.bento.
// There is no shell to serialize and nothing to sync.
//
// The labels are the protected host chrome's own (English, like
// protected-editor.ts's host-supplied labels); none enters the standalone
// app's catalogs.
import './styles.css'
import { configureApp } from '../../kernel/src/app.ts'
import { RELEASE_KEY_JWK, releaseManifestUrl } from '../../kernel/src/channel.ts'
import { applyDirection } from './i18n'
import { injectFonts } from './fonts'
import { Editor } from './editor/editor'
import { openProtectedSlides } from './protected-slides'
import { createProtectedAutosave } from './protected-editor'
import { workspaceChannel } from './protected-channel'
import { hostExchange } from './protected-host'
import type { SaveState } from './protected-document'
import type { ProtectedEditorMode, ProtectedRefusal } from './editor/protected-mode'

/** Status line text. "Saved" is said only after the host acknowledged a durable commit. */
export const STATUS: Record<SaveState | 'saving', string> = {
  saving: 'Saving to the host…',
  // The A0 preview host keeps the workspace in memory only (no KAS), so this
  // says what the host acknowledged, not where it keeps it; the banner says that.
  saved: 'Saved (acknowledged by the host)',
  dirty: 'Unsaved changes',
  retry: 'Error: not saved. Press Save (⌘S) to retry',
  conflict: 'Conflict: a newer revision exists on the host. This copy was not saved',
  denied: 'Denied: the host refused this save. Edits are not saved',
  closed: 'Closed',
}
const REFUSED: Record<ProtectedRefusal, string> = {
  copy: 'Copy to the clipboard is off in this preview',
  print: 'Printing is off in this preview',
  export: 'Export is off in this preview',
  'open-file': 'Opening other files is off in this preview',
}

export interface ProtectedChrome {
  app: HTMLElement
  status: HTMLElement | null
  mode: HTMLElement | null
}

export async function mountProtected(token: string, chrome: ProtectedChrome) {
  configureApp({
    appId: 'bento-slides',
    // the window title is built from this: the A0 preview never reads as
    // protected use (Forge owner note on #1965, 2026-12-14)
    appName: 'bento/slides (A0 preview, not protected)',
    // never fetched: update checks are off in protected mode (and blocked)
    manifestUrl: releaseManifestUrl('slides'),
    publicKeyJwk: RELEASE_KEY_JWK,
  })
  applyDirection() // chrome direction follows the viewer; the document never mirrors

  const session = await openProtectedSlides(workspaceChannel(hostExchange(token)))
  const { store } = session
  const readOnly = store.readOnly
  if (store.doc.fonts?.length) injectFonts(store.doc)

  let notice = 0
  const say = (text: string, state?: string) => {
    if (!chrome.status) return
    chrome.status.textContent = text
    if (state) chrome.status.dataset.state = state
  }
  const report = (state: SaveState | 'saving') => say(STATUS[state], state)
  const auto = createProtectedAutosave(session, report)
  const mode: ProtectedEditorMode = {
    readOnly,
    // a view-only document never asks the host to write
    save: async () => { if (!readOnly) await auto.save() },
    changed: () => { if (!readOnly) auto.changed() },
    refused: (what) => {
      if (!chrome.status) return
      const prev = chrome.status.textContent ?? ''
      const prevState = chrome.status.dataset.state
      say(REFUSED[what])
      clearTimeout(notice)
      notice = window.setTimeout(() => { if (chrome.status?.textContent === REFUSED[what]) say(prev, prevState) }, 3000)
    },
  }
  if (chrome.mode) chrome.mode.textContent = readOnly ? 'View only' : 'Editing (preview: not protected, not encrypted)'
  document.body.classList.toggle('bento-protected-view', readOnly)

  try {
    const editor = new Editor(chrome.app, store, mode)
    if (readOnly) say('View only: edits are disabled', 'view')
    else report(session.status())
    return { editor, session, save: auto.save }
  } catch (err) {
    chrome.app.replaceChildren()
    try { await auto.close() } catch { /* keep the mount failure */ }
    throw err
  }
}
