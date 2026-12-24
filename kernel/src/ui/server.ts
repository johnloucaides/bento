// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// THE SERVER ROW of every app's Live panel, and the dialog behind its button:
// which sync server this document uses, and changing it (sync/server.ts).
//
// A dialog rather than a field in the panel, because each app rebuilds its
// panel whenever somebody joins or the connection blinks, and a half-typed
// address would go with it.
//
// The field starts EMPTY. The address in use is shown beside it, and nothing
// is offered from storage or from the page's URL: on file:// any other local
// file could have put it there. The one address offered back is the one this
// document was moved from, kept in memory until the page closes. Storage only
// learns THAT a document was moved, never where to (`moved`).
//
// The strings are written once, here; every app with a Live panel carries them
// in its catalogues, and each app's i18n sweep names this file.

import { createDialog } from './dialog.ts'
import { t } from '../i18n.ts'
import { getNote, putNote } from '../autosave.ts'
import { cancelMove, isThisComputer, parseServer, withServer } from '../sync/server.ts'

export interface ServerUiHost {
  docId(): string
  /** the address this document holds, '' for none (serverOf) */
  server(): string
  /** the room address this document holds, server included */
  room(): string | undefined
  /** this copy can remove people and reset access */
  owner(): boolean
  /** this document has been live, or came out of a file: there may be copies of
   *  it (the session's shareEligible) */
  known(): boolean
  /** changes were saved without a history, so copies made earlier cannot get them
   *  by merging (the session's state.untracked) */
  untracked(): boolean
  /** audience copies were handed out: they open into the show and have no panel */
  audience?(): boolean
  move(server: string): Promise<'ok' | 'no-answer' | 'cancelled'>
  drop(): void
  /** the server or the connection changed: repaint */
  changed(): void
  toast(message: string): void
  /** this copy may not choose (a show's audience copy follows the presenter) */
  fixed?: boolean
  /** the app's own button classes: ordinary, and primary */
  buttons: readonly [string, string]
}

/** where each document came from, for this page only */
const left = new Map<string, string>()

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text) n.textContent = text
  return n
}

/** Did this page's file arrive without credentials (written by a script, or by
 *  a command that leaves them out)? Then every copy of it makes its own room on
 *  opening, and the same address does not bring them together. Read from the
 *  file's own block, which still says what the app has since filled in. A
 *  template is meant to become a separate document each time. */
function cameWithoutKeys(docId: string): boolean {
  try {
    const d = JSON.parse(document.getElementById('bento-doc')?.textContent ?? '') as Record<string, unknown>
    return d.format !== 'bento/enc' && !d.collab && !d.template && (!d.docId || d.docId === docId)
  } catch { return false } // no block, or not one of ours: a new document
}

/** Under a view-only copy that has no server: it follows nobody yet. */
export const viewOnlyNoServer = (): string =>
  t('This is a view-only copy. To follow the live session, set the server its owner uses.')

/** The panel's row: the server in use, and the button that changes it. */
export function serverRow(host: ServerUiHost, close: () => void): HTMLElement {
  const now = host.server()
  const wrap = el('div', 'bks')
  const row = el('div', 'bks-row')
  const addr = el('bdi', 'bks-addr', now || t('No server set'))
  const change = el('button', host.buttons[0], now ? t('Change…') : t('Set server…'))
  change.type = 'button'
  change.dataset.share = 'server'
  change.addEventListener('click', () => { close(); openServerDialog(host) })
  row.append(el('span', 'bks-k', t('Server')))
  if (!host.fixed) row.append(change)
  // on a line of its own: a cut-off address cannot be compared with anyone's
  wrap.append(row, addr)
  if (isThisComputer(now)) wrap.append(el('div', 'bks-note', localNote()))
  return wrap
}

const localNote = (): string =>
  t('This address only works on this computer. To work with other people, enter the address the server shows for your network.')

const numeric = (): string =>
  t('If the server is on your own network, enter the numeric address it shows, such as 192.168.1.20:8787.')

