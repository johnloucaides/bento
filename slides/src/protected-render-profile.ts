// Construct a fresh, narrow renderer input. Never pass the original document,
// arbitrary CSS, author URLs, assets, or active element types to renderSlide.
import { embeddedPNG, MAX_PNG_URI } from './protected-canvas-media'
const rec = (v:unknown):v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v)
const num = (v:unknown,min:number,max:number,fallback:number) => typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:fallback
const paint = (v:unknown,fallback:string) => typeof v==='string'&&(/^#[0-9a-f]{6}$/i.test(v)||v==='transparent')?v:fallback
const choice = <T extends string>(v:unknown,values:readonly T[],fallback:T):T => values.includes(v as T)?v as T:fallback
// Strict inline profile: no attributes, URLs, dynamic field padding or math
// parser inputs. Only balanced b/i/u and line breaks plus known entities.
export function safeInline(v:unknown):string|null {
  if(typeof v!=='string'||v.length>16384||v.includes('$')||v.includes('{{'))return null
  const tokens=v.match(/<\/?(?:b|i|u)>|<br\s*\/?>|&(?:amp|lt|gt|quot|#39);|[^<>&]+/gi)??[]
  if(tokens.join('')!==v)return null
  const stack:string[]=[]
  for(const token of tokens){const t=token.toLowerCase();if(/^<(b|i|u)>$/.test(t)){stack.push(t[1]);if(stack.length>16)return null}else if(/^<\/(b|i|u)>$/.test(t)&&stack.pop()!==t[2])return null}
  return stack.length?null:v
}
export function presentationIndices(doc:unknown):number[] {
  if(!rec(doc)||!Array.isArray(doc.slides)||doc.slides.length>10000)return []
  return doc.slides.flatMap((s,i)=>rec(s)&&!s.hidden&&!s.stateOf?[i]:[])
}
export function projectPresentation(doc:unknown,index:number) {
  if(!rec(doc)||!rec(doc.size)||!Array.isArray(doc.slides)||!Number.isInteger(index)||index<0||index>=doc.slides.length||doc.slides.length>10000)throw Error('unsupported presentation')
  const width=num(doc.size.width,1,8192,0),height=num(doc.size.height,1,8192,0),slide=doc.slides[index]
  if(!width||!height||!rec(slide)||slide.hidden||slide.stateOf||!Array.isArray(slide.elements)||slide.elements.length>1000)throw Error('unsupported slide')
  const assets=rec(doc.assets)?doc.assets as Record<string,string>:undefined
  const elements:Record<string,unknown>[]=[];let omitted=0,images=0,budget=4*MAX_PNG_URI,textBudget=256*1024
  for(const [i,e] of slide.elements.entries()){
    if(!rec(e)){omitted++;continue}
    if(e.hidden)continue
    // Do not accidentally reveal content inside a hidden/clipped parent or
    // alternate hover/reveal state. Omit rather than flatten these elements.
    if(e.parentId||e.showOnHover||slide.hover||rec(e.fx)&&!!e.fx.step){omitted++;continue}
    const w=num(e.w,1,100000,0),h=num(e.h,1,100000,0),x=num(e.x,-100000,100000,NaN),y=num(e.y,-100000,100000,NaN)
    if(!w||!h||!Number.isFinite(x)||!Number.isFinite(y)){omitted++;continue}
    const frame={id:'preview-'+i,x,y,w,h,rotation:num(e.rotation,-3600,3600,0),opacity:num(e.opacity,0,1,1),...(e.flipX===true?{flipX:true}:{}),...(e.flipY===true?{flipY:true}:{})}
    if(e.type==='text'){
      const html=safeInline(e.html)
      if(html===null||html.length>textBudget){omitted++;continue}textBudget-=html.length
      elements.push({...frame,type:'text',html,fontSize:num(e.fontSize,1,512,32),fontFamily:choice(e.fontFamily,['Arial','Georgia','Verdana','Tahoma','serif','sans-serif','monospace'],'sans-serif'),fontWeight:num(e.fontWeight,100,900,400),color:paint(e.color,'#1e2a3a'),align:choice(e.align,['left','center','right'],'left'),valign:choice(e.valign,['top','middle','bottom'],'top'),lineHeight:num(e.lineHeight,0.5,4,1.25),letterSpacing:num(e.letterSpacing,-10,100,0)});continue
    }
    if(e.type==='shape'&&(e.shape==='rect'||e.shape==='ellipse'||e.shape==='triangle')){elements.push({...frame,type:'shape',shape:e.shape,fill:e.fillHidden?'transparent':paint(e.fill,'transparent'),stroke:e.strokeHidden?'transparent':paint(e.stroke,'transparent'),strokeWidth:num(e.strokeWidth,0,256,0),radius:num(e.radius,0,Math.min(w,h)/2,0)});continue}
    if(e.type==='image'&&images<4&&!e.crop){const src=embeddedPNG(assets,e.src);if(src&&src.length<=budget){images++;budget-=src.length;elements.push({...frame,type:'image',src,fit:choice(e.fit,['contain','cover','fill'],'contain'),radius:num(e.radius,0,Math.min(w,h)/2,0)});continue}}
    omitted++
  }
  return {size:{width,height},background:paint(slide.background,'#ffffff'),elements,omitted}
}
