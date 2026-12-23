// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
/**
 * A new document has no sync server, so it cannot go live. For a rig that is
 * about something else: name one in the open document, as if it had been
 * made with it. Dials nothing. (The dialog people use: test-sync-server-browser.mjs.)
 */
export async function nameServer(page, server = 'wss://sync.bento.page') {
  await page.waitForFunction(() => !!window.bento?.doc?.collab?.room, null, { timeout: 15000 })
  await page.evaluate((s) => {
    const c = window.bento.doc.collab
    c.room = s + c.room.slice(c.room.lastIndexOf('/d/'))
    c.on = true
  }, server)
}
