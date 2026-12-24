#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// bento/type undo steps share what they have in common.  node scripts/test-type-undo-memory.ts
//
// A whole-document step (Enter, a join, a deletion across paragraphs) used to
// be a JSON copy of the document, pictures and all, and only the NUMBER of
// steps was limited. Thirty-five Enters in a 116 MB photo report ended the tab.
//
//   1. a structural edit costs what it changed, not the document again;
//   2. what steps really hold is limited in bytes, oldest first, and the newest
//      step can always be undone;
//   3. undo and redo give back exactly what they did: every state, over long
//      random sequences, and no step is changed by an edit made after it.
import { register } from 'node:module';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
register('./lib/ts-resolve-hooks.mjs', import.meta.url);
const { Store } = await import('../type/src/store.ts');
const { emptyDoc } = await import('../type/src/model.ts');
const { share, beyond } = await import('../type/src/undosnap.ts').catch(() => ({ share: null, beyond: null })) as typeof import('../type/src/undosnap.ts');
import type { Block, TypeDoc } from '../type/src/model.ts';

let checks = 0, failures = 0;
const ok = (c: boolean, m: string) => { checks++; if (!c) { failures++; console.log(`  FAIL  ${m}`); } else console.log(`  ok    ${m}`); };
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const heapMB = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1e6; };
const picture = (n: number, bytes: number) => 'data:image/png;base64,' + String(n).padStart(8, '0') + 'A'.repeat(bytes);
/** JSON.parse makes flat strings of its own, as opening a file does. */
const opened = (d: TypeDoc): TypeDoc => JSON.parse(JSON.stringify(d));

const photos = (n: number, bytes: number): TypeDoc => {
  const d = emptyDoc(); d.body = [];
  for (let i = 0; i < n; i++) d.body.push(
    { id: `p${i}`, kind: 'para', text: `Paragraph ${i} beside a picture.` },
    { id: `im${i}`, kind: 'image', text: '', image: { src: picture(i, bytes), w: 0.5 } });
  return opened(d);
};

console.log('\n1. splitting paragraphs in a photo report does not copy the photos');
{
  const s = new Store(photos(10, 1e6));
  const before = heapMB();
  for (let i = 0; i < 60; i++) s.commit(d => { d.body.splice(1, 0, { id: `n${i}`, kind: 'para', text: `new ${i}` }); });
  const grew = heapMB() - before;
  ok(grew < 20, `60 Enters in a 10 MB document cost ${grew.toFixed(1)} MB of undo (was about 600)`);
  ok(s.undoDepth === 60, `and all 60 can still be undone (${s.undoDepth})`);
  while (s.canUndo) s.undo();
  ok(s.doc.body.length === 20 && s.doc.body[1].image?.src.length === 1e6 + 30, 'back to the document as it was opened');
}

console.log('\n2. what the steps hold is limited, and the newest can always be undone');
{
  const s = new Store(photos(1, 1e6), 10e6);
  const swap = (n: number) => s.commit(d => { d.body = d.body.map(b => b.kind === 'image' ? { ...b, image: { src: picture(1000 + n, 1e6) } } : b); });
  const before = heapMB();
  for (let i = 0; i < 60; i++) swap(i);
  const grew = heapMB() - before;
  ok(s.undoDepth >= 8 && s.undoDepth <= 12, `60 different 1 MB pictures under a 10 MB limit leave ${s.undoDepth} steps`);
  ok(grew < 20, `which hold ${grew.toFixed(1)} MB`);
  s.undo();
  ok(s.doc.body[1].image!.src === picture(1058, 1e6), 'the picture before comes back');

  const one = new Store(photos(3, 1e6), 1);
  one.commit(d => { d.body = [{ id: 'x', kind: 'para', text: 'all gone' }]; });
  ok(one.undoDepth === 1, 'a step far over the limit is kept when it is the newest');
  one.commit(d => { d.body[0].text = 'typed'; }, { scope: { block: 'x' } });
  one.undo(); one.undo();
  ok(one.doc.body.length === 6 && one.doc.body[5].image?.src === picture(2, 1e6), 'and it is undone in full');

  // a deleted picture is counted once, not once for each step that has it
  const del = new Store(photos(5, 1e6), 6e6);
  for (let i = 0; i < 30; i++) del.commit(d => { d.body.push({ id: `a${i}`, kind: 'para', text: 'x' }); });
  del.commit(d => { d.body = d.body.filter(b => b.kind !== 'image'); });
  for (let i = 0; i < 30; i++) del.commit(d => { d.body.push({ id: `b${i}`, kind: 'para', text: 'x' }); });
  ok(del.undoDepth === 61, `five deleted pictures are counted once over 61 steps (${del.undoDepth})`);
}

