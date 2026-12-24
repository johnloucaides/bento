// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The edit history of a workbook, written small.
//
// The state names every edited cell and every added row by itself, about 50 bytes
// each: 45,000 filled cells are 2.4 MB in the file. But one gesture gives them all one
// stamp, and row numbers follow each other, so it is a few runs. A file whose history
// is large carries it this way. `v` is not the one a dash before this looks for: it
// opens such a file as one without a history, which is what it wrote itself.

import type { Reg, SyncStateJSON } from './crdt.ts'

/** ids that end in a number, as runs: [what comes before it, start, count, start, count …] */
export type Runs = Array<[string, ...number[]]>

/** `id` as a text and the number at its end, or null */
function numbered(id: string): [string, number] | null {
  let i = id.length
  while (i > 0 && id.length - i < 15) { const c = id.charCodeAt(i - 1); if (c < 48 || c > 57) break; i-- }
  while (i < id.length - 1 && id[i] === '0') i++
  return i < id.length ? [id.slice(0, i), Number(id.slice(i))] : null
}

/** Entries by the text before their number, and in the order of that number. */
function grouped<T>(list: Iterable<[string, T]>, rest: (id: string, v: T) => void): Map<string, Array<[number, T]>> {
  const by = new Map<string, Array<[number, T]>>()
  for (const [id, v] of list) {
    const at = numbered(id)
    if (!at) { rest(id, v); continue }
    let g = by.get(at[0])
    if (!g) by.set(at[0], (g = []))
    g.push([at[1], v])
  }
  for (const g of by.values()) g.sort((a, b) => a[0] - b[0])
  return by
}

export function toRuns(ids: Iterable<string>): Runs {
  const entries = function* (): Iterable<[string, true]> { for (const id of ids) yield [id, true] }
  return [...grouped(entries(), () => {})].map(([before, g]) => {
    const out: [string, ...number[]] = [before]
    let next = -1
    for (const [n] of g) {
      if (n === next - 1) continue // twice
      if (n === next) (out[out.length - 1] as number)++
      else out.push(n, 1)
      next = n + 1
    }
    return out
  })
}
/** `runs` without those ids. It costs what the runs and `ids` do, not what the runs
 *  stand for. Their numbers have to be in order. */
export function withoutIds(runs: Runs, ids: Iterable<string>): Runs {
  const off = new Map(toRuns(ids).map(([before, ...ns]) => [before, ns]))
  const out: Runs = []
  for (const run of runs) {
    const cut = off.get(run[0])
    if (!cut) { out.push(run); continue }
    const kept: [string, ...number[]] = [run[0]]
    let c = 0
    for (let i = 1; i < run.length; i += 2) {
      let at = run[i] as number
      const end = at + (run[i + 1] as number)
      while (c < cut.length && cut[c] + cut[c + 1] <= at) c += 2
      for (let k = c; at < end; k += 2) {
        const to = k < cut.length ? Math.min(cut[k], end) : end
        if (to > at) kept.push(at, to - at)
        at = k < cut.length ? Math.max(at, cut[k] + cut[k + 1]) : end
      }
    }
    if (kept.length > 1) out.push(kept)
  }
  return out
}
export const countRuns = (runs: Runs): number => runs.reduce((n, r) => { for (let i = 2; i < r.length; i += 2) n += r[i] as number; return n }, 0)
export function fromRuns(runs: Runs): string[] {
  const out: string[] = []
  for (const [before, ...ns] of runs) for (let i = 0; i < ns.length; i += 2) for (let k = 0; k < ns[i + 1]; k++) out.push(before + (ns[i] + k))
  return out
}

/** [before, start, count, value, start, count, value …]; a value is `width` numbers */
type Packed = Array<[string, ...number[]]>

export interface PackedState {
  v: 'packed'
  /** what is not in runs */
  state: SyncStateJSON
  who: string[]
  /** for each text key on a row: [node before the row's number, key, start, count, lamport, who …] */
  rows: Array<[string, string, ...number[]]>
  /** [node, key before its number, start, count, lamport, who …] */
  keys: Array<[string, string, ...number[]]>
  births: Packed
  tombs: Packed
  /** [node before the row's number, first number, what the keys start with, the rest of each] */
  order: Array<[string, number, string, string]>
  /** the lists in `rnamed`, and [node before the number, start, count, list …] */
  lists: string[][]
  named: Packed
}

const same = (a: number[], b: number[]): boolean => a.every((x, i) => x === b[i])

function pack(list: Array<[number, number[]]>): number[] {
  const out: number[] = []
  let at = -1, next = -1, last: number[] = []
  for (const [n, v] of list) {
    if (n === next && same(v, last)) out[at + 1]++
    else { at = out.length; out.push(n, 1, ...v); last = v }
    next = n + 1
  }
  return out
}

