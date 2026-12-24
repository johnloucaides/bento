// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The text history of a large document, written small, for the saved file only.
//
// The state names every character of an edited text by itself, about 35 bytes each,
// so one Replace All made a file 30 times as large as its text, and a large one could
// not be written at all. But almost all of those characters follow each other: they
// are the text the history starts from, or what one edit put in. So a text is a few
// runs, the characters that show and the ones that were removed.
//
// The characters that show are written although the document has them too. It may
// have been changed since by something that is not the app, or not have been stamped
// after the last edit. The history must then still be the one it was: the engine sees
// that the two differ and sends the whole text (diffText). Without it two copies of
// the text would start two histories, and one of them would be dropped.
//
// Reading gives back the same tokens, one by one, but only of a text that something
// asks for: made for a whole large document at once they took hundreds of MB and
// seconds at every opening. A text whose tokens could not be given back exactly is
// not packed.

import { tokenize, type Reg, type TxtState, type TxtTok } from './crdt.ts'

export interface PackedText {
  /** the authors, counted from 1 (0: the text the history starts from) */
  who: string[]
  /** `untracked` of this state. In the file itself it is true: a version that does
   *  not know `runs` opens the file without these texts' history. */
  untracked?: true
  txt: Record<string, One>
}

interface One {
  sd: Reg
  /** four numbers a run: author, clock (as the step from the run before), first
   *  number, and how many characters, below zero when they are removed ones */
  r: number[]
  /** the characters that show, and the removed ones; a list where joining them
   *  would not give the same tokens again */
  t?: string | string[]
  x?: string | string[]
  pd?: string[]
}

/** texts read from a file whose tokens nothing has asked for yet: they are written
 *  back as they came */
const asleep = new WeakMap<TxtState, { one: One; who: string[]; n: number }>()

/** How many characters of history this text has. */
export const historySize = (st: TxtState): number => asleep.get(st)?.n ?? st.toks.length

/** Documents with fewer characters of history than this are written as they always
 *  were (up to about 7 MB), and every version reads them. An app from before runs has
 *  no history of the texts in them, so only a file that needs it gets them. */
export const PACK_FROM = 200_000

const seedOf = (sd: Reg) => `s${sd[0]}.${sd[1]}.`
const write = (toks: string[]): string | string[] => {
  const s = toks.join(''), again = tokenize(s)
  return again.length === toks.length && again.every((x, i) => x === toks[i]) ? s : toks
}
const read = (s: string | string[] | undefined): string[] => (Array.isArray(s) ? s : tokenize(s ?? ''))

/** `txt` as what is packed and what is left. */
export function packText(txt: Record<string, TxtState>): { txt: Record<string, TxtState>; runs: PackedText } {
  const who: string[] = [], at = new Map<string, number>()
  const actor = (a: string): number => { let i = at.get(a); if (!i) { who.push(a); at.set(a, (i = who.length)) } return i }
  const packed: Array<[string, One]> = [], left: Array<[string, TxtState]> = []
  for (const [id, st] of Object.entries(txt)) {
    const one = packOne(st, actor)
    if (one) packed.push([id, one])
    else left.push([id, st])
  }
  return { txt: Object.fromEntries(left), runs: { who, txt: Object.fromEntries(packed) } }
}

function packOne(st: TxtState, actor: (a: string) => number): One | null {
  const was = asleep.get(st)
  if (was) return { ...was.one, r: was.one.r.map((x, i) => (i % 4 || !x ? x : actor(was.who[x - 1]))) }
  const shown: string[] = [], gone: string[] = [], r: number[] = [], seed = seedOf(st.sd)
  let before = '', next = 0, dead = false, clock = 0
  for (const t of st.toks) {
    (t.d ? gone : shown).push(t.t)
    if (r.length && dead === !!t.d && t.id === before + next) { r[r.length - 1] += dead ? -1 : 1; next++; continue }
    const dot = t.id.lastIndexOf('.') + 1
    before = t.id.slice(0, dot)
    next = Number(t.id.slice(dot))
    dead = !!t.d
    if (!Number.isSafeInteger(next) || next < 0 || before + next !== t.id) return null
    if (before === seed) r.push(0, 0, next, dead ? -1 : 1)
    else {
      const one = before.indexOf('.'), l = Number(before.slice(0, one)), a = before.slice(one + 1, -1)
      if (!Number.isSafeInteger(l) || `${l}.${a}.` !== before) return null
      r.push(actor(a), l - clock, next, dead ? -1 : 1)
      clock = l
    }
    next++
  }
  return { sd: st.sd, r, ...(shown.length ? { t: write(shown) } : {}), ...(gone.length ? { x: write(gone) } : {}), ...(st.pd ? { pd: st.pd } : {}) }
}

/** The texts of `runs` again. `lost`: one of them is damaged, and is without. */
export function unpackText(runs: PackedText): { txt: Record<string, TxtState>; lost: boolean } {
  const out: Array<[string, TxtState]> = []
  let lost = false
  for (const [id, p] of Object.entries(runs.txt ?? {})) {
    const st = unpackOne(p, runs.who)
    if (st) out.push([id, st])
    else lost = true
  }
  return { txt: Object.fromEntries(out), lost }
}

const isText = (x: unknown): boolean => x === undefined || typeof x === 'string' || (Array.isArray(x) && x.every((t) => typeof t === 'string'))

function unpackOne(one: One, who: string[]): TxtState | null {
  try {
    if (one.r.length % 4 || !Number.isSafeInteger(one.sd[0]) || typeof one.sd[1] !== 'string' || !isText(one.t) || !isText(one.x) || (one.pd && !Array.isArray(one.pd))) return null
    const shown = read(one.t).length, gone = read(one.x).length, left = [shown, gone]
    for (let i = 0; i < one.r.length; i += 4) {
      const [a, step, first, count] = one.r.slice(i, i + 4)
      if (![a, step, first, count].every(Number.isSafeInteger) || first < 0 || (a && typeof who[a - 1] !== 'string')) return null
      left[count < 0 ? 1 : 0] -= Math.abs(count)
    }
    if (left[0] || left[1]) return null
    const st = { sd: one.sd } as TxtState
    asleep.set(st, { one, who, n: shown + gone })
    const wake = (value: TxtTok[]) => { Object.defineProperty(st, 'toks', { value, writable: true, enumerable: true, configurable: true }); asleep.delete(st) }
    Object.defineProperty(st, 'toks', {
      enumerable: true,
      configurable: true,
      get: () => { const toks = tokensOf(one, who); wake(toks); return toks },
      set: wake,
    })
    if (one.pd) st.pd = one.pd // after toks, as the engine writes it
    return st
  } catch { return null }
}

function tokensOf(one: One, who: string[]): TxtTok[] {
  const toks: TxtTok[] = [], shown = read(one.t), gone = read(one.x)
  let n = 0, m = 0, clock = 0
  for (let i = 0; i < one.r.length; i += 4) {
    const [a, step, first, count] = one.r.slice(i, i + 4)
    if (a) clock += step
    const before = a ? `${clock}.${who[a - 1]}.` : seedOf(one.sd)
    for (let k = 0; k < count; k++) toks.push({ id: before + (first + k), t: shown[n++] })
    for (let k = 0; k < -count; k++) toks.push({ id: before + (first + k), t: gone[m++], d: 1 })
  }
  return toks
}
