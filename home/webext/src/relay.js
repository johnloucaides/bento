// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// The isolated-world half of the bridge: a pure relay.
//
// Content scripts in the ISOLATED world can talk to the extension but cannot
// touch the page's globals; a MAIN-world script can define `showSaveFilePicker`
// but has no extension APIs. Neither half can do the job alone, so the pair
// meet over `window.postMessage`.
//
// This file deliberately holds NO logic. It does not decide what may be
// written, does not read the document, and does not touch the filesystem — it
// forwards message shapes and nothing else. Every decision that matters
// lives on the extension side, which is the only side the page cannot reach.
//
// Two transports. A save is one request and one answer, so it rides
// `sendMessage`. An assistant turn (slides/src/editor/assistant/transport.ts)
// streams: one `res` and then `evt` frames until done — so each turn opens a
// PORT, and the frames come back over it with the page's own id. The port is
// what binds the turn to this tab: an abort is posted on the port that started
// the turn, and there is no way to name anyone else's.
//
// WHAT THIS ACCEPTS IS THE SECURITY OF THE FEATURE (review of #512, §4):
// `ev.source === window` below, and the manifest's default `all_frames: false`,
// mean only the top document's own scripts can post a request here. An iframe
// on a slide — a live web embed runs with allow-scripts — can reach
// `parent.postMessage`, but its frame arrives with ITS window as the source and
// is dropped. Guarded by scripts/test-webext-assistant.ts.

const CH = '__bento_tray__'
const ASSISTANT_PORT = 'bento-assistant'
const ASSISTANT_ID = 'asst-'

/** Streaming turns in flight, by the page's request id, so an abort finds its port. */
const streams = new Map()

const post = (frame) => window.postMessage({ [CH]: true, ...frame }, '*')

/** One assistant turn over its own port; every frame back is re-posted to the page as-is. */
function streamTurn(d) {
  let port
  try {
    port = chrome.runtime.connect({ name: ASSISTANT_PORT })
  } catch (e) {
    post({ dir: 'res', id: d.id, result: { ok: false, reason: String(e?.message || e) } })
    return
  }
  streams.set(d.id, port)
  let answered = false
  port.onMessage.addListener((m) => {
    if (!m || m.id !== d.id) return
    if (m.dir === 'res') {
      answered = true
      post({ dir: 'res', id: d.id, result: m.result })
      if (!m.result?.ok) { streams.delete(d.id); port.disconnect() }
    } else if (m.dir === 'evt') {
      // `assistant.document` asks the page for the deck; `done` carries
      // prose or an ops patch (`mode`, `ops`, `note`, `focus`) — forwarded as
      // named fields, never the whole frame.
      post({ dir: 'evt', id: d.id, kind: m.kind, text: m.text, reason: m.reason, code: m.code, mode: m.mode, ops: m.ops, note: m.note, focus: m.focus, sources: m.sources })
      if (m.kind === 'assistant.done' || m.kind === 'assistant.error') { streams.delete(d.id); port.disconnect() }
    }
  })
  port.onDisconnect.addListener(() => {
    // The worker went away mid-turn (reload, eviction). The page is told once,
    // in whichever shape it is still waiting for.
    if (!streams.delete(d.id)) return
    if (!answered) post({ dir: 'res', id: d.id, result: { ok: false, reason: 'disconnected' } })
    else post({ dir: 'evt', id: d.id, kind: 'assistant.error', reason: 'disconnected' })
  })
  port.postMessage({ op: d.op, id: d.id, payload: d.payload })
}

/**
 * Say hello, once, on load.
 *
 * This is the ONLY thing here that the page did not ask for, and it exists to
 * fix a chicken-and-egg. The tray lists documents by walking granted folders,
 * but a `FileSystemDirectoryHandle` has no path, so it cannot turn one into a
 * URL to open. The path is learned by subtracting a file's route-from-the-grant
 * from its absolute `sender.url` — and that only happened during a SAVE. So on
 * a fresh install every row was listed and none could be opened, which is
 * exactly as useful as no list at all.
 *
 * Opening a document is the natural moment to learn where its folder is. One
 * document opened teaches the prefix for its whole folder, and every other
 * document in there becomes openable from the tray.
 *
 * It sends no payload — the extension reads `sender.url`, which the browser
 * stamps and this page cannot forge — and ignores the answer. A page that
 * cannot be placed inside a grant simply is not one, and nothing is written
 * either way.
 */
