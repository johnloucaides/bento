// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Protected entry only (bento.tdf A0): narrow the page's own APIs BEFORE the
// editor's modules evaluate, so an output path the editor's protected mode
// failed to turn off (editor/protected-mode.ts) fails closed instead of
// leaking plaintext. Installed by src/protected-boot.ts and nothing else; the
// standalone shell never imports this file.
//
// What it does, per path the protected-workspace README (turn 6) lists:
//   browser storage  localStorage/sessionStorage become per-page memory; no
//                    IndexedDB, Cache Storage, OPFS, cookies or service workers
//   files            no file pickers, no file handles from a drop; an anchor
//                    download (blob:, data:, download=) is refused
//   network          fetch only to the host RPC (POST, same origin); no XHR,
//                    WebSocket, EventSource, beacon, BroadcastChannel, WebRTC
//   output           no print (⌘P and window.print), no clipboard writes
//                    (copy/cut events, execCommand, the async API), no Web
//                    Share, no drag of content out of the page, no popups
//                    (window.open) and no navigation by link
//
// It is NOT confinement. Code holding a reference taken before this ran, the
// browser's own menus (Save Page As, Print) and any other process are out of
// its reach: the host must confine the renderer independently. The fetch
// wrapper only NARROWS fetch: every request still starts in kernel net.ts
// (netFetch), the repo's one network chokepoint (scripts/test-offline.ts).

/** The one URL the protected page may request at run time (host contract). */
export const HOST_RPC_PATH = '/bento-tdf/rpc'

export interface Lockdown {
  /** Every refused attempt so far, by API name, in order (no content). */
  blocked(): readonly string[]
}

type Win = Window & typeof globalThis

/** Storage that never leaves this page: preferences work, nothing persists. */
function memoryStorage(): Storage {
  const map = new Map<string, string>()
  const store = {
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(String(k)) ?? null,
    setItem: (k: string, v: string) => { map.set(String(k), String(v)) },
    removeItem: (k: string) => { map.delete(String(k)) },
    clear: () => map.clear(),
  }
  return store as unknown as Storage
}

const define = (target: object, key: string, value: unknown) => {
  try {
    Object.defineProperty(target, key, { value, writable: false, configurable: false, enumerable: false })
  } catch { /* already locked by the browser: nothing more to narrow here */ }
}
const getter = (target: object, key: string, get: () => unknown, set?: (v: unknown) => void) => {
  try {
    Object.defineProperty(target, key, { get, set: set ?? (() => {}), configurable: false, enumerable: false })
  } catch { /* already locked by the browser */ }
}

