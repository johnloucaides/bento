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
//      and the document before the rejection reads as open again (undo);
//   5. a table keeps full rows and columns, whatever is decided and in whatever
//      order, and nothing is put back in the middle of one;
//      and no decision reverses another that was accepted;
//   6. a change that nobody decided is never shown as decided unless what the
//      snapshot had there is there.
// The random parts for 5 and 6 are checked against a model of their own: rows
// and columns with names, and words that each occur once.
import { register } from 'node:module';
register('./lib/ts-resolve-hooks.mjs', import.meta.url);
const { openSession, reject, accept, isDone, stateOf, oneBlock } = await import('../type/src/redlinelive.ts');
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

const C = (id: string, cols: number, head = false): Block => ({ id, kind: 'cell', text: id, cell: { table: 't', cols, ...(head ? { head: true } : {}) } });
/** a table of these rows ('a1 b1/a2 b2'), its first one a header */
const T = (rows: string): Block[] => rows.split('/').flatMap((r, i, all) => r.split(' ').map(id => C(id, all[0].split(' ').length, i === 0)));
/** the table as it is drawn: rows, or what is wrong with it */
const drawn = (body: Block[], table = 't'): string => {
  const cells = body.filter(b => b.cell?.table === table), at = body.indexOf(cells[0]), cols = cells[0]?.cell!.cols;
  if (!cells.length) return '';
  if (cells.some((c, i) => body[at + i] !== c)) return 'IN PIECES ' + body.map(b => b.text).join(' ');
  if (cells.some(c => c.cell!.cols !== cols) || cells.length % cols) return 'NOT FULL ' + cells.map(c => `${c.text}:${c.cell!.cols}`).join(' ');
  return Array.from({ length: cells.length / cols }, (_, r) => cells.slice(r * cols, (r + 1) * cols).map(c => (c.text || '-') + (c.cell!.head ? '*' : '')).join(' ')).join('/');
};
const setTable = (d: TypeDoc, rows: string) => {
  const at = d.body.findIndex(b => b.cell), was = new Map(d.body.map(b => [b.id, b]));
  const n = d.body.filter(b => b.cell).length;
  d.body.splice(at, n, ...T(rows).map(c => ({ ...(was.get(c.id) ?? c), cell: c.cell })));
};

