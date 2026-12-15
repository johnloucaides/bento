// Restricted graphical slice: no HTML interpretation, asset fetches or legacy
// editor imports. Approximate visualization, NOT presentation fidelity.
import { embeddedPNG, MAX_PNG_URI, SAMPLE_PNG_BYTES, SAMPLE_PNG_URI, SAMPLE_IMAGES_PER_SLIDE, samplePNGSize } from './protected-canvas-media'
export interface CanvasElement {
  id: string; type: string; x: number; y: number; w: number; h: number
  rotation?: number; opacity?: number; hidden?: boolean; locked?: boolean
  shape?: string; fill?: string; html?: string; color?: string; fontSize?: number
  src?: string; fit?: string; radius?: number; stroke?: string; strokeWidth?: number
  align?: string; fontWeight?: number; lineHeight?: number
}
export interface CanvasDoc { size: { width:number; height:number }; assets?: Record<string,string>; slides: { id?:string; background?:string; elements:CanvasElement[] }[] }
export type Geometry = Pick<CanvasElement,'x'|'y'|'w'|'h'>
const safeNumber = (v:unknown): v is number => typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=100000
const box = (e:Geometry) => [e.x,e.y,e.w,e.h].every(safeNumber)&&e.w>0&&e.h>0
const color = (v:unknown,fallback:string) => typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)?v:fallback
// Plain inline text only. Refuse rich formatting instead of silently losing it.
export function plainText(html:unknown):string|null {
  if(typeof html!=='string'||html.length>16384||! /^(?:[^<>&]|&(?:amp|lt|gt|quot|#39);|<br\s*\/?>)*$/i.test(html))return null
  return html.replace(/<br\s*\/?>/gi,'\n').replace(/&(amp|lt|gt|quot|#39);/gi,(_,k:string)=>({'amp':'&','lt':'<','gt':'>','quot':'"','#39':"'"}[k.toLowerCase()]!))
}
const escaped=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/\r\n|\r|\n/g,'<br>')
const validRotation=(v:unknown):v is number=>safeNumber(v)&&Math.abs(v)<=360
const basic=new Set('id type x y w h rotation opacity locked hidden shape fill stroke strokeWidth radius html color fontSize fontFamily fontWeight align valign lineHeight'.split(' '))
function simple(e:CanvasElement,allowRotation=false){return !e.hidden&&!e.locked&&box(e)&&(allowRotation?e.rotation===undefined||validRotation(e.rotation):!e.rotation)&&((Object.keys(e).every(k=>basic.has(k))&&((e.type==='shape'&&(e.shape==='rect'||e.shape==='ellipse'))||(e.type==='text'&&plainText(e.html)!==null)))||(allowRotation&&e.type==='image'&&Object.keys(e).every(k=>['id','type','x','y','w','h','rotation','src','fit'].includes(k))&&e.fit==='contain'&&typeof e.src==='string'&&e.src.length<=SAMPLE_PNG_URI&&!!embeddedPNG(undefined,e.src)))}
// Conservative: do not alter linked/grouped/derived layouts. Unknown element
// properties on the selected item, or dependencies anywhere on the slide,
// disable editing. Unsupported content remains in the original model.
const independent = (elements:CanvasElement[]) => !elements.some(e=>['from','to','parentId','layout','component','groupId','sizing','morphId','link'].some(k=>Object.hasOwn(e,k)))
export function insertCanvas(doc:CanvasDoc,index:number,e:CanvasElement,commit:(change:()=>void)=>void):boolean {
  const elements=doc.slides[index]?.elements
  if(!elements||elements.length>=1000||!independent(elements)||!e||!simple(e)||!e.id||elements.some(other=>other.id===e.id))return false
  commit(()=>elements.push(e));return true
}
export function dragGeometry(start:Geometry,dx:number,dy:number,resize:boolean):Geometry|null {
  if(!box(start)||!safeNumber(dx)||!safeNumber(dy))return null
  const next=resize?{...start,w:Math.max(1,start.w+dx),h:Math.max(1,start.h+dy)}:{...start,x:start.x+dx,y:start.y+dy}
  return box(next)?next:null
}
export function canEditCanvas(doc:CanvasDoc,index:number,id:string,allowRotation=false):boolean {
  const elements=doc.slides[index]?.elements
  if(!elements||!independent(elements)||elements.length>1000)return false
  const matches=elements.filter(e=>e.id===id)
  return matches.length===1&&simple(matches[0],allowRotation)
}
export function editCanvas(doc:CanvasDoc,index:number,id:string,patch:Geometry|{text:string}|{rotation:number},commit:(change:()=>void)=>void,allowRotation=false):boolean {
  if(!canEditCanvas(doc,index,id,allowRotation))return false
  const e=doc.slides[index].elements.find(e=>e.id===id)!
  if('text' in patch){if(e.type!=='text'||typeof patch.text!=='string'||patch.text.length>4096)return false;const html=escaped(patch.text);if(plainText(html)===null)return false;commit(()=>{e.html=html});return true}
  if('rotation' in patch){if(!allowRotation||!validRotation(patch.rotation))return false;commit(()=>{e.rotation=patch.rotation});return true}
  if(!box(patch))return false
  const {x,y,w,h}=patch;commit(()=>{Object.assign(e,{x,y,w,h})});return true
}
// Opt-in flat-object operations. The caller supplies a fresh ID; the whole
// sample store independently validates the candidate before accepting it.
export function changeCanvasObject(doc:CanvasDoc,index:number,id:string,action:'duplicate'|'delete',newId:string|undefined,commit:(change:()=>void)=>void):boolean {
  if(!canEditCanvas(doc,index,id,true))return false
  const elements=doc.slides[index].elements
  const at=elements.findIndex(e=>e.id===id),e=elements[at]
  if(action==='delete'){commit(()=>elements.splice(at,1));return true}
  if(action!=='duplicate'||elements.length>=100||(e.type==='image'&&elements.filter(o=>o.type==='image').length>=SAMPLE_IMAGES_PER_SLIDE)||typeof newId!=='string'||!/^[a-f0-9]{32}$/.test(newId)||doc.slides.some(s=>s.id===newId||s.elements.some(o=>o.id===newId))||(doc as CanvasDoc&{docId?:string}).docId===newId)return false
  const copy={...e,id:newId,x:safeNumber(e.x+16)?e.x+16:e.x,y:safeNumber(e.y+16)?e.y+16:e.y}
  commit(()=>elements.splice(at+1,0,copy));return true
}
export type CanvasLayerAction='forward'|'backward'|'front'|'back'
// Paint order is the array order, back to front. Do not cross locked, hidden,
// unsupported or ambiguous objects; the sample has no grouped layers.
function layerTarget(doc:CanvasDoc,index:number,id:string,action:CanvasLayerAction):number|null {
  if(!Number.isInteger(index)||!canEditCanvas(doc,index,id,true))return null
  const elements=doc.slides[index].elements
  if(elements.length>100||new Set(elements.map(e=>e.id)).size!==elements.length)return null
  const at=elements.findIndex(e=>e.id===id)
  const target=action==='forward'?at+1:action==='backward'?at-1:action==='front'?elements.length-1:action==='back'?0:-1
  if(target<0||target>=elements.length||target===at)return null
  if(!elements.slice(Math.min(at,target),Math.max(at,target)+1).every(e=>simple(e,true)))return null
  return target
}
export function canLayerCanvas(doc:CanvasDoc,index:number,id:string,action:CanvasLayerAction):boolean{return layerTarget(doc,index,id,action)!==null}
export function layerCanvas(doc:CanvasDoc,index:number,id:string,action:CanvasLayerAction,commit:(change:()=>void)=>void):boolean{
  const target=layerTarget(doc,index,id,action);if(target===null)return false
  const elements=doc.slides[index].elements,at=elements.findIndex(e=>e.id===id)
  commit(()=>{const [element]=elements.splice(at,1);elements.splice(target,0,element)});return true
}
export type CanvasAlignAction='left'|'center'|'right'|'top'|'middle'|'bottom'
// Align the rotated bounding rectangle, not glyph or transparent pixel bounds.
// Oversize objects may extend beyond the opposite edge; never resize them.
function alignmentTarget(doc:CanvasDoc,index:number,id:string,action:CanvasAlignAction):Geometry|null {
  if(!Number.isInteger(index)||!canEditCanvas(doc,index,id,true))return null
  const {width,height}=doc.size,elements=doc.slides[index].elements
  if(!safeNumber(width)||!safeNumber(height)||width<=0||height<=0||elements.length>100||new Set(elements.map(e=>e.id)).size!==elements.length)return null
  const e=elements.find(e=>e.id===id)!
  const rad=(e.rotation??0)*Math.PI/180,c=Math.abs(Math.cos(rad)),s=Math.abs(Math.sin(rad))
  const rw=e.w*c+e.h*s,rh=e.w*s+e.h*c
  let x=e.x,y=e.y
  switch(action){
    case 'left':x=(rw-e.w)/2;break
    case 'center':x=(width-e.w)/2;break
    case 'right':x=width-(rw+e.w)/2;break
    case 'top':y=(rh-e.h)/2;break
    case 'middle':y=(height-e.h)/2;break
    case 'bottom':y=height-(rh+e.h)/2;break
    default:return null
  }
  if(Math.abs(x-e.x)<1e-8)x=e.x
  if(Math.abs(y-e.y)<1e-8)y=e.y
  const next={x,y,w:e.w,h:e.h}
  return box(next)&&(x!==e.x||y!==e.y)?next:null
}
export function canAlignCanvas(doc:CanvasDoc,index:number,id:string,action:CanvasAlignAction):boolean{return alignmentTarget(doc,index,id,action)!==null}
export function alignCanvas(doc:CanvasDoc,index:number,id:string,action:CanvasAlignAction,commit:(change:()=>void)=>void):boolean{
  const next=alignmentTarget(doc,index,id,action);return next!==null&&editCanvas(doc,index,id,next,commit,true)
}
export type CanvasGroupAction=CanvasAlignAction|'distribute-x'|'distribute-y'
// Group alignment uses the union of rotated bounds. Distribution keeps the
// outer objects fixed, uses equal edge gaps, and never creates overlap.
function groupTargets(doc:CanvasDoc,index:number,ids:readonly string[],action:CanvasGroupAction):{e:CanvasElement;x:number;y:number}[]|null {
  const elements=doc.slides[index]?.elements,distribute=action==='distribute-x'||action==='distribute-y'
  if(!Number.isInteger(index)||!elements||elements.length>100||ids.length<(distribute?3:2)||ids.length>100||new Set(ids).size!==ids.length||new Set(elements.map(e=>e.id)).size!==elements.length||!independent(elements)||!ids.every(id=>canEditCanvas(doc,index,id,true)))return null
  const selected=new Set(ids),horizontal=['left','center','right','distribute-x'].includes(action)
  if(!horizontal&&!['top','middle','bottom','distribute-y'].includes(action))return null
  const bounds=elements.filter(e=>selected.has(e.id)).map(e=>{const a=(e.rotation??0)*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a)),w=e.w*c+e.h*s,h=e.w*s+e.h*c;const span=horizontal?w:h,center=horizontal?e.x+e.w/2:e.y+e.h/2;return {e,lo:center-span/2,hi:center+span/2,span}})
  const min=Math.min(...bounds.map(b=>b.lo)),max=Math.max(...bounds.map(b=>b.hi))
  let offsets:{e:CanvasElement;delta:number}[]
  if(distribute){
    bounds.sort((a,b)=>a.lo-b.lo);const first=bounds[0],last=bounds[bounds.length-1],gap=(last.hi-first.lo-bounds.reduce((sum,b)=>sum+b.span,0))/(bounds.length-1)
    if(gap < -1e-8)return null
    let cursor=first.hi+Math.max(0,gap)
    offsets=bounds.map((b,i)=>{if(i===0||i===bounds.length-1)return {e:b.e,delta:0};const delta=cursor-b.lo;cursor+=b.span+Math.max(0,gap);return {e:b.e,delta}})
  }else offsets=bounds.map(b=>({e:b.e,delta:action==='left'||action==='top'?min-b.lo:action==='right'||action==='bottom'?max-b.hi:(min+max-b.lo-b.hi)/2}))
  const next=offsets.filter(o=>Math.abs(o.delta)>=1e-8).map(({e,delta})=>({e,x:e.x+(horizontal?delta:0),y:e.y+(horizontal?0:delta)}))
  return next.length&&next.every(p=>safeNumber(p.x)&&safeNumber(p.y))?next:null
}
export function canGroupCanvas(doc:CanvasDoc,index:number,ids:readonly string[],action:CanvasGroupAction):boolean{return groupTargets(doc,index,ids,action)!==null}
export function groupCanvas(doc:CanvasDoc,index:number,ids:readonly string[],action:CanvasGroupAction,commit:(change:()=>void)=>void):boolean{
  const next=groupTargets(doc,index,ids,action);if(!next)return false
  commit(()=>{for(const {e,x,y} of next)Object.assign(e,{x,y})});return true
}
// Static sample playback: no editor controls, input handlers or active content.
// Render only the same bounded flat sample objects accepted by the editor.
export function renderPlaybackSlide(root:HTMLElement,doc:CanvasDoc,index:number):boolean {
  root.replaceChildren()
  const slide=doc.slides[index],{width,height}=doc.size
  if(!Number.isInteger(index)||!slide||!safeNumber(width)||!safeNumber(height)||width<=0||height<=0||slide.elements.length>100||!independent(slide.elements)||new Set(slide.elements.map(e=>e.id)).size!==slide.elements.length)return false
  const images=slide.elements.filter(e=>e.type==='image')
  if(images.length>SAMPLE_IMAGES_PER_SLIDE||!slide.elements.every(e=>simple(e,true))||!images.every(e=>samplePNGSize(e.src)))return false
  const svg=<K extends keyof SVGElementTagNameMap>(tag:K)=>root.ownerDocument.createElementNS('http://www.w3.org/2000/svg',tag)
  const set=(el:Element,attrs:Record<string,string|number>)=>{for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v))}
  const surface=svg('svg');set(surface,{viewBox:'0 0 '+width+' '+height,width:'100%',height:'100%',role:'img','aria-label':'Playback slide'});surface.style.display='block'
  const bg=svg('rect');set(bg,{width,height,fill:color(slide.background,'#ffffff')});surface.append(bg)
  for(const e of slide.elements){
    const g=svg('g');set(g,{transform:'translate('+e.x+' '+e.y+') rotate('+(e.rotation??0)+' '+e.w/2+' '+e.h/2+')',opacity:safeNumber(e.opacity)?Math.min(1,Math.max(0,e.opacity)):1})
    if(e.type==='image'){const image=svg('image');set(image,{width:e.w,height:e.h,preserveAspectRatio:'xMidYMid meet',href:e.src!});g.append(image)}
    else if(e.type==='shape'){const shape=svg(e.shape==='ellipse'?'ellipse':'rect');if(shape.localName==='ellipse')set(shape,{cx:e.w/2,cy:e.h/2,rx:e.w/2,ry:e.h/2});else set(shape,{width:e.w,height:e.h,rx:safeNumber(e.radius)?Math.max(0,Math.min(e.radius,e.w/2,e.h/2)):0});set(shape,{fill:color(e.fill,'#d9e3ef'),stroke:color(e.stroke,'#000000'),'stroke-width':safeNumber(e.strokeWidth)?Math.max(0,Math.min(32,e.strokeWidth)):0});g.append(shape)}
    else {const label=svg('text'),font=safeNumber(e.fontSize)?Math.max(8,Math.min(96,e.fontSize)):16,anchor=e.align==='center'?'middle':e.align==='right'?'end':'start',x=anchor==='middle'?e.w/2:anchor==='end'?e.w-6:6;set(label,{x,y:Math.min(font,e.h),fill:color(e.color,'#243042'),'font-size':font,'font-weight':safeNumber(e.fontWeight)?Math.max(100,Math.min(900,e.fontWeight)):400,'text-anchor':anchor});for(const [i,line] of (plainText(e.html)??'').slice(0,4096).split('\n').slice(0,128).entries()){const span=svg('tspan');set(span,{x,dy:i?font*(safeNumber(e.lineHeight)?Math.max(1,Math.min(3,e.lineHeight)):1.25):0});span.textContent=line;label.append(span)}g.append(label)}
    surface.append(g)
  }
  root.append(surface);return true
}
export interface CanvasContext<D extends CanvasDoc>{doc:()=>D; index:()=>number; writable:()=>boolean; commit:(change:()=>void)=>void; changed:()=>void}
export interface CanvasLabels{heading:string; approximate:string; unsupported:string; select:string; apply:string; text:string; geometry:string[]; addText?:string; addShape?:string; resize?:string; applyText?:string; inlineText?:string}
export interface CanvasFactory { text:()=>CanvasElement; shape:()=>CanvasElement; objectId?:()=>string; localPNG?:boolean }
export function mountProtectedCanvas<D extends CanvasDoc>(root:HTMLElement,ctx:CanvasContext<D>,labels:CanvasLabels,factory?:CanvasFactory){
  const d=root.ownerDocument,ns='http://www.w3.org/2000/svg'
  const make=<K extends keyof HTMLElementTagNameMap>(tag:K)=>d.createElement(tag)
  const svg=<K extends keyof SVGElementTagNameMap>(tag:K)=>d.createElementNS(ns,tag)
  const set=(el:Element,attrs:Record<string,string|number>)=>{for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v))}
  const heading=make('h2');heading.textContent=labels.heading
  const notice=make('p');notice.textContent=labels.approximate
  const surface=svg('svg');surface.setAttribute('width','100%');surface.setAttribute('role','group');surface.setAttribute('aria-label',labels.heading)
  const select=make('select');select.setAttribute('aria-label',labels.select)
  const fields=['x','y','w','h'] as const
  const inputs=fields.map((_,i)=>{const input=make('input');input.type='number';input.setAttribute('aria-label',labels.geometry[i]??fields[i]);return input})
  const objectTools=!!factory?.objectId
  const localPNG=objectTools&&factory?.localPNG===true
  const imageFile=make('input');imageFile.type='file';imageFile.accept='image/png';imageFile.setAttribute('aria-label','Insert PNG image');imageFile.hidden=true
  const imageButton=make('button');imageButton.type='button';imageButton.textContent='Insert PNG image'
  let imageEpoch=0,imageBusy=false
  const rotation=make('input');rotation.type='number';rotation.min='-360';rotation.max='360';rotation.setAttribute('aria-label','Rotation')
  const duplicate=make('button'),remove=make('button'),confirm=make('button'),cancel=make('button');for(const b of [duplicate,remove,confirm,cancel])b.type='button'
  duplicate.textContent='Duplicate object';remove.textContent='Delete object';confirm.textContent='Confirm object deletion';cancel.textContent='Cancel object deletion'
  const layers:readonly [CanvasLayerAction,string][]=[['forward','Bring forward'],['backward','Send backward'],['front','Bring to front'],['back','Send to back']]
  const layerButtons=layers.map(([action,label])=>{const b=make('button');b.type='button';b.textContent=label;b.addEventListener('click',()=>{if(!objectTools||closed||!ctx.writable()||b.disabled)return;try{if(layerCanvas(ctx.doc(),ctx.index(),selected,action,ctx.commit)){ctx.changed();refresh();return}}catch{}refresh();notice.textContent='Layer change refused'});return {action,b}})
  const alignments:readonly [CanvasAlignAction,string][]=[['left','Align object left'],['center','Align object center'],['right','Align object right'],['top','Align object top'],['middle','Align object middle'],['bottom','Align object bottom']]
  const alignButtons=alignments.map(([action,label])=>{const b=make('button');b.type='button';b.textContent=label;b.addEventListener('click',()=>{if(!objectTools||closed||!ctx.writable()||b.disabled)return;try{if(alignCanvas(ctx.doc(),ctx.index(),selected,action,ctx.commit)){ctx.changed();refresh();return}}catch{}refresh();notice.textContent='Alignment refused'});return {action,b}})
  let groupMode=false
  const groupIds=new Set<string>()
  const multi=make('button');multi.type='button';multi.textContent='Multi-select objects'
  const groupPanel=make('section');groupPanel.setAttribute('aria-label','Multi-object tools');groupPanel.hidden=true
  const groupCount=make('p');groupCount.setAttribute('aria-live','polite')
  const groupChoices=make('div');groupChoices.setAttribute('role','group');groupChoices.setAttribute('aria-label','Select objects')
  const groupActions:readonly [CanvasGroupAction,string][]=[['left','Align selected left'],['center','Align selected center'],['right','Align selected right'],['top','Align selected top'],['middle','Align selected middle'],['bottom','Align selected bottom'],['distribute-x','Distribute horizontally'],['distribute-y','Distribute vertically']]
  const groupButtons=groupActions.map(([action,label])=>{const b=make('button');b.type='button';b.textContent=label;b.addEventListener('click',()=>{if(!groupMode||closed||!ctx.writable()||b.disabled)return;try{if(groupCanvas(ctx.doc(),ctx.index(),[...groupIds],action,ctx.commit)){ctx.changed();refresh();return}}catch{}refresh();notice.textContent='Group operation refused'});return {action,b}})
  groupPanel.append(groupCount,groupChoices,...groupButtons.map(x=>x.b))
  function toggleGroup(id:string){if(!groupMode||closed||!ctx.writable()||!canEditCanvas(ctx.doc(),ctx.index(),id,true))return;if(groupIds.has(id))groupIds.delete(id);else groupIds.add(id);refresh()}
  multi.addEventListener('click',()=>{if(!objectTools||closed||!ctx.writable())return;groupMode=!groupMode;groupIds.clear();if(groupMode&&canEditCanvas(ctx.doc(),ctx.index(),selected,true))groupIds.add(selected);refresh()})
  let pendingDelete:{index:number;slide:string|undefined;id:string;value:string}|undefined
  const text=make('textarea');text.setAttribute('aria-label',labels.text);text.maxLength=4096;text.placeholder='Select a text box on the slide to edit';text.autocomplete='off';text.spellcheck=false
  const geometry=make('button'),applyText=make('button');geometry.type=applyText.type='button';geometry.textContent=labels.apply;applyText.textContent=labels.applyText??(labels.apply+' '+labels.text)
  let selected='',lastIndex=-1,lastSlide:string|undefined,closed=false,lastTap:{id:string;at:number}|undefined
  let activeInline: HTMLTextAreaElement|undefined
  let drag: {id:string; index:number; pointer:number; x:number; y:number; start:Geometry; resize:boolean; node:SVGGElement}|undefined
  const addText=make('button'),addShape=make('button');addText.type=addShape.type='button';addText.textContent=labels.addText??'';addShape.textContent=labels.addShape??''
  const tools=[...(factory&&labels.addText?[addText]:[]),...(factory&&labels.addShape?[addShape]:[]),...(objectTools?[duplicate,remove,confirm,cancel,...layerButtons.map(x=>x.b),...alignButtons.map(x=>x.b),multi]:[]),...(localPNG?[imageButton,imageFile]:[])]
  const point=(event:PointerEvent)=>{const m=surface.getScreenCTM();if(!m)return null;try{const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(m.inverse());return safeNumber(p.x)&&safeNumber(p.y)?p:null}catch{return null}}
  function startDrag(event:PointerEvent,e:CanvasElement,node:SVGGElement,resize:boolean){
    if(groupMode||event.button!==0||drag||!ctx.writable()||!canEditCanvas(ctx.doc(),ctx.index(),e.id,objectTools)||(resize&&!!e.rotation))return
    const p=point(event);if(!p)return;event.preventDefault();event.stopPropagation()
    const changed=selected!==e.id;selected=e.id;if(changed)refreshFields();drag={id:e.id,index:ctx.index(),pointer:event.pointerId,x:p.x,y:p.y,start:{x:e.x,y:e.y,w:e.w,h:e.h},resize,node}
    try{surface.setPointerCapture(event.pointerId)}catch{drag=undefined}
  }
  function cancelDrag(){const old=drag;drag=undefined;if(old&&surface.hasPointerCapture(old.pointer))surface.releasePointerCapture(old.pointer)}
  function refresh(){
    if(closed)return
    activeInline=undefined
    pendingDelete=undefined
    imageEpoch++
    imageBusy=false
    cancelDrag()
    const doc=ctx.doc(),index=ctx.index(),elements=doc.slides[index]?.elements??[]
    if(lastIndex!==index||lastSlide!==doc.slides[index]?.id){groupMode=false;groupIds.clear();selected=elements.find(e=>e.type==='text'&&canEditCanvas(doc,index,e.id,objectTools))?.id??'';lastIndex=index;lastSlide=doc.slides[index]?.id;lastTap=undefined}
    if(objectTools&&selected&&!elements.some(e=>e.id===selected)){selected=elements.find(e=>canEditCanvas(doc,index,e.id,objectTools))?.id??''}
    if(!ctx.writable()){groupMode=false;groupIds.clear()}
    for(const id of groupIds)if(!canEditCanvas(doc,index,id,true))groupIds.delete(id)
    const width=doc.size.width,height=doc.size.height
    surface.replaceChildren();select.replaceChildren();notice.textContent=labels.approximate
    if(!safeNumber(width)||!safeNumber(height)||width<=0||height<=0||elements.length>1000){notice.textContent=labels.unsupported;selected=''}
    else{
      set(surface,{viewBox:'0 0 '+width+' '+height,height:Math.min(500,Math.max(120,500*height/width))});const bg=svg('rect');set(bg,{width,height,fill:color(doc.slides[index]?.background,'#ffffff')});surface.append(bg)
      let mediaBudget=MAX_PNG_URI*4, mediaCount=0
      for(const e of elements){if(e.hidden||!box(e))continue
        const option=make('option');option.value=e.id;option.textContent=e.type+' — '+e.id;select.append(option)
        const g=svg('g');const turn=safeNumber(e.rotation)?e.rotation:0;set(g,{transform:'translate('+e.x+' '+e.y+') rotate('+turn+' '+e.w/2+' '+e.h/2+')',opacity:safeNumber(e.opacity)?Math.min(1,Math.max(0,e.opacity)):1});const supported=simple(e,objectTools)
        const image=e.type==='image'&&mediaCount<4&&!Object.hasOwn(e,'crop')?embeddedPNG(doc.assets,e.src):null
        const showImage=!!image&&mediaCount<4&&image.length<=mediaBudget&&(!Object.hasOwn(e,'crop'))
        if(showImage){mediaBudget-=image!.length;mediaCount++}
        const r=svg(e.shape==='ellipse'&&supported?'ellipse':'rect');if(r.localName==='ellipse')set(r,{cx:e.w/2,cy:e.h/2,rx:e.w/2,ry:e.h/2});else set(r,{width:e.w,height:e.h})
        set(r,{fill:supported&&e.type==='shape'?color(e.fill,'#d9e3ef'):'#f0f2f5',stroke:(groupMode?groupIds.has(e.id):e.id===selected)?'#1769aa':color(e.stroke,'#8b96a5'),'stroke-width':(groupMode?groupIds.has(e.id):e.id===selected)?2:safeNumber(e.strokeWidth)?Math.max(0,Math.min(32,e.strokeWidth)):2});if(r.localName==='rect'&&safeNumber(e.radius))set(r,{rx:Math.max(0,Math.min(e.radius,e.w/2,e.h/2))});g.append(r)
        if(showImage){const imageNode=svg('image');set(imageNode,{width:e.w,height:e.h,preserveAspectRatio:e.fit==='fill'?'none':e.fit==='cover'?'xMidYMid slice':'xMidYMid meet',href:image!});g.append(imageNode)}
        if(!showImage){const label=svg('text');const font=safeNumber(e.fontSize)?Math.max(8,Math.min(96,e.fontSize)):16;const anchor=e.align==='center'?'middle':e.align==='right'?'end':'start';const x=anchor==='middle'?e.w/2:anchor==='end'?e.w-6:6;set(label,{x,y:Math.min(font,e.h),fill:color(e.color,'#243042'),'font-size':font,'font-weight':safeNumber(e.fontWeight)?Math.max(100,Math.min(900,e.fontWeight)):400,'text-anchor':anchor});const lines=(supported&&e.type==='text'?plainText(e.html)??'':supported?'':labels.unsupported+' '+e.type).slice(0,4096).split('\n').slice(0,128);for(const [i,line] of lines.entries()){const span=svg('tspan');set(span,{x,dy:i?font*(safeNumber(e.lineHeight)?Math.max(1,Math.min(3,e.lineHeight)):1.25):0});span.textContent=line;label.append(span)}g.append(label)}
        g.setAttribute('data-object-id',e.id);g.setAttribute('role','button');g.setAttribute('tabindex','0');g.setAttribute('aria-label',e.type==='text'?'Text box: '+(plainText(e.html)??'').slice(0,80):e.type==='image'?'Image':'Shape');
        g.addEventListener('click',()=>{if(groupMode){if(surface.contains(g))toggleGroup(e.id);return}if(selected!==e.id){selected=e.id;refresh()}});g.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();if(groupMode){if(surface.contains(g))toggleGroup(e.id);return}selected=e.id;refresh();if(e.type==='text'&&!text.disabled)focusText()}});g.addEventListener('dblclick',()=>{if(groupMode)return;selected=e.id;refresh();if(e.type==='text'&&!text.disabled)focusText()});g.addEventListener('pointerdown',event=>startDrag(event,e,g,false));
        if(!groupMode&&e.id===selected&&ctx.writable()&&canEditCanvas(doc,index,e.id,objectTools)&&!e.rotation){const handle=svg('rect');set(handle,{x:e.w-8,y:e.h-8,width:16,height:16,fill:'#1769aa'});handle.setAttribute('aria-label',labels.resize??'Resize');handle.addEventListener('pointerdown',event=>startDrag(event,e,g,true));g.append(handle)}surface.append(g)
      }
    }
    refreshFields()
  }
  function refreshFields(){
    const doc=ctx.doc(),index=ctx.index(),elements=doc.slides[index]?.elements??[];
    const e=elements.find(e=>e.id===selected);select.value=selected
    const enabled=!groupMode&&!!e&&ctx.writable()&&canEditCanvas(doc,index,selected,objectTools)
    const canAdd=!groupMode&&ctx.writable()&&elements.length<1000&&independent(elements)
    for(const tool of [addText,addShape])tool.disabled=!canAdd||(objectTools&&elements.length>=100)
    if(objectTools){duplicate.disabled=!enabled||elements.length>=100||(e?.type==='image'&&elements.filter(o=>o.type==='image').length>=SAMPLE_IMAGES_PER_SLIDE);remove.disabled=!enabled;confirm.hidden=cancel.hidden=!pendingDelete;confirm.disabled=cancel.disabled=!pendingDelete||!enabled;rotation.disabled=!enabled;rotation.value=e?String(e.rotation??0):''}
    if(objectTools)for(const {action,b} of layerButtons)b.disabled=!enabled||!canLayerCanvas(doc,index,selected,action)
    if(objectTools)for(const {action,b} of alignButtons)b.disabled=!enabled||!canAlignCanvas(doc,index,selected,action)
    if(objectTools){
      multi.disabled=!ctx.writable();multi.setAttribute('aria-pressed',String(groupMode));groupPanel.hidden=!groupMode;select.disabled=groupMode
      groupCount.textContent=groupIds.size+' selected · choose two to align, three to distribute';groupChoices.replaceChildren()
      if(groupMode)for(const [i,o] of elements.entries()){if(!canEditCanvas(doc,index,o.id,true))continue;const b=make('button');b.type='button';b.textContent='Object '+(i+1)+': '+o.type;b.setAttribute('aria-pressed',String(groupIds.has(o.id)));b.addEventListener('click',()=>{if(groupChoices.contains(b))toggleGroup(o.id)});groupChoices.append(b)}
      for(const {action,b} of groupButtons)b.disabled=!groupMode||!ctx.writable()||!canGroupCanvas(doc,index,[...groupIds],action)
    }
    imageButton.disabled=imageFile.disabled=!localPNG||!canAdd||imageBusy||elements.length>=100||elements.filter(o=>o.type==='image').length>=SAMPLE_IMAGES_PER_SLIDE
    inputs.forEach((input,i)=>{input.value=e?String(e[fields[i]]):'';input.disabled=!enabled});geometry.disabled=!enabled
    const value=e?.type==='text'?plainText(e.html)??'':'';if(text.value!==value)text.value=value;text.disabled=applyText.disabled=!enabled||e?.type!=='text'
  }
  // Opt-in preview only: a plain native textarea, not editable document HTML.
  // Commit each accepted input immediately; no pending draft can be lost by
  // save or navigation. Keep the node stable while typing to preserve caret.
  function focusText(){
    if(!labels.inlineText){text.focus();text.select();return}
    const index=ctx.index(),id=selected,e=ctx.doc().slides[index]?.elements.find(e=>e.id===id)
    if(groupMode||closed||!ctx.writable()||!e||e.type!=='text'||!canEditCanvas(ctx.doc(),index,id,objectTools))return
    const g=Array.from(surface.querySelectorAll('g')).find(n=>n.getAttribute('data-object-id')===id)
    if(!g)return
    const frame=svg('foreignObject');set(frame,{x:0,y:0,width:e.w,height:e.h})
    const field=make('textarea');field.setAttribute('aria-label',labels.inlineText);field.maxLength=4096;field.autocomplete='off';field.spellcheck=false;field.value=plainText(e.html)??''
    Object.assign(field.style,{width:'100%',height:'100%',boxSizing:'border-box',margin:'0',padding:'2px 5px',resize:'none',background:'#fff',border:'2px solid #1769aa',color:color(e.color,'#243042'),fontSize:Math.max(8,Math.min(96,safeNumber(e.fontSize)?e.fontSize:16))+'px',fontFamily:'system-ui,sans-serif',textAlign:e.align==='center'||e.align==='right'?e.align:'left'})
    const owns=()=>!closed&&activeInline===field&&ctx.index()===index&&selected===id&&ctx.writable()&&canEditCanvas(ctx.doc(),index,id,objectTools)
    function finish(){if(activeInline!==field)return;activeInline=undefined;refresh()}
    for(const name of ['pointerdown','pointerup','click','dblclick'] as const)field.addEventListener(name,event=>event.stopPropagation())
    field.addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape'||(event.key==='Enter'&&(event.ctrlKey||event.metaKey))){event.preventDefault();finish();Array.from(surface.querySelectorAll('g')).find(n=>n.getAttribute('data-object-id')===id)?.focus()}})
    field.addEventListener('blur',finish)
    field.addEventListener('input',()=>{
      if(!owns()){finish();return}
      const before=ctx.doc().slides[index].elements.find(e=>e.id===id)
      if(before&&plainText(before.html)===field.value)return
      try{if(!editCanvas(ctx.doc(),index,id,{text:field.value},ctx.commit,objectTools))throw Error('invalid text');ctx.changed();if(!owns())return;refreshFields();g.setAttribute('aria-label','Text box: '+field.value.slice(0,80))}
      catch{if(owns()){const current=ctx.doc().slides[index].elements.find(e=>e.id===id);field.value=plainText(current?.html)??'';refreshFields();notice.textContent='Text edit refused: content or sample limit'}}
    })
    activeInline=field;frame.append(field);g.append(frame);field.focus();field.select()
  }
  function apply(p:Geometry|{text:string}|{rotation:number}){if(groupMode||closed||!ctx.writable())return false;try{if(editCanvas(ctx.doc(),ctx.index(),selected,p,ctx.commit,objectTools)){ctx.changed();refresh();return true}}catch{notice.textContent='Edit refused: invalid content or sample limit'}return false}
  function objectAction(action:'duplicate'|'delete'){
    if(groupMode||!objectTools||closed||!ctx.writable())return
    const id=selected,newId=action==='duplicate'?factory?.objectId?.():undefined
    try{if(changeCanvasObject(ctx.doc(),ctx.index(),id,action,newId,ctx.commit)){selected=action==='duplicate'?newId!:'';ctx.changed();refresh();return}}catch{}
    refresh();notice.textContent='Object operation refused: invalid selection or sample limit'
  }
  duplicate.addEventListener('click',()=>objectAction('duplicate'))
  remove.addEventListener('click',()=>{if(groupMode||!objectTools||closed||!ctx.writable()||!canEditCanvas(ctx.doc(),ctx.index(),selected,true))return;const slide=ctx.doc().slides[ctx.index()];pendingDelete={index:ctx.index(),slide:slide.id,id:selected,value:JSON.stringify(slide.elements.find(e=>e.id===selected))};refreshFields()})
  cancel.addEventListener('click',()=>{pendingDelete=undefined;refreshFields()})
  confirm.addEventListener('click',()=>{const p=pendingDelete;pendingDelete=undefined;const slide=ctx.doc().slides[ctx.index()];if(p&&ctx.writable()&&p.index===ctx.index()&&p.slide===slide?.id&&p.id===selected&&p.value===JSON.stringify(slide.elements.find(e=>e.id===selected)))objectAction('delete');else refreshFields()})
  rotation.addEventListener('change',()=>{if(!objectTools||rotation.disabled)return;if(!rotation.value.trim()||!apply({rotation:Number(rotation.value)})){refreshFields();notice.textContent='Rotation refused: enter degrees from -360 to 360'}})
  select.addEventListener('change',()=>{if(groupMode)return;selected=select.value;refresh()});geometry.addEventListener('click',()=>{if(inputs.some(i=>!i.value.trim())||!apply({x:Number(inputs[0].value),y:Number(inputs[1].value),w:Number(inputs[2].value),h:Number(inputs[3].value)})){refreshFields();notice.textContent='Geometry refused: enter valid coordinates and positive dimensions'}});function applyTextValue(){if(text.disabled)return;const e=ctx.doc().slides[ctx.index()]?.elements.find(e=>e.id===selected);if(e&&plainText(e.html)===text.value)return;if(!apply({text:text.value})){refreshFields();notice.textContent='Text edit refused: content or sample limit'}}
  text.addEventListener('input',applyTextValue);applyText.addEventListener('click',applyTextValue)
  const add=(create:()=>CanvasElement)=>{if(groupMode||closed||!ctx.writable())return;const e=create();try{if(insertCanvas(ctx.doc(),ctx.index(),e,ctx.commit)){selected=e.id;ctx.changed();refresh();if(e.type==='text'){text.focus();text.select()}}}catch{notice.textContent='Cannot add object: sample limit reached'}}
  imageButton.addEventListener('click',()=>{if(!closed&&!imageButton.disabled&&ctx.writable())imageFile.click()})
  imageFile.addEventListener('change',()=>{void (async()=>{
    const file=imageFile.files?.[0];imageFile.value='';if(!file||!localPNG||closed||imageBusy||!ctx.writable()||imageButton.disabled)return
    const index=ctx.index(),slide=ctx.doc().slides[index],epoch=++imageEpoch;imageBusy=true;refreshFields()
    const owns=()=>!closed&&ctx.writable()&&imageEpoch===epoch&&ctx.index()===index&&ctx.doc().slides[index]===slide
    try{
      if(file.size<57||file.size>SAMPLE_PNG_BYTES)throw Error('size')
      const bytes=new Uint8Array(await file.arrayBuffer());if(!owns())return
      let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
      const src='data:image/png;base64,'+btoa(raw),size=samplePNGSize(src);if(!size)throw Error('PNG profile')
      const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));try{if(bitmap.width!==size.width||bitmap.height!==size.height)throw Error('decoded dimensions')}finally{bitmap.close()}
      if(!owns())return
      const id=factory?.objectId?.();if(!id||!slide||!independent(slide.elements)||slide.elements.length>=100||slide.elements.filter(o=>o.type==='image').length>=SAMPLE_IMAGES_PER_SLIDE)throw Error('capacity')
      const scale=Math.min(1,480/size.width,300/size.height),e:CanvasElement={id,type:'image',x:80,y:80,w:Math.max(1,size.width*scale),h:Math.max(1,size.height*scale),src,fit:'contain'}
      ctx.commit(()=>slide.elements.push(e));selected=id;ctx.changed();refresh()
    }catch{if(!closed&&imageEpoch===epoch&&ctx.index()===index){refresh();notice.textContent='Image refused: choose a supported PNG, at most 256 KiB and 2048 × 2048, within sample limits'}}
    finally{if(!closed&&imageEpoch===epoch){imageBusy=false;refreshFields()}}
  })()})
  addText.addEventListener('click',()=>{if(factory)add(factory.text)});addShape.addEventListener('click',()=>{if(factory)add(factory.shape)})
  surface.addEventListener('pointermove',event=>{const a=drag;if(!a||a.pointer!==event.pointerId)return;const p=point(event);if(!p)return;const next=dragGeometry(a.start,p.x-a.x,p.y-a.y,a.resize);if(next&&!a.resize)a.node.setAttribute('transform','translate('+next.x+' '+next.y+') rotate('+(ctx.doc().slides[a.index]?.elements.find(e=>e.id===a.id)?.rotation??0)+' '+next.w/2+' '+next.h/2+')')})
  surface.addEventListener('pointerup',event=>{const a=drag;if(!a||a.pointer!==event.pointerId)return;const p=point(event);cancelDrag();if(p&&a.index===ctx.index()&&a.id===selected&&ctx.writable()){const next=dragGeometry(a.start,p.x-a.x,p.y-a.y,a.resize);if(!next||!fields.some(k=>next[k]!==a.start[k])){const now=Date.now(),double=lastTap?.id===a.id&&now-lastTap.at<450;lastTap={id:a.id,at:now};refresh();if(double&&!text.disabled){focusText();lastTap=undefined}}else{lastTap=undefined;if(!apply(next))refresh()}}else refresh()})
  surface.addEventListener('pointercancel',()=>{cancelDrag();refresh()});surface.addEventListener('lostpointercapture',()=>{if(drag){drag=undefined;refresh()}})
  root.replaceChildren(heading,notice,...tools,surface,select,...inputs,...(objectTools?[rotation]:[]),geometry,text,applyText,...(objectTools?[groupPanel]:[]));refresh()
  return {refresh,close(){closed=true;groupIds.clear();groupMode=false;imageEpoch++;imageBusy=false;activeInline=undefined;cancelDrag();root.replaceChildren()}}
}
