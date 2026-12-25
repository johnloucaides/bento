// Translate pinned Alpine minirootfs into Linux newc entirely in the guest iframe.
// No archive path is written on the host. SUID/SGID and device entries are excluded.
const enc=new TextEncoder(),dec=new TextDecoder()
const utf=b=>dec.decode(b)
function nameOf(s){s=s.replace(/^(\.\/)+/,'').replace(/\/+$/,'');if(s==='.')return '';if(!s)return '';if(s.startsWith('/')||s.split('/').some(x=>!x||x==='.'||x==='..')||s.includes('\0')||s.length>4096)throw Error('Unsafe tar path');return s}
const str=b=>utf(b.subarray(0,b.indexOf(0)<0?b.length:b.indexOf(0)))
function oct(b){const v=str(b).trim();if(!/^[0-7]*$/.test(v))throw Error('Invalid tar integer');return parseInt(v||'0',8)}
async function ungzip(bytes){const r=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(),chunks=[];let n=0;try{while(true){const {done,value}=await r.read();if(done)break;n+=value.length;if(n>32*1024*1024)throw Error('Alpine expansion limit');chunks.push(value)}}finally{await r.cancel().catch(()=>{})}const all=new Uint8Array(n);let off=0;for(const b of chunks){all.set(b,off);off+=b.length}return all}
export async function alpineInitramfs(bytes,adapter){
 const tar=await ungzip(bytes),entries=new Map();let p=0,longName='',longLink=''
 for(let count=0;p+512<=tar.length;count++){
  if(count>20000)throw Error('Tar entry limit')
  const h=tar.subarray(p,p+512);if(h.every(x=>!x))break
  const checksum=h.reduce((a,b,i)=>a+(i>=148&&i<156?32:b),0);if(checksum!==oct(h.subarray(148,156)))throw Error('Tar header checksum')
  const size=oct(h.subarray(124,136)),mode=oct(h.subarray(100,108))&0o1777,type=String.fromCharCode(h[156]||48)
  // GNU tar uses the prefix field for different metadata. Only ustar has a path prefix.
  const prefix=str(h.subarray(257,263))==='ustar'?str(h.subarray(345,500)):''
  const name=longName||(prefix?prefix+'/':'')+str(h.subarray(0,100)),link=longLink||str(h.subarray(157,257))
  const start=p+512;p=start+Math.ceil(size/512)*512;if(p>tar.length)throw Error('Truncated tar')
  const data=tar.subarray(start,start+size)
  if(type==='L'){longName=str(data).replace(/\n$/,'');continue}
  if(type==='K'){longLink=str(data).replace(/\n$/,'');continue}
  longName='';longLink=''
  if(!['0','1','2','5'].includes(type)){if(['3','4','6'].includes(type))continue;throw Error('Unsupported tar entry type '+type)}
  const key=nameOf(name);if(!key)continue
  if(entries.has(key))throw Error('Duplicate tar path '+key)
  entries.set(key,{type,mode,data,link})
 }
 if(!entries.has('bin/busybox')||!entries.has('etc/alpine-release'))throw Error('Not an Alpine minirootfs')
 for(const [k,e] of entries)if(e.type==='1'){const target=entries.get(nameOf(e.link));if(!target||target.type!=='0')throw Error('Unsupported hard link');e.type='0';e.data=target.data}
 for(const k of ['dev','proc','sys','tmp','home','opt','sbin'])if(!entries.has(k))entries.set(k,{type:'5',mode:k==='tmp'?0o1777:0o755,data:new Uint8Array()})
 for(const [path,line] of [['etc/passwd','lab:x:1000:1000:Linux lab:/home/lab:/bin/sh'],['etc/group','lab:x:1000:']]){
  const e=entries.get(path);if(!e||e.type!=='0')throw Error('Missing '+path)
  const text=utf(e.data);if(text.split('\n').some(l=>l.startsWith('lab:')||l.split(':')[2]==='1000'))throw Error('Guest UID/GID collision')
  e.data=enc.encode(text.replace(/\n?$/,'\n')+line+'\n')
 }
 entries.set('home/lab',{type:'5',mode:0o755,data:new Uint8Array(),uid:1000,gid:1000})
 const parts=[];let offset=0,ino=0
 const add=b=>{parts.push(b);offset+=b.length;if(offset>48*1024*1024)throw Error('Alpine initramfs limit')}
 const align=()=>{if(offset%4)add(new Uint8Array(4-offset%4))}
 function file(name,mode,data,uid=0,gid=0){
  const path=enc.encode(name+'\0'),fields=[++ino,mode,uid,gid,1,0,data.length,0,0,0,0,path.length,0]
  add(enc.encode('070701'+fields.map(n=>n.toString(16).padStart(8,'0')).join('')));add(path);align();add(data);align()
 }
 // Directory entries precede children. Never follow symlinks while producing this archive.
 const ordered=[...entries].sort((a,b)=>(a[1].type==='5'?0:1)-(b[1].type==='5'?0:1)||a[0].split('/').length-b[0].split('/').length||a[0].localeCompare(b[0]))
 for(const [name,e] of ordered){if(name==='init'||name==='sbin/bento-drop')continue
  if(e.type==='5')file(name,0o040000|e.mode,new Uint8Array(),e.uid,e.gid)
  else if(e.type==='2')file(name,0o120777,enc.encode(e.link))
  else file(name,0o100000|e.mode,e.data)
 }
 file('TRAILER!!!',0,new Uint8Array())
 // Kernel supports concatenated newc/gzip initramfs segments.
 add(new Uint8Array(adapter))
 const result=new Uint8Array(offset);let q=0;for(const b of parts){result.set(b,q);q+=b.length}return result.buffer
}
