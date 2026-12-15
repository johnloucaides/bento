// SPDX-License-Identifier: MIT
// First narrow bento/type workspace client; never boot the standalone editor.
// The host must independently validate the same profile and scope every request.
import { openProtectedDocument, type WorkspaceChannel } from '../../slides/src/protected-document.ts';
import { TextStore } from './protected-text-store.ts';
import { toggleMark, shift, coversAll, removeMark, addMark } from './mark-ranges.ts';

import { decodeText, id, markKinds, validID, textBoundary, scalarText, TABLE_LIMITS, type Kind, type SafeMark, type TextBlock, type TextDoc, TEXT_STYLE_KINDS, validStyleValue, type TextStyleKind, type TextStyleRun, type TextStyleValue, type TextStyleValues, type ParagraphFormat } from './protected-text-profile.ts';
export { decodeText, blankText, TABLE_LIMITS, type TextBlock, type TextDoc } from './protected-text-profile.ts';

export { TextStore } from './protected-text-store.ts';

// Protected blocks have no standalone note/reference/collaboration fields.
// Use the same shared mark shift algorithm as the upstream full text model.
function spliceText(block:TextBlock,at:number,removed:number,added:string):TextBlock {
  const text=block.text.slice(0,at)+added+block.text.slice(at+removed);
  const next={...block,text};
  if(block.marks?.length){const m=shift(block.marks,at,removed,added.length,text.length);if(m.length)next.marks=m;else delete next.marks;}
  const runs=block.textStyles??[],end=at+removed,delta=added.length-removed;
  const pieces:TextStyleRun[]=[];
  for(const r of runs){
    if(r.from<at)pieces.push({...r,to:Math.min(r.to,at)});
    if(r.to>end)pieces.push({...r,from:Math.max(r.from,end)+delta,to:r.to+delta});
  }
  if(added.length){const values=caretTextStyles(block,at);for(const kind of TEXT_STYLE_KINDS){const value=values[kind];if(value!==undefined)pieces.push({kind,value,from:at,to:at+added.length});}}
  return withTextStyles(next,pieces);
}

function withTextStyles(block:TextBlock,runs:TextStyleRun[]):TextBlock{
  const sorted=runs.filter(r=>r.from<r.to).sort((a,b)=>a.kind.localeCompare(b.kind)||a.from-b.from||a.to-b.to);
  const merged:TextStyleRun[]=[];
  for(const r of sorted){const last=merged.at(-1);if(last&&last.kind===r.kind&&last.value===r.value&&last.to===r.from)last.to=r.to;else merged.push({...r});}
  const next={...block};if(merged.length)next.textStyles=merged;else delete next.textStyles;return next;
}
export function caretTextStyles(block:TextBlock,at:number):TextStyleValues{
  const values:TextStyleValues={};if(!textBoundary(block.text,at))return values;
  for(const r of block.textStyles??[])if(r.from<at&&r.to>=at)Object.assign(values,{[r.kind]:r.value});
  return values;
}
export function rangeTextStyle(block:TextBlock,from:number,to:number,kind:TextStyleKind):TextStyleValue|'mixed'|undefined{
  if(from===to)return caretTextStyles(block,from)[kind];
  const runs=(block.textStyles??[]).filter(r=>r.kind===kind&&r.from<to&&r.to>from).sort((a,b)=>a.from-b.from);
  if(!runs.length)return undefined;
  let at=from;const value=runs[0].value;
  for(const r of runs){if(r.from>at||r.value!==value)return 'mixed';at=Math.max(at,r.to);}
  return at>=to?value:'mixed';
}
export function setTextStyle(block:TextBlock,from:number,to:number,kind:TextStyleKind,value:TextStyleValue|undefined):TextBlock{
  if(!TEXT_STYLE_KINDS.includes(kind)||!textBoundary(block.text,from)||!textBoundary(block.text,to)||from>=to||(value!==undefined&&!validStyleValue(kind,value)))throw Error('invalid text style range');
  const runs:TextStyleRun[]=[];
  for(const r of block.textStyles??[]){if(r.kind!==kind||r.to<=from||r.from>=to){runs.push(r);continue;}if(r.from<from)runs.push({...r,to:from});if(r.to>to)runs.push({...r,from:to});}
  if(value!==undefined)runs.push({kind,from,to,value});return withTextStyles(block,runs);
}
export function clearInlineFormat(block:TextBlock,from:number,to:number):TextBlock{
  if(!textBoundary(block.text,from)||!textBoundary(block.text,to)||from>=to)throw Error('invalid clear range');
  let marks=block.marks??[];for(const t of markKinds)marks=removeMark(marks,block.text.length,from,to,t);
  let next={...block};if(marks.length)next.marks=marks;else delete next.marks;
  for(const kind of TEXT_STYLE_KINDS)next=setTextStyle(next,from,to,kind,undefined);return next;
}

