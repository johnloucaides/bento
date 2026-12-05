import { DOWNLOADS } from './lab-downloads.generated'
import { fetchBundle, bundleFromBytes, requiredDownloads, resolveBundles } from './lab-downloads.mjs'
import type { EmbedElement } from './model'
import { LAB_FRAME } from './lab-frame.generated'
import { normalizeLabConfig, dependencyFromBytes, LAB_PACKAGES, DISTROS, type LabDependency, type LabConfig } from './lab-config.mjs'
const PLACEHOLDER = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1000 400\"><rect width=\"1000\" height=\"400\" rx=\"12\" fill=\"#101820\"/><rect width=\"1000\" height=\"55\" fill=\"#254650\"/><text x=\"24\" y=\"37\" font-size=\"24\" fill=\"#ffffff\">Linux lab — offline</text><text x=\"24\" y=\"115\" font-size=\"24\" fill=\"#68d5c2\">Start the lab in the terminal-enabled presentation.</text><text x=\"24\" y=\"170\" font-size=\"20\" fill=\"#ffffff\">The guest resets when closed or when leaving the slide.</text></svg>"
export function makeLabElement(id: string, width: number, height: number): EmbedElement {
  return { type:'embed',id,name:'Linux lab',x:width*.055,y:height*.2,w:width*.89,h:height*.68,rotation:0,opacity:1,app:'bento/linux-lab',view:PLACEHOLDER,doc:{format:'bento/linux-lab',version:1} }
}
// Only one lab runs at once. Source configuration is inert JSON, never host JavaScript or markup.
export function isLabElement(el: {type:string}): el is EmbedElement { return el.type==='embed' && (el as EmbedElement).app==='bento/linux-lab' }

type ActiveLab={id:string;host:HTMLElement;frame:HTMLIFrameElement;panel:HTMLElement;visible:boolean;close:()=>void;show:(on:boolean)=>void}
let active: ActiveLab | undefined
const buttons=new Set<()=>void>()
const notify=()=>{for(const refresh of buttons)refresh()}
export function stopLabFrames() { active?.close() }
async function openLab(el: EmbedElement, host: HTMLElement, trigger: HTMLButtonElement, toggle: boolean) {
  if (!host.isConnected || el.url || el.live) return
  if (active?.id===el.id && active.host===host && active.frame.isConnected) {
    active.show(toggle ? !active.visible : true)
    return
  }
  let config: LabConfig
  try { config=normalizeLabConfig(el.doc); await resolveBundles(config,DOWNLOADS) } catch(e) { window.alert(String(e)); return }
  if (!host.isConnected) return
  if ((config.setup || config.dependencies.length || config.downloaded.length) && !window.confirm('Start this offline Linux lab? It contains a first-use script or executable dependencies supplied by the deck author. They run only inside the guest; proceed only if you trust them.')) return
  stopLabFrames()
  const panel=document.createElement('div')
  panel.dataset.bentoLabPanel='true'
  panel.setAttribute('role','region');panel.setAttribute('aria-label','Linux terminal')
  panel.style.cssText='position:fixed;inset:7% 5% 80px;z-index:2147483643;box-shadow:0 16px 80px #000a;border:1px solid #688995;border-radius:12px;overflow:hidden;background:#101820;display:flex;flex-direction:column'
  const bar=document.createElement('div');bar.style.cssText='display:flex;gap:12px;background:#254650;padding:8px;color:white'
  const minimize=document.createElement('button');minimize.type='button';minimize.textContent='Back to slide';minimize.title='Minimize terminal without resetting'
  const close=document.createElement('button');close.type='button';close.textContent='Close / reset lab'
  for(const b of [minimize,close])b.style.cssText='background:#254650;color:white;border:1px solid #9eb3bc;border-radius:5px;padding:8px;font:15px system-ui;cursor:pointer'
  bar.append(minimize,close)
  const frame=document.createElement('iframe')
  frame.setAttribute('sandbox','allow-scripts')
  frame.setAttribute('referrerpolicy','no-referrer')
  frame.setAttribute('title','Isolated Linux lab')
  frame.style.cssText='flex:1;width:100%;border:0;min-height:0'
  const marker='<script type="application/json" id="lab-config"></script>'
  if(!LAB_FRAME.includes(marker))throw Error('Missing configuration slot')
  const inert=JSON.stringify(config).replace(/</g,'\\u003c')
  frame.srcdoc=LAB_FRAME.replace(marker,()=>'<script type="application/json" id="lab-config">'+inert+'</script>')
  let timer=0
  const state:ActiveLab={id:el.id,host,frame,panel,visible:true,close:()=>{},show:()=>{}}
  state.close=()=>{window.clearTimeout(timer);panel.remove();if(active===state)active=undefined;notify()}
  state.show=(on:boolean)=>{state.visible=on;panel.style.display=on?'flex':'none';notify();if(on)frame.focus();else trigger.focus()}
  active=state
  minimize.addEventListener('click',e=>{e.stopPropagation();state.show(false)})
  close.addEventListener('click',e=>{e.stopPropagation();state.close();trigger.focus()})
  panel.append(bar,frame);host.append(panel)
  timer=window.setTimeout(state.close,10*60*1000)
  notify()
}
export function mountLabControl(node: HTMLElement, el: EmbedElement) {
  const cfg=el.doc as {format?:unknown;version?:unknown}|undefined
  if(!cfg||cfg.format!=='bento/linux-lab'||cfg.version!==1||el.url||el.live)return
  const start=document.createElement('button')
  start.type='button';start.textContent='Start Linux lab'
  start.style.cssText='position:absolute;left:16px;bottom:16px;padding:12px;background:#254650;color:white;border:1px solid white;border-radius:6px;font-size:22px;z-index:2'
  node.appendChild(start)
  start.addEventListener('click',ev=>{ev.stopPropagation();const host=node.closest<HTMLElement>('.bento-present-overlay');if(host&&node.closest('.reveal .slides section.present'))openLab(el,host,start,false)})
}
// Editor and presenter use the same runtime. The iframe stays mounted when minimized.
export function floatingLabButton(host: HTMLElement, current:()=>EmbedElement|undefined) {
  const b=document.createElement('button')
  b.type='button';b.textContent='>_'
  b.style.cssText='position:fixed;right:18px;bottom:18px;z-index:2147483644;width:52px;height:48px;border:1px solid #9eb3bc;border-radius:12px;background:rgba(16,24,32,.58);color:#aef8e7;font:bold 21px monospace;backdrop-filter:blur(4px);cursor:pointer'
  const hover=(on:boolean)=>{b.style.background=on?'rgba(16,24,32,.95)':'rgba(16,24,32,.58)'}
  b.addEventListener('mouseenter',()=>hover(true));b.addEventListener('mouseleave',()=>hover(false));b.addEventListener('focus',()=>hover(true));b.addEventListener('blur',()=>hover(false))
  b.addEventListener('click',e=>{e.stopPropagation();const el=current();if(el)openLab(el,host,b,true)})
  host.append(b)
  const refresh=()=>{
    if(!host.isConnected){buttons.delete(refresh);return}
    const el=current();b.hidden=!el||!!el.url||!!el.live
    const running=!!el&&active?.id===el.id&&active.host===host
    const visible=running&&!!active?.visible
    const label=visible?'Hide Linux terminal':running?'Resume Linux terminal':'Open Linux terminal'
    b.title=label;b.setAttribute('aria-label',label);b.setAttribute('aria-pressed',String(visible))
    b.textContent=running?(visible?'−':'›_'):'>_'
    b.style.borderColor=running?'#68d5c2':'#9eb3bc'
  }
  buttons.add(refresh);b.hidden=true
  // Do not dereference Reveal before its constructor has initialized.
  queueMicrotask(refresh)
  return refresh
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopLabFrames()})

