// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A workbook's snapshot in pieces, for one that does not fit a frame of the relay:
// the same idea, and the same two rules, as kernel/src/sync/parts.ts. A piece is an
// ordinary snapshot of SOME of the workbook, so every version merges it.
//
// What a piece holds is chosen when they are planned, and read when it is sent. Edits
// go ahead of the waiting pieces, and an edit to a row nobody has yet must be in the
// piece that brings the row.

import { readCell } from '../store.ts'
import type { CanvasSheet, ColumnData, DashDoc, Sheet, TableSheet } from '../model.ts'
import { OP_BYTES, utf8 } from '../../../kernel/src/sync/size.ts'
import { fromRuns, toRuns, type Runs } from './packed.ts'
import {
  DOC_NODE, NS, SYNC_V, colNode, cvKey, cvPKey, isLocalOnlyDocKey, isPartKey, listParts, nodeSheet, nodeTail, partKey,
  readDocKey, rleCompress, rleExpand, rowNode, shNode, viewNode, writeDocKey, type DashSync, type Op, type Reg, type SyncStateJSON,
} from './crdt.ts'

/** JSON bytes of one piece: what gets through a slow connection between two keepalives. */
const PIECE_BYTES = 350_000

/** and the most it may have: a row can be larger than that by itself */
const MOST_BYTES = OP_BYTES + 60_000

const after = (x: Reg, y: Reg | undefined): boolean => !y || x[0] > y[0] || (x[0] === y[0] && x[1] > y[1])
const isCell = (k: string): boolean => k[1] === NS && (k[0] === 'g' || k[0] === 'p')
const size = (v: unknown): number => (v === undefined ? 0 : utf8(JSON.stringify(v)))

/** What a room holds, worked out from the frames it replays: record stamps, never
 *  values. */
export class RoomView {
  private recs = new Map<string, Reg>()
  /** by the stamp of a sheet's insert: the rows that came with it, or all */
  private rows = new Map<string, Set<number> | 'all'>()

  /** edits that came as edits, or waiting for another one */
  private edits = new Set<string>()
  hasEdit(o: Op): boolean { return this.edits.has(`${o.a}:${o.s}`) }

  private saw(key: string, r: Reg) { if (after(r, this.recs.get(key))) this.recs.set(key, r) }
  private reg(node: string, k: string, r: Reg) { this.saw(`r ${node} ${k}`, r) }

  ops(ops: Op[]) {
    for (const o of ops) {
      this.edits.add(`${o.a}:${o.s}`)
      const r: Reg = [o.l, o.a]
      switch (o.op) {
        case 'set':
          this.reg(o.n ?? DOC_NODE, o.k, r)
          for (const id of o.ids ?? []) this.reg(o.n ?? DOC_NODE, partKey(id), r)
          break
        case 'cell': for (const rid of o.rids) this.reg(rowNode(o.sh, rid), `v${NS}${o.col}`, r); break
        case 'ovr':
          o.keys.forEach((k, i) => {
            const at = k.indexOf(':'), node = rowNode(o.sh, Number(k.slice(at + 1)))
            if (o.m[i] & 1) this.reg(node, `o${NS}${k.slice(0, at)}`, r)
            if (o.m[i] & 2) this.reg(node, `q${NS}${k.slice(0, at)}`, r)
          })
          break
        case 'cvc':
          o.keys.forEach((k, i) => {
            if (o.m[i] & 1) this.reg(shNode(o.sh), cvKey(k), r)
            if (o.m[i] & 2) this.reg(shNode(o.sh), cvPKey(k), r)
          })
          break
        case 'cvz': for (const k of o.keys) this.reg(shNode(o.sh), `${k[0]}${NS}${k.slice(1)}`, r); break
        case 'rins': for (const rid of o.rids) this.saw(`b ${rowNode(o.sh, rid)}`, r); break
        case 'rdel': for (const rid of o.rids) this.saw(`t ${rowNode(o.sh, rid)}`, r); break
        case 'ins':
          this.saw(`b ${o.n}`, r)
          this.saw(`p ${o.n}`, r)
          if (o.n[0] === 's') this.rows.set(`${o.n} ${r}`, 'all')
          break
        case 'del': this.saw(`t ${o.n}`, r); break
        case 'ord': this.saw(`p ${o.n}`, r); break
      }
    }
  }

