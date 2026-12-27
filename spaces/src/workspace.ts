// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// THE JLBENTO WORKSPACE: one space that holds and opens slides, dash, draw and requirements
// documents, in the same file.
//
// WHAT IT IS. A page may carry another app's document instead of blocks
// (`Page.app`). The workspace build (vite.config.ts, WORKSPACE=1) bundles the
// single-file shells of those apps; opening such a page splices the page's
// document into a clean copy of its app's shell and runs it in a sandboxed
// frame. It is the apps' own editors, unchanged, at whatever version this
// workspace was built with.
//
// HOW A FRAME SAVES. Not with a bespoke protocol: the frame gets the SAME
// host bridge the native hosts inject (home/bridge.js), with this window as its
// transport. bridge.js already gives an app the file it was opened with
// (launchQueue) and an in-place writable handle (showSaveFilePicker), so every
// save path an app has — ⌘S, silent autosave write-back — writes through it
// with no change to any app, and documents saved by any past version behave
// the same. The transport is bridge.js's Android one (`__bentoTrayNative`,
// with objects and Blobs instead of JSON), relayed by postMessage with a per-frame token.
// Only three ops are answered: begin, read, write.
//
// WHAT IS STORED. Only the document block (`#bento-doc`'s body, exactly as
// the app wrote it — plain JSON, or an encrypted envelope the workspace never
// opens), never the shell: the shell comes from this build, so a workspace
// update updates every app inside it, and the space does not carry 4 copies
// of an app it already bundles.
//
// TRUST. A document is untrusted input (PLATFORM §4), and one imported from
// somewhere else doubly so. The frame is sandboxed WITHOUT allow-same-origin,
// so the app inside has an opaque origin: no access to this window, its
// storage or its file. It reaches the workspace only through the three ops,
// and only for its own page.

import { CAP_FIELDS } from '../../kernel/src/docfields.ts'
import type { SpacesDoc, Page, Block } from './model.ts'

type Bundle = { blanks: Record<string, Record<string, unknown>>; bridge: string; shells: Record<string, string> }
// Set by spaces/vite.config.ts: null in plain spaces, the shells in the
// workspace build. Absent (undefined) where the source is bundled some other
// way, as the node rigs do.
declare const __BENTO_WORKSPACE_BUNDLE__: Bundle | null | undefined
const bundle: Bundle | null = typeof __BENTO_WORKSPACE_BUNDLE__ !== 'undefined' ? __BENTO_WORKSPACE_BUNDLE__ : null

/**
 * The bundled shells, or null in the plain bento/spaces build. vite.config.ts
 * stores every `<` as U+E000 and every `"` as U+E001, so no shell's markup is
 * in this file's plain text; they are put back here, once.
 */
const unmask = (s: string) => s.replaceAll('\uE000', '<').replaceAll('\uE001', '"')
export const WORKSPACE: Bundle | null = bundle && {
  blanks: bundle.blanks,
  bridge: unmask(bundle.bridge),
  shells: Object.fromEntries(Object.entries(bundle.shells).map(([k, v]) => [k, unmask(v)])),
}

/** The release channel this build updates from: the workspace has its own. */
export const CHANNEL: 'workspace' | 'spaces' = WORKSPACE ? 'workspace' : 'spaces'

/** The documents a workspace page can hold, by their `format`. */
export const APP_FORMATS = ['bento/slides', 'bento/dash', 'bento/draw', 'bento/requirements'] as const
export type AppFormat = typeof APP_FORMATS[number]
export const isAppFormat = (f: unknown): f is AppFormat => APP_FORMATS.includes(f as AppFormat)

/** A page's other-app document. `block` is `#bento-doc`'s body, verbatim. */
export interface AppDoc { format: string; block: string }

/** The default icon of each kind, used when the page has none of its own. */
export const APP_ICON: Record<AppFormat, string> = { 'bento/slides': '🎞️', 'bento/dash': '📊', 'bento/draw': '✏️', 'bento/requirements': '🧩' }