/** Editor-only config, stored on the native lab element; never executed by this dialog. */
export function configureLab(el: EmbedElement, save: (config:LabConfig)=>void) {
  let config: LabConfig
  try { config=normalizeLabConfig(el.doc) } catch(e) { window.alert(String(e)); return }
  const dialog=document.createElement('dialog')
  dialog.style.cssText='width:min(760px,90vw);max-height:85vh;overflow:auto;color:#eef6fa;background:#16252e;border:1px solid #647984;border-radius:12px;padding:20px;font:15px system-ui'
  const heading=document.createElement('h2');heading.textContent='Linux configuration'
  const help=document.createElement('p');help.textContent='First-use setup runs once on each fresh guest boot, as the non-root lab user. No network. Select offline packages to install at guest boot; imported files are also supported. Git and SSH servers listen only inside the guest on 127.0.0.1; they do not expose host ports. This is cloud-init-style shell user data, not a full cloud-init implementation.'
  const packageField=document.createElement('fieldset');packageField.style.cssText='margin:12px 0 20px;border:1px solid #647984;border-radius:8px;padding:12px'
  const legend=document.createElement('legend');legend.textContent='Additional Linux packages';packageField.append(legend)
  const note=document.createElement('p');note.textContent='Built-in packages are always available. Extra packages download on Save and become part of the HTML. Installation occurs before first-use setup.';packageField.append(note)
  const distroLabel=document.createElement('label');distroLabel.textContent='Linux distribution';distroLabel.style.cssText='display:block;margin:12px 0'
  const distro=document.createElement('select');distro.setAttribute('aria-label','Linux distribution');for(const d of DISTROS){const opt=document.createElement('option');opt.value=d.id;opt.textContent=d.name;distro.append(opt)}distro.value=config.distro;distroLabel.append(distro)
  let downloaded=[...config.downloaded]
  const selected=new Set(config.packages)
  for(const pkg of LAB_PACKAGES){const row=document.createElement('label');row.style.cssText='display:flex;align-items:center;gap:10px;margin:10px 0';const check=document.createElement('input');check.type='checkbox';check.checked=selected.has(pkg.id);check.setAttribute('aria-label','Install '+pkg.name);check.addEventListener('change',()=>{if(check.checked)selected.add(pkg.id);else selected.delete(pkg.id)});const info=document.createElement('span');info.textContent=pkg.name+' '+pkg.version+' — '+pkg.description+(pkg.download?' (download)':' (built in)');row.append(check,info);packageField.append(row)}
  const label=document.createElement('label');label.textContent='First-use shell script';label.htmlFor='bento-lab-setup'
  const setup=document.createElement('textarea');setup.id='bento-lab-setup';setup.value=config.setup;setup.rows=12;setup.spellcheck=false;setup.style.cssText='display:block;width:100%;box-sizing:border-box;font:14px monospace;background:#0f1920;color:#e4faf5;margin:8px 0 16px;padding:8px'
  const depLabel=document.createElement('p');depLabel.textContent='Offline dependencies (static x86-32 executables or /bin/sh scripts; 512 KiB each, 2 MiB total)'
  const input=document.createElement('input');input.type='file';input.multiple=true;input.setAttribute('aria-label','Add offline dependency files')
  const list=document.createElement('div'),status=document.createElement('p');status.setAttribute('role','status')
  let deps: LabDependency[]=config.dependencies
  const refresh=()=>{list.replaceChildren();for(const dep of deps){const row=document.createElement('p');const name=document.createElement('span');name.textContent=dep.name+' ';const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.addEventListener('click',()=>{deps=deps.filter(x=>x!==dep);refresh()});row.append(name,remove);list.append(row)}}
  refresh()
  const apply=document.createElement('button');apply.textContent='Save Linux configuration'
  input.addEventListener('change',async()=>{input.disabled=true;apply.disabled=true;try{const files=Array.from(input.files??[]);if(files.length+deps.length>16||files.some(f=>f.size>512*1024))throw Error('Dependency count or size limit');const additions=await Promise.all(files.map(async f=>dependencyFromBytes(f.name,new Uint8Array(await f.arrayBuffer()))));deps=normalizeLabConfig({...config,dependencies:[...deps,...additions]}).dependencies;status.textContent='Dependencies embedded locally';refresh()}catch(e){status.textContent=String(e)}finally{input.value='';input.disabled=false;apply.disabled=false}})
  const cancel=document.createElement('button');cancel.textContent='Cancel';cancel.style.marginLeft='12px'
  const manual=document.createElement('div');manual.style.cssText='margin:12px 0';const link=document.createElement('a');link.href=DOWNLOADS.alpine.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Download Alpine from its official mirror';const archive=document.createElement('input');archive.type='file';archive.accept='.gz';archive.setAttribute('aria-label','Import official Alpine archive');manual.append(link,document.createTextNode(' — if direct download is blocked, import the exact archive here. '),archive);manual.hidden=distro.value!=='alpine';distro.addEventListener('change',()=>{manual.hidden=distro.value!=='alpine'})
  archive.addEventListener('change',async()=>{try{const f=archive.files?.[0];if(!f)return;if(f.size!==DOWNLOADS.alpine.size)throw Error('Unexpected Alpine archive size');apply.disabled=true;const b=await bundleFromBytes('alpine',new Uint8Array(await f.arrayBuffer()),DOWNLOADS);downloaded=downloaded.filter(x=>x.id!=='alpine').concat(b);status.textContent='Verified Alpine archive embedded locally'}catch(e){status.textContent=String(e)}finally{apply.disabled=false;archive.value=''}})
  apply.addEventListener('click',async()=>{apply.disabled=true;cancel.disabled=true;distro.disabled=true;input.disabled=true;archive.disabled=true;for(const c of packageField.querySelectorAll('input'))c.disabled=true;try{let next=normalizeLabConfig({...config,setup:setup.value,distro:distro.value,downloaded,packages:[...selected],dependencies:deps});for(const id of requiredDownloads(next)){if(!downloaded.some(b=>b.id===id)){status.textContent='Downloading and verifying '+id+'…';downloaded.push(await fetchBundle(id,DOWNLOADS))}}next=normalizeLabConfig({...next,downloaded});await resolveBundles(next,DOWNLOADS);save(next);stopLabFrames();dialog.close()}catch(e){status.textContent=String(e)+' — for Alpine, use the official archive import if needed.'}finally{apply.disabled=false;cancel.disabled=false;distro.disabled=false;input.disabled=false;archive.disabled=false;for(const c of packageField.querySelectorAll('input'))c.disabled=false}})
  cancel.addEventListener('click',()=>dialog.close())
  dialog.addEventListener('close',()=>dialog.remove(),{once:true})
  dialog.append(heading,help,distroLabel,manual,packageField,label,setup,depLabel,input,list,status,apply,cancel);document.body.append(dialog);dialog.showModal()
}
