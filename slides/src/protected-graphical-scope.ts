// Renderer-side guard only. The installed native host must independently
// bind the peer scope and enforce lifetime, permissions and egress.
export type GraphicalScope = 'catalog'|'editor'|'inspector'
export type GraphicalExchange = (q:{id:string;method:string;params:object})=>Promise<unknown>
const methods:Record<GraphicalScope,ReadonlySet<string>>={
 catalog:new Set(['list','launch','native.create','native.create-document','native.import','close']),
 editor:new Set(['open.begin','open.chunk','open.finish','commit.begin','commit.chunk','commit.finish','transfer.abort','review.list','review.create','review.act','review.propose','review.decide','close']),
 inspector:new Set(['list','close'])
}
export function graphicalScope(scope:GraphicalScope,exchange:GraphicalExchange,destroy:()=>void){
 if(!Object.hasOwn(methods,scope))throw Error('invalid compartment scope')
 let closed=false,busy=false
 function close(){if(!closed){closed=true;destroy()}}
 const request:GraphicalExchange=async q=>{
  if(closed||busy||!q||!methods[scope].has(q.method)||typeof q.id!=='string'||!/^[a-f0-9]{32}$/.test(q.id)||!q.params||typeof q.params!=='object'||Array.isArray(q.params))throw Error('invalid scoped request')
  busy=true
  try{
   const reply=await exchange(q)
   if(closed)throw Error('compartment closed')
   if(!reply||typeof reply!=='object'||Array.isArray(reply)||!('id' in reply)||reply.id!==q.id||('result' in reply)===('error' in reply))throw Error('invalid host reply')
   if(q.method==='close'){if(!('result' in reply)||reply.result!=='closed')throw Error('host close failed');close()}
   return reply
  }catch{close();throw Error('compartment unavailable')}finally{busy=false}
 }
 return {exchange:request,close}
}

// A trusted native webview binding supplies this single text callback. No
// general native function selector, URL, or filesystem argument is exposed.
export function graphicalTextExchange(call:(json:string)=>Promise<string>):GraphicalExchange{
 return async q=>{
  const raw=JSON.stringify(q)
  if(new TextEncoder().encode(raw).length>512*1024)throw Error('request too large')
  const reply=await call(raw)
  if(typeof reply!=='string'||reply.length>4*1024*1024||new TextEncoder().encode(reply).length>4*1024*1024)throw Error('invalid host reply')
  return JSON.parse(reply)
 }
}
export type GraphicalActionResult='published'|'cancelled'|'denied'|'unavailable'
export function graphicalNativeAction(exchange:GraphicalExchange,method:'native.create'|'native.create-document'|'native.import',newID=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')):Promise<GraphicalActionResult>{
 const id=newID()
 return exchange({id,method,params:{}}).then(r=>{
  if(!r||typeof r!=='object'||!('id' in r)||r.id!==id||!('result' in r)||('error' in r))return 'unavailable'
  const v=r.result;return v==='published'||v==='cancelled'||v==='denied'||v==='unavailable'?v:'unavailable'
 })
}
