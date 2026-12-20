import { createObjectInspector, type InspectorProvider, type InspectorState } from './protected-inspector'
export interface InspectorLabels {
  heading:string; refresh:string; more:string; close:string; truncated:string; unresolved:string
  columns: string[]; states: Record<InspectorState,string>; unknown:string; nextWindow?:string
}
// Host supplies the authorized revision and diagnostics-only provider.
export function mountObjectInspector(root:HTMLElement, provider:InspectorProvider, revision:()=>string, labels:InspectorLabels,onClose:()=>void=()=>{}){
  const doc=root.ownerDocument
  const make=<K extends keyof HTMLElementTagNameMap>(tag:K)=>doc.createElement(tag)
  const button=(text:string,act:()=>void)=>{const b=make('button');b.type='button';b.textContent=text;b.addEventListener('click',act);return b}
  const heading=make('h2');heading.textContent=labels.heading
  const status=make('p');status.setAttribute('role','status')
  const detail=make('p');const table=make('table'), header=make('thead'), hr=make('tr'), body=make('tbody')
  for(const name of labels.columns){const th=make('th');th.scope='col';th.textContent=name;hr.append(th)}
  header.append(hr);table.append(header,body)
  const refresh=button(labels.refresh,()=>{void controller.refresh(revision())})
  const more=button(labels.more,()=>{void (controller.view().truncated?controller.nextWindow():controller.more())})
  const close=button(labels.close,()=>shutdown())
  const controller=createObjectInspector(provider,render)
  function render(){
    const v=controller.view();status.textContent=labels.states[v.state]+(v.objects.length?' — '+(v.windowStart+1)+'–'+v.windowEnd:'')+(v.truncated?' — '+labels.truncated:'');detail.textContent='';body.replaceChildren()
    more.hidden=!v.more&&!v.truncated;more.textContent=v.truncated?(labels.nextWindow??labels.more):labels.more;more.disabled=v.state!=='ready';refresh.disabled=v.state==='loading'
    for(const o of v.objects){const row=make('tr');for(const value of [o.id,o.type,o.bytes===null?labels.unknown:String(o.bytes),o.residency,o.encryption,o.state,v.revision]){const td=make('td');td.textContent=value;row.append(td)}
      const refs=make('td');for(const id of o.refs){const b=button(id,()=>{const found=controller.resolve(id);detail.textContent=found?found.id+' — '+found.type:labels.unresolved});refs.append(b)}row.append(refs);body.append(row)}
  }
  let closed=false
  function shutdown(){if(closed)return;closed=true;controller.close();root.replaceChildren();onClose()}
  root.replaceChildren(heading,refresh,more,close,status,table,detail);void controller.refresh(revision())
  return {close:shutdown,refresh:()=>controller.refresh(revision())}
}
