// Standalone sample only. The protected text decoder continues to reject image
// fields. This is a model/profile checkpoint, not a host authorization boundary.
import {decodeText,TextStore,type TextBlock,type TextDoc} from '../../type/src/protected-type.ts';
import {openProtectedDocument,type WorkspaceChannel} from '../../slides/src/protected-document.ts';
import type {DocumentImageAdapter} from '../../type/src/protected-flow.ts';
import {samplePNGSize,SAMPLE_PNG_BYTES} from '../../slides/src/protected-canvas-media.ts';
export const DOCUMENT_IMAGE_LIMITS={count:4,minWidth:16,maxWidth:2048,alt:128} as const;
export type DocumentImage={src:string;width:number;alt:string};
export type ImageBlock=TextBlock&{image:DocumentImage};
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
export const isImageBlock=(b:TextBlock):b is ImageBlock=>Object.hasOwn(b,'image');
function validImage(x:unknown):x is DocumentImage{
  return object(x)&&exact(x,['src','width','alt'])&&!!samplePNGSize(x.src)&&typeof x.width==='number'&&Number.isInteger(x.width)&&x.width>=DOCUMENT_IMAGE_LIMITS.minWidth&&x.width<=DOCUMENT_IMAGE_LIMITS.maxWidth&&typeof x.alt==='string'&&x.alt.length<=DOCUMENT_IMAGE_LIMITS.alt&&!/[\x00-\x1f\x7f-\x9f]/.test(x.alt)&&Array.from(x.alt).every(c=>c.length===2||!/[\ud800-\udfff]/.test(c));
}
export function decodeSampleImageDocument(json:string):TextDoc{
  if(json.length>2_000_000)throw Error('document too large');
  const value:unknown=JSON.parse(json);
  if(!object(value)||!Array.isArray(value.body))throw Error('invalid sample document');
  const images=new Map<number,DocumentImage>();
  const body=value.body.map((b:unknown,i:number)=>{
    if(!object(b)||!Object.hasOwn(b,'image'))return b;
    if(images.size>=DOCUMENT_IMAGE_LIMITS.count||!exact(b,['id','kind','text','image'])||b.kind!=='para'||b.text!==''||!validImage(b.image))throw Error('invalid sample image block');
    images.set(i,b.image);return {id:b.id,kind:'para',text:''};
  });
  // Reuse all existing text/profile validation, including IDs and table runs.
  const doc=decodeText(JSON.stringify({...value,body}));
  for(const [i,image] of images)doc.body[i]={...doc.body[i],image} as ImageBlock;
  return doc;
}
const imageSignature=(d:TextDoc)=>JSON.stringify(d.body.filter(isImageBlock));
export class SampleImageTextStore extends TextStore{
  constructor(doc:TextDoc){super(doc,decodeSampleImageDocument);}
  // Ordinary text/structure changes may not alter or remove image objects.
  override change(fn:(d:TextDoc)=>void){return super.change(d=>{const before=imageSignature(d);fn(d);if(imageSignature(d)!==before)throw Error('image operation required');});}
  override changeBlock(id:string,fn:(b:TextBlock)=>TextBlock,run?:string){
    return super.changeBlock(id,b=>{if(isImageBlock(b))throw Error('image operation required');const next=fn(b);if(isImageBlock(next))throw Error('image operation required');return next;},run);
  }
  insertImage(after:string|null,image:DocumentImage):string|null{
    if(this.readOnly||!validImage(image)||this.doc.body.filter(isImageBlock).length>=DOCUMENT_IMAGE_LIMITS.count)return null;
    const index=after===null?this.doc.body.length-1:this.doc.body.findIndex(b=>b.id===after);
    if(index<0||this.doc.body[index].kind==='cell')return null;
    const id=fresh(),block:ImageBlock={id,kind:'para',text:'',image:{...image}};
    return super.change(d=>{d.body.splice(index+1,0,block);})?id:null;
  }
  resizeImage(id:string,width:number):boolean{
    const b=this.doc.body.find(x=>x.id===id);
    if(this.readOnly||!b||!isImageBlock(b)||!Number.isInteger(width)||width<DOCUMENT_IMAGE_LIMITS.minWidth||width>DOCUMENT_IMAGE_LIMITS.maxWidth||width===b.image.width)return false;
    return super.change(d=>{const item=d.body.find(x=>x.id===id) as ImageBlock;item.image.width=width;});
  }
  removeImage(id:string):boolean{
    const index=this.doc.body.findIndex(b=>b.id===id&&isImageBlock(b));if(this.readOnly||index<0)return false;
    return super.change(d=>{d.body.splice(index,1);if(!d.body.length)d.body.push({id:fresh(),kind:'para',text:''});});
  }
}

export const sampleDocumentImages:DocumentImageAdapter={
  open:(channel:WorkspaceChannel)=>openProtectedDocument(channel,decodeSampleImageDocument,d=>new SampleImageTextStore(d),fresh,d=>{const json=JSON.stringify(d);decodeSampleImageDocument(json);return json;}),
  image:b=>{if(!isImageBlock(b))return null;const size=samplePNGSize(b.image.src);return size?{...b.image,naturalWidth:size.width,naturalHeight:size.height}:null;},
  async read(file){
    if(file.size<57||file.size>SAMPLE_PNG_BYTES)throw Error('image size');
    const bytes=new Uint8Array(await file.arrayBuffer());if(bytes.length!==file.size)throw Error('image length');
    let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const src='data:image/png;base64,'+btoa(raw),size=samplePNGSize(src);if(!size)throw Error('PNG profile');
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));try{if(bitmap.width!==size.width||bitmap.height!==size.height)throw Error('decoded dimensions');}finally{bitmap.close();}
    return {src,width:Math.max(16,Math.min(480,size.width)),alt:'Document image'};
  },
  insert:(store,after,image)=>store instanceof SampleImageTextStore?store.insertImage(after,image):null,
  resize:(store,id,width)=>store instanceof SampleImageTextStore&&store.resizeImage(id,width),
  remove:(store,id)=>store instanceof SampleImageTextStore&&store.removeImage(id),
  capacity:doc=>doc.body.filter(isImageBlock).length<DOCUMENT_IMAGE_LIMITS.count,
};
