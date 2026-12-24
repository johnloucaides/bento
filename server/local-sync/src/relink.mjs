// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Point a document at this server.
//
// A shared document carries the full address of its sync server, fixed when its
// sharing keys were made: "room": "wss://sync.bento.page/d/w…". The keys do not
// depend on the server, so the same document works on another one once that
// address says so. This changes the address and not one other byte.
//
// It runs in the status page, in the browser of whoever is asking: the document
// is never uploaded. So it must stay a plain function with no imports (page.mjs
// puts its source text into the page).

/**
 * @param {string} html the document file
 * @param {string} server "ws://localhost:8787"
 * @returns {{ html: string, from: string } | { problem: 'not-bento'|'password'|'no-keys'|'odd'|'same' }}
 */
export function relink(html, server) {
  // the id is unique in a bento file, and the block ends at the first closing tag
  const open = /<script\b[^>]*\bid="bento-doc"[^>]*>/.exec(html)
  if (!open) return { problem: 'not-bento' }
  const start = open.index + open[0].length
  const end = html.indexOf('</' + 'script', start)
  if (end < 0) return { problem: 'not-bento' }
  const text = html.slice(start, end)
  if (!text.trim()) return { problem: 'no-keys' } // the app itself, never saved
  let doc
  try { doc = JSON.parse(text) } catch { return { problem: 'not-bento' } }
  if (!doc || typeof doc !== 'object') return { problem: 'no-keys' }
  if (doc.format === 'bento/enc') return { problem: 'password' }
  const room = doc.collab && doc.collab.room
  if (typeof room !== 'string') return { problem: 'no-keys' }
  const m = /^(wss?:\/\/[^/?#\s"\\]+)\/d\/([A-Za-z0-9._-]{1,80})$/.exec(room)
  if (!m) return { problem: 'odd' }
  if (m[1] === server) return { problem: 'same' }
  const next = server + '/d/' + m[2]
  // Only the value of a "room" key can match: inside any text in the document a
  // quote is written \", so this pattern cannot occur there.
  const at = new RegExp('("room"\\s*:\\s*")' + room.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"', 'g')
  const changed = text.replace(at, function (_, key) { return key + next + '"' })
  // and check that it did exactly that
  doc.collab.room = next
  if (JSON.stringify(JSON.parse(changed)) !== JSON.stringify(doc)) return { problem: 'odd' }
  return { html: html.slice(0, start) + changed + html.slice(end), from: m[1] }
}
