import {encode91} from './lab-codec.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import {execFileSync} from 'node:child_process'
const [manifest,out,esbuild]=process.argv.slice(2)
if(!manifest||!out||!esbuild)throw Error('Usage: node pack-frame.mjs reviewed-assets.json new-frame.html /path/to/pinned/esbuild')
const pin=JSON.parse(fs.readFileSync(manifest,'utf8'))
const root=path.dirname(path.resolve(manifest))
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
const names={v86:'libv86.js',xterm:'xterm.js',css:'xterm.css',wasm:'v86.wasm',bios:'bios.bin',vgaBios:'vgabios.bin',kernel:'bzImage',initrd:'initramfs.cpio.gz',packages:'packages.json',downloads:'downloads.json',alpineAdapter:'alpine-adapter.cpio.gz'}
const limits={v86:16,xterm:8,css:1,wasm:32,bios:2,vgaBios:2,kernel:32,initrd:64,packages:32,downloads:1,alpineAdapter:1}
const files={}
for(const [k,n] of Object.entries(names)){
 const item=pin.assets?.[k];if(!item||! /^[a-f0-9]{64}$/.test(item.sha256))throw Error('Missing reviewed digest: '+k)
 const f=fs.realpathSync(path.resolve(root,item.path));if(!fs.statSync(f).isFile()||fs.statSync(f).size>limits[k]*1024*1024)throw Error('Asset limit: '+k)
 const b=fs.readFileSync(f);if(!b.length||hash(b)!==item.sha256)throw Error('Digest mismatch: '+k);files[k]=b
}
if(!/^[a-f0-9]{64}$/.test(pin.esbuildSha256??'')||hash(fs.readFileSync(esbuild))!==pin.esbuildSha256)throw Error('Bundler pin mismatch')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'bento-lab-'))
try{
 fs.copyFileSync(new URL('./session.mjs',import.meta.url),path.join(tmp,'session.mjs'))
 fs.copyFileSync(new URL('./lab-config.mjs',import.meta.url),path.join(tmp,'lab-config.mjs'))
 for(const f of ['lab-downloads.mjs','alpine-initramfs.mjs','lab-codec.mjs'])fs.copyFileSync(new URL('./'+f,import.meta.url),path.join(tmp,f))
 fs.copyFileSync(new URL('./frame-entry.mjs',import.meta.url),path.join(tmp,'entry.mjs'))
 execFileSync(esbuild,['entry.mjs','--bundle','--platform=browser','--format=iife','--minify','--legal-comments=inline','--outfile=out.js'],{cwd:tmp,timeout:120000})
 const js=fs.readFileSync(path.join(tmp,'out.js'),'utf8'),css=files.css.toString('utf8')
 // Use the upstream classic browser distributions as-is, not the Node-capable ESM bundle.
 const scripts=[files.v86.toString('utf8'),files.xterm.toString('utf8'),js];
 if(scripts.some(s=>/<\/script/i.test(s))||/<\/style/i.test(css))throw Error('Unsafe inline bundle delimiter; review bundler output')
 const hashes=scripts.map(s=>"'sha256-"+crypto.createHash('sha256').update(s).digest('base64')+"'").join(' ')
 const payloads={}
 const data={encoding:'b91',sizes:{},packages:{},downloads:JSON.parse(files.downloads.toString('utf8'))}
 for(const k of ['wasm','bios','vgaBios','kernel','initrd','alpineAdapter']){
  payloads[k]=encode91(files[k],'b91');data.sizes[k]=files[k].length
 }
 for(const [id,entry] of Object.entries(JSON.parse(files.packages.toString('utf8')))){
  if(!['jq','tree','lua','sqlite'].includes(id))throw Error('Unexpected built-in package '+id)
  const {data:base64,...meta}=entry,b=Buffer.from(base64,'base64')
  if(meta.encoding!=='gzip-blp'||b.length!==meta.size||hash(b)!==meta.sha256)throw Error('Built-in package digest mismatch')
  payloads['pkg-'+id]=encode91(b,'b91');data.packages[id]=meta
 }
 const blocks=Object.entries(payloads).map(([k,s])=>'<script type="application/bento-b91" id="lab-bytes-'+k+'">'+s+'</script>').join('')
 console.log('Frame asset carrier: b91 script text; binary built-in packages',Object.fromEntries(Object.entries(payloads).map(([k,s])=>[k,s.length])))
 const csp="default-src 'none'; script-src "+hashes+" 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src blob:"
 const html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><style>'+css+'\nhtml,body,#term{height:100%;margin:0;background:#101820;color:#fff;overflow:hidden}#status{height:24px;padding:4px;font:14px monospace}#term{height:calc(100% - 32px)}</style></head><body><div id="status" role="status">Booting local Linux…</div><div id="term"></div><script type="application/json" id="lab-config"></script><script type="application/json" id="lab-assets">'+JSON.stringify(data)+'</script>'+blocks+scripts.map(s=>'<script>'+s+'</script>').join('')+'</body></html>'
 fs.writeFileSync(out,html,{flag:'wx'})
 fs.writeFileSync(out+'.downloads.json',files.downloads,{flag:'wx'})
 fs.writeFileSync(out+'.sha256',hash(html)+'\n',{flag:'wx'})
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
