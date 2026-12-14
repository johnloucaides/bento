// SPDX-License-Identifier: MIT
// First narrow bento/type workspace client; never boot the standalone editor.
// The host must independently validate the same profile and scope every request.
import { openProtectedDocument, type WorkspaceChannel } from '../../slides/src/protected-document.ts';

const kinds = ['para', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol'] as const;
type Kind = typeof kinds[number];
export type TextBlock = { id: string; kind: Kind; text: string };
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
    if (!object(b) || !keys(b, ['id','kind','text']) || !validID(b.id) || seen.has(b.id) ||
        !kinds.includes(b.kind as Kind) || !validText(b.text, 100_000)) throw new Error('unsupported text block');
    seen.add(b.id);
  }
  return d as unknown as TextDoc;
}
export function blankText(docId: string): TextDoc {
  return decodeText(JSON.stringify({format:'bento/type', version:1, docId, title:'Untitled', page,
    body:[{id:id(),kind:'para',text:''}],footnotes:{},revisions:[],signatures:{}}));
}
export class TextStore {
  revision = 0;
  dirty = false;
  readOnly = false;
  constructor(public doc: TextDoc) {}
  setDirty(dirty: boolean) { this.dirty = dirty; }
  change(fn: (d: TextDoc) => void) {
    if (this.readOnly) return false;
    const next = structuredClone(this.doc);
    fn(next);
    if (next.docId !== this.doc.docId || next.readonly !== this.doc.readonly) throw new Error('identity or mode changed');
    this.doc = decodeText(JSON.stringify(next));
    this.revision++;
    this.dirty = true;
    return true;
  }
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
  const controls = el('header'); controls.append(title, save, add, close, status);
  root.replaceChildren(controls, body);
  let closed = false;
  const refresh = () => {
    const state = session.status();
    status.textContent = state;
    const locked = closed || store.readOnly || state === 'denied' || state === 'conflict';
    title.disabled = add.disabled = save.disabled = locked;
    body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>('input,textarea,select,button').forEach(n => n.disabled = locked);
  };
  const mutate = (fn: (d: TextDoc) => void) => {
    if (closed || store.readOnly || session.status() === 'conflict') return;
    try { store.change(fn); refresh(); } catch { render(); status.textContent = 'Edit refused: document limit or profile'; }
  };
  const render = () => {
    title.value = store.doc.title; body.replaceChildren();
    for (const b of store.doc.body) {
      const row = el('article'); const label = el('select'); label.setAttribute('aria-label', 'Block style');
      for (const kind of kinds) { const opt = el('option', kind); opt.value = kind; label.append(opt); }
      label.value = b.kind;
      label.onchange = () => { mutate(d => { d.body.find(x => x.id === b.id)!.kind = label.value as Kind; }); };
      const text = el('textarea'); text.setAttribute('aria-label','Block text'); text.value = b.text; text.maxLength = 100_000; text.rows = 4;
      text.oninput = () => mutate(d => { d.body.find(x => x.id === b.id)!.text = text.value; });
      const remove = el('button','Remove block'); remove.onclick = () => { mutate(d => { if(d.body.length > 1) d.body = d.body.filter(x => x.id !== b.id); else d.body[0].text = ''; }); render(); };
      row.append(label,text,remove); body.append(row);
    }
    refresh();
  };
  title.oninput = () => mutate(d => { d.title = title.value; });
  add.onclick = () => { mutate(d => { d.body.push({id:id(),kind:'para',text:''}); }); render(); };
  save.onclick = async () => { save.disabled = true; await session.save(); refresh(); };
  close.onclick = async () => {
    if (closed) return;
    if (session.status() !== 'saved' && !store.readOnly) { status.textContent = 'Unsaved changes: save or ask host to discard'; return; }
    closed = true; root.replaceChildren(el('p','Closed')); await session.close();
  };
  render();
  return session;
}
