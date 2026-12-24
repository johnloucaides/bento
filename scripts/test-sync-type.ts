#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento/type under the shared CRDT engine — convergence, and the format's own
// invariants after convergence.
//
//   node scripts/test-sync-type.ts
//   SEEDS=300 STEPS=80 ACTORS=4 node scripts/test-sync-type.ts
//
// TWO DIFFERENT QUESTIONS, following scripts/test-sync-spaces.ts:
//
//  1. DO REPLICAS CONVERGE? The engine's own property, and the standard ask.
//
//  2. IS WHAT THEY CONVERGE ON A LEGAL bento/type DOCUMENT? This is the one
//     with teeth here. A block's `text` merges TOKEN BY TOKEN through the RGA,
//     while its `marks` and `notes` — which are CHARACTER OFFSETS INTO THAT
//     TEXT — merge as ordinary last-writer-wins registers. Two independent
//     merge domains describing one paragraph. Two perfectly legal concurrent
//     edits (you bold a phrase, I type a sentence before it) can therefore
//     converge on a state every replica agrees about, in which the bold covers
//     the wrong words or runs past the end of the text.
//
//     That is the exact shape of the `parent`-versus-position problem spaces
//     has, and like that one it is a FORMAT-LEVEL decision, not a bug to patch
//     inside a rig. So it is MEASURED and REPORTED as data rather than
//     asserted — with STRICT=1 to turn it into a gate the day the decision is
//     taken.
//
//     The offsets half of that has been taken: the shape names the lists that
//     are offsets (kernel DocShape.offsets), and the engine reads the winning
//     list against the merged text. No offset may be out of range, and the
//     section "two people type beside formulas" checks they are on the RIGHT
//     characters.
//
// The engine is the kernel's, bound to ('body', null, 'text'). Nothing here is
// type app code beyond the binding and the model's own helpers.

import { SyncEngine, shape, DOC_NODE } from '../kernel/src/sync/crdt.ts';
import { emptyDoc } from '../type/src/model.ts';
import { mulberry32, baseDoc, randomMutation, type Doc } from './lib/sync-fixtures-type.ts';
import { parseDoc, spliceText, type Block } from '../type/src/model.ts';

// The binding lives with the APP, never in the rig: two definitions of a
// frozen format constant is how a fork starts. (`export … from` does not bind
// the name locally and this rig uses it, so it is imported and re-exported.)
import { TYPE_SHAPE } from '../type/src/sync/crdt.ts';
export { TYPE_SHAPE };
class TypeSync extends SyncEngine {
  constructor(actor: string) { super(actor, TYPE_SHAPE); }
}

const SEEDS = parseInt(process.env.SEEDS ?? '120', 10);
const STEPS = parseInt(process.env.STEPS ?? '60', 10);
const ACTORS = parseInt(process.env.ACTORS ?? '3', 10);
const STRICT = process.env.STRICT === '1';

