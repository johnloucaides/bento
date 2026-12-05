import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {makeBentoRepository,encodeDocument,decodeDocument} from './bento-model.mjs';
if(!globalThis.crypto)Object.defineProperty(globalThis,'crypto',{value:webcrypto});
const deck=()=>({format:'bento/slides',version:1,docId:'deck-1',slides:[{id:'s1',elements:[{id:'a',type:'text',text:'A'},{id:'b',type:'embed',app:'bento/linux-lab',doc:{format:'bento/linux-lab',version:1,setup:'old'}}]},{id:'s2',notes:'notes'}]});
const decide=(p,f)=>Object.fromEntries(p.changes.map(c=>[c.id,f(c)]));
test('projection roundtrip, runtime fields, duplicate IDs and secrets',()=>{
  const d=deck();assert.deepEqual(decodeDocument(encodeDocument(d)),d);
  assert.deepEqual(decodeDocument(encodeDocument({...d,modified:'today',collab:{key:'secret'}})),d);
  const duplicate=deck();duplicate.slides.push(duplicate.slides[0]);assert.throws(()=>encodeDocument(duplicate),/Duplicate/);
  const nested=deck();nested.slides[0].elements[1].doc.collab={key:'secret'};assert.throws(()=>encodeDocument(nested),/credentials/);
});
test('merge independent slide elements and reject reorder',async()=>{
  const r=makeBentoRepository(),a=await r.init(deck());r.branch('feature');
  const t=deck(),s=deck();t.slides[0].elements[0].text='target';s.slides[0].elements[1].doc.setup='new';s.slides.reverse();
  await r.commit('main',a,t,'target');await r.commit('feature',a,s,'source');
  const p=r.review('main','feature');assert.equal(p.changes.length,2);
  const id=await r.merge(p,decide(p,c=>c.path.includes('order')?'reject':'accept'),'selective');
  t.slides[0].elements[1].doc.setup='new';assert.deepEqual(r.read(id),t);
});
test('inconsistent membership is rejected atomically',async()=>{
  const r=makeBentoRepository(),a=await r.init(deck());r.branch('feature');
  const d=deck();d.slides.push({id:'s3'});await r.commit('feature',a,d,'add');
  const p=r.review('main','feature');
  await assert.rejects(r.merge(p,decide(p,c=>c.path.includes('order')?'reject':'accept'),'bad order'),/Inconsistent/);
  assert.equal(r.head('main'),a);
  const id=await r.merge(p,decide(p,()=> 'accept'),'good order');assert.deepEqual(r.read(id),d);
});
test('archive roundtrip and corruption rejection with atomic retry',async()=>{
  const r=makeBentoRepository(),a=await r.init(deck());r.branch('feature');
  const d=deck();d.title='edit';await r.commit('feature',a,d,'edit');
  const archive=r.exportArchive(),restored=makeBentoRepository();
  const corrupt=JSON.parse(JSON.stringify(archive));Object.values(corrupt.snapshots)[0].title='tamper';
  await assert.rejects(restored.importArchive(corrupt),/digest/);
  assert.deepEqual(restored.branches(),{});
  await restored.importArchive(archive);assert.deepEqual(restored.branches(),r.branches());
  assert.deepEqual(restored.read(restored.head('feature')),d);
  assert.deepEqual(restored.exportArchive(),archive);
});
test('document identity mismatch and native validator leave head unchanged',async()=>{
  const r=makeBentoRepository(undefined,d=>{if(d.title==='invalid')throw Error('native gate');});
  const a=await r.init(deck());
  await assert.rejects(r.commit('main',a,{...deck(),docId:'other'},'wrong deck'),/identity/);
  await assert.rejects(r.commit('main',a,{...deck(),title:'invalid'},'invalid'),/native gate/);
  assert.equal(r.head('main'),a);
});
