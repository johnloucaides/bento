import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const out=resolve(process.env.BENTO_INSPECTOR_BUILD||'')
const load=name=>import(pathToFileURL(resolve(out,'slides/src',name+'.js')).href)
const {receiveFixtureBootstrap}=await load('protected-fixture-bootstrap')
const {chromiumPortExchange}=await load('protected-chromium-port')
const {graphicalScope}=await load('protected-graphical-scope')
const {inspectorChannel,libraryChannel}=await load('protected-channel')
const {createObjectInspector}=await load('protected-inspector')
const {streamingWorkspaceChannel}=await load('protected-stream-channel')
const {openProtectedDocument}=await load('protected-document')
async function launch(t,role){
 const binary=process.env.BENTO_CHROMIUM_ROLES;assert.ok(binary);const origin='chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'
 const child=spawn(binary,['-test.run=^TestChromiumRoleChild$','--',origin],{env:{...process.env,BENTO_CHROMIUM_SYNTHETIC:'1',BENTO_CHROMIUM_FIXTURE_ORIGIN:origin,BENTO_CHROMIUM_FIXTURE_ROLE:role},stdio:['pipe','pipe','inherit']});t.after(()=>child.kill());const done=once(child,'exit')
 let raw=Buffer.alloc(0),extra=0,lost=0;const messages=new Set(),disconnects=new Set()
 child.stdout.on('data',b=>{raw=Buffer.concat([raw,b]);while(raw.length>=4){const n=raw.readUInt32LE();if(n===0||n>1024*1024){extra++;child.kill();return}if(raw.length<4+n)return;const frame=raw.subarray(4,4+n);raw=raw.subarray(4+n);for(const fn of [...messages])fn(JSON.parse(frame.toString('utf8')))}})
 child.on('exit',()=>{for(const fn of [...disconnects])fn()});const listeners=set=>({addListener(fn){set.add(fn)},removeListener(fn){set.delete(fn)}})
 const port={postMessage(q){const b=Buffer.from(JSON.stringify(q));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);child.stdin.write(Buffer.concat([h,b]))},disconnect(){child.stdin.end()},onMessage:listeners(messages),onDisconnect:listeners(disconnects)}
 const boot=await receiveFixtureBootstrap(port);assert.equal(boot.role,role);const transport=chromiumPortExchange(port,()=>lost++),gate=graphicalScope(boot.role,transport.exchange,transport.close)
 return {boot,exchange:gate.exchange,async verifyExit(){assert.deepEqual(await done,[0,null]);assert.equal(lost,1);assert.equal(raw.length,0);assert.equal(extra,0)}}
}
test('real inspector controller and scoped native child expose metadata only',async t=>{const f=await launch(t,'inspector'),channel=inspectorChannel(f.exchange),inspector=createObjectInspector(channel);await inspector.refresh(f.boot.revision);const v=inspector.view();assert.equal(v.state,'ready');assert.equal(v.objects.length,3);assert.deepEqual(v.objects.map(o=>o.type).sort(),["document","slide","theme"]);assert.ok(v.objects.every(o=>o.state==='committed'));assert.ok(!JSON.stringify(v.objects).includes('Untitled'));await inspector.refresh('a'.repeat(32));assert.equal(inspector.view().state,'stale');assert.equal(inspector.view().objects.length,0);inspector.close();await channel.close();await f.verifyExit()})
test('real protected document controller and streaming channel save full chunks through native child',async t=>{const f=await launch(t,'editor'),channel=streamingWorkspaceChannel(f.exchange);const session=await openProtectedDocument(channel,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(v){this.dirty=v}}),()=> 'c'.repeat(32),JSON.stringify);assert.equal(session.revision(),f.boot.revision);assert.equal(session.store.readOnly,false);session.store.doc.title='Synthetic editor';session.store.doc.slides[0].notes='z'.repeat(300000)+'🎉';session.store.dirty=true;session.store.revision++;assert.equal(await session.save(),'saved');assert.equal(session.store.dirty,false);assert.notEqual(session.revision(),f.boot.revision);await session.close();await f.verifyExit()})
test('catalog role stays bound to its own native child',async t=>{const f=await launch(t,'catalog'),channel=libraryChannel(f.exchange);assert.equal((await channel.list({query:'',cursor:null,limit:50})).entries.length,1);await assert.rejects(f.exchange({id:'a'.repeat(32),method:'open.begin',params:{transfer:'b'.repeat(32)}}));await channel.close();await f.verifyExit()})
