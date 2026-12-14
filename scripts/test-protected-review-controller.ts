import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openProtectedDocument,type WorkspaceChannel,type ReviewRequest} from '../slides/src/protected-document.ts';
import {decodeReviewSnapshot} from '../type/src/protected-review-channel.ts';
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
