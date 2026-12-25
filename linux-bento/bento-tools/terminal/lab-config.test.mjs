import assert from 'node:assert/strict'
import {dependencyFromBytes,normalizeLabConfig,appendLabOverlay} from './lab-config.mjs'
const empty={format:'bento/linux-lab',version:1}
const bin=dependencyFromBytes('hello',new TextEncoder().encode('#!/bin/sh\nprintf hello\n'))
const c=normalizeLabConfig({...empty,setup:'mkdir -p "$HOME/example"\n',dependencies:[bin]})
const b=Uint8Array.from([1,2,3]).buffer
assert.equal(appendLabOverlay(b,empty),b)
const result=new Uint8Array(appendLabOverlay(b,c))
assert.deepEqual([...result.slice(0,4)],[1,2,3,0])
let p=4,entries=[]
while(p<result.length){
 const h=new TextDecoder().decode(result.slice(p,p+110));assert.equal(h.slice(0,6),'070701')
 const f=Array.from({length:13},(_,i)=>parseInt(h.slice(6+8*i,14+8*i),16))
 p+=110;const name=new TextDecoder().decode(result.slice(p,p+f[11]-1));p=(p+f[11]+3)&~3
 const data=result.slice(p,p+f[6]);p=(p+f[6]+3)&~3;entries.push({name,mode:f[1],data:new TextDecoder().decode(data)})
 if(name==='TRAILER!!!')break
}
assert.deepEqual(entries.map(x=>x.name),['opt/bento-lab','opt/bento-lab/bin','opt/bento-lab/first-use.sh','opt/bento-lab/bin/hello','TRAILER!!!'])
assert.equal(entries[2].mode,0o100444);assert.equal(entries[3].mode,0o100555)
assert.equal(entries[2].data,c.setup);assert.equal(entries[3].data,'#!/bin/sh\nprintf hello\n')
assert.throws(()=>dependencyFromBytes('../bad',new TextEncoder().encode('#!/bin/sh\n')))
assert.throws(()=>normalizeLabConfig({...empty,dependencies:[bin,bin]}))
assert.throws(()=>normalizeLabConfig({...empty,setup:'x'.repeat(32769)}))
assert.throws(()=>dependencyFromBytes('bad',new Uint8Array([1,2,3])))
console.log('Linux configuration/CPIO overlay tests passed')

assert.deepEqual(normalizeLabConfig({...empty,packages:['sqlite','jq']}).packages,['jq','sqlite'])
assert.throws(()=>normalizeLabConfig({...empty,packages:['unknown']}))
assert.throws(()=>normalizeLabConfig({...empty,packages:['jq','jq']}))
assert.throws(()=>appendLabOverlay(b,{...empty,packages:['jq']}))
const pkg={jq:[{path:'bin/jq',data:btoa('binary')}]}
assert.ok(new TextDecoder().decode(appendLabOverlay(b,{...empty,packages:['jq']},pkg)).includes('opt/bento-lab/packages/bin/jq'))
assert.throws(()=>appendLabOverlay(b,{...empty,packages:['jq']},{jq:[{path:'../../init',data:btoa('bad')}]}))

assert.equal(normalizeLabConfig(empty).distro,'buildroot')
assert.throws(()=>normalizeLabConfig({...empty,distro:'arbitrary'}))
assert.deepEqual(normalizeLabConfig({...empty,distro:'buildroot',downloaded:[{id:'alpine',parts:[btoa('x')]}]}).downloaded,[])

const {decodePackage}=await import('./lab-downloads.mjs')
const {gzipSync}=await import('node:zlib')
const rawPackage=new TextEncoder().encode(JSON.stringify([{path:'bin/git',data:btoa('example')},{path:'bin/git-upload-pack',link:'git'}]))
const compressed=gzipSync(rawPackage)
const decoded=await decodePackage(compressed,{encoding:'gzip-json',expandedSize:rawPackage.length})
assert.equal(decoded[1].link,'git')
await assert.rejects(()=>decodePackage(compressed,{encoding:'gzip-json',expandedSize:rawPackage.length-1}))
await assert.rejects(()=>decodePackage(compressed,{encoding:'gzip-json',expandedSize:rawPackage.length+1}))
await assert.rejects(()=>decodePackage(compressed,{encoding:'gzip-json',expandedSize:33*1024*1024}))
assert.ok(new TextDecoder().decode(appendLabOverlay(b,{...empty,packages:['git']},{git:decoded})).includes('opt/bento-lab/packages/bin/git-upload-pack'))

const {encode91,decode91,encodeParts,decodeParts,SCRIPT_ALPHABET,JSON_ALPHABET}=await import('./lab-codec.mjs')
assert.equal(SCRIPT_ALPHABET.length,91);assert.equal(JSON_ALPHABET.length,91)
assert.ok(!/[<"\\]/.test(JSON_ALPHABET))
for(const n of [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,255,24576,24577,65537]){
 const v=Uint8Array.from({length:n},(_,i)=>(i*127+n*31)%256)
 for(const mode of ['b91','b91-json'])assert.deepEqual(decode91(encode91(v,mode),mode),v)
 assert.deepEqual(decodeParts(encodeParts(v),'b91-json',n),v)
}
assert.throws(()=>decode91('<!'))
assert.throws(()=>decode91('~~'))
assert.throws(()=>decodeParts(['AAAA'],'b91-json',1))
assert.deepEqual(decodeParts([btoa('legacy')],undefined,20),new TextEncoder().encode('legacy'))
const legacy={name:'legacy',parts:[btoa('#!/bin/sh\ntrue\n')]}
assert.equal(normalizeLabConfig({...empty,dependencies:[legacy]}).dependencies[0].name,'legacy')
assert.equal(bin.encoding,'b91-json')
const {parseBinaryPackage}=await import('./lab-downloads.mjs')
function blp(table,data){
 const h=new TextEncoder().encode(JSON.stringify(table)),out=new Uint8Array(8+h.length+data.length)
 out.set(new TextEncoder().encode('BLP1'));new DataView(out.buffer).setUint32(4,h.length,true);out.set(h,8);out.set(data,8+h.length);return out
}
const data=new Uint8Array([1,2,3,4,5]),table=[{path:'bin/git',offset:0,length:5},{path:'bin/git-upload-pack',link:'git'}]
const raw=blp(table,data)
assert.deepEqual(parseBinaryPackage(raw)[0].data,data)
assert.deepEqual((await decodePackage(gzipSync(raw),{encoding:'gzip-blp',expandedSize:raw.length}))[0].data,data)
assert.throws(()=>parseBinaryPackage(blp([{path:'../init',offset:0,length:5}],data)))
assert.throws(()=>parseBinaryPackage(blp([{path:'bin/git',offset:1,length:4}],data)))
assert.throws(()=>parseBinaryPackage(blp([{path:'bin/git',offset:0,length:4}],data)))
assert.throws(()=>parseBinaryPackage(blp([{path:'bin/git',offset:0,length:5},{path:'bin/git-upload-pack',link:'missing'}],data)))
assert.ok(new TextDecoder().decode(appendLabOverlay(b,{...empty,packages:['git']},{git:parseBinaryPackage(raw)})).includes('opt/bento-lab/packages/bin/git-upload-pack'))
console.log('Base91 legacy compatibility and bounded binary archives passed')
