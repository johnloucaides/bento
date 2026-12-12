import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBroker } from './broker-contract.mjs';
import { openRevisionStore } from './revision-store.mjs';
const rows=n=>[{id:'slide',type:'slide',size:n,refs:['image']},{id:'image',type:'image',size:50,refs:[]}];
function fixture(t) {
  const store=openRevisionStore(':memory:'); t.after(()=>store.close());
  const seed=w=>store.commit(w,null,'seed',Buffer.from('SYNTHETIC:'+JSON.stringify(rows(10)))).revision;
  const r=seed('deck'); seed('other');
  const b=createBroker(store,[{id:'deck',title:'Deck',readers:['a','b','v'],writers:['a','b'],inspectors:['a','b']},
    {id:'other',title:'Other',readers:['b'],writers:['b'],inspectors:['b']}]);
  const a=b.connect('a'), c=b.connect('b'), v=b.connect('v');
  return {store,b,a,c,v,r,h:a.open('deck',r,'edit'),k:c.open('deck',r,'edit')};
}
test('catalog and handles scoped to each client',t=>{
  const {a,c,r,h,b}=fixture(t); assert.equal(a.list().length,1); assert.equal(c.list().length,2);
  assert.throws(()=>a.open('other',r),/not authorized/); assert.throws(()=>c.inspect(h),/not authorized/);
  assert.throws(()=>b.connect('a').inspect(h),/not authorized/); assert.throws(()=>a.inspect({}),/not authorized/);
});
test('stage does not persist; commit is visible and retry is idempotent',t=>{
  const {a,c,h,k,r,store}=fixture(t); a.stage(h,r,'x',rows(20)); assert.equal(store.head('deck'),r);
  const x=a.commit(h,'x'); assert.deepEqual(a.commit(h,'x'),x); assert.equal(c.sync(k).revision,x.revision);
  assert.equal(c.inspect(k).objects[0].size,20); assert.equal(a.inspect(h).pending,false);
});
test('stale writer preserves pending edits until discarded',t=>{
  const {a,c,h,k,r}=fixture(t); a.stage(h,r,'x',rows(20)); c.stage(k,r,'y',rows(30)); a.commit(h,'x');
  assert.equal(c.sync(k).status,'conflict'); assert.throws(()=>c.commit(k,'y'),/revision conflict/);
  assert.equal(c.inspect(k).objects[0].size,30); c.discard(k); assert.equal(c.sync(k).status,'updated');
  assert.equal(c.inspect(k).objects[0].size,20);
});
test('view and diagnostic permissions separate',t=>{
  const {a,v,r}=fixture(t); const h=a.open('deck',r); const k=v.open('deck',r);
  assert.throws(()=>a.stage(h,r,'x',rows(20)),/not authorized/);
  assert.throws(()=>v.open('deck',r,'edit'),/not authorized/); assert.throws(()=>v.inspect(k),/not authorized/);
});
test('revocation denies pending commit',t=>{
  const {a,b,h,r,store}=fixture(t); a.stage(h,r,'x',rows(20)); b.revoke('a');
  assert.throws(()=>a.commit(h,'x'),/not authorized/); assert.throws(()=>a.inspect(h),/not authorized/);
  assert.equal(a.list().length,0); assert.equal(store.head('deck'),r);
});
test('stage retries and graph snapshots are isolated',t=>{
  const {a,h,r}=fixture(t); const g=rows(20); a.stage(h,r,'x',g); a.stage(h,r,'x',g); g[0].size=90;
  assert.throws(()=>a.stage(h,r,'x',g),/pending operation conflict/); a.inspect(h).objects[0].size=99;
  assert.equal(a.inspect(h).objects[0].size,20); assert.equal(a.inspect(h).encryption,'not-implemented');
});
test('invalid graph/base and closed handles rejected',t=>{
  const {a,h,r}=fixture(t); assert.throws(()=>a.stage(h,r,'x',[{id:'slide',type:'slide',size:1,refs:['missing']}]),/dangling/);
  assert.throws(()=>a.stage(h,'old','x',rows(1)),/invalid operation/); a.close(h); assert.throws(()=>a.inspect(h),/not authorized/);
});
