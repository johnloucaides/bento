// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A snapshot in pieces. The relay takes frames of 1.9 MB and keeps one snapshot of
// that size, so a large document's never got through: what a person had changed
// offline reached nobody, and the room was never cleared.
//
// A piece is an ordinary snapshot of SOME nodes, each with all of its records, so
// every version merges it as it merges a whole one, in any order. It is stored like
// an edit (acknowledged, and replayed to whoever joins). Two rules keep a piece from
// ever taking anything away:
//   - a record travels only with the value it dates (a register without its value
//     reads as a delete);
//   - no piece claims to cover other people's edits (`vv` is empty). Only the marker
//     that clears the relay's log does, once every piece is stored.

import { utf8 } from './size.ts'
import { DOC_NODE, elKey, keySlide, type DocShape, type Op, type Reg, type SyncDoc, type SyncStateJSON, type TxtState } from './crdt.ts'

export interface Piece { doc: SyncDoc; state: SyncStateJSON }

const after = (x: Reg, y: Reg | undefined): boolean => !y || x[0] > y[0] || (x[0] === y[0] && x[1] > y[1])

/** What a room holds, worked out from the frames it replays: record stamps, never
 *  values. */
export class RoomView {
  private recs = new Map<string, Reg>()
  /** per text: how many tokens of each op ('l.actor'), and '-id' for a removed one */
  private toks = new Map<string, Map<string, number>>()

  /** edits that came as edits, or waiting for another one */
  private edits = new Set<string>()
  has(o: Op): boolean { return this.edits.has(`${o.a}:${o.s}`) }

  private saw(key: string, r: Reg) { if (after(r, this.recs.get(key))) this.recs.set(key, r) }
  private text(id: string, sd: Reg): Map<string, number> {
    if (after(sd, this.recs.get(`x ${id}`))) { this.recs.set(`x ${id}`, sd); this.toks.set(id, new Map()) }
    return this.toks.get(id)!
  }
  /** a token's op, and its place in it */
  private static at(id: string): [string, number] {
    const dot = id.lastIndexOf('.')
    return [id.slice(0, dot), +id.slice(dot + 1) + 1]
  }

  ops(S: DocShape, ops: Op[]) {
    for (const op of ops) {
      this.edits.add(`${op.a}:${op.s}`)
      const r: Reg = [op.l, op.a]
      if (op.op === 'set') this.saw(`r ${op.el ?? op.sl ?? DOC_NODE} ${op.k}`, r)
      else if (op.op === 'ord') this.saw(`p ${op.id}`, r)
      else if (op.op === 'del') for (const id of [op.id, ...(op.cas ?? [])]) this.saw(`t ${id}`, r)
      else if (op.op === 'ins') {
        const kids = op.kind === 'slide' && S.children ? (op.node as unknown as Record<string, Array<{ id: string }>>)[S.children] ?? [] : []
        for (const id of [op.id, ...kids.map((e) => elKey(op.id, e.id))]) { this.saw(`b ${id}`, r); this.saw(`p ${id}`, r) }
      } else if (op.op === 'txt') {
        const t = this.text(op.el, op.sd)
        for (const id of op.del ?? []) t.set(`-${id}`, 1)
        for (const g of op.ins ?? []) t.set(`${op.l}.${op.a}`, g.toks.length)
      }
    }
  }

  state(j: SyncStateJSON) {
    for (const o of Array.isArray(j.wait) ? j.wait : []) this.edits.add(`${o?.a}:${o?.s}`)
    for (const [k, r] of Object.entries(j.regs ?? {})) this.saw(`r ${k}`, r)
    for (const [k, r] of Object.entries(j.births ?? {})) this.saw(`b ${k}`, r)
    for (const [k, r] of Object.entries(j.tombs ?? {})) this.saw(`t ${k}`, r)
    for (const [k, e] of Object.entries(j.pos ?? {})) this.saw(`p ${k}`, e.r)
    for (const [k, st] of Object.entries(j.txt ?? {})) {
      const t = this.text(k, st.sd)
      for (const x of st.toks) {
        if (x.d) t.set(`-${x.id}`, 1)
        const [k, n] = RoomView.at(x.id)
        if (n > (t.get(k) ?? 0)) t.set(k, n)
      }
    }
  }

