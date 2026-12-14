// Synthetic transport qualification only: intentionally no Type editor DOM.
import {receiveFixtureBootstrap} from './slides/src/protected-fixture-bootstrap.js';
import {chromiumPortExchange} from './slides/src/protected-chromium-port.js';
import {graphicalScope} from './slides/src/protected-graphical-scope.js';
import {streamingWorkspaceChannel} from './slides/src/protected-stream-channel.js';
import {openProtectedDocument} from './slides/src/protected-document.js';
import {withProtectedReview,decodeReviewSnapshot,decodeChangeProposals} from './type/src/protected-review-channel.js';
const out=document.querySelector('#result'),passed=[];
const check=(name,condition)=>{if(!condition)throw Error(name);passed.push(name);out.textContent=passed.join('\n');};
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
async function main(){
 const port=chrome.runtime.connectNative('org.forge.bento_synthetic');
 const boot=await receiveFixtureBootstrap(port);
 check('typed native bootstrap',boot.role==='editor'&&boot.format==='bento/type');
 let lost=0;const transport=chromiumPortExchange(port,()=>lost++),gate=graphicalScope(boot.role,transport.exchange,transport.close);
 const channel=withProtectedReview(streamingWorkspaceChannel(gate.exchange),gate.exchange);
 const session=await openProtectedDocument(channel,JSON.parse,doc=>({doc,revision:0,dirty:false,readOnly:false,setDirty(d){this.dirty=d}}),fresh,JSON.stringify);
 check('streamed initial document',session.revision()===boot.revision&&session.store.doc.format==='bento/type');
 let denied=false;try{await gate.exchange({id:fresh(),method:'native.create-document',params:{}})}catch{denied=true}
 check('editor rejects catalog method',denied);
 const block=session.store.doc.body[0];block.text='alpha beta';
 for(let i=0;i<4;i++)session.store.doc.body.push({id:fresh(),kind:'para',text:'x'.repeat(80000)});
 session.store.revision++;session.store.setDirty(true);
 check('multi-chunk content save',await session.save()==='saved');
 const base=session.revision();
 check('comment create',await session.review({kind:'comment.create',blockId:block.id,from:6,to:10,text:'Synthetic comment'})==='saved');
 let raw=await session.listReview(),threads=decodeReviewSnapshot(raw,session.revision());
 check('comment author and anchor',threads.length===1&&threads[0].AnchorRevision===base&&threads[0].Messages[0].Author==='synthetic');
 const thread=threads[0].ID;
 check('reply',await session.review({kind:'comment.reply',thread,text:'Synthetic reply'})==='saved');
 check('resolve',await session.review({kind:'comment.resolve',thread,text:''})==='saved');
 threads=decodeReviewSnapshot(await session.listReview(),session.revision());
 check('resolution history',threads[0].Messages.length===2&&threads[0].Resolution.Author==='synthetic');
 check('proposal',await session.review({kind:'change.propose',blockId:block.id,from:6,to:10,text:'gamma'})==='saved');
 let proposals=decodeChangeProposals(await session.listReview(),session.revision());
 check('pending proposal',proposals.length===1&&!proposals[0].Decision&&session.store.doc.body[0].text==='alpha beta');
 const old=session.store;
 check('accept with authoritative multi-chunk reload',await session.review({kind:'change.accept',proposal:proposals[0].ID})==='saved'&&session.store!==old&&old.readOnly&&session.store.doc.body[0].text==='alpha gamma'&&session.store.doc.body[4].text.length===80000);
 proposals=decodeChangeProposals(await session.listReview(),session.revision());
 check('decision attribution',proposals[0].Outcome==='change.accept'&&proposals[0].Decision.Author==='synthetic');
 session.store.doc.title='After acceptance';session.store.revision++;session.store.setDirty(true);
 check('save after reload',await session.save()==='saved');
 await session.close();check('close receipt and teardown',lost===1);
 out.dataset.state='PASS';
}
main().catch(e=>{out.textContent=passed.join('\n')+'\nFAIL '+String(e);out.dataset.state='FAIL';});
