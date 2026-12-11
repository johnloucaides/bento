// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Boot of the PROTECTED entry (protected.html; bento.tdf slice A0). Never part
// of the standalone shell, which boots from main.ts and is unchanged.
//
// Order is the point:
//   1. take the capability out of the URL fragment and strip it at once
//   2. narrow the page's APIs (protected-lockdown.ts)
//   3. only then load the editor's modules (a dynamic import, so none of them
//      evaluates before 2), open the document through the host channel and
//      mount the ordinary editor in protected mode (protected-app.ts)
// A missing or malformed capability stops at 1 with a fatal message: no
// request, no editor.
import './protected.css'
import { installProtectedLockdown } from './protected-lockdown'
import { takeCapability } from './protected-host'

const token = takeCapability(location, history)
const status = document.getElementById('bento-protected-status')
const app = document.getElementById('app')

function fatal(message: string) {
  document.body.classList.add('bento-protected-fatal')
  if (status) status.textContent = ''
  if (!app) return
  const box = document.createElement('div')
  box.className = 'bp-fatal'
  box.setAttribute('role', 'alert')
  box.textContent = message
  app.replaceChildren(box)
}

if (!token) {
  fatal('This protected document cannot be opened: the launch capability is missing or malformed. Close this window and open the document again from the host.')
} else {
  const lockdown = installProtectedLockdown(window, (what) => {
    // say what was refused; never what it contained
    if (status) status.dataset.refused = what
  })
  // Diagnostics for the host and the rigs: refused API names only, no content.
  Object.defineProperty(window, '__bentoProtectedBlocked', { get: () => lockdown.blocked(), configurable: false })
  import('./protected-app')
    .then(({ mountProtected }) => mountProtected(token, { app: app!, status, mode: document.getElementById('bento-protected-mode') }))
    .catch(() => fatal('This protected document could not be opened. Nothing was saved. Close this window and try again from the host.'))
}
