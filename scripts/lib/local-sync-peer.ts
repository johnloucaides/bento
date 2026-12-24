// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// One open document, for scripts/test-local-sync-clients.ts: the app's REAL
// store, session and online transport, in a process of its own (the transports
// keep one connection per page in a module variable, so each "page" needs its
// own modules). It talks to a relay over Node's own WebSocket and fetch.
//
// The rig bundles it, once for each app (`APP`). A process, not a thread, so that
// one that dies or hangs is seen: a thread that ended on an error left the rig
// waiting for its answer for good.
//
// BroadcastChannel is replaced first, by one that goes nowhere: two copies of a
// document on one machine sync through it with no relay at all. Here each is a
// process, but a row must never pass with the server switched off.

(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = class { onmessage = null; postMessage() {} close() {} }
;(globalThis as { window?: unknown }).window = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (h: number) => clearTimeout(h),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms), clearInterval: (h: number) => clearInterval(h),
  addEventListener: () => {},
}
;(globalThis as { document?: unknown }).document = { hidden: false, addEventListener() {} }

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any
declare const APP: 'slides' | 'dash'
const online: Any = APP === 'dash' ? await import('../../dash/src/sync/online.ts') : await import('../../slides/src/sync/online.ts')
const { Store }: Any = APP === 'dash' ? await import('../../dash/src/store.ts') : await import('../../slides/src/store.ts')
const { SyncSession }: Any = APP === 'dash' ? await import('../../dash/src/sync/session.ts') : await import('../../slides/src/sync/session.ts')
const audience: Any = APP === 'dash' ? null : await import('../../slides/src/audience.ts')

let session: Any = null
let store: Any = null
const notices: string[] = []
const shows: Any[] = []
const open = (d: Any) => {
  store = new Store(d)
  session = new SyncSession(store)
  session.onNotice((n: Any) => notices.push(n.code))
  session.onShow?.((e: Any) => shows.push(e))
  online.joinFromDoc(session, store)
}
const bare = () => { const { collab: _c, ...rest } = store.doc; return rest }

const calls: Record<string, (...a: Any[]) => Any> = {
  mint: () => online.mintCollab(),
  invite: (ownerPriv: string, role: string) => online.mintInvite(ownerPriv, role),
  roomKey: () => online.mintRoomKey(),
  status: () => online.onlineTransport()?.status ?? 'none',
  me: () => online.onlineTransport()?.myPub ?? null,
  doc: bare,
  /** what the saved file would hold, sharing keys and edit history included */
  saved: () => { const d = JSON.parse(JSON.stringify(store.doc)); session.stampInto(d); return d },
  notices: () => notices.splice(0),
  shows: () => shows.splice(0),
  peers: () => session.peers().length,
  revoke: (pub: string, owner: string, priv: string) => online.onlineTransport().revokeKey(pub, owner, priv),
  // edits, the way each app makes them
  title: (t: string) => APP === 'dash' ? store.commit({ op: 'setTitle', title: t }) : store.commit(() => { store.doc.title = t }),
  text: (id: string, html: string) => store.commit(() => { for (const s of store.doc.slides) for (const e of s.elements) if (e.id === id) e.html = html }),
  add: (el: Any) => store.commit(() => { store.doc.slides[0].elements.push(el) }),
  picture: (key: string, uri: string) => store.commit(() => {
    ;(store.doc.assets ??= {})[key] = uri
    store.doc.slides[0].elements.push({ id: `img-${key}`, type: 'image', x: 0, y: 0, w: 10, h: 10, src: `asset:${key}` })
  }),
  cells: (col: string, rids: number[], v: Any[]) => store.commit([{ op: 'setCells', sheet: 'sh', col, rids, v }]),
  ticket: (ticket: Any) => audience.projectDoc(store.doc, ticket).doc,
  present: (ticket: Any) => session.startShow({ showKey: ticket.key, projectOp: audience.projectOp, snapshot: () => ({ doc: audience.projectDoc(store.doc, ticket).doc }) }),
  nav: (p: Any) => session.show?.nav(p),
  endShow: () => session.endShow(),
}
const say = (m: Any) => process.send!(m)
process.on('message', async ({ id, fn, args }: { id: number; fn: string; args: Any[] }) => {
  try {
    const out = fn === 'open' ? args[0] && open(args[0]) : await calls[fn](...args)
    say({ id, out: out === undefined ? null : JSON.parse(JSON.stringify(out)) })
  } catch (e) { say({ id, err: String((e as Error)?.stack ?? e) }) }
})
// the rig is gone, whatever ended it
process.on('disconnect', () => process.exit())
say({ ready: true })
