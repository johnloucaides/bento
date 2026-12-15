// Synthetic fixture only: package both existing editor surfaces, not an installed host.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
if(process.argv.length!==3)throw Error('usage: build-combined-ui-demo.mjs NEW_OUTPUT.html');
const output=resolve(process.argv[2]);if(existsSync(output))throw Error('output already exists');
const temp=mkdtempSync(join(tmpdir(),'bento-combined-ui-'));
try{
 const compiler=join(root,'slides/node_modules/.bin/tsc');
 execFileSync(compiler,['--strict','--noUnusedLocals','--noUnusedParameters','--isolatedModules','--target','ES2022','--module','commonjs','--moduleResolution','node','--lib','ES2022,DOM,DOM.Iterable','--rewriteRelativeImportExtensions','--rootDir','.','--outDir',temp,'protected-workspace/test-fixtures/combined-ui-demo.ts'],{cwd:root,stdio:'inherit'});
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):e.name.endsWith('.js')?[join(dir,e.name)]:[]);
 const factories=walk(temp).sort().map(p=>`${JSON.stringify(relative(temp,p).split(sep).join('/'))}:function(module,exports,require){\n${readFileSync(p,'utf8')}\n}`).join(',\n');
 const code=`(()=>{'use strict';
const factories={${factories}},cache=new Map();
function load(id){if(cache.has(id))return cache.get(id).exports;if(!Object.hasOwn(factories,id))throw Error('unknown bundled module');const m={exports:{}};cache.set(id,m);function require(path){if(!path.startsWith('.'))throw Error('external module denied');const parts=id.split('/');parts.pop();for(const p of path.split('/')){if(p==='.')continue;if(p==='..'){if(!parts.length)throw Error('outside bundle');parts.pop();}else parts.push(p);}const target=parts.join('/');return load(target.endsWith('.js')?target:target+'.js');}factories[id](m,m.exports,require);return m.exports;}
const {mountCombinedDemo,serializeWorkspaceHTML}=load('protected-workspace/test-fixtures/combined-ui-demo.js');
const library=document.querySelector('#library'),editor=document.querySelector('#editor'),status=document.querySelector('#status');
try{
 const data=document.querySelector('#workspace-data');
 if(!(data instanceof HTMLTemplateElement))throw Error('missing workspace data');
 const snapshot=data.content.textContent;
 const shell='<!doctype html>\\n'+document.documentElement.outerHTML;
 // Only export the pristine shell, with its original hashed script and CSP.
 // The browser downloads a new file; it does not overwrite the source HTML.
 function save(snapshot){
  const html=serializeWorkspaceHTML(shell,snapshot),url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='forge-workspace-saved.html';document.body.append(a);
  try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
 }
 mountCombinedDemo(library,editor,status,snapshot==='null'?undefined:snapshot,save);
}catch{library.replaceChildren();editor.replaceChildren();status.textContent='Workspace could not open: invalid or unsupported saved data. No content was loaded.';}

})();`;
 if(/<\/script/i.test(code))throw Error('unexpected script end tag');
 const hash=createHash('sha256').update(code).digest('base64');
 const html=`<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><title>Forge Workspace — combined UI fixture</title><style>body{margin:0;background:#181b20;color:#eee;font:14px system-ui,sans-serif}header#banner,#library{padding:16px 20px;background:#252a31;border-bottom:1px solid #474e58}h1{font-size:20px;margin:0 0 8px}h2{font-size:16px;margin:0 0 8px}p{line-height:1.5}#banner p{max-width:950px;margin:6px 0}#status{color:#b6d2c4}button,input,select,textarea{font:inherit}button{margin:3px;padding:6px 10px;border:1px solid #717780;border-radius:5px;background:#e6e8eb;color:#191b1f;cursor:pointer}button:disabled{opacity:.5;cursor:default}#library ul{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:6px}#library li{display:flex;flex-wrap:wrap;align-items:center;gap:10px;background:#303640;border-radius:6px;padding:8px 12px}#library li strong{min-width:180px}#library li span{flex:1;color:#c5cad2}#editor{padding:12px}#editor>header{position:sticky;top:0;z-index:2;padding:10px;background:#303640}#editor input,#editor select,#editor textarea{padding:6px;margin:3px;max-width:90%}#editor>section{padding:10px;background:#303640;max-width:1080px}#editor label{display:block;margin:8px 0}#editor label textarea{display:block;width:90%;max-width:700px}#editor output{margin:8px}</style></head><body><header id="banner"><h1>Forge Workspace · combined UI preview</h1><p>Synthetic document and presentation library with a restricted sample slide model. Save revisions, close the editor, then select Save workspace HTML to download a new self-contained file. Reopen the downloaded file to recover saved content. Only latest committed content is included, not revision history or undo. Plaintext sample data only: no native broker, encryption, authenticated reviews or production isolation.</p><output id="status">Loading sample library…</output></header><section id="library"></section><main id="editor"></main><template id="workspace-data">null</template><script>${code}</script></body></html>\n`;
 writeFileSync(output,html,{flag:'wx'});console.log('Combined synthetic UI fixture:',output);
}finally{rmSync(temp,{recursive:true,force:true});}
