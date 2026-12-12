// Synthetic qualification only. The native host supplies the snapshot revision.
import { receiveFixtureBootstrap, type FixturePort } from '../../../slides/src/protected-fixture-bootstrap.js'
import { chromiumPortExchange } from '../../../slides/src/protected-chromium-port.js'
import { graphicalScope } from '../../../slides/src/protected-graphical-scope.js'
import { inspectorChannel } from '../../../slides/src/protected-channel.js'
import { mountObjectInspector, type InspectorLabels } from '../../../slides/src/protected-inspector-view.js'
const root=document.querySelector<HTMLElement>('main')!,status=document.querySelector<HTMLElement>('#fixture-status')!
const labels:InspectorLabels={heading:'Synthetic object inspector',refresh:'Refresh',more:'More',close:'Close',truncated:'Window limit',unresolved:'Outside window',unknown:'Unknown',nextWindow:'Next window',columns:['ID','Type','Bytes','Residency','Encryption','State','Revision','References'],states:{idle:'Ready',loading:'Loading',ready:'Listed',denied:'Denied',stale:'Stale',error:'Unavailable',closed:'Closed'}}
const runtime=(globalThis as unknown as {chrome?:{runtime?:{connectNative(name:string):FixturePort}}}).chrome?.runtime
async function main(){
 if(!runtime)throw Error('native runtime unavailable')
 const native=runtime.connectNative('org.forge.bento_synthetic');const boot=await receiveFixtureBootstrap(native)
 if(boot.role!=='inspector'){native.disconnect();throw Error('wrong fixture role')}
 let closing=false
 const transport=chromiumPortExchange(native,()=>{root.replaceChildren();status.textContent=closing?'Closing':'FAIL'})
 const gate=graphicalScope('inspector',transport.exchange,transport.close),channel=inspectorChannel(gate.exchange)
 mountObjectInspector(root,channel,()=>boot.revision,labels,()=>{closing=true;void channel.close().then(()=>{status.textContent='CLOSE PASS'},()=>{gate.close();status.textContent='FAIL'})})
 addEventListener('pagehide',()=>gate.close(),{once:true})
}
void main().catch(()=>{root.replaceChildren();status.textContent='FAIL'})
