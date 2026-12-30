import {decode91} from './lab-codec.mjs'
import {createLab} from './session.mjs'
import {resolveBundles,decodePackage,packageMeta} from './lab-downloads.mjs'
import {alpineInitramfs} from './alpine-initramfs.mjs'
import {normalizeLabConfig,appendLabOverlay} from './lab-config.mjs'
const status=document.getElementById('status')
const V86=globalThis.V86, Terminal=globalThis.Terminal
if(typeof V86!=='function'||typeof Terminal!=='function'){status.textContent='Browser distribution did not expose V86 and Terminal';throw Error(status.textContent)}
const term=new Terminal({cols:76,rows:15,fontSize:16,scrollback:2000,allowProposedApi:false,theme:{background:'#101820',foreground:'#68d5c2'},linkHandler:{activate:()=>{}}})
term.open(document.getElementById('term'))
const node=document.getElementById('lab-assets')
const assets=JSON.parse(node.textContent);node.remove()
function rawAsset(k,size){
 const block=document.getElementById('lab-bytes-'+k)
 if(!block)throw Error('Missing embedded payload '+k)
 const text=block.textContent;block.remove()
 const bytes=decode91(text,'b91',size)
 if(bytes.length!==size)throw Error('Embedded asset length mismatch: '+k)
 return bytes
}
const buf=k=>assets.encoding==='b91'?rawAsset(k,assets.sizes[k]).buffer:Uint8Array.from(atob(assets[k]),c=>c.charCodeAt(0)).buffer
const cfgNode=document.getElementById('lab-config')
const cfg=cfgNode.textContent ? JSON.parse(cfgNode.textContent) : {format:'bento/linux-lab',version:1};cfgNode.remove()
async function boot(){
const config=normalizeLabConfig(cfg),bundles=await resolveBundles(config,assets.downloads)
const catalog={}
for(const id of config.packages){
 if(bundles[id])catalog[id]=await decodePackage(bundles[id],packageMeta(id,bundles[id],assets.downloads))
 else if(assets.packages[id]){
  const meta=assets.packages[id]
  catalog[id]=assets.encoding==='b91'?await decodePackage(rawAsset('pkg-'+id,meta.size),meta):meta
 }
}
const base=config.distro==='alpine'?await alpineInitramfs(bundles.alpine,buf('alpineAdapter')):buf('initrd')
const images={bios:buf('bios'),vgaBios:buf('vgaBios'),kernel:buf('kernel'),initrd:appendLabOverlay(base,config,catalog)}
let serialTail='';let serialCount=0;
const lab=createLab({V86,terminal:term,images,wasmBytes:buf('wasm'),memoryMiB:128,onSerial:b=>{serialCount++;serialTail=(serialTail+String.fromCharCode(b)).slice(-65536)},onLimit:()=>{status.textContent='Output limit reached; close and reset the lab'}})
// Diagnostic interface stays inside the opaque sandbox; no parent bridge.
Object.defineProperty(window,'bentoLabDiagnostics',{value:()=>({...lab.diagnostics(),serialCount,serialTail}),configurable:false});
const timer=setInterval(()=>{const d=lab.diagnostics();if(d.ready&&!d.closed&&!d.limited)status.textContent=serialTail.includes('Offline Linux lab.')?'Linux console ready':'CPU '+(d.instructions??'?')+' instructions · '+d.serialBytes+' serial bytes'},1000);
window.addEventListener('pagehide',()=>{clearInterval(timer);void lab.dispose().catch(()=>{})},{once:true})
lab.start().then(()=>{status.textContent='Emulator initialized — waiting for guest';term.focus()}).catch(e=>{status.textContent='Boot failed: '+String(e)})

}
boot().catch(e=>{status.textContent='Boot failed: '+String(e)})