  lacks(key: string, r: Reg): boolean { return after(r, this.recs.get(key)) }
  lacksText(id: string, st: TxtState): boolean {
    const sd = this.recs.get(`x ${id}`)
    if (sd && after(sd, st.sd)) return false // a newer text there wins
    const t = sd && !after(st.sd, sd) ? this.toks.get(id)! : new Map<string, number>()
    // the tokens a text starts from follow from the text itself
    return st.toks.some((x) => {
      if (x.d) return !t.has(`-${x.id}`)
      if (x.id.startsWith('s')) return false
      const [k, n] = RoomView.at(x.id)
      return n > (t.get(k) ?? 0)
    })
  }
}

type Bag = Record<string, unknown>
interface Node { regs: Array<[string, Reg]>; news: boolean; last: number }

/**
 * `doc` and `state` (a snapshot pair) as pieces of about `max` bytes of JSON.
 * With `room`, only the nodes that have something the room lacks; without, every
 * node that was ever edited. Nodes nobody edited are in everyone's file.
 *
 * `reseed`: texts too long for one piece. The op `SyncEngine.reseed` makes for each
 * has to arrive first. `left`: nodes that fit no frame, and so are in no piece.
 */
export function splitSnapshot(
  S: DocShape, doc: SyncDoc, state: SyncStateJSON, room: RoomView | null, max: number, hard: number,
): { pieces: Piece[]; reseed: string[]; left: string[] } {
  const nodes = new Map<string, Node>()
  const at = (id: string): Node => { let n = nodes.get(id); if (!n) nodes.set(id, (n = { regs: [], news: false, last: 0 })); return n }
  const see = (id: string, key: string, r: Reg) => { const n = at(id); n.news ||= r[0] > 0 && (!room || room.lacks(key, r)); n.last = Math.max(n.last, r[0]) }
  const docRegs: Array<[string, Reg]> = []
  for (const [rk, r] of Object.entries(state.regs)) {
    const id = rk.slice(0, rk.indexOf(' '))
    if (id === DOC_NODE) { if (!room || room.lacks(`r ${rk}`, r)) docRegs.push([rk, r]); continue }
    at(id).regs.push([rk, r])
    see(id, `r ${rk}`, r)
  }
  for (const [id, r] of Object.entries(state.births)) see(id, `b ${id}`, r)
  for (const [id, r] of Object.entries(state.tombs)) see(id, `t ${id}`, r)
  for (const [id, e] of Object.entries(state.pos)) see(id, `p ${id}`, e.r)
  for (const [id, st] of Object.entries(state.txt ?? {})) {
    const n = at(id)
    n.news ||= !room || room.lacksText(id, st)
    for (const x of st.toks) n.last = Math.max(n.last, parseInt(x.id) || 0)
  }

  const parents = new Map((doc as unknown as Record<string, Array<Bag & { id: string }>>)[S.parents].map((p) => [p.id, p]))
  const kids = new Map<string, Bag>()
  if (S.children) for (const [pid, p] of parents) for (const e of p[S.children] as Array<Bag & { id: string }>) kids.set(elKey(pid, e.id), e)

  const pieces: Piece[] = [], reseed: string[] = [], left: string[] = []
  let cur: Piece | null = null, size = 0
  const cost = (v: unknown): number => (v === undefined ? 0 : utf8(JSON.stringify(v)) + 60)
  const open = (need: number): Piece => {
    if (cur && size + need <= max) { size += need; return cur }
    size = need
    cur = { doc: { docId: doc.docId, [S.parents]: [] } as unknown as SyncDoc, state: { v: state.v, lamport: state.lamport, vv: {}, regs: {}, pos: {}, births: {}, tombs: {}, txt: {}, stash: {}, limbo: {} } }
    pieces.push(cur)
    return cur
  }
  /** the parent in this piece: its own fields, and those children put there */
  const held = (p: Piece | null, pid: string): Bag | undefined =>
    p ? (p.doc as unknown as Record<string, Bag[]>)[S.parents].find((x) => x.id === pid) : undefined
  const shell = (p: Piece, pid: string): Bag => {
    const was = held(p, pid)
    if (was) return was
    const mk = { ...parents.get(pid)!, ...(S.children ? { [S.children]: [] } : {}) }
    ;(p.doc as unknown as Record<string, Bag[]>)[S.parents].push(mk)
    return mk
  }
  const shells = new Map<string, number>()
  /** what the parent's own fields add to the piece this goes into */
  const shellCost = (pid: string, need: number): number => {
    let c = shells.get(pid)
    if (c === undefined) shells.set(pid, (c = cost({ ...parents.get(pid)!, ...(S.children ? { [S.children]: [] } : {}) })))
    return cur && size + need <= max && held(cur, pid) ? 0 : c
  }

  const bag = doc as unknown as Bag
  for (const [rk, r] of docRegs) {
    const k = rk.slice(DOC_NODE.length + 1), dot = k.indexOf('.')
    const map = dot > 0 && S.maps.has(k.slice(0, dot)) ? k.slice(0, dot) : null
    const v = map ? (bag[map] as Bag | undefined)?.[k.slice(dot + 1)] : bag[k]
    const need = cost(v)
    if (need > hard) { left.push(rk); continue }
    const p = open(need), to = p.doc as unknown as Bag
    p.state.regs[rk] = r
    if (v === undefined) continue
    if (map) (to[map] ??= {} as Bag, to[map] as Bag)[k.slice(dot + 1)] = v
    else to[k] = v
  }

  // the latest changes first: a long history takes minutes to send
  for (const [id, n] of [...nodes].filter(([, x]) => x.news).sort(([, a], [, b]) => b.last - a.last)) {
    const el = kids.get(id)
    const parent = parents.get(el ? keySlide(id) : id)
    const own = el ?? (parent && S.children ? { ...parent, [S.children]: 0 } : parent)
    const txt = state.txt?.[id]
    const rest = cost(own) + cost(n.regs) + cost(state.stash[id]) + cost(state.limbo[id]) + 200
    const long = txt && rest + cost(txt) > Math.max(max, 2 * rest)
    let base = 0
    if (long) for (const t of txt.toks) if (t.id.startsWith('s')) base += t.t.length * 3
    if (rest > hard || base > hard) { left.push(id); continue }
    const need = rest + (txt && !long ? cost(txt) : 0), more = parent ? shellCost(parent.id, need) : 0
    // One that does not fit beside its parent's own fields goes without them, as a
    // child that waits for its parent does (`limbo`): it finds it by its place.
    const alone = !!el && need + more > hard
    const p = open(need + (alone || !el ? 0 : more))
    if (alone) (p.state.limbo as unknown as Bag)[id] = el
    else if (parent) {
      const sh = shell(p, parent.id)
      if (el) (sh[S.children!] as Bag[]).push(el)
    }
    for (const [rk, r] of n.regs) p.state.regs[rk] = r
    if (state.pos[id]) p.state.pos[id] = state.pos[id]
    if (state.births[id]) p.state.births[id] = state.births[id]
    if (state.tombs[id]) p.state.tombs[id] = state.tombs[id]
    if (state.stash[id]) p.state.stash[id] = state.stash[id]
    if (state.limbo[id]) p.state.limbo[id] = state.limbo[id]
    if (!txt) continue
    if (!long) { p.state.txt![id] = txt; continue }
    // The history of one long text, in runs. Each starts with the last token of the
    // one before it, which tells the others where it goes on.
    reseed.push(id)
    for (let i = 0; i < txt.toks.length;) {
      const from = Math.max(0, i - 1)
      let bytes = 0
      while (i < txt.toks.length && bytes < max * 0.9) { const t = txt.toks[i++]; bytes += 20 + t.id.length + t.t.length * 3 + (t.d ? 6 : 0) }
      const last = i >= txt.toks.length
      if (from) cur = null // one run of a text in each piece
      open(bytes).state.txt![id] = { sd: txt.sd, toks: txt.toks.slice(from, i), ...(last && txt.pd ? { pd: txt.pd } : {}) }
    }
  }
  return { pieces, reseed, left }
}
