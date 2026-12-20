// Synthetic sample library, NOT a native host or security boundary. Explicit plaintext HTML snapshots only.
import {decorateTool} from './office-icons.ts';
import {arrangeDocument,arrangePresentation} from './office-shell.ts';
import {decodeSampleImageDocument,sampleDocumentImages} from './sample-document-images.ts';
import {blankText} from '../type/src/protected-type.ts';
import {mountProtectedFlow} from '../type/src/protected-flow.ts';
import {openProtectedDocument,type WorkspaceChannel} from '../slides/src/protected-document.ts';
import {mountProtectedEditor,type EditorLabels,type SlideAction} from '../slides/src/protected-editor.ts';
import {mountProtectedCanvas,plainText,type CanvasElement,type CanvasDoc,type CanvasLabels} from '../slides/src/protected-canvas.ts';

import {samplePNGSize,SAMPLE_IMAGES_PER_SLIDE} from '../slides/src/protected-canvas-media.ts';

type Format='bento/type'|'bento/slides';
type SampleDeck=CanvasDoc&{format:'bento/slides';docId:string;title:string;readonly?:boolean;slides:{id:string;notes:string;background:string;elements:CanvasElement[]}[]};
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const identifier=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const text=(v:unknown,n:number):v is string=>typeof v==='string'&&v.length<=n;
const hex=(v:unknown):v is string=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v);
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v:Record<string,unknown>,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
const geom=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=100000;
// Deliberately tiny slide sample schema. Not the full upstream slides decoder.
export function decodeSampleDeck(json:string):SampleDeck {
 if(json.length>2_000_000)throw Error('sample too large');
 const d:unknown=JSON.parse(json);
 if(!object(d)||!keys(d,['format','docId','title','size','slides'])||d.format!=='bento/slides'||!identifier(d.docId)||!text(d.title,256)||!object(d.size)||!keys(d.size,['width','height'])||d.size.width!==960||d.size.height!==540||!Array.isArray(d.slides)||!d.slides.length||d.slides.length>50)throw Error('unsupported sample deck');
 const seen=new Set<string>([d.docId]);
 const unique=(id:unknown)=>{if(!identifier(id)||seen.has(id))return false;seen.add(id);return true;};
 for(const s of d.slides){
  if(!object(s)||!keys(s,['id','notes','background','elements'])||!unique(s.id)||!text(s.notes,100000)||!hex(s.background)||!Array.isArray(s.elements)||s.elements.length>100)throw Error('unsupported sample slide');
  let images=0;
  for(const e of s.elements){
   if(!object(e)||!unique(e.id)||!geom(e.x)||!geom(e.y)||!geom(e.w)||!geom(e.h)||e.w<=0||e.h<=0)throw Error('invalid sample geometry');
   const base=['id','type','x','y','w','h','rotation'];
   if(Object.hasOwn(e,'rotation')&&(!geom(e.rotation)||Math.abs(e.rotation)>360))throw Error('invalid sample rotation');
   if(e.type==='text'){if(!keys(e,[...base,'html','fontSize','color'])||plainText(e.html)===null||!geom(e.fontSize)||e.fontSize<8||e.fontSize>96||!hex(e.color))throw Error('unsupported sample text');}
   else if(e.type==='shape'){if(!keys(e,[...base,'shape','fill'])||e.shape!=='rect'||!hex(e.fill))throw Error('unsupported sample shape');}
   else if(e.type==='image'){if(++images>SAMPLE_IMAGES_PER_SLIDE||!keys(e,[...base,'src','fit'])||e.fit!=='contain'||!samplePNGSize(e.src))throw Error('unsupported sample image');}
   else throw Error('unsupported sample element');
  }
 }
 return d as unknown as SampleDeck;
}
const newText=(html='New text'):CanvasElement=>({id:fresh(),type:'text',x:70,y:65,w:640,h:75,html,fontSize:32,color:'#243042'});
const newShape=():CanvasElement=>({id:fresh(),type:'shape',x:100,y:180,w:260,h:160,shape:'rect',fill:'#b8d5ea'});
const newSlide=(heading='New slide')=>({id:fresh(),notes:'',background:'#ffffff',elements:[newText(heading)]});
// Sample-only slide lifecycle: duplicate independent data with fresh identities.
// The store validates the complete candidate and rolls back on any limit or collision.
export function changeSampleSlides(doc:SampleDeck,index:number,action:SlideAction):number{
 const slides=doc.slides,source=slides[index];if(!Number.isInteger(index)||!source)throw Error('invalid slide');
 switch(action){
 case 'add':case 'duplicate':{
  if(slides.length>=50)throw Error('slide limit');
  const next=action==='add'?newSlide():{...source,id:fresh(),elements:source.elements.map(e=>({...e,id:fresh()}))};
  slides.splice(index+1,0,next);return index+1;
 }
 case 'delete':if(slides.length<=1)throw Error('last slide');slides.splice(index,1);return Math.min(index,slides.length-1);
 case 'up':case 'down':{const target=index+(action==='up'?-1:1);if(target<0||target>=slides.length)throw Error('slide boundary');[slides[index],slides[target]]=[slides[target],slides[index]];return target;}
 default:throw Error('unsupported slide action');
 }
}
const decode=(format:Format,json:string)=>format==='bento/type'?decodeSampleImageDocument(json):decodeSampleDeck(json);
type Row={id:string;format:Format;head:string;json:string;count:number};
export const SAMPLE_LIMITS={items:64,snapshotUnits:16_000_000} as const;
const SNAPSHOT_FORMAT='forge/sample-workspace';
// No HTML interpretation. Encode data characters before placing JSON into
// the inert template, not into the executable script or any attribute.
export function encodeWorkspaceData(snapshot:string):string{
 return snapshot.replace(/[<>&]/g,c=>({ '<':'\\u003c','>':'\\u003e','&':'\\u0026' })[c]!);
}
function readSnapshot(snapshot:string):Map<string,Row>{
 if(snapshot.length>SAMPLE_LIMITS.snapshotUnits)throw Error('workspace snapshot too large');
 const value:unknown=JSON.parse(snapshot);
 if(!object(value)||!keys(value,['format','version','rows'])||value.format!==SNAPSHOT_FORMAT||value.version!==1||!Array.isArray(value.rows)||value.rows.length>SAMPLE_LIMITS.items)throw Error('unsupported workspace snapshot');
 const rows=new Map<string,Row>(),heads=new Set<string>();
 for(const r of value.rows){
  if(!object(r)||!keys(r,['id','format','head','json','count'])||!identifier(r.id)||rows.has(r.id)||!identifier(r.head)||heads.has(r.head)||(r.format!=='bento/type'&&r.format!=='bento/slides')||typeof r.json!=='string'||typeof r.count!=='number'||!Number.isSafeInteger(r.count)||r.count<0)throw Error('invalid workspace item');
  const format=r.format as Format,d=decode(format,r.json);if(d.docId!==r.id||d.readonly)throw Error('workspace identity or mode mismatch');
  rows.set(r.id,{id:r.id,format,head:r.head,json:r.json,count:r.count});heads.add(r.head);
 }
 return rows;
}
// The shell is the pristine, trusted build, captured before mounting any UI.
// The exact inert data element is replaced; executable bytes are unchanged.
export function serializeWorkspaceHTML(shell:string,snapshot:string):string{
 readSnapshot(snapshot);
 const start='<template'+' id="workspace-data">',end='</'+'template>';
 const a=shell.indexOf(start),b=shell.indexOf(end,a+start.length);
 if(a<0||b<0||shell.indexOf(start,a+start.length)!==-1)throw Error('invalid workspace shell');
 const encoded=encodeWorkspaceData(snapshot);
 if(encoded.length>SAMPLE_LIMITS.snapshotUnits)throw Error('workspace snapshot too large');
 return shell.slice(0,a+start.length)+encoded+shell.slice(b);
}

