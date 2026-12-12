// Restricted graphical slice: no HTML interpretation, asset fetches or legacy
// editor imports. Approximate visualization, NOT presentation fidelity.
export interface CanvasElement {
  id: string; type: string; x: number; y: number; w: number; h: number
  rotation?: number; opacity?: number; hidden?: boolean; locked?: boolean
  shape?: string; fill?: string; html?: string; color?: string; fontSize?: number
}
export interface CanvasDoc { size: { width:number; height:number }; slides: { elements:CanvasElement[] }[] }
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
const basic=new Set('id type x y w h rotation opacity locked hidden shape fill stroke strokeWidth radius html color fontSize fontFamily fontWeight align valign lineHeight'.split(' '))
function simple(e:CanvasElement){return !e.hidden&&!e.locked&&box(e)&&(!e.rotation)&&Object.keys(e).every(k=>basic.has(k))&&((e.type==='shape'&&(e.shape==='rect'||e.shape==='ellipse'))||(e.type==='text'&&plainText(e.html)!==null))}
// Conservative: do not alter linked/grouped/derived layouts. Unknown element
// properties on the selected item, or dependencies anywhere on the slide,
// disable editing. Unsupported content remains in the original model.
export function canEditCanvas(doc:CanvasDoc,index:number,id:string):boolean {
  const elements=doc.slides[index]?.elements
  if(!elements||elements.length>1000||elements.some(e=>['from','to','parentId','layout','component','groupId','sizing','morphId','link'].some(k=>Object.hasOwn(e,k))))return false
  const matches=elements.filter(e=>e.id===id)
  return matches.length===1&&simple(matches[0])
}
export function editCanvas(doc:CanvasDoc,index:number,id:string,patch:Geometry|{text:string},commit:(change:()=>void)=>void):boolean {
  if(!canEditCanvas(doc,index,id))return false
  const e=doc.slides[index].elements.find(e=>e.id===id)!
  if('text' in patch){if(e.type!=='text'||typeof patch.text!=='string'||patch.text.length>4096)return false;const html=escaped(patch.text);commit(()=>{e.html=html});return true}
  if(!box(patch))return false
  const {x,y,w,h}=patch;commit(()=>{Object.assign(e,{x,y,w,h})});return true
}
export interface CanvasContext<D extends CanvasDoc>{doc:()=>D; index:()=>number; writable:()=>boolean; commit:(change:()=>void)=>void; changed:()=>void}
export interface CanvasLabels{heading:string; approximate:string; unsupported:string; select:string; apply:string; text:string; geometry:string[]}
export function mountProtectedCanvas<D extends CanvasDoc>(root:HTMLElement,ctx:CanvasContext<D>,labels:CanvasLabels){
  const d=root.ownerDocument,ns='http://www.w3.org/2000/svg'
  const make=<K extends keyof HTMLElementTagNameMap>(tag:K)=>d.createElement(tag)
  const svg=<K extends keyof SVGElementTagNameMap>(tag:K)=>d.createElementNS(ns,tag)
  const set=(el:Element,attrs:Record<string,string|number>)=>{for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v))}
  const heading=make('h2');heading.textContent=labels.heading
  const notice=make('p');notice.textContent=labels.approximate
  const surface=svg('svg');surface.setAttribute('width','100%');surface.setAttribute('role','img');surface.setAttribute('aria-label',labels.heading)
  const select=make('select');select.setAttribute('aria-label',labels.select)
  const fields=['x','y','w','h'] as const
  const inputs=fields.map((_,i)=>{const input=make('input');input.type='number';input.setAttribute('aria-label',labels.geometry[i]??fields[i]);return input})
  const text=make('textarea');text.setAttribute('aria-label',labels.text);text.maxLength=4096;text.autocomplete='off';text.spellcheck=false
  const geometry=make('button'),applyText=make('button');geometry.type=applyText.type='button';geometry.textContent=labels.apply;applyText.textContent=labels.apply+' '+labels.text
  let selected='',lastIndex=-1,closed=false
  function refresh(){
    if(closed)return
    const doc=ctx.doc(),index=ctx.index(),elements=doc.slides[index]?.elements??[]
    if(lastIndex!==index){selected='';lastIndex=index}
    const width=doc.size.width,height=doc.size.height
    surface.replaceChildren();select.replaceChildren();notice.textContent=labels.approximate
    if(!safeNumber(width)||!safeNumber(height)||width<=0||height<=0||elements.length>1000){notice.textContent=labels.unsupported;selected=''}
    else{
      set(surface,{viewBox:'0 0 '+width+' '+height,height:Math.min(500,Math.max(120,500*height/width))});const bg=svg('rect');set(bg,{width,height,fill:'#ffffff'});surface.append(bg)
      for(const e of elements){if(e.hidden||!box(e))continue
        const option=make('option');option.value=e.id;option.textContent=e.type+' — '+e.id;select.append(option)
        const g=svg('g');set(g,{transform:'translate('+e.x+' '+e.y+')'});const supported=simple(e)
        const r=svg(e.shape==='ellipse'&&supported?'ellipse':'rect');if(r.tagName==='ellipse')set(r,{cx:e.w/2,cy:e.h/2,rx:e.w/2,ry:e.h/2});else set(r,{width:e.w,height:e.h})
        set(r,{fill:supported&&e.type==='shape'?color(e.fill,'#d9e3ef'):'#f0f2f5',stroke:e.id===selected?'#1769aa':'#8b96a5','stroke-width':2});g.append(r)
        const label=svg('text');set(label,{x:6,y:Math.min(22,e.h),fill:color(e.color,'#243042'),'font-size':safeNumber(e.fontSize)?Math.max(8,Math.min(48,e.fontSize)):16});label.textContent=(supported&&e.type==='text'?plainText(e.html)??'':supported?'':labels.unsupported+' '+e.type).slice(0,256);g.append(label)
        g.addEventListener('click',()=>{selected=e.id;refresh()});surface.append(g)
      }
    }
    const e=elements.find(e=>e.id===selected);select.value=selected
    const enabled=!!e&&ctx.writable()&&canEditCanvas(doc,index,selected)
    inputs.forEach((input,i)=>{input.value=e?String(e[fields[i]]):'';input.disabled=!enabled});geometry.disabled=!enabled
    text.value=e?.type==='text'?plainText(e.html)??'':'';text.disabled=applyText.disabled=!enabled||e?.type!=='text'
  }
  function apply(p:Geometry|{text:string}){if(!closed&&ctx.writable()&&editCanvas(ctx.doc(),ctx.index(),selected,p,ctx.commit)){ctx.changed();refresh()}}
  select.addEventListener('change',()=>{selected=select.value;refresh()});geometry.addEventListener('click',()=>{if(inputs.some(i=>!i.value.trim()))return;apply({x:Number(inputs[0].value),y:Number(inputs[1].value),w:Number(inputs[2].value),h:Number(inputs[3].value)})});applyText.addEventListener('click',()=>apply({text:text.value}))
  root.replaceChildren(heading,notice,surface,select,...inputs,geometry,text,applyText);refresh()
  return {refresh,close(){closed=true;root.replaceChildren()}}
}