/**
 * A new, empty document of `format`, titled `title`, as a document block.
 * Its own docId: the id is what recovery, versions and sync key on, so two
 * documents must never share one.
 */
export function blankBlock(format: AppFormat, title: string): string {
  const blank = WORKSPACE?.blanks[format]
  if (!blank) return ''
  const now = new Date().toISOString()
  const doc: Record<string, unknown> = { ...structuredClone(blank), docId: crypto.randomUUID(), title }
  if ('modified' in doc) doc.modified = now
  if ('created' in doc) doc.created = now
  return JSON.stringify(doc).replace(/</g, '\\u003c')
}

/**
 * A page's document WITHOUT its live-session capabilities (the kernel's
 * CAP_FIELDS: `collab`, which holds the room's private keys and invites).
 * A space is shared and exported through spaces' own copy table, which does
 * not look inside its pages' documents, so a document kept in a page keeps
 * no room: what is stored can be handed on with the space. Everything else
 * is kept as the app wrote it. A block that is not JSON is returned as is
 * (readBentoFile has already turned those away).
 */
export function withoutCapabilities(block: string): string {
  const cut = cutMembers(block, CAP_FIELDS)
  return cut.includes('<') ? cut.replace(/</g, '\\u003c') : cut
}

/**
 * `json` (an object) without its top-level members named in `keys`; anything
 * else comes back as it is. Cut out of the text, never parsed and written
 * again: a deck here can be 140 MB, and those two extra copies on every save
 * its app makes were part of what ran the tab out of memory.
 */
export function cutMembers(json: string, keys: readonly string[]): string {
  /** just past the string that opens at `i` */
  const stringEnd = (i: number): number => {
    for (;;) {
      i = json.indexOf('"', i + 1)
      if (i < 0) return -1
      let b = i
      while (json.charCodeAt(b - 1) === 92) b--
      if ((i - b) % 2 === 0) return i + 1
    }
  }
  const out: string[] = []
  let depth = 0, from = 0
  let member = -1          // where the current top-level member starts
  let named: string | null = null
  let kept = false, dropped = false
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i)
    if (c === 34) {
      const end = stringEnd(i)
      if (end < 0) return json
      if (depth === 1 && member < 0) {
        member = i
        try { named = JSON.parse(json.slice(i, end)) as string } catch { return json }
      }
      i = end - 1
    } else if (c === 123 || c === 91) {
      if (depth === 0 && (c === 91 || i !== json.length - json.trimStart().length)) return json
      depth++
      if (depth === 1) { out.push(json.slice(0, i + 1)); from = i + 1 }
    } else if (c === 125 || c === 93 || (c === 44 && depth === 1)) {
      if (depth === 1 && member >= 0) {
        // the member runs from `from` to here; its comma is written with the next
        if (keys.includes(named!)) dropped = true
        else { out.push(kept ? ',' : '', json.slice(from, i)); kept = true }
        from = i + 1
        member = -1
      }
      if (c === 44) continue
      if (--depth === 0) { out.push(json.slice(i)); break }
    }
  }
  return dropped && depth === 0 ? out.join('') : json
}

const BLOCK_RE = /(<script type="application\/bento\+json" id="bento-doc">)([\s\S]*?)(<\/script>)/

/** `#bento-doc`'s body in a Bento file, trimmed, or null when it has none. */
export function blockOf(html: string): string | null {
  const m = BLOCK_RE.exec(html)
  return m ? m[2].replace(/\r\n/g, '\n').trim() : null
}

/**
 * A whole, standalone Bento file: `format`'s shell with `block` spliced in.
 * The block is the body an app wrote into its own file, so it is already
 * escaped for the splice contract (no `</script>` can be in it); one that
 * somehow carries one is refused rather than spliced.
 */
