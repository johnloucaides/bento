// Synthetic qualification only; use the actual protected catalog UI and
// controller, not a second hand-written catalog. No production bootstrap.
import { chromiumPortExchange, type NativePort } from '../../../slides/src/protected-chromium-port.js'
import { graphicalScope } from '../../../slides/src/protected-graphical-scope.js'
import { libraryChannel } from '../../../slides/src/protected-channel.js'
import { mountProtectedLibrary, type LibraryLabels } from '../../../slides/src/protected-library-view.js'

const root = document.querySelector<HTMLElement>('main')!
const result = document.querySelector<HTMLElement>('#fixture-status')!
const labels: LibraryLabels = {
  heading:'Synthetic workspace library', search:'Search', refresh:'Refresh', more:'More', view:'View', edit:'Edit', close:'Close', empty:'No workspaces',
  states:{idle:'Ready',loading:'Loading',ready:'Listed',error:'Unavailable',launching:'Launching',accepted:'Accepted',denied:'Denied',stale:'Stale',closed:'Closed'},
  availability:{local:'Local',remote:'Remote',synthetic:'Synthetic'},
}
const runtime = (globalThis as unknown as { chrome?: { runtime?: { connectNative(name:string):NativePort } } }).chrome?.runtime
let closing = false
try {
  if (!runtime) throw Error('native runtime unavailable')
  const port = chromiumPortExchange(runtime.connectNative('org.forge.bento_synthetic'), () => {
    root.replaceChildren(); result.textContent = closing ? 'Closing' : 'FAIL'
  })
  const gate = graphicalScope('catalog', port.exchange, () => port.close())
  const provider = libraryChannel(gate.exchange)
  mountProtectedLibrary(root, provider, labels, undefined, () => {
    closing = true
    void provider.close().then(() => { result.textContent = 'CLOSE PASS' }, () => { gate.close(); result.textContent = 'FAIL' })
  })
  addEventListener('pagehide', () => gate.close(), {once:true})
} catch { root.replaceChildren(); result.textContent = 'FAIL' }