/** Ask for a server: before anything can go live, or to move the document. */
export function openServerDialog(host: ServerUiHost): void {
  const was = host.server()
  const docId = host.docId()
  const body = el('div', 'bks-dlg')
  const p = (text: string, cls = '') => { const n = el('p', cls, text); body.append(n); return n }
  p(t('Live sharing goes through a server that you, or someone you trust, runs. It passes on encrypted edits and cannot read them.') +
    (was ? '' : ' ' + t('Nothing is sent until you enter its address.')))
  if (was) p(t('Using now: {server}', { server: was }), 'bks-addr')
  const label = el('label', 'bks-field', t('Server address'))
  const input = el('input')
  input.type = 'text'
  input.dir = 'ltr'
  input.placeholder = '192.168.1.20:8787'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.setAttribute('autocapitalize', 'off')
  label.append(input)
  body.append(label)
  // also with no server set now: "Use no server" leaves the copies where they are
  const keyless = cameWithoutKeys(docId)
  if (was || keyless || host.known()) {
    p(keyless
      ? t('This document had no sharing keys when it was opened, so copies handed out before cannot meet this one. Save it, then send everyone a new copy.')
      : host.untracked()
        ? t('Some changes in this document were saved without the record that merging needs, so copies you sent earlier can stay different even while everyone is live. Send everyone a new copy instead of entering the address in an old one.')
        : t('Copies you have sent keep the address they were saved with. To stay together, everyone enters the same address here, or gets a new copy from you.'))
    // a second window keeps the old address, and its save would write it back
    p(t('If this document is also open in another window, close that window first. Saving there would undo this change.'))
    if (host.owner()) p(t('Someone you removed could join again on a new server. Use “Reset access…” first to keep them out.'))
    if (host.audience?.()) p(t('Audience copies you have handed out will not follow to another server. Save new ones and hand those out.'))
  }
  const say = p('', 'bks-say')
  say.setAttribute('role', 'status')

  const button = (text: string, primary: boolean, run: () => void) => {
    const b = el('button', host.buttons[primary ? 1 : 0], text)
    b.type = 'button'
    b.addEventListener('click', run)
    return b
  }
  const others: HTMLButtonElement[] = []
  const before = left.get(docId)
  if (before && before !== was) {
    others.push(button(t('Go back to {server}', { server: before }), false, () => void go(before)))
  }
  if (was) {
    others.push(button(t('Use no server'), false, () => {
      left.set(docId, was)
      host.drop()
      void moved(host)
      dlg.close()
      host.changed()
      host.toast(t('Not live — no sync server is set'))
    }))
  }
  if (others.length) {
    const row = el('div', 'bks-others')
    row.append(...others)
    body.append(row)
  }
  const cancel = button(t('Cancel'), false, () => dlg.close())
  const connect = button(t('Connect'), true, () => submit())
  // closing the dialog gives up the server still being tried
  const dlg = createDialog({ title: t('Sync server'), content: body, actions: [cancel, connect], dismissOnBackdrop: false, onClose: cancelMove })
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit() } })
  const err = (text: string) => { say.textContent = text; say.classList.add('bks-err') }

  function submit(): void {
    const r = parseServer(input.value)
    if (r.ok) { void go(r.server, r.upgraded); return }
    err(r.why === 'needs-wss'
      ? t('A server outside your own network needs an address that starts with wss://, so that the connection is encrypted.') + ' ' + numeric()
      : t('This is not a server address. It looks like 192.168.1.20:8787 or wss://sync.example.com, with no user name or password.'))
    input.focus()
  }

  async function go(server: string, upgraded = false): Promise<void> {
    if (location.protocol === 'https:' && server.startsWith('ws:') && !isThisComputer(server)) {
      err(t('This page was opened from a website, so the browser only lets it reach wss:// servers. Save the file and open it from your computer.'))
      return
    }
    const controls = [input, connect, ...others]
    for (const c of controls) c.disabled = true
    say.classList.remove('bks-err')
    say.textContent = t('Connecting to {server}…', { server })
    const got = await host.move(server)
    host.changed()
    if (!dlg.isOpen) return // given up, and nothing was changed
    if (got === 'ok') {
      void moved(host)
      if (was && was !== server) left.set(docId, was)
      dlg.close()
      host.toast(t('Live. Save the file so that it remembers this server.'))
      return
    }
    for (const c of controls) c.disabled = false
    if (got === 'cancelled') { say.textContent = ''; return }
    const now = host.server()
    err(t('No sync server answered at {server}. Check the address, and that the server is running.', { server }) + ' ' +
      (upgraded ? t('Without ws:// or wss:// in front, the encrypted wss:// address was tried.') + ' ' + numeric() + ' ' : '') +
      (now ? t('This document still uses {server}.', { server: now }) : t('This document still has no server.')))
    input.focus()
  }

  dlg.open()
  input.focus()
}

const digest = async (text: string): Promise<string> =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))))
/** Where `moved` notes a room. Its id is in the digests, and nobody without the
 *  document knows that id: neither it nor the address can be read back. */
const noteKey = async (room: string): Promise<string> => `bento-moved-${await digest(withServer(room, ''))}`

/** This document was given another server (or none), and the file may never hear
 *  of it. Only THAT is noted in this browser, for sayMoveNotSaved. */
async function moved(host: ServerUiHost): Promise<void> {
  const room = host.room()
  try { if (room) await putNote(await noteKey(room), await digest(room)) } catch { /* no digest here: nothing is said later */ }
}

/**
 * After crash recovery: the restored changes may have been made after this
 * document was moved to another server, and before it was saved. The FILE's
 * address stands, and the other one is not known here (`moved` keeps none). So
 * this says what was lost and leaves the choice to the person: nothing is
 * dialled, and the dialog's field stays empty.
 */
export async function sayMoveNotSaved(host: ServerUiHost): Promise<void> {
  const room = host.room()
  if (host.fixed || !room) return
  try {
    const then = await getNote(await noteKey(room))
    if (!then || then === await digest(room)) return
  } catch { return }
  void moved(host) // said once
  const now = host.server()
  const body = el('div', 'bks-dlg')
  body.append(
    el('p', '', t('The sync server of this document was changed on this computer, but the change was not saved in the file.') + ' ' +
      (now ? t('This document still uses {server}.', { server: now }) : t('This document still has no server.'))),
    el('p', '', t('If others changed theirs too, enter the same address again to join them.')))
  const button = (text: string, primary: boolean, run: () => void) => {
    const b = el('button', host.buttons[primary ? 1 : 0], text)
    b.type = 'button'
    b.addEventListener('click', () => { dlg.close(); run() })
    return b
  }
  const dlg = createDialog({
    title: t('Sync server'), content: body, dismissOnBackdrop: false,
    actions: [button(t('Close'), false, () => {}), button(now ? t('Change…') : t('Set server…'), true, () => openServerDialog(host))],
  })
  dlg.open()
}

/** Before saving a live copy to send: an address that means "this computer"
 *  takes the reader's copy to the reader's own machine. */
export function mayShareFrom(server: string): boolean {
  return !isThisComputer(server) || confirm(localNote() + '\n\n' + t('Save this copy anyway?'))
}
