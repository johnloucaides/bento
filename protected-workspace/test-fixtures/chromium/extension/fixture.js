'use strict';
const status=document.querySelector('#status'),rows=document.querySelector('#rows');
const port=chrome.runtime.connectNative('org.forge.bento_synthetic');
let pending=null,closed=false;
function fail(){closed=true;pending=null;rows.replaceChildren();status.textContent='FAIL';try{port.disconnect()}catch{}}
function request(method,params){if(closed||pending)return;const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');pending={id,method};port.postMessage({id,method,params})}
port.onMessage.addListener(r=>{if(!pending||r.id!==pending.id||Object.hasOwn(r,'error'))return fail();const method=pending.method;pending=null;if(method==='list'){if(!Array.isArray(r.result?.entries)||r.result.entries.length!==1)return fail();rows.replaceChildren();const row=document.createElement('li');row.textContent=r.result.entries[0].title;rows.append(row);status.textContent='LIST PASS'}else if(method==='close'&&r.result==='closed'){closed=true;rows.replaceChildren();status.textContent='CLOSE PASS';port.disconnect()}else fail()});
port.onDisconnect.addListener(()=>{if(!closed)fail()});
document.querySelector('#list').addEventListener('click',()=>request('list',{query:'',cursor:null,limit:50}));document.querySelector('#close').addEventListener('click',()=>request('close',{}));
