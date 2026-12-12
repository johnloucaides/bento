// Cross-process integration: real dispatcher/store and client controller,
// synthetic identities and AES-GCM fixture only. Never production OpenTDF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createNativeExchange } from './native-exchange.mjs';
import { workspaceChannel } from '../slides/src/protected-channel.ts';
import { streamingWorkspaceChannel } from '../slides/src/protected-stream-channel.ts';
import { openProtectedDocument } from '../slides/src/protected-document.ts';
const op=()=>randomBytes(16).toString('hex');
const root=()=>mkdtempSync(join(tmpdir(),'bento-native-fixture-'));
function launch(t, dir, mode='edit', streaming=false) {
  const child=spawn(process.env.BROKER_FIXTURE || './broker-fixture',['-test.run=^TestNativeBrokerChild$'],{env:{...process.env,BENTO_NATIVE_FIXTURE:'1',BENTO_FIXTURE_ROOT:dir,BENTO_FIXTURE_MODE:mode},stdio:['ignore','ignore','ignore','pipe','pipe']});
  const exited=once(child,'exit');
  const bridge=createNativeExchange(child.stdio[4],child.stdio[3],{timeoutMs:5000});
  t.after(async()=>{bridge.close();if(child.exitCode===null)child.kill();await exited;});
  return {channel:(streaming?streamingWorkspaceChannel:workspaceChannel)(bridge.exchange,op),async done(){assert.deepEqual(await exited,[0,null]);}};
}
const controller=c=>openProtectedDocument(c,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(v){this.dirty=v}}),op,JSON.stringify);
function change(s,title){s.store.doc.title=title;s.store.revision++;s.store.setDirty(true)}
test('open edit save close reopen through separate broker processes',async t=>{
  const dir=root();try{
    const a=launch(t,dir), s=await controller(a.channel);assert.equal(s.store.doc.title,'SYNTHETIC initial');
    change(s,'SYNTHETIC persisted through native bridge 8421');assert.equal(await s.save(),'saved');assert.equal(s.store.dirty,false);
    const head=s.revision();await s.close();await a.done();
    const b=launch(t,dir), r=await controller(b.channel);assert.equal(r.revision(),head);assert.equal(r.store.doc.title,'SYNTHETIC persisted through native bridge 8421');await r.close();await b.done();
    const ws=join(dir,'a'.repeat(32));for(const name of readdirSync(ws)){assert.equal(readFileSync(join(ws,name)).includes(Buffer.from('SYNTHETIC persisted through native bridge 8421')),false)}
  }finally{rmSync(dir,{recursive:true,force:true})}
});
test('two clients cannot silently overwrite; read-only broker rejects commit',async t=>{
  const dir=root();try{
    const a=launch(t,dir), s=await controller(a.channel);const b=launch(t,dir), u=await controller(b.channel);
    change(s,'winning synthetic edit');change(u,'conflicting synthetic edit');assert.equal(await s.save(),'saved');assert.equal(await u.save(),'conflict');assert.equal(u.store.dirty,true);
    await s.close();await u.close();await Promise.all([a.done(),b.done()]);
    const c=launch(t,dir,'view'), v=await c.channel.open();assert.equal(v.mode,'view');assert.deepEqual(await c.channel.commit({base:v.revision,operation:op(),json:v.json}),{kind:'denied'});await c.channel.close();await c.done();
  }finally{rmSync(dir,{recursive:true,force:true})}
});
test('same-operation retry and wrong document identity through actual dispatcher',async t=>{
  const dir=root();try{
    const a=launch(t,dir), s=await a.channel.open();const doc=JSON.parse(s.json);doc.title='retry fixture';
    const p={base:s.revision,operation:op(),json:JSON.stringify(doc)};const first=await a.channel.commit(p);assert.equal(first.kind,'committed');assert.deepEqual(await a.channel.commit(p),first);
    const bad={base:first.revision,operation:op(),json:JSON.stringify({...doc,docId:'another'})};await assert.rejects(a.channel.commit(bad),/host request failed/);await a.channel.close();await a.done();
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('chunked large synthetic document across actual dispatcher and durable store',async t=>{
  const dir=root();try{
    const a=launch(t,dir,'edit',true),s=await controller(a.channel);
    const mib=process.env.BENTO_LARGE_FIXTURE_MIB==='141'?141:20;
    s.store.doc.assets={fixture:'SYNTHETIC '+ 'z'.repeat(mib*1024*1024)+'🎉'};
    change(s,'SYNTHETIC chunked save');assert.equal(await s.save(),'saved');
    const head=s.revision();await s.close();await a.done();
    const b=launch(t,dir,'view',true),r=await controller(b.channel);
    assert.equal(r.revision(),head);assert.equal(r.store.doc.assets.fixture.length,10+mib*1024*1024+2);
    assert.ok(r.store.doc.assets.fixture.endsWith('🎉'));await r.close();await b.done();
  }finally{rmSync(dir,{recursive:true,force:true})}
});