// Reuse the shared Type mark range-shifting logic. The minimal changed
// span preserves formatting outside an ordinary insertion/deletion.
export function editBlockText(block: TextBlock, text: string): TextBlock {
  let a=0, z=0;
  while(a<block.text.length && a<text.length && block.text[a]===text[a]) a++;
  while(z<block.text.length-a && z<text.length-a && block.text[block.text.length-1-z]===text[text.length-1-z]) z++;
  if(!scalarText(text))throw Error('invalid Unicode text');
  while(a>0&&(!textBoundary(block.text,a)||!textBoundary(text,a)))a--;
  while(z>0&&(!textBoundary(block.text,block.text.length-z)||!textBoundary(text,text.length-z)))z--;
  return spliceText(block,a,block.text.length-a-z,text.slice(a,text.length-z));
}
export function formatBlock(block:TextBlock, from:number, to:number, kind:SafeMark):TextBlock {
  if (!markKinds.includes(kind) || !textBoundary(block.text,from) || !textBoundary(block.text,to) || from>=to) return block;
  const marks=toggleMark(block.marks??[],block.text.length,from,to,kind);
  const next={...block};if(marks.length)next.marks=marks;else delete next.marks;
  return next;
}

// Explicit typing format is separate from persisted content until characters
// are inserted. The five admitted marks share the existing range arithmetic.
export function caretMarks(block:TextBlock,at:number):SafeMark[] {
  if(!textBoundary(block.text,at))return [];
  return markKinds.filter(t=>(block.marks??[]).some(m=>m.t===t&&m.from<at&&m.to>=at));
}
export function rangeHasMark(block:TextBlock,from:number,to:number,kind:SafeMark):boolean {
  return textBoundary(block.text,from)&&textBoundary(block.text,to)&&coversAll(block.marks??[],from,to,kind);
}
export function insertWithTypingMarks(block:TextBlock,from:number,to:number,text:string,enabled:readonly SafeMark[],styles?:TextStyleValues):TextBlock {
  const next=replaceProtectedRange(block,from,to,text);
  if(!text.length)return next;
  let m=next.marks??[];
  for(const t of markKinds){
    m=removeMark(m,next.text.length,from,from+text.length,t);
    if(enabled.includes(t))m=addMark(m,next.text.length,{t,from,to:from+text.length});
  }
  if(m.length)next.marks=m;else delete next.marks;
  let result=next;if(styles)for(const kind of TEXT_STYLE_KINDS)result=setTextStyle(result,from,from+text.length,kind,styles[kind]);
  return result;
}

// Copy only admitted paragraph properties when splitting or joining.
function paragraphFormat(b:TextBlock){
  const {align,lh,sb,sa}=b;return {...(align===undefined?{}:{align}),...(lh===undefined?{}:{lh}),...(sb===undefined?{}:{sb}),...(sa===undefined?{}:{sa})};
}

