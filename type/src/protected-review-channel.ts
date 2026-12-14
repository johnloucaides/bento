import type { WorkspaceChannel, ReviewRequest, ReviewResult } from '../../slides/src/protected-document.ts';
import type { GraphicalExchange } from '../../slides/src/protected-graphical-scope.ts';

const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
export function withProtectedReview(channel:WorkspaceChannel,exchange:GraphicalExchange):WorkspaceChannel{
 async function call(method:string,params:object){
  const request=fresh(),reply=await exchange({id:request,method,params});
  if(!record(reply)||reply.id!==request||!('result' in reply)||'error' in reply)throw Error('review unavailable');
  return reply.result;
 }
 return {...channel,
  listReview:()=>call('review.list',{}),
  async review(q:ReviewRequest):Promise<ReviewResult>{
   const {kind,...params}=q;
   const r=await (kind==='comment.create'?call('review.create',params):kind==='change.propose'?call('review.propose',params):kind==='change.accept'||kind==='change.reject'?call('review.decide',{...params,kind}):call('review.act',{...params,kind}));
   if(!record(r))throw Error('invalid review receipt');
   if(r.kind==='denied'||r.kind==='conflict'||r.kind==='invalid')return {kind:r.kind};
   if(r.kind!=='committed'||!id(r.revision)||r.operation!==q.operation)throw Error('invalid review receipt');
   return {kind:'committed',revision:r.revision,operation:q.operation};
  }
 };
}
export type Message={Revision:string;Operation:string;Author:string;At:string;Text:string};
export type ChangeProposal={ID:string;Base:string;BlockID:string;Author:string;At:string;Replacement:string;From:number;To:number;Stale:boolean;Decision:null|Omit<Message,'Text'>;Outcome:''|'change.accept'|'change.reject'};
export type AnchorProjection={Status:'mapped'|'changed'|'deleted';BlockID:string;From:number;To:number};
export type Thread={Current:AnchorProjection;ID:string;AnchorRevision:string;BlockID:string;From:number;To:number;Messages:Message[];Resolution:null|Omit<Message,'Text'>};
const string=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length<=max;
function receipt(v:unknown):v is Omit<Message,'Text'>{
 return record(v)&&id(v.Revision)&&id(v.Operation)&&string(v.Author,512)&&v.Author.length>0&&string(v.At,64);
}
export function decodeReviewSnapshot(raw:unknown,revision:string):Thread[]{
 if(!record(raw)||raw.Revision!==revision||!Array.isArray(raw.Threads)||raw.Threads.length>512)throw Error('invalid review snapshot');
 const seen=new Set<string>();let count=0;
 for(const t of raw.Threads){
  if(!record(t)||!id(t.ID)||seen.has(t.ID)||!id(t.AnchorRevision)||!string(t.BlockID,128)||!Number.isInteger(t.From)||!Number.isInteger(t.To)||Number(t.From)<0||Number(t.To)<=Number(t.From)||Number(t.To)>100000||!Array.isArray(t.Messages)||!t.Messages.length)throw Error('invalid review thread');
  const a=t.Current;
  if(!record(a)||(a.Status!=='mapped'&&a.Status!=='changed'&&a.Status!=='deleted')||!string(a.BlockID,128)||!Number.isInteger(a.From)||!Number.isInteger(a.To))throw Error('invalid anchor projection');
  if(a.Status==='mapped'){
   if(a.BlockID!==t.BlockID||Number(a.From)<0||Number(a.To)<=Number(a.From)||Number(a.To)>100000)throw Error('invalid mapped anchor');
  }else if(a.BlockID!==''||a.From!==0||a.To!==0)throw Error('unmapped anchor carries coordinates');
  seen.add(t.ID);count+=t.Messages.length;
  if(count>512||t.Messages[0]?.Revision!==t.ID)throw Error('invalid review history');
  for(const m of t.Messages){if(!receipt(m)||!string((m as unknown as Record<string,unknown>).Text,1024))throw Error('invalid review message');}
  if(t.Resolution!==null&&!receipt(t.Resolution))throw Error('invalid resolution');
 }
 return raw.Threads as Thread[];
}

export function decodeChangeProposals(raw:unknown,revision:string):ChangeProposal[]{
 if(!record(raw)||raw.Revision!==revision||!Array.isArray(raw.Proposals)||raw.Proposals.length>512)throw Error('invalid proposals');
 const seen=new Set<string>();
 for(const p of raw.Proposals){
  if(!record(p)||!id(p.ID)||seen.has(p.ID)||!id(p.Base)||!string(p.BlockID,128)||!string(p.Author,512)||!p.Author.length||!string(p.At,64)||!string(p.Replacement,1024)||!Number.isInteger(p.From)||!Number.isInteger(p.To)||Number(p.From)<0||Number(p.To)<Number(p.From)||Number(p.To)>100000||typeof p.Stale!=='boolean')throw Error('invalid proposal');
  if(p.Decision===null){if(p.Outcome!=='')throw Error('invalid pending proposal');}
  else if(!receipt(p.Decision)||(p.Outcome!=='change.accept'&&p.Outcome!=='change.reject'))throw Error('invalid decision');
  seen.add(p.ID);
 }
 return raw.Proposals as ChangeProposal[];
}
