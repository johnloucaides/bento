#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Where a caret and a comment go when the text under them changes.
//   node scripts/test-type-follow.ts
//
// The caret: type/src/follow.ts, alone (the two texts compared) and with the
// sync engine's names for the characters (keepPlace, placeNow). The comment: an
// undo of one paragraph, which puts back its text and must put back what was
// anchored in it (type/src/store.ts).

import { register } from 'node:module';
register('./lib/ts-resolve-hooks.mjs', import.meta.url);
const { follow } = await import('../type/src/follow.ts');
const { Store } = await import('../type/src/store.ts');
const { commentsOnEdit } = await import('../type/src/comments.ts');
const { SyncState } = await import('../type/src/sync/crdt.ts');
const { emptyDoc } = await import('../type/src/model.ts');
import type { Block, TypeDoc } from '../type/src/model.ts';

let checks = 0, failures = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const g = JSON.stringify(got), w = JSON.stringify(want); checks++;
  if (g === w) console.log(`  ok    ${m}`); else { failures++; console.log(`  FAIL  ${m}\n          got  ${g}\n          want ${w}`); }
};
const para = (id: string, text: string, more: Partial<Block> = {}): Block => ({ id, kind: 'para', text, ...more });

/** `|` in a text is the caret, before and after. */
const go = (before: string[], after: string[], name: string, start = false) => {
  const b = before.findIndex(t => t.includes('|')), at = before[b].indexOf('|');
  const old = before.map((t, i) => para('abc'[i], t.replace('|', '')));
  // a letter in front of a colon names the paragraph; one there was not is new
  const now = after.map(t => para(t[0], t.slice(2).replace('|', '')));
  const got = follow({ id: old[b].id, at }, id => old.find(x => x.id === id), now, undefined, start);
  const w = after.find(t => t.includes('|'));
  eq(got && [got.id, got.at], w ? [w[0], w.indexOf('|') - 2] : null, name);
};
console.log('\n=== by comparing the texts ===');
go(['The fox ju|'], ['a:Well, The fox ju|'], 'words added in front');
go(['The| fox'], ['a:The| fox jumps'], 'words added behind');
go(['The| fox'], ['a:The| red fox'], 'words added right there: behind the caret');
go(['The |fox'], ['a:The red |fox'], 'and in front of the start of a selection', true);
go(['The quick| fox'], ['a:The | fox'], 'the word it is in taken out');
go(['The fox ju|'], ['a:New', 'n:The fox ju|'], 'Enter in front of it: into the new paragraph with its words');
go(['The fo|x', 'b'], ['a:The ', 'n:fo|x', 'b:b'], 'Enter earlier in the same paragraph');
go(['fox|', 'b'], ['a:fo', 'n:x|', 'b:b'], 'and with one letter left to follow');
go(['The| fox'], ['a:The|', 'n: fox'], 'Enter exactly there: with the word in front');
go(['up', 'one| two'], ['a:upone| two'], 'joined onto the paragraph before');
go(['up', '|two'], ['a:up|two'], 'joined, the caret at its start');
go(['up', 'one| two', 'c'], ['a:up', 'c:c'], 'the paragraph gone, and its words nowhere');
go(['|one'], ['a:', 'n:|one'], 'Enter at the very start, the caret there too');
go(['a\u00a0b|c'], ['a:xa b|c'], 'a no-break space is a space');

console.log('\n=== clauses that are alike, changed together ===');
{
  const clause = (n: number, verb: string, who: string) => `${n}. The ${who} shall ${verb} the goods for the Buyer. The ${who} bears the cost.`;
  const all = (who: string) => ['deliver', 'insure', 'store'].map((v, i) => para('abc'[i], clause(i + 1, v, who)));
  for (const [from, to] of [['Contractor', 'Supplier'], ['Supplier', 'Contractor']]) {
    const old = all(from), now = all(to);
    old.forEach((o, i) => {
      for (const word of ['shall', 'goods', 'Buyer', 'bears', from]) {
        const at = o.text.indexOf(word) + word.length;
        const s = follow({ id: o.id, at }, id => old.find(b => b.id === id), now);
        eq([s?.id, s?.at], [o.id, now[i].text.indexOf(word === from ? to : word) + (word === from ? to : word).length], `${from} to ${to} everywhere: after "${word}" in clause ${i + 1}`);
      }
    });
  }
}