// Formatting a cross-block selection is a single validated content transaction.
// Endpoints are ordered model offsets; zero-length edge blocks are not touched.
export type BlockSpan={start:{id:string;at:number};end:{id:string;at:number}};
export type BlockRange={id:string;from:number;to:number};
export function spanRanges(doc:TextDoc,span:BlockSpan):BlockRange[]{
  const first=doc.body.findIndex(b=>b.id===span.start.id),last=doc.body.findIndex(b=>b.id===span.end.id);
  if(first<0||last<first||!textBoundary(doc.body[first].text,span.start.at)||!textBoundary(doc.body[last].text,span.end.at)||(first===last&&span.start.at>span.end.at))throw Error('invalid selection');
  const out:BlockRange[]=[];
  for(let i=first;i<=last;i++){
    const b=doc.body[i],from=i===first?span.start.at:0,to=i===last?span.end.at:b.text.length;
    if(first!==last&&from===to&&(i===first||i===last))continue;
    out.push({id:b.id,from,to});
  }
  return out;
}
export type SpanFormat={kind:'mark';mark:SafeMark}|{kind:'text';attribute:TextStyleKind;value:TextStyleValue|undefined}|{kind:'clear'}|{kind:'paragraph';field:keyof ParagraphFormat;value:ParagraphFormat[keyof ParagraphFormat]}|{kind:'block';value:Exclude<Kind,'cell'>};
export function formatSpan(store:TextStore,span:BlockSpan,action:SpanFormat):boolean{
  if(store.readOnly)return false;
  const ranges=spanRanges(store.doc,span),byID=new Map(ranges.map(r=>[r.id,r]));
  const inline=action.kind==='mark'||action.kind==='text'||action.kind==='clear';
  const targets=store.doc.body.filter(b=>{const r=byID.get(b.id);return r&&(!inline||r.from<r.to);});
  if(!targets.length)return false;
  if(action.kind==='block'&&targets.some(b=>b.kind==='cell'))throw Error('cannot change cell kind');
  if(action.kind==='paragraph'&&(action.field==='sb'||action.field==='sa')&&targets.some(b=>b.kind==='cell'))throw Error('cannot set cell margins');
  const turnOff=action.kind==='mark'&&targets.every(b=>{const r=byID.get(b.id)!;return rangeHasMark(b,r.from,r.to,action.mark);});
  return store.change(d=>{d.body=d.body.map(b=>{
    const r=byID.get(b.id);if(!r||(inline&&r.from===r.to))return b;
    if(action.kind==='text')return setTextStyle(b,r.from,r.to,action.attribute,action.value);
    if(action.kind==='clear')return clearInlineFormat(b,r.from,r.to);
    if(action.kind==='mark'){
      const next={...b},marks=turnOff?removeMark(b.marks??[],b.text.length,r.from,r.to,action.mark):addMark(b.marks??[],b.text.length,{t:action.mark,from:r.from,to:r.to});
      if(marks.length)next.marks=marks;else delete next.marks;return next;
    }
    if(action.kind==='block')return {...b,kind:action.value};
    const next={...b};if(action.value===undefined)delete next[action.field];else Object.assign(next,{[action.field]:action.value});return next;
  });});
}

// Structural edits in model coordinates, never by splitting DOM nodes.
// The caller supplies a fresh ID; validation of the full draft is atomic.
export function splitProtectedBlock(block:TextBlock, from:number, to:number, newID:string):[TextBlock,TextBlock] {
  if(block.kind==='cell'||!validID(newID)||newID===block.id||!textBoundary(block.text,from)||!textBoundary(block.text,to)||to<from)throw Error('invalid split');
  const portion=(a:number,z:number,id:string,kind:Kind):TextBlock=>{
    const part:TextBlock={...paragraphFormat(block),id,kind,text:block.text.slice(a,z)};
    const marks=(block.marks??[]).filter(m=>m.from<z&&m.to>a).map(m=>({t:m.t,from:Math.max(m.from,a)-a,to:Math.min(m.to,z)-a}));
    if(marks.length)part.marks=marks;
    return withTextStyles(part,(block.textStyles??[]).filter(r=>r.from<z&&r.to>a).map(r=>({...r,from:Math.max(r.from,a)-a,to:Math.min(r.to,z)-a})));
  };
  return [portion(0,from,block.id,block.kind),portion(to,block.text.length,newID,block.kind==='ul'||block.kind==='ol'?block.kind:'para')];
}
export function joinProtectedBlocks(left:TextBlock,right:TextBlock):TextBlock {
  if(left.kind==='cell'||right.kind==='cell')throw Error('cannot join table cell');
  const joined:TextBlock={...paragraphFormat(left),id:left.id,kind:left.kind,text:left.text+right.text};
  const marks=[...(left.marks??[]),...(right.marks??[]).map(m=>({t:m.t,from:m.from+left.text.length,to:m.to+left.text.length}))];
  if(marks.length)joined.marks=marks;
  return withTextStyles(joined,[...(left.textStyles??[]),...(right.textStyles??[]).map(r=>({...r,from:r.from+left.text.length,to:r.to+left.text.length}))]);
}
export function replaceProtectedRange(block:TextBlock,from:number,to:number,text:string):TextBlock {
  if(!textBoundary(block.text,from)||!textBoundary(block.text,to)||to<from)throw Error('invalid range');
  if(!scalarText(text))throw Error('invalid Unicode text');
  return spliceText(block,from,to-from,text);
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
