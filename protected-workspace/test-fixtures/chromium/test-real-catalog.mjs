import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const out=resolve(process.env.BENTO_CATALOG_BUILD||'')
const load=name=>import(pathToFileURL(resolve(out,'slides/src',name+'.js')).href)
const {chromiumPortExchange}=await load('protected-chromium-port')
const {graphicalScope}=await load('protected-graphical-scope')
const {libraryChannel}=await load('protected-channel')
const {createProtectedLibrary}=await load('protected-library')
const request={id:'a'.repeat(32),method:'list',params:{query:'',cursor:null,limit:50}}
function fakePort(){let onMessage=()=>{},onDisconnect=()=>{},disconnects=0;return {postMessage(){},disconnect(){disconnects++;onDisconnect()},onMessage:{addListener(fn){onMessage=fn}},onDisconnect:{addListener(fn){onDisconnect=fn}},emit:v=>onMessage(v),drop:()=>onDisconnect(),count:()=>disconnects}}
test('unexpected, mismatched and oversized native replies close the port',async()=>{for(const value of [{id:'b'.repeat(32),result:0},{id:request.id,result:'x'.repeat(1024*1024)},{id:request.id,result:0,error:'bad'}]){const port=fakePort();let lost=0;const c=chromiumPortExchange(port,()=>lost++);const p=c.exchange(request);port.emit(value);await assert.rejects(p);assert.equal(port.count(),1);assert.equal(lost,1);await assert.rejects(c.exchange(request))}})
test('timeout and disconnect reject pending request; competing request is refused',async()=>{for(const drop of [true,false]){const port=fakePort();let lost=0;const c=chromiumPortExchange(port,()=>lost++,20);const p=c.exchange(request);await assert.rejects(c.exchange(request));if(drop)port.drop();await assert.rejects(p);assert.equal(lost,1);c.close();assert.equal(lost,1)}})
test('real compiled library client through native stdio subprocess (not Chromium)',async t=>{
 const binary=process.env.BENTO_CHROMIUM_FIXTURE;assert.ok(binary,'BENTO_CHROMIUM_FIXTURE required');const origin='chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'
 const child=spawn(binary,['-test.run=^TestChromiumNativeChild$','--',origin],{env:{...process.env,BENTO_CHROMIUM_SYNTHETIC:'1',BENTO_CHROMIUM_FIXTURE_ORIGIN:origin},stdio:['pipe','pipe','inherit']});t.after(()=>child.kill());const done=once(child,'exit')
 let onMessage=()=>{},onDisconnect=()=>{},raw=Buffer.alloc(0),extra=0;child.stdout.on('data',b=>{raw=Buffer.concat([raw,b]);while(raw.length>=4){const n=raw.readUInt32LE();if(n===0||n>1024*1024){extra++;child.kill();return}if(raw.length<4+n)return;const frame=raw.subarray(4,4+n);raw=raw.subarray(4+n);onMessage(JSON.parse(frame.toString('utf8')))}});child.on('exit',()=>onDisconnect());
 const port={postMessage(q){const b=Buffer.from(JSON.stringify(q));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);child.stdin.write(Buffer.concat([h,b]))},disconnect(){child.stdin.end()},onMessage:{addListener(fn){onMessage=fn}},onDisconnect:{addListener(fn){onDisconnect=fn}}}
 let lost=0;const transport=chromiumPortExchange(port,()=>lost++);const gate=graphicalScope('catalog',transport.exchange,transport.close);const channel=libraryChannel(gate.exchange);const lib=createProtectedLibrary(channel);await lib.search('');let v=lib.view();assert.equal(v.state,'ready');assert.equal(v.entries.length,1);const workspace=v.entries[0];assert.match(workspace.title,/^Workspace [a-f0-9]{32}$/);await lib.search('no-match');assert.equal(lib.view().entries.length,0);await lib.search('');assert.equal(lib.view().entries[0].id,workspace.id);await lib.launch(workspace.id,'view');assert.equal(lib.view().state,'error');lib.close();await channel.close();assert.deepEqual(await done,[0,null]);assert.equal(lost,1);assert.equal(extra,0);assert.equal(raw.length,0)
})
