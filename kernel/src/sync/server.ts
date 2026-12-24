// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Which sync server a document uses, and moving it to another one.
//
// THE ADDRESS LIVES IN ONE PLACE: `doc.collab.room`, which has always been
// `<server>/d/<room id>`. There is no second field, no list of known servers
// and no address in localStorage. A page opened from disk shares its storage with
// every other local file, so an address remembered there could be planted by
// any of them; an address comes from the document or from a person's keyboard.
//
// NO SERVER is the same string with nothing in front: `/d/<room id>`. The
// document has its keys and its room id from birth, so a copy sent out before
// anyone chose a server still meets the others once they all enter the same
// address. Such a block is minted `on: false` (online.ts mintCollab), which is
// what keeps a shell older than this file from dialling: it reads `on`.
//
// Pure, with no imports: bento/dash has its own transport and uses this too.

const WS = /^wss?:\/\/[^/?#]+/i

/** The server a room address names (`wss://host[:port]`), or '' for none. */
export const serverOf = (room: unknown): string => (typeof room === 'string' ? WS.exec(room)?.[0] ?? '' : '')

/** The same room on another server; '' takes the server away. */
export function withServer(room: string, server: string): string {
  const at = room.lastIndexOf('/d/')
  return `${server}${at >= 0 ? room.slice(at) : `/d/${room.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? ''}`}`
}

/** An IPv4 address in dotted form, as the URL parser prints every IPv4 host. A
 *  NAME that only starts like one (127.0.0.1.example.com) is not one. */
function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  const n = m ? m.slice(1).map(Number) : null
  return n && n.every((x) => x < 256) ? n : null
}

const hostOf = (server: string): string => {
  try { return new URL(server).hostname.toLowerCase() } catch { return '' }
}

/** Does this server address mean "the computer it is opened on"? */
export function isThisComputer(server: string): boolean {
  const h = hostOf(server)
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || ipv4(h)?.[0] === 127
}

/** This computer, or an address that only exists inside a local network: the
 *  private ranges, `.local`, a one-word computer name (no public site has one),
 *  and 100.64.0.0/10, which VPNs such as Tailscale give out. */
