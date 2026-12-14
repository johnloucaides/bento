const {test}=require('node:test'),assert=require('node:assert/strict');
const {receiveFixtureBootstrap}=require('./out/protected-fixture-bootstrap.js');
const {chromiumPortExchange}=require('./out/protected-chromium-port.js');
const {graphicalScope}=require('./out/protected-graphical-scope.js');
const revision='a'.repeat(32),id='b'.repeat(32);
function port(){
 const messages=new Set(),disconnects=new Set(),sent=[];let closed=0;
 const p={onMessage:{addListener:f=>messages.add(f),removeListener:f=>messages.delete(f)},onDisconnect:{addListener:f=>disconnects.add(f),removeListener:f=>disconnects.delete(f)},postMessage:v=>sent.push(v),disconnect(){closed++;for(const f of [...disconnects])f();}};
 return {p,sent,emit:v=>{for(const f of [...messages])f(v)},listeners:()=>messages.size+disconnects.size,closed:()=>closed};
}
const boot=(role,extra={})=>({fixture:'synthetic-only',role,revision,...extra});
for(const role of ['catalog','editor','inspector'])test('legacy '+role+' bootstrap',async()=>{const f=port(),p=receiveFixtureBootstrap(f.p);f.emit(boot(role));assert.deepEqual(await p,boot(role));assert.equal(f.listeners(),0);assert.equal(f.closed(),0)});
test('typed editor bootstrap',async()=>{const f=port(),p=receiveFixtureBootstrap(f.p);f.emit(boot('editor',{format:'bento/type'}));assert.deepEqual(await p,boot('editor',{format:'bento/type'}));assert.equal(f.listeners(),0)});
for(const [name,value] of [['typed catalog',boot('catalog',{format:'bento/type'})],['typed inspector',boot('inspector',{format:'bento/type'})],['unknown format',boot('editor',{format:'bento/unknown'})],['extra selector',boot('editor',{workspace:id})],['invalid revision',{...boot('editor'),revision:'bad'}],['non-fixture',{...boot('editor'),fixture:'production'}]])test('reject '+name,async()=>{const f=port(),p=receiveFixtureBootstrap(f.p);f.emit(value);await assert.rejects(p);assert.equal(f.closed(),1);assert.equal(f.listeners(),0)});
test('bootstrap timeout closes and removes listeners',async()=>{const f=port();await assert.rejects(receiveFixtureBootstrap(f.p,5));assert.equal(f.closed(),1);assert.equal(f.listeners(),0)});
test('typed editor sends review traffic after bootstrap and blocks catalog RPC',async()=>{const f=port(),b=receiveFixtureBootstrap(f.p);f.emit(boot('editor',{format:'bento/type'}));const scope=(await b).role;let lost=0;const transport=chromiumPortExchange(f.p,()=>lost++);const gate=graphicalScope(scope,transport.exchange,transport.close);await assert.rejects(gate.exchange({id,method:'native.create-document',params:{}}));assert.equal(f.sent.length,0);const p=gate.exchange({id,method:'review.list',params:{}});assert.deepEqual(f.sent[0],{id,method:'review.list',params:{}});const reply={id,result:{Revision:revision,Threads:[],Proposals:[]}};f.emit(reply);assert.deepEqual(await p,reply);const close=gate.exchange({id,method:'close',params:{}});f.emit({id,result:'closed'});await close;assert.equal(lost,1);assert.equal(f.closed(),1)});
