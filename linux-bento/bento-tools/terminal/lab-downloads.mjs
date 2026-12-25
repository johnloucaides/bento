import {encodeParts,decodeParts} from './lab-codec.mjs'
// Only build-pinned URLs. Editor acquires data; runtime verifies it with no network.
const MAX=12*1024*1024
export function requiredDownloads(c){return [...(c.distro==='alpine'?['alpine']:[]),...['zstd','git','ssh'].filter(id=>c.packages.includes(id))]}
async function check(id,bytes,manifest){
 const m=packageMeta(id,bytes,manifest);if(!m||bytes.length!==m.size||bytes.length>MAX||!globalThis.crypto?.subtle)throw Error('Missing or invalid pinned bundle: '+id)
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')
 if(hash!==m.sha256)throw Error('Checksum mismatch: '+id)
 return bytes
}
export async function bundleFromBytes(id,bytes,manifest){
 await check(id,bytes,manifest)
 return {id,encoding:'b91-json',parts:encodeParts(bytes)}
}
export async function bundleBytes(bundle,manifest){
 const bytes=decodeParts(bundle.parts,bundle.encoding,MAX)
 return check(bundle.id,bytes,manifest)
}
export async function fetchBundle(id,manifest){
 const m=manifest[id];if(!m||!/^https:\/\/(dl-cdn\.alpinelinux\.org\/alpine\/v3\.22\/releases\/x86\/alpine-minirootfs-3\.22\.8-x86\.tar\.gz|bento-lab-preview\.onrender\.com\/lab-bundles\/(?:(?:zstd|git|ssh)-[a-f0-9]{64}\.blp\.gz))$/.test(m.url))throw Error('Unapproved bundle URL')
 const response=await fetch(m.url,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(120000)})
 if(!response.ok||!response.body)throw Error('Download failed: '+response.status)
 const reader=response.body.getReader(),chunks=[];let n=0
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>m.size||n>MAX)throw Error('Bundle size limit');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}
 const bytes=new Uint8Array(n);let p=0;for(const b of chunks){bytes.set(b,p);p+=b.length}
 return bundleFromBytes(id,bytes,manifest)
}
export async function resolveBundles(config,manifest){
 const result={}
 for(const id of requiredDownloads(config)){const b=config.downloaded.find(x=>x.id===id);if(!b)throw Error('Download '+id+' in Linux configuration before starting');result[id]=await bundleBytes(b,manifest)}
 return result
}

// Inflate only hash-verified bundle bytes, with a manifest-pinned output length.
export async function decodePackage(bytes,meta){
 if(!meta||!['json','gzip-json','gzip-blp'].includes(meta.encoding??'json'))throw Error('Unknown package encoding')
 const expected=meta.expandedSize??bytes.length
 if(!Number.isSafeInteger(expected)||expected<1||expected>32*1024*1024)throw Error('Expanded package limit')
 if(meta.encoding==='gzip-json'||meta.encoding==='gzip-blp'){
  const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(),chunks=[];let n=0
  try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>expected)throw Error('Expanded package size exceeded');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}
  if(n!==expected)throw Error('Expanded package length mismatch')
  bytes=new Uint8Array(n);let p=0;for(const b of chunks){bytes.set(b,p);p+=b.length}
 }else if(bytes.length!==expected)throw Error('Package length mismatch')
 if(meta.encoding==='gzip-blp')return parseBinaryPackage(bytes)
 const entries=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
 if(!Array.isArray(entries)||!entries.length||entries.length>64)throw Error('Invalid package catalog')
 return entries
}

// BLP1: magic, LE uint32 header length, UTF-8 JSON directory, raw file bytes.
// The directory may describe only bounded bin/lib files and direct aliases.
// Byte spans must be contiguous; no paths are written to the host.
export function parseBinaryPackage(bytes){
 if(bytes.length<10||String.fromCharCode(...bytes.subarray(0,4))!=='BLP1')throw Error('Invalid binary package magic')
 const h=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true),start=8+h
 if(h<2||h>65536||start>bytes.length)throw Error('Invalid package directory size')
 const list=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(8,start)))
 if(!Array.isArray(list)||!list.length||list.length>64)throw Error('Invalid package directory')
 const seen=new Set();let cursor=0
 const entries=list.map(e=>{
  if(!e||typeof e.path!=='string'||! /^(bin|lib)\/[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(e.path)||seen.has(e.path))throw Error('Invalid package path')
  seen.add(e.path)
  if(typeof e.link==='string'){if(!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(e.link)||'offset' in e||'length' in e)throw Error('Invalid package alias');return {path:e.path,link:e.link}}
  if(e.offset!==cursor||!Number.isSafeInteger(e.length)||e.length<1||e.length>8*1024*1024||start+cursor+e.length>bytes.length)throw Error('Invalid package span')
  const data=bytes.subarray(start+cursor,start+cursor+e.length);cursor+=e.length
  return {path:e.path,data}
 })
 if(start+cursor!==bytes.length)throw Error('Trailing package bytes')
 for(const e of entries)if(e.link&&!entries.some(t=>t.path===e.path.split('/')[0]+'/'+e.link&&t.data instanceof Uint8Array))throw Error('Invalid package alias target')
 return entries
}

const LEGACY_ZSTD=[{size:3220099,sha256:'d7d6586924d420ac0babc5da84e3279ef7692eaf8ebf3ab6a706932ccf871c18',encoding:'json',expandedSize:3220099},{size:3225603,sha256:'729ab7f0228bf281dab186c406793a7c877433ac5bbab59ad352f448ded4cd6a',encoding:'json',expandedSize:3225603}]
export function packageMeta(id,bytes,manifest){const m=manifest[id];return m&&m.size===bytes.length?m:id==='zstd'?LEGACY_ZSTD.find(x=>x.size===bytes.length):m}