export function fileFor(format: string, block: string, langs: readonly string[] = [], kept?: string): string | null {
  // a kept app (SpacesDoc.apps) when the page names one, else the bundled one
  const shell = kept ?? WORKSPACE?.shells[format]
  if (!shell || /<\/script/i.test(block)) return null
  // only whole, well-formed pack elements go back in (see langsOf)
  const packs = langs.filter((l) => LANG_ONE.test(l)).join('')
  return shell.replace(BLOCK_RE, (_m, open: string, _old: string, close: string) => open + block + close + packs)
}

/**
 * The language packs a Bento file carries: its `application/bento+lang`
 * blocks, each kept whole. PLATFORM §8: an installed pack lives in the file
 * and nowhere else, so a page keeps its document's packs beside the document
 * (`Page.app.langs`), takes them from each save its app makes, and puts them
 * back in every file it builds. The pack's text is escaped like #bento-doc
 * (registerShellBlocks), so it holds no `</script`.
 */
// (`<\\/script`, not a bare end tag: this source is inlined into the shell)
const LANG_EL = '<script type="application/bento\\+lang" id="bento-lang-[A-Za-z0-9-]{1,40}">(?:(?!<\\/script)[\\s\\S])*<\\/script>'
const LANG_ALL = new RegExp(LANG_EL, 'gi')
const LANG_ONE = new RegExp('^' + LANG_EL + '$', 'i')
export function langsOf(html: string): string[] {
  return html.match(LANG_ALL) ?? []
}

/**
 * What a picked file holds, if it is a document this workspace can open.
 * Its `format` is read from the block's JSON; an encrypted file says it in its
 * envelope's `format` field when it says it at all.
 */
export function readBentoFile(html: string): { format: string; block: string; title: string; langs: string[]; shell?: string } | { error: 'not-bento' | 'unsupported'; format?: string } {
  const block = blockOf(html)
  if (block === null) return { error: 'not-bento' }
  let parsed: { format?: unknown; title?: unknown } | null = null
  try { parsed = block ? JSON.parse(block) : null } catch { return { error: 'not-bento' } }
  const format = parsed?.format
  const title = typeof parsed?.title === 'string' ? parsed.title : ''
  // Existing Requirements analyses may carry a newer or customized studio
  // (including the populated test inventory editions). Keep their own shell
  // rather than silently downgrade it to the bundled blank template.
  if (isAppFormat(format) && format !== 'bento/requirements') return { format, block: withoutCapabilities(block), title, langs: langsOf(html) }
  // AN APP THIS WORKSPACE DOES NOT BUNDLE comes with the file: the file is
  // its own app, kept once in the space (SpacesDoc.apps) and run like the
  // bundled ones. Never a space (that has its own import) and never a
  // workspace, which would nest the shell that is running this.
  const unsupported = { error: 'unsupported' as const, format: typeof format === 'string' ? format : undefined }
  if (!WORKSPACE || typeof format !== 'string' || !FORMAT_RE.test(format) || NOT_KEPT.includes(format)) return unsupported
  const shell = keptShell(html)
  if (shell === null) return unsupported
  return { format, block: withoutCapabilities(block), title, langs: langsOf(html), shell }
}

const FORMAT_RE = /^[a-z0-9][a-z0-9.-]{0,40}\/[a-z0-9][a-z0-9.-]{0,40}$/
const NOT_KEPT = ['bento/spaces', 'bento/workspace']
// (`<\/title>`: this source is inlined into the shell, like LANG_EL)
const TITLE_RE = /<title>[\s\S]*?<\/title>/i

/**
 * The app a Bento file carries, as a workspace keeps it: the file with its
 * document block emptied, its language packs taken out (a page keeps its
 * own) and its title reset, so every document made by one build of an app
 * keeps the same copy. Null unless the file has exactly one document block.
 */
export function keptShell(html: string): string | null {
  if ((html.match(/id="bento-doc"/g) ?? []).length !== 1 || !BLOCK_RE.test(html)) return null
  const shell = withoutPreview(html
    .replace(BLOCK_RE, (_m, open: string, _b: string, close: string) => open + close)
    .replace(LANG_ALL, '')
    .replace(SHELL_BLOCKS, ''))
  return shell === null ? null : shell.replace(TITLE_RE, '<title>bento</title>')
}