console.log('\n3. undo and redo give back every state exactly');
{
  let seed = 1; const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  let bad = 0, steps = 0;
  for (let run = 0; run < 40; run++) {
    const s = new Store(photos(4, 2000)); s.doc.footnotes = { n1: 'one' }; s.doc.comments = {};
    const now = () => JSON.stringify(s.doc);
    let states = [now()], at = 0, uid = 0;
    for (let i = 0; i < 120; i++) {
      const what = rnd(10);
      if (what < 3 && at > 0) { s.undo(); at--; }
      else if (what < 5 && at < states.length - 1) { s.redo(); at++; }
      else {
        const id = s.doc.body[rnd(s.doc.body.length)].id, k = s.doc.body.findIndex(b => b.id === id);
        const edits: Array<() => void> = [
          () => s.commit(d => { d.body[k].text += 'x'; }, { scope: { block: id } }),
          () => s.commit(d => { d.body[k].text += 'y'; (d.body[k].marks ??= []).push({ t: 'b', from: 0, to: 1 }); }),
          () => s.commit(d => { d.body.splice(k, 0, { id: `u${uid++}`, kind: 'para', text: 'new', extra: { a: [1, { b: undefined, c: -0 }] } } as Block); }),
          () => s.commit(d => { if (d.body.length > 2) d.body.splice(k, 1); }),
          () => s.commit(d => { d.body.push(d.body.splice(k, 1)[0]); }),
          () => s.commit(d => { d.footnotes[`f${uid++}`] = 'note'; d.title += '!'; }),
          () => s.commit(d => { delete d.footnotes.n1; d.type = { size: uid++ }; }),
          () => s.commit(d => { d.body[k].image = { src: picture(uid++, 1500) }; }, { scope: { block: id } }),
          // two blocks may share an id in a file nobody checked
          () => s.commit(d => { d.body.push(JSON.parse(JSON.stringify(d.body[k]))); }),
        ];
        edits[rnd(edits.length)]();
        s.breakRun();
        states = states.slice(0, ++at); states.push(now());
      }
      steps++;
      if (now() !== states[at]) { bad++; break; }
    }
    while (s.canUndo && !bad) { s.undo(); at--; if (now() !== states[at]) bad++; }
    while (s.canRedo && !bad) { s.redo(); at++; if (now() !== states[at]) bad++; }
  }
  ok(bad === 0, `${steps} random edits, undos and redos, and all the way back and forward: every state as it was (${bad} wrong)`);
}
if (share) {
  const v = JSON.parse('{"a":[1,null,"x",{"id":"q","z":true}],"__proto__":{"p":1},"n":1.5}');
  Object.assign(v, { u: undefined, f: () => 1, nan: NaN, arr: [undefined, , 3] });
  const c = share(v);
  ok(JSON.stringify(c) === JSON.stringify(v) && JSON.stringify(c) === JSON.stringify(JSON.parse(JSON.stringify(v))) && !('u' in c), 'a copy is what a JSON round trip gives');
  ok(share(v, c) === c && beyond(c, c) === 0, 'an equal part is the same part');
  const re = share({ b: 1, a: 1 }, { a: 1, b: 1 });
  ok(JSON.stringify(re) === '{"b":1,"a":1}', 'the order of the fields is part of what is kept');
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