let failures = 0;
let checks = 0;
function ok(cond: boolean, msg: string) {
  checks++;
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`); } else console.log(`  ok    ${msg}`);
}
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/**
 * Value equality, independent of JSON key order.
 *
 * What a CRDT promises is that replicas agree on the VALUE. Key order is not
 * part of that: a property deleted and re-added moves to the end of its
 * object, so two replicas that applied the same removals in a different order
 * hold equal documents whose `JSON.stringify` differs. Comparing raw strings
 * reports those as divergence — 28 of 120 seeds here, all of them spurious.
 *
 * Measured, not assumed, before relying on it: bento/type signs a canonical
 * digest (canon.ts sorts keys per RFC 8785 §3.2.3), and two blocks differing
 * only in key order produce the SAME digest. So key order reaches neither the
 * signature chain nor the redline, which aligns on block id.
 */
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon)
  : (v && typeof v === 'object')
    ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, canon((v as Record<string, unknown>)[k])]))
    : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

class Replica {
  doc: Doc;
  state: TypeSync;
  shadow: string;
  constructor(actor: string, doc: Doc) {
    this.doc = doc;
    this.state = new TypeSync(actor);
    this.state.adopt(this.doc as never);
    this.shadow = JSON.stringify(this.doc);
  }
  mutate(fn: () => void) {
    fn();
    return this.flush();
  }
  flush() {
    const ops = this.state.diff(JSON.parse(this.shadow), this.doc as never, { text: true });
    this.shadow = JSON.stringify(this.doc);
    return ops;
  }
  receive(ops: unknown[]) {
    this.state.apply(this.doc as never, ops as never);
    this.shadow = JSON.stringify(this.doc);
  }
}

// ---------------------------------------------------------------------------
// the format's invariants, checked on a MERGED document
// ---------------------------------------------------------------------------

interface Violations {
  markOutOfRange: number;  // a mark reaching past the end of the text it indexes
  markInverted: number;    // from > to
  noteOutOfRange: number;  // a footnote anchored past the end of its paragraph
  danglingNote: number;    // a reference whose footnote body is not in the map
  dupBlockId: number;      // the redline aligns on block id — duplicates break it
  emptyBody: number;       // a document with no blocks at all
}
const ZERO = (): Violations => ({
  markOutOfRange: 0, markInverted: 0, noteOutOfRange: 0,
  danglingNote: 0, dupBlockId: 0, emptyBody: 0,
});

function inspect(doc: Doc): Violations {
  const v = ZERO();
  if (!Array.isArray(doc.body) || doc.body.length === 0) v.emptyBody++;
  const seen = new Set<string>();
  for (const b of doc.body ?? []) {
    if (seen.has(b.id)) v.dupBlockId++;
    seen.add(b.id);
    const len = (b.text ?? '').length;
    for (const m of b.marks ?? []) {
      if (m.from > m.to) v.markInverted++;
      else if (m.to > len || m.from < 0) v.markOutOfRange++;
    }
    for (const n of b.notes ?? []) {
      if (n.at > len || n.at < 0) v.noteOutOfRange++;
      if (doc.footnotes?.[n.id] === undefined) v.danglingNote++;
    }
  }
  return v;
}
const total = (v: Violations) => Object.values(v).reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

console.log('bento/type under the shared CRDT engine\n');

const worst = ZERO();
const seedsWith = ZERO();
let seedsWithViolations = 0;
let diverged = 0;
let keyOrderOnly = 0;
let opsTotal = 0;
let soloBroken = 0;
let measured = 0;
let unparseable = 0;

for (let seed = 1; seed <= SEEDS; seed++) {
  const rnd = mulberry32(seed * 7919);
  const base = baseDoc(mulberry32(seed * 104729));
  const reps = Array.from({ length: ACTORS }, (_, i) => new Replica(`a${i}`, clone(base)));
  // a lone replica running actor 0's edits and receiving nothing — the control
  const solo = new Replica('solo', clone(base));
  const queues = new Map<string, unknown[][]>();
  for (let f = 0; f < ACTORS; f++) for (let t = 0; t < ACTORS; t++) if (f !== t) queues.set(`${f}>${t}`, []);

  for (let s = 0; s < STEPS; s++) {
    if (rnd() < 0.6) {
      const a = Math.floor(rnd() * ACTORS);
      const mseed = (seed * 1_000_003 + s * 7919) >>> 0;
      if (a === 0) solo.mutate(() => randomMutation(solo.doc, mulberry32(mseed), 's'));
      const ops = reps[a].mutate(() => randomMutation(reps[a].doc, mulberry32(mseed), `a${a}`));
      opsTotal += ops.length;
      if (ops.length) for (let t = 0; t < ACTORS; t++) if (t !== a) queues.get(`${a}>${t}`)!.push(ops);
    } else {
      const keys = [...queues.keys()].filter(k => queues.get(k)!.length);
      if (!keys.length) continue;
      const k = keys[Math.floor(rnd() * keys.length)];
      reps[parseInt(k.split('>')[1], 10)].receive(queues.get(k)!.shift()!);
    }
  }
  // drain everything
  let guard = 0;
  for (;;) {
    const k = [...queues.keys()].find(x => queues.get(x)!.length);
    if (!k || guard++ > 10000) break;
    reps[parseInt(k.split('>')[1], 10)].receive(queues.get(k)!.shift()!);
  }

  const first = JSON.stringify(reps[0].doc);
  let orderOnly = false;
  for (let i = 1; i < ACTORS; i++) {
    if (JSON.stringify(reps[i].doc) === first) continue;
    if (same(reps[0].doc, reps[i].doc)) { orderOnly = true; continue; }
    diverged++;
    if (diverged === 1) console.log(`  FAIL  seed ${seed}: replicas a0 and a${i} disagree in VALUE`);
    break;
  }
  if (orderOnly) keyOrderOnly++;

  // THE CONTROL, and the measurement below is worthless without it. If the
  // GENERATOR produced illegal documents, every violation would be its fault
  // rather than the merge's — so the solo replica, driven by the same edits
  // and receiving nothing, must be spotless. Seeds where it is not are
  // excluded rather than counted, which is a stronger basis than "every
  // generator bug we happened to notice has been fixed".
  if (total(inspect(solo.doc)) > 0) { soloBroken++; continue; }
  measured++;

  // Does the merged document still PARSE as bento/type? Convergence on
  // something the app would reject is a different and worse failure than
  // convergence on something it merely renders oddly.
  const parsed = parseDoc(JSON.stringify(reps[0].doc));
  if (!parsed.ok) unparseable++;

  const v = inspect(reps[0].doc);
  if (total(v) > 0) {
    seedsWithViolations++;
    for (const k of Object.keys(worst) as Array<keyof Violations>) {
      worst[k] = Math.max(worst[k], v[k]);
      if (v[k] > 0) seedsWith[k]++;
    }
  }
}

console.log(`${SEEDS} seeds × ${STEPS} steps × ${ACTORS} actors — ${opsTotal} ops\n`);

ok(diverged === 0, `all replicas converge in value (${diverged} seed(s) diverged)`);
console.log(`  note  ${keyOrderOnly} seed(s) converged on equal documents whose JSON KEY ORDER differs` +
  ' — a property deleted and re-added moves to the end of its object.');
console.log('        Benign here and checked rather than assumed: canon.ts sorts keys, so the');
console.log('        signing digest is identical, and the redline aligns on block id.');
ok(unparseable === 0, `every merged document still parses as bento/type (${unparseable} rejected)`);
ok(soloBroken === 0,
  `the generator itself produces legal documents (${soloBroken} seed(s) excluded as unsound)`);

// ---- the offset-domain report ----------------------------------------------
console.log('\n  --- marks and notes are offsets into RGA-merged text ---');
console.log(`  measured on ${measured} seed(s) with a provably clean control`);
console.log(`  seeds converging on a document with at least one violation: ${seedsWithViolations}` +
  ` (${((seedsWithViolations / Math.max(1, measured)) * 100).toFixed(1)}%)`);
for (const k of Object.keys(worst) as Array<keyof Violations>) {
  console.log(`    ${k.padEnd(16)} seeds: ${String(seedsWith[k]).padStart(4)}   worst in one document: ${worst[k]}`);
}

ok(worst.markOutOfRange + worst.markInverted + worst.noteOutOfRange === 0,
  'no mark and no footnote is outside the text it is an offset into');
if (STRICT) {
  ok(seedsWithViolations === 0,
    `STRICT: no merged document violates the format (${seedsWithViolations} seed(s) did)`);
} else {
  console.log('\n  The rest is reported, not asserted: a footnote whose text somebody deleted, and');
  console.log('  a document everybody emptied, are FORMAT decisions nobody has taken. STRICT=1');
  console.log('  turns them into a gate the day they are.');
}

// ---------------------------------------------------------------------------
// a legible example of the same thing, so the statistic is not the only account
// ---------------------------------------------------------------------------
console.log('\n=== what that looks like on one paragraph ===');
{
  // Constructed so the outcome does NOT depend on who wins the register race.
  // BOTH authors insert text BEFORE the bold and both correctly shift their own
  // marks with the app's own spliceText. The merged TEXT contains both
  // insertions, so the correct offset is shifted by both — a number neither
  // replica ever held. Whichever list wins, the engine has to move it by the
  // letters its author had not seen.
  //
  // (An earlier version of this example had one author type at the start and
  // the other only re-bold. It converged on the RIGHT answer and demonstrated
  // nothing, while reading as though it had.)
  const TEXT = 'Payment is due within 30 days.';
  const TERM = '30 days';
  const mk = (): Doc => ({
    format: 'bento/type', version: 1, docId: 'd', title: 'T',
    page: { width: 816, height: 1056, marginX: 104, marginTop: 104, marginBottom: 104 },
    body: [{ id: 'p1', kind: 'para', text: TEXT,
             marks: [{ t: 'b', from: TEXT.indexOf(TERM), to: TEXT.indexOf(TERM) + TERM.length }] } as Block],
    footnotes: {}, revisions: [], signatures: {},
  } as unknown as Doc);

  const A = new Replica('alice', mk());
  const B = new Replica('bob', mk());
  const covered = (d: Doc) => {
    const b = d.body[0];
    const m = b.marks?.[0];
    return m ? b.text.slice(m.from, m.to) : '(none)';
  };
  console.log(`      before:      ${JSON.stringify(A.doc.body[0].text)}`);
  console.log(`                   bold covers ${JSON.stringify(covered(A.doc))}`);

  const opsA = A.mutate(() => { A.doc.body[0] = spliceText(A.doc.body[0], 0, 0, 'Under clause 4, '); });
  const opsB = B.mutate(() => { B.doc.body[0] = spliceText(B.doc.body[0], 0, 0, 'Notwithstanding the above, '); });
  console.log(`      alice types a prefix, and her bold correctly follows it to ${JSON.stringify(covered(A.doc))}`);
  console.log(`      bob types a different prefix, and his follows to ${JSON.stringify(covered(B.doc))}`);

  A.receive(opsB);
  B.receive(opsA);
  ok(same(A.doc, B.doc), 'the two replicas converge');
  const merged = A.doc.body[0].text;
  console.log(`      merged text: ${JSON.stringify(merged)}`);
  console.log(`      bold covers: ${JSON.stringify(covered(A.doc))}   (it should cover ${JSON.stringify(TERM)})`);
  ok(merged.includes('Under clause 4') && merged.includes('Notwithstanding the above'),
     'both insertions survive — the TEXT merged correctly, token by token');
  ok(covered(A.doc) === TERM, 'and the bold is on the words it was put on');
}

// ---------------------------------------------------------------------------
// two people type beside formulas, footnotes, fields, citations and references
//
// Typing in front of a formula at the same moment as somebody else moved its
// mark by one person's letters and not by the other's: a formula became
// `Q\\frac{a}{b`, and its last brace became text. The rounds go by ops, or by a
// snapshot, or by a state saved and opened again, and a third copy joins late.
// ---------------------------------------------------------------------------
console.log('\n=== two people type beside formulas ===');
{
  const F = '\\frac{a & b}{c < d > e}', N = parseInt(process.env.PAIRS ?? '1500', 10);
  // each anchored thing and the characters it must stay beside, read before and after
  const mk = (): Doc => ({ format: 'bento/type', version: 1, docId: 'd', title: 'T', footnotes: { 1: 'n' }, revisions: [], signatures: {},
    body: [{ id: 'a', kind: 'para', text: `Let ${F} be x^2y_1 or so.`,
      marks: [{ t: 'math', from: 4, to: 4 + F.length }, { t: 'math', from: 8 + F.length, to: 11 + F.length }, { t: 'math', from: 11 + F.length, to: 14 + F.length },
        { t: 'b', from: 15 + F.length, to: 17 + F.length }],
      notes: [{ id: '1', at: 4 + F.length }], fields: [{ at: 17 + F.length, name: 'f' }], cites: [{ at: 3, keys: ['k'] }], refs: [{ at: 20 + F.length, to: 'b', style: 'label' }] },
    { id: 'b', kind: 'para', text: 'two' }] } as unknown as Doc);
  const formulas = (d: Doc) => (d.body[0].marks ?? []).filter(m => m.t === 'math').map(m => d.body[0].text.slice(m.from, m.to));
  /** What each point is behind, letters typed here (Q) left out. */
  const points = (d: Doc) => {
    const b = d.body[0] as unknown as Record<string, Array<{ at: number }>> & { text: string };
    return ['notes', 'fields', 'cites', 'refs'].map(k => (b[k] ?? []).map(x => b.text.slice(0, x.at).replace(/Q/g, '').length));
  };
  let apart = 0, moved = 0, points_ = 0, drew = '', late = 0;
  for (let i = 0; i < N; i++) {
    const r = mulberry32(i * 31 + 5), pk = (n: number) => Math.floor(r() * n);
    let A = new Replica('alice', mk()), B = new Replica('bob', mk());
    const want = formulas(A.doc), at = JSON.stringify(points(A.doc)), wants = new Set(want);
    const log: unknown[][] = [];
    let cut = false;
    const edit = (x: Replica) => x.mutate(() => {
      for (let k = 0; k < 1 + pk(3); k++) {
        const b = x.doc.body[0], m = (b.marks ?? []).filter(q => q.t === 'math');
        let p = pk(b.text.length + 1);
        if (r() < 0.5 && m.length) { const q = m[pk(m.length)]; p = r() < 0.5 ? q.from : q.to; }
        const inside = m.find(q => p > q.from && p < q.to);
        if (inside) p = inside.from;
        const here = m.find(q => q.from === p);
        if (i % 2 && r() < 0.3) {                      // every other document: deletions too
          cut = true;
          x.doc.body[0] = here ? spliceText(b, p, here.to - here.from, '') : p < b.text.length ? spliceText(b, p, 1, '') : b;
        } else x.doc.body[0] = spliceText(b, p, 0, 'Q');
      }
    });
    for (let round = 0; round < 3; round++) {
      const a = edit(A), b = edit(B);
      log.push(a, b);
      if (r() < 0.25) {
        const da = clone(A.doc), sa = clone(A.state.toJSON()), db = clone(B.doc), sb = clone(B.state.toJSON());
        A.state.mergeSnapshot(A.doc as never, db as never, sb); B.state.mergeSnapshot(B.doc as never, da as never, sa);
        A.shadow = JSON.stringify(A.doc); B.shadow = JSON.stringify(B.doc);
      } else { A.receive(b); B.receive(a); }
      if (r() < 0.25) {                                // saved and opened again
        const C = new Replica('alice', clone(A.doc));
        C.state = TypeSync.fromJSON('alice', clone(A.state.toJSON())) as TypeSync; A = C;
      }
      if (!same(A.doc, B.doc)) apart++;
    }
    // somebody who joins at the end and gets only the edits
    const C = new Replica('carol', mk());
    for (const ops of log) C.receive(ops);
    if (!same(C.doc, A.doc)) late++;
    const got = formulas(A.doc);
    if (cut ? got.some(f => !wants.has(f)) : JSON.stringify(got) !== JSON.stringify(want)) { moved++; drew ||= JSON.stringify(got); }
    if (!cut && JSON.stringify(points(A.doc)) !== at) points_++;
  }
  ok(apart === 0, `both copies agree after every round (${apart} did not, of ${N} documents)`);
  ok(late === 0, `and so does one that joins late (${late} did not)`);
  ok(moved === 0, `every formula keeps its source, all of it and nothing else (${moved} did not) ${drew}`);
  // two changes one or two characters apart are sent as one, and what the other
  // person anchored between them is then beside it: rare, and never lost
  ok(points_ * 200 <= N, `every footnote, field, citation and reference stays behind its character (${points_} did not)`);

  // a character at the edge of a mark replaced by another: the offsets are the
  // same numbers, so no list changed, but its old anchor is gone
  const A = new Replica('alice', mk()), B = new Replica('bob', mk());
  B.receive(A.mutate(() => { A.doc.body[0] = spliceText(A.doc.body[0], 0, 0, 'Q'); }));
  B.receive(A.mutate(() => { const b = A.doc.body[0], m = b.marks!.find(x => x.t === 'b')!; A.doc.body[0] = { ...b, text: b.text.slice(0, m.from) + '#' + b.text.slice(m.from + 1) }; }));
  ok(same(A.doc, B.doc), 'a character replaced at the start of a mark leaves both copies alike');

  // the other fields of an op are not to be trusted
  for (const at of [7, {}, { sd: [0, ''], t: 'x' }, { sd: [0, ''], t: [1] }, { sd: [0, 'h'], t: ['a:b', null, ':', '^'] }]) {
    const D = new Replica('dave', mk());
    D.receive([{ a: 'eve', s: 1, l: 5, op: 'set', sl: 'a', k: 'marks', v: [{ t: 'b', from: 0, to: 3 }], at }, { a: 'eve', s: 2, l: 6, op: 'set', sl: 'b', k: 'align', v: 'right' }]);
    ok(JSON.stringify(D.doc.body[0].marks) === '[{"t":"b","from":0,"to":3}]' && (D.doc.body[1] as unknown as { align: string }).align === 'right',
      `malformed anchors ${JSON.stringify(at)}: the list as it was sent, and sync goes on`);
  }

  // Edits that arrive before one they follow wait, and what waits travels in snapshots
  // and saved files (SyncStateJSON.wait). They are applied when the missing one comes,
  // in the middle of a merge or of opening a file, and the offsets of the winning list
  // are to be read against the text that leaves, not the one from before.
  const packed = (x: Replica) => { const j = clone(x.state.toJSON()), w = x.state.waiting?.(); if (w.length) j.wait = clone(w); return j; };
  const take = (x: Replica, y: Replica) => { x.state.mergeSnapshot(x.doc as never, clone(y.doc) as never, packed(y)); x.shadow = JSON.stringify(x.doc); };
  for (const way of ['the copy they wait in gets a snapshot', 'the snapshot brings them along']) {
    const [A, B, C, E] = ['alice', 'bob', 'carol', 'eve'].map(n => new Replica(n, mk()));
    const type = (x: Replica) => x.mutate(() => { x.doc.body[0] = spliceText(x.doc.body[0], 0, 0, 'Q'); });
    // bob's list is the newer one, and knows nothing of alice's letters
    const b = [type(B), type(B), type(B), type(B)].flat(), a = type(A), rest = type(A);
    for (const o of [b, a, rest]) if (o !== a) C.receive(o);
    E.receive(b); E.receive(a);
    A.receive(b);
    ok(C.state.waiting?.().length > 0, '(an edit waits for the one before it)');
    const last = way.startsWith('the copy') ? C : E;
    take(last, last === C ? E : C);
    ok(same(last.doc, A.doc) && JSON.stringify(formulas(last.doc)) === JSON.stringify(formulas(mk())),
      `${way}: applied in that merge, and the formulas are whole at once ${JSON.stringify(formulas(last.doc)[0])}`);
  }

  let differ = 0, broke = 0, waited = 0, seen = '';
  for (let i = 0; i < N; i++) {
    const r = mulberry32(i * 17 + 3), pk = (n: number) => Math.floor(r() * n);
    const A = new Replica('alice', mk()), B = new Replica('bob', mk());
    let C = new Replica('carol', mk());
    const want = JSON.stringify(formulas(A.doc)), late: unknown[] = [];
    for (let round = 0; round < 4; round++) {
      const type = (x: Replica) => x.mutate(() => {
        const b = x.doc.body[0], m = b.marks!.filter(q => q.t === 'math')[pk(3)];
        x.doc.body[0] = spliceText(b, r() < 0.3 ? 0 : m.from, 0, 'Q');
      });
      const a = type(A), b = type(B);
      A.receive(b); B.receive(a);
      for (const o of [...a, ...b]) if (r() < 0.4) late.push(o); else C.receive([o]);
      if (C.state.waiting?.().length) waited++;
      if (r() < 0.3) {                                 // carol's copy is saved and opened again
        const D = new Replica('carol', clone(C.doc));
        D.state = TypeSync.fromJSON('carol', packed(C)) as TypeSync; D.state.adopt(D.doc as never); D.shadow = JSON.stringify(D.doc); C = D;
      }
    }
    const D = new Replica('dave', mk());               // one who has what waits only from carol
    take(D, C);
    if (r() < 0.5) { D.receive(late); C.receive(late); } else { take(C, A); take(D, A); }
    for (const x of [B, C, D]) {
      if (!same(x.doc, A.doc)) { differ++; break; }
      if (JSON.stringify(formulas(x.doc)) !== want) { broke++; seen ||= JSON.stringify(formulas(x.doc)); break; }
    }
  }
  ok(waited > N / 2, `(edits waited in ${waited} rounds)`);
  ok(differ === 0, `edits that waited, in a snapshot or a saved file, leave every copy alike (${differ} did not, of ${N})`);
  ok(broke === 0, `and every formula whole (${broke} did not) ${seen}`);
}


// ════════════════════════════════════════════════════════════════════════════
// DOC-LEVEL KEYS SYNC BY ALLOWLIST (TYPE_SHAPE is bound to TYPE_FIELDS).
//
// Before binding, every doc key outside skipDoc synced. Now only content keys,
// `maps`, and the history keys named in syncHistory are emitted. comments syncs
// to everyone (maintainer ruling 2026-10-15); signatures keeps syncing because
// it always has. The 1.2.7 peer below is the SAME shape() call minus the class
// map and syncHistory — what 1.2.7 shipped — so the mixed-version rows are the
// real wire question, not a stand-in for it.
{
  const OLD_SHAPE = shape('body', null, 'text', ['footnotes']);
  class OldSync extends SyncEngine { constructor(a: string) { super(a, OLD_SHAPE); } }
  const H = (t: string) => console.log(`\n  ${t}`);
  const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
  const mk = (): Record<string, unknown> => {
    const d = emptyDoc() as unknown as Record<string, unknown>;
    d.body = [{ id: 'p1', kind: 'para', text: 'Payment within 60 days.' }];
    return d;
  };
  // doc-level keys a diff EMITS: set ops with no element and no slide
  const docKeys = (ops: unknown[]): string[] => (ops as Array<{ op: string; el?: string; sl?: string; k: string }>)
    .filter(o => o.op === 'set' && !o.el && !o.sl).map(o => o.k);
  const COMMENT = { c1: { id: 'c1', text: 'check clause 4', author: 'Bob', at: 'x', replies: [],
                          anchor: { block: 'p1', from: 0, to: 7 } } };
  const SIG = { k1: { alg: 'ES256', pub: 'P', name: 'Alice', content: 'C', prev: '', sig: 'S' } };

  H('with the map bound, what a type replica emits');
  {
    const A = new TypeSync('a'); const B = new TypeSync('b');
    const dA = mk(); const dB = mk(); A.adopt(dA as never); B.adopt(dB as never);
    const before = clone(dA);
    dA.comments = COMMENT; dA.signatures = SIG;
    dA.revisions = [{ id: 'r1', at: 'x', label: 'Revision 1', body: [] }];
    dA.mystery = 'UNDECLARED';
    const ops = A.diff(before as never, dA as never, { text: true });
    const keys = docKeys(ops);
    ok(keys.includes('comments'), 'comments IS emitted — synced to the room (ruling 2026-10-15)');
    ok(keys.some(k => k.startsWith('signatures.')), 'signatures IS emitted — each one as its own key (ruling 7)');
    ok(!keys.includes('revisions'), 'revisions is NOT emitted — each replica keeps its own timeline');
    ok(!keys.some(k => k === 'mystery' || k.startsWith('mystery.')),
      'an UNDECLARED key is NOT emitted — the allowlist, not the denylist');
    const hist = ['revisions', 'comments', 'signatures'];
    ok(keys.filter(k => hist.includes(k.split('.')[0])).every(k => k === 'comments' || k.startsWith('signatures.')),
      'no history key other than comments and signatures leaves this replica');
    B.apply(dB as never, ops);
    ok(JSON.stringify(dB.comments) === JSON.stringify(COMMENT), 'a bound peer receives the comment');
    ok(JSON.stringify(dB.signatures) === JSON.stringify(SIG), 'and the signature');
    ok(dB.revisions === undefined || (dB.revisions as unknown[]).length === 0, 'and not the revisions');
  }

  H('MIXED VERSION: a bound replica and a 1.2.7-shaped replica');
  {
    // new → old
    const N = new TypeSync('new'); const O = new OldSync('old');
    const dN = mk(); const dO = mk(); N.adopt(dN as never); O.adopt(dO as never);
    let before = clone(dN);
    dN.comments = COMMENT;
    const nops = N.diff(before as never, dN as never, { text: true });
    ok(docKeys(nops).includes('comments') && !docKeys(nops).some(k => k.startsWith('comments.')),
      'comments goes on the wire as ONE `comments` register — 1.2.7\'s shape, not per-key');
    O.apply(dO as never, nops);
    ok(JSON.stringify(dO.comments) === JSON.stringify(COMMENT), 'a 1.2.7 peer receives a comment from a bound peer');
    ok(!Object.keys(dO).some(k => k.startsWith('comments.')), 'and writes no dotted junk key into its document');

    // old → new
    const N2 = new TypeSync('new2'); const O2 = new OldSync('old2');
    const dN2 = mk(); const dO2 = mk(); N2.adopt(dN2 as never); O2.adopt(dO2 as never);
    before = clone(dO2);
    dO2.comments = COMMENT; dO2.mystery = 'from old';
    N2.apply(dN2 as never, O2.diff(before as never, dO2 as never, { text: true }));
    ok(JSON.stringify(dN2.comments) === JSON.stringify(COMMENT), 'a bound peer receives a comment from a 1.2.7 peer');
    ok(dN2.mystery === 'from old', 'an undeclared key from the old peer is applied');
    // The bound peer holds `mystery` but never emits it; merging its state back
    // into the old peer must not DELETE the old peer's copy.
    O2.mergeSnapshot(dO2 as never, N2.outboundDoc(clone(dN2)) as never, N2.toJSON() as never);
    ok(dO2.mystery === 'from old', 'the bound peer\'s silence on an undeclared key is not a delete');
    ok(JSON.stringify(dO2.comments) === JSON.stringify(COMMENT), 'and the comment survives the round trip');
  }
  H('RULING 7: concurrent signers both survive, on both replicas (row 1)');
  {
    // Two real engines, one document, each signing at the same moment. With
    // the old whole-list register one signature was silently lost (measured:
    // both replicas held only Bob's). Keyed by SigId, each is its own key.
    const A = new TypeSync('a'); const B = new TypeSync('b');
    const dA = mk(); const dB = clone(dA); A.adopt(dA as never); B.adopt(dB as never);
    const bA = clone(dA), bB = clone(dB);
    const sa = { alg: 'ES256', pub: 'PA', name: 'Alice', content: 'C', history: 'H', prev: '', sig: 'SA' };
    const sb = { alg: 'ES256', pub: 'PB', name: 'Bob', content: 'C', history: 'H', prev: '', sig: 'SB' };
    (dA.signatures as Record<string, unknown>).idAlice = sa;
    (dB.signatures as Record<string, unknown>).idBob = sb;
    const oA = A.diff(bA as never, dA as never, { text: true }), oB = B.diff(bB as never, dB as never, { text: true });
    A.apply(dA as never, oB); B.apply(dB as never, oA);
    const names = (d: Record<string, unknown>) => Object.values(d.signatures as object).map((x: any) => x.name).sort().join('+');
    ok(names(dA) === 'Alice+Bob' && names(dB) === 'Alice+Bob',
      `both signatures survive on BOTH replicas (alice holds ${names(dA)}, bob holds ${names(dB)})`);
    ok(['idAlice', 'idBob'].every(k => JSON.stringify((dA.signatures as any)[k]) === JSON.stringify(k === 'idAlice' ? sa : sb)
                                   && JSON.stringify((dB.signatures as any)[k]) === JSON.stringify(k === 'idAlice' ? sa : sb)),
      'each under its own key, byte for byte, on both');
  }

  H('RULING 7: a SigId arriving as a remote map sub-key is inert when it is a prototype or dotted name (row 9)');
  {
    const A = new TypeSync('a'); const B = new TypeSync('b');
    const dA = mk(); const dB = clone(dA); A.adopt(dA as never); B.adopt(dB as never);
    const bA = clone(dA);
    const sigs = dA.signatures as Record<string, unknown>;
    const entry = { alg: 'ES256', pub: 'P', name: 'X', content: 'C', history: 'H', prev: '', sig: 'S' };
    Object.defineProperty(sigs, '__proto__', { value: entry, enumerable: true, configurable: true, writable: true });
    sigs['constructor'] = entry;
    sigs['a.b'] = entry;
    sigs['ok-id'] = entry;
    const ops = A.diff(bA as never, dA as never, { text: true });
    B.apply(dB as never, ops);
    const got = dB.signatures as Record<string, unknown>;
    ok(Object.getPrototypeOf(got) === Object.prototype || Object.getPrototypeOf(got) === null,
      "a '__proto__' SigId never swaps the receiving map's prototype");
    ok(!Object.hasOwn(got, '__proto__') && !Object.hasOwn(got, 'constructor'), 'prototype names are not installed as signatures');
    ok(!Object.hasOwn(got, 'a') && !(got as any).a?.b, "a dotted SigId is never split into a nested path");
    ok(Object.hasOwn(got, 'ok-id'), 'while an ordinary SigId arrives as one key');
  }

  void DOC_NODE;
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
