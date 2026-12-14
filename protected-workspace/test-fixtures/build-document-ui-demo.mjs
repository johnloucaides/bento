// Single-file synthetic UI fixture. Never use this as an authenticated workspace.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
if(process.argv.length!==3)throw Error('usage: build-document-ui-demo.mjs NEW_OUTPUT.html');
const output=resolve(process.argv[2]);if(existsSync(output))throw Error('output already exists');
const temp=mkdtempSync(join(tmpdir(),'bento-doc-ui-'));
try{
  const compiler=join(root,'slides/node_modules/.bin/tsc');
  execFileSync(compiler,['--strict','--noUnusedLocals','--noUnusedParameters','--isolatedModules','--target','ES2022','--module','commonjs','--moduleResolution','node','--lib','ES2022,DOM,DOM.Iterable','--rewriteRelativeImportExtensions','--rootDir','.','--outDir',temp,'type/src/protected-flow.ts'],{cwd:root,stdio:'inherit'});
  const modules=['slides/src/protected-document','slides/src/protected-graphical-scope',...['protected-flow','protected-review-channel','protected-text-profile','protected-text-store','protected-type','mark-types','mark-ranges','page-breaks','paginate'].map(n=>'type/src/'+n)];
  const factories=modules.map(n=>`${JSON.stringify(n+'.js')}:function(module,exports,require){\n${readFileSync(join(temp,n+'.js'),'utf8')}\n}`).join(',\n');
  const code=`(()=>{'use strict';
const factories={${factories}},cache=new Map();
function load(id){
 if(cache.has(id))return cache.get(id).exports;
 if(!Object.hasOwn(factories,id))throw Error('unknown bundled module');
 const m={exports:{}};cache.set(id,m);
 function require(path){if(!path.startsWith('.'))throw Error('external module denied');const parts=id.split('/');parts.pop();for(const p of path.split('/')){if(p==='.')continue;if(p==='..'){if(!parts.length)throw Error('outside bundle');parts.pop();}else parts.push(p);}return load(parts.join('/'));}
 factories[id](m,m.exports,require);return m.exports;
}
const {mountProtectedFlow}=load('type/src/protected-flow.js');
const {blankText,decodeText}=load('type/src/protected-type.js');
const root=document.querySelector('#editor'),receipt=document.querySelector('#receipt'),reopen=document.querySelector('#reopen');
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
let doc=blankText('synthetic-document');doc.title='Example document';doc.body[0].kind='h1';doc.body[0].text='Example document';doc.body.push({id:fresh(),kind:'para',text:'Edit this sample text, select words to format, or insert a table. Save revision retains a copy until you reload the page.'});
let head=fresh(),saved=JSON.stringify(doc),count=0,opened=false;
const channel={async open(){if(opened)throw Error('already open');opened=true;return {revision:head,documentId:doc.docId,json:saved,mode:'edit'};},async commit(q){if(!opened)return {kind:'denied'};if(q.base!==head)return {kind:'conflict'};const next=decodeText(q.json);if(next.docId!==doc.docId||next.readonly)return {kind:'denied'};saved=q.json;head=fresh();receipt.textContent='Saved in memory · revision '+(++count);return {kind:'committed',revision:head,operation:q.operation};},async close(){opened=false;reopen.disabled=false;}};
async function open(){reopen.disabled=true;try{await mountProtectedFlow(root,channel);}catch{root.textContent='Editor could not start.';receipt.textContent='Fixture failed';reopen.disabled=false;}}
reopen.onclick=open;void open();
})();`;
  if(/<\/script/i.test(code))throw Error('unexpected script end tag in bundle');
  const hash=createHash('sha256').update(code).digest('base64');
  const html=`<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><title>Forge document editor — synthetic UI preview</title><style>body{margin:0;font:14px system-ui,sans-serif;background:#181b20;color:#eee}#banner{padding:16px 20px;background:#252a31;border-bottom:1px solid #484f59}h1{font-size:18px;margin:0 0 7px}#banner p{max-width:900px;margin:6px 0;line-height:1.45}button,input,select{font:inherit}button{margin:3px;padding:6px 10px;border:1px solid #717780;border-radius:5px;background:#e6e8eb;color:#191b1f;cursor:pointer}button:disabled{opacity:.5;cursor:default}#editor>header{padding:10px 16px;background:#303640;position:sticky;top:0;z-index:2}#editor>header input,#editor>header select{padding:6px;margin:3px}#editor output{margin:8px}#editor>div{padding:10px}#receipt{margin-left:10px;color:#b6d2c4}</style></head><body><section id="banner"><h1>Forge document editor · synthetic UI preview</h1><p>Document-only preview using the actual protected editor code with an in-memory test channel. Not the combined Forge Workspace: no native broker, encryption, identity, review history or durable storage. Use sample text only. Reloading this HTML loses every edit and saved revision.</p><button id="reopen" disabled>Reopen saved sample after closing editor</button><output id="receipt">No revision saved yet</output></section><main id="editor"></main><script>${code}</script></body></html>\n`;
  writeFileSync(output,html,{flag:'wx'});
  console.log('Synthetic document UI fixture:',output);
}finally{rmSync(temp,{recursive:true,force:true});}
