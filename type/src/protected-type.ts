// SPDX-License-Identifier: MIT
// First narrow bento/type workspace client; never boot the standalone editor.
// The host must independently validate the same profile and scope every request.
import { openProtectedDocument, type WorkspaceChannel } from '../../slides/src/protected-document.ts';
import { Store, type Scope } from './store.ts';
import { spliceText, type TypeDoc } from './model.ts';
import { toggleMark } from './inline.ts';

import { decodeText, id, markKinds, validID, textBoundary, scalarText, TABLE_LIMITS, type Kind, type SafeMark, type TextBlock, type TextDoc } from './protected-text-profile.ts';
export { decodeText, blankText, TABLE_LIMITS, type TextBlock, type TextDoc } from './protected-text-profile.ts';

// Adapter over the existing Bento Type undo store. All proposed changes
// are validated before they enter the live store or its undo history.
export class TextStore {
  revision = 0;
  dirty = false;
  readOnly = false;
  #store: Store;
  constructor(doc: TextDoc) {
    this.#store = new Store(doc as TypeDoc);
    this.#store.on(() => { this.revision++; this.dirty = true; });
  }
  get doc(): TextDoc { return this.#store.doc as TextDoc; }
  get canUndo() { return !this.readOnly && this.#store.canUndo; }
  get canRedo() { return !this.readOnly && this.#store.canRedo; }
  setDirty(dirty: boolean) { this.dirty = dirty; }
  change(fn: (d: TextDoc) => void) {
    if (this.readOnly) return false;
    const next = structuredClone(this.doc);
    fn(next);
    if (next.docId !== this.doc.docId || next.readonly !== this.doc.readonly) throw new Error('identity or mode changed');
    const valid = decodeText(JSON.stringify(next));
    const metadata = (d:TextDoc) => { const {title,body,...rest}=d; void title; void body; return JSON.stringify(rest); };
    if(metadata(valid)!==metadata(this.doc))throw Error('non-editable metadata changed');
    this.#store.commit(d => { d.title = valid.title; d.body = valid.body; });
    return true;
  }
  changeBlock(id: string, fn: (b: TextBlock) => TextBlock, run?: string) {
    if (this.readOnly) return false;
    const i = this.doc.body.findIndex(b => b.id === id);
    if (i < 0) throw Error('missing block');
    const next = fn(structuredClone(this.doc.body[i]));
    if (next.id !== id) throw Error('identity changed');
    const prev=this.doc.body[i];
    if ((prev.kind==='cell')!==(next.kind==='cell')||JSON.stringify(prev.cell)!==JSON.stringify(next.cell)) throw Error('table structure requires document scope');
    const body = this.doc.body.slice(); body[i] = next;
    const valid = decodeText(JSON.stringify({...this.doc,body}));
    const scope: Scope = {block:id};
    this.#store.commit(d => { d.body[i] = valid.body[i]; }, {scope,run});
    return true;
  }
  breakRun() { this.#store.breakRun(); }
  undo() { return this.canUndo && this.#store.undo(); }
  redo() { return this.canRedo && this.#store.redo(); }
}

// Reuse the actual Type model's range-shifting logic. The minimal changed
// span preserves formatting outside an ordinary insertion/deletion.
export function editBlockText(block: TextBlock, text: string): TextBlock {
  let a=0, z=0;
  while(a<block.text.length && a<text.length && block.text[a]===text[a]) a++;
  while(z<block.text.length-a && z<text.length-a && block.text[block.text.length-1-z]===text[text.length-1-z]) z++;
  if(!scalarText(text))throw Error('invalid Unicode text');
  while(a>0&&(!textBoundary(block.text,a)||!textBoundary(text,a)))a--;
  while(z>0&&(!textBoundary(block.text,block.text.length-z)||!textBoundary(text,text.length-z)))z--;
  return spliceText(block,a,block.text.length-a-z,text.slice(a,text.length-z)) as TextBlock;
}
export function formatBlock(block:TextBlock, from:number, to:number, kind:SafeMark):TextBlock {
  if (!markKinds.includes(kind) || !textBoundary(block.text,from) || !textBoundary(block.text,to) || from>=to) return block;
  const marks=toggleMark(block.marks??[],block.text.length,from,to,kind);
  const next={...block};if(marks.length)next.marks=marks;else delete next.marks;
  return next;
}

// Structural edits in model coordinates, never by splitting DOM nodes.
// The caller supplies a fresh ID; validation of the full draft is atomic.
export function splitProtectedBlock(block:TextBlock, from:number, to:number, newID:string):[TextBlock,TextBlock] {
  if(block.kind==='cell'||!validID(newID)||newID===block.id||!textBoundary(block.text,from)||!textBoundary(block.text,to)||to<from)throw Error('invalid split');
  const portion=(a:number,z:number,id:string,kind:Kind):TextBlock=>{
    const part:TextBlock={id,kind,text:block.text.slice(a,z)};
    const marks=(block.marks??[]).filter(m=>m.from<z&&m.to>a).map(m=>({t:m.t,from:Math.max(m.from,a)-a,to:Math.min(m.to,z)-a}));
    if(marks.length)part.marks=marks;
    return part;
  };
  return [portion(0,from,block.id,block.kind),portion(to,block.text.length,newID,block.kind==='ul'||block.kind==='ol'?block.kind:'para')];
}
export function joinProtectedBlocks(left:TextBlock,right:TextBlock):TextBlock {
  if(left.kind==='cell'||right.kind==='cell')throw Error('cannot join table cell');
  const joined:TextBlock={id:left.id,kind:left.kind,text:left.text+right.text};
  const marks=[...(left.marks??[]),...(right.marks??[]).map(m=>({t:m.t,from:m.from+left.text.length,to:m.to+left.text.length}))];
  if(marks.length)joined.marks=marks;
  return joined;
}
export function replaceProtectedRange(block:TextBlock,from:number,to:number,text:string):TextBlock {
  if(!textBoundary(block.text,from)||!textBoundary(block.text,to)||to<from)throw Error('invalid range');
  if(!scalarText(text))throw Error('invalid Unicode text');
  return spliceText(block,from,to-from,text) as TextBlock;
}
export function openProtectedType(channel: WorkspaceChannel) {
  return openProtectedDocument(channel, decodeText, d => new TextStore(d), id, d => {
    const json = JSON.stringify(d);
    decodeText(json);
    return json;
  });
}

// Flat cell runs use the same shape as upstream Bento Type. Structural table
// operations are single document commits; ordinary cell edits use block scope.
export function tableRun(body:TextBlock[],cellID:string){
  const index=body.findIndex(b=>b.id===cellID&&b.kind==='cell');
  if(index<0)throw Error('select a table cell');
  const c=body[index].cell!;let start=index,end=index+1;
  while(start>0&&body[start-1].cell?.table===c.table)start--;
  while(end<body.length&&body[end].cell?.table===c.table)end++;
  return {start,end,cols:c.cols,rows:(end-start)/c.cols,table:c.table,head:body[start].cell!.head===true,row:Math.floor((index-start)/c.cols),col:(index-start)%c.cols};
}
function newCell(table:string,cols:number,head:boolean):TextBlock{
  return {id:id(),kind:'cell',text:'',cell:{table,cols,...(head?{head:true}:{})}};
}
export function insertProtectedTable(doc:TextDoc,after:string|null,rows:number,cols:number){
  if(!Number.isInteger(rows)||rows<1||rows>TABLE_LIMITS.rows||!Number.isInteger(cols)||cols<1||cols>TABLE_LIMITS.columns)throw Error('table size');
  let at=doc.body.length;
  if(after!==null){
    const index=doc.body.findIndex(b=>b.id===after);if(index<0)throw Error('missing block');
    at=doc.body[index].kind==='cell'?tableRun(doc.body,after).end:index+1;
  }
  const table=id(),cells=Array.from({length:rows*cols},(_,i)=>newCell(table,cols,i<cols));
  doc.body.splice(at,0,...cells);return cells[0].id;
}
export function appendProtectedTableRow(doc:TextDoc,cellID:string){
  const t=tableRun(doc.body,cellID);if(t.rows>=TABLE_LIMITS.rows)throw Error('row limit');
  const cells=Array.from({length:t.cols},()=>newCell(t.table,t.cols,false));doc.body.splice(t.end,0,...cells);return cells[0].id;
}
export function appendProtectedTableColumn(doc:TextDoc,cellID:string){
  const t=tableRun(doc.body,cellID);if(t.cols>=TABLE_LIMITS.columns)throw Error('column limit');
  const replacement:TextBlock[]=[];let first='';
  for(let row=0;row<t.rows;row++){
    for(const b of doc.body.slice(t.start+row*t.cols,t.start+(row+1)*t.cols))replacement.push({...b,cell:{...b.cell!,cols:t.cols+1}});
    const c=newCell(t.table,t.cols+1,t.head&&row===0);if(!first)first=c.id;replacement.push(c);
  }
  doc.body.splice(t.start,t.end-t.start,...replacement);return first;
}

// Deletion is explicit and undoable. Do not collapse a table implicitly:
// removing the last row or column requires the separate remove-table action.
export function deleteProtectedTableRow(doc:TextDoc,cellID:string){
  const t=tableRun(doc.body,cellID);if(t.rows<=1)throw Error('last row');
  const at=t.start+t.row*t.cols;
  doc.body.splice(at,t.cols);
  if(t.head&&t.row===0){
    for(let i=t.start;i<t.start+t.cols;i++){
      const b=doc.body[i];doc.body[i]={...b,cell:{...b.cell!,head:true}};
    }
  }
  return doc.body[t.start+Math.min(t.row,t.rows-2)*t.cols+t.col].id;
}
export function deleteProtectedTableColumn(doc:TextDoc,cellID:string){
  const t=tableRun(doc.body,cellID);if(t.cols<=1)throw Error('last column');
  const replacement:TextBlock[]=[];
  for(let row=0;row<t.rows;row++){
    const cells=doc.body.slice(t.start+row*t.cols,t.start+(row+1)*t.cols);
    for(let col=0;col<t.cols;col++){
      if(col===t.col)continue;
      const b=cells[col];replacement.push({...b,cell:{...b.cell!,cols:t.cols-1}});
    }
  }
  doc.body.splice(t.start,t.end-t.start,...replacement);
  return replacement[t.row*(t.cols-1)+Math.min(t.col,t.cols-2)].id;
}
export function deleteProtectedTable(doc:TextDoc,cellID:string){
  const t=tableRun(doc.body,cellID);
  doc.body.splice(t.start,t.end-t.start);
  if(!doc.body.length){const block:TextBlock={id:id(),kind:'para',text:''};doc.body.push(block);return block.id;}
  return doc.body[Math.min(t.start,doc.body.length-1)].id;
}
