import type { WorkspaceChannel } from './protected-document'
import type { HostExchange } from './protected-channel'
const CHUNK=256*1024, LIMIT=256*1024*1024-65536
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v)
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
function encode(b:Uint8Array){let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)}
function decode(v:unknown,n:number){if(typeof v!=='string'||v.length!==4*Math.ceil(n/3))throw Error('invalid chunk');const s=atob(v);if(s.length!==n)throw Error('invalid chunk');const out=new Uint8Array(n);for(let i=0;i<n;i++)out[i]=s.charCodeAt(i);return out}
function utf8Length(s:string){let n=0;for(let i=0;i<s.length;i++){const cp=s.charCodeAt(i);if(cp<128)n++;else if(cp<2048)n+=2;else if(cp>=0xd800&&cp<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){n+=4;i++}else n+=3;if(n>LIMIT)throw Error('document exceeds transfer limit')}return n}
// Explicit opt-in: no protocol downgrade. The whole document model and the
// broker's existing whole-workspace cipher still need full-size buffers.
export function streamingWorkspaceChannel(exchange:HostExchange,newID=fresh):WorkspaceChannel{
 let closed=false, running:Promise<unknown>|undefined, closing:Promise<void>|undefined
 const nextID=()=>{const v=newID();if(!id(v))throw Error('invalid correlation id');return v}
 async function rpc(method:string,params:object){const i=nextID();const r=await exchange({id:i,method,params});if(!obj(r)||r.id!==i||r.error!==undefined||!('result' in r))throw Error('host request failed');return r.result}
 function check(){if(closed)throw Error('channel closed')}
 function run<T>(work:()=>Promise<T>):Promise<T>{if(closed||running)return Promise.reject(Error('channel busy or closed'));const p=work().finally(()=>{running=undefined});running=p;return p}
 async function abort(transfer:string){try{await rpc('transfer.abort',{transfer})}catch{/* host teardown owns remaining state */}}
 return {
  open:()=>run(async()=>{
   const transfer=nextID();const parts:string[]=[];const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
   try{const r=await rpc('open.begin',{transfer});if(!obj(r)||r.transfer!==transfer||!id(r.revision)||typeof r.documentId!=='string'||(r.mode!=='view'&&r.mode!=='edit')||typeof r.total!=='number'||!Number.isSafeInteger(r.total)||r.total<1||r.total>LIMIT)throw Error('invalid open receipt')
    for(let offset=0;offset<r.total;){check();const n=Math.min(CHUNK,r.total-offset);const c=await rpc('open.chunk',{transfer,offset});if(!obj(c)||c.transfer!==transfer||c.offset!==offset)throw Error('invalid chunk receipt');const bytes=decode(c.data,n);try{parts.push(decoder.decode(bytes,{stream:true}))}finally{bytes.fill(0)}offset+=n}
    parts.push(decoder.decode());check();if(await rpc('open.finish',{transfer})!=='opened')throw Error('invalid completion');check();return {revision:r.revision,documentId:r.documentId,mode:r.mode,json:parts.join('')}
   }catch(e){await abort(transfer);throw e}
  }),
  commit:p=>run(async()=>{
   if(!id(p.base)||!id(p.operation)||typeof p.json!=='string'||p.json.length<1||p.json.length>LIMIT)throw Error('invalid commit')
   const total=utf8Length(p.json),transfer=nextID();const bytes=new TextEncoder().encode(p.json)
   try{const r=await rpc('commit.begin',{transfer,base:p.base,operation:p.operation,total});if(!obj(r))throw Error('invalid begin receipt');if(r.kind==='denied'||r.kind==='conflict')return {kind:r.kind};if(r.kind!=='ready'||r.transfer!==transfer)throw Error('invalid begin receipt')
    for(let offset=0;offset<total;){check();const end=Math.min(offset+CHUNK,total),c=await rpc('commit.chunk',{transfer,offset,data:encode(bytes.subarray(offset,end))});if(obj(c)&&c.kind==='denied')return {kind:'denied'};if(!obj(c)||c.kind!=='staged'||c.transfer!==transfer||c.offset!==end)throw Error('invalid chunk receipt');offset=end}
    check();const done=await rpc('commit.finish',{transfer});if(!obj(done))throw Error('invalid commit receipt');if(done.kind==='denied'||done.kind==='conflict')return {kind:done.kind};if(done.kind!=='committed'||!id(done.revision)||done.operation!==p.operation)throw Error('invalid commit receipt');return {kind:'committed',revision:done.revision,operation:p.operation}
   }catch(e){await abort(transfer);throw e}finally{bytes.fill(0)}
  }),
  close(){if(closing)return closing;closed=true;closing=(async()=>{try{await running}catch{/* operation failed */}if(await rpc('close',{})!=='closed')throw Error('host close failed')})();return closing}
 }
}
