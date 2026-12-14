// Synthetic Node/native process integration, not a browser or confinement test.
import {spawn} from 'node:child_process';
import {endianness} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const [build,fixture]=process.argv.slice(2);assert(build&&fixture,'usage: node-document-transport.mjs TRANSPORT_BUILD NATIVE_FIXTURE');
const origin='chrome-extension://'+'a'.repeat(32)+'/';
const little=endianness()==='LE';
const event=()=>{const listeners=new Set();return {addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f),emit:v=>{for(const f of [...listeners])f(v)}}};
let child,exit;let chunksRead=0,chunksWritten=0;let failure;
const out={textContent:'',dataset:{}};globalThis.document={querySelector:s=>{assert.equal(s,'#result');return out}};
globalThis.chrome={runtime:{connectNative(name){
 assert.equal(name,'org.forge.bento_synthetic');assert(!child,'only one fixture connection');
 child=spawn(resolve(fixture),['-test.run=^TestChromiumRoleChild$','--',origin],{env:{...process.env,BENTO_CHROMIUM_SYNTHETIC:'1',BENTO_CHROMIUM_FIXTURE_ORIGIN:origin,BENTO_CHROMIUM_FIXTURE_ROLE:'editor',BENTO_CHROMIUM_FIXTURE_FORMAT:'bento/type'},stdio:['pipe','pipe','inherit']});
 const msg=event(),lost=event();let ended=false,buf=Buffer.alloc(0);
 const end=()=>{if(!ended){ended=true;lost.emit()}};
 exit=new Promise(res=>{child.once('error',e=>{failure=e;end();res({code:null,signal:null})});child.once('close',(code,signal)=>{end();res({code,signal})})});
 child.stdin.on('error',e=>{if(!ended)failure=e});
 child.stdout.on('data',chunk=>{try{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=little?buf.readUInt32LE():buf.readUInt32BE();assert(n>0&&n<1024*1024);if(buf.length<4+n)break;const v=JSON.parse(buf.subarray(4,4+n));buf=buf.subarray(4+n);if(v.result?.data)chunksRead++;msg.emit(v)}}catch(e){failure=e;end();child.kill()}});
 return {onMessage:msg,onDisconnect:lost,postMessage(q){assert(!ended);if(q.method==='commit.chunk')chunksWritten++;const b=Buffer.from(JSON.stringify(q));const size=Buffer.alloc(4);if(little)size.writeUInt32LE(b.length);else size.writeUInt32BE(b.length);child.stdin.write(Buffer.concat([size,b]));},disconnect(){child.stdin.end();end()}};
}}};
const timeout=setTimeout(()=>{failure=Error('native transport smoke timeout');child?.kill('SIGKILL')},40000);
try{
 await import(pathToFileURL(join(resolve(build),'transport.js')).href);
 while(!out.dataset.state&&!failure)await new Promise(r=>setTimeout(r,20));
 console.log(out.textContent);console.log('Read chunks:',chunksRead,'Write chunks:',chunksWritten);
 if(failure)throw failure;assert.equal(out.dataset.state,'PASS');assert.equal(out.textContent.split('\n').length,15);
 const ended=await exit;assert.equal(ended.code,0);assert.equal(ended.signal,null);assert(chunksRead>=3&&chunksWritten>=4);
 console.log('NODE_NATIVE_TRANSPORT_PASS');
}finally{clearTimeout(timeout);if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');delete globalThis.chrome;delete globalThis.document;}