export function installProtectedLockdown(win: Win, onBlocked: (what: string) => void = () => {}): Lockdown {
  const log: string[] = []
  const refuse = (what: string) => {
    log.push(what)
    try { onBlocked(what) } catch { /* reporting must never re-open the path */ }
  }
  const denied = (what: string) => () => { refuse(what); throw new DOMException(`${what} is disabled in protected mode`, 'SecurityError') }
  const rejected = (what: string) => () => { refuse(what); return Promise.reject(new DOMException(`${what} is disabled in protected mode`, 'SecurityError')) }
  const doc = win.document
  const nav = win.navigator

  // ---- browser storage
  define(win, 'localStorage', memoryStorage())
  define(win, 'sessionStorage', memoryStorage())
  define(win, 'indexedDB', Object.freeze({
    open: denied('indexedDB.open'),
    deleteDatabase: denied('indexedDB.deleteDatabase'),
    databases: rejected('indexedDB.databases'),
    cmp: (a: unknown, b: unknown) => (a === b ? 0 : String(a) < String(b) ? -1 : 1),
  }))
  define(win, 'caches', undefined)
  getter(doc, 'cookie', () => '', () => refuse('document.cookie'))
  for (const key of ['storage', 'serviceWorker']) define(nav, key, undefined)

  // ---- files: pickers absent (capability checks answer "no"), no handles
  for (const key of ['showSaveFilePicker', 'showOpenFilePicker', 'showDirectoryPicker']) define(win, key, undefined)
  if (win.DataTransferItem) define(win.DataTransferItem.prototype, 'getAsFileSystemHandle', undefined)

  // ---- network: the host RPC only
  const nativeFetch = win.fetch.bind(win)
  const origin = win.location.origin
  define(win, 'fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
    let url: URL | null = null
    try { url = new URL(input instanceof Request ? input.url : String(input), win.location.href) } catch { url = null }
    const method = String(init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (!url || url.origin !== origin || url.pathname !== HOST_RPC_PATH || url.search || method !== 'POST') {
      refuse('fetch')
      return Promise.reject(new TypeError('fetch is disabled in protected mode'))
    }
    return nativeFetch(input, init)
  })
  const noConstruct = (what: string) => function () { refuse(what); throw new DOMException(`${what} is disabled in protected mode`, 'SecurityError') }
  for (const key of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'BroadcastChannel', 'SharedWorker', 'Worker', 'RTCPeerConnection', 'webkitRTCPeerConnection']) {
    define(win, key, noConstruct(key))
  }
  define(nav, 'sendBeacon', () => { refuse('sendBeacon'); return false })

  // ---- output: print, clipboard, share, popups, links, drag-out
  define(win, 'print', () => refuse('print'))
  define(win, 'open', () => { refuse('window.open'); return null })
  const clip = nav.clipboard
  define(nav, 'clipboard', Object.freeze({
    // reading brings content INTO the deck; writing would take it out
    readText: clip?.readText ? clip.readText.bind(clip) : rejected('clipboard.readText'),
    read: clip?.read ? clip.read.bind(clip) : rejected('clipboard.read'),
    writeText: rejected('clipboard.writeText'),
    write: rejected('clipboard.write'),
  }))
  const execCommand = doc.execCommand.bind(doc)
  define(doc, 'execCommand', (cmd: string, ui?: boolean, value?: string) => {
    if (/^(copy|cut)$/i.test(cmd)) { refuse(`execCommand.${cmd.toLowerCase()}`); return false }
    return execCommand(cmd, ui, value)
  })
  for (const type of ['copy', 'cut'] as const) {
    doc.addEventListener(type, (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); refuse(type) }, true)
  }
  define(nav, 'share', rejected('navigator.share'))
  define(nav, 'canShare', () => false)

  // A link click either downloads (download=, blob:, data:) or navigates the
  // page away, which reaches the network and drops the editor. Only an
  // in-page #fragment is left alone. Detached anchors (the save fallback and
  // the image export call a.click() on one) never reach a document listener,
  // hence the prototype as well.
  const linkRefusal = (a: HTMLAnchorElement): string | null => {
    const href = a.getAttribute('href')
    if (a.hasAttribute('download')) return 'download'
    if (href === null || href.startsWith('#')) return null
    return /^(blob|data):/i.test(href.trim()) ? 'download' : 'navigate'
  }
  const anchorClick = win.HTMLAnchorElement.prototype.click
  define(win.HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
    const why = linkRefusal(this)
    if (why) { refuse(why); return }
    anchorClick.call(this)
  })
  doc.addEventListener('click', (ev) => {
    const a = ev.target instanceof Element ? ev.target.closest('a') : null
    const why = a && linkRefusal(a)
    if (why) { ev.preventDefault(); refuse(why) }
  }, true)

  // ⌘P / Ctrl+P is the browser's print; ⌘S / Ctrl+S its "Save Page As" (the
  // editor's own ⌘S command still runs: only the browser default is stopped).
  win.addEventListener('keydown', (ev) => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey) return
    const k = ev.key.toLowerCase()
    if (k === 'p') { ev.preventDefault(); refuse('print') }
    else if (k === 's') ev.preventDefault()
  }, true)

  // Dragging selected text or a picture out of the page hands it to another
  // application. The editor's own drags start on elements it marks draggable
  // (slide thumbnails, layer rows) and carry ids only.
  doc.addEventListener('dragstart', (ev) => {
    const t = ev.target instanceof Element ? ev.target : null
    if (!t || !t.closest('[draggable="true"]')) { ev.preventDefault(); refuse('drag-out') }
  }, true)

  return { blocked: () => Object.freeze([...log]) }
}