export function packState(j: SyncStateJSON): PackedState {
  const who: string[] = [], whoAt = new Map<string, number>()
  const actor = (a: string): number => { let i = whoAt.get(a); if (i === undefined) { whoAt.set(a, (i = who.length)); who.push(a) } return i }
  const reg = ([l, a]: Reg): number[] => [l, actor(a)]

  const regs: SyncStateJSON['regs'] = {}
  const byKey = new Map<string, Array<[string, Reg]>>()
  const keys: PackedState['keys'] = []
  for (const [node, rs] of Object.entries(j.regs)) {
    if (node[0] === 'r') {
      for (const [k, r] of Object.entries(rs)) { let g = byKey.get(k); if (!g) byKey.set(k, (g = [])); g.push([node, r]) }
      continue
    }
    for (const [before, g] of grouped(Object.entries(rs), (k, r) => { (regs[node] ??= {})[k] = r }))
      keys.push([node, before, ...pack(g.map(([n, r]) => [n, reg(r)]))])
  }
  const rows: PackedState['rows'] = []
  for (const [k, list] of byKey)
    for (const [before, g] of grouped(list, (n, r) => { (regs[n] ??= {})[k] = r })) rows.push([before, k, ...pack(g.map(([n, r]) => [n, reg(r)]))])

  const stamps = (m: Record<string, Reg>): [Packed, Record<string, Reg>] => {
    const rest: Record<string, Reg> = {}
    return [[...grouped(Object.entries(m), (id, r) => { rest[id] = r })].map(([before, g]) => [before, ...pack(g.map(([n, r]) => [n, reg(r)]))]), rest]
  }
  const [births, birthsRest] = stamps(j.births)
  const [tombs, tombsRest] = stamps(j.tombs)

  const lists: string[][] = [], listAt = new Map<string, number>(), rnamed: Record<string, string[]> = {}
  const list = (l: string[]): number => { const t = JSON.stringify(l); let i = listAt.get(t); if (i === undefined) { listAt.set(t, (i = lists.length)); lists.push(l) } return i }
  const named: Packed = [...grouped(Object.entries(j.rnamed), (id, l) => { rnamed[id] = l })].map(([before, g]) => [before, ...pack(g.map(([n, l]) => [n, [list(l)]]))])

  // The keys of rows added together differ in their last few letters.
  const rpos: Record<string, string> = {}, order: PackedState['order'] = []
  const plain = Object.entries(j.rpos).filter(([id, k]) => /^[0-9A-Za-z]+$/.test(k) || ((rpos[id] = k), false))
  for (const [before, g] of grouped(plain, (id, k) => { rpos[id] = k })) {
    for (let i = 0; i < g.length;) {
      const from = i, stem = g[i][1].slice(0, -4), tails: string[] = []
      for (; i < g.length && g[i][0] === g[from][0] + i - from && g[i][1].startsWith(stem); i++) tails.push(g[i][1].slice(stem.length))
      order.push([before, g[from][0], stem, tails.join(' ')])
    }
  }
  return { v: 'packed', state: { ...j, regs, births: birthsRest, tombs: tombsRest, rpos, rnamed }, who, rows, keys, births, tombs, order, lists, named }
}

/** More than this no workbook has; a file that says so is not read. */
const MOST = 20_000_000

/** The state again, or null when it cannot be read. */
export function unpackState(p: PackedState): SyncStateJSON | null {
  try {
    let left = MOST
    const each = (ns: unknown[], width: number, fn: (n: number, v: number[]) => void) => {
      for (let i = 0; i < ns.length; i += 2 + width) {
        const [start, count, ...v] = ns.slice(i, i + 2 + width) as number[]
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || v.length !== width || (left -= count) < 0) throw new Error('not a history')
        for (let k = 0; k < count; k++) fn(start + k, v)
      }
    }
    const safe = (k: string): string => { if (typeof k !== 'string' || k === '__proto__') throw new Error('not a history'); return k }
    const reg = ([l, a]: number[]): Reg => { if (typeof l !== 'number') throw new Error('not a history'); return [l, safe(p.who[a])] }
    const s: SyncStateJSON = { ...p.state, regs: { ...p.state.regs }, births: { ...p.state.births }, tombs: { ...p.state.tombs }, rpos: { ...p.state.rpos }, rnamed: { ...p.state.rnamed } }
    for (const [before, k, ...ns] of p.rows) { safe(k); each(ns, 2, (n, v) => { (s.regs[before + n] ??= {})[k] = reg(v) }) }
    for (const [node, before, ...ns] of p.keys) { const to = (s.regs[safe(node)] ??= {}); each(ns, 2, (n, v) => { to[before + n] = reg(v) }) }
    for (const m of ['births', 'tombs'] as const) for (const [before, ...ns] of p[m]) each(ns, 2, (n, v) => { s[m][before + n] = reg(v) })
    for (const [before, ...ns] of p.named) each(ns, 1, (n, [l]) => { s.rnamed[before + n] = [...p.lists[l]] })
    for (const [before, start, stem, tails] of p.order) tails.split(' ').forEach((x, i) => { s.rpos[before + (start + i)] = stem + x })
    return s
  } catch { return null }
}