// Every other block a file carries beside its document (registerShellBlocks:
// language packs today) is that document's, not the app's.
const SHELL_BLOCKS = new RegExp('<script type="application/bento\\+(?!json")[a-z0-9-]{1,30}" id="[A-Za-z0-9-]{1,60}">(?:(?!<\\/script)[\\s\\S])*<\\/script>', 'gi')

/**
 * THE FIRST-PAGE PREVIEW a saved file carries (kernel save.ts): a
 * `[data-bento-preview]` element drawn from the document, then the remover
 * script that deletes it at load. It is the document in plain HTML, so it must
 * not stay in the app every later page and export is built from: a protected
 * export would carry another document's first page in the clear. Each preview
 * runs from the tag that opens it to the end of its remover. The shells
 * themselves never contain the attribute (their code ships compressed), so
 * any that is left, or a preview without its remover, means the file is not
 * shaped as expected, and it is refused rather than kept.
 */
const PREVIEW = 'data-bento-preview'
function withoutPreview(html: string): string | null {
  for (let i = 0; i < 8 && html.includes(PREVIEW); i++) {
    const open = html.lastIndexOf('<', html.indexOf(PREVIEW))
    const rem = html.indexOf('<script ' + PREVIEW, open)
    const end = rem < 0 ? -1 : html.indexOf('</' + 'script>', rem)
    if (open < 0 || end < 0) return null
    html = html.slice(0, open) + html.slice(end + 9)
  }
  return html.includes(PREVIEW) ? null : html
}

/** What a kept app is filed under: the SHA-256 of its shell, in hex. Null
 *  where the browser offers no digest (not a secure context). */
export async function shellKey(shell: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(shell))
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * APPS THIS BROWSER WAS TOLD TO RUN. A kept app is code that came with a
 * file, so the first time it would run here the person is asked (editor
 * showApp). The answer is kept in this browser, never in the space: a space
 * cannot vouch for the apps it carries. It is kept by the shell's hash, and
 * the hash is taken again from the shell itself before it counts, so a file
 * that files other code under a trusted key is asked about all the same.
 */