console.log('\n=== the side of a marker ===');
{
  const notes = (...at: number[]) => at.map((x, i) => ({ id: String(i + 1), at: x }));
  const old = para('a', 'one two', { notes: notes(3, 3) });
  const at = (left: number, now: Block[]) => { const s = follow({ id: 'a', at: 3, left: { notes: left } }, id => id === 'a' ? old : undefined, now); return s && [s.id, s.at, s.left?.notes]; };
  for (const n of [0, 1, 2]) {
    eq(at(n, [para('a', 'Do one two', { notes: notes(6, 6) })]), ['a', 6, n], `${n} of two markers in front of it: still, with words added`);
    eq(at(n, [para('a', 'D'), para('n', 'one two', { notes: notes(3, 3) })]), ['n', 3, n], `${n} of two: still, in the paragraph Enter made`);
  }
  eq(follow({ id: 'a', at: 3, left: { notes: 1 } }, () => old, [para('a', 'one', { notes: notes(3) })])?.left?.notes, 1, 'never more than there are');
}

console.log('\n=== by the engine\'s names ===');
{
  const docOf = (text: string): TypeDoc => { const d = emptyDoc(); d.body = [para('a', text)]; return d; };
  const run = (text: string, at: number, start: boolean, edit: (t: string) => string[]) => {
    const A = new SyncState('A'), B = new SyncState('B'), mine = docOf(text);
    const place = A.keepPlace('a', text, at, start)!;
    let theirs = structuredClone(mine);
    // each step an edit of its own, all of them arriving at once
    for (const t of edit(text)) { const next = structuredClone(theirs); next.body[0].text = t; const ops = B.diff(theirs, next, { text: true }); A.apply(mine, ops); theirs = next; }
    return [mine.body[0].text, A.placeNow('a', place)];
  };
  eq(run('xaay', 2, false, () => ['xaaay']), ['xaaay', 2], 'the same letter typed beside it');
  eq(run('one two', 3, false, () => ['Aone two', 'Aone twoB']), ['Aone twoB', 4], 'words on both sides of it at once');
  eq(run('one two', 4, true, () => ['one and two']), ['one and two', 8], 'the start of a selection stays in front of its word');
  eq(run('one two', 3, false, () => ['two']), ['two', null], 'its character deleted: it says so');
  eq(run('one', 0, false, () => ['xone']), ['xone', 0], 'the start of the text');
  const e = new SyncState('A');
  eq(e.placeNow('a', e.keepPlace('a', 'one', 2)!), undefined, 'a text nobody has edited yet: not known');
  eq(Object.keys(e.txt), [], 'and asking leaves nothing behind');
}

console.log('\n=== comments, undone and redone with their paragraph ===');
{
  const thread = (id: string, from: number, to: number) => ({ id, block: 'b', from, to, quote: 'q', messages: [{ id: 'm', author: 'Ann', at: '', text: 't' }] });
  type C = { comments: Record<string, ReturnType<typeof thread> & { orphan?: boolean; resolved?: boolean }> };
  const make = () => { const d = emptyDoc(); d.body = [para('a', 'up'), para('b', 'See report here')]; (d as unknown as C).comments = { t: thread('t', 4, 10) }; return new Store(d); };
  const on = (s: InstanceType<typeof Store>, id = 't') => { const c = (s.doc as unknown as C).comments[id]; return [c.from, c.to, !!c.orphan]; };
  const type = (s: InstanceType<typeof Store>, text: string, run?: string) => s.commit(d => { const b = d.body[1], was = b.text; b.text = text; commentsOnEdit(d, 'b', was, text); }, { scope: { block: 'b' }, run });
  let s = make();
  type(s, 'See  here'); eq(on(s), [4, 10, true], 'its word deleted: detached');
  s.undo(); eq(on(s), [4, 10, false], 'undone: on its word again');
  s.redo(); eq(on(s), [4, 10, true], 'redone: detached again');
  s.undo(); eq(on(s), [4, 10, false], 'and undone again');
  s = make();
  type(s, 'aSee report here', 'r'); type(s, 'abSee report here', 'r'); eq(on(s), [6, 12, false], 'typed in front');
  s.undo(); eq(on(s), [4, 10, false], 'one undo of the run: back');
  s = make(); type(s, 'abSee report here');
  (s.doc as unknown as C).comments.u = thread('u', 13, 17); (s.doc as unknown as C).comments.t.resolved = true;
  s.undo(); eq([on(s), on(s, 'u')], [[4, 10, false], [11, 15, false]], 'a comment that came since stays on its word');
  eq((s.doc as unknown as C).comments.t.resolved, true, 'and what was done to the thread since is kept');
  s = make(); type(s, 'x'); delete (s.doc as unknown as Partial<C>).comments;
  s.undo(); eq('comments' in s.doc, false, 'a thread deleted since stays deleted');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
