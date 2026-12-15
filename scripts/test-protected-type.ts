// Run: node --experimental-strip-types scripts/test-protected-type.ts
// If the installed Node requires extension resolution, use the project's TS runner.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankText, decodeText, openProtectedType, editBlockText, formatBlock, splitProtectedBlock, joinProtectedBlocks, replaceProtectedRange, tableRun, insertProtectedTable, appendProtectedTableRow, appendProtectedTableColumn, deleteProtectedTableRow, deleteProtectedTableColumn, deleteProtectedTable } from '../type/src/protected-type.ts';
import type { WorkspaceChannel } from '../slides/src/protected-document.ts';
const head = '1'.repeat(32), next = '2'.repeat(32);
function fixture(mode: 'view' | 'edit' = 'edit') {
  let doc = blankText('doc-1'), revision = head, count = 0, closed = false;
  const channel: WorkspaceChannel = {
    async open() { return { revision, documentId: doc.docId, json: JSON.stringify(doc), mode }; },
    async commit(r) {
      count++;
      if (mode === 'view') return { kind:'denied' };
      if (r.base !== revision) return {kind:'conflict'};
      doc = decodeText(r.json); revision = next;
      return {kind:'committed',operation:r.operation,revision};
    },
    async close() { closed = true; }
  };
  return {channel, doc: () => doc, count: () => count, closed: () => closed};
}
test('blank, edit flowing text, save and reopen via shared controller', async () => {
  const f = fixture(), s = await openProtectedType(f.channel);
  s.store.change(d => { d.title = 'Policy'; d.body[0].kind = 'h1'; d.body[0].text = 'Résumé 🧪'; });
  assert.equal(s.status(), 'dirty');
  assert.equal(await s.save(), 'saved');
  assert.equal(f.count(), 1); assert.equal(f.doc().body[0].text, 'Résumé 🧪');
  const r = await openProtectedType(f.channel);
  assert.equal(r.store.doc.title,'Policy'); assert.equal(r.revision(),next);
  await s.close(); assert.equal(f.closed(),true);
});
test('view rejects changes and never sends commit', async () => {
  const f = fixture('view'), s = await openProtectedType(f.channel);
  assert.equal(s.store.change(d => { d.title = 'bad'; }), false);
  assert.equal(await s.save(), 'denied'); assert.equal(f.count(),0);
});
test('reject active, unknown, duplicate and unsupported content instead of stripping it', () => {
  const d = blankText('doc-1');
  for (const bad of [{...d,format:'bento/slides'}, {...d,collab:{}}, {...d,body:[...d.body,...d.body]},
    {...d,body:[{...d.body[0],kind:'image',image:{src:'https://example.com'}}]},
    {...d,body:[{...d.body[0],marks:[{t:'b',from:0,to:1}]}]}]) {
    assert.throws(() => decodeText(JSON.stringify(bad)));
  }
});
test('identity change refuses atomically', async () => {
  const f = fixture(), s = await openProtectedType(f.channel);
  assert.throws(() => s.store.change(d => { d.docId = 'other'; }));
  assert.equal(s.store.doc.docId,'doc-1'); assert.equal(s.status(),'saved');
});

test('rich text uses Bento marks, scoped undo and broker revisions',async()=>{
  const f=fixture(),s=await openProtectedType(f.channel);
  const id=s.store.doc.body[0].id;
  s.store.changeBlock(id,b=>editBlockText(b,'alpha beta'));
  s.store.changeBlock(id,b=>formatBlock(b,0,5,'b'));
  s.store.changeBlock(id,b=>editBlockText(b,'X alpha beta'));
  assert.deepEqual(s.store.doc.body[0].marks,[{t:'b',from:0,to:7}]);
  assert.equal(s.store.undo(),true);
  assert.equal(s.store.doc.body[0].text,'alpha beta');
  assert.deepEqual(s.store.doc.body[0].marks,[{t:'b',from:0,to:5}]);
  assert.equal(s.store.redo(),true);
  assert.equal(await s.save(),'saved');
  const reopened=await openProtectedType(f.channel);
  assert.deepEqual(reopened.store.doc.body[0].marks,s.store.doc.body[0].marks);
});
test('coalesced typing, read-only undo and refusal of unsafe formatting',async()=>{
  const f=fixture(),s=await openProtectedType(f.channel),id=s.store.doc.body[0].id;
  s.store.changeBlock(id,b=>editBlockText(b,'a'),'type');
  s.store.changeBlock(id,b=>editBlockText(b,'ab'),'type');
  s.store.breakRun();assert.equal(s.store.undo(),true);assert.equal(s.store.doc.body[0].text,'');
  assert.equal(s.store.redo(),true);assert.equal(s.store.doc.body[0].text,'ab');
  const before=s.store.revision;
  assert.throws(()=>s.store.changeBlock(id,b=>({...b,marks:[{t:'link',href:'https://example.org',from:0,to:1}]})));
  assert.equal(s.store.revision,before);
  s.store.readOnly=true;assert.equal(s.store.undo(),false);assert.equal(s.store.redo(),false);
});

