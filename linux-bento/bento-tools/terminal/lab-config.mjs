import {encodeParts,decodeParts,JSON_ALPHABET} from './lab-codec.mjs'
// Pure data validation and bounded Linux initramfs overlay. No host code execution.
const MAX_SCRIPT=32768, MAX_FILE=512*1024, MAX_TOTAL=2*1024*1024, MAX_FILES=16
export const LAB_PACKAGES=Object.freeze([{id:'jq',name:'jq',version:'1.8.1',description:'JSON query and transformation'},{id:'tree',name:'tree',version:'2.2.1',description:'Directory tree listing'},{id:'lua',name:'Lua',version:'5.4.8',description:'Lua scripting interpreter and compiler'},{id:'sqlite',name:'SQLite',version:'3.51.3',description:'Local SQL database and CLI'},{id:'zstd',name:'Zstandard',version:'1.5.7',description:'Fast compression and decompression',download:true},{id:'git',name:'Git server',version:'2.53.0',description:'Git CLI, local bare repository and read-only Git daemon on guest loopback port 9418',download:true},{id:'ssh',name:'SSH server',version:'2025.89',description:'Dropbear SSH server and client on guest loopback port 2222; ephemeral key authentication',download:true}].map(Object.freeze))
export const DISTROS=Object.freeze([{id:'buildroot',name:'Buildroot 2026.02.1 (built in)'},{id:'alpine',name:'Alpine Linux 3.22.8 (download)'}].map(Object.freeze))
const packageIDs=new Set(LAB_PACKAGES.map(p=>p.id))
const enc=new TextEncoder()
const nameOK=n=>typeof n==='string'&&/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(n)
function decode(parts,encoding){if(!Array.isArray(parts)||parts.length>32)throw Error('Invalid dependency data');return decodeParts(parts,encoding,MAX_FILE)}
function compatible(b){
 // Shell scripts with known guest interpreter; otherwise a little-endian static x86 ELF32 executable.
 if(b[0]===35&&b[1]===33){
  const line=new TextDecoder().decode(b.subarray(0,128)).split('\n')[0].trim()
  if(line==='#!/bin/sh'||line==='#!/usr/bin/env sh')return true
  return false
 }
 if(b.length<52||b[0]!==127||b[1]!==69||b[2]!==76||b[3]!==70||b[4]!==1||b[5]!==1)return false
 const d=new DataView(b.buffer,b.byteOffset,b.byteLength)
 if(d.getUint16(18,true)!==3||![2,3].includes(d.getUint16(16,true)))return false
 const start=d.getUint32(28,true),size=d.getUint16(42,true),count=d.getUint16(44,true)
 if(!count||size<32||start+size*count>b.length)return false
 let load=false
 for(let i=0;i<count;i++){const type=d.getUint32(start+size*i,true);if(type===3)return false;if(type===1)load=true}
 return load
}
export function dependencyFromBytes(name,bytes){
 if(!nameOK(name)||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>MAX_FILE||!compatible(bytes))throw Error('Use a named static 32-bit x86 Linux executable or #!/bin/sh script (up to 512 KiB)')
 return {name,encoding:'b91-json',parts:encodeParts(bytes)}
}
export function normalizeLabConfig(raw){
 if(!raw||raw.format!=='bento/linux-lab'||raw.version!==1)throw Error('Unsupported Linux lab configuration')
 const setup=raw.setup??'',dependencies=raw.dependencies??[],packages=raw.packages??[],distro=raw.distro??'buildroot',downloaded=raw.downloaded??[]
 if(!DISTROS.some(d=>d.id===distro))throw Error('Unknown Linux distribution')
 if(!Array.isArray(downloaded)||downloaded.length>4)throw Error('Invalid downloaded bundles')
 const bundleIDs=new Set();let encoded=0
 for(const b of downloaded){if(!b||!['alpine','zstd','git','ssh'].includes(b.id)||bundleIDs.has(b.id)||!Array.isArray(b.parts)||!b.parts.length||b.parts.length>512)throw Error('Invalid downloaded bundle');bundleIDs.add(b.id);if(b.encoding!==undefined&&!['base64','b91-json'].includes(b.encoding))throw Error('Invalid bundle encoding');for(const s of b.parts){if(typeof s!=='string'||!s.length||s.length>32768||(b.encoding==='b91-json'?[...s].some(c=>!JSON_ALPHABET.includes(c)):s.length%4||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)))throw Error('Invalid downloaded data');encoded+=s.length;if(encoded>32*1024*1024)throw Error('Downloaded bundle size limit')}}
 if(!Array.isArray(packages)||packages.length>LAB_PACKAGES.length||new Set(packages).size!==packages.length||packages.some(p=>!packageIDs.has(p)))throw Error('Unknown or duplicate offline package')
 if(typeof setup!=='string'||setup.includes('\0')||enc.encode(setup).length>MAX_SCRIPT)throw Error('Setup script size or format')
 if(!Array.isArray(dependencies)||dependencies.length>MAX_FILES)throw Error('Dependency count limit')
 const seen=new Set();let total=0
 for(const d of dependencies){
  if(!d||!nameOK(d.name)||seen.has(d.name))throw Error('Invalid or duplicate dependency name')
  seen.add(d.name);const bytes=decode(d.parts,d.encoding);if(!compatible(bytes))throw Error('Unsupported dependency: '+d.name)
  total+=bytes.length;if(total>MAX_TOTAL)throw Error('Total dependency limit (2 MiB)')
 }
 return {format:'bento/linux-lab',version:1,setup,distro,downloaded:downloaded.filter(b=>b.id==='alpine'?distro==='alpine':packages.includes(b.id)).map(b=>({id:b.id,...(b.encoding?{encoding:b.encoding}:{}),parts:[...b.parts]})),packages:LAB_PACKAGES.filter(p=>packages.includes(p.id)).map(p=>p.id),dependencies:dependencies.map(d=>({name:d.name,...(d.encoding?{encoding:d.encoding}:{}),parts:[...d.parts]}))}
}
export function appendLabOverlay(base,raw,catalog={}){
 const c=normalizeLabConfig(raw)
 if(!c.setup&&!c.dependencies.length&&!c.packages.length)return base
 const chunks=[];let offset=0,ino=0
 const add=b=>{chunks.push(b);offset+=b.length}
 const align=()=>{if(offset%4)add(new Uint8Array(4-offset%4))}
 function file(name,mode,data=new Uint8Array()){
  const path=enc.encode(name+'\0')
  const fields=[++ino,mode,0,0,1,0,data.length,0,0,0,0,path.length,0]
  add(enc.encode('070701'+fields.map(n=>n.toString(16).padStart(8,'0')).join('')))
  add(path);align();add(data);align()
 }
 file('opt/bento-lab',0o040755)
 file('opt/bento-lab/bin',0o040755)
 if(c.packages.length){
  file('opt/bento-lab/packages',0o040755);file('opt/bento-lab/packages/bin',0o040755);file('opt/bento-lab/packages/lib',0o040755)
  const seen=new Map();let total=0
  for(const id of c.packages){const entries=catalog[id];if(!Array.isArray(entries)||!entries.length||entries.length>64)throw Error('Package not embedded: '+id)
   for(const e of entries){if(!e||! /^(bin|lib)\/[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(e.path)||(typeof e.data!=='string'&&!(e.data instanceof Uint8Array)&&typeof e.link!=='string')||(typeof e.data==='string'&&e.data.length>12*1024*1024))throw Error('Invalid package entry')
    if(typeof e.link==='string'){if(!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(e.link)||!entries.some(t=>t.path===e.path.split('/')[0]+'/'+e.link&&(typeof t.data==='string'||t.data instanceof Uint8Array))||seen.has(e.path))throw Error('Invalid package symlink');seen.set(e.path,'link:'+e.link);file('opt/bento-lab/packages/'+e.path,0o120777,enc.encode(e.link));continue}
    const bytes=e.data instanceof Uint8Array?e.data:Uint8Array.from(atob(e.data),c=>c.charCodeAt(0));if(!bytes.length||bytes.length>8*1024*1024)throw Error('Package file size limit')
    if(seen.has(e.path)){const old=seen.get(e.path);if(!(old instanceof Uint8Array)||old.length!==bytes.length||!old.every((v,i)=>v===bytes[i]))throw Error('Conflicting package file: '+e.path);continue}
    total+=bytes.length;if(total>24*1024*1024)throw Error('Package size limit')
    seen.set(e.path,bytes);file('opt/bento-lab/packages/'+e.path,e.path.startsWith('bin/')?0o100555:0o100444,bytes)
   }
  }
  file('opt/bento-lab/packages/installed',0o100444,enc.encode(c.packages.join('\n')+'\n'))
 }
 if(c.setup)file('opt/bento-lab/first-use.sh',0o100444,enc.encode(c.setup.replace(/\r\n/g,'\n')))
 for(const d of c.dependencies)file('opt/bento-lab/bin/'+d.name,0o100555,decode(d.parts,d.encoding))
 file('TRAILER!!!',0)
 const b=new Uint8Array(base),padded=(b.length+3)&~3
 const result=new Uint8Array(padded+offset);result.set(b);let p=padded
 for(const chunk of chunks){result.set(chunk,p);p+=chunk.length}
 return result.buffer
}
