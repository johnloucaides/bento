// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// A save that was REFUSED, said so that it cannot be missed: a dialog that stays
// until it is answered, not a toast that is gone in two seconds. The words are
// the app's (its catalogues), and so is the button's look.

import './dialog.css'
import { createDialog, type Dialog } from './dialog.ts'

let shown: Dialog | null = null

export function sayNotSaved(title: string, message: string, close: string, buttonClass: string): void {
  if (shown?.isOpen) return
  const body = document.createElement('p')
  body.style.cssText = 'margin:0;font-size:14px;line-height:1.5;max-width:46ch'
  body.textContent = message
  const button = document.createElement('button')
  button.type = 'button'
  button.className = buttonClass
  button.textContent = close
  const dialog = createDialog({ title, content: body, actions: [button] })
  button.addEventListener('click', () => dialog.close())
  shown = dialog
  dialog.open()
}
