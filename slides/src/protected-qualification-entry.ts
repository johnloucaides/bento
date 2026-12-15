// Synthetic-only extension entry, never the installed production bootstrap.
// The native fixture chooses the role and revision. Each child uses fresh
// disposable synthetic encrypted storage, not a real user's workspace.
import { receiveFixtureBootstrap, type FixturePort } from './protected-fixture-bootstrap'
import { chromiumPortExchange } from './protected-chromium-port'
import { qualificationReceipts } from './protected-qualification-receipts'
import { mountProtectedGraphicalCompartment } from './protected-graphical-entry'
import type { LibraryLabels } from './protected-library-view'
import type { InspectorLabels } from './protected-inspector-view'
import type { EditorLabels } from './protected-editor'
import type { CanvasLabels } from './protected-canvas'
import type { PresentationLabels } from './protected-presentation'

const root=document.querySelector<HTMLElement>('main')!
const status=document.querySelector<HTMLElement>('#fixture-status')!
const runtime=(globalThis as unknown as {chrome?:{runtime?:{connectNative(name:string):FixturePort}}}).chrome?.runtime
type Scope=Parameters<typeof mountProtectedGraphicalCompartment>[1]
// Test-only English labels, not new shipped app strings.
const library:LibraryLabels={heading:'Synthetic workspace library',search:'Search',refresh:'Refresh',more:'More',view:'View',edit:'Edit',close:'Close',empty:'No workspaces',states:{idle:'Ready',loading:'Loading',ready:'Listed',error:'Unavailable',launching:'Launching',accepted:'Accepted',denied:'Denied',stale:'Stale',closed:'Closed'},availability:{local:'Local',remote:'Remote',synthetic:'Synthetic'}}
const inspector:InspectorLabels={heading:'Synthetic object inspector',refresh:'Refresh',more:'More',close:'Close',truncated:'Window limit',unresolved:'Outside window',unknown:'Unknown',nextWindow:'Next window',columns:['ID','Type','Bytes','Residency','Encryption','State','Revision','References'],states:{idle:'Ready',loading:'Loading',ready:'Listed',denied:'Denied',stale:'Stale',error:'Unavailable',closed:'Closed'}}
const editor:EditorLabels={title:'Title',notes:'Notes',slide:'Slide',save:'Save',close:'Close',previous:'Previous slide',next:'Next slide',readOnly:'Read only',saving:'Saving',states:{saved:'Saved',dirty:'Unsaved',retry:'Retry required',conflict:'Conflict',denied:'Denied',closed:'Closed'}}
const canvas:CanvasLabels={heading:'Slide canvas',approximate:'Restricted preview',unsupported:'Unsupported',select:'Object',apply:'Apply',text:'Text',geometry:['X','Y','Width','Height'],addText:'Add text',addShape:'Add shape',resize:'Resize'}
const presentation:PresentationLabels={start:'Present',stop:'Stop presenting',previous:'Previous',next:'Next',restricted:'Restricted presentation',omitted:'Omitted',unavailable:'Unavailable'}
async function main(){
 if(!runtime)throw Error('native runtime unavailable')
 const native=runtime.connectNative('org.forge.bento_synthetic')
 const boot=await receiveFixtureBootstrap(native)
 let acknowledged=false,ended=false
 const transport=chromiumPortExchange(native,()=>{ended=true;root.replaceChildren();status.textContent=acknowledged?'CLOSE PASS':'FAIL'})
 const receipts=qualificationReceipts(transport.exchange,()=>{status.dataset.committed='true';status.dataset.commitCount=String(Number(status.dataset.commitCount??'0')+1)})
 const exchange:typeof transport.exchange=async q=>{const reply=await receipts.exchange(q);acknowledged=receipts.closed();return reply}
 const scope:Scope=boot.role==='catalog'?{kind:'catalog',labels:library}:boot.role==='inspector'?{kind:'inspector',revision:boot.revision,labels:inspector}:boot.format==='bento/type'?{kind:'editor',format:'bento/type'}:{kind:'editor',labels:editor,canvas,presentation}
 try{
  addEventListener('pagehide',transport.close,{once:true})
  await mountProtectedGraphicalCompartment(root,scope,exchange,transport.close)
  if(!ended)status.textContent='Mounted '+boot.role
 }catch(e){transport.close();throw e}
}
void main().catch(()=>{root.replaceChildren();status.textContent='FAIL'})