  /** A snapshot, or a piece of one. Even a whole one holds only the rows in its
   *  document: it can come from a copy that has a part of a sheet. */
  state(j: SyncStateJSON, doc: DashDoc, whole = false) {
    for (const o of Array.isArray(j.wait) ? j.wait : []) this.edits.add(`${o?.a}:${o?.s}`)
    for (const [n, keys] of Object.entries(j.regs ?? {})) for (const [k, r] of Object.entries(keys)) this.reg(n, k, r)
    for (const [n, r] of Object.entries(j.births ?? {})) this.saw(`b ${n}`, r)
    for (const [n, r] of Object.entries(j.tombs ?? {})) this.saw(`t ${n}`, r)
    for (const [n, e] of Object.entries(j.pos ?? {})) this.saw(`p ${n}`, e.r)
    for (const s of doc.sheets ?? []) {
      const birth = j.births?.[shNode(s.id)]
      // the cells it was made with have no record of their own (see `stamp`)
      if (birth && whole && s.kind === 'canvas') for (const a of Object.keys(s.cells ?? {})) for (const k of [cvKey(a), cvPKey(a)]) this.reg(shNode(s.id), k, stamp(undefined, birth)!)
      if (!birth || s.kind !== 'table') continue
      const key = `${shNode(s.id)} ${birth}`, had = this.rows.get(key) ?? new Set<number>()
      this.rows.set(key, had)
      if (had !== 'all') for (const rid of rleExpand(s.rids)) had.add(rid)
    }
  }

  lacks(key: string, r: Reg): boolean { return after(r, this.recs.get(key)) }
  /** the content that came with a sheet's insert and has no record of its own */
  has(node: string, birth: Reg, rid?: number): boolean {
    const got = this.rows.get(`${node} ${birth}`)
    return got === 'all' || (rid !== undefined && !!got?.has(rid))
  }
}

/** What one piece holds, by name. */
interface Plan {
  keys?: string[]
  sheet?: string
  rows?: number[]
  cells?: string[]
  nodes: string[]
  /** the first of a sheet that comes in several: all that is to come, and what is too
   *  large to (DashSync.want) */
  want?: { runs: Runs; big?: Runs }
  /** the insert of the sheet it was planned for */
  born?: string
}

/**
 * The workbook in pieces: what `room` lacks, or with null everything that was ever
 * edited or added. What nobody edited is in everyone's file. `left`: the nodes that
 * fit no frame, and are in no piece.
 */
