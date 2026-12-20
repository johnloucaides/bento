// Protected word-processing surface. The DOM is a projection, not an input
// format. No standalone entry, arbitrary HTML, native clipboard API or export.
import { decodeReviewSnapshot, decodeChangeProposals, type Thread, type ChangeProposal } from './protected-review-channel.ts';
import type { WorkspaceChannel, ReviewIntent } from '../../slides/src/protected-document.ts';
import { paginate, drawPages } from './paginate.ts';
import { openProtectedType, formatBlock, caretMarks, rangeHasMark, insertWithTypingMarks, caretTextStyles, rangeTextStyle, setTextStyle, clearInlineFormat, spanRanges, formatSpan, type BlockSpan, type SpanFormat, splitProtectedBlock, joinProtectedBlocks, replaceProtectedRange, tableRun, insertProtectedTable, appendProtectedTableRow, appendProtectedTableColumn, deleteProtectedTableRow, deleteProtectedTableColumn, deleteProtectedTable, TABLE_LIMITS, type TextBlock, type TextStore, type TextDoc } from './protected-type.ts';

import {PAPER_SIZES, PAGE_MARGINS, DEFAULT_PAGE, PAGE_NUMBERING, PAGE_FURNITURE_LIMIT, pageFurniture, paperSize, setPaperSize, type PaperSize, type PageNumbering, textBoundary, scalarText, ALIGNMENTS, LINE_HEIGHTS, PARAGRAPH_SPACING, TEXT_STYLE_CHOICES, TEXT_STYLE_KINDS, type TextStyleKind, type TextStyleValue, type TextStyleValues, type ParagraphFormat, type SafeMark} from './protected-text-profile.ts';

