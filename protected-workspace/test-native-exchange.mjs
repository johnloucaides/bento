import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createNativeExchange } from './native-exchange.mjs';
const id = 'a'.repeat(32);
const req = (method, params={}) => ({id, method, params});
function peer(t, timeoutMs=1000){
  const child=spawn(process.env.FRAME_PEER || './frame-peer', [], {stdio:['pipe','pipe','ignore']});
  const exited=once(child,'exit');
  const bridge=createNativeExchange(child.stdout,child.stdin,{timeoutMs});
  t.after(async()=>{bridge.close();child.kill();await exited;});return bridge;
}
test('cross-process UTF-8 framing and multiple sequential requests',async t=>{const b=peer(t);for(const text of ['hello','unicode ☃','x'.repeat(200000)]){const r=await b.exchange(req('echo',{text}));assert.deepEqual(r,{id,result:{text}});} });
test('one in-flight request; busy does not disrupt prior request',async t=>{const b=peer(t);const first=b.exchange(req('echo',{x:1}));await assert.rejects(b.exchange(req('echo')),/busy/);assert.equal((await first).result.x,1);});
for(const method of ['wrong','oversize','exit','timeout'])test('terminal failure: '+method,async t=>{const b=peer(t,method==='timeout'?30:1000);await assert.rejects(b.exchange(req(method)),/unavailable/);await assert.rejects(b.exchange(req('echo')),/closed/);});
test('explicit close rejects pending operation',async t=>{const b=peer(t);const p=b.exchange(req('timeout'));b.close();await assert.rejects(p,/unavailable/);});
test('outbound oversize rejected without transmitting',async t=>{const b=peer(t);await assert.rejects(b.exchange(req('echo',{s:'x'.repeat(16*1024*1024)})),/limit/);assert.equal((await b.exchange(req('echo',{ok:true}))).result.ok,true);});
