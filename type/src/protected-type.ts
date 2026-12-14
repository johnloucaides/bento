// SPDX-License-Identifier: MIT
// First narrow bento/type workspace client; never boot the standalone editor.
// The host must independently validate the same profile and scope every request.
import { openProtectedDocument, type WorkspaceChannel } from '../../slides/src/protected-document.ts';
import { Store, type Scope } from './store.ts';
import { spliceText, type TypeDoc } from './model.ts';
import { toggleMark, type Mark } from './inline.ts';

const kinds = ['para', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol', 'cell'] as const;
export const TABLE_LIMITS = {columns: 10, rows: 50} as const;
type Kind = typeof kinds[number];
const markKinds = ['b','i','u','s','code'] as const;
type SafeMark = typeof markKinds[number];
export type TextBlock = { id: string; kind: Kind; text: string; marks?: Mark[]; cell?: {table:string;cols:number;head?:boolean} };
export type TextDoc = {
  format: 'bento/type'; version: 1; docId: string; title: string;
  page: { width: number; height: number; marginX: number; marginTop: number; marginBottom: number };
  body: TextBlock[]; footnotes: Record<string, never>; revisions: never[];
  signatures: Record<string, never>; readonly?: boolean;
};
const page = { width: 816, height: 1056, marginX: 104, marginTop: 104, marginBottom: 104 };
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (x: Record<string, unknown>, allowed: string[]) => Object.keys(x).every(k => allowed.includes(k));
const validID = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
const empty = (x: unknown) => object(x) && !Object.keys(x).length;
const validText = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;

export function decodeText(json: string): TextDoc {
  if (json.length > 2_000_000) throw new Error('document too large');
  const d: unknown = JSON.parse(json);
  if (!object(d) || !keys(d, ['format','version','docId','title','page','body','footnotes','revisions','signatures','readonly']) ||
      d.format !== 'bento/type' || d.version !== 1 || !validID(d.docId) || !validText(d.title, 256) ||
      (d.readonly !== undefined && typeof d.readonly !== 'boolean') ||
      !object(d.page) || !keys(d.page, Object.keys(page)) ||
      !Object.entries(page).every(([k,v]) => (d.page as Record<string, unknown>)[k] === v) ||
      !empty(d.footnotes) || !empty(d.signatures) || !Array.isArray(d.revisions) || d.revisions.length ||
      !Array.isArray(d.body) || !d.body.length || d.body.length > 1000) throw new Error('unsupported text document profile');
  const seen = new Set<string>();
  for (const b of d.body) {
    if (!object(b) || !keys(b, ['id','kind','text','marks','cell']) || !validID(b.id) || seen.has(b.id) ||
        !kinds.includes(b.kind as Kind) || !validText(b.text, 100_000)) throw new Error('unsupported text block');
    if (b.marks !== undefined) {
      if (!Array.isArray(b.marks) || !b.marks.length || b.marks.length > 256) throw Error('unsupported marks');
      for (const m of b.marks) {
        if (!object(m) || !keys(m,['t','from','to']) || !markKinds.includes(m.t as SafeMark) ||
            typeof m.from !== 'number' || typeof m.to !== 'number' || !Number.isInteger(m.from) || !Number.isInteger(m.to) ||
            m.from < 0 || m.from >= m.to || m.to > b.text.length) throw Error('unsupported mark');
      }
    }
    if (b.kind==='cell') {
      const c=b.cell;
      if(!object(c)||!keys(c,['table','cols','head'])||!validID(c.table)||typeof c.cols!=='number'||!Number.isInteger(c.cols)||c.cols<1||c.cols>TABLE_LIMITS.columns||(c.head!==undefined&&typeof c.head!=='boolean'))throw Error('invalid cell');
    } else if(b.cell!==undefined)throw Error('cell metadata on non-cell');
    seen.add(b.id);
  }
  const doc=d as unknown as TextDoc;
  const tables=new Set<string>();
  for(let i=0;i<doc.body.length;){
    const b=doc.body[i];if(b.kind!=='cell'){i++;continue;}
    const c=b.cell!;
    if(tables.has(c.table)||seen.has(c.table))throw Error('table identity collision');
    tables.add(c.table);
    let n=0;const head=c.head===true;
    while(i<doc.body.length&&doc.body[i].cell?.table===c.table){
      const p=doc.body[i].cell!;
      if(p.cols!==c.cols||(p.head===true)!==(head&&n<c.cols))throw Error('inconsistent table');
      n++;i++;
    }
    if(n%c.cols||n/c.cols>TABLE_LIMITS.rows)throw Error('incomplete or oversized table');
  }
  return doc;
}
export function blankText(docId: string): TextDoc {
  return decodeText(JSON.stringify({format:'bento/type', version:1, docId, title:'Untitled', page,
    body:[{id:id(),kind:'para',text:''}],footnotes:{},revisions:[],signatures:{}}));
}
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
  return spliceText(block,a,block.text.length-a-z,text.slice(a,text.length-z)) as TextBlock;
}
export function formatBlock(block:TextBlock, from:number, to:number, kind:SafeMark):TextBlock {
  if (!markKinds.includes(kind) || !Number.isInteger(from) || !Number.isInteger(to) || from<0 || to>block.text.length || from>=to) return block;
  const marks=toggleMark(block.marks??[],block.text.length,from,to,kind);
  const next={...block};if(marks.length)next.marks=marks;else delete next.marks;
  return next;
}

// Structural edits in model coordinates, never by splitting DOM nodes.
// The caller supplies a fresh ID; validation of the full draft is atomic.
export function splitProtectedBlock(block:TextBlock, from:number, to:number, newID:string):[TextBlock,TextBlock] {
  if(block.kind==='cell'||!validID(newID)||newID===block.id||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from||to>block.text.length)throw Error('invalid split');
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
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from||to>block.text.length)throw Error('invalid range');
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