export function planPieces(S: DashSync, doc: DashDoc, room: RoomView | null, max = PIECE_BYTES): { plans: Plan[]; left: Set<string>; more: boolean } {
  const plans: Plan[] = []
  const left = new Set<string>()
  const lacks = (key: string, r: Reg): boolean => r[0] > 0 && (!room || room.lacks(key, r))

  // --- the nodes with a record the room lacks, by where they belong
  const docKeys: string[] = []
  const news = new Map<string, Set<string>>() // sheet → nodes
  const cells = new Map<string, Set<string>>() // spreadsheet → addresses
  const cols = new Map<string, Set<string>>() // sheet → every column node with a record
  let views = false
  const of = <T>(m: Map<string, Set<T>>, k: string): Set<T> => { let v = m.get(k); if (!v) m.set(k, (v = new Set())); return v }
  const see = (n: string, key: string, r: Reg) => {
    if (n[0] === 'c') of(cols, nodeSheet(n)).add(n)
    if (!lacks(key, r)) return
    if (n[0] === 'v') views = true
    else of(news, nodeSheet(n)).add(n)
  }
  for (const [n, keys] of Object.entries(S.regs)) {
    for (const [k, r] of Object.entries(keys)) {
      if (n === DOC_NODE) {
        if (isLocalOnlyDocKey(k) || !lacks(`r ${n} ${k}`, r)) continue
        if (k === 'views' || isPartKey(k)) views = true
        else docKeys.push(k)
      } else if (n[0] === 's' && isCell(k)) {
        if (lacks(`r ${n} ${k}`, r)) of(cells, nodeSheet(n)).add(k.slice(2))
      } else see(n, `r ${n} ${k}`, r)
    }
  }
  for (const [n, r] of Object.entries(S.births)) see(n, `b ${n}`, r)
  let more = false
  for (const [n, r] of Object.entries(S.tombs)) {
    // the others keep the sheet until they have one that takes its place
    const next = S.after[n]
    if (next && !next.some((id) => { const b = S.births[shNode(id)]; return !b || b[0] <= 0 || (room && !room.lacks(`b ${shNode(id)}`, b)) })) { more = true; continue }
    delete S.after[n]
    see(n, `t ${n}`, r)
  }
  for (const [n, e] of Object.entries(S.pos)) see(n, `p ${n}`, e.r)

  // --- the workbook's own fields
  const chunk = <T>(list: T[], cost: (x: T) => number, room: number, node: (x: T) => string, add: (part: T[]) => void, big?: T[]) => {
    let part: T[] = [], n = 0
    for (const x of list) {
      const c = cost(x)
      if (c > OP_BYTES) { left.add(node(x)); big?.push(x); continue }
      if (part.length && n + c > room) { add(part); part = []; n = 0 }
      part.push(x)
      n += c
    }
    if (part.length) add(part)
  }
  const own = views ? [...docKeys, 'views'] : docKeys
  chunk(own, (k) => size(readDocKey(doc, k)) + 80, max, () => DOC_NODE, (keys) => plans.push({ keys, nodes: [] }))

  // --- the sheets
  /** Said in the first piece of a sheet, or, when it is long, in one before it: the
   *  others can then tell a part from the whole. What this copy waits for itself
   *  goes along. */
  const wanted = (at: number, id: string, inSheet: string[], ids: string[], large: string[]) => {
    const own = S.want[id]
    const runs = toRuns(own ? [...ids, ...fromRuns(own.runs)] : ids), big = toRuns(own?.big ? [...large, ...fromRuns(own.big)] : large)
    const n = size(runs) + size(big)
    if (!(runs.length || big.length) || n > OP_BYTES / 2) return
    const want = { runs, ...(big.length ? { big } : {}) }
    if (plans[at] && n <= max / 7) plans[at].want = want
    else plans.splice(at, 0, { sheet: id, rows: [], cells: [], nodes: inSheet, want })
  }
  const record = (n: string): number =>
    size([S.regs[n], S.births[n], S.tombs[n], S.pos[n], S.rpos[n], S.rnamed[n], S.stash[n]]) + 2 * n.length + 60
  const byId = new Map(doc.sheets.map((s) => [s.id, s]))
  for (const id of new Set([...byId.keys(), ...news.keys(), ...cells.keys()])) {
    const n = shNode(id), sheet = byId.get(id), birth = S.births[n]
    const mine = news.get(id) ?? new Set<string>()
    // what came with the sheet has records only where somebody edited it since
    const bare = sheet && birth?.[0] > 0 && !room?.has(n, birth) ? birth : undefined
    if (!sheet) { // gone, or not here yet: only the records
      chunk([...mine, ...(cells.has(id) && !mine.has(n) ? [n] : [])], record, max, (x) => x, (nodes) => plans.push({ nodes }))
      continue
    }
    const inSheet = [...(cols.get(id) ?? [])]
    const shell = size(frame(sheet)) + size(shellRegs(S, n)) + inSheet.reduce((sum, c) => sum + record(c), 0)
      + size(S.stash[n]) + (sheet.kind === 'table' ? (birth?.[0] > 0 ? size(S.base[id]) : 0) + Object.values(sheet.data).reduce((sum, d) => sum + (d.enc === 'pack' ? size(d) : 0), 0) : 0) + 300
    if (shell > OP_BYTES / 2) { left.add(n); continue }
    const free = Math.max(max - shell, shell, max / 7)
    const before = plans.length
    if (sheet.kind === 'table') {
      const rids = rleExpand(sheet.rids)
      const here = new Set(rids)
      const over = new Map<number, number>()
      for (const [k, v] of Object.entries(sheet.cells ?? {})) {
        const rid = Number(k.slice(k.indexOf(':') + 1))
        over.set(rid, (over.get(rid) ?? 0) + size(v) + k.length + 4)
      }
      const data = Object.entries(sheet.data)
      const costs = new Map<number, number>()
      const cost = (i: number): number => {
        let c = costs.get(i)
        if (c !== undefined) return c
        c = record(rowNode(id, rids[i])) + (over.get(rids[i]) ?? 0)
        for (const [, d] of data) { const v = readCell(d, i); c += typeof v !== 'string' ? 12 : v.length > 1000 ? size(v) + 8 : utf8(v) + 8 }
        costs.set(i, c)
        return c
      }
      /** the next row on that side small enough to come along */
      const near = (i: number, step: number): number | undefined => {
        for (let j = i + step, n = 0; j >= 0 && j < rids.length && n < 50; j += step, n++) if (cost(j) <= free / 4) return j
        return undefined
      }
      let rows = new Set<number>(), full = 0
      const go: number[] = [], big: string[] = []
      const flush = () => { if (rows.size) plans.push({ sheet: id, rows: [...rows], nodes: inSheet }); rows = new Set(); full = 0 }
      rids.forEach((rid, i) => {
        if (!mine.has(rowNode(id, rid)) && !(bare && !room?.has(n, bare, rid))) return
        const c = cost(i)
        if (shell + c > MOST_BYTES) { left.add(rowNode(id, rid)); big.push(String(rid)); return }
        go.push(rid)
        // each run of rows with the ones around it: they say where it goes
        const around = [near(i, -1), near(i, 1)].filter((j) => j !== undefined)
        const more = (js: number[]): number => js.reduce((sum, j) => sum + (rows.has(rids[j]) ? 0 : cost(j)), 0)
        if (rows.size && full + more([i, ...around]) > free) flush()
        for (const j of [i, ...around]) {
          const x = more([j])
          if (j !== i && shell + full + x > MOST_BYTES) continue
          rows.add(rids[j])
          full += x
        }
      })
      flush()
      const part = plans.length > before + 1
      if (part || big.length || (S.want[id] && plans.length > before)) wanted(before, id, inSheet, part ? go.map(String) : [], big)
      const gone = [...mine].filter((x) => x[0] === 'r' && !here.has(Number(nodeTail(x))))
      chunk(gone, record, max, (x) => x, (nodes) => plans.push({ nodes }))
    } else if (sheet.kind === 'canvas') {
      const go = of(cells, id)
      if (bare) for (const a of Object.keys(sheet.cells ?? {})) for (const k of [cvKey(a), cvPKey(a)]) if (lacks(`r ${n} ${k}`, stamp(S.regs[n]?.[k], bare)!)) go.add(a)
      const big: string[] = []
      chunk([...go], (a) => size(sheet.cells?.[a]) + 120, Math.min(free, MOST_BYTES - shell), () => n, (part) => plans.push({ sheet: id, cells: part, nodes: inSheet }), big)
      const part = plans.length > before + 1, no = new Set(big)
      if (part || big.length || (S.want[id] && plans.length > before)) wanted(before, id, inSheet, part ? [...go].filter((a) => !no.has(a)) : [], big)
    }
    if (plans.length === before && [...mine].some((x) => x[0] !== 'r')) plans.push({ sheet: id, rows: [], cells: [], nodes: inSheet })
  }
  for (const p of plans) if (p.sheet !== undefined) p.born = String(S.births[shNode(p.sheet)])
  return { plans, left, more }
}

