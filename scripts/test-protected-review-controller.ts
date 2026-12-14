import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openProtectedDocument,type WorkspaceChannel,type ReviewRequest} from '../slides/src/protected-document.ts';
import {decodeReviewSnapshot,decodeChangeProposals} from '../type/src/protected-review-channel.ts';
const id=(n:string)=>n.repeat(32),base=id('a'),next=id('b'),saved=id('c'),op=id('d');
type Doc={docId:string;text:string};
function fixture(mode:'edit'|'view'='edit'){
 const requests:ReviewRequest[]=[];let saves=0,fail=true;let commitBase='';
 const channel:WorkspaceChannel={
  async open(){return {revision:base,documentId:'doc',json:'{"docId":"doc","text":"abc"}',mode};},
  async commit(q){saves++;commitBase=q.base;return {kind:'committed',revision:saved,operation:q.operation};},
  async review(q){requests.push(q);if(fail){fail=false;throw Error('receipt lost');}return {kind:'committed',revision:next,operation:q.operation};},
  async listReview(){return {Revision:next,Threads:[]};},async close(){}
 };
 const open=()=>openProtectedDocument<Doc,{doc:Doc;revision:number;dirty:boolean;readOnly:boolean;setDirty(d:boolean):void}>(channel,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(d){this.dirty=d;}}),()=>op,JSON.stringify);
 return {open,requests,saves:()=>saves,commitBase:()=>commitBase};
}
const intent={kind:'comment.create' as const,blockId:'block',from:0,to:1,text:'comment'};
test('uncertain review locks saves and retries the same operation before advancing head',async()=>{
 const f=fixture(),s=await f.open();
 assert.equal(await s.review(intent),'retry');assert.equal(s.reviewBlocked(),true);assert.equal(s.reviewRetry(),true);
 assert.equal(await s.save(),'retry');assert.equal(f.saves(),0);
 assert.equal(await s.review({...intent,text:'changed'}),'invalid');
 await assert.rejects(s.listReview());
 assert.equal(await s.review(),'saved');assert.deepEqual(f.requests[0],f.requests[1]);
 assert.equal(s.revision(),next);assert.equal(s.reviewBlocked(),false);
 assert.deepEqual(decodeReviewSnapshot(await s.listReview(),next),[]);
 s.store.doc.text='new';s.store.revision++;s.store.setDirty(true);
 assert.equal(await s.save(),'saved');assert.equal(f.commitBase(),next);
});
test('dirty or view-only document cannot create review mutation',async()=>{
 const f=fixture(),s=await f.open();s.store.setDirty(true);
 assert.equal(await s.review(intent),'invalid');assert.equal(f.requests.length,0);
 const v=fixture('view'),view=await v.open();assert.equal(await view.review(intent),'denied');assert.equal(v.requests.length,0);
});
test('snapshot decoder rejects wrong revision and malformed history',()=>{
 assert.throws(()=>decodeReviewSnapshot({Revision:base,Threads:[]},next));
 assert.throws(()=>decodeReviewSnapshot({Revision:next,Threads:[{ID:id('e'),AnchorRevision:base,BlockID:'block',From:0,To:1,Messages:[],Resolution:null}]},next));
});

test('mapped anchors require the original block and unmapped anchors carry no coordinates',()=>{
 const thread={ID:id('e'),AnchorRevision:base,BlockID:'block',From:0,To:1,Messages:[{Revision:id('e'),Operation:op,Author:'alice',At:'2026-12-14T00:00:00Z',Text:'comment'}],Resolution:null,Current:{Status:'mapped',BlockID:'block',From:2,To:3}};
 assert.equal(decodeReviewSnapshot({Revision:next,Threads:[thread]},next)[0].Current.From,2);
 for(const Current of [{Status:'mapped',BlockID:'other',From:2,To:3},{Status:'changed',BlockID:'block',From:2,To:3},{Status:'unknown',BlockID:'',From:0,To:0},{Status:'mapped',BlockID:'block',From:3,To:2}]){
  assert.throws(()=>decodeReviewSnapshot({Revision:next,Threads:[{...thread,Current}]},next));
 }
 assert.equal(decodeReviewSnapshot({Revision:next,Threads:[{...thread,Current:{Status:'deleted',BlockID:'',From:0,To:0}}]},next)[0].Current.Status,'deleted');
});

test('acceptance reloads authoritative bytes, clears old store and advances save base',async()=>{
 let opens=0;const requests:ReviewRequest[]=[];let commitBase='';
 const channel:WorkspaceChannel={
  async open(){opens++;return {revision:opens===1?base:next,documentId:'doc',json:opens===1?'{"docId":"doc","text":"abc"}':'{"docId":"doc","text":"accepted"}',mode:'edit'};},
  async review(q){requests.push(q);return {kind:'committed',revision:next,operation:q.operation};},
  async commit(q){commitBase=q.base;return {kind:'committed',revision:saved,operation:q.operation};},async close(){}
 };
 const s=await openProtectedDocument<Doc,{doc:Doc;revision:number;dirty:boolean;readOnly:boolean;setDirty(d:boolean):void}>(channel,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(d){this.dirty=d;}}),()=>op,JSON.stringify);
 const old=s.store;
 assert.equal(await s.review({kind:'change.accept',proposal:id('e')}),'saved');assert.equal(opens,2);
 assert.equal(s.revision(),next);assert.equal(s.store.doc.text,'accepted');assert.notEqual(s.store,old);assert.equal(old.readOnly,true);assert.equal(s.store.dirty,false);
 s.store.doc.text='later';s.store.revision++;s.store.setDirty(true);
 assert.equal(await s.save(),'saved');assert.equal(commitBase,next);
});
test('invalid acceptance reload retains old base and blocks saves until exact retry',async()=>{
 let opens=0;const requests:ReviewRequest[]=[];
 const channel:WorkspaceChannel={
  async open(){opens++;return {revision:opens===2?base:opens===1?base:next,documentId:'doc',json:opens===1?'{"docId":"doc","text":"abc"}':'{"docId":"doc","text":"accepted"}',mode:'edit'};},
  async review(q){requests.push(q);return {kind:'committed',revision:next,operation:q.operation};},
  async commit(){throw Error('unexpected save');},async close(){}
 };
 const s=await openProtectedDocument<Doc,{doc:Doc;revision:number;dirty:boolean;readOnly:boolean;setDirty(d:boolean):void}>(channel,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(d){this.dirty=d;}}),()=>op,JSON.stringify);
 assert.equal(await s.review({kind:'change.accept',proposal:id('e')}),'retry');
 assert.equal(s.revision(),base);assert.equal(s.store.doc.text,'abc');assert.equal(s.reviewBlocked(),true);assert.equal(await s.save(),'retry');
 assert.equal(await s.review(),'saved');assert.deepEqual(requests[0],requests[1]);assert.equal(s.store.doc.text,'accepted');assert.equal(s.revision(),next);
});
test('proposal snapshot rejects inconsistent decisions and invalid ranges',()=>{
 const p={ID:id('e'),Base:base,BlockID:'block',Author:'alice',At:'2026-12-14T00:00:00Z',Replacement:'x',From:0,To:1,Stale:false,Decision:null,Outcome:''};
 assert.deepEqual(decodeChangeProposals({Revision:next,Proposals:[p]},next),[p]);
 for(const bad of [{...p,Outcome:'change.accept'},{...p,From:2},{...p,Stale:'false'}])assert.throws(()=>decodeChangeProposals({Revision:next,Proposals:[bad]},next));
});