chrome.runtime.sendMessage({ op: 'hello' }).catch(() => {
  /* worker asleep, extension reloading, page outside every grant — all fine */
})

// ---------------------------------------------------------------- DocStore
//
// The page speaks BYTES (store.get/set/list/delete — the kernel's DocStore
// interface); runtime messaging speaks JSON. So this is the one place bytes
// become base64 and back, and a large value is cut into chunks under one
// transaction id and committed in one step (store.js). Encoding, not logic:
// every decision — which partition, what is allowed — is the worker's.
const STORE_CHUNK = 3 * 1024 * 1024
const STORE_MAX = 64 * 1024 * 1024
const toB64 = (u8) => {
  // Native typed-array codec avoids the full intermediate binary string.
  // Keep standard padded base64 and the existing fallback on older browsers.
  if (typeof u8.toBase64 === 'function') return u8.toBase64()
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromB64 = (b64) => {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64)
  const s = atob(b64)
  const u8 = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i)
  return u8
}
// Decode into the final owned buffer. Native setFromBase64 may consume
// only the input that fits, so check both consumed characters and written
// bytes. The fallback preserves the existing decoder on older browsers.
function decodeInto(out, at, data) {
  if (typeof data !== 'string' || data.length > Math.ceil(STORE_CHUNK / 3) * 4)
    throw Error('invalid recovery chunk')
  const target = out.subarray(at, Math.min(out.length, at + STORE_CHUNK))
  if (typeof target.setFromBase64 === 'function') {
    const { read, written } = target.setFromBase64(data)
    if (read !== data.length || !Number.isInteger(written) || written < 0 || written > target.length)
      throw Error('invalid recovery chunk length')
    return written
  }
  const part = fromB64(data)
  if (part.length > target.length) throw Error('invalid recovery chunk length')
  target.set(part)
  return part.length
}
const ask = (op, payload) => chrome.runtime.sendMessage({ op, payload })

async function storeRequest(op, payload) {
  if (op === 'store.recovery.status') return ask(op, {})
  if (op === 'store.recovery.readPart') {
    // Do not accept a page-selected partition, key name or extra fields.
    if (!payload || Object.keys(payload).some(k => k !== 'generation' && k !== 'i'))
      return { ok: false, reason: 'bad request' }
    const r = await ask(op, { generation: payload.generation, i: payload.i })
    if (!r?.ok) return r
    if (r.generation !== payload.generation || r.i !== payload.i ||
        !Number.isInteger(r.size) || r.size < 0 || r.size > STORE_CHUNK ||
        typeof r.data !== 'string' || r.data.length !== Math.ceil(r.size / 3) * 4)
      return { ok: false, reason: 'invalid response' }
    const bytes = new Uint8Array(r.size)
    if (decodeInto(bytes, 0, r.data) !== r.size) return { ok: false, reason: 'invalid response' }
    return { ok: true, generation: r.generation, i: r.i, bytes }
  }
  if (op === 'store.recovery.seal') return ask(op, { sealed: payload?.sealed })
  if (op === 'store.recovery.begin') return ask(op, { expected: payload?.expected, parts: payload?.parts })
  if (op === 'store.recovery.stage') {
    const bytes = payload?.bytes
    if (!(bytes instanceof Uint8Array)) return { ok: false, reason: 'bytes must be a Uint8Array' }
    if (bytes.length > STORE_CHUNK) return { ok: false, reason: 'chunk too large' }
    return ask(op, { tx: payload.tx, i: payload.i, data: toB64(bytes) })
  }
  if (op === 'store.recovery.commit' || op === 'store.recovery.abort') return ask(op, { tx: payload?.tx })
  if (op === 'store.set') {
    const bytes = payload?.bytes
    if (!(bytes instanceof Uint8Array)) return { ok: false, reason: 'bytes must be a Uint8Array' }
    if (bytes.length > STORE_MAX) return { ok: false, reason: 'too large' }
    if (bytes.length <= STORE_CHUNK) return ask('store.set', { name: payload.name, data: toB64(bytes) })
    const tx = crypto.randomUUID()
    let n = 0
    for (let i = 0; i < bytes.length; i += STORE_CHUNK, n++) {
      const r = await ask('store.put', { name: payload.name, tx, i: n, data: toB64(bytes.subarray(i, i + STORE_CHUNK)) })
      if (!r?.ok) return r
    }
    return ask('store.commit', { name: payload.name, tx, n })
  }
  if (op === 'store.get') {
    // a value replaced mid-read is read again from the top, once
    for (let attempt = 0; attempt < 2; attempt++) {
      const m = await ask('store.get', { name: payload?.name })
      if (!m?.ok) return m
      if (!m.found) return { ok: true, bytes: null }
      if (typeof m.inline === 'string') return { ok: true, bytes: fromB64(m.inline) }
      const out = new Uint8Array(m.size)
      let at = 0
      let gone = false
      for (let i = 0; i < m.n;) {
        // Only the worker's head response can opt this read into batching.
        // Never request more than two chunks or batch member key reads.
        const paired = payload.name === 'recovery' && m.batch === 2 && i + 2 <= m.n
        const c = await ask('store.chunk', { name: payload.name, tx: m.tx, i, ...(paired ? { count: 2 } : {}) })
        if (!c?.ok) { if (c?.reason === 'gone') { gone = true; break } return c }
        if (paired) {
          if (!Array.isArray(c.chunks) || c.chunks.length !== 2)
            return { ok: false, reason: 'invalid recovery batch' }
          for (const data of c.chunks) at += decodeInto(out, at, data)
          i += 2
        } else {
          at += decodeInto(out, at, c.data)
          i++
        }
      }
      if (!gone) {
        if (at !== out.length) return { ok: false, reason: 'invalid recovery length' }
        return { ok: true, bytes: out }
      }
    }
    return { ok: false, reason: 'changed while reading' }
  }
  if (op === 'store.list') return ask('store.list', { prefix: payload?.prefix ?? '' })
  if (op === 'store.delete') return ask('store.delete', { name: payload?.name })
  return { ok: false, reason: 'unknown op' }
}

