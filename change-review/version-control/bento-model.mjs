// Lossless stable-ID projection for Bento v1 structured slide documents.
// Deliberately excludes collaboration credentials and runtime modification time.
import {canonical,makeRepository} from './core.mjs';
const copy=v=>JSON.parse(canonical(v));
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function idOf(item){
  if(!record(item)||typeof item.id!=='string'||!item.id||item.id.length>200||/["'<>{};]/.test(item.id))throw Error('Invalid Bento item ID');
  return 'id:'+item.id;
}
function encodeList(list,limit,encode){
  if(!Array.isArray(list)||list.length>limit)throw Error('Invalid Bento collection');
  const order=[],items={};
  for(const item of list){
    const k=idOf(item);
    if(Object.hasOwn(items,k))throw Error('Duplicate Bento ID');
    order.push(k);items[k]=encode(item);
  }
  return {order,items};
}
function decodeList(list,limit,decode){
  if(!record(list)||Object.keys(list).sort().join(',')!=='items,order'||!Array.isArray(list.order)||!record(list.items)||list.order.length>limit||new Set(list.order).size!==list.order.length||Object.keys(list.items).length!==list.order.length)throw Error('Inconsistent collection order; review membership and order together');
  return list.order.map(k=>{
    if(typeof k!=='string'||!Object.hasOwn(list.items,k))throw Error('Inconsistent collection membership');
    const item=decode(list.items[k]);if(idOf(item)!==k)throw Error('Bento ID mismatch');return item;
  });
}
function encodeSlide(slide){
  const s=copy(slide);
  if(Object.hasOwn(s,'elements'))s.elements=encodeList(s.elements,5000,copy);
  return s;
}
function decodeSlide(slide){
  const s=copy(slide);
  if(Object.hasOwn(s,'elements'))s.elements=decodeList(s.elements,5000,copy);
  return s;
}
function validateDoc(d){
  if(!record(d)||d.format!=='bento/slides'||d.version!==1||typeof d.docId!=='string'||!d.docId||d.docId.length>200)throw Error('Expected identified Bento v1 document');
  if(Object.hasOwn(d,'collab')||Object.hasOwn(d,'modified'))throw Error('Runtime fields are not versioned');
  if(Object.hasOwn(d,'blobs')&&(!record(d.blobs)||Object.keys(d.blobs).length))throw Error('Runtime blob storage is not supported yet');
  if(d.readonly)throw Error('Read-only document cannot be versioned');
  function inspect(v,root=false){if(!v||typeof v!=='object')return;if(!root&&Object.hasOwn(v,'collab'))throw Error('Nested collaboration credentials are not supported');for(const value of Object.values(v))inspect(value);}
  inspect(d,true);
}
export function encodeDocument(input){
  const d=copy(input);
  delete d.collab;delete d.modified;
  validateDoc(d);
  if(!Array.isArray(d.slides)||!d.slides.length)throw Error('Deck must contain slides');
  d.slides=encodeList(d.slides,500,encodeSlide);
  if(Object.hasOwn(d,'layouts'))d.layouts=encodeList(d.layouts,500,encodeSlide);
  return d;
}
export function decodeDocument(input){
  const d=copy(input);validateDoc(d);
  d.slides=decodeList(d.slides,500,decodeSlide);
  if(!d.slides.length)throw Error('Deck must contain slides');
  if(Object.hasOwn(d,'layouts'))d.layouts=decodeList(d.layouts,500,decodeSlide);
  return d;
}
// Repository API exposes native documents; only the engine sees the projection.
// The validator checks structural consistency before any branch head is advanced.
export function makeBentoRepository(digest,validateNative=()=>{}){
  let identity,opening=false;
  function validate(projected){
    const d=decodeDocument(projected);
    if(identity!==undefined&&d.docId!==identity)throw Error('Document identity mismatch');
    validateNative(d);
  }
  const repo=makeRepository(digest,validate);
  async function open(action,id){
    if(identity!==undefined||opening)throw Error('Repository already opened or opening');
    opening=true;try{const result=await action();identity=id;return result;}finally{opening=false;}
  }
  return {
    init:(doc,message)=>{
      const d=encodeDocument(doc);return open(()=>repo.init(d,message),d.docId);
    },
    branch:repo.branch,head:repo.head,branches:repo.branches,history:repo.history,
    read:id=>decodeDocument(repo.read(id)),
    commit:(name,expected,doc,message)=>repo.commit(name,expected,encodeDocument(doc),message),
    review:repo.review,merge:repo.merge,exportArchive:repo.exportArchive,
    importArchive:async archive=>{
      const a=copy(archive);
      if(!record(a.snapshots))throw Error('Missing snapshots');
      const ids=new Set(Object.values(a.snapshots).map(s=>decodeDocument(s).docId));
      if(ids.size!==1)throw Error('Document identity mismatch');
      return open(()=>repo.importArchive(a),[...ids][0]);
    }
  };
}