test('split and join preserve model identities and formatting ranges',async()=>{
 const f=fixture(),s=await openProtectedType(f.channel),first=s.store.doc.body[0].id;
 s.store.changeBlock(first,b=>formatBlock(editBlockText(b,'alpha beta'),0,10,'b'));
 s.store.change(d=>{d.body.splice(0,1,...splitProtectedBlock(d.body[0],5,6,'tail'));});
 assert.deepEqual(s.store.doc.body.map(b=>[b.id,b.text,b.marks]),[[first,'alpha',[{t:'b',from:0,to:5}]],['tail','beta',[{t:'b',from:0,to:4}]]]);
 s.store.change(d=>{d.body.splice(0,2,joinProtectedBlocks(d.body[0],d.body[1]));});
 assert.equal(s.store.doc.body[0].id,first);assert.equal(s.store.doc.body[0].text,'alphabeta');
 assert.deepEqual(s.store.doc.body[0].marks,[{t:'b',from:0,to:5},{t:'b',from:5,to:9}]);
 assert.equal(s.store.undo(),true);assert.equal(s.store.doc.body.length,2);
 assert.equal(await s.save(),'saved');
 const reopened=await openProtectedType(f.channel);assert.deepEqual(reopened.store.doc.body,s.store.doc.body);
});
test('range edit validates offsets and read-only structural mutations',async()=>{
 const f=fixture(),s=await openProtectedType(f.channel),id=s.store.doc.body[0].id;
 s.store.changeBlock(id,b=>editBlockText(b,'A🧪B'));
 assert.throws(()=>replaceProtectedRange(s.store.doc.body[0],0,8,'x'));
 s.store.changeBlock(id,b=>replaceProtectedRange(b,1,3,'X'));
 assert.equal(s.store.doc.body[0].text,'AXB');
 s.store.readOnly=true;assert.equal(s.store.change(d=>{d.body.push({id:'new',kind:'para',text:''});}),false);
});

test('table growth keeps existing identities, header roles and contents',async()=>{
 const f=fixture(),s=await openProtectedType(f.channel);let first='';
 s.store.change(d=>{first=insertProtectedTable(d,d.body[0].id,2,3);});
 const ids=s.store.doc.body.slice(1).map(b=>b.id);
 s.store.changeBlock(first,b=>editBlockText(b,'Header'));
 s.store.change(d=>{appendProtectedTableRow(d,first);});
 s.store.change(d=>{appendProtectedTableColumn(d,first);});
 const t=tableRun(s.store.doc.body,first);
 assert.equal(t.cols,4);assert.equal(t.rows,3);
 assert.deepEqual(s.store.doc.body.filter(b=>ids.includes(b.id)).map(b=>b.id),ids);
 assert.equal(s.store.doc.body.find(b=>b.id===first)?.text,'Header');
 assert.equal(s.store.doc.body.filter(b=>b.cell?.head).length,4);
 assert.equal(s.store.undo(),true);assert.equal(tableRun(s.store.doc.body,first).cols,3);
 assert.equal(s.store.redo(),true);assert.equal(tableRun(s.store.doc.body,first).cols,4);
 assert.equal(await s.save(),'saved');
 const reopened=await openProtectedType(f.channel);assert.deepEqual(reopened.store.doc.body,s.store.doc.body);
});
test('malformed cell runs refuse without silent repair',()=>{
 const d=blankText('doc-1'),first=insertProtectedTable(d,null,2,2);
 const variants=[structuredClone(d),structuredClone(d),structuredClone(d),structuredClone(d),structuredClone(d)];
 variants[0].body.pop();
 variants[1].body[2].cell!.cols=3;
 variants[2].body[4].cell!.head=true;
 variants[3].body.splice(2,0,{id:'intruder',kind:'para',text:''});
 variants[4].body[1].cell!.table=first;
 for(const bad of variants)assert.throws(()=>decodeText(JSON.stringify(bad)));
 assert.throws(()=>splitProtectedBlock(d.body[1],0,0,'new'));
 assert.throws(()=>joinProtectedBlocks(d.body[0],d.body[1]));
});

test('table deletion retains survivors and is undoable across all structural actions',async()=>{
 const f=fixture(),s=await openProtectedType(f.channel);let first='';
 s.store.change(d=>{first=insertProtectedTable(d,null,3,3);});
 const original=structuredClone(s.store.doc.body),ids=original.slice(1).map(b=>b.id);
 s.store.change(d=>{assert.equal(deleteProtectedTableRow(d,first),ids[3]);});
 assert.deepEqual(s.store.doc.body.slice(1).map(b=>b.id),ids.slice(3));
 assert.equal(s.store.doc.body.filter(b=>b.cell?.head).length,3);
 s.store.change(d=>{assert.equal(deleteProtectedTableColumn(d,ids[4]),ids[5]);});
 assert.deepEqual(s.store.doc.body.slice(1).map(b=>b.id),[ids[3],ids[5],ids[6],ids[8]]);
 s.store.change(d=>{deleteProtectedTable(d,ids[3]);});
 assert.equal(s.store.doc.body.length,1);
 assert.equal(s.store.undo(),true);assert.equal(s.store.doc.body.length,5);
 assert.equal(s.store.undo(),true);assert.equal(s.store.doc.body.length,7);
 assert.equal(s.store.undo(),true);assert.deepEqual(s.store.doc.body,original);
 assert.equal(s.store.redo(),true);assert.equal(s.store.redo(),true);
 assert.equal(await s.save(),'saved');
 const reopened=await openProtectedType(f.channel);assert.deepEqual(reopened.store.doc.body,s.store.doc.body);
});
test('last row or column deletion is refused atomically',async()=>{
 const f=fixture(),s=await openProtectedType(f.channel);let first='';
 s.store.change(d=>{first=insertProtectedTable(d,null,1,1);});
 const before=structuredClone(s.store.doc),rev=s.store.revision;
 assert.throws(()=>s.store.change(d=>{deleteProtectedTableRow(d,first);}));
 assert.throws(()=>s.store.change(d=>{deleteProtectedTableColumn(d,first);}));
 assert.deepEqual(s.store.doc,before);assert.equal(s.store.revision,rev);
 s.store.readOnly=true;assert.equal(s.store.change(d=>{deleteProtectedTable(d,first);}),false);
});
