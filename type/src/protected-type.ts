// SPDX-License-Identifier: MIT
// First narrow bento/type workspace client; never boot the standalone editor.
// The host must independently validate the same profile and scope every request.
import { openProtectedDocument, type WorkspaceChannel } from '../../slides/src/protected-document.ts';
import { Store, type Scope } from './store.ts';
import { spliceText, type TypeDoc } from './model.ts';
import { toggleMark, type Mark } from './inline.ts';

const kinds = ['para', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol'] as const;
type Kind = typeof kinds[number];
const markKinds = ['b','i','u','s','code'] as const;
type SafeMark = typeof markKinds[number];
export type TextBlock = { id: string; kind: Kind; text: string; marks?: Mark[] };
export type TextDoc = {
  format: 'bento/type'; version: 1; docId: string; title: string;
  page: { width: number; height: number; marginX: number; marginTop: number; marginBottom: number };
  body: TextBlock[]; footnotes: Record<string, never>; revisions: never[];
  signatures: Record<string, never>; readonly?: boolean;
};
const page = { width: 816, height: 1056, marginX: 104, marginTop: 104, marginBottom: 104 };
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (x: Record<string, unknown>, allowed: string[]) => Object.keys(x).every(k => allowed.includes(k));
const validID = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
const empty = (x: unknown) => object(x) && !Object.keys(x).length;
const validText = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;

export function decodeText(json: string): TextDoc {
  if (json.length > 2_000_000) throw new Error('document too large');
  const d: unknown = JSON.parse(json);
  if (!object(d) || !keys(d, ['format','version','docId','title','page','body','footnotes','revisions','signatures','readonly']) ||
      d.format !== 'bento/type' || d.version !== 1 || !validID(d.docId) || !validText(d.title, 256) ||
      (d.readonly !== undefined && typeof d.readonly !== 'boolean') ||
      !object(d.page) || !keys(d.page, Object.keys(page)) ||
      !Object.entries(page).every(([k,v]) => (d.page as Record<string, unknown>)[k] === v) ||
      !empty(d.footnotes) || !empty(d.signatures) || !Array.isArray(d.revisions) || d.revisions.length ||
      !Array.isArray(d.body) || !d.body.length || d.body.length > 1000) throw new Error('unsupported text document profile');
  const seen = new Set<string>();
  for (const b of d.body) {
    if (!object(b) || !keys(b, ['id','kind','text','marks']) || !validID(b.id) || seen.has(b.id) ||
        !kinds.includes(b.kind as Kind) || !validText(b.text, 100_000)) throw new Error('unsupported text block');
    if (b.marks !== undefined) {
      if (!Array.isArray(b.marks) || !b.marks.length || b.marks.length > 256) throw Error('unsupported marks');
      for (const m of b.marks) {
        if (!object(m) || !keys(m,['t','from','to']) || !markKinds.includes(m.t as SafeMark) ||
            typeof m.from !== 'number' || typeof m.to !== 'number' || !Number.isInteger(m.from) || !Number.isInteger(m.to) ||
            m.from < 0 || m.from >= m.to || m.to > b.text.length) throw Error('unsupported mark');
      }
    }
    seen.add(b.id);
  }
  return d as unknown as TextDoc;
}
export function blankText(docId: string): TextDoc {
  return decodeText(JSON.stringify({format:'bento/type', version:1, docId, title:'Untitled', page,
    body:[{id:id(),kind:'para',text:''}],footnotes:{},revisions:[],signatures:{}}));
}
// Adapter over the existing Bento Type undo store. All proposed changes
// are validated before they enter the live store or its undo history.
export class TextStore {
  revision = 0;
  dirty = false;
  readOnly = false;
  #store: Store;
  constructor(doc: TextDoc) {
    this.#store = new Store(doc as TypeDoc);
    this.#store.on(() => { this.revision++; this.dirty = true; });
  }
  get doc(): TextDoc { return this.#store.doc as TextDoc; }
  get canUndo() { return !this.readOnly && this.#store.canUndo; }
  get canRedo() { return !this.readOnly && this.#store.canRedo; }
  setDirty(dirty: boolean) { this.dirty = dirty; }
  change(fn: (d: TextDoc) => void) {
    if (this.readOnly) return false;
    const next = structuredClone(this.doc);
    fn(next);
    if (next.docId !== this.doc.docId || next.readonly !== this.doc.readonly) throw new Error('identity or mode changed');
    const valid = decodeText(JSON.stringify(next));
    const metadata = (d:TextDoc) => { const {title,body,...rest}=d; void title; void body; return JSON.stringify(rest); };
    if(metadata(valid)!==metadata(this.doc))throw Error('non-editable metadata changed');
    this.#store.commit(d => { d.title = valid.title; d.body = valid.body; });
    return true;
  }
  changeBlock(id: string, fn: (b: TextBlock) => TextBlock, run?: string) {
    if (this.readOnly) return false;
    const i = this.doc.body.findIndex(b => b.id === id);
    if (i < 0) throw Error('missing block');
    const next = fn(structuredClone(this.doc.body[i]));
    if (next.id !== id) throw Error('identity changed');
    const body = this.doc.body.slice(); body[i] = next;
    const valid = decodeText(JSON.stringify({...this.doc,body}));
    const scope: Scope = {block:id};
    this.#store.commit(d => { d.body[i] = valid.body[i]; }, {scope,run});
    return true;
  }
  breakRun() { this.#store.breakRun(); }
  undo() { return this.canUndo && this.#store.undo(); }
  redo() { return this.canRedo && this.#store.redo(); }
}

// Reuse the actual Type model's range-shifting logic. The minimal changed
// span preserves formatting outside an ordinary insertion/deletion.
export function editBlockText(block: TextBlock, text: string): TextBlock {
  let a=0, z=0;
  while(a<block.text.length && a<text.length && block.text[a]===text[a]) a++;
  while(z<block.text.length-a && z<text.length-a && block.text[block.text.length-1-z]===text[text.length-1-z]) z++;
  return spliceText(block,a,block.text.length-a-z,text.slice(a,text.length-z)) as TextBlock;
}
export function formatBlock(block:TextBlock, from:number, to:number, kind:SafeMark):TextBlock {
  if (!markKinds.includes(kind) || !Number.isInteger(from) || !Number.isInteger(to) || from<0 || to>block.text.length || from>=to) return block;
  const marks=toggleMark(block.marks??[],block.text.length,from,to,kind);
  const next={...block};if(marks.length)next.marks=marks;else delete next.marks;
  return next;
}

// Structural edits in model coordinates, never by splitting DOM nodes.
// The caller supplies a fresh ID; validation of the full draft is atomic.
export function splitProtectedBlock(block:TextBlock, from:number, to:number, newID:string):[TextBlock,TextBlock] {
  if(!validID(newID)||newID===block.id||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from||to>block.text.length)throw Error('invalid split');
  const portion=(a:number,z:number,id:string,kind:Kind):TextBlock=>{
    const part:TextBlock={id,kind,text:block.text.slice(a,z)};
    const marks=(block.marks??[]).filter(m=>m.from<z&&m.to>a).map(m=>({t:m.t,from:Math.max(m.from,a)-a,to:Math.min(m.to,z)-a}));
    if(marks.length)part.marks=marks;
    return part;
  };
  return [portion(0,from,block.id,block.kind),portion(to,block.text.length,newID,block.kind==='ul'||block.kind==='ol'?block.kind:'para')];
}
export function joinProtectedBlocks(left:TextBlock,right:TextBlock):TextBlock {
  const joined:TextBlock={id:left.id,kind:left.kind,text:left.text+right.text};
  const marks=[...(left.marks??[]),...(right.marks??[]).map(m=>({t:m.t,from:m.from+left.text.length,to:m.to+left.text.length}))];
  if(marks.length)joined.marks=marks;
  return joined;
}
export function replaceProtectedRange(block:TextBlock,from:number,to:number,text:string):TextBlock {
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from||to>block.text.length)throw Error('invalid range');
  return spliceText(block,from,to-from,text) as TextBlock;
}
export function openProtectedType(channel: WorkspaceChannel) {
  return openProtectedDocument(channel, decodeText, d => new TextStore(d), id, d => {
    const json = JSON.stringify(d);
    decodeText(json);
    return json;
  });
}

// A deliberately limited flowing block editor: no standalone boot, embedded
// markup, URL loads, file picker, clipboard API, print, sync, or recovery API.
// Host/browser isolation is still required, including clipboard and shortcuts.
export async function mountProtectedType(root: HTMLElement, channel: WorkspaceChannel) {
  const session = await openProtectedType(channel);
  const store = session.store;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => {
    const node = document.createElement(tag); node.textContent = text; return node;
  };
  const title = el('input'); title.setAttribute('aria-label', 'Document title'); title.maxLength = 256;
  const status = el('output'); status.setAttribute('aria-live', 'polite');
  const save = el('button','Save revision'); const add = el('button','Add paragraph');
  const close = el('button','Close'); const body = el('section');
  const undo=el('button','Undo'), redo=el('button','Redo');
  const controls = el('header'); controls.append(title, save, add, undo, redo, close, status);
  root.replaceChildren(controls, body);
  let closed = false;
  const refresh = () => {
    const state = session.status();
    status.textContent = state;
    const locked = closed || store.readOnly || state === 'denied' || state === 'conflict';
    title.disabled = add.disabled = save.disabled = locked;
    undo.disabled=locked||!store.canUndo;redo.disabled=locked||!store.canRedo;
    body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>('input,textarea,select,button').forEach(n => n.disabled = locked);
  };
  const mutate = (fn: (d: TextDoc) => void) => {
    if (closed || store.readOnly || session.status() === 'conflict') return;
    try { store.change(fn); refresh(); } catch { render(); status.textContent = 'Edit refused: document limit or profile'; }
  };
  const changeBlock=(id:string,fn:(b:TextBlock)=>TextBlock,run?:string)=>{
    if(closed||store.readOnly||session.status()==='conflict')return false;
    try{const ok=store.changeBlock(id,fn,run);refresh();return ok;}catch{render();status.textContent='Edit refused: document limit or profile';return false;}
  };
  const render = () => {
    title.value = store.doc.title; body.replaceChildren();
    for (const b of store.doc.body) {
      const row = el('article'); const label = el('select'); label.setAttribute('aria-label', 'Block style');
      for (const kind of kinds) { const opt = el('option', kind); opt.value = kind; label.append(opt); }
      label.value = b.kind;
      label.onchange = () => { changeBlock(b.id,x=>({...x,kind:label.value as Kind})); };
      const text = el('textarea'); text.setAttribute('aria-label','Block text'); text.value = b.text; text.maxLength = 100_000; text.rows = 4;
      const preview=el('div');preview.setAttribute('aria-label','Formatted preview');preview.style.whiteSpace='pre-wrap';
      const draw=()=>{
        const block=store.doc.body.find(x=>x.id===b.id);if(!block)return;
        preview.replaceChildren();
        const marks=block.marks??[];
        const cuts=[...new Set([0,block.text.length,...marks.flatMap(m=>[m.from,m.to])])].sort((a,z)=>a-z);
        const tags={b:'strong',i:'em',u:'u',s:'s',code:'code'} as const;
        for(let i=0;i<cuts.length-1;i++){
          let node:Node=document.createTextNode(block.text.slice(cuts[i],cuts[i+1]));
          for(const kind of markKinds){
            if(!marks.some(m=>m.t===kind&&m.from<=cuts[i]&&m.to>=cuts[i+1]))continue;
            const tag=el(tags[kind]);tag.append(node);node=tag;
          }
          preview.append(node);
        }
      };
      text.oninput = () => {if(changeBlock(b.id,x=>editBlockText(x,text.value),'type:'+b.id))draw();};
      text.onblur=()=>store.breakRun();
      const toolbar=el('div');
      for(const [kind,name] of [['b','Bold'],['i','Italic'],['u','Underline'],['s','Strike'],['code','Code']] as const){
        const button=el('button',name);button.type='button';
        button.onmousedown=e=>e.preventDefault();
        button.onclick=()=>{const a=text.selectionStart,z=text.selectionEnd;store.breakRun();if(changeBlock(b.id,x=>formatBlock(x,a,z,kind)))draw();text.focus();text.setSelectionRange(a,z);};
        toolbar.append(button);
      }
      draw();
      const remove = el('button','Remove block'); remove.onclick = () => { mutate(d => { if(d.body.length > 1) d.body = d.body.filter(x => x.id !== b.id); else { d.body[0].text = ''; delete d.body[0].marks; } }); render(); };
      row.append(label,toolbar,text,preview,remove); body.append(row);
    }
    refresh();
  };
  title.oninput = () => mutate(d => { d.title = title.value; });
  add.onclick = () => { mutate(d => { d.body.push({id:id(),kind:'para',text:''}); }); render(); };
  undo.onclick=()=>{if(session.status()!=='conflict'&&store.undo())render();};
  redo.onclick=()=>{if(session.status()!=='conflict'&&store.redo())render();};
  save.onclick = async () => { save.disabled = true; await session.save(); refresh(); };
  close.onclick = async () => {
    if (closed) return;
    if (session.status() !== 'saved' && !store.readOnly) { status.textContent = 'Unsaved changes: save or ask host to discard'; return; }
    closed = true; root.replaceChildren(el('p','Closed')); await session.close();
  };
  render();
  return session;
}
