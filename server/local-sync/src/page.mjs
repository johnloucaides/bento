// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The status page at http://localhost:<port>/ : is it running, which address do
// documents use, and a way to point a document at it. One page, no requests of
// its own, and its policy allows nothing but its own style and script.

import { createHash } from 'node:crypto'
import { relink } from './relink.mjs'

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export const size = (n) => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(1)} GB`
const many = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`

const STYLE = `
:root{color-scheme:light dark;--line:#8884;--soft:#8882}
body{font:16px/1.55 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1.25rem}
h1{font-size:1.5rem;margin:0 0 .25rem}h2{font-size:1.1rem;margin:2.25rem 0 .5rem}
code{background:var(--soft);padding:.15rem .4rem;border-radius:4px;overflow-wrap:anywhere}
ul{padding-left:1.25rem}li{margin:.35rem 0}.dot{color:#2a9d4a}.bad{color:#c0392b}
form{border:1px solid var(--line);border-radius:8px;padding:1rem}label{display:block;margin:0 0 1rem}
select,input,button{font:inherit;display:block;margin-top:.35rem;max-width:100%}button{padding:.4rem 1rem}
footer{margin-top:2.5rem;border-top:1px solid var(--line);padding-top:1rem;font-size:.9rem;opacity:.8}`

const TEXT = {
  'not-bento': 'That file is not a bento document.',
  password: 'That document has a password, so this page cannot see its address. Open it, remove the password, save it, and try again. You can put the password back afterwards.',
  'no-keys': 'That document has never been saved from the editor, so it has no sharing keys yet. Open it, save it once, and choose the saved file here.',
  odd: 'That document has an address this page does not understand. It was not changed.',
  same: 'That document already uses this server. There is nothing to change.',
}

const script = () => `
${relink}
const TEXT = ${JSON.stringify(TEXT)}
const form = document.querySelector('form'), out = document.querySelector('output')
form.addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const file = form.elements.file.files[0]
  if (!file) return
  out.textContent = 'Working\\u2026'
  let r
  try { r = relink(await file.text(), form.elements.server.value) } catch (e) { r = { problem: 'odd' } }
  if (r.problem) { out.textContent = TEXT[r.problem]; return }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([r.html], { type: 'text/html' }))
  a.download = file.name.replace(/(\\.bento)?\\.html?$/i, '') + '-local.bento.html'
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  out.textContent = 'Saved a copy named ' + a.download + ' in your downloads. It used ' + r.from + ' and now uses ' + form.elements.server.value + '. Work in the copy, and give people copies of it. The file you chose was not changed.'
})`

let made = null
function assets() {
  if (made) return made
  const js = script()
  const sum = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`
  made = { js, policy: `default-src 'none'; style-src ${sum(STYLE)}; script-src ${sum(js)}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }
  return made
}

export function statusPage(s) {
  const { js, policy } = assets()
  const { here, lan, name } = s.addresses
  const shared = [...lan, ...(name ? [name] : [])]
  // someone on another computer cannot use "localhost": that is their own
  const choices = [
    ...(s.local ? [[here, 'only on this computer']] : []),
    ...shared.map((a) => [a, 'everyone on this network']),
  ]
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>bento sync server</title><link rel="icon" href="data:,"><style>${STYLE}</style>
<h1>bento sync server</h1>
<p><span class="dot">&#9679;</span> Running. ${many(s.connections, 'open connection')}, ${many(s.rooms, 'document')} remembered, ${size(s.bytes)} on disk.</p>
${s.trouble ? `<p class="bad"><strong>It could not save just now:</strong> ${esc(s.trouble)}. Is the disk full? Open documents keep their changes and send them again.</p>` : ''}
${s.full === 'disk' ? '<p class="bad"><strong>This server is full.</strong> It stores no new changes. Open documents keep theirs. To make space, stop the server, delete or move away its data folder, and start it again: documents hold their own content and put it back when they are opened. Then save and reload every document that was open meanwhile, on every computer, or an older one can miss what others change.</p>' : ''}
${s.full === 'documents' ? '<p class="bad"><strong>This server takes no new documents.</strong> It remembers as many as it can. The ones it knows go on working. It forgets a document that nobody opens for 30 days, and then there is room for another.</p>' : ''}
<h2>Address for documents</h2>
<ul>${choices.map(([a, who]) => `<li><code>${esc(a)}</code> ${who}</li>`).join('')}</ul>
<p>${s.lan
    ? 'People on the same network can use this server. They open their documents as files on their own computer, not from a web page.'
    : 'Only this computer can use this server. To let people on the same network use it too, stop it and start it again with <code>--lan</code> at the end of the command.'}</p>
<h2>Use this server with a document</h2>
<p>A document remembers which server it syncs through. This makes a copy that uses this one. The file stays on your computer: nothing is uploaded.</p>
<form><label>Document<input type="file" name="file" accept=".html,text/html" required></label>
<label>Address<select name="server">${choices.map(([a, who]) => `<option value="${esc(a)}">${esc(a)} (${who})</option>`).join('')}</select></label>
<button>Make a copy</button><p><output></output></p></form>
<footer>Version ${esc(s.version)}. ${s.dir ? `Data is kept in <code>${esc(s.dir)}</code>. ` : ''}Documents are encrypted before they get here, and this server cannot read them. A document nobody opens for 30 days is forgotten here; the file itself is not affected.</footer>
<script>${js}</script></html>
`
  return {
    html,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
    },
  }
}
