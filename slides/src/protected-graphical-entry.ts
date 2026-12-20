// Separate opt-in entry for a trusted installed graphical host. No auto
// bootstrap, window-global bridge, endpoint discovery, native APIs or keys.
// The host must enforce one scope per independently confined renderer.
import { graphicalScope, graphicalNativeAction, type GraphicalExchange } from './protected-graphical-scope'
import { libraryChannel, inspectorChannel } from './protected-channel'
import { streamingWorkspaceChannel } from './protected-stream-channel'
import { mountProtectedLibrary, type LibraryLabels, type NativeLibraryActions } from './protected-library-view'
import { mountObjectInspector, type InspectorLabels } from './protected-inspector-view'
import { withProtectedReview } from '../../type/src/protected-review-channel.ts'
import { mountProtectedFlow } from '../../type/src/protected-flow.ts'
import { openProtectedEditor } from './protected-entry'
import type { EditorLabels } from './protected-editor'
import type { CanvasLabels } from './protected-canvas'
import type { PresentationLabels } from './protected-presentation'

type Scope =
 | { kind:'catalog'; labels:LibraryLabels; actionLabels?:NativeLibraryActions['labels'] }
 | { kind:'editor'; format?:'bento/slides'; labels:EditorLabels; canvas?:CanvasLabels; presentation?:PresentationLabels }
 | { kind:'editor'; format:'bento/type' }
 | { kind:'inspector'; labels:InspectorLabels; revision:string }

// One mounting attempt per renderer module lifetime. On failure, tear down
// rather than switching roles or retrying with a less restrictive profile.
let used=false
export async function mountProtectedGraphicalCompartment(root:HTMLElement, scope:Scope, exchange:GraphicalExchange, destroy:()=>void){
 if(used)throw Error('compartment already used')
 used=true
 const gate=graphicalScope(scope.kind,exchange,destroy)
 try{
  if(scope.kind==='catalog'){
   const channel=libraryChannel(gate.exchange)
   const actions:NativeLibraryActions|undefined=scope.actionLabels?{labels:scope.actionLabels,createBlank:()=>graphicalNativeAction(gate.exchange,'native.create'),...(scope.actionLabels.createDocument?{createDocument:()=>graphicalNativeAction(gate.exchange,'native.create-document')}:{}),importJSON:()=>graphicalNativeAction(gate.exchange,'native.import')}:undefined
   return mountProtectedLibrary(root,channel,scope.labels,actions,()=>{void channel.close().catch(()=>gate.close())})
  }
  if(scope.kind==='inspector'){
   if(!/^[a-f0-9]{32}$/.test(scope.revision))throw Error('invalid revision')
   const channel=inspectorChannel(gate.exchange)
   return mountObjectInspector(root,channel,()=>scope.revision,scope.labels,()=>{void channel.close().catch(()=>gate.close())})
  }
  if(scope.format==='bento/type')return await mountProtectedFlow(root,withProtectedReview(streamingWorkspaceChannel(gate.exchange),gate.exchange))
  if(scope.format!==undefined&&scope.format!=='bento/slides')throw Error('unsupported editor format')
  return await openProtectedEditor(root,streamingWorkspaceChannel(gate.exchange),scope.labels,scope.canvas,scope.presentation)
 }catch{
  root.replaceChildren();gate.close();throw Error('protected graphical mount failed')
 }
}