export class SampleLibrary {
 #rows=new Map<string,Row>();#active:object|null=null;#generation=0;
 get generation(){return this.#generation;}
 constructor(snapshot?:string){if(snapshot!==undefined)this.#rows=readSnapshot(snapshot);}
 get busy(){return this.#active!==null;}
 exportSnapshot():string{
  if(this.busy)throw Error('close editor before exporting');
  const data=JSON.stringify({format:SNAPSHOT_FORMAT,version:1,rows:[...this.#rows.values()]});
  if(encodeWorkspaceData(data).length>SAMPLE_LIMITS.snapshotUnits)throw Error('workspace snapshot too large');
  return data;
 }
 list(){return [...this.#rows.values()].map(r=>({id:r.id,format:r.format,title:decode(r.format,r.json).title,head:r.head,count:r.count}));}
 create(format:Format){
  if(this.busy)throw Error('close editor first');
  if(this.#rows.size>=SAMPLE_LIMITS.items)throw Error('workspace item limit');
  const id=fresh();if(this.#rows.has(id))throw Error('workspace ID collision');let json:string;
  if(format==='bento/type'){
   const d=blankText(id);d.title='Untitled document';d.body[0].text='Write your document here.';json=JSON.stringify(d);
  }else if(format==='bento/slides'){
   json=JSON.stringify({format,docId:id,title:'Untitled presentation',size:{width:960,height:540},slides:[newSlide('Presentation title'),newSlide('Second slide')]});
  }else throw Error('unsupported sample format');
  decode(format,json);this.#rows.set(id,{id,format,head:fresh(),json,count:0});this.#generation++;return id;
 }
 channel(id:string,mode:'view'|'edit',changed:()=>void=()=>{}):WorkspaceChannel{
  const row=this.#rows.get(id);if(!row||this.busy||!['view','edit'].includes(mode))throw Error('unavailable sample');
  const lease={};let state:'new'|'open'|'closed'='new';
  let last:{base:string;operation:string;json:string;revision:string}|undefined;
  const owns=()=>state==='open'&&this.#active===lease;
  return {
   open:async()=>{if(state!=='new'||this.busy)throw Error('sample already open');state='open';this.#active=lease;changed();return {revision:row.head,documentId:id,json:row.json,mode};},
   commit:async q=>{
    if(!owns()||mode!=='edit'||!identifier(q.operation))return {kind:'denied'};
    if(last?.operation===q.operation)return last.base===q.base&&last.json===q.json?{kind:'committed',revision:last.revision,operation:q.operation}:{kind:'conflict'};
    if(q.base!==row.head||row.count>=Number.MAX_SAFE_INTEGER)return {kind:'conflict'};
    try{const d=decode(row.format,q.json);if(d.docId!==id||d.readonly)return {kind:'denied'};}catch{return {kind:'denied'};}
    const revision=fresh();row.head=revision;row.json=q.json;row.count++;this.#generation++;last={...q,revision};changed();return {kind:'committed',revision,operation:q.operation};
   },
   close:async()=>{if(state==='closed')return;const release=owns();state='closed';last=undefined;if(release){this.#active=null;changed();}}
  };
 }
}
type HistoryDirection='undo'|'redo';
type SlideCut={title:string;order:string[];changed:[string,string|null][]};
type SlideHistory={before:SlideCut;after:SlideCut;units:number};
export const SAMPLE_HISTORY_LIMITS={entries:64,units:4_000_000} as const;
// Retain only changed slide JSON and order/title metadata, not whole decks.
// Existing whole-deck transaction validation remains; per-object history is future work.
function historyDelta(before:SampleDeck,after:SampleDeck):SlideHistory|null{
 const pairs=(deck:SampleDeck)=>deck.slides.map((s):[string,string]=>[s.id as string,JSON.stringify(s)]);
 const a=new Map<string,string>(pairs(before)),b=new Map<string,string>(pairs(after));
 const left:SlideCut={title:before.title,order:[...a.keys()],changed:[]},right:SlideCut={title:after.title,order:[...b.keys()],changed:[]};
 for(const id of new Set([...a.keys(),...b.keys()])){const x=a.get(id)??null,y=b.get(id)??null;if(x!==y){left.changed.push([id,x]);right.changed.push([id,y]);}}
 if(!left.changed.length&&left.title===right.title&&left.order.join()===right.order.join())return null;
 return {before:left,after:right,units:JSON.stringify([left,right]).length};
}
export class SampleSlideStore {
 revision=0;dirty=false;readOnly=false;
 #undo:SlideHistory[]=[];#redo:SlideHistory[]=[];
 constructor(public doc:SampleDeck){}
 setDirty(dirty:boolean){this.dirty=dirty;}
 clearHistory(){this.#undo=[];this.#redo=[];}
 historyStats(){return {undo:this.#undo.length,redo:this.#redo.length,units:[...this.#undo,...this.#redo].reduce((n,e)=>n+e.units,0)};}
 canHistory(direction:HistoryDirection){return !this.readOnly&&(direction==='undo'||direction==='redo')&&(direction==='undo'?this.#undo:this.#redo).length>0;}
 commit(change:()=>void){
  if(this.readOnly)return;const before=JSON.stringify(this.doc);
  try{
   change();const after=JSON.stringify(this.doc),validated=decodeSampleDeck(after);
   if(after===before)return;
   const original=decodeSampleDeck(before);
   if(original.docId!==validated.docId)throw Error('sample identity changed');
   const entry=historyDelta(original,validated);
   if(!entry)throw Error('unsupported history mutation');
   this.#redo=[];
   if(entry.units>SAMPLE_HISTORY_LIMITS.units)this.clearHistory();
   else{this.#undo.push(entry);while(this.#undo.length>SAMPLE_HISTORY_LIMITS.entries||this.historyStats().units>SAMPLE_HISTORY_LIMITS.units)this.#undo.shift();}
  }catch(e){this.doc=decodeSampleDeck(before);throw e;}
  this.revision++;this.dirty=true;
 }
 history(direction:HistoryDirection):boolean{
  if(!this.canHistory(direction))return false;
  const source=direction==='undo'?this.#undo:this.#redo,target=direction==='undo'?this.#redo:this.#undo,entry=source.at(-1)!;
  const current=direction==='undo'?entry.after:entry.before,next=direction==='undo'?entry.before:entry.after;
  try{
   const byId=new Map(this.doc.slides.map(s=>[s.id,JSON.stringify(s)]));
   if(this.doc.title!==current.title||[...byId.keys()].join()!==current.order.join()||current.changed.some(([id,json])=>(byId.get(id)??null)!==json))return false;
   for(const [id,json] of next.changed){if(json===null)byId.delete(id);else byId.set(id,json);}
   if(byId.size!==next.order.length||next.order.some(id=>!byId.has(id)))return false;
   const candidate=decodeSampleDeck(JSON.stringify({...this.doc,title:next.title,slides:next.order.map(id=>JSON.parse(byId.get(id)!))}));
   this.doc=candidate;source.pop();target.push(entry);this.revision++;this.dirty=true;return true;
  }catch{return false;}
 }
}
export const openSampleSlides=(channel:WorkspaceChannel)=>openProtectedDocument(channel,decodeSampleDeck,d=>new SampleSlideStore(d),fresh,d=>{const json=JSON.stringify(d);decodeSampleDeck(json);return json;});
const labels:EditorLabels={title:'Presentation title',notes:'Speaker notes',slide:'Slide',save:'Save revision',close:'Close',previous:'Previous slide',next:'Next slide',readOnly:'Read only',saving:'Saving',states:{saved:'Saved',dirty:'Unsaved',retry:'Retry required',conflict:'Conflict',denied:'Denied',closed:'Closed'}};
const canvas:CanvasLabels={heading:'Slide canvas',approximate:'Restricted sample canvas',unsupported:'Unsupported',select:'Object',apply:'Apply geometry',applyText:'Apply text',text:'Text',geometry:['X','Y','Width','Height'],addText:'Add text',addShape:'Add shape',resize:'Resize',inlineText:'Edit text on slide'};
export function mountCombinedDemo(libraryRoot:HTMLElement,root:HTMLElement,status:HTMLElement,snapshot?:string,saveHTML?:(snapshot:string)=>void){
 const lib=new SampleLibrary(snapshot);if(snapshot===undefined){lib.create('bento/type');lib.create('bento/slides');}
 let launching=false,message='';
 let lastExport=lib.generation;
 const el=<K extends keyof HTMLElementTagNameMap>(tag:K,value='')=>{const n=document.createElement(tag);n.textContent=value;return n;};
 const button=(name:string,fn:()=>void,disabled=false)=>{const b=el('button',name);b.type='button';b.disabled=disabled;b.onclick=fn;decorateTool(b);return b;};
 function render(){
  const disabled=lib.busy||launching;
  const list=el('ul');
  for(const r of lib.list()){
   const item=el('li'),name=el('strong',r.title||'Untitled');item.append(name,el('span',(r.format==='bento/type'?'Document':'Presentation')+' · '+r.count+' saved revisions'),button('View',()=>void launch(r.id,r.format,'view'),disabled),button('Edit',()=>void launch(r.id,r.format,'edit'),disabled));list.append(item);
  }
  function create(format:Format){try{lib.create(format);message='';}catch{message='Could not create sample: workspace item limit or invalid state.';}render();}
  function save(){try{const data=lib.exportSnapshot();if(!saveHTML)throw Error('export unavailable');saveHTML(data);lastExport=lib.generation;message='Download requested. Open the downloaded HTML to recover this snapshot.';}catch{message='Workspace export refused: close the editor or reduce the snapshot size.';}render();}
  const atLimit=lib.list().length>=SAMPLE_LIMITS.items;
  const tools=el('div');tools.className='library-tools';tools.append(button('New document',()=>create('bento/type'),disabled||atLimit),button('New presentation',()=>create('bento/slides'),disabled||atLimit),...(saveHTML?[button('Save workspace HTML',save,disabled)]:[]));
  libraryRoot.replaceChildren(el('h2','Workspace library'),tools,list);
  libraryRoot.hidden=disabled;root.hidden=!disabled;document.body.classList.toggle('editing',disabled);
  if(!disabled)root.className='';
  const changed=lib.generation!==lastExport;
  status.textContent=lib.busy?'Editor open · save revision and close before saving workspace HTML':launching?'Opening sample…':message||(changed?'Library changed · save workspace HTML to keep your changes':'Library ready · export HTML to retain saved content');
 }
 async function launch(id:string,format:Format,mode:'view'|'edit'){
  if(lib.busy||launching)return;message='';launching=true;render();let channel:WorkspaceChannel|undefined;
  try{
   channel=lib.channel(id,mode,render);
   if(format==='bento/type'){await mountProtectedFlow(root,channel,{plainTextPaste:true,multiParagraphEdit:true,imeComposition:true,advancedTables:true,samplePagination:true,images:sampleDocumentImages});arrangeDocument(root);}
   else{
    const session=await openSampleSlides(channel);
    const editor=mountProtectedEditor(root,session,labels,2500,(target,ctx)=>mountProtectedCanvas(target,ctx,canvas,{text:()=>newText(),shape:newShape,objectId:fresh,localPNG:true}),changeSampleSlides);
    arrangePresentation(root,()=>session.store.doc,editor.slides);
   }
  }catch{await channel?.close();message='Editor could not open.';root.replaceChildren();}
  finally{launching=false;render();}
 }
 render();return lib;
}