H('tables');
{
  const base = [P('p', 'P'), ...T('a1 b1/a2 b2/a3 b3'), P('q', 'Q'), P('z', 'Z')];
  const all = (what: string, edit: (d: TypeDoc) => void, b = base) => {
    const r = review(b, edit);
    ok(r.no(...r.s.set.changes) === 0 && JSON.stringify(r.d.body) === JSON.stringify(b), `reject all after ${what} gives the snapshot's table`, drawn(r.d.body));
  };
  all('Add column', d => setTable(d, 'a1 b1 n1/a2 b2 n2/a3 b3 n3'));
  all('Add row', d => setTable(d, 'a1 b1/a2 b2/a3 b3/n1 n2'));
  all('both', d => setTable(d, 'a1 b1 n1/a2 b2 n2/a3 b3 n3/m1 m2 m3'));
  all('a column taken out', d => setTable(d, 'b1/b2/b3'));
  all('a row and a column taken out, another of each put in', d => setTable(d, 'n1 b1/n3 b3/m1 m2'));
  all('its first row taken out', d => setTable(d, 'a2 b2/a3 b3'));
  all('the header row turned off, with a row added', d => { setTable(d, 'a1 b1/a2 b2/a3 b3/n1 n2'); for (const c of d.body) if (c.cell) delete c.cell.head; });
  all('the header row turned off, with words elsewhere', d => { type(d, 'q', 1, ' more'); type(d, 'a1', 2, ' more'); for (const c of d.body) if (c.cell) delete c.cell.head; });
  all('the table deleted', d => { d.body.splice(1, 6); });
  all('the table deleted with what is around it', d => { d.body.splice(0, 7, P('n', 'N')); });
  all('a table put in', d => { d.body.splice(1, 0, ...T('x1 y1/x2 y2').map(c => ({ ...c, cell: { ...c.cell!, table: 'u' } }))); });
  all('the table moved, with a column added', d => { setTable(d, 'a1 b1 n1/a2 b2 n2/a3 b3 n3'); d.body.push(d.body.shift()!); });
  all('its rows put in another order, with a column added', d => setTable(d, 'a1 b1 n1/a3 b3 n3/a2 b2 n2'));

  let r = review(base, d => setTable(d, 'a1 b1 n1/a2 b2 n2/a3 b3 n3'));
  r.no(r.of('block-ins', 'n2'));
  ok(drawn(r.d.body) === 'a1* b1*/a2 b2/a3 b3' && r.s.set.changes.every(c => isDone(r.s, c, r.d)), 'rejecting one cell of a new column takes out the column, and its other cells are decided with it', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1 b1/n1 n2/a2 b2/a3 b3'), d => setTable(d, 'a1 b1 L1/n1 n2 L2/a2 b2 L3/a3 b3 L4'));
  for (const c of r.d.body) if (c.id === 'L2') c.text = '';
  r.no(r.of('block-ins', 'n1'));
  ok(drawn(r.d.body) === 'a1* b1* L1*/a2 b2 L3/a3 b3 L4', 'a new row goes out of a table that has got a column since', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1 b1/a3 b3'), d => setTable(d, 'a1 L1 b1/a3 L3 b3/L4 L5 L6'));
  r.no(r.of('block-del', 'b2'));
  ok(drawn(r.d.body) === 'a1* L1* b1*/a2 - b2/a3 L3 b3/L4 L5 L6', 'a deleted row goes back into one that has got a column and a row since, with an empty cell', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1/a3'), d => setTable(d, 'a1/L1/a3'));
  r.no(r.of('block-del', 'b2'));
  ok(drawn(r.d.body) === 'a1* b1*/a2 b2/L1 -/a3 b3', 'a cell whose row and column have both gone brings both back', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1 b1 n1/a2 b2 n2/a3 b3 n3'), d => type(d, 'n2', 2, ' LATER'));
  const was = JSON.stringify(r.d);
  ok(r.no(...r.s.set.changes) === 3 && JSON.stringify(r.d) === was, 'a new column with something written in it since is refused whole', drawn(r.d.body));

  // one cell of a row accepted, the other rejected
  const milk = (d: TypeDoc) => { setTable(d, 'a1 b1/a2 b2/a3 b3/n1 n2'); type(d, 'n1', 0, 'Milk ', 2); type(d, 'n2', 0, '4 ', 2); at(d, 'n2').marks = [{ t: 'b', from: 0, to: 1 }]; at(d, 'n2').notes = [{ id: 'f', at: 1 }]; d.footnotes.f = 'four'; };
  const yes = (r: ReturnType<typeof review>, ...c: Change[]) => accept(r.s, c, r.d);
  r = review(base, milk);
  yes(r, r.of('block-ins', 'n1')); r.no(r.of('block-ins', 'n2'));
  ok(drawn(r.d.body) === 'a1* b1*/a2 b2/a3 b3/Milk  -' && !at(r.d, 'n2').marks && !at(r.d, 'n2').notes, 'a rejected cell beside an accepted one is emptied, and the row stays', drawn(r.d.body));
  ok(r.s.set.changes.every(c => isDone(r.s, c, r.d)), 'both are decided');
  type(r.d, 'n2', 0, 'new');
  ok(isDone(r.s, r.of('block-ins', 'n2'), r.d), 'and stay so when something is written there');
  r = review(base, milk);
  r.no(r.of('block-ins', 'n2'));
  ok(drawn(r.d.body) === 'a1* b1*/a2 b2/a3 b3' && !r.s.accepted.size, 'rejected first, the row goes, and nothing says that the other was accepted', drawn(r.d.body));
  ok(yes(r, r.of('block-ins', 'n1')) === 0 && !r.s.accepted.size, 'nor can it be accepted then');
  r = review(base, milk);
  yes(r, r.of('block-ins', 'n1'));
  const full = copy(r.d);
  r.no(r.of('block-ins', 'n2'));
  ok(isDone(r.s, r.of('block-ins', 'n2'), r.d) && !isDone(r.s, r.of('block-ins', 'n2'), full), 'undone, the emptied cell is to be decided again');
  r = review(base, d => { setTable(d, 'a1 b1/a2 b2/a3 b3/n1 n2'); at(d, 'n2').text = ''; });
  yes(r, r.of('block-ins', 'n1')); r.no(r.of('block-ins', 'n2'));
  ok(drawn(r.d.body).endsWith('/n1 -') && isDone(r.s, r.of('block-ins', 'n2'), r.d), 'an empty cell beside an accepted one can be rejected too');
  r = review(base, d => setTable(d, 'a1 b1/a3 b3'));
  yes(r, r.of('block-del', 'a2')); r.no(r.of('block-del', 'b2'));
  ok(drawn(r.d.body) === 'a1* b1*/- b2/a3 b3', 'a deleted cell comes back without the one beside it whose deletion was accepted', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1/a2/a3'));
  yes(r, r.of('block-del', 'b1'), r.of('block-del', 'b3')); r.no(r.of('block-del', 'b2'));
  ok(drawn(r.d.body) === 'a1* -*/a2 b2/a3 -', 'in a column too', drawn(r.d.body));
  r = review(base, d => setTable(d, 'a1 b1/a3 b3'));
  r.no(r.of('block-del', 'b2'));
  ok(drawn(r.d.body) === 'a1* b1*/a2 b2/a3 b3' && !r.s.accepted.size, 'rejected first, the row comes back whole', drawn(r.d.body));

  // the header row
  const off = (d: TypeDoc) => { for (const c of d.body) if (c.cell) delete c.cell.head; };
  const headed = (d: TypeDoc) => !!at(d, 'a1').cell!.head;
  r = review(base, d => { off(d); type(d, 'p', 1, ' more'); type(d, 'q', 1, ' more'); });
  ok(oneBlock(r.s, [r.of('text', 'p')], r.d) === 'p', 'a Reject that leaves the header row alone is a step of its own paragraph');
  yes(r, r.of('text', 'p'));
  ok(oneBlock(r.s, [r.of('text', 'q')], r.d) === 'q', 'also as the last one, when another was accepted');
  r.no(r.of('text', 'q'));
  ok(!headed(r.d) && !r.s.set.changes.some(c => !isDone(r.s, c, r.d)), 'and with one accepted, a header row nobody decided on stays as it is');
  r = review(base, d => { off(d); type(d, 'p', 1, ' more'); type(d, 'q', 1, ' more'); });
  r.no(r.of('text', 'p'));
  ok(!headed(r.d) && oneBlock(r.s, [r.of('text', 'q')], r.d) === null, 'it goes back with the last of all, and that is a step of the document');
  r.no(r.of('text', 'q'));
  ok(JSON.stringify(r.d.body) === JSON.stringify(base), 'when all have been rejected');
  r = review(base, d => { off(d); type(d, 'a2', 2, ' more'); type(d, 'b2', 2, ' more'); type(d, 'q', 1, ' more'); });
  yes(r, r.of('text', 'a2')); r.no(r.of('text', 'b2'), r.of('text', 'q'));
  ok(!headed(r.d), 'one accepted in the table: its header row stays as it is');
  r = review(base, d => { off(d); type(d, 'a2', 2, ' more'); type(d, 'q', 1, ' more'); });
  r.no(r.of('text', 'q'));
  ok(!headed(r.d), 'a Reject elsewhere does not turn it back');
  r.no(r.of('text', 'a2'));
  ok(headed(r.d), 'that of the last change in the table does');

  // what is put back beside a table or a list
  r = review(base, d => { d.body.splice(7, 1); setTable(d, 'a1 b1/a2 b2/a3 b3/n1 n2'); });
  r.no(r.of('block-del', 'q'));
  ok(texts(r.d).join(' ') === 'P a1 b1 a2 b2 a3 b3 n1 n2 Q Z', 'a paragraph goes back behind the row that the table has got, not into the table', texts(r.d));
  const li = (id: string): Block => ({ id, kind: 'ol', text: id });
  r = review([li('l1'), li('l2'), P('q', 'Q'), P('z', 'Z')], d => { d.body.splice(2, 1, li('n1'), li('n2')); });
  r.no(r.of('block-del', 'q'));
  ok(texts(r.d).join(' ') === 'l1 l2 n1 n2 Q Z', 'and behind the items that a list has got', texts(r.d));
  r = review([li('l1'), P('q', 'Q'), li('l2')], d => { d.body.splice(1, 1); });
  r.no(r.of('block-del', 'q'));
  ok(texts(r.d).join(' ') === 'l1 Q l2', 'but between two lists that it stood between', texts(r.d));
}

H('undecided is not decided');
{
  let r = review([P('a', 'The rent is due monthly.')], d => type(d, 'a', 4, 'full rent payable ', 5), d => type(d, 'a', 'payable', 'now '));
  ok(r.state(r.of('text')) === 'changed' && !isDone(r.s, r.of('text'), r.d), 'a word typed inside an addition does not decide it', r.of('text'));
  r = review([P('a', 'one two three')], d => type(d, 'a', 4, 'big fat '));
  const c = r.of('text'), before = copy(r.d);
  r.no(c);
  const after = copy(r.d);
  ok(isDone(r.s, c, after) && !isDone(r.s, c, before), 'rejected, then undone: to be decided again');
  type(before, 'a', 8, 'very ');
  ok(!isDone(r.s, c, before), 'and still so when its words are edited after the undo', texts(before));
  ok(isDone(r.s, c, after), 'redone, it is decided');
  type(after, 'a', 4, 'new ');
  ok(isDone(r.s, c, after), 'and stays decided when something is typed there after that');
  for (const [a, b, l, want] of [
    ['Alpha beta one two three four gamma delta epsilon zeta', 'Alpha beta gamma delta epsilon zeta', 'Alpha new beta other epsilon more zeta', 'Alpha new beta one two three four other epsilon more zeta'],
    ['a b one two c d', 'a b c d', 'a x b y d', 'a x b one two y d'],
  ]) {
    r = review([P('a', a)], d => { at(d, 'a').text = b; }, d => { at(d, 'a').text = l; });
    r.no(r.of('text'));
    ok(at(r.d, 'a').text === want, 'deleted words go back behind the word they followed', at(r.d, 'a').text);
  }
}

H('a long document');
{
  // what the panel asks after every key; it lined up every paragraph again: 10 s here
  let n = 0;
  const base = Array.from({ length: 20 }, (_, i) => P(`p${i}`, Array.from({ length: 2000 }, () => `w${(n = (n * 7919 + 13) % 4001) % 500}`).join(' ')));
  const spread = (t: string, w: string) => { const x = t.split(' '); for (const at of [30, 700, 1400, 1900]) x.splice(at, 0, w + at); return x.join(' '); };
  const r = review(base, d => { for (const b of d.body) b.text = spread(b.text, 'NEW'); }, d => { for (const b of d.body) b.text = spread(b.text, 'LATER'); });
  const ask = () => r.s.set.changes.filter(c => isDone(r.s, c, r.d)).length;
  ask();
  type(r.d, 'p3', 0, 'x ');
  const t = performance.now(), done = ask(), ms = performance.now() - t;
  ok(done === 0 && ms < 1500, `a key in 40,000 words under review takes no time (${ms < 1500 ? 'under 1.5 s' : `${Math.round(ms)} ms`})`);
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

H('tables at random');
{
  let seed = 11; const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const runs = +(process.env.RUNS || 1500);
  let name = 0, broken = 0, notSame = 0, wrong = 0, lied = 0, n = 0, refused = 0;
  /** the model: names of rows and columns in order; a cell is `row|column`, and remembers what was typed in it */
  interface M { rows: string[]; cols: string[]; typed: Set<string>; none: Set<string> }
  const cp = (m: M): M => ({ rows: [...m.rows], cols: [...m.cols], typed: new Set(m.typed), none: new Set(m.none) });
  const change = (m: M, later: boolean) => {
    const k = rnd(later ? 6 : 5), list = k % 2 ? m.cols : m.rows;
    if (k < 2) list.splice(rnd(list.length + 1), 0, `${k ? 'c' : 'r'}${name++}`);
    else if (k < 4) { if (list.length > 1) list.splice(rnd(list.length), 1); }
    else if (k === 5) m.typed.add(`${m.rows[rnd(m.rows.length)]}|${m.cols[rnd(m.cols.length)]}`);
  };
  const cellsOf = (m: M, head: boolean): Block[] => m.rows.flatMap((r, i) => m.cols.map((c): Block =>
    ({ id: `${r}|${c}`, kind: 'cell', text: `${r}|${c}${m.typed.has(`${r}|${c}`) ? ' TYPED' : ''}`, cell: { table: 't', cols: m.cols.length, ...(head && i === 0 ? { head: true } : {}) } })));
  const doc = (m: M, head: boolean, seen: number) => [P('before', 'before'), ...cellsOf(m, head), ...(seen % 2 ? [] : [P('after', 'after')]), P('end', 'end')];
  /** the names of the rows and columns, read off the cells; null when they do not make one full table */
  const read = (body: Block[]): { rows: string[]; cols: string[] } | null => {
    const cells = body.filter(b => b.cell), cols = cells[0]?.cell!.cols ?? 1, at = body.indexOf(cells[0]);
    if (cells.some((c, i) => body[at + i] !== c || c.cell!.cols !== cols || !!c.cell!.head !== (!!cells[0].cell!.head && i < cols)) || cells.length % cols) return null;
    const grid = Array.from({ length: cells.length / cols }, (_, r) => cells.slice(r * cols, (r + 1) * cols).map(c => (c.text && c.id.includes('|') ? c.id.split('|') : null)));
    const same = (l: Array<string | undefined>) => { const s = new Set(l.filter(x => x !== undefined)); return s.size <= 1 ? [...s][0] ?? '?' : null; };
    const rows = grid.map(l => same(l.map(c => c?.[0]))), cs = Array.from({ length: cells.length ? cols : 0 }, (_, c) => same(grid.map(l => l[c]?.[1])));
    return rows.includes(null) || cs.includes(null) ? null : { rows: rows as string[], cols: cs as string[] };
  };
  for (let run = 0; run < runs; run++) {
    const m0: M = { rows: Array.from({ length: 1 + rnd(4) }, () => `r${name++}`), cols: Array.from({ length: 1 + rnd(3) }, () => `c${name++}`), typed: new Set(), none: new Set() };
    const m1 = cp(m0), h0 = !!rnd(2), h1 = rnd(5) ? h0 : !h0, gone = rnd(4);
    for (let i = 1 + rnd(4); i--;) change(m1, false);
    const base = doc(m0, h0, 0), d = docOf(doc(m1, h1, gone)), s = openSession(d, copy(base), 'me');
    if (!s.set.changes.length) continue;
    // nothing since, all of them, and one by one in any order
    for (const one of [false, true]) {
      const x = copy(d), list = [...s.set.changes].sort(() => rnd(3) - 1), t = openSession(d, copy(base), 'me');
      if (one) for (const c of list) reject(t, [c], x); else reject(t, list, x);
      if (JSON.stringify(x.body) !== JSON.stringify(base)) { notSame++; if (process.env.DEBUG) console.log('NOT SAME', one, texts(docOf(base)), texts(d), texts(x)); }
    }
    // and with later work, one by one, beside the model
    const m = cp(m1);
    for (let i = rnd(4); i--;) change(m, true);
    // typed in, and deleted after that: gone
    for (const k of m.typed) { const [a, b] = k.split('|'); if (!m.rows.includes(a) || !m.cols.includes(b)) m.typed.delete(k); }
    d.body.splice(1, m1.rows.length * m1.cols.length, ...cellsOf(m, h1));
    const [R0, C0, R1, C1] = [m0.rows, m0.cols, m1.rows, m1.cols].map(l => new Set(l));
    for (const c of [...s.set.changes].sort(() => rnd(3) - 1)) {
      if (!('blockId' in c) || !c.blockId.includes('|')) continue;
      // no cell of the snapshot left in the table: nothing says which row is which
      if (m.rows.length && !d.body.some(b => b.cell && base.some(x => x.id === b.id))) break;
      n++;
      const [row, col] = c.blockId.split('|'), here = m.rows.includes(row) && m.cols.includes(col) && !m.none.has(c.blockId);
      // a row (column) can go when it has nothing of the snapshot's and nothing was written in it since
      const free = (r: string[], k: string[]) => r.every(a => k.every(b => !(R0.has(a) && C0.has(b)) && !m.typed.has(`${a}|${b}`) && (m.none.has(`${a}|${b}`) || (R1.has(a) && C1.has(b)))));
      const done = isDone(s, c, d);
      let no = false;
      if (c.kind === 'block-ins' && here) {
        if (free([row], m.cols)) m.rows.splice(m.rows.indexOf(row), 1);
        else if (free(m.rows, [col])) m.cols.splice(m.cols.indexOf(col), 1);
        else no = true;
        if (done) lied++;
        if (!m.rows.length || !m.cols.length) { m.rows = []; m.cols = []; }
      } else if (c.kind === 'block-del' && !here) {
        if (done) lied++;
        if (!m.rows.length) { m.rows = [row]; m.cols = [...m0.cols]; }
        else if (m.rows.includes(row) && m.cols.includes(col)) no = true;
        else {
          const add = (list: string[], from: string[], x: string) => { let to = 0; for (const y of from.slice(0, from.indexOf(x))) if (list.includes(y)) to = list.indexOf(y) + 1; list.splice(to, 0, x); };
          const r2 = !m.rows.includes(row), c2 = !m.cols.includes(col);
          if (r2) { for (const k of m.cols) if (!C0.has(k)) m.none.add(`${row}|${k}`); add(m.rows, m0.rows, row); }
          if (c2) { for (const a of m.rows) if (!R0.has(a)) m.none.add(`${a}|${col}`); add(m.cols, m0.cols, col); }
        }
      } else if (!done) lied++;
      const left = reject(s, [c], d), got = read(d.body);
      if (no) refused++;
      if (left !== (no ? 1 : 0)) wrong++;
      const say = (x: { rows: string[]; cols: string[] }) => `${x.rows.join()} x ${x.cols.join()}`;
      if (!got) { broken++; break; }
      const hidden = (list: string[], g: string[]) => list.map((x, i) => (g[i] === '?' ? '?' : x));
      if (say(got) !== say({ rows: hidden(m.rows, got.rows), cols: hidden(m.cols, got.cols) })) { wrong++; if (process.env.DEBUG) console.log('WRONG', c.kind, c.blockId, say(got), '|', say(m)); break; }
      if ([...m.typed].some(k => { const [a, b] = k.split('|'); return m.rows.includes(a) && m.cols.includes(b) && !m.none.has(k) && !d.body.some(x => x.id === k && x.text.endsWith('TYPED')); })) { wrong++; break; }
    }
  }
  // accepts and rejects, at random
  let kept = 0, back = 0, cut = 0, claimed = 0, not = 0, stuck = 0, k = 0, reopened = 0;
  for (let run = 0; run < runs; run++) {
    const m0: M = { rows: Array.from({ length: 1 + rnd(4) }, () => `r${name++}`), cols: Array.from({ length: 1 + rnd(3) }, () => `c${name++}`), typed: new Set(), none: new Set() };
    const m1 = cp(m0);
    for (let i = 1 + rnd(4); i--;) change(m1, false);
    const base = doc(m0, true, 0), d = docOf(doc(m1, rnd(4) > 0, rnd(4))), later = rnd(3) === 0, s = openSession(d, copy(base), 'me');
    if (rnd(2)) for (const b of s.seen) if (b.cell && !base.some(x => x.id === b.id) && !rnd(3)) { b.text = ''; at(d, b.id).text = ''; }
    const yes = new Map<string, string>(), no = new Set<Change>(), typed = new Map<string, string>(), had = new Set(base.map(b => b.id));
    for (const c of [...s.set.changes].sort(() => rnd(3) - 1)) {
      if (!('blockId' in c)) continue;
      k++;
      if (later && !rnd(3)) { const b = d.body[rnd(d.body.length)]; if (!yes.has(b.id)) { b.text += ' TYPED'; typed.set(b.id, b.text); } }
      const live = () => d.body.find(b => b.id === c.blockId), was = live(), done = isDone(s, c, d);
      if (done !== (c.kind === 'block-ins' ? !was : !!was)) claimed++;
      if (done) continue;
      if (rnd(2)) { if (accept(s, [c], d) === 0) yes.set(c.blockId, JSON.stringify({ ...was, cell: 0 })); else if (!later) stuck++; }
      else {
        const prev = copy(d), left = reject(s, [c], d);
        if (left) { if (!later) stuck++; if (JSON.stringify(prev) !== JSON.stringify(d)) not++; }
        else {
          no.add(c);
          if (JSON.stringify(prev) !== JSON.stringify(d)) { if (isDone(s, c, prev)) reopened++; isDone(s, c, d); }
          for (const [id, text] of typed) if (!d.body.some(b => b.id === id && b.text === text)) not++;
        }
      }
      for (const x of s.set.changes) {
        if (!('blockId' in x)) continue;
        const b = d.body.find(b => b.id === x.blockId), ins = x.kind === 'block-ins', ok = yes.get(x.blockId);
        if (ok !== undefined && ins && JSON.stringify({ ...b, cell: 0 }) !== ok) kept++;
        if (ok !== undefined && !ins && b) back++;
        if (no.has(x) && (!isDone(s, x, d) || (ins ? !!b?.text && !typed.has(b.id) : !b))) not++;
        if (ok === undefined && !no.has(x) && isDone(s, x, d) !== (ins ? !b : !!b)) { claimed++; }
      }
      for (const b of m1.rows.flatMap(r => m1.cols.map(c => `${r}|${c}`))) if (had.has(b) && !d.body.some(x => x.id === b)) kept++;
      if (!read(d.body)) { cut++; break; }
    }
  }
  ok(kept === 0 && back === 0, `accepted and rejected at random, no accepted cell goes, and no accepted deletion comes back (${k} decisions, ${kept} and ${back} did)`);
  ok(cut === 0, `the table is full after each (${cut} were not)`);
  ok(claimed === 0, `nothing is shown as decided that nobody decided (${claimed} were)`);
  ok(not === 0 && stuck === 0 && reopened === 0, `a rejected cell is gone or empty, or back, until that is undone, and with nothing written since none is refused (${not}, ${reopened} and ${stuck} were not)`);
  ok(notSame === 0, `rejecting everything, at once or cell by cell, gives the snapshot's table (${runs} tables, ${notSame} wrong)`);
  ok(broken === 0, `the table is full after every decision (${n} decisions, ${broken} left it broken)`);
  ok(wrong === 0 && refused > 0, `and has the rows and columns that the model has, with what was typed since (${refused} refused, ${wrong} differ)`);
  ok(lied === 0, `a cell is shown as decided only when it is as in the snapshot (${lied} were not)`);
}

H('words at random, each of them once');
{
  let seed = 5; const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const runs = +(process.env.RUNS || 1500) * 2;
  let id = 0, n = 0, open = 0, misplaced = 0, lied = 0, undone = 0;
  const word = () => `w${id++}`;
  const edit = (t: string[]) => { const k = rnd(3), i = rnd(t.length + 1); if (k > 0 && t.length > 4) t.splice(Math.min(i, t.length - 1), 1 + rnd(4)); if (k < 2) t.splice(Math.min(i, t.length), 0, ...Array.from({ length: 1 + rnd(3) }, word)); };
  for (let run = 0; run < runs; run++) {
    const base = Array.from({ length: 6 + rnd(30) }, word), seen = [...base];
    for (let i = 1 + rnd(3); i--;) edit(seen);
    const live = [...seen];
    for (let i = rnd(4); i--;) edit(live);
    const mk = (t: string[]) => docOf([P('a', t.join(' '))]), s = openSession(mk(seen), mk(base).body, 'me');
    const split = (t: string) => t.split(' ').filter(Boolean);
    for (const c of s.set.changes) {
      if (c.kind !== 'text') continue;
      n++;
      const removed = split(c.removed), added = split(c.added), d = mk(live);
      // the snapshot's words there: all of them, and none that were added
      const asWas = removed.every(w => live.includes(w)) && !added.some(w => !removed.includes(w) && live.includes(w));
      if (isDone(s, c, d) && !asWas) { lied++; if (process.env.DEBUG) console.log('LIED', c, base.join(' '), '|', seen.join(' '), '|', live.join(' ')); }
      if (stateOf(s, c, d) !== 'open') continue;
      open++;
      const undo = copy(d);
      reject(s, [c], d);
      // it may be anywhere between what is left of the words before it and of those after it
      const from = added.length ? seen.indexOf(added[0]) : seen.indexOf(base[base.indexOf(removed[0]) - 1]) + 1;
      const rest = live.filter(w => !added.includes(w)), bef = new Set(seen.slice(0, from)), aft = new Set(seen.slice(from + added.length));
      let lo = 0, hi = rest.length;
      rest.forEach((w, i) => { if (bef.has(w)) lo = i + 1; });
      for (let i = rest.length; i--;) if (aft.has(rest[i])) hi = i;
      const got = split(at(d, 'a').text).join(' ');
      if (!Array.from({ length: hi - lo + 1 }, (_, i) => [...rest.slice(0, lo + i), ...removed, ...rest.slice(lo + i)].join(' ')).includes(got)) { misplaced++; if (process.env.DEBUG) console.log('MISPLACED', c, seen.join(' '), '|', live.join(' '), '|', got); }
      // undone, and its words edited after that
      const was = isDone(s, c, undo);
      if (added.length > 1) { type(undo, 'a', added[1], 'x '); }
      if (was || isDone(s, c, undo)) undone++;
    }
  }
  ok(misplaced === 0, `what goes back stands between the words it stood between (${open} rejected, ${misplaced} misplaced)`);
  ok(lied === 0, `an undecided change reads as decided only when the snapshot's words are there and the new ones are not (${n} asked, ${lied} wrong)`);
  ok(undone === 0, `an undone rejection is to be decided again, also when its words are edited then (${undone} were not)`);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
