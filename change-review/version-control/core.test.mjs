import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {canonical,proposalChanges,applyReview,makeRepository} from './core.mjs';
if (!globalThis.crypto) Object.defineProperty(globalThis,'crypto',{value:webcrypto});
const doc=(title='baseline',setup='old',packages=['base'])=>({title,lab:{setup,packages}});
const decide=(p,fn)=>Object.fromEntries(p.changes.map(c=>[c.id,fn(c)]));
test('canonical JSON and unsafe inputs',()=>{
  assert.equal(canonical({z:2,a:1}),canonical({a:1,z:2}));
  assert.throws(()=>canonical(JSON.parse('{"__proto__":{}}')),/Unsafe key/);
  assert.throws(()=>canonical({x:Infinity}),/JSON/);
  assert.throws(()=>canonical(Array(2)),/array/i);
  const cycle={};cycle.x=cycle;assert.throws(()=>canonical(cycle),/acyclic/);
});
test('content addressed commits and isolated branches',async()=>{
  const r=makeRepository(), a=await r.init(doc());
  assert.match(a,/^[0-9a-f]{64}$/);
  r.branch('lab');const b=await r.commit('lab',a,doc('new'),'edit');
  assert.equal(r.head('main'),a);assert.equal(r.head('lab'),b);
  const copy=r.read(b);copy.title='mutated';assert.equal(r.read(b).title,'new');
  await assert.rejects(r.commit('lab',a,doc(),'stale'),/Stale/);
  assert.equal(r.history('lab').length,2);
});
test('selective review preserves target edits and leaves rejected changes eligible',async()=>{
  const r=makeRepository(),a=await r.init(doc());r.branch('lab');
  await r.commit('main',a,doc('ours'),'ours');
  await r.commit('lab',a,doc('theirs','new',['base','python']),'theirs');
  const p=r.review('main','lab');
  assert.equal(p.changes.length,3);assert.equal(p.changes.filter(c=>c.conflict).length,1);
  await assert.rejects(r.merge(p,{},'missing decisions'),/Explicit decision/);
  const id=await r.merge(p,decide(p,c=>c.path[0]==='title'?'reject':'accept'),'selective');
  assert.deepEqual(r.read(id),doc('ours','new',['base','python']));
  assert.deepEqual(r.review('main','lab').changes.map(c=>c.path),[['title']]);
  await assert.rejects(r.merge(p,decide(p,()=> 'accept'),'stale'),/Stale review/);
});
test('full merge records both parents; stale proposal rejected',async()=>{
  const r=makeRepository(),a=await r.init(doc());r.branch('lab');
  const b=await r.commit('lab',a,doc('first'),'first');const p=r.review('main','lab');
  const c=await r.commit('lab',b,doc('second'),'second');
  await assert.rejects(r.merge(p,decide(p,()=> 'accept'),'stale'),/Stale review/);
  const q=r.review('main','lab');const id=await r.merge(q,decide(q,()=> 'accept'),'merge');
  assert.deepEqual(r.history('main')[0].parents,[a,c]);assert.equal(r.read(id).title,'second');
  assert.equal(r.review('main','lab').changes.length,0);
});
test('add/delete/null, atomic array changes and unrelated target changes',()=>{
  const b={a:null,arr:[1],other:1},t={a:null,arr:[2],other:2},s={arr:[3],added:null,other:1};
  const changes=proposalChanges(b,t,s);
  assert.equal(changes.find(c=>c.path[0]==='arr').conflict,true);
  assert.deepEqual(applyReview(b,t,s,Object.fromEntries(changes.map(c=>[c.id,c.conflict?'reject':'accept']))),{arr:[2],added:null,other:2});
});
test('concurrent commits use optimistic branch-head checks',async()=>{
  const r=makeRepository(),a=await r.init(doc());
  const results=await Promise.allSettled([r.commit('main',a,doc('x'),'x'),r.commit('main',a,doc('y'),'y')]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
});

test('archive capacity rejects 257th revision without changing history',async()=>{
  const repo=makeRepository();
  await repo.init({title:'v0'});
  for(let i=1;i<256;i++)await repo.commit('main',repo.head('main'),{title:'v'+i},'edit '+i);
  const old=repo.head('main'),archive=repo.exportArchive();
  await assert.rejects(repo.commit('main',old,{title:'overflow'},'overflow'),/History archive limit/);
  assert.equal(repo.head('main'),old);
  assert.deepEqual(repo.exportArchive(),archive);
  const copy=makeRepository();await copy.importArchive(archive);
  assert.deepEqual(copy.read(copy.head('main')),{title:'v255'});
});
test('archive capacity rejects combined structural overflow atomically',async()=>{
  const repo=makeRepository();
  // Each snapshot is legal alone; their combined node count is not.
  await repo.init({data:Array.from({length:105000},(_,i)=>i)});
  const old=repo.head('main');
  await assert.rejects(repo.commit('main',old,{data:Array.from({length:105000},(_,i)=>i+1)},'overflow'),/History archive capacity/);
  assert.equal(repo.head('main'),old);
  assert.equal(repo.exportArchive().commits.length,1);
});
