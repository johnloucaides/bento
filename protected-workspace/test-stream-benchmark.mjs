import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {createNativeExchange} from './native-exchange.mjs';
import {streamingWorkspaceChannel} from '../slides/src/protected-stream-channel.ts';
const op=()=>randomBytes(16).toString('hex');
const digest=s=>createHash('sha256').update(s).digest('hex');
const mib=Number(process.argv[2]||20);
assert.ok(mib===20||mib===141,'only approved synthetic fixture sizes');
const dir=mkdtempSync(join(tmpdir(),'bento-integrated-stream-'));
const children=new Set();
let peak=0,goPeak=0,nodePeak=0;
function launch(mode){const child=spawn(process.env.BROKER_FIXTURE || './broker-fixture',['-test.run=^TestNativeBrokerChild$'],{env:{...process.env,BENTO_NATIVE_FIXTURE:'1',BENTO_FIXTURE_ROOT:dir,BENTO_FIXTURE_MODE:mode},stdio:['ignore','ignore','inherit','pipe','pipe']});children.add(child);const done=once(child,'exit');const bridge=createNativeExchange(child.stdio[4],child.stdio[3],{timeoutMs:120000});return {channel:streamingWorkspaceChannel(bridge.exchange,op),async done(){assert.deepEqual(await done,[0,null]);children.delete(child);}}}
function rss(pid){try{return Number(/VmRSS:\s+(\d+)/.exec(readFileSync('/proc/'+pid+'/status','utf8'))[1])*1024}catch{return 0}}
const sample=setInterval(()=>{let n=rss(process.pid),g=[...children].reduce((sum,c)=>sum+rss(c.pid),0);nodePeak=Math.max(nodePeak,n);goPeak=Math.max(goPeak,g);peak=Math.max(peak,n+g)},25);
try {const start=performance.now();const a=launch('edit');const s=await a.channel.open();const document=JSON.parse(s.json);document.assets={fixture:'SYNTHETIC '+'z'.repeat(mib*1024*1024)+'🎉'};const json=JSON.stringify(document),expected=digest(json);const receipt=await a.channel.commit({base:s.revision,operation:op(),json});assert.equal(receipt.kind,'committed');const save=performance.now();await a.channel.close();await a.done();const b=launch('view');const r=await b.channel.open();assert.equal(r.revision,receipt.revision);assert.equal(digest(r.json),expected);assert.equal((await b.channel.commit({base:r.revision,operation:op(),json:'{}'})).kind,'denied');await b.channel.close();await b.done();const files=readdirSync(join(dir,'a'.repeat(32)));for(const f of files){assert.ok(!readFileSync(join(dir,'a'.repeat(32),f)).includes(Buffer.from('SYNTHETIC ')))}console.log(JSON.stringify({mib,utf8Bytes:Buffer.byteLength(json),saveMs:Math.round(save-start),totalMs:Math.round(performance.now()-start),sampledCombinedRSSMiB:Math.round(peak/1048576),nodeRSSMiB:Math.round(nodePeak/1048576),goRSSMiB:Math.round(goPeak/1048576),result:'PASS'}));}finally{clearInterval(sample);for(const c of children)c.kill();rmSync(dir,{recursive:true,force:true})}
