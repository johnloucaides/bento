// Synthetic sample library, NOT a native host, security boundary or durable store.
import {blankText,decodeText} from '../../type/src/protected-type.ts';
import {mountProtectedFlow} from '../../type/src/protected-flow.ts';
import {openProtectedDocument,type WorkspaceChannel} from '../../slides/src/protected-document.ts';
import {mountProtectedEditor,type EditorLabels} from '../../slides/src/protected-editor.ts';
import {mountProtectedCanvas,plainText,type CanvasElement,type CanvasDoc,type CanvasLabels} from '../../slides/src/protected-canvas.ts';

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
  for(const e of s.elements){
   if(!object(e)||!unique(e.id)||!geom(e.x)||!geom(e.y)||!geom(e.w)||!geom(e.h)||e.w<=0||e.h<=0)throw Error('invalid sample geometry');
   const base=['id','type','x','y','w','h'];
   if(e.type==='text'){if(!keys(e,[...base,'html','fontSize','color'])||plainText(e.html)===null||!geom(e.fontSize)||e.fontSize<8||e.fontSize>96||!hex(e.color))throw Error('unsupported sample text');}
   else if(e.type==='shape'){if(!keys(e,[...base,'shape','fill'])||e.shape!=='rect'||!hex(e.fill))throw Error('unsupported sample shape');}
   else throw Error('unsupported sample element');
  }
 }
 return d as unknown as SampleDeck;
}
const newText=(html='New text'):CanvasElement=>({id:fresh(),type:'text',x:70,y:65,w:640,h:75,html,fontSize:32,color:'#243042'});
const newShape=():CanvasElement=>({id:fresh(),type:'shape',x:100,y:180,w:260,h:160,shape:'rect',fill:'#b8d5ea'});
const newSlide=(heading='New slide')=>({id:fresh(),notes:'',background:'#ffffff',elements:[newText(heading)]});
const decode=(format:Format,json:string)=>format==='bento/type'?decodeText(json):decodeSampleDeck(json);
type Row={id:string;format:Format;head:string;json:string;count:number};
export class SampleLibrary {
 #rows=new Map<string,Row>();#active:object|null=null;
 get busy(){return this.#active!==null;}
 list(){return [...this.#rows.values()].map(r=>({id:r.id,format:r.format,title:decode(r.format,r.json).title,head:r.head,count:r.count}));}
 create(format:Format){
  if(this.busy)throw Error('close editor first');
  const id=fresh();let json:string;
  if(format==='bento/type'){
   const d=blankText(id);d.title='Untitled document';d.body[0].text='Write your document here.';json=JSON.stringify(d);
  }else if(format==='bento/slides'){
   json=JSON.stringify({format,docId:id,title:'Untitled presentation',size:{width:960,height:540},slides:[newSlide('Presentation title'),newSlide('Second slide')]});
  }else throw Error('unsupported sample format');
  decode(format,json);this.#rows.set(id,{id,format,head:fresh(),json,count:0});return id;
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
    if(q.base!==row.head)return {kind:'conflict'};
    try{const d=decode(row.format,q.json);if(d.docId!==id||d.readonly)return {kind:'denied'};}catch{return {kind:'denied'};}
    const revision=fresh();row.head=revision;row.json=q.json;row.count++;last={...q,revision};changed();return {kind:'committed',revision,operation:q.operation};
   },
   close:async()=>{if(state==='closed')return;const release=owns();state='closed';last=undefined;if(release){this.#active=null;changed();}}
  };
 }
}
export class SampleSlideStore {
 revision=0;dirty=false;readOnly=false;
 constructor(public doc:SampleDeck){}
 setDirty(dirty:boolean){this.dirty=dirty;}
 commit(change:()=>void){if(this.readOnly)return;const before=JSON.stringify(this.doc);try{change();decodeSampleDeck(JSON.stringify(this.doc));}catch(e){this.doc=decodeSampleDeck(before);throw e;}this.revision++;this.dirty=true;}
}
export const openSampleSlides=(channel:WorkspaceChannel)=>openProtectedDocument(channel,decodeSampleDeck,d=>new SampleSlideStore(d),fresh,d=>{const json=JSON.stringify(d);decodeSampleDeck(json);return json;});
const labels:EditorLabels={title:'Presentation title',notes:'Speaker notes',slide:'Slide',save:'Save revision',close:'Close',previous:'Previous slide',next:'Next slide',readOnly:'Read only',saving:'Saving',states:{saved:'Saved',dirty:'Unsaved',retry:'Retry required',conflict:'Conflict',denied:'Denied',closed:'Closed'}};
const canvas:CanvasLabels={heading:'Slide canvas',approximate:'Restricted sample canvas',unsupported:'Unsupported',select:'Object',apply:'Apply geometry',text:'Text',geometry:['X','Y','Width','Height'],addText:'Add text',addShape:'Add shape',resize:'Resize'};
export function mountCombinedDemo(libraryRoot:HTMLElement,root:HTMLElement,status:HTMLElement){
 const lib=new SampleLibrary();lib.create('bento/type');lib.create('bento/slides');
 let launching=false;
 const el=<K extends keyof HTMLElementTagNameMap>(tag:K,value='')=>{const n=document.createElement(tag);n.textContent=value;return n;};
 const button=(name:string,fn:()=>void,disabled=false)=>{const b=el('button',name);b.type='button';b.disabled=disabled;b.onclick=fn;return b;};
 function render(){
  const disabled=lib.busy||launching;
  const list=el('ul');
  for(const r of lib.list()){
   const item=el('li'),name=el('strong',r.title||'Untitled');item.append(name,el('span',(r.format==='bento/type'?'Document':'Presentation')+' · '+r.count+' saved revisions'),button('View',()=>void launch(r.id,r.format,'view'),disabled),button('Edit',()=>void launch(r.id,r.format,'edit'),disabled));list.append(item);
  }
  libraryRoot.replaceChildren(el('h2','Workspace library'),button('New document',()=>{lib.create('bento/type');render();},disabled),button('New presentation',()=>{lib.create('bento/slides');render();},disabled),list);
  status.textContent=lib.busy?'Editor open · save and close to return to library':launching?'Opening sample…':'Library ready · saved revisions are held only in memory';
 }
 async function launch(id:string,format:Format,mode:'view'|'edit'){
  if(lib.busy||launching)return;launching=true;render();let channel:WorkspaceChannel|undefined;
  try{
   channel=lib.channel(id,mode,render);
   if(format==='bento/type')await mountProtectedFlow(root,channel);
   else{
    const session=await openSampleSlides(channel);
    mountProtectedEditor(root,session,labels,2500,(target,ctx)=>mountProtectedCanvas(target,ctx,canvas,{text:()=>newText(),shape:newShape}));
   }
  }catch{await channel?.close();root.textContent='Sample editor could not open.';}
  finally{launching=false;render();}
 }
 render();return lib;
}