const tags = {para:'p',h1:'h1',h2:'h2',h3:'h3',quote:'blockquote',ul:'li',ol:'li'} as const;
const marks = {b:'strong',i:'em',u:'u',s:'s',code:'code'} as const;
type Style = keyof typeof tags;
type Position = { id:string; from:number; to:number };
const freshID=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const make=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
function paint(node:HTMLElement,b:TextBlock){
  const ranges=b.marks??[];
  const styles=b.textStyles??[];
  const cuts=[...new Set([0,b.text.length,...ranges.flatMap(m=>[m.from,m.to]),...styles.flatMap(m=>[m.from,m.to])])].sort((a,z)=>a-z);
  const out=document.createDocumentFragment();
  for(let i=0;i<cuts.length-1;i++){
    let n:Node=document.createTextNode(b.text.slice(cuts[i],cuts[i+1]));
    for(const kind of Object.keys(marks) as (keyof typeof marks)[]){
      if(!ranges.some(m=>m.t===kind&&m.from<=cuts[i]&&m.to>=cuts[i+1]))continue;
      const e=make(marks[kind]);e.style.cssText=({b:'font-weight:700',i:'font-style:italic',u:'text-decoration:underline',s:'text-decoration:line-through',code:'font-family:monospace;background:#eef1f4'})[kind];e.append(n);n=e;
    }
    const selected=styles.filter(r=>r.from<=cuts[i]&&r.to>=cuts[i+1]);
    if(selected.length){const e=make('span');for(const r of selected){
      if(r.kind==='family')e.style.fontFamily=String(r.value);
      if(r.kind==='size')e.style.fontSize=r.value+'pt';
      if(r.kind==='color')e.style.color=String(r.value);
      if(r.kind==='highlight')e.style.backgroundColor=String(r.value);
    }e.append(n);n=e;}
    out.append(n);
  }
  if(!b.text)out.append(make('br'));
  node.replaceChildren(out);
}
// Sample structural replacement: preserve the first paragraph identity and
// formatting, trim the selected text, and retain the surviving suffix runs.
// Do not cross a heading, list, quote or table boundary, even at offset zero.
export function replaceParagraphSpan(store:TextStore,span:BlockSpan,text:string):Position|null{
  if(store.readOnly||span.start.id===span.end.id)return null;
  const body=store.doc.body,first=body.findIndex(b=>b.id===span.start.id),last=body.findIndex(b=>b.id===span.end.id);
  if(first<0||last<=first||body.slice(first,last+1).some(b=>b.kind!=='para'))return null;
  spanRanges(store.doc,span);
  const at=span.start.at;
  let left=replaceProtectedRange(body[first],at,body[first].text.length,'');
  if(text)left=insertWithTypingMarks(left,at,at,text,caretMarks(left,at),caretTextStyles(left,at));
  const right=replaceProtectedRange(body[last],0,span.end.at,'');
  const joined=joinProtectedBlocks(left,right);
  if(!store.change(d=>{d.body.splice(first,last-first+1,joined);}))return null;
  return {id:left.id,from:at+text.length,to:at+text.length};
}
// Sample table layout edits operate on a validated flat cell run. The caller
// publishes the draft through TextStore.change, never through a DOM edit.
export type TableInsertAxis='row'|'column';
export type TableInsertSide='before'|'after';
export function insertAdjacentTableCells(doc:TextDoc,cellID:string,axis:TableInsertAxis,side:TableInsertSide):string{
  if(doc.readonly||!['row','column'].includes(axis)||!['before','after'].includes(side))throw Error('invalid table insertion');
  const t=tableRun(doc.body,cellID),offset=side==='after'?1:0;
  const metadata=(cols:number,head:boolean)=>({table:t.table,cols,...(head?{head:true}:{})});
  const empty=(cols:number,head:boolean):TextBlock=>({id:freshID(),kind:'cell',text:'',cell:metadata(cols,head)});
  if(axis==='row'){
    if(t.rows>=TABLE_LIMITS.rows)throw Error('row limit');
    const row=t.row+offset,head=t.head&&row===0;
    const cells=Array.from({length:t.cols},()=>empty(t.cols,head));
    // A header is always the first row; inserting above it transfers the role.
    if(head)for(let i=t.start;i<t.start+t.cols;i++){const b=doc.body[i];doc.body[i]={...b,cell:metadata(t.cols,false)};}
    doc.body.splice(t.start+row*t.cols,0,...cells);return cells[t.col].id;
  }
  if(t.cols>=TABLE_LIMITS.columns)throw Error('column limit');
  const col=t.col+offset,cols=t.cols+1,replacement:TextBlock[]=[];let target='';
  for(let row=0;row<t.rows;row++){
    const head=t.head&&row===0,items:TextBlock[]=doc.body.slice(t.start+row*t.cols,t.start+(row+1)*t.cols).map(b=>({...b,cell:metadata(cols,head)}));
    const cell=empty(cols,head);items.splice(col,0,cell);replacement.push(...items);if(row===t.row)target=cell.id;
  }
  doc.body.splice(t.start,t.end-t.start,...replacement);return target;
}
export function setTableHeaderRow(doc:TextDoc,cellID:string,enabled:boolean):boolean{
  if(doc.readonly||typeof enabled!=='boolean')throw Error('invalid header setting');
  const t=tableRun(doc.body,cellID);if(t.head===enabled)return false;
  for(let i=t.start;i<t.start+t.cols;i++){const b=doc.body[i];doc.body[i]={...b,cell:{table:t.table,cols:t.cols,...(enabled?{head:true}:{})}};}
  return true;
}
export type TableCellDirection='left'|'right'|'up'|'down'|'next'|'previous';
export function tableCellTarget(doc:TextDoc,cellID:string,direction:TableCellDirection):string|null{
  try{
    const t=tableRun(doc.body,cellID);let row=t.row,col=t.col;
    switch(direction){case 'left':col--;break;case 'right':col++;break;case 'up':row--;break;case 'down':row++;break;
      case 'next':case 'previous':{const at=t.row*t.cols+t.col+(direction==='next'?1:-1);if(at<0||at>=t.rows*t.cols)return null;row=Math.floor(at/t.cols);col=at%t.cols;break;}
      default:return null;}
    return row>=0&&row<t.rows&&col>=0&&col<t.cols?doc.body[t.start+row*t.cols+col].id:null;
  }catch{return null;}
}
export function rectangularTableSelection(doc:TextDoc,anchor:string,extent:string):{table:string;rows:number;cols:number;ids:string[]}|null{
  try{
    const a=tableRun(doc.body,anchor),b=tableRun(doc.body,extent);
    if(a.table!==b.table||a.start!==b.start||a.end!==b.end||a.cols!==b.cols||a.rows>TABLE_LIMITS.rows||a.cols>TABLE_LIMITS.columns)return null;
    const top=Math.min(a.row,b.row),bottom=Math.max(a.row,b.row),left=Math.min(a.col,b.col),right=Math.max(a.col,b.col),ids:string[]=[];
    for(let r=top;r<=bottom;r++)for(let c=left;c<=right;c++)ids.push(doc.body[a.start+r*a.cols+c].id);
    return {table:a.table,rows:bottom-top+1,cols:right-left+1,ids};
  }catch{return null;}
}
// Simple rectangular TSV only: tabs delimit cells, CR/LF delimit rows.
// Quoting and spreadsheet formulas are not interpreted. A single terminal
// newline is tolerated only when needed to match the selected dimensions.
export function parseTableTSV(raw:string,rows:number,cols:number):string[]|null{
  if(typeof raw!=='string'||!raw||raw.length>65536||!scalarText(raw)||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw)||!Number.isInteger(rows)||!Number.isInteger(cols)||rows<1||rows>TABLE_LIMITS.rows||cols<1||cols>TABLE_LIMITS.columns)return null;
  const lines=raw.replace(/\r\n?/g,'\n').split('\n');
  if(lines.length===rows+1&&lines.at(-1)==='')lines.pop();
  if(lines.length!==rows)return null;
  const grid=lines.map(line=>line.split('\t'));
  return grid.every(row=>row.length===cols)?grid.flat():null;
}
export function replaceTableRectangle(store:TextStore,anchor:string,extent:string,raw:string|null):boolean{
  if(store.readOnly)return false;
  const rect=rectangularTableSelection(store.doc,anchor,extent);if(!rect)return false;
  const values=raw===null?rect.ids.map(()=>''):parseTableTSV(raw,rect.rows,rect.cols);if(!values)return false;
  const map=new Map(rect.ids.map((id,i)=>[id,values[i]]));
  if(!store.doc.body.some(b=>map.has(b.id)&&b.text!==map.get(b.id)))return false;
  return store.change(d=>{d.body=d.body.map(b=>{const text=map.get(b.id);if(text===undefined||text===b.text)return b;
    const next={...b,text};delete next.marks;delete next.textStyles;return next;});});
}
// Bounded continuous-flow geometry for the sample preview only. A table row
// is one indivisible unit; an oversized row is reported, never silently split.
export type LayoutUnit={top:number;bottom:number};
export type LogicalPage={start:number;end:number;overflow:boolean};
export const SAMPLE_LAYOUT_LIMITS={units:20000,pages:2000} as const;
export function logicalPages(units:readonly LayoutUnit[],height:number,complete=true):{pages:LogicalPage[];complete:boolean}{
  if(!Number.isFinite(height)||height<=0)throw Error('invalid page height');
  if(units.length>SAMPLE_LAYOUT_LIMITS.units)throw Error('measurement limit');
  const sorted=units.map(u=>{if(!Number.isFinite(u.top)||!Number.isFinite(u.bottom)||u.bottom<u.top)throw Error('invalid geometry');return {top:Math.max(0,u.top),bottom:Math.max(0,u.bottom)};}).sort((a,b)=>a.top-b.top||a.bottom-b.bottom);
  // Text runs sharing vertical space must not become separate break points.
  const merged:LayoutUnit[]=[];
  for(const u of sorted){const last=merged.at(-1);if(last&&u.top<last.bottom-0.5)last.bottom=Math.max(last.bottom,u.bottom);else merged.push(u);}
  const pages:LogicalPage[]=[];let start=0,bottom=0,used=false,overflow=false;
  for(const u of merged){
    if(used&&u.top>start+0.5&&(overflow||u.bottom-start>height+0.5)){
      pages.push({start,end:u.top,overflow});if(pages.length>=SAMPLE_LAYOUT_LIMITS.pages)return {pages,complete:false};
      start=u.top;bottom=start;used=false;overflow=false;
    }
    // Leading blank space can be part of the first logical page. Report a
    // genuinely oversized unit rather than generating empty pages.
    used=true;bottom=Math.max(bottom,u.bottom);overflow=bottom-start>height+0.5;
  }
  pages.push({start,end:complete?Infinity:Math.max(start,bottom),overflow});return {pages,complete};
}
export function measureSampleLayout(host:HTMLElement,body:readonly TextBlock[],nodes:ReadonlyMap<string,HTMLElement>,marginTop:number,height:number){
  const origin=host.getBoundingClientRect().top+marginTop,units:LayoutUnit[]=[];let complete=true;
  if(!Number.isFinite(origin))throw Error('invalid origin');
  const push=(r:{top:number;bottom:number})=>{if(!Number.isFinite(r.top)||!Number.isFinite(r.bottom)||r.bottom<r.top)throw Error('invalid geometry');if(units.length>=SAMPLE_LAYOUT_LIMITS.units){complete=false;return false;}units.push({top:r.top-origin,bottom:r.bottom-origin});return true;};
  for(let i=0;i<body.length&&complete;i++){
    const b=body[i],node=nodes.get(b.id);if(!node||!host.contains(node))throw Error('missing layout block');
    if(b.kind==='cell'){
      const row=node.parentElement;if(!row||row.localName!=='tr'||!host.contains(row))throw Error('missing table row');
      if(!push(row.getBoundingClientRect()))break;i+=b.cell!.cols-1;continue;
    }
    const box=node.getBoundingClientRect(),walker=host.ownerDocument.createTreeWalker(node,NodeFilter.SHOW_TEXT),range=host.ownerDocument.createRange();
    const first=units.length;let n:Node|null;
    while(complete&&(n=walker.nextNode())){range.selectNodeContents(n);for(const r of Array.from(range.getClientRects())){if(r.height>0&&!push(r))break;}}
    if(!complete)break;
    if(units.length===first){if(!push(box))break;}else{
      // Include the actual block's top and bottom, even for whitespace or
      // paragraphs with unusually large line spacing.
      let top=first,bottom=first;for(let j=first+1;j<units.length;j++){if(units[j].top<units[top].top)top=j;if(units[j].bottom>units[bottom].bottom)bottom=j;}
      units[top].top=Math.min(units[top].top,box.top-origin);units[bottom].bottom=Math.max(units[bottom].bottom,box.bottom-origin);
    }
  }
  return logicalPages(units,height,complete);
}
function styleTextBlock(node:HTMLElement,b:TextBlock){
      node.style.cssText='min-height:1.5em;margin:0 0 0.7em;white-space:pre-wrap;';
      if(b.kind==='cell')node.style.cssText='border:1px solid #999;padding:6px;vertical-align:top;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;';
      if(b.kind==='ul'||b.kind==='ol')node.style.display='list-item';
      // Explicit document styles prevent shell headings and reset CSS from
      // overriding the author-visible hierarchy in either workspace.
      if(b.kind==='h1')node.style.cssText+=';font-size:2em;font-weight:700;line-height:1.2;';
      if(b.kind==='h2')node.style.cssText+=';font-size:1.5em;font-weight:700;line-height:1.25;';
      if(b.kind==='h3')node.style.cssText+=';font-size:1.2em;font-weight:700;line-height:1.3;';
      if(b.kind==='quote')node.style.cssText+=';border-left:3px solid #888;padding-left:1em;font-style:italic;';
      if(b.align!==undefined)node.style.textAlign=b.align;
      if(b.lh!==undefined)node.style.lineHeight=String(b.lh);
      if(b.sb!==undefined)node.style.marginTop=b.sb+'px';
      if(b.sa!==undefined)node.style.marginBottom=b.sa+'px';
}
// Separate, conservative page preview. Whole paragraphs/list items and table
// rows are the units; this is not the continuous editor's line-based layout.
export type PreviewUnit={ids:string[];height:number;table?:string;header?:boolean};
export type PreviewSheet={units:PreviewUnit[];height:number;overflow:boolean};
export function planPreviewSheets(units:readonly PreviewUnit[],height:number):PreviewSheet[]{
  if(!Number.isFinite(height)||height<=0||units.length>1000)throw Error('invalid preview bounds');
  const sheets:PreviewSheet[]=[];const headers=new Map<string,PreviewUnit>();let sheet:PreviewSheet={units:[],height:0,overflow:false};
  const add=(u:PreviewUnit)=>{sheet.units.push(u);sheet.height+=u.height;sheet.overflow=sheet.height>height+0.5;};
  const finish=()=>{if(sheet.units.length)sheets.push(sheet);sheet={units:[],height:0,overflow:false};};
  for(let i=0;i<units.length;i++){
    const u=units[i];if(!u.ids.length||!Number.isFinite(u.height)||u.height<0)throw Error('invalid preview unit');
    if(u.header&&u.table)headers.set(u.table,u);
    const next=units[i+1],pair=u.header&&next?.table===u.table&&next&&u.height+next.height<=height?next.height:0;
    if(sheet.units.length&&(sheet.overflow||sheet.height+u.height+pair>height+0.5)){
      finish();const header=u.table&&!u.header?headers.get(u.table):undefined;if(header)add(header);
    }
    add(u);
  }
  finish();return sheets.length?sheets:[{units:[],height:0,overflow:false}];
}
export function measurePreviewUnits(host:HTMLElement,body:readonly TextBlock[],nodes:ReadonlyMap<string,HTMLElement>):PreviewUnit[]{
  const units:PreviewUnit[]=[],bounds:{top:number;bottom:number}[]=[];
  for(let i=0;i<body.length;i++){
    const b=body[i],node=nodes.get(b.id);if(!node||!host.contains(node))throw Error('missing preview block');
    const count=b.kind==='cell'?b.cell!.cols:1,el=b.kind==='cell'?node.parentElement:node;
    if(!el||!host.contains(el)||(b.kind==='cell'&&el.localName!=='tr'))throw Error('missing preview row');
    const {top,bottom}=el.getBoundingClientRect();if(!Number.isFinite(top)||!Number.isFinite(bottom)||bottom<top)throw Error('invalid preview geometry');
    const blocks=body.slice(i,i+count);if(blocks.length!==count||blocks.some(x=>!nodes.has(x.id)))throw Error('incomplete preview unit');
    units.push({ids:blocks.map(x=>x.id),height:bottom-top,...(b.kind==='cell'?{table:b.cell!.table,header:b.cell!.head===true}:{})});bounds.push({top,bottom});i+=count-1;
  }
  // Account for spacing between units. No content is discarded on overflow.
  for(let i=0;i+1<units.length;i++)units[i].height+=Math.max(0,bounds[i+1].top-bounds[i].bottom);
  return units;
}
// Explicit sample adapter; default protected sessions never receive it.
export type DocumentImageValue={src:string;width:number;alt:string};
export type DocumentImageAdapter={
  open:typeof openProtectedType;
  image(b:TextBlock): (DocumentImageValue&{naturalWidth:number;naturalHeight:number})|null;
  read(file:File):Promise<DocumentImageValue>;
  insert(store:TextStore,after:string|null,image:DocumentImageValue):string|null;
  resize(store:TextStore,id:string,width:number):boolean;
  remove(store:TextStore,id:string):boolean;
  capacity(doc:TextDoc):boolean;
};
function paintDocumentImage(node:HTMLElement,b:TextBlock,adapter?:DocumentImageAdapter):boolean{
  const image=adapter?.image(b);if(!image)return false;
  const img=make('img');img.alt=image.alt;img.draggable=false;img.width=image.naturalWidth;img.height=image.naturalHeight;
  img.style.cssText='display:block;width:'+image.width+'px;max-width:100%;height:auto;';img.src=image.src;
  node.replaceChildren(img);return true;
}
export function renderPreviewSheet(root:HTMLElement,doc:TextDoc,sheet:PreviewSheet,n:number,count:number,images?:DocumentImageAdapter){
  const p=doc.page,f=pageFurniture(p,n,count),page=make('article');page.setAttribute('aria-label','Page preview sheet');
  page.style.cssText='box-sizing:border-box;display:flex;flex-direction:column;width:'+p.width+'px;min-height:'+p.height+'px;padding:0 '+p.marginX+'px;background:#fff;color:#181818;font:16px/1.5 serif;overflow-wrap:anywhere;white-space:pre-wrap;margin:0 auto;';
  const header=make('header',f.header),footer=make('footer',[f.footer,f.number].filter(Boolean).join(' · ')),content=make('section');
  header.setAttribute('aria-label','Preview header');footer.setAttribute('aria-label','Preview footer');content.setAttribute('aria-label','Preview content');
  header.style.cssText='box-sizing:border-box;min-height:'+p.marginTop+'px;display:flex;align-items:center;justify-content:center;font:12px/16px sans-serif;';
  footer.style.cssText='box-sizing:border-box;min-height:'+p.marginBottom+'px;display:flex;align-items:center;justify-content:center;font:12px/16px sans-serif;';
  content.style.cssText='flex:1;min-height:'+(p.height-p.marginTop-p.marginBottom)+'px;';
  const byId=new Map(doc.body.map(b=>[b.id,b]));const ordinal=new Map<string,number>();let run=0;
  for(const b of doc.body){run=b.kind==='ol'?run+1:0;if(run)ordinal.set(b.id,run);}
  let list:HTMLElement|null=null,table:HTMLElement|null=null,tid='';
  for(const unit of sheet.units){
    const blocks=unit.ids.map(id=>{const b=byId.get(id);if(!b)throw Error('stale preview plan');return b;});
    if(unit.table){
      list=null;if(!table||tid!==unit.table){table=make('table');table.style.cssText='width:100%;border-collapse:collapse;table-layout:fixed;margin:0 0 0.7em;';content.append(table);tid=unit.table;}
      const row=make('tr');for(const b of blocks){const cell=make(b.cell!.head?'th':'td');styleTextBlock(cell,b);paint(cell,b);row.append(cell);}table.append(row);
    }else{
      table=null;tid='';const b=blocks[0],node=make(tags[b.kind as Style]);styleTextBlock(node,b);if(!paintDocumentImage(node,b,images))paint(node,b);
      if(b.kind==='ol'||b.kind==='ul'){if(!list||list.localName!==b.kind){list=make(b.kind);list.style.cssText='margin:0;padding-left:1.5em;';if(b.kind==='ol')list.setAttribute('start',String(ordinal.get(b.id)??1));content.append(list);}list.append(node);}else{list=null;content.append(node);}
    }
  }
  page.append(header,content,footer);root.replaceChildren(page);return content;
}
// Bounded print staging uses the same static renderer, never the editable DOM.
export const PRINT_SHEET_LIMIT=64;
export function printSheetFits(p:TextDoc['page'],sheet:PreviewSheet,page:HTMLElement,content:HTMLElement):boolean{
  if(sheet.overflow)return false;
  const box=page.getBoundingClientRect(),inner=content.getBoundingClientRect(),available=p.height-p.marginTop-p.marginBottom,width=p.width-2*p.marginX;
  const fits=(n:number,max:number)=>Number.isFinite(n)&&n>=0&&n<=max+1;
  return box.width>=p.width-1&&box.height>=p.height-1&&fits(box.width,p.width)&&fits(box.height,p.height)&&fits(inner.width,width)&&fits(inner.height,available)&&fits(content.scrollWidth,width)&&fits(content.scrollHeight,available)&&fits(page.scrollWidth,p.width)&&fits(page.scrollHeight,p.height);
}
export function printStageCSS(p:TextDoc['page']):string{
  if(!paperSize(p))throw Error('unsupported print paper');
  return '@media print{@page{size:'+p.width+'px '+p.height+'px;margin:0}body[data-forge-print-ready] > :not([data-forge-print-stage]){display:none!important}body[data-forge-print-ready]{margin:0!important;padding:0!important;background:white!important}body[data-forge-print-ready] > [data-forge-print-stage]{position:static!important;visibility:visible!important;pointer-events:auto!important;margin:0!important;padding:0!important;display:block!important}body:not([data-forge-print-ready]) > [data-forge-print-stage]{display:none!important}[data-forge-print-stage] article{break-after:page;break-inside:avoid;page-break-after:always;page-break-inside:avoid}[data-forge-print-stage] article:last-child{break-after:auto;page-break-after:auto}}';
}
export async function mountProtectedFlow(root:HTMLElement,channel:WorkspaceChannel,options:{plainTextPaste?:boolean;multiParagraphEdit?:boolean;imeComposition?:boolean;advancedTables?:boolean;samplePagination?:boolean;images?:DocumentImageAdapter}={}){
  const session=await (options.images?.open??openProtectedType)(channel);let store=session.store;
  const title=make('input');title.setAttribute('aria-label','Document title');title.maxLength=256;
  const bar=make('header'),status=make('output'),pages=make('output');
  status.setAttribute('aria-live','polite');pages.setAttribute('aria-label','Page count');
  const shell=make('section'),paper=make('article'),overlay=make('div');
  shell.style.cssText='position:relative;max-width:none;flex:none;margin:20px auto;color:#181818;background:white;';
  paper.style.cssText='box-sizing:border-box;outline:none;font:16px/1.5 serif;overflow-wrap:anywhere;white-space:pre-wrap;';
  overlay.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;';
  overlay.setAttribute('aria-hidden','true');
  paper.setAttribute('aria-label','Document body');
  shell.append(paper,overlay);
  // Furniture lives outside editable content. Only the first header and final
  // footer can occupy actual margins in a continuous paper; repeated items
  // are inspectable in a separate page navigator, never over body text.
  const furniturePanel=make('aside');furniturePanel.setAttribute('aria-label','Page furniture preview');
  furniturePanel.style.cssText='flex:none;width:240px;padding:12px;border-left:1px solid #aaa;overflow-wrap:anywhere;';
  const previewPage=make('input');previewPage.type='number';previewPage.min='1';previewPage.step='1';previewPage.value='1';previewPage.setAttribute('aria-label','Preview page number');previewPage.style.width='5em';
  const previewHeader=make('p'),previewFooter=make('p'),previewNumber=make('p'),previewCount=make('small');
  furniturePanel.append(make('h2','Header and footer preview'),make('p','Repeated furniture for the selected logical page. Continuous view, not print layout.'),previewPage,previewCount,make('h3','Header'),previewHeader,make('h3','Footer'),previewFooter,previewNumber);
  furniturePanel.hidden=true;
  let measuredPages=1,measurementComplete=true;
  let previewOpen=false,previewSheets:PreviewSheet[]|null=null,previewIndex=0;
  const previewToggle=make('button','Open page preview'),previewClose=make('button','Close page preview'),sheetBack=make('button','Previous preview sheet'),sheetNext=make('button','Next preview sheet');
  for(const b of [previewToggle,previewClose,sheetBack,sheetNext])b.type='button';
  const previewPanel=make('section'),sheetStage=make('div'),sheetInfo=make('p'),sheetBar=make('div');
  previewPanel.setAttribute('aria-label','Read-only page preview');previewPanel.hidden=true;
  sheetStage.style.cssText='overflow:auto;max-height:70vh;background:#dce2e8;padding:12px;';sheetInfo.setAttribute('aria-live','polite');
  sheetBar.append(sheetBack,sheetNext,previewClose,sheetInfo);previewPanel.append(sheetBar,sheetStage);
  function clearPreview(){previewOpen=false;previewSheets=null;previewPanel.hidden=true;sheetStage.replaceChildren();previewToggle.setAttribute('aria-expanded','false');}
  function showPreview(){
    if(!previewOpen||closed||!previewSheets)return;
    previewIndex=Math.max(0,Math.min(previewSheets.length-1,previewIndex));const sheet=previewSheets[previewIndex];
    const content=renderPreviewSheet(sheetStage,store.doc,sheet,previewIndex+1,previewSheets.length,options.images);
    const p=store.doc.page,available=p.height-p.marginTop-p.marginBottom,actual=content.getBoundingClientRect?.().height;
    sheetInfo.textContent='Preview sheet '+(previewIndex+1)+' / '+previewSheets.length+' · Whole-block preview; not print layout.'+(sheet.overflow||typeof actual==='number'&&actual>available+0.5?' · Oversized content: sheet expands, no clipping.':'');
    sheetBack.disabled=previewIndex===0;sheetNext.disabled=previewIndex===previewSheets.length-1;
  }
  function rebuildPreview(){
    if(!previewOpen||closed)return;
    if(composing||session.status()==='denied'||session.status()==='closed'||session.status()==='conflict'){clearPreview();return;}
    try{const p=store.doc.page;previewSheets=planPreviewSheets(measurePreviewUnits(paper,store.doc.body,nodes),p.height-p.marginTop-p.marginBottom);showPreview();}
    catch{previewSheets=null;sheetStage.replaceChildren();sheetInfo.textContent='Page preview unavailable';sheetBack.disabled=sheetNext.disabled=true;}
  }
  if(options.samplePagination){
    furniturePanel.append(previewToggle);previewToggle.setAttribute('aria-expanded','false');previewToggle.onclick=()=>{if(closed||composing||!layout||session.status()==='denied'||session.status()==='closed'||session.status()==='conflict')return;previewOpen=true;previewIndex=0;previewPanel.hidden=false;previewToggle.setAttribute('aria-expanded','true');rebuildPreview();previewPanel.scrollIntoView?.({block:'start'});};
    previewClose.onclick=()=>{clearPreview();previewToggle.focus();};sheetBack.onclick=()=>{if(previewOpen&&previewSheets&&previewIndex>0){previewIndex--;showPreview();}};sheetNext.onclick=()=>{if(previewOpen&&previewSheets&&previewIndex+1<previewSheets.length){previewIndex++;showPreview();}};
  }
  const preparePrint=make('button','Prepare document print'),printNow=make('button','Print prepared document'),cancelPrint=make('button','Cancel print preparation'),printInfo=make('p');
  for(const b of [preparePrint,printNow,cancelPrint])b.type='button';
  printInfo.setAttribute('aria-live','polite');printNow.disabled=cancelPrint.disabled=true;
  type PrintTicket={stage:HTMLElement;store:TextStore;doc:TextDoc;revision:number;checks:{sheet:PreviewSheet;page:HTMLElement;content:HTMLElement}[];ready:boolean;printing?:boolean;cleanup?:()=>void};
  let printTicket:PrintTicket|null=null;
  const printAllowed=()=>!!options.samplePagination&&!closed&&!saving&&!reviewBusy&&!composing&&!cellRange&&!imageBusy&&!!layout&&layout.complete&&!['conflict','denied','closed'].includes(session.status())&&!furnitureTextPending();
  const ownsPrint=(t:PrintTicket)=>printTicket===t&&printAllowed()&&t.store===store&&t.doc===store.doc&&t.revision===store.revision&&document.body.contains(t.stage);
  function clearPrint(message=''){
    const prior=printTicket;printTicket=null;
    if(prior){prior.cleanup?.();document.body.removeAttribute('data-forge-print-ready');prior.stage.remove();}
    printNow.disabled=cancelPrint.disabled=true;printInfo.textContent=message;
  }
  function refreshPrint(){if(!options.samplePagination)return;if(printTicket&&!ownsPrint(printTicket))clearPrint('Print preparation invalidated');preparePrint.disabled=!printAllowed()||!!printTicket;}
  function sheetsFit(t:PrintTicket){return t.checks.every(c=>printSheetFits(t.doc.page,c.sheet,c.page,c.content));}
  async function prepareDocumentPrint(){
    if(!printAllowed()||printTicket)return;
    const doc=store.doc,p=doc.page;let t:PrintTicket|null=null;
    try{
      const sheets=planPreviewSheets(measurePreviewUnits(paper,doc.body,nodes),p.height-p.marginTop-p.marginBottom);
      if(sheets.length>PRINT_SHEET_LIMIT||sheets.some(s=>s.overflow))throw Error('Page exceeds print bounds or sheet limit');
      const stage=make('div');stage.setAttribute('data-forge-print-stage','true');stage.setAttribute('aria-hidden','true');stage.style.cssText='position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none;width:'+p.width+'px;';
      const css=make('style',printStageCSS(p));stage.append(css);
      t={stage,store,doc,revision:store.revision,checks:[],ready:false};printTicket=t;preparePrint.disabled=true;cancelPrint.disabled=false;printInfo.textContent='Checking print sheets…';
      let count=0;
      for(const [i,sheet] of sheets.entries()){
        const temp=make('div'),content=renderPreviewSheet(temp,doc,sheet,i+1,sheets.length,options.images),page=temp.children[0] as HTMLElement;
        count+=page.querySelectorAll('*').length;if(count>20000)throw Error('Print element limit');stage.append(page);t.checks.push({sheet,page,content});
      }
      document.body.append(stage);
      // Decode images before checking their actual geometry, not just their headers.
      for(const img of Array.from(stage.querySelectorAll('img'))){await img.decode();if(!ownsPrint(t))return;if(!img.complete||!img.naturalWidth||!img.naturalHeight)throw Error('Image could not be decoded');}
      if(!ownsPrint(t))return;
      if(!sheetsFit(t))throw Error('Rendered sheet exceeds print bounds');
      t.ready=true;printNow.disabled=false;printInfo.textContent=sheets.length+' print sheet(s) ready. Use matching paper size and 100% scale; turn off browser headers and footers.';
    }catch{if(!t||printTicket===t){clearPrint('Print refused: oversized content, image decode or layout limit');refreshPrint();}}
  }
  if(options.samplePagination){
    furniturePanel.append(preparePrint,printNow,cancelPrint,printInfo);
    preparePrint.onclick=()=>{void prepareDocumentPrint();};cancelPrint.onclick=()=>{clearPrint('Print preparation cancelled');refreshPrint();};
    printNow.onclick=()=>{const t=printTicket;if(t?.printing)return;if(!t?.ready||!ownsPrint(t)||!sheetsFit(t)){clearPrint('Print refused: stale or oversized layout');refreshPrint();return;}const win=document.defaultView;if(!win||typeof win.print!=='function'){clearPrint('Browser printing unavailable');refreshPrint();return;}
      t.printing=true;printNow.disabled=true;document.body.setAttribute('data-forge-print-ready','true');const done=()=>{if(printTicket===t){clearPrint('Print dialog closed');refreshPrint();schedule();}};t.cleanup=()=>win.removeEventListener('afterprint',done);win.addEventListener('afterprint',done,{once:true});
      try{win.print();}catch{clearPrint('Browser printing unavailable');refreshPrint();}
    };
  }
  let layout:ReturnType<typeof logicalPages>|null=null;
  const pageBack=make('button','Previous page'),pageNext=make('button','Next page'),pageGo=make('button','Go to page'),layoutStatus=make('small');
  for(const b of [pageBack,pageNext,pageGo])b.type='button';
  layoutStatus.setAttribute('aria-live','polite');
  if(options.samplePagination){furniturePanel.append(pageBack,pageNext,pageGo,layoutStatus);pageBack.onclick=()=>navigatePage(Number(previewPage.value)-1);pageNext.onclick=()=>navigatePage(Number(previewPage.value)+1);pageGo.onclick=()=>navigatePage(Number(previewPage.value));}
  function navigatePage(n:number){
    if(closed||!layout||!Number.isInteger(n)||n<1||n>layout.pages.length)return;
    previewPage.value=String(n);updateFurniturePreview();
    const y=layout.pages[n-1].start+store.doc.page.marginTop;
    // The scroll container owns the continuous paper. Do not change the
    // model selection or focus an editable block on navigation.
    main.scrollTop=Math.max(0,main.scrollTop+paper.getBoundingClientRect().top-main.getBoundingClientRect().top+y);
  }
  function updateFurniturePreview(){
    const p=store.doc.page;const n=Math.max(1,Math.min(measuredPages,Math.trunc(previewPage.valueAsNumber)||1));
    previewPage.max=String(measuredPages);previewPage.value=String(n);previewCount.textContent=' of '+measuredPages+(measurementComplete?'':'+');
    const f=pageFurniture(p,n,measuredPages,measurementComplete);
    previewHeader.textContent=f.header||'(none)';previewFooter.textContent=f.footer||'(none)';previewNumber.textContent=f.number;
    furniturePanel.hidden=!options.samplePagination&&!p.header&&!p.footer&&(!p.numbering||p.numbering==='none');
    if(options.samplePagination){pageBack.disabled=!layout||n<=1;pageNext.disabled=!layout||n>=measuredPages;pageGo.disabled=!layout;previewPage.disabled=!layout;layoutStatus.textContent=!layout?'Measuring layout…':(layout.pages[n-1]?.overflow?'Oversized content: page height exceeded. ':'')+(measurementComplete?'Logical page guides, not print layout.':'Partial measurement: layout limit reached.');}
  }
  previewPage.onchange=()=>{if(options.samplePagination){const n=Math.max(1,Math.min(measuredPages,Math.trunc(previewPage.valueAsNumber)||1));navigatePage(n);}else updateFurniturePreview();};
  const nodes=new Map<string,HTMLElement>();
  let closed=false,saving=false,raf=0,active:Position|null=null;
  let composing=false;
  type Composition={node:HTMLElement;position:Position;store:TextStore;revision:number;pending:typeof typing};
  let ime:Composition|null=null;
  let compositionNode:HTMLElement|null=null;
  let compositionTail:{node:HTMLElement;position:Position;revision:number}|null=null;
  let multi:BlockSpan|null=null;
  let cellRange:{anchor:string;extent:string;revision:number}|null=null;
  let paintedRange=new Set<string>();
  let typing:{id:string;at:number;enabled:SafeMark[];values:TextStyleValues}|null=null;
  const inlineControls=new Map<TextStyleKind,HTMLSelectElement>();
  const formatButtons=new Map<SafeMark,HTMLButtonElement>();
  const formatHelp=make('small','Select text to format, or place the caret and toggle a style before typing.');
  formatHelp.setAttribute('aria-live','polite');
  let reviewBusy=false,reviewThreads:Thread[]=[],proposals:ChangeProposal[]=[],reviewRevision='',reviewMessage='';
  let reviewSelection:Position|null=null,reviewSelectionRevision='';
  let proposalSelection:Position|null=null,proposalSelectionRevision='';
  const baseLocked=()=>closed||reviewBusy||session.reviewBlocked()||store.readOnly||session.status()==='conflict'||session.status()==='denied'||session.status()==='closed';
  const locked=()=>baseLocked()||!!options.imeComposition&&composing||!!cellRange;
  const actions:HTMLButtonElement[]=[];
  const button=(name:string,fn:()=>void)=>{const b=make('button',name);b.type='button';b.onmousedown=e=>e.preventDefault();b.onclick=fn;bar.append(b);actions.push(b);return b;};
  bar.append(title);
  const save=button('Save revision',()=>{if(locked()||saving||!applyFurnitureText())return;saving=true;refresh();void session.save().finally(()=>{saving=false;if(!closed){refresh();if(reviewRevision!==session.revision())void loadReview();}});});
  const undo=button('Undo',()=>{if(!locked()&&store.undo())render();});
  const redo=button('Redo',()=>{if(!locked()&&store.redo())render();});
  const styles=make('select');styles.setAttribute('aria-label','Paragraph style');
  for(const kind of Object.keys(tags) as Style[]){const o=make('option',({para:'Normal text',h1:'Heading 1',h2:'Heading 2',h3:'Heading 3',quote:'Quotation',ul:'Bulleted list',ol:'Numbered list'})[kind]);o.value=kind;styles.append(o);}
  const mixedStyle=make('option','Mixed paragraph styles');mixedStyle.value='mixed';mixedStyle.disabled=true;styles.append(mixedStyle);
  bar.append(styles);
  const pageTools=make('details'),pageSummary=make('summary','Page layout');pageTools.append(pageSummary);
  pageTools.style.cssText='display:inline-block;vertical-align:middle;padding:4px;';
  const pageFields:HTMLSelectElement[]=[];
  function pageSelect(label:string,choices:readonly (readonly [string,string])[],change:(d:typeof store.doc,v:string)=>void){
    const field=make('select');field.setAttribute('aria-label',label);field.title=label;
    for(const [value,name] of choices){const o=make('option',name);o.value=value;field.append(o);}
    field.onchange=()=>{if(!locked())apply(()=>store.change(d=>{change(d,field.value);}));};
    pageTools.append(field);pageFields.push(field);return field;
  }
  // All page edits use the same validated document transaction as text edits.
  const sizeField=pageSelect('Paper size',[['letter','US Letter'],['a4','A4'],['legal','US Legal']],(d,v)=>{
    if(Object.hasOwn(PAPER_SIZES,v))d.page=setPaperSize(d.page,v as PaperSize,d.page.width>d.page.height);
  });
  const orientationField=pageSelect('Orientation',[['portrait','Portrait'],['landscape','Landscape']],(d,v)=>{
    d.page=setPaperSize(d.page,paperSize(d.page)!,v==='landscape');
  });
  const marginFields=(['marginX','marginTop','marginBottom'] as const).map((key,i)=>pageSelect(['Side margins','Top margin','Bottom margin'][i],PAGE_MARGINS.map(v=>[String(v),(['Sides','Top','Bottom'][i])+': '+(v===104?'Legacy 104 px':(v/96)+' in')] as const),(d,v)=>{
    d.page[key]=Number(v);
  }));
  const resetPage=make('button','Reset page layout');resetPage.type='button';resetPage.onclick=()=>{if(!locked())apply(()=>store.change(d=>{d.page={...d.page,...DEFAULT_PAGE};}));};
  pageTools.append(resetPage);bar.append(pageTools);
  const pageInfo=make('small');pageTools.append(pageInfo);
  const furnitureTools=make('details');furnitureTools.style.cssText='display:inline-block;vertical-align:middle;padding:4px;';
  furnitureTools.append(make('summary','Headers and footers'));
  const headerInput=make('input'),footerInput=make('input');
  for(const [field,label] of [[headerInput,'Header text'],[footerInput,'Footer text']] as const){
    field.type='text';field.maxLength=PAGE_FURNITURE_LIMIT;field.setAttribute('aria-label',label);field.placeholder=label;
    const wrapper=make('label',label);wrapper.append(field);furnitureTools.append(wrapper);
    field.oninput=refreshPrint;field.onchange=()=>{applyFurnitureText();refreshPrint();};
    field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();applyFurnitureText();}};
  }
  function furnitureTextPending(){return headerInput.value!==(store.doc.page.header??'')||footerInput.value!==(store.doc.page.footer??'');}
  function applyFurnitureText(){
    if(locked())return false;if(!furnitureTextPending())return true;
    const header=headerInput.value,footer=footerInput.value;
    const ok=apply(()=>store.change(d=>{if(header)d.page.header=header;else delete d.page.header;if(footer)d.page.footer=footer;else delete d.page.footer;}));
    headerInput.value=store.doc.page.header??'';footerInput.value=store.doc.page.footer??'';return ok;
  }
  const applyFurniture=make('button','Apply header and footer');applyFurniture.type='button';applyFurniture.onclick=()=>{applyFurnitureText();};furnitureTools.append(applyFurniture);
  const numbering=make('select');numbering.setAttribute('aria-label','Page numbering');
  for(const [value,label] of [['none','No page numbers'],['number','Page number'],['total','Page X of Y']] as const){const o=make('option',label);o.value=value;numbering.append(o);}
  numbering.onchange=()=>{if(!locked()&&PAGE_NUMBERING.includes(numbering.value as PageNumbering))apply(()=>store.change(d=>{if(numbering.value==='none')delete d.page.numbering;else d.page.numbering=numbering.value as PageNumbering;}));};
  const clearFurniture=make('button','Clear headers and footers');clearFurniture.type='button';clearFurniture.onclick=()=>{if(!locked())apply(()=>store.change(d=>{delete d.page.header;delete d.page.footer;delete d.page.numbering;}));};
  furnitureTools.append(numbering,clearFurniture);bar.append(furnitureTools);
  function refreshPage(){
    const p=store.doc.page;sizeField.value=paperSize(p)!;orientationField.value=p.width>p.height?'landscape':'portrait';
    (['marginX','marginTop','marginBottom'] as const).forEach((key,i)=>{marginFields[i].value=String(p[key]);});
    for(const field of pageFields)field.disabled=locked();resetPage.disabled=locked();
    if(document.activeElement!==headerInput)headerInput.value=p.header??'';
    if(document.activeElement!==footerInput)footerInput.value=p.footer??'';
    numbering.value=p.numbering??'none';headerInput.disabled=footerInput.disabled=numbering.disabled=clearFurniture.disabled=applyFurniture.disabled=locked();
    pageInfo.textContent=' Text area: '+(p.width-2*p.marginX)+' × '+(p.height-p.marginTop-p.marginBottom)+' px · continuous layout guides';
    shell.style.width=p.width+'px';paper.style.width=p.width+'px';paper.style.minHeight=p.height+'px';
    paper.style.padding=p.marginTop+'px '+p.marginX+'px '+p.marginBottom+'px';
  }
  const paragraphControls=new Map<keyof ParagraphFormat,HTMLSelectElement>();
  function paragraphSelect<K extends keyof ParagraphFormat>(key:K,label:string,choices:readonly NonNullable<ParagraphFormat[K]>[],show:(v:NonNullable<ParagraphFormat[K]>)=>string){
    const field=make('select');field.setAttribute('aria-label',label);field.title=label;
    const def=make('option',label+': default');def.value='';field.append(def);
    const mixed=make('option',label+': mixed');mixed.value='mixed';mixed.disabled=true;field.append(mixed);
    for(const v of choices){const option=make('option',label+': '+show(v));option.value=String(v);field.append(option);}
    field.addEventListener('pointerdown',captureToolbar);field.addEventListener('focus',captureToolbar);
    field.onchange=()=>{
      const value=choices.find(v=>String(v)===field.value);if(field.value!==''&&value===undefined)return;
      if(multi){applyMulti({kind:'paragraph',field:key,value});return;}
      const p=active,b=p&&store.doc.body.find(x=>x.id===p.id);if(locked()||!p||!b)return;
      if(b.kind==='cell'&&(key==='sb'||key==='sa'))return;
      apply(()=>store.changeBlock(p.id,x=>{const next={...x};if(value===undefined)delete next[key];else Object.assign(next,{[key]:value});return next;}),p);
    };
    paragraphControls.set(key,field);bar.append(field);
  }
  paragraphSelect('align','Align',ALIGNMENTS,v=>v[0].toUpperCase()+v.slice(1));
  paragraphSelect('lh','Line spacing',LINE_HEIGHTS,String);
  paragraphSelect('sb','Before',PARAGRAPH_SPACING,v=>v+' px');
  paragraphSelect('sa','After',PARAGRAPH_SPACING,v=>v+' px');
  const selectAll=button('Select all document text',()=>{const text=store.doc.body.filter(b=>!options.images?.image(b)),first=text[0],last=text.at(-1);if(!first||!last)return;restoreSpan({start:{id:first.id,at:0},end:{id:last.id,at:last.text.length}});});
  let imageSelection='',imageBusy=false,imageEpoch=0;
  let imageTicket:{target:string|null;store:TextStore;revision:number;epoch:number}|null=null,deleteImageTicket='';
  const imageTools=make('div');imageTools.setAttribute('aria-label','Document image tools');
  const imageFile=make('input');imageFile.type='file';imageFile.accept='image/png';imageFile.hidden=true;imageFile.setAttribute('aria-label','Document PNG file');
  const imageWidth=make('input');imageWidth.type='number';imageWidth.min='16';imageWidth.max='2048';imageWidth.step='1';imageWidth.setAttribute('aria-label','Document image width');
  const imageTarget=()=>imageSelection||active?.id||null;
  const selectedImage=()=>{const b=store.doc.body.find(x=>x.id===imageSelection);return b&&options.images?.image(b);};
  const imageAllowed=()=>!!options.images&&!locked()&&!saving&&!imageBusy;
  const canInsertImage=()=>imageAllowed()&&!multi&&!!options.images?.capacity(store.doc)&&store.doc.body.find(b=>b.id===imageTarget())?.kind!=='cell'&&(imageTarget()!==null||store.doc.body.at(-1)?.kind!=='cell');
  function selectImage(id:string){const b=store.doc.body.find(b=>b.id===id);if(!b||!options.images?.image(b)||!nodes.has(id))return;setActive(null);imageSelection=id;document.getSelection()?.removeAllRanges();refresh();}
  const insertImage=button('Insert PNG document image',()=>{if(!canInsertImage())return;imageTicket={target:imageTarget(),store,revision:store.revision,epoch:++imageEpoch};imageFile.click();});
  const resizeImage=button('Apply image width',()=>{if(!imageAllowed()||!selectedImage()||!imageWidth.value.trim())return;const id=imageSelection;try{if(options.images?.resize(store,id,Number(imageWidth.value))){render();selectImage(id);nodes.get(id)?.focus();return;}}catch{}imageControls();status.textContent='Image width refused';});
  const removeImage=button('Remove document image',()=>{if(imageAllowed()&&selectedImage()){deleteImageTicket=JSON.stringify([imageSelection,store.revision]);imageControls();}});
  const confirmImage=button('Confirm image removal',()=>{if(!imageAllowed()||!selectedImage()||deleteImageTicket!==JSON.stringify([imageSelection,store.revision]))return;deleteImageTicket='';try{if(options.images?.remove(store,imageSelection))render();}catch{status.textContent='Image removal refused';}});
  const cancelImage=button('Cancel image removal',()=>{deleteImageTicket='';imageControls();});
  if(options.images){imageTools.append(insertImage,imageFile,imageWidth,resizeImage,removeImage,confirmImage,cancelImage);bar.append(imageTools);}else bar.replaceChildren(...Array.from(bar.children).filter(b=>![insertImage,resizeImage,removeImage,confirmImage,cancelImage].includes(b as HTMLButtonElement)));
  function imageControls(){
    if(!options.images)return;
    const current=selectedImage(),allowed=imageAllowed(),armed=!!current&&allowed&&deleteImageTicket===JSON.stringify([imageSelection,store.revision]);
    if(!armed)deleteImageTicket='';insertImage.disabled=!canInsertImage();imageFile.disabled=insertImage.disabled;imageWidth.disabled=resizeImage.disabled=removeImage.disabled=!allowed||!current;
    if(document.activeElement!==imageWidth)imageWidth.value=current?String(current.width):'';
    confirmImage.hidden=cancelImage.hidden=!armed;confirmImage.disabled=cancelImage.disabled=!armed;
    for(const node of paper.querySelectorAll<HTMLElement>('[data-document-image]')){const on=node.dataset.id===imageSelection;node.setAttribute('aria-pressed',String(on));node.style.outline=on?'2px solid #1769aa':'';}
  }
  imageFile.addEventListener('cancel',()=>{imageTicket=null;imageEpoch++;});
  imageFile.addEventListener('change',()=>{void(async()=>{
    const ticket=imageTicket,file=imageFile.files?.[0];imageTicket=null;imageFile.value='';if(!ticket||!file||!canInsertImage()||ticket.target!==imageTarget()||ticket.revision!==store.revision||ticket.store!==store)return;
    imageBusy=true;imageControls();refreshPrint();const owns=()=>!closed&&!locked()&&!saving&&store===ticket.store&&store.revision===ticket.revision&&imageTarget()===ticket.target&&imageEpoch===ticket.epoch&&root.contains(imageTools);
    try{const image=await options.images!.read(file);if(!owns())return;const id=options.images!.insert(store,ticket.target,image);if(!id)throw Error('image limit');render();selectImage(id);nodes.get(id)?.focus();}
    catch{if(owns())status.textContent='Image refused: choose a supported PNG within sample limits';}
    finally{imageBusy=false;if(!closed){imageControls();refreshPrint();}}
  })();});
  const add=button('Add paragraph',()=>{if(locked())return;const id=freshID();apply(()=>store.change(d=>d.body.push({id,kind:'para',text:''})),{id,from:0,to:0});});
  const tableRows=make('input'),tableCols=make('input');
  for(const [input,label,max,value] of [[tableRows,'Table rows',TABLE_LIMITS.rows,3],[tableCols,'Table columns',TABLE_LIMITS.columns,3]] as const){
    input.type='number';input.min='1';input.max=String(max);input.step='1';input.value=String(value);input.setAttribute('aria-label',label);input.style.width='4em';bar.append(input);
  }
  const insertTable=button('Insert table',()=>{
    if(locked())return;let first='';
    apply(()=>store.change(d=>{first=insertProtectedTable(d,active?.id??null,tableRows.valueAsNumber,tableCols.valueAsNumber);}));
    if(first)restore({id:first,from:0,to:0});
  });
  const addRow=button('Add table row',()=>{const p=active;if(!p||locked())return;let first='';apply(()=>store.change(d=>{first=appendProtectedTableRow(d,p.id);}));if(first)restore({id:first,from:0,to:0});});
  const addCol=button('Add table column',()=>{const p=active;if(!p||locked())return;let first='';apply(()=>store.change(d=>{first=appendProtectedTableColumn(d,p.id);}));if(first)restore({id:first,from:0,to:0});});
  const adjacent: {axis:TableInsertAxis;b:HTMLButtonElement}[]=[];
  let headerToggle:HTMLButtonElement|undefined;
  if(options.advancedTables){
    for(const [axis,side,name] of [['row','before','Insert row above'],['row','after','Insert row below'],['column','before','Insert column left'],['column','after','Insert column right']] as const){
      const b=button(name,()=>{const p=active;if(!p||multi||locked()||b.disabled||store.doc.body.find(x=>x.id===p.id)?.kind!=='cell')return;let target='';if(apply(()=>store.change(d=>{target=insertAdjacentTableCells(d,p.id,axis,side);})))restore({id:target,from:0,to:0});});adjacent.push({axis,b});
    }
    headerToggle=button('Header row',()=>{const p=active;if(!p||multi||locked()||headerToggle?.disabled||store.doc.body.find(x=>x.id===p.id)?.kind!=='cell')return;const next=!tableRun(store.doc.body,p.id).head;apply(()=>store.change(d=>{setTableHeaderRow(d,p.id,next);}),p);});
    headerToggle.setAttribute('aria-pressed','false');headerToggle.title='Toggle the first row as a table header';
  }
  const cellNav:{direction:TableCellDirection;b:HTMLButtonElement}[]=[];
  let rangeToggle:HTMLButtonElement|undefined,rangeStatus:HTMLElement|undefined;
  let rangeEditor:HTMLElement|undefined,rangeData:HTMLTextAreaElement|undefined,rangePaste:HTMLButtonElement|undefined,rangeClear:HTMLButtonElement|undefined,rangeConfirm:HTMLButtonElement|undefined,rangeCancel:HTMLButtonElement|undefined;
  let rangeBinding='',clearBinding='';
  const selectionBinding=()=>cellRange?JSON.stringify([cellRange.anchor,cellRange.extent,cellRange.revision]):'';
  function applyRange(raw:string|null){
    const prior=cellRange;if(!prior||baseLocked()||saving||composing||!currentRectangle()||rangeBinding!==selectionBinding())return;
    try{if(!replaceTableRectangle(store,prior.anchor,prior.extent,raw)){status.textContent='No change: data must match the selected rectangle exactly';return;}
      render();restore({id:prior.extent,from:0,to:0});
    }catch{status.textContent='Table edit refused: document limit or profile';}
  }
  function currentRectangle(){return cellRange&&cellRange.revision===store.revision?rectangularTableSelection(store.doc,cellRange.anchor,cellRange.extent):null;}
  function endCellRange(focus=true){const prior=cellRange;cellRange=null;setActive(null);refresh();if(focus&&prior&&!locked())restore({id:prior.extent,from:0,to:0});}
  function extendCellRange(id:string){
    if(!cellRange||baseLocked()||!currentRectangle()||!rectangularTableSelection(store.doc,cellRange.anchor,id))return false;
    cellRange.extent=id;refresh();nodes.get(id)?.focus();return true;
  }
  function navigateCell(direction:TableCellDirection){
    if(!options.advancedTables||baseLocked()||composing||saving)return;
    const id=cellRange?.extent??active?.id;if(!id)return;
    const next=tableCellTarget(store.doc,id,direction);if(!next)return;
    if(cellRange)extendCellRange(next);else if(!locked())restore({id:next,from:0,to:0});
  }
  if(options.advancedTables){
    for(const [direction,name] of [['left','Cell left'],['right','Cell right'],['up','Cell above'],['down','Cell below']] as const){const b=button(name,()=>{if(!b.disabled)navigateCell(direction);});cellNav.push({direction,b});}
    rangeToggle=button('Select cell range',()=>{
      if(rangeToggle?.disabled||baseLocked()||composing||saving)return;
      if(cellRange){endCellRange();return;}
      const p=active;if(!p||multi||!rectangularTableSelection(store.doc,p.id,p.id))return;
      cellRange={anchor:p.id,extent:p.id,revision:store.revision};store.breakRun();setActive(null);document.getSelection()?.removeAllRanges();refresh();nodes.get(p.id)?.focus();
    });rangeToggle.setAttribute('aria-pressed','false');rangeToggle.title='Select a rectangle of table cells using arrows or click; Escape exits';
    rangeStatus=make('small');rangeStatus.setAttribute('aria-label','Cell selection status');rangeStatus.setAttribute('aria-live','polite');rangeStatus.hidden=true;bar.append(rangeStatus);
    rangeEditor=make('div');rangeEditor.setAttribute('aria-label','Cell range editing');rangeEditor.hidden=true;
    rangeData=make('textarea');rangeData.setAttribute('aria-label','Table paste data');rangeData.maxLength=65536;rangeData.rows=3;rangeData.placeholder='Paste tab-separated plain text here';
    rangeData.addEventListener('input',()=>{clearBinding='';tableControls();});
    rangePaste=button('Apply table paste',()=>{if(!rangePaste?.disabled&&rangeData)applyRange(rangeData.value);});
    rangeClear=button('Clear selected cells',()=>{if(rangeClear?.disabled||!currentRectangle())return;clearBinding=selectionBinding();tableControls();rangeConfirm?.focus();});
    rangeConfirm=button('Confirm cell clear',()=>{if(rangeConfirm?.disabled||!clearBinding||clearBinding!==selectionBinding())return;clearBinding='';tableControls();applyRange(null);});
    rangeCancel=button('Cancel cell clear',()=>{clearBinding='';tableControls();rangeClear?.focus();});
    rangeEditor.append(rangeData,rangePaste,rangeClear,rangeConfirm,rangeCancel);bar.append(rangeEditor);
    bar.addEventListener('keydown',e=>{if(cellRange&&e.key==='Escape'&&!e.isComposing){e.preventDefault();endCellRange();}});
  }
  // Arm destructive actions explicitly; cancel by changing selection or
  // clicking Cancel. A second action uses the same selected cell and revision.
  const confirmDelete=make('div'),confirmLabel=make('span'),yes=make('button','Confirm deletion'),no=make('button','Cancel');
  yes.type=no.type='button';confirmDelete.hidden=true;confirmDelete.setAttribute('role','group');confirmDelete.setAttribute('aria-label','Confirm table deletion');
  confirmDelete.append(confirmLabel,yes,no);bar.append(confirmDelete);
  type Deletion='row'|'column'|'table';
  let pendingDelete:{kind:Deletion;id:string;revision:number}|null=null;
  function cancelDelete(){pendingDelete=null;confirmDelete.hidden=true;}
  function armDelete(kind:Deletion){
    const p=active;if(!p||locked())return;
    const b=store.doc.body.find(x=>x.id===p.id);if(b?.kind!=='cell')return;
    const t=tableRun(store.doc.body,p.id);if(kind==='row'&&t.rows<=1||kind==='column'&&t.cols<=1)return;
    pendingDelete={kind,id:p.id,revision:store.revision};
    const count=kind==='row'?t.cols:kind==='column'?t.rows:t.rows*t.cols;
    confirmLabel.textContent='Delete '+kind+' ('+count+' cells)? Undo is available until this editor closes.';
    confirmDelete.hidden=false;
  }
  no.onclick=cancelDelete;
  yes.onclick=()=>{
    const pending=pendingDelete;cancelDelete();
    if(!pending||locked()||pending.revision!==store.revision||active?.id!==pending.id)return;
    let target='';
    const operation=pending.kind==='row'?deleteProtectedTableRow:pending.kind==='column'?deleteProtectedTableColumn:deleteProtectedTable;
    apply(()=>store.change(d=>{target=operation(d,pending.id);}));
    if(target)restore({id:target,from:0,to:0});
  };
  const delRow=button('Delete table row',()=>armDelete('row'));
  const delCol=button('Delete table column',()=>armDelete('column'));
  const delTable=button('Delete table',()=>armDelete('table'));
  function tableControls(){
    const b=store.doc.body.find(x=>x.id===active?.id),cell=b?.kind==='cell';
    styles.disabled=locked()||!b||!!cell;
    tableRows.disabled=tableCols.disabled=insertTable.disabled=locked()||!!multi;add.disabled=locked()||!!multi;
    addRow.disabled=addCol.disabled=delRow.disabled=delCol.disabled=delTable.disabled=true;
    for(const {b} of adjacent)b.disabled=true;
    if(headerToggle){headerToggle.disabled=true;headerToggle.setAttribute('aria-pressed','false');}
    if(pendingDelete&&(locked()||active?.id!==pendingDelete.id||store.revision!==pendingDelete.revision))cancelDelete();
    if(rangeToggle){const rect=currentRectangle(),id=cellRange?.extent??active?.id,allowed=!baseLocked()&&!composing&&!saving&&!!id&&(!!rect||!multi&&!!cell);
      rangeToggle.disabled=!allowed;rangeToggle.setAttribute('aria-pressed',String(!!rect));
      if(rangeStatus){rangeStatus.hidden=!rect;rangeStatus.textContent=rect?rect.rows+' × '+rect.cols+' cells selected · arrows or click · Esc to exit':'';}
      for(const {direction,b} of cellNav)b.disabled=!allowed||!id||!tableCellTarget(store.doc,id,direction);
      if(rangeEditor&&rangeData&&rangePaste&&rangeClear&&rangeConfirm&&rangeCancel){
        const binding=rect&&allowed?selectionBinding():'';
        if(binding!==rangeBinding){rangeBinding=binding;clearBinding='';rangeData.value='';}
        rangeEditor.hidden=!binding;rangeData.disabled=!binding;
        rangePaste.disabled=!binding||!rect||!parseTableTSV(rangeData.value,rect.rows,rect.cols);
        rangeClear.disabled=!binding||!rect||!store.doc.body.some(b=>rect.ids.includes(b.id)&&b.text.length>0);
        const armed=!!binding&&clearBinding===binding;rangeConfirm.hidden=rangeCancel.hidden=!armed;rangeConfirm.disabled=rangeCancel.disabled=!armed;
      }
      const selected=new Set(rect?.ids??[]);
      for(const id of new Set([...paintedRange,...selected])){const on=selected.has(id);if(on===paintedRange.has(id))continue;const node=nodes.get(id);if(node){node.setAttribute('data-cell-range',String(on));node.style.outline=on?'2px solid #1769aa':'';node.style.outlineOffset=on?'-2px':'';}}paintedRange=selected;
    }
    if(cell&&!locked()){const t=tableRun(store.doc.body,b.id);addRow.disabled=t.rows>=TABLE_LIMITS.rows;addCol.disabled=t.cols>=TABLE_LIMITS.columns;delRow.disabled=t.rows<=1;delCol.disabled=t.cols<=1;delTable.disabled=false;for(const {axis,b} of adjacent)b.disabled=axis==='row'?addRow.disabled:addCol.disabled;if(headerToggle){headerToggle.disabled=false;headerToggle.setAttribute('aria-pressed',String(t.head));}}
  }
  function readSpan():BlockSpan|null{
    const sel=document.getSelection();if(!sel?.rangeCount)return null;
    const r=sel.getRangeAt(0);
    const point=(n:Node,at:number)=>{
      const owner=(n.nodeType===1?n as Element:n.parentElement)?.closest<HTMLElement>('[data-id]');
      if(!owner||!paper.contains(owner)||nodes.get(owner.dataset.id!)!==owner||owner.getAttribute('data-document-image')!==null)return null;
      const part=document.createRange();part.selectNodeContents(owner);part.setEnd(n,at);
      return {id:owner.dataset.id!,at:part.toString().length};
    };
    const start=point(r.startContainer,r.startOffset),end=point(r.endContainer,r.endOffset);
    if(!start||!end)return null;
    const span={start,end};try{spanRanges(store.doc,span);return span;}catch{return null;}
  }
  function setSpan(span:BlockSpan|null){
    if(span&&span.start.id!==span.end.id){setActive(null);multi=span;return;}
    setActive(span?{id:span.start.id,from:span.start.at,to:span.end.at}:null);
  }
  function restoreSpan(span:BlockSpan){
    if(locked())return;
    const first=nodes.get(span.start.id),last=nodes.get(span.end.id);if(!first||!last)return;
    if(first===last){restore({id:span.start.id,from:span.start.at,to:span.end.at});return;}
    first.focus();const [a,from]=locate(first,span.start.at),[z,to]=locate(last,span.end.at);
    const r=document.createRange();r.setStart(a,from);r.setEnd(z,to);
    const sel=document.getSelection();sel?.removeAllRanges();sel?.addRange(r);setSpan(span);tableControls();refreshReviewControls();updateFormatting();
  }
  function applyMulti(action:SpanFormat){
    const span=multi;if(!span||locked())return;
    try{if(formatSpan(store,span,action)){render();restoreSpan(span);}}
    catch{render();restoreSpan(span);status.textContent='Formatting refused: document limit or unsupported selection';}
  }
  function setActive(p:Position|null){
    multi=null;imageSelection='';
    if(typing&&(!p||p.id!==typing.id||p.from!==typing.at||p.to!==typing.at))typing=null;
    active=p;
    const b=p&&store.doc.body.find(x=>x.id===p.id);
    if(b&&b.kind!=='cell'&&document.activeElement!==styles)styles.value=b.kind;
  }
  function captureToolbar(){const span=readSpan();if(span&&document.activeElement!==title)setSpan(span);}
  function updateFormatting(){
    const p=active,b=p&&store.doc.body.find(x=>x.id===p.id);
    const valid=!!p&&!!b&&textBoundary(b.text,p.from)&&textBoundary(b.text,p.to)&&p.from<=p.to;
    const ranges=multi?spanRanges(store.doc,multi):[],selected=ranges.map(r=>({r,b:store.doc.body.find(x=>x.id===r.id)!})),textRanges=selected.filter(({r})=>r.from<r.to);
    const multiple=selected.length>0,hasText=textRanges.length>0,hasCells=selected.some(({b})=>b.kind==='cell');
    const common=<T,>(values:T[]):T|'mixed'|undefined=>values.length?values.every(v=>v===values[0])?values[0]:'mixed':undefined;
    if(multiple){styles.disabled=locked()||hasCells;if(document.activeElement!==styles)styles.value=String(common(selected.map(({b})=>b.kind))??'');}
    selectAll.disabled=locked();
    for(const [kind,field] of inlineControls){
      field.disabled=locked()||(!valid&&!hasText);
      const value=multiple?common(textRanges.map(({r,b})=>rangeTextStyle(b,r.from,r.to,kind))):valid&&p&&b?(p.from===p.to&&typing?.id===p.id&&typing.at===p.from?typing.values[kind]:rangeTextStyle(b,p.from,p.to,kind)):undefined;
      if(document.activeElement!==field)field.value=value===undefined?'':String(value);
    }
    clearFormat.disabled=locked()||(!valid&&!hasText);
    for(const [key,field] of paragraphControls){
      field.disabled=locked()||(!valid&&!multiple)||((b?.kind==='cell'||hasCells)&&(key==='sb'||key==='sa'));
      const value=multiple?common(selected.map(({b})=>b[key])):b?.[key];
      if(document.activeElement!==field)field.value=value===undefined?'':String(value);
    }
    for(const [kind,control] of formatButtons){
      control.disabled=locked()||(!valid&&!hasText);
      const on=multiple?hasText&&textRanges.every(({r,b})=>rangeHasMark(b,r.from,r.to,kind)):valid&&p&&b&&(p.from===p.to?(typing?.id===p.id&&typing.at===p.from?typing.enabled:caretMarks(b,p.from)).includes(kind):rangeHasMark(b,p.from,p.to,kind));
      control.setAttribute('aria-pressed',String(!!on));
      control.style.fontWeight=on?'bold':'';
      control.style.background=on?'#b8d5ea':'';
    }
    formatHelp.textContent=multiple?('Formatting '+selected.length+' selected blocks/cells. '+(options.multiParagraphEdit?'Replacement is available for ordinary paragraphs only.':'Cross-block text replacement is unavailable.')):valid?(p!.from===p!.to?'Caret formatting applies to newly typed text.':'Formatting applies to the selected text.'):'Place the caret or select text across paragraphs or cells.';
    imageControls();bar.dispatchEvent(new Event('forge-format-state'));
  }
  function toggleFormatting(kind:SafeMark){
    captureToolbar();if(multi){applyMulti({kind:'mark',mark:kind});return;}const p=active,b=p&&store.doc.body.find(x=>x.id===p.id);
    if(locked()||!p||!b||!textBoundary(b.text,p.from)||!textBoundary(b.text,p.to))return;
    store.breakRun();
    if(p.from===p.to){
      const enabled=typing?.id===p.id&&typing.at===p.from?[...typing.enabled]:caretMarks(b,p.from);
      const next=enabled.includes(kind)?enabled.filter(t=>t!==kind):[...enabled,kind];
      const values=typing?.id===p.id&&typing.at===p.from?typing.values:caretTextStyles(b,p.from);
      restore(p);typing={id:p.id,at:p.from,enabled:next,values};updateFormatting();return;
    }
    typing=null;apply(()=>store.changeBlock(p.id,x=>formatBlock(x,p.from,p.to,kind)),p,p.id);
  }
  for(const [kind,label] of [['b','Bold'],['i','Italic'],['u','Underline'],['s','Strike'],['code','Code']] as const){
    const control=button(label,()=>toggleFormatting(kind));control.onmousedown=e=>{captureToolbar();e.preventDefault();};
    control.setAttribute('aria-pressed','false');formatButtons.set(kind,control);
  }
  function chooseStyle(kind:TextStyleKind,value:TextStyleValue|undefined){
    if(multi){applyMulti({kind:'text',attribute:kind,value});return;}
    const p=active,b=p&&store.doc.body.find(x=>x.id===p.id);
    if(locked()||!p||!b||!textBoundary(b.text,p.from)||!textBoundary(b.text,p.to))return;
    store.breakRun();
    if(p.from===p.to){
      const prior=typing?.id===p.id&&typing.at===p.from?typing:null;
      const values={...(prior?.values??caretTextStyles(b,p.from))};if(value===undefined)delete values[kind];else Object.assign(values,{[kind]:value});
      const enabled=prior?.enabled??caretMarks(b,p.from);restore(p);typing={id:p.id,at:p.from,enabled,values};updateFormatting();return;
    }
    typing=null;apply(()=>store.changeBlock(p.id,x=>setTextStyle(x,p.from,p.to,kind,value)),p,p.id);
  }
  const styleLabels={family:'Font',size:'Size',color:'Text color',highlight:'Highlight'};
  const colorLabels:Record<string,string>={'#181818':'Black','#444444':'Gray','#991b1b':'Red','#9a3412':'Orange','#166534':'Green','#1d4ed8':'Blue','#6b21a8':'Purple','#ffffff':'White','#fef08a':'Yellow','#bbf7d0':'Green','#bfdbfe':'Blue','#fecdd3':'Pink','#fed7aa':'Orange','#e9d5ff':'Purple','#e5e7eb':'Gray'};
  for(const kind of TEXT_STYLE_KINDS){
    const field=make('select'),label=styleLabels[kind];field.setAttribute('aria-label',label);field.title=label;
    const def=make('option',label+': default');def.value='';field.append(def);
    const mixed=make('option',label+': mixed');mixed.value='mixed';mixed.disabled=true;field.append(mixed);
    for(const value of TEXT_STYLE_CHOICES[kind]){const option=make('option',label+': '+(kind==='size'?value+' pt':colorLabels[String(value)]??String(value)));option.value=String(value);field.append(option);}
    field.addEventListener('pointerdown',captureToolbar);field.addEventListener('focus',captureToolbar);
    field.onchange=()=>{const value=TEXT_STYLE_CHOICES[kind].find(v=>String(v)===field.value);if(field.value===''||value!==undefined)chooseStyle(kind,value);};
    inlineControls.set(kind,field);bar.append(field);
  }
  const clearFormat=button('Clear text formatting',()=>{
    captureToolbar();if(multi){applyMulti({kind:'clear'});return;}const p=active,b=p&&store.doc.body.find(x=>x.id===p.id);if(!p||!b||locked())return;store.breakRun();
    if(p.from===p.to){restore(p);typing={id:p.id,at:p.from,enabled:[],values:{}};updateFormatting();}
    else{typing=null;apply(()=>store.changeBlock(p.id,x=>clearInlineFormat(x,p.from,p.to)),p,p.id);}
  });
  clearFormat.onmousedown=e=>{captureToolbar();e.preventDefault();};
  styles.addEventListener('pointerdown',captureToolbar);
  styles.addEventListener('focus',captureToolbar);
  bar.append(formatHelp);
  const close=button('Close',()=>{if(closed||saving||reviewBusy||options.imeComposition&&composing)return;if((store.dirty||furnitureTextPending())&&!store.readOnly){status.textContent='Save changes or ask host to discard';return;}closed=true;clearPrint();clearPreview();cellRange=null;cancelAnimationFrame(raf);document.removeEventListener('selectionchange',selectionChanged);document.removeEventListener('focusin',focusChanged);observer.disconnect();root.replaceChildren(make('p','Closed'));void session.close().catch(()=>{});});
  bar.append(status,pages);
  const sidebar=make('aside'),reviewStatus=make('output'),threadList=make('section');
  sidebar.setAttribute('aria-label','Document review');sidebar.style.cssText='width:280px;min-width:240px;overflow-wrap:anywhere;padding:12px;border-left:1px solid #aaa;';
  reviewStatus.setAttribute('aria-live','polite');
  const reviewRefresh=make('button','Refresh comments'),capture=make('button','Comment on selection'),retryReview=make('button','Retry review action'),submitComment=make('button','Post comment');
  for(const b of [reviewRefresh,capture,retryReview,submitComment])b.type='button';
  const comment=make('textarea');comment.setAttribute('aria-label','New comment');comment.maxLength=1024;comment.rows=3;
  capture.onmousedown=e=>e.preventDefault();
  capture.onclick=()=>{if(!canReview()||!active||active.from===active.to)return;reviewSelection={...active};reviewSelectionRevision=session.revision();comment.focus();refreshReviewControls();};
  reviewRefresh.onclick=()=>{void loadReview();};
  retryReview.onclick=()=>{void mutateReview();};
  submitComment.onclick=()=>{if(!canReview()||!reviewSelection||reviewSelectionRevision!==session.revision()||!comment.value.trim())return;
    const p=reviewSelection;void mutateReview({kind:'comment.create',blockId:p.id,from:p.from,to:p.to,text:comment.value});};
  const captureProposal=make('button','Suggest change at selection'),submitProposal=make('button','Submit suggestion'),replacement=make('textarea'),proposalList=make('section');
  captureProposal.type=submitProposal.type='button';captureProposal.onmousedown=e=>e.preventDefault();
  replacement.maxLength=1024;replacement.rows=3;replacement.setAttribute('aria-label','Suggested replacement (empty means deletion)');
  function eligibleProposal(p:Position|null){const b=p&&store.doc.body.find(x=>x.id===p.id);return !!b&&!b.marks?.length&&!b.textStyles?.length&&!!p&&p.from>=0&&p.to>=p.from&&p.to<=b.text.length;}
  captureProposal.onclick=()=>{if(!canReview()||!active||!eligibleProposal(active))return;proposalSelection={...active};proposalSelectionRevision=session.revision();replacement.value='';replacement.focus();refreshReviewControls();};
  submitProposal.onclick=()=>{const p=proposalSelection;if(!canReview()||!p||proposalSelectionRevision!==session.revision()||!eligibleProposal(p)||(p.from===p.to&&!replacement.value))return;void mutateReview({kind:'change.propose',blockId:p.id,from:p.from,to:p.to,text:replacement.value});};
  replacement.oninput=refreshReviewControls;
  sidebar.append(make('h2','Comments'),reviewRefresh,capture,comment,submitComment,retryReview,reviewStatus,threadList,make('h2','Suggested changes'),captureProposal,replacement,submitProposal,proposalList);
  const main=make('div');main.style.cssText='display:flex;align-items:flex-start;gap:12px;overflow:auto;';main.append(shell,furniturePanel);
  if(options.samplePagination){main.style.maxHeight='70vh';main.style.minHeight='0';furniturePanel.style.position='sticky';furniturePanel.style.top='0';}
  if(channel.listReview&&channel.review)main.append(sidebar);
  root.replaceChildren(bar,main,...(options.samplePagination?[previewPanel]:[]));
  function canReview(){return !!channel.review&&!closed&&!reviewBusy&&!saving&&!cellRange&&!(options.imeComposition&&composing)&&!store.readOnly&&!store.dirty&&!session.reviewBlocked()&&session.status()==='saved';}
  function refreshReviewControls(){
    const ready=canReview();
    if(reviewSelectionRevision!==session.revision()||store.dirty){reviewSelection=null;reviewSelectionRevision='';}
    if(proposalSelectionRevision!==session.revision()||store.dirty){proposalSelection=null;proposalSelectionRevision='';}
    captureProposal.disabled=!ready||!eligibleProposal(active);
    replacement.disabled=!ready||!proposalSelection;
    submitProposal.disabled=replacement.disabled||!proposalSelection||(proposalSelection.from===proposalSelection.to&&!replacement.value);
    for(const e of proposalList.querySelectorAll<HTMLButtonElement>('button'))e.disabled=!ready||reviewRevision!==session.revision()||e.dataset.stale==='true';
    capture.disabled=!ready||!active||active.from===active.to;
    comment.disabled=!ready||!reviewSelection;
    submitComment.disabled=comment.disabled||!comment.value.trim();
    retryReview.hidden=!session.reviewRetry();retryReview.disabled=reviewBusy;
    reviewRefresh.disabled=closed||saving||reviewBusy||session.reviewBlocked();
    reviewStatus.textContent=reviewMessage||(store.dirty?'Save document edits before commenting.':reviewSelection?'Selection captured from saved revision.':'Comments refer to saved revisions.');
    for(const e of threadList.querySelectorAll<HTMLButtonElement|HTMLTextAreaElement>('button,textarea'))e.disabled=e.dataset.reviewJump==='true'?!canJumpReview():!ready||reviewRevision!==session.revision();
  }
  comment.oninput=refreshReviewControls;
  function canJumpReview(){
    return !closed&&!reviewBusy&&!saving&&!store.dirty&&!session.reviewBlocked()&&session.status()==='saved'&&reviewRevision===session.revision();
  }
  function jumpReview(t:Thread){
    if(!canJumpReview()||t.Current.Status!=='mapped')return;
    const a=t.Current,b=store.doc.body.find(x=>x.id===a.BlockID),node=nodes.get(a.BlockID);
    if(!b||!node||a.To>b.text.length||node.textContent!==b.text)return;
    node.scrollIntoView({block:'center'});
    // Selection is permitted in a view-only editor too; no edit or focus
    // permission is granted by a jump. Never select in unsaved content.
    selectRange(node,{id:a.BlockID,from:a.From,to:a.To});
  }
  function drawReview(){
    threadList.replaceChildren();
    if(!reviewThreads.length){threadList.append(make('p','No comments at this revision.'));return;}
    for(const t of reviewThreads){
      const section=make('article');section.style.cssText='border-top:1px solid #aaa;padding:8px 0;';
      section.append(make('strong',t.Resolution?'Resolved':'Open comment'),make('p','Original anchor: '+t.BlockID+' ['+t.From+'–'+t.To+'] at '+t.AnchorRevision.slice(0,8)));
      if(t.Current.Status==='mapped'){
        const jump=make('button','Go to current passage');jump.type='button';jump.dataset.reviewJump='true';jump.onclick=()=>jumpReview(t);section.append(jump);
      }else section.append(make('p',t.Current.Status==='deleted'?'Original block removed. Historical anchor retained.':'Passage changed or mapping ambiguous. Historical anchor retained.'));
      for(const m of t.Messages){const message=make('div');message.append(make('small',m.Author+' · '+m.At),make('p',m.Text));section.append(message);}
      if(t.Resolution)section.append(make('small','Resolved by '+t.Resolution.Author+' · '+t.Resolution.At));
      else{
        const reply=make('textarea');reply.maxLength=1024;reply.rows=2;reply.setAttribute('aria-label','Reply to comment');
        const post=make('button','Reply'),resolve=make('button','Resolve');post.type=resolve.type='button';
        post.onclick=()=>{if(canReview()&&reviewRevision===session.revision()&&reply.value.trim())void mutateReview({kind:'comment.reply',thread:t.ID,text:reply.value});};
        resolve.onclick=()=>{if(canReview()&&reviewRevision===session.revision())void mutateReview({kind:'comment.resolve',thread:t.ID,text:''});};
        section.append(reply,post,resolve);
      }
      threadList.append(section);
    }
    refreshReviewControls();
  }
  function drawProposals(){
    proposalList.replaceChildren();
    if(!proposals.length){proposalList.append(make('p','No suggested changes at this revision.'));return;}
    for(const p of proposals){
      const item=make('article');item.style.cssText='border-top:1px solid #aaa;padding:8px 0;';
      item.append(make('strong',p.Outcome==='change.accept'?'Accepted':p.Outcome==='change.reject'?'Rejected':p.Stale?'Stale suggestion':'Pending suggestion'),make('small',p.Author+' · '+p.At));
      const block=store.doc.body.find(b=>b.id===p.BlockID);
      if(!store.dirty&&!p.Decision&&!p.Stale&&block&&p.To<=block.text.length){
        const removed=make('del',block.text.slice(p.From,p.To));removed.style.color='#9b2424';
        item.append(make('p','Original text:'),removed);
      }else item.append(make('p','Original range: '+p.BlockID+' ['+p.From+'–'+p.To+'] at '+p.Base.slice(0,8)));
      const added=make('ins',p.Replacement||'(delete selection)');added.style.color='#176534';item.append(make('p','Replacement:'),added);
      if(p.Decision)item.append(make('small','Decision by '+p.Decision.Author+' · '+p.Decision.At));
      else{
        const accept=make('button','Accept'),reject=make('button','Reject');accept.type=reject.type='button';accept.dataset.stale=String(p.Stale);
        accept.onclick=()=>{if(canReview()&&reviewRevision===session.revision()&&!p.Stale)void mutateReview({kind:'change.accept',proposal:p.ID});};
        reject.onclick=()=>{if(canReview()&&reviewRevision===session.revision())void mutateReview({kind:'change.reject',proposal:p.ID});};
        item.append(accept,reject);
      }
      proposalList.append(item);
    }
  }
  async function loadReview(){
    if(!channel.listReview||closed||reviewBusy||saving||session.reviewBlocked()||options.imeComposition&&composing)return;
    reviewBusy=true;reviewMessage='Loading comments…';refresh();
    try{const revision=session.revision(),raw=await session.listReview();if(closed)return;
      reviewThreads=decodeReviewSnapshot(raw,revision);proposals=decodeChangeProposals(raw,revision);reviewRevision=revision;reviewMessage='';drawReview();drawProposals();
    }catch{reviewThreads=[];proposals=[];reviewRevision='';threadList.replaceChildren();proposalList.replaceChildren();reviewMessage='Comments unavailable or not authorized.';}
    finally{reviewBusy=false;if(!closed)refresh();}
  }
  async function mutateReview(intent?:ReviewIntent){
    if(reviewBusy||closed||cellRange||options.imeComposition&&composing||(!intent&&!session.reviewRetry())||(intent&&!canReview()))return;
    reviewBusy=true;reviewMessage='Submitting review action…';refresh();
    let outcome:Awaited<ReturnType<typeof session.review>>;
    try{outcome=await session.review(intent);}
    catch{outcome='retry';}
    finally{reviewBusy=false;}
    if(closed)return;
    if(outcome==='saved'){reviewSelection=null;reviewSelectionRevision='';proposalSelection=null;proposalSelectionRevision='';comment.value='';replacement.value='';reviewMessage='';if(store!==session.store){store=session.store;render();}else refresh();await loadReview();}
    else{reviewMessage=outcome==='retry'?'Receipt uncertain. Retry the same action or close and reopen.':outcome==='conflict'?'Revision changed; reopen the workspace.':outcome==='denied'?'Review denied; reopen the workspace.':'Review action refused.';refresh();}
  }
  function schedule(){
    cancelAnimationFrame(raf);
    if(printTicket?.printing&&ownsPrint(printTicket))return;
    if(printTicket)clearPrint('Print preparation invalidated by layout change');
    if(options.samplePagination){preparePrint.disabled=true;layout=null;pageBack.disabled=pageNext.disabled=pageGo.disabled=previewPage.disabled=previewToggle.disabled=true;layoutStatus.textContent='Measuring layout…';if(previewOpen){previewSheets=null;sheetStage.replaceChildren();sheetBack.disabled=sheetNext.disabled=true;sheetInfo.textContent='Measuring preview…';}}
    raf=requestAnimationFrame(()=>{if(closed)return;try{
      const doc=store.doc;
      if(options.samplePagination){
        const p=doc.page;layout=measureSampleLayout(paper,doc.body,nodes,p.marginTop,p.height-p.marginTop-p.marginBottom);
        const metrics={pages:layout.pages.map((pg,i)=>({n:i+1,start:pg.start,end:pg.end,notes:[],reserved:0})),ms:0};drawPages(doc,paper,overlay,metrics);
        measuredPages=layout.pages.length;measurementComplete=layout.complete;
      }else{const metrics=paginate(doc,paper);drawPages(doc,paper,overlay,metrics);measuredPages=metrics.pages.length;measurementComplete=metrics.pages.at(-1)?.end===Infinity;}
      for(const line of overlay.querySelectorAll<HTMLElement>('.rule'))line.style.cssText+=';position:absolute;left:0;right:0;border-top:1px dashed #aaa;';
      for(const e of overlay.querySelectorAll<HTMLElement>('.tick,.num'))e.style.position='absolute';
      updateFurniturePreview();
      previewToggle.disabled=!layout||composing;rebuildPreview();refreshPrint();
      const p=doc.page,first=pageFurniture(p,1,measuredPages,measurementComplete),last=pageFurniture(p,measuredPages,measuredPages,measurementComplete);
      const marginText=(value:string,edge:'top'|'bottom',margin:number)=>{
        if(!value)return;const e=make('div',value);e.setAttribute('data-page-furniture',edge);
        e.style.cssText='position:absolute;left:'+p.marginX+'px;right:'+p.marginX+'px;'+edge+':0;height:'+margin+'px;display:flex;align-items:center;justify-content:center;font:12px/16px sans-serif;color:#555;overflow:hidden;';
        const label=make('span',value);label.style.cssText='white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;';e.replaceChildren(label);overlay.append(e);
      };
      marginText(first.header,'top',p.marginTop);
      if(measurementComplete)marginText([last.footer,last.number].filter(Boolean).join(' · '),'bottom',p.marginBottom);
      pages.textContent=measuredPages+(measurementComplete?'':' +')+' pages'+(measurementComplete?'':' (layout limit)');
    }catch{overlay.replaceChildren();layout=null;clearPrint('Pagination unavailable');refreshPrint();clearPreview();pageBack.disabled=pageNext.disabled=pageGo.disabled=previewPage.disabled=previewToggle.disabled=true;layoutStatus.textContent='Pagination unavailable';furniturePanel.hidden=!options.samplePagination;pages.textContent='Pagination unavailable';}});
  }
  const observer=new ResizeObserver(schedule);observer.observe(paper);
  function refresh(){
    refreshPrint();
    if(options.samplePagination){if(composing||session.status()==='denied'||session.status()==='closed'||session.status()==='conflict'){clearPreview();previewToggle.disabled=true;}else previewToggle.disabled=!layout;}
    if(cellRange&&(baseLocked()||!currentRectangle())){cellRange=null;setActive(null);}
    const lock=locked();status.textContent=saving?'Saving…':session.status();
    title.disabled=styles.disabled=lock;
    for(const b of actions)b.disabled=lock;
    save.disabled=lock||saving;undo.disabled=lock||!store.canUndo;redo.disabled=lock||!store.canRedo;add.disabled=lock;close.disabled=closed||saving||!!options.imeComposition&&composing;
    refreshPage();tableControls();
    for(const node of nodes.values()){const value=node.getAttribute('data-document-image')!==null||lock&&!(ime?.node===node&&!baseLocked())?'false':'true';if(node.contentEditable!==value)node.contentEditable=value;}
    refreshReviewControls();updateFormatting();
  }
  function selection(node:HTMLElement):Position|null{
    const s=document.getSelection();if(!s||!s.rangeCount)return null;
    const r=s.getRangeAt(0);
    if(!node.contains(r.startContainer)||!node.contains(r.endContainer))return null;
    const offset=(n:Node,at:number)=>{const p=document.createRange();p.selectNodeContents(node);p.setEnd(n,at);return p.toString().length;};
    return {id:node.dataset.id!,from:offset(r.startContainer,r.startOffset),to:offset(r.endContainer,r.endOffset)};
  }
  function selectionChanged(){
    if(closed||cellRange||options.imeComposition&&composing)return;
    if(imageSelection&&nodes.get(imageSelection)===document.activeElement)return;
    const span=readSpan();
    if(span){
      // A focused dropdown can move or clear the DOM selection. Its cached
      // model position remains the target until the control has applied.
      if(document.activeElement===title)setActive(null);
      else if(!bar.contains(document.activeElement))setSpan(span);
    }else if(!bar.contains(document.activeElement))setActive(null);
    tableControls();refreshReviewControls();updateFormatting();
  }
  function focusChanged(e:FocusEvent){
    if(closed||options.imeComposition&&composing)return;
    const target=e.target;
    if(cellRange){
      if(target instanceof Node&&bar.contains(target))return;
      const owner=target instanceof Node?(target.nodeType===1?target as Element:target.parentElement)?.closest<HTMLElement>('[data-id]'):null;
      if(owner&&paper.contains(owner)&&nodes.get(owner.dataset.id!)===owner&&rectangularTableSelection(store.doc,cellRange.anchor,owner.dataset.id!))return;
      endCellRange(false);
    }
    if(target instanceof Node&&paper.contains(target)){const owner=(target.nodeType===1?target as Element:target.parentElement)?.closest<HTMLElement>('[data-document-image]');if(owner&&nodes.get(owner.dataset.id!)===owner){selectImage(owner.dataset.id!);return;}imageSelection='';const span=readSpan();if(span)setSpan(span);else if(options.images)setActive(null);}
    else if(target===title||!(target instanceof Node)||!bar.contains(target))setActive(null);
    tableControls();refreshReviewControls();updateFormatting();
  }
  document.addEventListener('selectionchange',selectionChanged);
  document.addEventListener('focusin',focusChanged);
  function restore(p:Position){
    const node=nodes.get(p.id);if(!node||locked())return;if(node.getAttribute('data-document-image')!==null){selectImage(p.id);node.focus();return;}node.focus();selectRange(node,p);
  }
  function locate(node:HTMLElement,offset:number):[Node,number]{
      const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let n:Node|null;
      while((n=walker.nextNode())){const len=n.textContent?.length??0;if(offset<=len)return [n,offset];offset-=len;}
      return [node,node.childNodes.length?0:node.childNodes.length];
    }
  function selectRange(node:HTMLElement,p:Position){
    const len=node.textContent?.length??0;
    const [a,from]=locate(node,Math.min(p.from,len)),[z,to]=locate(node,Math.min(p.to,len));const r=document.createRange();r.setStart(a,from);r.setEnd(z,to);
    const s=document.getSelection();s?.removeAllRanges();s?.addRange(r);setActive(p);tableControls();refreshReviewControls();updateFormatting();
  }
  function apply(fn:()=>unknown,p?:Position,only?:string){
    if(locked())return false;
    try{fn();const b=only?store.doc.body.find(x=>x.id===only):undefined;const node=only?nodes.get(only):undefined;
      if(b&&node){paint(node,b);refresh();schedule();}else render();
      if(p)restore(p);return true;
    }catch{render();if(p)restore(p);status.textContent='Edit refused: document limit or profile';return false;}
  }
  function liveCrossSpan(node:HTMLElement):BlockSpan|null{
    if(!options.multiParagraphEdit||locked()||composing||document.activeElement!==node||!paper.contains(node)||nodes.get(node.dataset.id!)!==node)return null;
    try{
      const span=readSpan();if(!span||span.start.id===span.end.id||![span.start.id,span.end.id].includes(node.dataset.id!))return null;
      for(const point of [span.start,span.end]){const n=nodes.get(point.id),b=store.doc.body.find(x=>x.id===point.id);if(!n||!b||n.textContent!==b.text)return null;}
      return span;
    }catch{return null;}
  }
  function replaceAcross(span:BlockSpan,text:string){
    if(locked())return;
    try{
      const p=replaceParagraphSpan(store,span,text);
      if(!p){status.textContent='Selection crosses an unsupported block boundary';return;}
      typing=null;render();restore(p);
    }catch{status.textContent='Edit refused: document limit or profile';}
  }
  // Opt-in standalone sample only. The host-mounted default continues to
  // deny paste; no asynchronous clipboard access or HTML parsing is used.
  function pastePlain(e:ClipboardEvent,node:HTMLElement){
    e.preventDefault();
    if(!options.plainTextPaste||locked()||composing||!paper.contains(node)||nodes.get(node.dataset.id!)!==node||document.activeElement!==node)return;
    const cross=liveCrossSpan(node),p=selection(node),b=p&&store.doc.body.find(x=>x.id===p.id);
    if(!cross&&(!p||!b||!textBoundary(b.text,p.from)||!textBoundary(b.text,p.to)||p.to<p.from))return;
    let raw:string;
    try{if(!e.clipboardData||!Array.from(e.clipboardData.types).includes('text/plain'))return;raw=e.clipboardData.getData('text/plain');}catch{return;}
    if(!raw||raw.length>65536||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw)){status.textContent='Paste refused: invalid or oversized plain text';return;}
    const inserted=raw.replace(/\r\n?/g,'\n');
    if(cross){replaceAcross(cross,inserted);return;}
    if(!p||!b)return;
    const at=p.from+inserted.length;
    const explicit=typing&&typing.id===p.id&&typing.at===p.from&&p.from===p.to?typing:null;
    typing=null;store.breakRun();
    const ok=apply(()=>store.changeBlock(p.id,x=>explicit?insertWithTypingMarks(x,p.from,p.to,inserted,explicit.enabled,explicit.values):replaceProtectedRange(x,p.from,p.to,inserted)),{id:p.id,from:at,to:at},p.id);
    store.breakRun();
    if(ok&&explicit){typing={...explicit,id:p.id,at};updateFormatting();}
  }
  // Only the native composition preview may temporarily change the DOM. The
  // final string comes from compositionend, never from DOM HTML or text.
  function startComposition(node:HTMLElement){
    if(!options.imeComposition){composing=true;return;}
    if(cellRange||composing||!paper.contains(node)||nodes.get(node.dataset.id!)!==node)return;
    compositionTail=null;
    let p:Position|null=null;try{p=selection(node);}catch{}
    const b=p&&store.doc.body.find(x=>x.id===p.id);
    const valid=!baseLocked()&&!saving&&document.activeElement===node&&p&&b&&node.textContent===b.text&&textBoundary(b.text,p.from)&&textBoundary(b.text,p.to)&&p.from<=p.to;
    composing=true;compositionNode=node;ime=valid?{node,position:{...p!},store,revision:store.revision,pending:typing&&typing.id===p!.id&&typing.at===p!.from&&p!.from===p!.to?typing:null}:null;
    store.breakRun();refresh();status.textContent=ime?'Composing text…':'Composition refused: select text within one block';
  }
  function ownsComposition(node:HTMLElement){return !!ime&&ime.node===node&&compositionNode===node&&ime.store===store&&ime.revision===store.revision&&!baseLocked()&&paper.contains(node)&&nodes.get(ime.position.id)===node&&document.activeElement===node;}
  function finishComposition(node:HTMLElement,data:string,cancel=false){
    if(!options.imeComposition){composing=false;const current=store.doc.body.find(x=>x.id===node.dataset.id);if(current)paint(node,current);status.textContent='Composition input is not supported in this preview';return;}
    if(compositionNode!==node)return;
    const entry=ime,valid=ownsComposition(node),focused=document.activeElement===node;
    ime=null;compositionNode=null;composing=false;
    // Discard transient browser mutations before applying the model edit.
    const current=store.doc.body.find(x=>x.id===node.dataset.id);
    if(current&&nodes.get(current.id)===node&&paper.contains(node))paint(node,current);
    refresh();
    if(!entry||!valid||cancel||!data){if(entry&&valid&&focused&&!cancel)restore(entry.position);schedule();return;}
    if(typeof data!=='string'||data.length>4096||!scalarText(data)||/[\x00-\x1f\x7f]/.test(data)){restore(entry.position);status.textContent='Composition refused: invalid or oversized text';schedule();return;}
    const p=entry.position,at=p.from+data.length,explicit=entry.pending;
    typing=null;store.breakRun();
    const ok=apply(()=>store.changeBlock(p.id,x=>explicit?insertWithTypingMarks(x,p.from,p.to,data,explicit.enabled,explicit.values):replaceProtectedRange(x,p.from,p.to,data)),{id:p.id,from:at,to:at},p.id);
    store.breakRun();
    if(ok){compositionTail={node,position:{id:p.id,from:at,to:at},revision:store.revision};if(explicit){typing={...explicit,id:p.id,at};updateFormatting();}}
  }
  function compositionInput(e:InputEvent){return ((e.isComposing&&e.inputType==='insertCompositionText')||e.inputType==='insertFromComposition')&&typeof e.data==='string'&&e.data.length<=4096;}
  function before(e:InputEvent,node:HTMLElement){
    if(options.imeComposition&&composing&&ownsComposition(node)&&compositionInput(e))return;
    if(options.imeComposition&&!composing&&e.inputType!=='insertCompositionText'&&e.inputType!=='insertFromComposition')compositionTail=null;
    // Never admit arbitrary DOM markup. Unsupported composition/clipboard/
    // drop operations are refused; noncancelable mutations are reconciled.
    if(e.cancelable)e.preventDefault();
    if(locked()||!e.cancelable||e.isComposing||composing)return;
    const cross=liveCrossSpan(node);
    if(cross){
      switch(e.inputType){
        case 'insertText':case 'insertReplacementText':if(typeof e.data==='string')replaceAcross(cross,e.data);break;
        case 'insertLineBreak':replaceAcross(cross,'\n');break;
        case 'deleteContentBackward':case 'deleteContentForward':replaceAcross(cross,'');break;
      }
      return;
    }
    const p=selection(node);if(!p)return;
    const b=store.doc.body.find(x=>x.id===p.id);if(!b)return;
    let {from,to}=p;
    if(e.inputType==='historyUndo'||e.inputType==='historyRedo'){if(e.inputType==='historyUndo'?store.undo():store.redo())render();return;}
    if(e.inputType==='insertParagraph'&&b.kind==='cell'){apply(()=>store.changeBlock(p.id,x=>replaceProtectedRange(x,from,to,'\n')),{id:p.id,from:from+1,to:from+1},p.id);return;}
    if(e.inputType==='insertParagraph'){
      const id=freshID();store.breakRun();apply(()=>store.change(d=>{const i=d.body.findIndex(x=>x.id===p.id);d.body.splice(i,1,...splitProtectedBlock(d.body[i],from,to,id));}),{id,from:0,to:0});return;
    }
    if(e.inputType==='deleteContentBackward'&&from===0&&to===0){
      const i=store.doc.body.findIndex(x=>x.id===p.id);if(i<=0)return;const previous=store.doc.body[i-1];if(b.kind==='cell'||previous.kind==='cell')return;store.breakRun();
      apply(()=>store.change(d=>{d.body.splice(i-1,2,joinProtectedBlocks(d.body[i-1],d.body[i]));}),{id:previous.id,from:previous.text.length,to:previous.text.length});return;
    }
    if(e.inputType==='deleteContentForward'&&from===b.text.length&&to===from){
      const i=store.doc.body.findIndex(x=>x.id===p.id);if(i+1>=store.doc.body.length||b.kind==='cell'||store.doc.body[i+1].kind==='cell')return;store.breakRun();
      apply(()=>store.change(d=>{d.body.splice(i,2,joinProtectedBlocks(d.body[i],d.body[i+1]));}),p);return;
    }
    let inserted='';
    switch(e.inputType){
      case 'insertText':case 'insertReplacementText':if(typeof e.data!=='string')return;inserted=e.data;break;
      case 'insertLineBreak':inserted='\n';break;
      case 'deleteContentBackward':if(from===to&&from>0){const tail=Array.from(b.text.slice(0,from)).pop();from-=tail?.length??0;}break;
      case 'deleteContentForward':if(from===to&&to<b.text.length)to+=Array.from(b.text.slice(to))[0]?.length??0;break;
      default:return;
    }
    if(from===to&&!inserted)return;
    const at=from+inserted.length;
    const explicit=typing&&typing.id===p.id&&typing.at===p.from&&p.from===p.to?typing:null;
    // Keep the pending style through consecutive text insertions, but not
    // through deletions or cursor movement. Do not persist a zero-length mark.
    typing=null;
    const ok=apply(()=>store.changeBlock(p.id,x=>explicit&&inserted?insertWithTypingMarks(x,from,to,inserted,explicit.enabled,explicit.values):replaceProtectedRange(x,from,to,inserted),'flow:'+p.id),{id:p.id,from:at,to:at},p.id);
    if(ok&&explicit&&inserted){typing={...explicit,id:p.id,at};updateFormatting();}
  }
  function render(){
    imageSelection='';deleteImageTicket='';cellRange=null;rangeBinding='';clearBinding='';if(rangeData)rangeData.value='';paintedRange.clear();active=null;multi=null;typing=null;compositionTail=null;nodes.clear();title.value=store.doc.title;paper.replaceChildren();
    let list:HTMLUListElement|HTMLOListElement|null=null;
    let table:HTMLTableElement|null=null,tr:HTMLTableRowElement|null=null,tid='',cellIndex=0;
    for(const b of store.doc.body){
      if(b.kind==='ul'||b.kind==='ol'){
        if(!list||list.tagName.toLowerCase()!==b.kind){list=make(b.kind);list.style.cssText='margin:0;padding-left:1.5em;';paper.append(list);}
      }else list=null;
      if(b.kind==='cell'){
        const c=b.cell!;
        if(tid!==c.table||!table){table=make('table');table.style.cssText='width:100%;border-collapse:collapse;table-layout:fixed;margin:0 0 0.7em;';paper.append(table);tid=c.table;cellIndex=0;}
        if(cellIndex%c.cols===0){tr=make('tr');table.append(tr);}
        cellIndex++;
      }else{tid='';table=null;tr=null;}
      const node:HTMLElement=make(b.kind==='cell'?(b.cell!.head?'th':'td'):tags[b.kind]);node.dataset.id=b.id;node.dataset.kind=b.kind;if(b.kind!=='cell')node.setAttribute('role','textbox');node.setAttribute('aria-multiline','true');node.setAttribute('aria-label',b.kind+' text');
      styleTextBlock(node,b);
      if(paintDocumentImage(node,b,options.images)){
        node.setAttribute('data-document-image','true');node.setAttribute('role','button');node.setAttribute('aria-label','Document image');node.setAttribute('aria-pressed','false');node.tabIndex=0;node.contentEditable='false';
        node.addEventListener('click',()=>{if(nodes.get(b.id)===node){node.focus();selectImage(b.id);}});
        for(const event of ['beforeinput','paste','drop','dragover','cut'])node.addEventListener(event,e=>e.preventDefault());
        nodes.set(b.id,node);paper.append(node);continue;
      }
      node.spellcheck=false;node.tabIndex=0;paint(node,b);
      node.addEventListener('pointerup',selectionChanged);node.addEventListener('keyup',selectionChanged);
      node.addEventListener('beforeinput',e=>before(e as InputEvent,node));
      node.addEventListener('input',event=>{const e=event as InputEvent;
        if(options.imeComposition&&composing&&ownsComposition(node)&&compositionInput(e))return;
        if(options.imeComposition&&compositionNode===node){const rejected=!ime;finishComposition(node,'',true);if(rejected){render();return;}}
        const current=store.doc.body.find(x=>x.id===b.id);if(current&&nodes.get(b.id)===node){paint(node,current);const tail=compositionTail;if(tail?.node===node&&tail.revision===store.revision&&document.activeElement===node&&(e.inputType==='insertCompositionText'||e.inputType==='insertFromComposition'))restore(tail.position);}
        compositionTail=null;schedule();});
      node.addEventListener('paste',e=>pastePlain(e,node));
      for(const event of ['drop','dragover','cut'])node.addEventListener(event,e=>e.preventDefault());
      node.addEventListener('compositionstart',()=>startComposition(node));
      node.addEventListener('compositionend',e=>finishComposition(node,e.data));
      node.addEventListener('blur',()=>{store.breakRun();if(options.imeComposition){if(compositionNode===node)finishComposition(node,'',true);if(compositionTail?.node===node)compositionTail=null;}else composing=false;});
      if(options.advancedTables&&b.kind==='cell')node.addEventListener('click',()=>{if(cellRange&&nodes.get(b.id)===node)extendCellRange(b.id);});
      node.addEventListener('keydown',e=>{
        if(cellRange){
          if(e.isComposing||e.keyCode===229||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||nodes.get(b.id)!==node)return;
          if(e.key==='Escape'){e.preventDefault();endCellRange();return;}
          if(e.key==='Tab'){endCellRange(false);return;}
          const direction=({'ArrowLeft':'left','ArrowRight':'right','ArrowUp':'up','ArrowDown':'down'} as const)[e.key as 'ArrowLeft'|'ArrowRight'|'ArrowUp'|'ArrowDown'];
          if(direction){e.preventDefault();navigateCell(direction);}return;
        }
        if(options.imeComposition&&(composing||e.isComposing||e.keyCode===229))return;
        if(!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey&&(e.key==='Backspace'||e.key==='Delete')){const cross=liveCrossSpan(node);if(cross){e.preventDefault();replaceAcross(cross,'');return;}}
        const key=e.key.toLowerCase(),kind=({b:'b',i:'i',u:'u'} as const)[key as 'b'|'i'|'u'];
        if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&key==='a'){e.preventDefault();selectAll.click();return;}
        if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&kind){e.preventDefault();toggleFormatting(kind);return;}
        if(e.key==='Tab'&&b.kind==='cell'&&!locked()){
        const t=tableRun(store.doc.body,b.id),i=store.doc.body.findIndex(x=>x.id===b.id)+(e.shiftKey?-1:1);
        if(i>=t.start&&i<t.end){e.preventDefault();restore({id:store.doc.body[i].id,from:0,to:0});}return;
      }if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(!locked()&&(e.shiftKey?store.redo():store.undo()))render();}});
      nodes.set(b.id,node);(b.kind==='cell'?tr!:(list??paper)).append(node);
    }
    refresh();schedule();
  }
  title.oninput=()=>{if(locked())return;try{store.change(d=>{d.title=title.value;});refresh();}catch{title.value=store.doc.title;status.textContent='Title edit refused';}};
  styles.onchange=()=>{if(multi&&Object.hasOwn(tags,styles.value)){applyMulti({kind:'block',value:styles.value as Style});return;}const p=active;if(!p||locked()||store.doc.body.find(b=>b.id===p.id)?.kind==='cell'||!Object.hasOwn(tags,styles.value))return;const kind=styles.value as Style;apply(()=>store.changeBlock(p.id,b=>({...b,kind})),p);};
  render();
  if(channel.listReview)void loadReview();
  return session;
}
