// Preview-only layout: move existing controls, never replace their handlers.
import {decorateTool,setIcon,iconLabel,type OfficeIcon} from './office-icons.ts';
import type {SlideAction,SlideControls} from '../../slides/src/protected-editor.ts';
import {embeddedPNG} from '../../slides/src/protected-canvas-media.ts';
import {plainText,type CanvasElement} from '../../slides/src/protected-canvas.ts';
const make=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
const group=(label:string,nodes:Element[])=>{const g=make('div','office-toolgroup');const controls=make('div','office-controls');controls.append(...nodes);g.append(controls,make('small','office-group-label',label));return g;};
// Keep the model's existing select and its validated change handler. Buttons
// reflect the model's actual state, not their own independent formatting state.
function choices(bar:HTMLElement,field:HTMLSelectElement,options:readonly [string,OfficeIcon,string][],hideSelect=false){
 const row=make('div','office-choice-tools');row.setAttribute('role','group');row.setAttribute('aria-label',field.getAttribute('aria-label')??'Formatting');
 const controls=options.map(([value,icon,label])=>{const b=make('button');b.type='button';setIcon(b,icon,label,true);b.onmousedown=e=>e.preventDefault();b.onpointerdown=()=>{field.dispatchEvent(new Event('pointerdown'));};b.onclick=()=>{if(field.disabled)return;field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));sync();};row.append(b);return {b,value};});
 function sync(){for(const {b,value} of controls){b.disabled=field.disabled;b.setAttribute('aria-pressed',String(field.value===value||hideSelect&&value==='left'&&field.value===''));}}
 bar.addEventListener('forge-format-state',sync);sync();if(hideSelect){field.hidden=true;row.append(field);}return row;
}
function labeledControl(node:Element,icon:OfficeIcon,label:string){const wrap=make('label','office-select-icon');iconLabel(wrap,icon,label);wrap.append(node);return wrap;}
export function arrangeDocument(root:HTMLElement){
 const bar=root.querySelector('header');if(!bar)return;
 const remaining=new Set(Array.from(bar.children));
 const take=(...names:string[])=>{const found:Element[]=[];for(const name of names){const n=[...remaining].find(e=>e.getAttribute('aria-label')===name||e.textContent===name||(e.tagName==='DETAILS'&&e.querySelector('summary')?.textContent===name));if(n){found.push(n);remaining.delete(n);}}return found;};
 const top=make('div','office-editor-top');const title=take('Document title');const file=take('Save revision','Close');top.append(...title,...file);
 const ribbon=make('div','office-ribbon');ribbon.setAttribute('aria-label','Document formatting tools');
 const history=group('History',take('Undo','Redo','Select all document text'));
 const font=take('Font','Size');const marks=take('Bold','Italic','Underline','Strike','Code','Clear text formatting');
 const color=take('Text color','Highlight');
 const fontGroup=group('Font',[...font,...marks,...color.map((n,i)=>labeledControl(n,i?'highlight':'color',i?'Highlight':'Text color'))]);
 const style=take('Paragraph style')[0] as HTMLSelectElement|undefined;const align=take('Align')[0] as HTMLSelectElement|undefined;
 const paragraph:Element[]=[];if(style){paragraph.push(style,choices(bar,style,[['ul','bullets','Bulleted list'],['ol','numbers','Numbered list']]));}
 if(align)paragraph.push(choices(bar,align,[['left','left','Align left'],['center','center','Align center'],['right','right','Align right'],['justify','justify','Justify']],true));
 const line=take('Line spacing');if(line[0])paragraph.push(labeledControl(line[0],'lineHeight','Line spacing'));
 const spacing=make('details','office-insert');spacing.append(make('summary','','Spacing'),...take('Before','After'));paragraph.push(spacing);
 const insert=make('details','office-insert');insert.append(make('summary','','Insert / table'),group('Insert',take('Add paragraph','Table rows','Table columns','Insert table')),group('Table tools',take('Add table row','Add table column','Delete table row','Delete table column','Delete table')));
 const page=take('Page layout','Headers and footers');ribbon.append(history,fontGroup,group('Paragraph',paragraph),group('Insert',[insert]),group('Page',page));
 const bottom=make('div','office-editor-status');bottom.append(...[...remaining]);bar.classList.add('office-document-bar');bar.replaceChildren(top,ribbon,bottom);
 for(const b of bar.querySelectorAll('button'))decorateTool(b);
 for(const [summary,icon] of [['Insert / table','table'],['Page layout','margins'],['Headers and footers','furniture'],['Spacing','lineHeight']] as const){const el=Array.from(bar.querySelectorAll('summary')).find(x=>x.textContent===summary);if(el)iconLabel(el,icon,summary);}
 root.classList.add('office-document');
}
type Deck={slides:{id:string;notes:string;background:string;elements:CanvasElement[]}[]};
export function arrangePresentation(root:HTMLElement,doc:()=>Deck,slides:SlideControls){
 const [title,position,previous,next,canvas,notes,save,close,status]=Array.from(root.children) as HTMLElement[];
 if(!status||!canvas)return;
 const top=make('header','office-editor-top');
 const undo=make('button'),redo=make('button');undo.type=redo.type='button';setIcon(undo,'undo','Undo presentation',true);setIcon(redo,'redo','Redo presentation',true);
 undo.onclick=()=>{if(!undo.disabled)slides.history('undo');};redo.onclick=()=>{if(!redo.disabled)slides.history('redo');};top.append(title,undo,redo,save,close,status);
 const left=make('aside','office-slide-list');left.setAttribute('aria-label','Slides');
 const nav=make('div','office-slide-nav');nav.append(previous,position,next);
 const management=make('div','office-choice-tools');management.style.flexWrap='wrap';management.setAttribute('role','group');management.setAttribute('aria-label','Slide management');
 const confirm=make('div');confirm.hidden=true;confirm.setAttribute('role','group');confirm.setAttribute('aria-label','Confirm slide deletion');
 const question=make('p','','Delete selected slide?');const yes=make('button','','Confirm slide deletion'),no=make('button','','Cancel slide deletion');yes.type=no.type='button';confirm.append(question,yes,no);
 let armed='';
 const actions:readonly [SlideAction,OfficeIcon,string][]=[['add','plus','Add slide'],['duplicate','copy','Duplicate slide'],['up','up','Move slide up'],['down','down','Move slide down'],['delete','trash','Delete slide']];
 const buttons=actions.map(([action,icon,label])=>{const b=make('button');b.type='button';setIcon(b,icon,label,true);b.onclick=()=>{if(b.disabled||!slides.writable())return;if(action==='delete'){armed=doc().slides[slides.index()]?.id??'';confirm.hidden=!armed;return;}armed='';slides.manage(action);draw();};management.append(b);return {action,b};});
 yes.onclick=()=>{if(armed&&armed===doc().slides[slides.index()]?.id&&slides.writable()&&doc().slides.length>1){armed='';slides.manage('delete');}armed='';draw();};no.onclick=()=>{armed='';draw();};
 const thumbs=make('div','office-thumbnails');left.append(make('h2','','Slides'),nav,management,confirm,thumbs);
 const surface=canvas.querySelector('svg');if(!surface)return;
 const [heading,notice]=Array.from(canvas.children);const before:Element[]=[],after:Element[]=[];let seen=false;
 for(const node of Array.from(canvas.children)){if(node===surface){seen=true;continue;}if(node===heading||node===notice)continue;(seen?after:before).push(node);}
 const tools=make('div','office-slide-tools');tools.append(...before,notice);
 const stage=make('div','office-slide-stage');stage.append(surface);
 const center=make('section','office-slide-center');center.append(tools,stage,notes);
 const props=make('aside','office-properties');props.setAttribute('aria-label','Slide object properties');props.append(make('h2','','Properties'),make('p','office-hint','Click a text box to select it. Double-click to edit directly on the slide, or use the Text field below. Changes apply as you type. Press Esc to finish. Use properties to resize rotated objects.'));
 for(const node of after){if(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement||node instanceof HTMLSelectElement){const label=make('label','office-property');label.append(make('span','',node.getAttribute('aria-label')??'Value'),node);props.append(label);}else props.append(node);}
 const body=make('div','office-presentation-layout');body.append(left,center,props);root.replaceChildren(top,body);root.classList.add('office-presentation');
 for(const b of root.querySelectorAll('button'))decorateTool(b);
 iconLabel(left.querySelector('h2')!,'panelLeft','Slides');iconLabel(props.querySelector('h2')!,'panelRight','Properties');iconLabel(notes,'notes','Speaker notes');
 let selected=0,signature='',pending=false;const thumbKeys=new WeakMap<HTMLButtonElement,string>();
 function draw(){pending=false;if(!root.contains(thumbs))return;const d=doc();selected=slides.index();
  undo.disabled=!slides.canHistory('undo');redo.disabled=!slides.canHistory('redo');
  const writable=slides.writable();if(armed!==d.slides[selected]?.id||!writable)armed='';confirm.hidden=!armed;
  for(const {action,b} of buttons)b.disabled=!writable||((action==='add'||action==='duplicate')&&d.slides.length>=50)||(action==='delete'&&d.slides.length<=1)||(action==='up'&&selected===0)||(action==='down'&&selected===d.slides.length-1);
  // Only the active thumbnail is re-rendered on an edit; unchanged thumbnails retain nodes.
  const existing=Array.from(thumbs.children) as HTMLButtonElement[];const keys=d.slides.map(s=>s.id).join('|');if(keys!==signature){thumbs.replaceChildren();signature=keys;existing.length=0;}
  for(let i=0;i<d.slides.length;i++){const slide=d.slides[i];let b=existing[i];if(!b){b=make('button','office-thumb');b.type='button';b.setAttribute('aria-label','Go to slide '+(i+1));b.onclick=()=>{const target=doc().slides.findIndex(s=>s.id===slide.id);if(target>=0)slides.navigate(target);draw();};thumbs.append(b);}
   b.setAttribute('aria-current',i===selected?'true':'false');if(existing[i]&&i!==selected)continue;const key=JSON.stringify([slide.background,slide.elements]);if(thumbKeys.get(b)===key)continue;thumbKeys.set(b,key);
   const mini=make('div','office-thumb-paper');mini.style.background=slide.background;
   for(const e of slide.elements){const block=make('div','office-thumb-object');block.style.cssText='left:'+e.x/960*100+'%;top:'+e.y/540*100+'%;width:'+e.w/960*100+'%;height:'+e.h/540*100+'%;transform:rotate('+(e.rotation??0)+'deg);';if(e.type==='image'){const src=embeddedPNG(undefined,e.src);if(src){const img=make('img');img.src=src;img.alt='';img.style.cssText='width:100%;height:100%;object-fit:contain';block.append(img);}}else if(e.type==='shape')block.style.background=e.fill??'#ddd';else if(e.type==='text'){block.textContent=plainText(e.html)??'';block.style.color=e.color??'#222';block.style.fontSize=Math.max(5,(e.fontSize??32)/6)+'px';}mini.append(block);}
   b.replaceChildren(make('span','office-thumb-number',String(i+1)),mini);
  }
 }
 function schedule(){if(!pending){pending=true;requestAnimationFrame(draw);}}
 for(const n of [previous,next,props,tools,stage]){n.addEventListener('click',schedule);n.addEventListener('pointerup',schedule);n.addEventListener('input',schedule);}
 position.addEventListener('forge-slide-state',draw);
 draw();
}
