// Synthetic test bootstrap ONLY. Production role binding is native-host policy.
import type { NativePort } from './protected-chromium-port'
export interface FixturePort extends NativePort {
  onMessage: NativePort['onMessage'] & { removeListener(fn:(message:unknown)=>void):void }
  onDisconnect: NativePort['onDisconnect'] & { removeListener(fn:()=>void):void }
}
export type FixtureBootstrap={fixture:'synthetic-only';role:'catalog'|'editor'|'inspector';revision:string;format?:'bento/type'}
export function receiveFixtureBootstrap(port:FixturePort,timeoutMs=10000):Promise<FixtureBootstrap>{
  return new Promise((resolve,reject)=>{
    let settled=false
    const finish=(value?:FixtureBootstrap)=>{
      if(settled)return;settled=true;clearTimeout(timer);port.onMessage.removeListener(message);port.onDisconnect.removeListener(fail)
      if(value)resolve(value);else{try{port.disconnect()}catch{/* closed */}reject(Error('synthetic bootstrap unavailable'))}
    }
    const fail=()=>finish()
    const message=(v:unknown)=>{
      if(!v||typeof v!=='object'||Array.isArray(v)){fail();return}
      const b=v as Record<string,unknown>
      const typed=b.format==='bento/type'&&b.role==='editor'
      if(Object.keys(b).length!==(typed?4:3)||Object.keys(b).some(k=>!['fixture','role','revision',...(typed?['format']:[])].includes(k))||b.fixture!=='synthetic-only'||(b.role!=='catalog'&&b.role!=='editor'&&b.role!=='inspector')||typeof b.revision!=='string'||!/^[a-f0-9]{32}$/.test(b.revision)){fail();return}
      finish({fixture:b.fixture,role:b.role,revision:b.revision,...(typed?{format:'bento/type' as const}:{})})
    }
    const timer=setTimeout(fail,timeoutMs)
    port.onDisconnect.addListener(fail);port.onMessage.addListener(message)
  })
}