/** The sheet was taken out since, or put in again. Whoever has only the pieces of the
 *  first one could not tell that these are a part of the second. */
export const outdated = (S: DashSync, doc: DashDoc, plan: Plan): boolean =>
  plan.sheet !== undefined && (plan.born !== String(S.births[shNode(plan.sheet)]) || !doc.sheets.some((s) => s.id === plan.sheet))

/** The record of a spreadsheet cell. One that came with its sheet's insert, or was
 *  written before it, gets a stamp just after the insert and before everything later:
 *  without one no copy that has the sheet would take it. */
const stamp = (own: Reg | undefined, birth: Reg | undefined): Reg | undefined =>
  (!birth || birth[0] <= 0 || (own && after(own, birth)) ? own : [birth[0], `${birth[1]}~`])

/** a sheet without its cells */
function frame(s: Sheet): Record<string, unknown> {
  const out = { ...s } as unknown as Record<string, unknown>
  if (s.kind === 'table') { delete out.data; delete out.rids; delete out.cells }
  if (s.kind === 'canvas') out.cells = {}
  return out
}
const shellRegs = (S: DashSync, n: string): Record<string, Reg> =>
  Object.fromEntries(Object.entries(S.regs[n] ?? {}).filter(([k]) => !isCell(k)))

/** The piece as the workbook is now. */
export function buildPiece(S: DashSync, doc: DashDoc, plan: Plan): { doc: DashDoc; state: SyncStateJSON } {
  const out = { docId: doc.docId, sheets: [] as Sheet[] } as unknown as DashDoc
  const st = emptyState(S, {})
  const add = (n: string) => {
    if (n[0] === 's' && !st.regs[n]) { const r = shellRegs(S, n); if (Object.keys(r).length) st.regs[n] = r }
    else if (S.regs[n]) st.regs[n] = S.regs[n]
    for (const m of ['births', 'tombs', 'pos', 'rpos', 'rnamed', 'stash'] as const) {
      if (S[m][n] !== undefined) (st[m] as Record<string, unknown>)[n] = S[m][n]
    }
  }
  for (const k of plan.keys ?? []) {
    const regs = (st.regs[DOC_NODE] ??= {})
    const v = readDocKey(doc, k)
    if (v !== undefined) writeDocKey(out, k, v)
    if (S.regs[DOC_NODE]?.[k]) regs[k] = S.regs[DOC_NODE][k]
    if (k !== 'views') continue
    for (const [x, r] of Object.entries(S.regs[DOC_NODE] ?? {})) if (isPartKey(x)) regs[x] = r
    for (const m of ['births', 'tombs', 'pos'] as const) {
      for (const n of Object.keys(S[m])) if (n[0] === 'v') add(n)
    }
    for (const id of listParts(doc.views).keys()) add(viewNode(id))
  }
  plan.nodes.forEach(add)
  const sheet = plan.sheet === undefined ? undefined : doc.sheets.find((s) => s.id === plan.sheet)
  if (plan.sheet !== undefined) add(shNode(plan.sheet))
  if (!sheet) { for (const rid of plan.rows ?? []) add(rowNode(plan.sheet!, rid)); return { doc: out, state: st } }
  const n = shNode(sheet.id)
  if (plan.want) st.want = { [sheet.id]: { r: S.births[n] ?? [0, ''], ...plan.want } }
  if (sheet.kind === 'table') {
    for (const c of sheet.columns) add(colNode(sheet.id, c.id))
    if (S.base[sheet.id] && S.births[n]?.[0] > 0) st.base[sheet.id] = S.base[sheet.id]
    const at = new Map(rleExpand(sheet.rids).map((rid, i) => [rid, i]))
    const rows = (plan.rows ?? []).filter((rid) => at.has(rid)).sort((a, b) => at.get(a)! - at.get(b)!)
    for (const rid of plan.rows ?? []) add(rowNode(sheet.id, rid))
    const idx = rows.map((rid) => at.get(rid)!)
    const t: TableSheet = {
      ...(frame(sheet) as unknown as TableSheet), rids: rleCompress(rows),
      data: Object.fromEntries(Object.entries(sheet.data).map(([c, d]) => [c, pick(d, idx)])),
    }
    const has = new Set(rows)
    const over = Object.entries(sheet.cells ?? {}).filter(([k]) => has.has(Number(k.slice(k.indexOf(':') + 1))))
    if (over.length) t.cells = Object.fromEntries(over)
    out.sheets.push(t)
  } else if (sheet.kind === 'canvas') {
    const c = frame(sheet) as unknown as CanvasSheet
    const birth = S.births[n]
    for (const a of plan.cells ?? []) {
      const cell = sheet.cells?.[a]
      if (cell) c.cells[a] = cell
      for (const k of [cvKey(a), cvPKey(a)]) {
        const own = S.regs[n]?.[k], r = cell ? stamp(own, birth) : own
        if (r) (st.regs[n] ??= {})[k] = r
      }
    }
    out.sheets.push(c)
  } else out.sheets.push(sheet)
  return { doc: out, state: st }
}

/** Some rows of a column, in the encoding it has: that decides what a number typed
 *  into it later becomes. */
function pick(d: ColumnData, idx: number[]): ColumnData {
  if (d.enc === 'raw') return { enc: 'raw', v: idx.map((i) => d.v[i] ?? null) }
  if (d.enc !== 'dict') return d
  const dict: string[] = [], at = new Map<number, number>()
  const out = idx.map((i) => {
    const k = d.idx[i]
    if (k === null || k === undefined) return null
    let to = at.get(k)
    if (to === undefined) { at.set(k, (to = dict.length)); dict.push(d.dict[k]) }
    return to
  })
  return { enc: 'dict', dict, idx: out }
}

/** A state that says nothing but which edits it covers. */
export const emptyState = (S: DashSync, vv: Record<string, number>): SyncStateJSON =>
  ({ v: SYNC_V, lamport: S.lamport, vv: { ...vv }, regs: {}, pos: {}, births: {}, tombs: {}, rpos: {}, rnamed: {}, base: {}, stash: {} })
