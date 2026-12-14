import { createProtectedLibrary, type LibraryProvider, type LibraryState, type WorkspaceEntry } from './protected-library'

// Labels supplied by the host; no changes to standalone app localization.
export interface LibraryLabels {
  heading: string; search: string; refresh: string; more: string; view: string; edit: string; close: string; empty: string
  states: Record<LibraryState, string>
  availability: Record<WorkspaceEntry['availability'], string>
  formats?: Record<'bento/slides'|'bento/type'|'unknown',string>
}

// Native host actions take no document bytes, paths or workspace IDs from the
// catalog. The trusted host owns user consent, file selection, authorization,
// reservations and reconciliation after an uncertain result.
export type NativeCreationResult = 'published' | 'cancelled' | 'denied' | 'unavailable'
export interface NativeLibraryActions {
  createBlank(): Promise<NativeCreationResult>
  createDocument?(): Promise<NativeCreationResult>
  importJSON(): Promise<NativeCreationResult>
  labels: { create:string; createDocument?:string; importJSON:string; busy:string; results:Record<NativeCreationResult,string> }
}
// A metadata-only view; launching and creation are independent host actions.
export function mountProtectedLibrary(root: HTMLElement, provider: LibraryProvider, labels: LibraryLabels, actions?: NativeLibraryActions, onClose:()=>void=()=>{}) {
  const doc = root.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K) => doc.createElement(tag)
  const button = (label: string, act: () => void) => {
    const b = make('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', act); return b
  }
  const heading = make('h1'); heading.textContent = labels.heading
  const form = make('form'), field = make('input'), label = make('label')
  field.type = 'search'; field.maxLength = 256; field.autocomplete = 'off'; field.spellcheck = false
  label.append(doc.createTextNode(labels.search), field)
  const submit = make('button'); submit.type = 'submit'; submit.textContent = labels.search
  form.append(label, submit)
  const status = make('p'); status.setAttribute('role', 'status')
  const list = make('ul')
  const refresh = button(labels.refresh, () => { void controller.search(field.value) })
  const more = button(labels.more, () => { void controller.more() })
  const close = button(labels.close, shutdown)
  let closed=false, creating=false
  const actionStatus=make('p');actionStatus.setAttribute('role','status')
  const create=button(actions?.labels.create??'',()=>{void perform('createBlank')})
  const createDocument=button(actions?.labels.createDocument??'',()=>{void perform('createDocument')})
  const importJSON=button(actions?.labels.importJSON??'',()=>{void perform('importJSON')})
  const controller = createProtectedLibrary(provider, render)
  const busyState=()=>{const state=controller.view().state;return closed||creating||state==='loading'||state==='launching'}
  async function perform(kind:'createBlank'|'createDocument'|'importJSON'){
    if(!actions||busyState())return
    const action=actions[kind];if(!action)return
    creating=true;actionStatus.textContent=actions.labels.busy;render()
    let result:NativeCreationResult='unavailable'
    try{const value=await action.call(actions);if(['published','cancelled','denied','unavailable'].includes(value))result=value}catch{/* no raw host error */}
    if(closed)return
    actionStatus.textContent=actions.labels.results[result]
    if(result==='published'){field.value='';await controller.search('')}
    creating=false;if(!closed)render()
  }
  function shutdown(){if(closed)return;closed=true;controller.close();root.replaceChildren();onClose()}
  function render() {
    const v = controller.view(), busy = busyState()
    status.textContent = v.state === 'ready' && !v.entries.length ? labels.empty : labels.states[v.state]
    field.disabled = submit.disabled = refresh.disabled = busy
    create.disabled=createDocument.disabled=importJSON.disabled=busy
    more.disabled = busy || !v.more; more.hidden = !v.more
    list.replaceChildren()
    for (const row of v.entries) {
      const item = make('li'), title = make('strong'), info = make('span')
      title.textContent = row.title; info.textContent = [labels.formats?.[row.format??'unknown'],labels.availability[row.availability]].filter(Boolean).join(' · ')
      const view = button(labels.view, () => { void controller.launch(row.id, 'view') })
      const edit = button(labels.edit, () => { void controller.launch(row.id, 'edit') })
      view.disabled = busy || row.availability === 'remote'; edit.disabled = view.disabled || !row.canEdit
      item.append(title, info, view, edit); list.append(item)
    }
  }
  form.addEventListener('submit', e => { e.preventDefault(); if(!busyState())void controller.search(field.value) })
  root.replaceChildren(heading, form, refresh, ...(actions?[create,...(actions.createDocument&&actions.labels.createDocument?[createDocument]:[]),importJSON,actionStatus]:[]), status, list, more, close)
  void controller.search('')
  return { close:shutdown }
}
