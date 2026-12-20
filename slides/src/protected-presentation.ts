// Opt-in same-compartment presentation. This is not the ordinary present.ts
// path: no popups, media playback, link navigation, export or fullscreen API.
import { newDoc, emptySlide, type BentoDoc, type SlideElement } from './model'
import { renderSlide } from './render'
import { presentationIndices, projectPresentation } from './protected-render-profile'

export interface PresentationLabels {
  start:string; stop:string; previous:string; next:string
  restricted:string; omitted:string; unavailable:string
}
export function renderProtectedPresentation(doc:BentoDoc,index:number) {
  const p=projectPresentation(doc,index)
  // Only the fresh allowlisted projection reaches the existing renderer.
  // No author assets, metadata, theme, links, dynamic fields or other slides.
  const projected=newDoc()
  projected.size=p.size
  const slide=emptySlide({background:p.background,elements:p.elements as unknown as SlideElement[]})
  projected.slides=[slide]
  const surface=renderSlide(slide,projected,{hidePlaceholders:true,svgAsImage:true,liveMedia:false})
  surface.style.position='relative'
  surface.style.overflow='hidden'
  surface.style.pointerEvents='none'
  for(const node of Array.from(surface.children)){
    (node as HTMLElement).style.position='absolute'
    ;(node as HTMLElement).style.boxSizing='border-box'
  }
  return {surface,size:p.size,omitted:p.omitted}
}
export function mountProtectedPresentation(root:HTMLElement, source:()=>BentoDoc, current:()=>number, labels:PresentationLabels, onActive:(active:boolean)=>void=()=>{}){
  const d=root.ownerDocument
  const make=<K extends keyof HTMLElementTagNameMap>(tag:K)=>d.createElement(tag)
  const button=(label:string)=>{const b=make('button');b.type='button';b.textContent=label;return b}
  const start=button(labels.start),stop=button(labels.stop),previous=button(labels.previous),next=button(labels.next)
  const panel=make('section'),status=make('p'),stage=make('div')
  status.setAttribute('role','status');stage.style.overflow='hidden'
  panel.append(stop,previous,next,status,stage);panel.hidden=true
  let active=false,closed=false,index=0
  function render(){
    if(!active||closed)return
    stage.replaceChildren()
    const indices=presentationIndices(source()),at=indices.indexOf(index)
    previous.disabled=at<=0;next.disabled=at<0||at>=indices.length-1
    try{
      if(at<0)throw Error('slide unavailable')
      const p=renderProtectedPresentation(source(),index)
      const scale=Math.min(1,Math.max(1,root.clientWidth||960)/p.size.width,540/p.size.height)
      p.surface.style.transformOrigin='top left';p.surface.style.transform='scale('+scale+')'
      stage.style.width=p.size.width*scale+'px';stage.style.height=p.size.height*scale+'px'
      stage.append(p.surface)
      status.textContent=labels.restricted+' — '+(at+1)+' / '+indices.length+(p.omitted?' — '+labels.omitted+' '+p.omitted:'')
    }catch{status.textContent=labels.unavailable}
  }
  function finish(){if(!active)return;active=false;stage.replaceChildren();status.textContent='';panel.hidden=true;start.hidden=false;onActive(false)}
  function move(delta:number){if(!active||closed)return;const indices=presentationIndices(source()),at=indices.indexOf(index);if(at<0)return;const nextIndex=indices[at+delta];if(nextIndex!==undefined){index=nextIndex;render()}}
  start.addEventListener('click',()=>{if(closed||active)return;const indices=presentationIndices(source());index=indices.find(i=>i>=current())??indices[0]??-1;active=true;start.hidden=true;panel.hidden=false;onActive(true);render()})
  stop.addEventListener('click',finish);previous.addEventListener('click',()=>move(-1));next.addEventListener('click',()=>move(1))
  root.replaceChildren(start,panel)
  // Outer editor navigation or permission changes end the presentation.
  return {refresh:finish,close(){finish();closed=true;root.replaceChildren()}}
}