export function isPrivateServer(server: string): boolean {
  if (isThisComputer(server)) return true
  const h = hostOf(server)
  if (h.endsWith('.local') || /^[a-z0-9_-]+$/.test(h)) return true
  if (/^\[f(?:[cd]|e[89ab])[0-9a-f]{0,2}:/.test(h)) return true // fc00::/7, fe80::/10
  const ip = ipv4(h)
  return !!ip && (ip[0] === 10 || (ip[0] === 172 && ip[1] >= 16 && ip[1] < 32) || (ip[0] === 100 && ip[1] >= 64 && ip[1] < 128) ||
    (ip[0] === 192 && ip[1] === 168) || (ip[0] === 169 && ip[1] === 254))
}

export type ServerInput =
  /** `upgraded`: a bare public name, which got the encrypted form */
  | { ok: true; server: string; upgraded?: boolean }
  | { ok: false; why: 'invalid' | 'login' | 'needs-wss' }

/**
 * What a person typed or pasted, as a server address. Takes `host:port`,
 * `ws://`, `wss://`, and the `http(s)://` address of a server's own page; a
 * path is dropped. A half-typed address is refused rather than completed: the
 * URL parser reads `8787` as 0.0.34.83 and `ws:/host` as a host called ws.
 * Unencrypted `ws://` is for this computer and private
 * networks only: the room token is in the address, and past the local network
 * anyone on the way could read it.
 */
export function parseServer(input: string): ServerInput {
  const text = input.trim()
  if (!text || text.length > 300 || /[\s\\<>"]/.test(text)) return { ok: false, why: 'invalid' }
  if (/^[a-z]+:(?!\/\/|\d)/i.test(text)) return { ok: false, why: 'invalid' }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1].toLowerCase()
  if (scheme && !['ws', 'wss', 'http', 'https'].includes(scheme)) return { ok: false, why: 'invalid' }
  const rest = scheme ? text.slice(scheme.length + 3) : text
  if (rest[0] === '/' || /^(?:wss?|https?)(?:[:/]|$)/i.test(rest)) return { ok: false, why: 'invalid' }
  const as = (s: 'ws' | 'wss'): URL | null => { try { return new URL(`${s}://${rest}`) } catch { return null } }
  let u = as(scheme === 'wss' || scheme === 'https' ? 'wss' : 'ws')
  if (!u || !u.hostname || !/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(u.hostname)) return { ok: false, why: 'invalid' }
  const typed = rest.split(/[/?#]/)[0]
  if (u.username || u.password || typed.includes('@')) return { ok: false, why: 'login' }
  if (ipv4(u.hostname) && typed.split(':')[0] !== u.hostname) return { ok: false, why: 'invalid' }
  if (u.protocol === 'ws:' && !isPrivateServer(`ws://${u.host}`)) {
    if (scheme) return { ok: false, why: 'needs-wss' }
    return { ok: true, server: `wss://${as('wss')!.host}`, upgraded: true }
  }
  return { ok: true, server: `${u.protocol}//${u.host}` }
}

/** What moving a document needs from an app's store, session and transport. */
export interface ServerPort {
  docId(): string
  collab(): { room?: string; on?: boolean } | undefined
  /** give a document that has no credentials its own */
  ensure(): Promise<void>
  /** change the collab block outside undo, mark the file unsaved, tell the views */
  change(fn: () => void): void
  disconnect(): void
  /** opt this copy in and connect */
  join(): void
  /** does a sync server answer for this room? Ends, with false, on the signal. */
  probe(room: string, signal: AbortSignal): Promise<boolean>
}

/** How long a server gets to answer. */
export const MOVE_WAIT_MS = 8_000

let attempt: AbortController | null = null

/** Give up the move that is still waiting for its server, if there is one.
 *  Whatever the person does next decides: stop sharing, use no server, reset
 *  access, go offline, close the dialog. */
export function cancelMove(): void {
  const was = attempt
  attempt = null
  was?.abort()
}

/**
 * Point this copy at another server and go live there. The document id, room id
 * and keys stay, so copies meet again on whichever server they share, and what
 * each wrote meanwhile merges.
 *
 * THE NEW SERVER IS ASKED FIRST, over a connection of its own that carries no
 * content. Until it has answered as a sync server the document is untouched: it
 * keeps its address and its live connection, a save writes the old address, and
 * there is nothing to put back. That connection asks for no history, so a room
 * with a lot in it answers as fast as an empty one.
 *
 * The newest call wins: an earlier one still waiting ends as 'cancelled'.
 */
export async function moveServer(p: ServerPort, server: string, waitMs = MOVE_WAIT_MS): Promise<'ok' | 'no-answer' | 'cancelled'> {
  cancelMove()
  const mine = attempt = new AbortController()
  const docId = p.docId()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await p.ensure()
    const room = p.collab()?.room
    if (!room) return 'no-answer'
    const next = withServer(room, server)
    timer = setTimeout(() => mine.abort(), waitMs)
    const answered = !mine.signal.aborted && await p.probe(next, mine.signal)
    const c = p.collab()
    // another document was opened, or its keys were reset: that one is not ours to change
    if (attempt !== mine || p.docId() !== docId || c?.room !== room) return 'cancelled'
    if (!answered) return 'no-answer'
    attempt = null
    p.disconnect()
    p.change(() => { c.room = next; c.on = true })
    p.join()
    return 'ok'
  } finally {
    clearTimeout(timer)
    if (attempt === mine) attempt = null
  }
}

/** Take the server away: this copy keeps its keys and connects to nothing. */
export function dropServer(p: ServerPort): void {
  cancelMove()
  const c = p.collab()
  if (!c?.room) return
  p.disconnect()
  p.change(() => { c.room = withServer(c.room!, ''); c.on = false })
}
