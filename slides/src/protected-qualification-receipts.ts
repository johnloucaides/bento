// Synthetic qualification evidence only. The real scoped controller still
// validates authorization, revision and operation receipts independently.
type Request={id:string;method:string;params:object}
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v)
export function qualificationReceipts(exchange:(q:Request)=>Promise<unknown>,committed:()=>void){
 let closed=false
 return {closed:()=>closed,exchange:async(q:Request)=>{
  const reply=await exchange(q)
  if(reply&&typeof reply==='object'&&!Array.isArray(reply)&&Object.hasOwn(reply,'id')&&'id' in reply&&reply.id===q.id&&Object.hasOwn(reply,'result')&&'result' in reply&&!('error' in reply)){
   const r=reply.result
   if(q.method==='close'&&r==='closed')closed=true
   if(q.method==='commit.finish'&&r&&typeof r==='object'&&!Array.isArray(r)&&'kind' in r&&r.kind==='committed'&&'revision' in r&&id(r.revision)&&'operation' in r&&id(r.operation))committed()
  }
  return reply
 }}
}