const TRUST_KEY = 'bento-workspace-trusted-apps'
function trustedKeys(): string[] {
  try { const v = JSON.parse(localStorage.getItem(TRUST_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [] } catch { return [] }
}
export async function appTrusted(key: string, shell: string): Promise<boolean> {
  return trustedKeys().includes(key) && await shellKey(shell) === key
}
export function trustApp(key: string): void {
  try { localStorage.setItem(TRUST_KEY, JSON.stringify([...new Set([...trustedKeys(), key])].slice(-50))) } catch { /* private mode: asked again next time */ }
}

/** A file name for an exported page: its title, made safe, as `.bento.html`. */
export function exportName(title: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return (base || 'Untitled') + '.bento.html'
}

/** Download `text` as `name`. */
export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/html' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

// ── the frame host ──────────────────────────────────────────────────────────

export interface FrameHooks {
  /** The page's document block as it stands now. */
  block(): string
  /** The language packs kept with it (langsOf). */
  langs(): string[]
  /** The app wrote its document: store `block` on the page. False when the
   *  workspace cannot take it (read-only); the app is told its save failed. */
  write(block: string, langs: string[]): boolean
  /** The app's own "Save a copy…": write `block` out as a file named `name`,
   *  protected like the workspace. Resolves false when nothing was written. */
  saveCopy(name: string, block: string, langs: string[]): Promise<boolean>
  /** Whether the app holds work the workspace does not have has changed. */
  unsaved(): void
}

/** An app running in its frame. */
export interface MountedApp {
  frame: HTMLIFrameElement
  /** The stored document it last agreed with. */
  synced(): string
  /** It holds work it has not saved into the workspace. */
  unsaved(): boolean
  /** Have it save now. False when, after at most `ms`, it still holds work. */
  handOver(ms: number): Promise<boolean>
  dispose(): void
}

/** The sandbox an app runs in: its own scripts, downloads, dialogs, print. */
const SANDBOX = 'allow-scripts allow-downloads allow-modals allow-popups allow-forms'

const esc = (js: string) => js.replace(/<\/(script)/gi, '<\\/$1')

/**
 * HOW THE WORKSPACE ASKS AN APP FOR ITS UNSAVED WORK. No app publishes "am I
 * unsaved", but every one of them already answers it: its leave-page guard
 * cancels `beforeunload` while it holds work that is not in its file. So the
 * shim raises that event itself and reads the answer, and saves by pressing
 * the app's own ⌘S. Both work in every version of every app.
 *
 * `watch` also asks once in a while, so the workspace's unsaved dot is true.
 * Only for the bundled apps: a kept app's guard may do more than answer
 * (bento/type closes the field being typed in), so it is asked only when the
 * workspace is saving. Up to `ms` per save; an app that does not take ⌘S has
 * three seconds, in which its own autosave may still hand the work over.
 */
function asker(watch: boolean): string {
  return `var held=function(){var e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented};` +
    `var last=null;var tell=function(d,n){last=d;parent.postMessage({bentoWs:t,held:d,n:n},'*')};` +
    `tell(false);` +
    (watch ? `setInterval(function(){var d=held();if(d!==last)tell(d)},700);` : '') +
    `var hand=function(n,ms){if(!held())return tell(false,n);` +
    `var k=new KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true,bubbles:true,cancelable:true});` +
    `(document.activeElement||document.body).dispatchEvent(k);if(!k.defaultPrevented)ms=Math.min(ms,3000);` +
    `var end=Date.now()+ms;var wait=function(){var d=held();if(d&&Date.now()<end)return setTimeout(wait,${watch ? 60 : 250});tell(d,n)};setTimeout(wait,0)};`
}

/** The scripts that make bridge.js speak to this window, before the app boots. */
function shim(token: string, watch: boolean): string {
  const transport = `(function(){var t=${JSON.stringify(token)};var o={blobs:true,onmessage:null,` +
    `postMessage:function(s){parent.postMessage({bentoWs:t,m:s},'*')}};` +
    asker(watch) +
    `addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.bentoWs!==t)return;` +
    `if(e.data.hello)tell(last===true);else if(e.data.hand)hand(e.data.hand,e.data.ms);else if(o.onmessage)o.onmessage({data:e.data.r})});` +
    `window.__bentoTrayNative=o})()`
  // data-bento-transient: an app's own "Save a copy" leaves them out
  // (kernel save.ts), so the copy saves like any file once it is on its own
  return `<script data-bento-transient>${esc(transport)}</script><script data-bento-transient>${esc(WORKSPACE?.bridge ?? '')}</script>`
}

/**
 * Run `format`'s app in a sandboxed frame on the page's document.
 * Returns the frame and a function that stops listening.
 */
export function mountApp(format: string, fileName: string, hooks: FrameHooks, kept?: string): MountedApp | null {
  // the stored document this frame last agreed with: what it was opened on,
  // then each save it made. When the page's block is anything else, the
  // workspace changed it underneath (a restored version, an undo) and this
  // frame is stale: its saves are refused and the editor reopens it.
  let synced = hooks.block()
  const file = fileFor(format, synced, hooks.langs(), kept)
  if (file === null) return null
  // The page as a file, for the app's reads. It reads before and after every
  // write only to see whether the file moved, so one Blob answers them all
  // until the document changes.
  let served: { block: string; langs: string; blob: Blob } | null = null
  const asFile = (): Blob => {
    const block = hooks.block(), langs = hooks.langs(), key = langs.join('\n')
    if (!served || served.block !== block || served.langs !== key) {
      served = { block, langs: key, blob: new Blob([fileFor(format, block, langs, kept) ?? ''], { type: 'text/html' }) }
    }
    return served.blob
  }
  const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
  const frame = document.createElement('iframe')
  frame.className = 'sp-appframe'
  frame.setAttribute('sandbox', SANDBOX)
  frame.setAttribute('title', fileName)
  // Before the shell's first byte, so bridge.js is in place when the app
  // reads its capabilities at boot.
  const watch = kept === undefined && isAppFormat(format)
  frame.srcdoc = file.replace(/<head>/i, (h) => h + shim(token, watch))

  // The first begin is the open document (bridge.js asks for it at launch);
  // every later one is a "save a copy", which becomes a download.
  let vended = false
  const exports = new Map<string, string>()
  let n = 0
  let up = false // the frame's scripts are running: before that it holds nothing
  let held = false, asked = 0
  let silent = false // it left the last question unanswered: do not wait long again
  const asking = new Map<number, (clean: boolean) => void>()
  const setHeld = (v: boolean) => { if (held !== v) { held = v; hooks.unsaved() } }
  const onMessage = async (e: MessageEvent) => {
    const d = e.data as { bentoWs?: unknown; m?: unknown; held?: unknown; n?: unknown } | null
    if (e.source !== frame.contentWindow || !d || d.bentoWs !== token) return
    if (typeof d.held === 'boolean') {
      up = true
      silent = false
      setHeld(d.held)
      if (typeof d.n === 'number') asking.get(d.n)?.(!d.held)
      return
    }
    if (!d.m || typeof d.m !== 'object') return
    const m = d.m as { id?: unknown; op?: unknown; name?: unknown; text?: unknown; blob?: unknown; suggestedName?: unknown }
    const reply = (ok: boolean, value: unknown) => {
      frame.contentWindow?.postMessage({ bentoWs: token, r: { id: m.id, ok, value } }, '*')
      // a save that was refused will not land by waiting for it
      if (!ok && m.op === 'write') for (const done of [...asking.values()]) done(false)
    }
    if (m.op === 'begin') {
      if (!vended) { vended = true; reply(true, fileName); return }
      const name = `copy-${++n}`
      exports.set(name, typeof m.suggestedName === 'string' && m.suggestedName ? m.suggestedName : fileName)
      reply(true, name)
    } else if (m.op === 'read') {
      reply(true, m.name === fileName ? asFile() : '')
    } else if (m.op === 'write' && (typeof m.text === 'string' || m.blob instanceof Blob)) {
      let text: string
      try { text = m.blob instanceof Blob ? await m.blob.text() : m.text as string } catch { reply(false, 'the file could not be read'); return }
      if (m.name === fileName) {
        const got = blockOf(text)
        if (got === null) { reply(false, 'not a Bento file'); return }
        if (hooks.block() !== synced) { reply(false, 'this document was changed in the workspace'); return }
        const block = withoutCapabilities(got)
        const langs = langsOf(text)
        if (block !== synced || langs.join('\n') !== hooks.langs().join('\n')) {
          // set first: the write repaints the editor, which keeps only frames in step
          const was = synced
          synced = block
          if (!hooks.write(block, langs)) { synced = was; reply(false, 'the workspace is read-only'); return }
        }
        reply(true, null)
      } else if (typeof m.name === 'string' && exports.has(m.name)) {
        // never the frame's bytes as they are: the frame has its own (empty)
        // password state, so a copy out of a protected workspace would be
        // plain. The document goes out through the workspace's own export.
        const got = blockOf(text)
        if (got === null) { reply(false, 'not a Bento file'); return }
        const name = exports.get(m.name)!
        void hooks.saveCopy(name, withoutCapabilities(got), langsOf(text)).then(
          (done) => reply(done, done ? null : 'the copy could not be protected'),
          () => reply(false, 'the copy could not be written'))
      } else reply(false, 'unknown file')
    } else reply(false, 'unsupported')
  }
  addEventListener('message', onMessage)
  // Whatever the frame shows after a load is asked to speak up. One that went
  // to another address has no shim to answer: that app is gone, and with it
  // anything it held.
  frame.addEventListener('load', () => {
    up = false
    setHeld(false)
    frame.contentWindow?.postMessage({ bentoWs: token, hello: true }, '*')
  })
  const handOver = (ms: number) => new Promise<boolean>((resolve) => {
    if (!up) { resolve(true); return }
    const n = ++asked
    const done = (clean: boolean) => { clearTimeout(timer); asking.delete(n); resolve(clean) }
    // Longer than the app's own limit: this one is for an app that is stuck.
    // Unless it is watched and last said it holds nothing, that means it may
    // hold work, so it is unsaved until it answers.
    const timer = setTimeout(() => {
      silent = true
      if (!watch) setHeld(true)
      done(!held)
    }, silent ? 1000 : ms + 500)
    asking.set(n, done)
    frame.contentWindow?.postMessage({ bentoWs: token, hand: n, ms }, '*')
  })
  return {
    frame, handOver, synced: () => synced, unsaved: () => held,
    dispose: () => {
      removeEventListener('message', onMessage)
      for (const done of [...asking.values()]) done(true)
    },
  }
}

/**
 * WHAT A FRESH WORKSPACE OPENS WITH: spaces' starter, behind a first page that
 * says what this file is for, with one of each other-app document under it.
 * Without it the workspace opened looking exactly like plain spaces and
 * nothing on screen said the other apps were in it. English only, like the
 * starter it heads (starter.ts says why).
 */
export function workspaceStarter(doc: SpacesDoc): SpacesDoc {
  if (!WORKSPACE) return doc
  const home = 'sd-ws-home'
  let seq = 0
  const app = (id: string, title: string, format: AppFormat): Page =>
    ({ id, title, parent: home, icon: APP_ICON[format], blocks: [], app: { format, block: blankBlock(format, title) } })
  const p = (html: string): Block => ({ id: `sd-ws-${seq++}`, type: 'p', html })
  const block = (type: string, html: string, extra: Partial<Block> = {}): Block => ({ id: `sd-ws-${seq++}`, type, html, ...extra })
  const start: Page = {
    id: home,
    title: 'jlbento workspace',
    icon: 'compass',
    blocks: [
      p('This file is a space that also holds <strong>decks</strong>, <strong>workbooks</strong>, <strong>drawings</strong> and <strong>requirements analyses</strong>. Each one is a page here, and opening it runs its own app — bento/slides, bento/dash, bento/draw or bento/requirements — inside this file.'),
      block('h2', 'Try it'),
      block('todo', 'Open <a href="#p/sd-ws-deck">A deck</a>, <a href="#p/sd-ws-workbook">A workbook</a>, <a href="#p/sd-ws-drawing">A drawing</a> or <a href="#p/sd-ws-requirements">A requirements analysis</a> and change something', { done: false }),
      block('todo', 'Make another with <strong>Other apps</strong> at the top of the page list', { done: false }),
      block('todo', 'Bring one in: ＋ ▾ in the page list → <strong>Import a Bento file…</strong>', { done: false }),
      block('todo', 'Save the workspace (<code>⌘S</code> out here): it saves the open apps too', { done: false }),
      block('h2', 'Good to know'),
      p('An app saves into this workspace, and the workspace saves to your disk: until you save the workspace, the app’s work is only in this window. <strong>Save as standalone file</strong>, at the top right of an app page, downloads that one document as its own file.'),
      p('The pages after these are the bento/spaces tour: writing, tables, links, the tracker and the journal. Rewrite or delete any of them.'),
    ],
  }
  return {
    ...doc,
    title: 'My workspace',
    home,
    pages: [
      start,
      app('sd-ws-deck', 'A deck', 'bento/slides'),
      app('sd-ws-workbook', 'A workbook', 'bento/dash'),
      app('sd-ws-drawing', 'A drawing', 'bento/draw'),
      app('sd-ws-requirements', 'A requirements analysis', 'bento/requirements'),
      ...doc.pages,
    ],
  }
}
