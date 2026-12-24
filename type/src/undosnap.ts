// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// What a whole-document undo step holds.
//
// A step used to be a JSON copy of the document, so pressing Enter in a 58 MB
// photo report kept another 58 MB, and thirty-five of them ended the tab. A
// step is still the whole document, but it SHARES: a string is never copied
// (it cannot change), and a part equal to the same part of the step before it
// IS that part. So a step costs what the edit changed, plus a list of the
// blocks. The price is one rule: a snapshot is never written to. `store.ts`
// puts a copy of it back (`share(snapshot)`), never the snapshot itself.
//
// DOM-free; scripts/test-type-undo-memory.ts drives it through the Store.

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const idOf = (v: unknown): string | undefined => (isObj(v) && typeof v.id === 'string' ? v.id : undefined);

/** For each item of a list, the item of `p` it is compared with: the one with its id, else the one in its place. */
function matcher(p: unknown): (v: unknown, i: number) => unknown {
  if (!Array.isArray(p)) return () => undefined;
  let byId: Map<string, unknown> | null = null;
  return (v, i) => {
    const id = idOf(v);
    if (id === undefined || idOf(p[i]) === id) return p[i];
    if (!byId) { byId = new Map(); for (const x of p) { const k = idOf(x); if (k !== undefined) byId.set(k, x); } }
    return byId.get(id);
  };
}

/** `undefined`, functions and symbols are left out of an object, and are null in a list, as JSON has it. */
const kept = (v: unknown): boolean => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';

/**
 * A copy of `v`, equal to JSON.parse(JSON.stringify(v)), in which every part
 * equal to its part of `p` (an earlier snapshot) is that part itself.
 */
export function share<T>(v: T, p?: unknown): T {
  return copy(v, p) as T;
}
function copy(v: unknown, p: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? (v === 0 ? 0 : v) : null;
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const at = matcher(p), out = new Array<unknown>(v.length);
    let same = Array.isArray(p) && p.length === v.length;
    for (let i = 0; i < v.length; i++) {
      out[i] = kept(v[i]) ? copy(v[i], at(v[i], i)) : null;
      if (same && out[i] !== (p as unknown[])[i]) same = false;
    }
    return same ? p : out;
  }
  const was = isObj(p) ? p : undefined, names = was ? Object.keys(was) : [];
  const out: Rec = {};
  let n = 0, same = !!was;
  for (const k of Object.keys(v)) {
    const x = (v as Rec)[k];
    if (!kept(x)) continue;
    const c = copy(x, was && Object.hasOwn(was, k) ? was[k] : undefined);
    // an own "__proto__" (JSON.parse makes one) stays a value, never the prototype
    if (k === '__proto__') Object.defineProperty(out, k, { value: c, enumerable: true, writable: true, configurable: true });
    else out[k] = c;
    if (same && (names[n] !== k || was![k] !== c)) same = false;
    n++;
  }
  return same && n === names.length ? was : out;
}

/** A string this long is looked for anywhere in the other side, not only in its own place. */
const BIG = 1024;
/** What a string takes: a picture's data URI is one byte a character; prose may be two. */
const size = (s: string): number => (s.startsWith('data:') ? 1 : 2) * s.length + 16;

/**
 * Roughly how many bytes `p` holds that `n` does not: what keeping `p` costs
 * while `n` is there anyway. An estimate, from the values and not the heap.
 */
export function beyond(p: unknown, n: unknown): number {
  const big: string[] = [];
  let sum = extra(p, n, big);
  if (big.length) {
    const has = new Set<string>();
    strings(n, has);
    for (const s of new Set(big)) if (!has.has(s)) sum += size(s);
  }
  return sum;
}
function extra(p: unknown, n: unknown, big: string[]): number {
  if (p === n) return 0;
  if (typeof p === 'string') { if (p.length < BIG) return size(p); big.push(p); return 0; }
  if (p === null || typeof p !== 'object') return 8;
  if (Array.isArray(p)) {
    const at = matcher(n);
    return p.reduce<number>((s, v, i) => s + 8 + extra(v, at(v, i), big), 32);
  }
  const m = isObj(n) ? n : {};
  let sum = 64;
  for (const k of Object.keys(p)) sum += 16 + extra((p as Rec)[k], Object.hasOwn(m, k) ? m[k] : undefined, big);
  return sum;
}
function strings(v: unknown, into: Set<string>): void {
  if (typeof v === 'string') { if (v.length >= BIG) into.add(v); }
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, into);
}
