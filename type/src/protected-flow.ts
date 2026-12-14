// Protected word-processing surface. The DOM is a projection, not an input
// format. No standalone entry, arbitrary HTML, native clipboard API or export.
import type { WorkspaceChannel } from '../../slides/src/protected-document.ts';
import type { TypeDoc } from './model.ts';
import { paginate, drawPages } from './paginate.ts';
import { openProtectedType, formatBlock, splitProtectedBlock, joinProtectedBlocks, replaceProtectedRange, tableRun, insertProtectedTable, appendProtectedTableRow, appendProtectedTableColumn, deleteProtectedTableRow, deleteProtectedTableColumn, deleteProtectedTable, TABLE_LIMITS, type TextBlock } from './protected-type.ts';

const tags = {para:'p',h1:'h1',h2:'h2',h3:'h3',quote:'blockquote',ul:'li',ol:'li'} as const;
const marks = {b:'strong',i:'em',u:'u',s:'s',code:'code'} as const;
type Style = keyof typeof tags;
type Position = { id:string; from:number; to:number };
const freshID=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const make=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
function paint(node:HTMLElement,b:TextBlock){
  const ranges=b.marks??[];
  const cuts=[...new Set([0,b.text.length,...ranges.flatMap(m=>[m.from,m.to])])].sort((a,z)=>a-z);
  const out=document.createDocumentFragment();
  for(let i=0;i<cuts.length-1;i++){
    let n:Node=document.createTextNode(b.text.slice(cuts[i],cuts[i+1]));
    for(const kind of Object.keys(marks) as (keyof typeof marks)[]){
      if(!ranges.some(m=>m.t===kind&&m.from<=cuts[i]&&m.to>=cuts[i+1]))continue;
      const e=make(marks[kind]);e.append(n);n=e;
    }
    out.append(n);
  }
  if(!b.text)out.append(make('br'));
  node.replaceChildren(out);
}
export async function mountProtectedFlow(root:HTMLElement,channel:WorkspaceChannel){
  const session=await openProtectedType(channel),store=session.store;
  const title=make('input');title.setAttribute('aria-label','Document title');title.maxLength=256;
  const bar=make('header'),status=make('output'),pages=make('output');
  status.setAttribute('aria-live','polite');pages.setAttribute('aria-label','Page count');
  const shell=make('section'),paper=make('article'),overlay=make('div');
  shell.style.cssText='position:relative;width:816px;max-width:none;margin:20px auto;color:#181818;background:white;';
  paper.style.cssText='box-sizing:border-box;width:816px;min-height:1056px;padding:104px;outline:none;font:16px/1.5 serif;overflow-wrap:anywhere;white-space:pre-wrap;';
  overlay.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;';
  overlay.setAttribute('aria-hidden','true');
  paper.setAttribute('aria-label','Document body');
  shell.append(paper,overlay);
  const nodes=new Map<string,HTMLElement>();
  let closed=false,saving=false,raf=0,active:Position|null=null;
  let composing=false;
  const locked=()=>closed||store.readOnly||session.status()==='conflict'||session.status()==='denied';
  const actions:HTMLButtonElement[]=[];
  const button=(name:string,fn:()=>void)=>{const b=make('button',name);b.type='button';b.onmousedown=e=>e.preventDefault();b.onclick=fn;bar.append(b);actions.push(b);return b;};
  bar.append(title);
  const save=button('Save revision',()=>{if(locked()||saving)return;saving=true;refresh();void session.save().finally(()=>{saving=false;if(!closed)refresh();});});
  const undo=button('Undo',()=>{if(!locked()&&store.undo())render();});
  const redo=button('Redo',()=>{if(!locked()&&store.redo())render();});
  const styles=make('select');styles.setAttribute('aria-label','Paragraph style');
  for(const kind of Object.keys(tags) as Style[]){const o=make('option',kind);o.value=kind;styles.append(o);}
  bar.append(styles);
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
    styles.disabled=locked()||!!cell;
    tableRows.disabled=tableCols.disabled=insertTable.disabled=locked();
    addRow.disabled=addCol.disabled=delRow.disabled=delCol.disabled=delTable.disabled=true;
    if(pendingDelete&&(locked()||active?.id!==pendingDelete.id||store.revision!==pendingDelete.revision))cancelDelete();
    if(cell&&!locked()){const t=tableRun(store.doc.body,b.id);addRow.disabled=t.rows>=TABLE_LIMITS.rows;addCol.disabled=t.cols>=TABLE_LIMITS.columns;delRow.disabled=t.rows<=1;delCol.disabled=t.cols<=1;delTable.disabled=false;}
  }
  for(const [kind,label] of [['b','Bold'],['i','Italic'],['u','Underline'],['s','Strike'],['code','Code']] as const){
    button(label,()=>{const p=active;if(!p||p.from===p.to||locked())return;store.breakRun();apply(()=>store.changeBlock(p.id,b=>formatBlock(b,p.from,p.to,kind)),p,p.id);});
  }
  const close=button('Close',()=>{if(closed||saving)return;if(store.dirty&&!store.readOnly){status.textContent='Save changes or ask host to discard';return;}closed=true;cancelAnimationFrame(raf);document.removeEventListener('selectionchange',selectionChanged);observer.disconnect();root.replaceChildren(make('p','Closed'));void session.close().catch(()=>{});});
  bar.append(status,pages);
  root.replaceChildren(bar,shell);
  function schedule(){
    cancelAnimationFrame(raf);
    raf=requestAnimationFrame(()=>{if(closed)return;try{
      const doc=store.doc as TypeDoc,metrics=paginate(doc,paper);drawPages(doc,paper,overlay,metrics);
      for(const line of overlay.querySelectorAll<HTMLElement>('.rule'))line.style.cssText+=';position:absolute;left:0;right:0;border-top:1px dashed #aaa;';
      for(const e of overlay.querySelectorAll<HTMLElement>('.tick,.num'))e.style.position='absolute';
      pages.textContent=metrics.pages.length>=2000?'2000+ pages (layout limit)':metrics.pages.length+' pages';
    }catch{overlay.replaceChildren();pages.textContent='Pagination unavailable';}});
  }
  const observer=new ResizeObserver(schedule);observer.observe(paper);
  function refresh(){
    const lock=locked();status.textContent=saving?'Saving…':session.status();
    title.disabled=styles.disabled=lock;
    for(const b of actions)b.disabled=lock;
    save.disabled=lock||saving;undo.disabled=lock||!store.canUndo;redo.disabled=lock||!store.canRedo;add.disabled=lock;close.disabled=closed||saving;
    tableControls();
    for(const node of nodes.values())node.contentEditable=lock?'false':'true';
  }
  function selection(node:HTMLElement):Position|null{
    const s=document.getSelection();if(!s||!s.rangeCount)return null;
    const r=s.getRangeAt(0);
    if(!node.contains(r.startContainer)||!node.contains(r.endContainer))return null;
    const offset=(n:Node,at:number)=>{const p=document.createRange();p.selectNodeContents(node);p.setEnd(n,at);return p.toString().length;};
    return {id:node.dataset.id!,from:offset(r.startContainer,r.startOffset),to:offset(r.endContainer,r.endOffset)};
  }
  function selectionChanged(){
    if(closed)return;const sel=document.getSelection();const anchor=sel?.anchorNode;
    const owner=anchor&&(anchor.nodeType===1?anchor as Element:anchor.parentElement)?.closest<HTMLElement>('[data-id]');
    if(owner&&paper.contains(owner)){const p=selection(owner);if(p){active=p;styles.value=store.doc.body.find(b=>b.id===p.id)?.kind??'para';tableControls();return;}active=null;}
    else if(document.activeElement===title)active=null;
    tableControls();
  }
  document.addEventListener('selectionchange',selectionChanged);
  function restore(p:Position){
    const node=nodes.get(p.id);if(!node||locked())return;node.focus();
    const locate=(offset:number):[Node,number]=>{
      const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let n:Node|null;
      while((n=walker.nextNode())){const len=n.textContent?.length??0;if(offset<=len)return [n,offset];offset-=len;}
      return [node,node.childNodes.length?0:node.childNodes.length];
    };
    const len=node.textContent?.length??0;
    const [a,from]=locate(Math.min(p.from,len)),[z,to]=locate(Math.min(p.to,len));const r=document.createRange();r.setStart(a,from);r.setEnd(z,to);
    const s=document.getSelection();s?.removeAllRanges();s?.addRange(r);active=p;tableControls();
  }
  function apply(fn:()=>unknown,p?:Position,only?:string){
    if(locked())return;
    try{fn();const b=only?store.doc.body.find(x=>x.id===only):undefined;const node=only?nodes.get(only):undefined;
      if(b&&node){paint(node,b);refresh();schedule();}else render();
      if(p)restore(p);
    }catch{render();if(p)restore(p);status.textContent='Edit refused: document limit or profile';}
  }
  function before(e:InputEvent,node:HTMLElement){
    // Never admit arbitrary DOM markup. Unsupported composition/clipboard/
    // drop operations are refused; noncancelable mutations are reconciled.
    if(e.cancelable)e.preventDefault();
    if(locked()||!e.cancelable||e.isComposing||composing)return;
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
    apply(()=>store.changeBlock(p.id,x=>replaceProtectedRange(x,from,to,inserted),'flow:'+p.id),{id:p.id,from:at,to:at},p.id);
  }
  function render(){
    active=null;nodes.clear();title.value=store.doc.title;paper.replaceChildren();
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
      const node=make(b.kind==='cell'?(b.cell!.head?'th':'td'):tags[b.kind]);node.dataset.id=b.id;node.dataset.kind=b.kind;if(b.kind!=='cell')node.setAttribute('role','textbox');node.setAttribute('aria-multiline','true');node.setAttribute('aria-label',b.kind+' text');
      node.style.cssText='min-height:1.5em;margin:0 0 0.7em;white-space:pre-wrap;';
      if(b.kind==='cell')node.style.cssText='border:1px solid #999;padding:6px;vertical-align:top;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;';
      if(b.kind==='ul'||b.kind==='ol')node.style.display='list-item';
      if(b.kind==='quote')node.style.borderLeft='3px solid #888';
      node.spellcheck=false;node.tabIndex=0;paint(node,b);
      node.addEventListener('beforeinput',e=>before(e as InputEvent,node));
      node.addEventListener('input',()=>{const current=store.doc.body.find(x=>x.id===b.id);if(current)paint(node,current);schedule();});
      for(const event of ['paste','drop','dragover','cut'])node.addEventListener(event,e=>e.preventDefault());
      node.addEventListener('compositionstart',()=>{composing=true;});
      node.addEventListener('compositionend',()=>{composing=false;const current=store.doc.body.find(x=>x.id===b.id);if(current)paint(node,current);status.textContent='Composition input is not supported in this preview';});
      node.addEventListener('blur',()=>{store.breakRun();composing=false;});
      node.addEventListener('keydown',e=>{if(e.key==='Tab'&&b.kind==='cell'&&!locked()){
        const t=tableRun(store.doc.body,b.id),i=store.doc.body.findIndex(x=>x.id===b.id)+(e.shiftKey?-1:1);
        if(i>=t.start&&i<t.end){e.preventDefault();restore({id:store.doc.body[i].id,from:0,to:0});}return;
      }if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(!locked()&&(e.shiftKey?store.redo():store.undo()))render();}});
      nodes.set(b.id,node);(b.kind==='cell'?tr!:(list??paper)).append(node);
    }
    refresh();schedule();
  }
  title.oninput=()=>{if(locked())return;try{store.change(d=>{d.title=title.value;});refresh();}catch{title.value=store.doc.title;status.textContent='Title edit refused';}};
  styles.onchange=()=>{const p=active;if(!p||locked()||store.doc.body.find(b=>b.id===p.id)?.kind==='cell'||!Object.hasOwn(tags,styles.value))return;const kind=styles.value as Style;apply(()=>store.changeBlock(p.id,b=>({...b,kind})),p);};
  render();
  return session;
}
