// Renderer-side guard only. The installed native host must independently
// bind the peer scope and enforce lifetime, permissions and egress.
export type GraphicalScope = 'catalog'|'editor'|'inspector'
export type GraphicalExchange = (q:{id:string;method:string;params:object})=>Promise<unknown>
const methods:Record<GraphicalScope,ReadonlySet<string>>={
 catalog:new Set(['list','launch','close']),
 editor:new Set(['open.begin','open.chunk','open.finish','commit.begin','commit.chunk','commit.finish','transfer.abort','close']),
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
