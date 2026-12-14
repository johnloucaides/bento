import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankText,TextStore,editBlockText,formatBlock,replaceProtectedRange,splitProtectedBlock,insertProtectedTable,tableRun} from '../type/src/protected-type.ts';
import {normalize,toggleMark,shift} from '../type/src/mark-ranges.ts';

test('frozen content cannot bypass validation or undo',()=>{
 const source=blankText('doc-1'),s=new TextStore(source);
 source.title='external';assert.equal(s.doc.title,'Untitled');
 assert.throws(()=>{s.doc.body[0].text='direct edit';});
 assert.throws(()=>{s.doc.body.push({id:'direct',kind:'para',text:''});});
 assert.equal(s.revision,0);assert.equal(s.undoDepth,0);
});
test('typing run coalesces only within the same block',()=>{
 const d=blankText('doc-1');d.body.push({id:'other',kind:'para',text:''});const s=new TextStore(d),first=d.body[0].id;
 s.changeBlock(first,b=>editBlockText(b,'a'),'typing');
 s.changeBlock(first,b=>editBlockText(b,'ab'),'typing');
 s.changeBlock('other',b=>editBlockText(b,'x'),'typing');
 assert.equal(s.undoDepth,2);assert(s.undo());assert.deepEqual(s.doc.body.map(b=>b.text),['ab','']);
 assert(s.undo());assert.deepEqual(s.doc.body.map(b=>b.text),['','']);
 assert(s.redo());assert(s.redo());assert.deepEqual(s.doc.body.map(b=>b.text),['ab','x']);
});
test('undo preserves metadata and invalid edits preserve redo',()=>{
 const s=new TextStore(blankText('doc-1'));
 s.change(d=>{d.title='changed';});assert(s.undo());
 const rev=s.revision,units=s.historyUnits;
 assert.throws(()=>s.change(d=>{d.docId='other';}));
 assert.throws(()=>s.change(d=>{d.readonly=true;}));
 assert.equal(s.revision,rev);assert.equal(s.historyUnits,units);assert(s.canRedo);
 assert(s.redo());assert.equal(s.doc.docId,'doc-1');assert.equal(s.doc.title,'changed');
});
test('structural table edit cannot be smuggled through block scope',()=>{
 const d=blankText('doc-1'),first=insertProtectedTable(d,null,2,2),s=new TextStore(d);
 assert.throws(()=>s.changeBlock(first,b=>({...b,cell:{...b.cell!,cols:3}})));
 assert.equal(s.undoDepth,0);assert.equal(tableRun(s.doc.body,first).cols,2);
});
test('read-only transition drops history and immutable document mode still applies',()=>{
 const s=new TextStore(blankText('doc-1'));s.change(d=>{d.title='changed';});
 assert(s.historyUnits>0);s.readOnly=true;assert.equal(s.historyUnits,0);assert(!s.undo());assert(!s.redo());
 const r=new TextStore({...blankText('doc-2'),readonly:true});r.readOnly=false;
 assert(r.readOnly);assert(!r.change(d=>{d.title='bad';}));
});
test('entry cap retains only 200 undo checkpoints',()=>{
 const s=new TextStore(blankText('doc-1'));
 for(let i=0;i<230;i++)s.change(d=>{d.title=String(i);});
 assert.equal(s.undoDepth,200);
 for(let i=0;i<200;i++)assert(s.undo());
 assert(!s.undo());assert.equal(s.doc.title,'29');
});
test('serialized history is bounded even for large block edits',()=>{
 const d=blankText('doc-1');d.body[0].text='a'.repeat(100000);
 const s=new TextStore(d),id=d.body[0].id;
 for(let i=0;i<90;i++)s.changeBlock(id,b=>({...b,text:(i%2?'a':'b').repeat(100000)}));
 assert(s.historyUnits<=8000000);assert(s.undoDepth<90);
 let n=0;while(s.undo()){n++;assert(s.historyUnits<=16000000);}
 assert(n>60);
});
test('scalar range editing refuses half a character and preserves adjacent marks',()=>{
 const b={id:'p',kind:'para' as const,text:'A🧪B',marks:[{t:'b' as const,from:1,to:3}]};
 assert.throws(()=>replaceProtectedRange(b,2,3,'X'));assert.throws(()=>splitProtectedBlock(b,2,2,'new'));
 assert.deepEqual(formatBlock(b,1,2,'i'),b);
 assert.equal(editBlockText(b,'A🧬B').text,'A🧬B');
 assert.deepEqual(editBlockText(b,'A🧬B').marks,b.marks);
});
test('shared marks retain overlapping-kind and author semantics',()=>{
 assert.deepEqual(normalize([{t:'u',from:0,to:2},{t:'i',from:1,to:3},{t:'u',from:2,to:4}],4),[{t:'u',from:0,to:4},{t:'i',from:1,to:3}]);
 assert.equal(normalize([{t:'ins',from:0,to:1,by:'a'},{t:'ins',from:1,to:2,by:'b'}],2).length,2);
 assert.deepEqual(toggleMark([{t:'b',from:0,to:5}],5,1,4,'b'),[{t:'b',from:0,to:1},{t:'b',from:4,to:5}]);
 assert.deepEqual(shift([{t:'b',from:0,to:5}],0,0,2,7),[{t:'b',from:0,to:7}]);
});
