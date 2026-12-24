#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento/type: deciding a redline on a document that has moved on.
//   node scripts/test-type-redline-live.ts
//
// The list of changes is made when "Review changes…" is pressed. Accept and
// Reject used to rebuild the document from the snapshot and that list, so
// everything written since was deleted. What this holds down:
//
//   1. a decision touches its own change; everything since stays: words in the
//      same paragraph, blocks new, moved and deleted, kind and alignment,
//      markers, formulas, formatting, comments;
//   2. a change edited since is refused, and the document is not touched;
//   3. with nothing written since, rejecting all still gives the snapshot;
//   4. at random: no later word is ever lost, a rejected change reads as back,
//      and the document before the rejection reads as open again (undo).
import { register } from 'node:module';
register('./lib/ts-resolve-hooks.mjs', import.meta.url);
const { openSession, reject, accept, isDone, stateOf } = await import('../type/src/redlinelive.ts');
const { emptyDoc, spliceText } = await import('../type/src/model.ts');
const { normalize } = await import('../type/src/mark-ranges.ts');
import type { Block, TypeDoc } from '../type/src/model.ts';
import type { Change } from '../type/src/redline.ts';

let checks = 0, failures = 0;
const ok = (c: boolean, m: string, got?: unknown) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}${got === undefined ? '' : ` — ${JSON.stringify(got)}`}`); } else console.log(`  ok    ${m}`); };
const H = (s: string) => console.log(`\n=== ${s} ===`);
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const P = (id: string, text: string, more: Partial<Block> = {}): Block => ({ id, kind: 'para', text, ...more });
const docOf = (body: Block[], more: Partial<TypeDoc> = {}): TypeDoc => ({ ...emptyDoc(), body: copy(body), ...copy(more) });
const at = (d: TypeDoc, id: string) => d.body.find(b => b.id === id)!;
const texts = (d: TypeDoc) => d.body.map(b => b.text);

/** Snapshot `base`, edit to `seen`, open the review; then edit with `later` and decide. */
function review(base: Block[], edit: (d: TypeDoc) => void, later: (d: TypeDoc) => void = () => {}, more: Partial<TypeDoc> = {}) {
  const d = docOf(base, more);
  edit(d);
  const s = openSession(d, copy(base), 'me');
  later(d);
  const of = (kind: Change['kind'], id?: string) => s.set.changes.find(c => c.kind === kind && (!id || ('blockId' in c && c.blockId === id)))!;
  return { d, s, of, no: (...c: Change[]) => reject(s, c, d), state: (c: Change) => stateOf(s, c, d) };
}
const type = (d: TypeDoc, id: string, where: number | string, text: string, removed = 0) => {
  const i = d.body.findIndex(b => b.id === id), b = d.body[i];
  d.body[i] = spliceText(b, typeof where === 'number' ? where : b.text.indexOf(where), removed, text);
};
const LONG = 'The parties agree that payment is due within 30 days of the invoice, and that either party may end this agreement on notice.';

H('words written since stay');
{
  const base = [P('a', LONG), P('b', 'Second paragraph, untouched.'), P('c', 'Third paragraph.')];
  const edit = (d: TypeDoc) => { type(d, 'a', '30 days', 'sixty days', 7); type(d, 'c', 0, 'EDIT-ONE '); };
  const later = (d: TypeDoc) => { type(d, 'b', 0, 'LATER '); type(d, 'a', 0, 'BEFORE '); type(d, 'a', 'on notice', 'AFTER '); };
  let r = review(base, edit, later);
  const before = JSON.stringify(r.d);
  ok(r.state(r.of('text', 'a')) === 'open' && JSON.stringify(r.d) === before, 'reading the state of a change changes nothing');
  r.no(r.of('text', 'a'));
  ok(at(r.d, 'a').text === 'BEFORE ' + LONG.replace('on notice', 'AFTER on notice'), 'rejecting one change in a paragraph keeps what was typed before and after it', at(r.d, 'a').text);
  ok(at(r.d, 'b').text.startsWith('LATER ') && at(r.d, 'c').text.startsWith('EDIT-ONE '), 'and other paragraphs, and other changes, are left alone');
  ok(r.state(r.of('text', 'a')) === 'back' && r.state(r.of('text', 'c')) === 'open', 'the rejected change reads as back, the other as open');
  r.no(...r.s.set.changes);
  ok(at(r.d, 'c').text === 'Third paragraph.' && at(r.d, 'b').text.startsWith('LATER '), 'rejecting all takes back the rest, and nothing since');

  r = review([P('a', 'one two three')], d => type(d, 'a', 'two ', '', 4), d => { type(d, 'a', 13 - 4, ' four'); type(d, 'a', 0, 'zero '); });
  r.no(r.of('text'));
  ok(at(r.d, 'a').text === 'zero one two three four', 'deleted words go back between the words they were between', at(r.d, 'a').text);
  ok(isDone(r.s, r.of('text'), r.d) && r.no(r.of('text')) === 0 && at(r.d, 'a').text === 'zero one two three four', 'and never twice');
}

H('accepting');
{
  const r = review([P('a', LONG), P('b', 'b')], d => { type(d, 'a', '30 days', 'sixty days', 7); type(d, 'b', 1, ' more'); }, d => type(d, 'b', 4, 'ist'));
  const was = JSON.stringify(r.d);
  ok(accept(r.s, r.s.set.changes, r.d) === 1 && JSON.stringify(r.d) === was, 'accepting changes nothing in the document, and says what it could not accept');
  ok(isDone(r.s, r.of('text', 'a'), r.d) && !isDone(r.s, r.of('text', 'b'), r.d), 'only the change that is still as it was read is accepted');
}

H('a change edited since is refused');
{
  const base = [P('a', LONG), P('gone', 'This goes.')];
  const refuse = (what: string, r: ReturnType<typeof review>, c: Change) => {
    const was = JSON.stringify(r.d);
    ok(r.state(c) === 'changed' && r.no(c) === 1 && JSON.stringify(r.d) === was, what, texts(r.d));
  };
  const sixty = (d: TypeDoc) => type(d, 'a', '30 days', 'sixty working days', 7);
  let r = review(base, sixty, d => type(d, 'a', 'working', 'full '));
  refuse('words typed inside it', r, r.of('text'));
  r = review(base, sixty, d => { at(d, 'a').marks = [{ t: 'b', from: LONG.indexOf('30'), to: LONG.indexOf('30') + 5 }]; });
  refuse('its words made bold', r, r.of('text'));
  r = review(base, sixty, d => { at(d, 'a').notes = [{ id: 'n', at: LONG.indexOf('30') + 5 }]; d.footnotes.n = 'new'; });
  refuse('a footnote put in it', r, r.of('text'));
  r = review(base, sixty, d => { d.body.shift(); });
  refuse('its paragraph deleted', r, r.of('text'));
  const add = (d: TypeDoc) => { d.body.splice(1, 0, P('new', 'A new paragraph.')); };
  r = review(base, add, d => type(d, 'new', 2, 'much longer '));
  refuse('a new paragraph gone on with', r, r.of('block-ins'));
  r = review(base, add, d => { at(d, 'new').align = 'center'; });
  refuse('a new paragraph centred', r, r.of('block-ins'));
  r = review(base, d => { d.body.splice(1, 0, P('new', 'A new paragraph.', { notes: [{ id: 'n', at: 3 }] })); d.footnotes.n = 'one'; }, d => { d.footnotes.n = 'one, and more'; });
  refuse('a new paragraph whose footnote was edited', r, r.of('block-ins'));
  r = review([P('a', 'a'), P('b', 'b'), P('c', 'c')], d => { d.body.reverse(); }, d => { d.body.push(d.body.shift()!); });
  refuse('an order moved again', r, r.of('reorder'));
  r = review([P('a', 'make this bold')], d => { at(d, 'a').marks = [{ t: 'b', from: 0, to: 14 }]; }, d => { at(d, 'a').marks = [{ t: 'b', from: 0, to: 9 }]; });
  refuse('formatting partly taken off', r, r.of('format'));
  r = review([...base, P('z', 'end')], d => { sixty(d); type(d, 'z', 0, 'the '); }, d => type(d, 'a', 'working', 'full '));
  ok(r.no(...r.s.set.changes) === 1 && at(r.d, 'z').text === 'end' && at(r.d, 'a').text.includes('sixty full working days'), 'rejecting all does the others and says how many it left');
}

H('blocks');
{
  const base = [P('a', 'A'), P('b', 'B'), P('c', 'C'), P('d', 'D')];
  let r = review(base, d => { d.body.splice(1, 2); }, d => { type(d, 'a', 1, '!'); d.body.splice(1, 0, P('n', 'NEW')); });
  r.no(r.of('block-del', 'c')); r.no(r.of('block-del', 'b'));
  ok(texts(r.d).join() === 'A!,B,C,NEW,D', 'deleted paragraphs go back in their order, and what is new stays', texts(r.d));
  r = review(base, d => { d.body.splice(2, 0, P('n', 'N1')); }, d => { d.body.splice(3, 0, P('m', 'LATER')); d.body.shift(); });
  r.no(...r.s.set.changes);
  ok(texts(r.d).join() === 'B,LATER,C,D', 'an insertion comes out; a paragraph added since and one deleted since are as they were left', texts(r.d));
  r = review(base, d => { d.body.push(d.body.shift()!); }, d => { d.body.splice(2, 0, P('n', 'NEW')); type(d, 'b', 1, '!'); });
  r.no(r.of('reorder'));
  ok(texts(r.d).join() === 'A,B!,C,NEW,D', 'the order goes back, and a new paragraph stays behind the one it follows', texts(r.d));
  r = review(base, d => { d.body.splice(0, 4, P('x', 'X')); });
  r.no(r.of('block-ins'));
  ok(r.d.body.length === 1 && r.d.body[0].text === '', 'a document is never left with nothing to type in');
  r = review([P('a', 'text here')], d => type(d, 'a', 0, 'more '), d => { Object.assign(at(d, 'a'), { kind: 'h2', align: 'center' }); });
  r.no(r.of('text'));
  ok(at(r.d, 'a').kind === 'h2' && at(r.d, 'a').align === 'center' && at(r.d, 'a').text === 'text here', 'a kind and an alignment set since stay');
  r = review([P('a', 'text here')], d => { type(d, 'a', 0, 'more '); at(d, 'a').kind = 'h3'; });
  r.no(...r.s.set.changes);
  ok(at(r.d, 'a').kind === 'h3', 'and one set before the review, which it does not list, is not taken back unasked');
}

H('formatting, markers, formulas and comments');
{
  let r = review([P('a', LONG, { marks: [{ t: 'b', from: LONG.indexOf('30'), to: LONG.indexOf('30') + 7 }], notes: [{ id: 'n1', at: LONG.indexOf('30') + 7 }], cites: [{ at: 11, keys: ['k'] }] })],
    d => type(d, 'a', '30 days', 'some time', 7), d => { at(d, 'a').notes!.push({ id: 'n2', at: at(d, 'a').text.length }); d.footnotes.n2 = 'two'; type(d, 'a', 0, 'So: '); }, { footnotes: { n1: 'one' } });
  at(r.d, 'a').marks = normalize([...(at(r.d, 'a').marks ?? []), { t: 'i', from: 0, to: 3 }], 999);
  r.no(r.of('text'));
  const a = at(r.d, 'a'), k = a.text.indexOf('30 days');
  ok(a.text === 'So: ' + LONG && JSON.stringify(a.marks) === JSON.stringify([{ t: 'i', from: 0, to: 3 }, { t: 'b', from: k, to: k + 7 }]), 'words come back with their formatting; formatting put on since stays', a.marks);
  ok(JSON.stringify(a.notes) === JSON.stringify([{ id: 'n1', at: k + 7 }, { id: 'n2', at: a.text.length }]) && a.cites?.[0].at === 15, 'every marker is where it belongs, the new one too', [a.notes, a.cites]);

  r = review([P('a', 'one two three', { notes: [{ id: 'n1', at: 7 }] })], d => type(d, 'a', 3, '', 5), d => type(d, 'a', 0, 'x '), { footnotes: { n1: 'one' } });
  r.no(r.of('text'));
  ok(at(r.d, 'a').text === 'x one two three' && at(r.d, 'a').notes?.[0].at === 9, 'a footnote deleted with its words comes back with them', at(r.d, 'a'));

  const F = 'so a + b = c holds';
  r = review([P('f', F, { marks: [{ t: 'math', from: 3, to: 12 }] })], d => { at(d, 'f').text = 'so a + z = c holds'; }, d => type(d, 'f', 18, ' always'));
  r.no(r.of('text'));
  ok(at(r.d, 'f').text === F + ' always' && JSON.stringify(at(r.d, 'f').marks) === '[{"t":"math","from":3,"to":12}]', 'a formula edited in the middle is one formula again', at(r.d, 'f'));
  r = review([P('f', F, { marks: [{ t: 'math', from: 3, to: 12 }] })], d => type(d, 'f', 'b =', 'y - ') );
  at(r.d, 'f').marks = [{ t: 'math', from: 3, to: 16 }];
  r.s.seen[0].marks = [{ t: 'math', from: 3, to: 16 }];
  r.no(r.of('text'));
  ok(JSON.stringify(at(r.d, 'f').marks) === '[{"t":"math","from":3,"to":12}]', 'and so is one something was added to', at(r.d, 'f'));

  r = review([P('a', 'make this bold')], d => { at(d, 'a').marks = [{ t: 'b', from: 5, to: 9 }]; }, d => { type(d, 'a', 0, 'please '); at(d, 'a').marks!.push({ t: 'i', from: 0, to: 6 }); });
  r.no(r.of('format'));
  ok(at(r.d, 'a').text === 'please make this bold' && JSON.stringify(at(r.d, 'a').marks) === '[{"t":"i","from":0,"to":6}]', 'rejecting bold takes off that bold only, in text that has moved', at(r.d, 'a'));
  r = review([P('a', 'make this bold', { marks: [{ t: 'b', from: 5, to: 9 }] })], d => { delete at(d, 'a').marks; }, d => type(d, 'a', 0, 'please '));
  r.no(r.of('format'));
  ok(JSON.stringify(at(r.d, 'a').marks) === '[{"t":"b","from":12,"to":16}]', 'and rejecting its removal puts it back on the same word', at(r.d, 'a'));

  const thread = (id: string, block: string, from: number, to: number, quote: string) => ({ id, block, from, to, quote, messages: [{ id: 'm' + id, author: 'x', at: '2026-01-01', text: 'hm' }] });
  r = review([P('a', LONG)], d => { type(d, 'a', 0, 'Now: '); d.body.push(P('n', 'New one.')); },
    d => { const q = 'invoice', i = at(d, 'a').text.indexOf(q); d.comments = { c1: thread('c1', 'a', i, i + 7, q), c2: thread('c2', 'n', 0, 3, 'New') }; });
  r.no(...r.s.set.changes);
  const c1 = r.d.comments!.c1, c2 = r.d.comments!.c2;
  ok(at(r.d, 'a').text.slice(c1.from, c1.to) === 'invoice', 'a comment made since is still on its words');
  ok(!!c2 && c2.orphan === true && c2.messages.length === 1, 'one on a paragraph that is taken out is detached, not lost', c2);
}

H('at random');
{
  let seed = 7; const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const W = 'the of and to in a is that for it as was with be by on not he his but at are this have from'.split(' ');
  const prose = (n: number) => Array.from({ length: n }, () => W[rnd(W.length)]).join(' ');
  let uid = 0;
  const mark = (d: TypeDoc) => { const b = d.body[rnd(d.body.length)], i = rnd(b.text.length + 1), e = i + rnd(b.text.length + 1 - i); b.marks = normalize([...(b.marks ?? []), { t: (['b', 'i', 'u'] as const)[rnd(3)], from: i, to: e }], b.text.length); if (!b.marks.length) delete b.marks; };
  const edit = (d: TypeDoc, word: () => string) => {
    const b = d.body[rnd(d.body.length)];
    const spot = () => { const s = [0, ...[...b.text.matchAll(/ /g)].map(m => m.index! + 1)]; return s[rnd(s.length)]; };
    switch (rnd(9)) {
      case 0: case 1: case 2: type(d, b.id, spot(), word() + ' '); break;
      case 3: { const i = spot(), e = b.text.indexOf(' ', i); if (e > 0 && !/[NL]\d/.test(b.text.slice(i, e))) type(d, b.id, i, '', e - i + 1); break; }
      case 4: d.body.splice(rnd(d.body.length + 1), 0, P(`p${uid++}`, prose(6) + ' ' + word())); break;
      case 5: if (d.body.length > 2 && !/L\d/.test(b.text)) d.body.splice(d.body.indexOf(b), 1); break;
      case 6: d.body.splice(rnd(d.body.length), 0, d.body.splice(d.body.indexOf(b), 1)[0]); break;
      case 7: mark(d); break;
      case 8: b.text = b.text.trim(); { const i = b.text.length; type(d, b.id, i, ' ' + word()); } break;
    }
    if (d.body.some(x => x.marks)) for (const x of d.body) if (x.marks) { x.marks = normalize(x.marks, x.text.length); if (!x.marks.length) delete x.marks; }
  };
  // Formatting is listed only where the words are the same (redline.ts), and what is not listed is not taken back.
  const norm = (body: Block[], as: Block[]) => JSON.stringify(body.map(b => ({ id: b.id, text: b.text, marks: as.find(x => x.id === b.id)?.text === b.text && normalize(b.marks ?? [], b.text.length) })));
  let exact = 0, lost = 0, notBack = 0, notOpen = 0, touched = 0, open = 0, stuck = 0, undecided = 0, n = 0;
  for (let run = 0; run < +(process.env.RUNS || 1500); run++) {
    const base = Array.from({ length: 2 + rnd(6) }, () => P(`p${uid++}`, prose(5 + rnd(40))));
    const d = docOf(base);
    for (let i = rnd(3); i--;) mark(d);
    const from = copy(d.body);
    for (let i = 1 + rnd(6); i--;) edit(d, () => `N${uid++}`);
    const s = openSession(d, from, 'me');
    // 3. nothing since
    const same = copy(d); const left = reject(s, s.set.changes, same);
    if (left || norm(same.body, d.body) !== norm(from, d.body)) { exact++; if (process.env.DEBUG) console.log('EXACT', left, norm(same.body, d.body), norm(from, d.body), s.set.changes); }
    // 4. later edits, each a word of its own
    const words: string[] = [];
    for (let i = 1 + rnd(5); i--;) edit(d, () => { const w = `L${uid++}`; words.push(w); return w; });
    const here = () => new Set(d.body.flatMap(b => b.text.split(/\s+/)));
    const had = words.filter(w => here().has(w));
    for (const c of [...s.set.changes].sort(() => rnd(3) - 1)) {
      n++;
      const st = stateOf(s, c, d), was = JSON.stringify(d), prev = copy(d);
      const l = reject(s, [c], d);
      if (st === 'open') { open++; if (!isDone(s, c, d)) notBack++; if (isDone(s, c, prev)) notOpen++; if (stateOf(s, c, prev) !== 'open') notOpen++; }
      else { if (JSON.stringify(d) !== was) touched++; if (st === 'changed') { stuck++; if (l !== 1) undecided++; } }
      const h = here(); if (had.some(w => !h.has(w))) { lost++; if (process.env.DEBUG) console.log(c, prev.body.map(b => b.text), texts(d)); }
      if (st === 'open' && !isDone(s, c, d) && process.env.DEBUG) console.log('NOTBACK', c, from.find(b => 'blockId' in c && b.id === c.blockId)?.text, '\nPREV', prev.body.find(b => 'blockId' in c && b.id === c.blockId)?.text, '\nNOW', d.body.find(b => 'blockId' in c && b.id === c.blockId)?.text);
    }
  }
  ok(exact === 0, `rejecting everything with nothing written since gives the snapshot (${process.env.RUNS || 1500} documents, ${exact} wrong)`);
  ok(lost === 0, `no word written since is ever lost (${n} decisions, ${lost} lost one)`);
  ok(touched === 0 && undecided === 0, `a refused decision changes nothing (${stuck} refused, ${touched} changed something)`);
  ok(notOpen === 0 && notBack === 0, `a rejected change is done, and open again in the document before it (${open} rejected, ${notBack} not done, ${notOpen} not open)`);
  ok(open > stuck, `most decisions still apply (${open} did, ${stuck} did not)`);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