window.addEventListener('message', async (ev) => {
  const d = ev.data
  // Same-window only: `ev.source !== window` rejects anything posted in from a
  // frame or an opener, which is the one way a page could try to speak for
  // another document.
  if (ev.source !== window || !d || d[CH] !== true || d.dir !== 'req') return

  if (typeof d.op === 'string' && d.op.startsWith('store.')) {
    let result
    try { result = await storeRequest(d.op, d.payload) } catch (e) { result = { ok: false, reason: String(e?.message || e) } }
    const response = { [CH]: true, dir: 'res', id: d.id, result }
    // The successful get owns a fresh, complete byte buffer. Transfer
    // ownership to the page rather than structured-cloning the entire
    // restored document; nothing in the relay uses it after posting.
    if ((d.op === 'store.get' || d.op === 'store.recovery.readPart') && result?.ok && result.bytes instanceof Uint8Array) {
      window.postMessage(response, '*', [result.bytes.buffer])
    } else window.postMessage(response, '*')
    return
  }

  if (typeof d.op === 'string' && d.op.startsWith('assistant.')) {
    // The page mints these ids with a prefix of its own; anything else is not
    // the page's assistant client and gets nothing.
    if (typeof d.id !== 'string' || !d.id.startsWith(ASSISTANT_ID)) return
    if (d.op === 'assistant.send' || d.op === 'assistant.turn') return streamTurn(d)
    if ((d.op === 'assistant.document' || d.op === 'assistant.check') && streams.has(d.id)) {
      // The page's answer to the extension's ask (the material, or a dry
      // run of a patch) — recognised by the TURN's id, since `assistant.check`
      // is also the name of the page's own reachability probe: that one
      // carries a fresh id and falls through to sendMessage below. (Routing
      // every assistant.check here answered the probe ok:false with no
      // reason.)
      const port = streams.get(d.id)
      try { port.postMessage({ op: d.op, id: d.id, payload: d.payload }) } catch { /* closed */ }
      post({ dir: 'res', id: d.id, result: { ok: true } })
      return
    }
    if (d.op === 'assistant.abort') {
      // Only a turn THIS tab started has a port here to post on.
      const port = streams.get(d.payload?.req)
      if (port) { try { port.postMessage({ op: 'assistant.abort' }) } catch { /* already closed */ } }
      post({ dir: 'res', id: d.id, result: { ok: true } })
      return
    }
  }

  let result
  try {
    result = await chrome.runtime.sendMessage({ op: d.op, payload: d.payload })
  } catch (e) {
    // The service worker can be asleep or the extension reloading; a failure
    // here means the page falls back to the native picker, not that a save is
    // lost.
    result = { ok: false, reason: String(e?.message || e) }
  }
  window.postMessage({ [CH]: true, dir: 'res', id: d.id, result }, '*')
})
