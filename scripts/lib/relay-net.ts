// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Computers and one relay, in this process: a WebSocket that reaches the real relay
// Room (relay-harness.ts), a blob store behind fetch, and a BroadcastChannel that
// joins the windows of one computer and nobody else. For rigs that run real
// sessions against each other. Import before the code under test.

import { mkState, Room, req, lastServer } from './relay-harness.ts'

type R = InstanceType<typeof Room>
export type RelayRoom = { room: R; state: ReturnType<typeof mkState>; queue: Promise<unknown> }
export const net = {
  rooms: new Map<string, RelayRoom>(),
  blobs: new Map<string, Uint8Array>(),
  /** every frame a client sent, as its length and what the relay may read of it */
  sent: [] as Array<{ n: number; stored: boolean; snap: boolean }>,
  /** the computer that whatever is opened next runs on */
  computer: 'one',
  offline: false,
  /** what the relay answers to every picture: a status, or null to store it */
  blobStatus: null as number | null,
  /** a relay with a smaller limit: it refuses longer frames that are to be stored */
  frameMax: Infinity,
  refused: 0,
  sockets: new Set<{ close(): void }>(),
  /** make a room hold this much, by padding its first frame */
  fill(name: string, bytes: number) {
    const { store } = net.rooms.get(name)!.state
    const first = store.get('op:0000000001') as { i: string; d: string }
    store.set('op:0000000001', { ...first, d: first.d + 'x'.repeat(bytes - Number(store.get('bytes'))) })
    store.set('bytes', bytes)
  },
  stored(name: string) { return [...net.rooms.get(name)!.state.store.keys()].filter((k) => k.startsWith('op:')).length },
  bytes(name: string) { return Number(net.rooms.get(name)!.state.store.get('bytes') ?? 0) },
}

let upgrade: Promise<unknown> = Promise.resolve()
class NetSocket extends EventTarget {
  static OPEN = 1
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  private server: ReturnType<typeof lastServer> | null = null
  private r?: RelayRoom
  constructor(url: string) {
    super()
    upgrade = upgrade.then(async () => {
      if (net.offline) return this.end()
      const name = new URL(url).pathname.replace('/d/', '')
      let r = net.rooms.get(name)
      if (!r) { const state = mkState(); net.rooms.set(name, (r = { room: new Room(state as never, {} as never), state, queue: Promise.resolve() })) }
      this.r = r
      const res = await r.room.fetch(req(url.replace(/^ws/, 'http'), { upgrade: 'websocket' }) as never) as unknown as { status: number }
      if (res.status !== 101) return this.end()
      this.server = lastServer()
      net.sockets.add(this)
      this.readyState = 1
      this.onopen?.()
      const deliver = (t: string) => queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data: t }) })
      const early = [...this.server.sent]
      this.server.send = deliver
      early.forEach(deliver)
    }).catch(() => {})
  }
  private end() {
    if (this.readyState === 3) return
    this.readyState = 3
    net.sockets.delete(this)
    setTimeout(() => this.onclose?.(), 0)
  }
  send(t: string) {
    const { r, server } = this
    if (!r || !server) return
    if (t !== 'ping') net.sent.push({ n: t.length, stored: /"p":1/.test(t.slice(0, 60)), snap: /"snap":1/.test(t.slice(0, 60)) })
    if (t.length > 32 * 1024 * 1024) { this.close(); return } // what the platform does
    if (t.length > net.frameMax && /"p":1/.test(t.slice(0, 60))) {
      net.refused++
      r.queue = r.queue.then(() => server.send(JSON.stringify({ ctl: 'refused', code: 'too-large', max: net.frameMax, got: t.length, k: /"k":"([^"]+)"/.exec(t)?.[1] })))
      return
    }
    r.queue = r.queue.then(() => r.room.webSocketMessage(server as never, t)).catch((e) => console.log('relay threw', e))
  }
  close() {
    const { r, server } = this
    if (r && server) r.queue = r.queue.then(() => { server.closed = true; return r.room.webSocketClose(server as never) }).catch(() => {})
    this.end()
  }
}

const channels = new Map<string, Set<NetChannel>>()
class NetChannel {
  onmessage: ((e: { data: unknown }) => void) | null = null
  private group: Set<NetChannel>
  constructor(name: string) {
    const key = `${net.computer} ${name}`
    if (!channels.has(key)) channels.set(key, new Set())
    this.group = channels.get(key)!
    this.group.add(this)
  }
  postMessage(data: unknown) {
    for (const c of this.group) if (c !== this) { const copy = structuredClone(data); queueMicrotask(() => c.onmessage?.({ data: copy })) }
  }
  close() { this.group.delete(this) }
}

const g = globalThis as unknown as Record<string, unknown>
g.WebSocket = NetSocket
g.BroadcastChannel = NetChannel
const onWindow = new Map<string, Set<(e: unknown) => void>>()
g.window = {
  setTimeout, clearTimeout, setInterval, clearInterval,
  addEventListener(t: string, f: (e: unknown) => void) { if (!onWindow.has(t)) onWindow.set(t, new Set()); onWindow.get(t)!.add(f) },
  removeEventListener(t: string, f: (e: unknown) => void) { onWindow.get(t)?.delete(f) },
}
/** Would the browser ask before this window closes? */
export const asksToClose = (): boolean => {
  let asked = false
  for (const f of onWindow.get('beforeunload') ?? []) f({ preventDefault() { asked = true } })
  return asked
}
g.document = { hidden: false, addEventListener() {} }
const kept = new Map<string, string>()
g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }
g.location = { protocol: 'file:', origin: 'null', href: 'file:///rig' }
g.self = { origin: 'null' }
g.fetch = async (input: string | URL, init: { method?: string; body?: Uint8Array } = {}) => {
  const key = new URL(String(input)).pathname
  const answer = (status: number, body?: Uint8Array) => ({ ok: status < 300, status, headers: new Map(), text: async () => '', json: async () => ({}), arrayBuffer: async () => body!.slice().buffer })
  if (init.method === 'PUT') {
    if (net.blobStatus) return answer(net.blobStatus)
    net.blobs.set(key, new Uint8Array(init.body!))
    return answer(200)
  }
  const body = net.blobs.get(key)
  return body ? answer(200, body) : answer(404)
}
